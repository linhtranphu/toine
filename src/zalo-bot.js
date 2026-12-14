// Client for the official Zalo Bot Platform (https://bot.zaloplatforms.com/docs/): used only to send alerts and to learn who to send them to.
// The token is part of every URL: nothing here logs or throws a URL or a raw fetch error.
const API = "https://bot-api.zaloplatforms.com/bot";
// The token goes into request URLs and into admin.env: nothing that could change the path or start a new line.
export const ZALO_TOKEN_RE = /^[A-Za-z0-9:._-]{1,200}$/;

export function createZaloBot({ token, fetch = globalThis.fetch }) {
  async function call(method, body, timeoutMs) {
    let res;
    try {
      res = await fetch(`${API}${token}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new Error(`${method}: ${e?.name ?? "lỗi mạng"}`);
    }
    try { return await res.json(); } catch { return { ok: false, error_code: res.status }; }
  }

  return {
    // true when Zalo accepted the message. Never throws.
    async send(chatId, text) {
      try {
        const r = await call("sendMessage", { chat_id: chatId, text: text.slice(0, 2000) }, 15_000);
        if (r?.ok) return true;
        console.error(`[alerts] sendMessage thất bại: mã ${Number(r?.error_code) || "không rõ"}`);
      } catch (e) {
        console.error(`[alerts] ${e.message}`);
      }
      return false;
    },
    // Long poll: the waiting events (the docs show one object per call), [] when none came. Throws on any other failure.
    async updates() {
      const r = await call("getUpdates", { timeout: "30" }, 45_000);
      if (r?.ok) return [].concat(r.result ?? []);
      if (Number(r?.error_code) === 408) return []; // documented: no event within the timeout
      throw new Error(`getUpdates: mã ${Number(r?.error_code) || "không rõ"}`);
    },
  };
}
