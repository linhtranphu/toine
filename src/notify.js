const DEDUP_MS = 60_000;
const MAX_QUEUE = 20;
const TIMEOUT_MS = 10_000;

export function createNotifier({ tenant, token, chatIds, fetch = globalThis.fetch, now = Date.now }) {
  const base = `https://api.telegram.org/bot${token}`;
  const lastAccepted = new Map(); // text -> time accepted
  const queue = [];
  let tail = Promise.resolve(); // serialises calls so queue order holds

  // every logged string goes through here: error messages can embed the URL, which holds the token
  const log = (msg) => console.error(token ? String(msg).replaceAll(token, "***") : String(msg));

  // "ok" | "permanent" (HTTP 4xx except 429: retrying cannot help) | "retry" (thrown, timeout, 429, 5xx). Never throws.
  async function post(method, chatId, build) {
    try {
      const res = await fetch(`${base}/${method}`, { ...build(chatId), signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.ok) return "ok";
      const permanent = res.status >= 400 && res.status < 500 && res.status !== 429;
      log(`[notify] ${method} thất bại: HTTP ${res.status}${permanent ? " (không gửi lại)" : ""}`);
      return permanent ? "permanent" : "retry";
    } catch (e) {
      log(`[notify] ${method} thất bại: ${e?.message ?? e}`);
      return "retry";
    }
  }

  // true when no chat needs a retry
  async function sendAll(method, build) {
    const results = await Promise.all(chatIds.map((id) => post(method, id, build)));
    return !results.includes("retry");
  }

  const sendText = (text) => sendAll("sendMessage", (chat_id) => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id, text }),
  }));

  async function run(text) {
    const full = `[${tenant}] ${text}`;
    const t = now();
    for (const [k, v] of lastAccepted) if (t - v >= DEDUP_MS) lastAccepted.delete(k);
    if (lastAccepted.has(full)) return;
    lastAccepted.set(full, t);

    let flushed = true;
    while (queue.length) {
      if (!(await sendText(queue[0]))) { flushed = false; break; }
      queue.shift();
    }
    if (!flushed || !(await sendText(full))) {
      queue.push(full);
      if (queue.length > MAX_QUEUE) queue.shift();
    }
  }

  const guarded = (fn) => {
    const p = tail.then(fn).catch((e) => log(`[notify] lỗi: ${e?.message ?? e}`));
    tail = p;
    return p;
  };

  const notify = (text) => guarded(() => run(text));

  notify.photo = (pngBuffer, caption) => guarded(async () => {
    await sendAll("sendPhoto", (chat_id) => {
      const form = new FormData();
      form.append("chat_id", chat_id);
      form.append("caption", `[${tenant}] ${caption}`);
      form.append("photo", new Blob([pngBuffer], { type: "image/png" }), "qr.png");
      return { method: "POST", body: form };
    });
  });

  return notify;
}
