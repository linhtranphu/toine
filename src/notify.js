const DEDUP_MS = 60_000;
const MAX_QUEUE = 20;
const TIMEOUT_MS = 10_000;

export function createNotifier({ tenant, token, chatIds, fetch = globalThis.fetch, now = Date.now }) {
  const base = `https://api.telegram.org/bot${token}`;
  const lastAccepted = new Map(); // text -> time accepted
  const queue = [];
  let tail = Promise.resolve(); // serialises calls so queue order holds

  // true on success. Never throws; logs only the message (the URL holds the token).
  async function post(method, chatId, build) {
    try {
      const res = await fetch(`${base}/${method}`, { ...build(chatId), signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return true;
    } catch (e) {
      console.error(`[notify] ${method} thất bại: ${e?.message ?? e}`);
      return false;
    }
  }

  // true only if every chat got it
  async function sendAll(method, build) {
    const results = await Promise.all(chatIds.map((id) => post(method, id, build)));
    return results.every(Boolean);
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
    const p = tail.then(fn).catch((e) => console.error(`[notify] lỗi: ${e?.message ?? e}`));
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
