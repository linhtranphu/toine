import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAlerts, downSince } from "../src/alerts.js";
import { createZaloBot } from "../src/zalo-bot.js";
import { addTenant, pinAccount, listTenants, newAlertCode, linkAlert, setAlertOff } from "../src/tenants.js";

const MIN = 60_000;
const T0 = 1_800_000_000_000;
const TOKEN = "123456789:bi-mat-token-zalo";

function setup() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "alerts-"));
  addTenant(dataDir, "shop", "https://hc-ping.example/x");
  const clock = { t: T0 };
  const sent = [];
  const bot = { sendOk: true, send: async (chatId, text) => { sent.push({ chatId, text }); return bot.sendOk; } };
  const alerts = createAlerts({ dataDir, bot, publicUrl: () => "https://admin.example.test/", now: () => clock.t });
  const status = (ok, text, at) => fs.writeFileSync(path.join(dataDir, "shop", "status.json"), JSON.stringify({ at, ok, text }));
  const alert = () => listTenants(dataDir)[0].alert;
  const text = (t) => ({ event_name: "message.text.received", message: { from: { id: "u1", display_name: "Lan\u0007 Trần" }, chat: { id: "chat-1", chat_type: "PRIVATE" }, text: t } });
  return { dataDir, clock, sent, bot, alerts, status, alert, text };
}

test("downSince: chưa chạy, ping mới, ping cũ, lỗi mới, lỗi cũ, cần login lại", () => {
  const st = (ok, text, ago) => ({ ok, text, at: new Date(T0 - ago) });
  assert.equal(downSince(null, T0), null);
  assert.equal(downSince(st(true, "", 14 * MIN), T0), null);
  assert.equal(downSince(st(true, "", 16 * MIN), T0).getTime(), T0 - 16 * MIN);
  assert.equal(downSince(st(false, "lỗi xử lý sự kiện: x", 9 * MIN), T0), null);
  assert.ok(downSince(st(false, "lỗi xử lý sự kiện: x", 11 * MIN), T0));
  assert.ok(downSince(st(false, "cần login lại: chưa có phiên", 0), T0));
});

test("mã đăng ký: tin riêng đúng mã → thành người nhận, mã dùng một lần; sai mã, hết hạn, tin group → không", async () => {
  const { dataDir, clock, sent, alerts, alert, text } = setup();
  const code = newAlertCode(dataDir, "shop", T0);
  assert.match(code, /^\d{8}$/);

  await alerts.onUpdate(text("xin chào"));
  await alerts.onUpdate(text(code === "00000000" ? "00000001" : "00000000"));
  await alerts.onUpdate({ event_name: "message.text.received", message: { chat: { id: "g1", chat_type: "GROUP" }, text: code } });
  assert.equal(alert().chatId, null);
  assert.equal(sent.length, 2); // group message: no reply at all

  clock.t = T0 + 25 * 60 * MIN;
  await alerts.onUpdate(text(code));
  assert.equal(alert().chatId, null, "hết hạn sau 24 giờ");

  const fresh = newAlertCode(dataDir, "shop", clock.t);
  await alerts.onUpdate(text(` ${fresh} `));
  assert.deepEqual(alert(), { chatId: "chat-1", name: "Lan Trần", code: null, codeAt: null, alertedAt: null, off: false });
  assert.match(sent.at(-1).text, /Đã đăng ký.*"shop"/);
  assert.equal(linkAlert(dataDir, fresh, "chat-2", "x", clock.t), null, "mã đã dùng");
  const again = { ...text("abc"), message: { ...text("abc").message, message_id: "m1" } };
  await alerts.onUpdate(again);
  await alerts.onUpdate(again);
  assert.equal(sent.length, 5, "cùng một tin giao lại → chỉ trả lời một lần");
  assert.equal(linkAlert(dataDir, fresh, "../x y", "x", clock.t), null);
});

test("check: báo một lần khi bị đăng xuất (kèm link cố định), nhắc lại sau 24 giờ, báo khi hoạt động lại", async () => {
  const { dataDir, clock, sent, bot, alerts, status, alert } = setup();
  status(false, "cần login lại: phiên bị từ chối", T0);
  await alerts.check();
  assert.equal(sent.length, 0, "chưa có người nhận → không gửi");

  linkAlert(dataDir, newAlertCode(dataDir, "shop", T0), "chat-1", "Lan", T0);
  pinAccount(dataDir, "shop", "123456");
  const link = `https://admin.example.test/l/${listTenants(dataDir)[0].loginToken}`;

  bot.sendOk = false;
  await alerts.check();
  assert.equal(alert().alertedAt, null, "gửi thất bại → lần sau thử lại");
  bot.sendOk = true;
  await alerts.check();
  await alerts.check();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].chatId, "chat-1");
  assert.ok(sent[1].text.includes("đăng xuất") && sent[1].text.includes(link));

  clock.t = T0 + 25 * 60 * MIN;
  await alerts.check();
  assert.equal(sent.length, 3, "nhắc lại sau 24 giờ");

  status(true, "", clock.t);
  await alerts.check();
  await alerts.check();
  assert.equal(sent.length, 4);
  assert.match(sent[3].text, /hoạt động lại/);
  assert.equal(alert().alertedAt, null);
});

test("check: bot không ping quá 15 phút → báo, không kèm link đăng nhập; lỗi vừa xảy ra → chưa báo", async () => {
  const { dataDir, clock, sent, alerts, status } = setup();
  linkAlert(dataDir, newAlertCode(dataDir, "shop", T0), "chat-1", "Lan", T0);
  pinAccount(dataDir, "shop", "123456");
  status(false, "mất kết nối quá 2 phút (mã 1006)", T0);
  await alerts.check();
  assert.equal(sent.length, 0);
  status(true, "", T0);
  clock.t = T0 + 16 * MIN;
  await alerts.check();
  assert.equal(sent.length, 1);
  assert.ok(sent[0].text.includes("không hoạt động") && !sent[0].text.includes("/l/"));
});

test("zalo-bot: gọi đúng API; 408 → không có sự kiện; lỗi không bao giờ chứa token", async (t) => {
  const calls = [];
  let answer;
  const bot = createZaloBot({ token: TOKEN, fetch: async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return answer(); } });
  const logs = [];
  t.mock.method(console, "error", (...a) => logs.push(a.join(" ")));

  answer = () => ({ json: async () => ({ ok: true, result: { message_id: "m", date: 1 } }) });
  assert.equal(await bot.send("chat-1", "x".repeat(2500)), true);
  assert.equal(calls[0].url, `https://bot-api.zaloplatforms.com/bot${TOKEN}/sendMessage`);
  assert.deepEqual(calls[0].body, { chat_id: "chat-1", text: "x".repeat(2000) });

  answer = () => ({ json: async () => ({ ok: false, error_code: 422, description: `no ${TOKEN}` }) });
  assert.equal(await bot.send("chat-1", "x"), false);
  answer = () => { throw new TypeError(`fetch failed https://bot-api.zaloplatforms.com/bot${TOKEN}/sendMessage`); };
  assert.equal(await bot.send("chat-1", "x"), false);
  await assert.rejects(bot.updates(), (e) => !e.message.includes(TOKEN));

  answer = () => ({ json: async () => ({ ok: false, error_code: 408 }) });
  assert.deepEqual(await bot.updates(), []);
  answer = () => ({ status: 502, json: async () => { throw new SyntaxError("not json"); } });
  await assert.rejects(bot.updates(), /mã 502/);
  const ev = { event_name: "message.text.received", message: {} };
  answer = () => ({ json: async () => ({ ok: true, result: ev }) });
  assert.deepEqual(await bot.updates(), [ev]);
  answer = () => ({ json: async () => ({ ok: true, result: [ev, ev] }) });
  assert.equal((await bot.updates()).length, 2);

  assert.equal(logs.length, 2);
  for (const l of logs) assert.ok(!l.includes(TOKEN), "token leaked");
});

test("tắt cảnh báo của một bot: không gửi gì khi bot hỏng hay hồi phục; bật lại mà bot vẫn hỏng → báo ngay", async () => {
  const { dataDir, clock, sent, alerts, status, alert } = setup();
  linkAlert(dataDir, newAlertCode(dataDir, "shop", T0), "chat-1", "Lan", T0);
  status(false, "cần login lại: phiên bị từ chối", T0);
  await alerts.check();
  assert.equal(sent.length, 1);
  setAlertOff(dataDir, "shop", true);
  assert.deepEqual([alert().off, alert().alertedAt, alert().chatId], [true, null, "chat-1"]);
  clock.t = T0 + 25 * 60 * MIN;
  await alerts.check();
  status(true, "", clock.t);
  await alerts.check();
  assert.equal(sent.length, 1, "đang tắt → không nhắc lại, không báo hồi phục");
  status(false, "cần login lại: phiên bị từ chối", clock.t);
  setAlertOff(dataDir, "shop", false);
  await alerts.check();
  assert.equal(sent.length, 2);
  assert.equal(alert().off, false);
});
