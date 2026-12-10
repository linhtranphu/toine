import fs from "node:fs";

const TIMEOUT_MS = 10_000;

// statusPath: the latest ping is also written there, for the admin page's "Trạng thái" column.
export function createNotifier({ tenant, url, fetch = globalThis.fetch, statusPath, now = Date.now }) {
  const base = url.replace(/\/+$/, "");
  const secrets = [url, base];
  try { secrets.push(new URL(url).host); } catch { /* url already in the list */ }

  // the ping URL is a secret and fetch errors embed it: every logged string goes through here
  const redact = (msg) => secrets.reduce((s, x) => (x ? s.replaceAll(x, "***") : s), String(msg));

  // never throws or rejects; resolves once the attempt has finished
  async function ping(target, body) {
    try {
      const res = await fetch(target, { method: "POST", body, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) console.error(redact(`[notify] ping thất bại: HTTP ${res.status}`));
    } catch (e) {
      console.error(redact(`[notify] ping thất bại: ${e?.message ?? e}`));
    }
  }

  // never throws: the status file is only a display
  const record = (ok, text) => {
    if (!statusPath) return;
    try { fs.writeFileSync(statusPath, JSON.stringify({ at: now(), ok, text: redact(text).slice(0, 300) })); } catch { /* the ping still goes out */ }
  };

  const notify = (text) => {
    const body = `[${tenant}] ${text}`;
    console.log(redact(body));
    record(false, text);
    return ping(`${base}/fail`, body);
  };

  notify.ok = (text = "") => {
    const body = text ? `[${tenant}] ${text}` : "";
    if (body) console.log(redact(body));
    record(true, text);
    return ping(base, body);
  };

  return notify;
}
