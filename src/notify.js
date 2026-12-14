import fs from "node:fs";

// The bot's health reports: each one is logged and written to statusPath, which the admin process watches
// (the "Trạng thái" column and the Zalo alerts). Nothing leaves the machine from here.
export function createNotifier({ tenant, statusPath, now = Date.now }) {
  // never throws: a status file that cannot be written must not stop the bot
  const record = (ok, text) => {
    if (!statusPath) return;
    try { fs.writeFileSync(statusPath, JSON.stringify({ at: now(), ok, text: String(text).slice(0, 300) })); } catch { /* shown as stale by the admin page */ }
  };

  // async so callers can keep awaiting them
  const notify = async (text) => {
    console.log(`[${tenant}] ${text}`);
    record(false, text);
  };

  notify.ok = async (text = "") => {
    if (text) console.log(`[${tenant}] ${text}`);
    record(true, text);
  };

  return notify;
}
