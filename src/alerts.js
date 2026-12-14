// Zalo alerts, run by the admin process (events arrive by webhook on the public address, or by long polling with --local): watches each bot's status.json and messages the person responsible for that bot.
import { listTenants, linkAlert, markAlerted, markAlertFailed } from "./tenants.js";
import { describeError } from "./describe-error.js";

export const STALE_MS = 15 * 60 * 1000; // the bot pings every 5 minutes while healthy
const GRACE_MS = 10 * 60 * 1000; // a failure the bot recovers from is overwritten by its next ping within 5 minutes
const REMIND_MS = 24 * 60 * 60 * 1000;
export const RETRY_MS = 15 * 60 * 1000; // after Zalo refuses an alert: most refusals (no permission, quota) do not clear by themselves
const LOGIN = "cần login lại"; // run.js: the Zalo session is gone, only a QR login fixes it

// Since when the bot counts as down (a Date), or null.
export function downSince(status, now) {
  if (!status) return null; // never ran
  const age = now - status.at.getTime();
  if (status.ok) return age > STALE_MS ? status.at : null;
  return status.text.startsWith(LOGIN) || age > GRACE_MS ? status.at : null;
}

const when = (d) => d.toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });

// webhook(): { url, secret } when the admin page has a public https address Zalo can call, else null.
export function createAlerts({ dataDir, bot, publicUrl, webhook = () => null, now = Date.now }) {
  let stopped = false;
  const seen = new Set(); // message ids already handled: the docs do not say how getUpdates acknowledges an event
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms).unref());

  function downText(t, since) {
    if (!t.status.text.startsWith(LOGIN)) return `Bot "${t.name}" không hoạt động từ ${when(since)}. Hãy báo cho quản trị viên.`;
    const link = t.zaloUid && t.loginToken ? `\nMở link sau và quét mã QR bằng tài khoản Zalo của bot để đăng nhập lại:\n${publicUrl().replace(/\/+$/, "")}/l/${t.loginToken}` : "\nHãy báo cho quản trị viên để đăng nhập lại.";
    return `Bot "${t.name}" đã bị đăng xuất khỏi Zalo từ ${when(since)}.${link}`;
  }

  // One pass over every bot: a message when it goes down, once a day while it stays down, and one when it is back.
  async function check() {
    for (const t of listTenants(dataDir)) {
      const { chatId, alertedAt, failAt } = t.alert;
      if (!chatId || t.alert.off) continue;
      const since = downSince(t.status, now());
      const down = since && (alertedAt === null || now() - alertedAt > REMIND_MS);
      const back = !since && alertedAt !== null && t.status?.ok;
      if (!down && !back) {
        if (failAt !== null && !since) markAlertFailed(dataDir, t.name, 0, null); // nothing left to send: the failure is history
        continue;
      }
      if (failAt !== null && now() - failAt < RETRY_MS) continue;
      const r = await bot.send(chatId, down ? downText(t, since) : `Bot "${t.name}" đã hoạt động lại.`);
      if (r.ok) markAlerted(dataDir, t.name, down ? now() : null);
      else markAlertFailed(dataDir, t.name, r.code, now());
    }
  }

  // A private text to the alert bot: the 8-digit code from the admin page makes its sender a bot's alert recipient.
  async function onUpdate(u) {
    const m = u?.message;
    if (u?.event_name !== "message.text.received" || m?.chat?.chat_type !== "PRIVATE" || typeof m.chat.id !== "string") return;
    if (seen.has(m.message_id)) return;
    if (m.message_id) seen.add(m.message_id);
    if (seen.size > 1000) seen.delete(seen.values().next().value);
    const text = String(m.text ?? "").trim();
    // Zalo lets a bot message only people who have written to it: a message from a recipient is the moment a refused alert can go out.
    const mine = listTenants(dataDir).filter((t) => t.alert.chatId === m.chat.id);
    for (const t of mine) if (t.alert.failAt !== null) markAlertFailed(dataDir, t.name, 0, null);
    if (!/^\d{8}$/.test(text)) {
      return void (await bot.send(m.chat.id, mine.length
        ? `Bạn đang nhận cảnh báo của bot ${mine.map((t) => `"${t.name}"`).join(", ")}.`
        : "Hãy gửi mã 8 chữ số do quản trị viên cấp để nhận cảnh báo của bot."));
    }
    const name = linkAlert(dataDir, text, m.chat.id, m.from?.display_name, now());
    await bot.send(m.chat.id, name
      ? `Đã đăng ký: bạn sẽ nhận tin ở đây khi bot "${name}" gặp sự cố.`
      : "Mã không đúng hoặc đã hết hạn. Hãy xin mã mới từ quản trị viên.");
  }

  const guard = async (fn) => { try { return await fn(); } catch (e) { console.error(`[alerts] ${describeError(e)}`); return null; } };

  let problem = null; // why events are not arriving (fixed text from zalo-bot.js), null while they can

  // Until Zalo accepts the webhook: at start-up the tunnel may not be up yet when Zalo makes its test request.
  async function register(hook) {
    for (let fails = 1; !stopped; fails++) {
      try { await bot.setWebhook(hook.url, hook.secret); problem = null; return; } catch (e) {
        problem = String(e?.message ?? "lỗi").slice(0, 80);
        console.error(`[alerts] ${describeError(e)}`);
      }
      await sleep(Math.min(300_000, 15_000 * fails));
    }
  }

  async function poll() {
    await guard(() => bot.deleteWebhook?.());
    for (let fails = 0; !stopped;) {
      const got = await guard(async () => {
        try { const u = await bot.updates(); problem = null; return u; } catch (e) { problem = String(e?.message ?? "lỗi").slice(0, 80); throw e; }
      });
      for (const u of got ?? []) await guard(() => onUpdate(u));
      fails = got ? 0 : fails + 1;
      await sleep(got ? 1000 : Math.min(300_000, 5000 * 2 ** fails)); // never a tight loop, whatever the API answers
    }
  }

  async function watch() {
    while (!stopped) {
      await guard(check);
      await sleep(60_000);
    }
  }

  return { check, onUpdate, problem: () => problem, start() { const hook = webhook(); if (hook) register(hook); else poll(); watch(); }, stop() { stopped = true; } };
}
