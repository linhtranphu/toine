import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

// Booleans, blanks, zero and negatives would all turn into a bogus timestamp: null instead.
const positiveNumber = (v) => {
  const n = typeof v === "number" || typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};

// Pure: no I/O. Returns a row, { undoOf, group_id } for recalls, or null when unusable.
export function toRow(message) {
  const data = message?.data;
  const group = message?.threadId;
  if (!data?.msgId || !group) return null;
  // zca-js marks a recall by content.deleteMsg; msgType "chat.undo" is kept as a second signal
  const c = data.content;
  const looksRecalled = (c !== null && typeof c === "object" && Object.hasOwn(c, "deleteMsg")) || data.msgType === "chat.undo";
  if (looksRecalled && c?.globalMsgId) return { undoOf: String(c.globalMsgId), group_id: group };
  return {
    group_id: group,
    msg_id: String(data.msgId),
    sender_id: data.uidFrom ?? null,
    sender_name: data.dName ?? null,
    ts: positiveNumber(data.ts),
    type: data.msgType ?? null,
    text: typeof data.content === "string" ? data.content : null,
    raw: JSON.stringify(message),
  };
}

export function openStore(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS messages (
      group_id TEXT, msg_id TEXT, sender_id TEXT, sender_name TEXT, ts INTEGER, type TEXT, text TEXT,
      raw TEXT NOT NULL, undone INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL,
      PRIMARY KEY (group_id, msg_id)
    );
    CREATE INDEX IF NOT EXISTS idx_messages_group_ts ON messages (group_id, ts);
    CREATE TABLE IF NOT EXISTS sync (group_id TEXT PRIMARY KEY, verified_ts INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS permissions (user_id TEXT NOT NULL, group_id TEXT NOT NULL, PRIMARY KEY (user_id, group_id));
    CREATE TABLE IF NOT EXISTS groups (group_id TEXT PRIMARY KEY, name TEXT, updated_ts INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS image_groups (group_id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS memos (group_id TEXT PRIMARY KEY, text TEXT NOT NULL, upto_ts INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS reminders (group_id TEXT PRIMARY KEY, times TEXT NOT NULL, last_slot TEXT);
    CREATE TABLE IF NOT EXISTS deadlines (id INTEGER PRIMARY KEY, group_id TEXT NOT NULL, due TEXT NOT NULL, text TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS asks (ts INTEGER NOT NULL, group_id TEXT, user_id TEXT, kind TEXT NOT NULL, outcome TEXT NOT NULL, ms INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_asks_ts ON asks (ts);
  `);
  const insert = db.prepare(`INSERT OR IGNORE INTO messages
    (group_id, msg_id, sender_id, sender_name, ts, type, text, raw, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const undo = db.prepare("UPDATE messages SET undone = 1 WHERE group_id = ? AND msg_id = ?");
  const getVerified = db.prepare("SELECT verified_ts FROM sync WHERE group_id = ?");
  const setVerified = db.prepare(`INSERT INTO sync (group_id, verified_ts) VALUES (?, ?)
    ON CONFLICT (group_id) DO UPDATE SET verified_ts = excluded.verified_ts`);
  const countAll = db.prepare("SELECT COUNT(*) AS n FROM messages");
  const countGroup = db.prepare("SELECT COUNT(*) AS n FROM messages WHERE group_id = ?");
  const allowed = db.prepare("SELECT 1 FROM permissions WHERE user_id = ? AND group_id IN (?, '*')");
  const recent = db.prepare(`SELECT ts, sender_id, sender_name, text FROM messages
    WHERE group_id = ? AND ts >= ? AND text IS NOT NULL AND undone = 0 ORDER BY ts DESC, msg_id DESC LIMIT ?`);
  // MAX(ts) must stay the only aggregate: that is what makes SQLite take the bare sender_name from the newest row.
  // shortcut: reads every row of the group at each question; keep a members table when groups pass ~100k messages.
  const senders = db.prepare(`SELECT sender_id, sender_name, MAX(ts) AS last_ts FROM messages
    WHERE group_id = ? AND sender_id IS NOT NULL AND sender_name IS NOT NULL GROUP BY sender_id ORDER BY sender_id LIMIT 200`);
  const active = db.prepare(`SELECT m.group_id, g.name, MAX(m.ts) AS last_ts FROM messages m
    LEFT JOIN groups g ON g.group_id = m.group_id WHERE m.group_id IS NOT NULL
    GROUP BY m.group_id ORDER BY last_ts DESC, m.group_id`);
  const groupTs = db.prepare("SELECT updated_ts FROM groups WHERE group_id = ?");
  const upsertGroup = db.prepare(`INSERT INTO groups (group_id, name, updated_ts) VALUES (?, ?, ?)
    ON CONFLICT (group_id) DO UPDATE SET name = excluded.name, updated_ts = excluded.updated_ts`);
  const imagesOn = db.prepare("SELECT 1 FROM image_groups WHERE group_id = ?");
  const getText = db.prepare("SELECT text FROM messages WHERE group_id = ? AND msg_id = ?");
  const putText = db.prepare("UPDATE messages SET text = ? WHERE group_id = ? AND msg_id = ? AND text IS NULL");
  const getMemo = db.prepare("SELECT text, upto_ts FROM memos WHERE group_id = ?");
  const putMemo = db.prepare(`INSERT INTO memos (group_id, text, upto_ts) VALUES (?, ?, ?)
    ON CONFLICT (group_id) DO UPDATE SET text = excluded.text, upto_ts = excluded.upto_ts`);
  const getDeadlines = db.prepare("SELECT id, due, text FROM deadlines WHERE group_id = ? AND due >= ? ORDER BY due, id LIMIT 200");
  const hasDeadline = db.prepare("SELECT 1 FROM deadlines WHERE group_id = ? AND due = ? AND text = ?");
  const addDeadline = db.prepare("INSERT INTO deadlines (group_id, due, text) VALUES (?, ?, ?)");
  const closeDeadline = db.prepare("DELETE FROM deadlines WHERE group_id = ? AND id = ?");
  const expireDeadlines = db.prepare("DELETE FROM deadlines WHERE group_id = ? AND due < ?");
  const getTimes = db.prepare("SELECT times FROM reminders WHERE group_id = ?");
  const putTimes = db.prepare(`INSERT INTO reminders (group_id, times) VALUES (?, ?)
    ON CONFLICT (group_id) DO UPDATE SET times = excluded.times`);
  const dropTimes = db.prepare("DELETE FROM reminders WHERE group_id = ?");
  const allReminders = db.prepare("SELECT group_id, times, last_slot FROM reminders");
  const putSlot = db.prepare("UPDATE reminders SET last_slot = ? WHERE group_id = ?");
  const addAsk = db.prepare("INSERT INTO asks (ts, group_id, user_id, kind, outcome, ms) VALUES (?, ?, ?, ?, ?, ?)");

  return {
    save(r, source) {
      return insert.run(r.group_id, r.msg_id, r.sender_id, r.sender_name, r.ts, r.type, r.text, r.raw, source)
        .changes === 1;
    },
    markUndone(groupId, msgId) { undo.run(groupId, msgId); },
    verifiedTs(groupId) { return getVerified.get(groupId)?.verified_ts ?? null; },
    setVerifiedTs(groupId, ts) { setVerified.run(groupId, ts); },
    count(groupId) { return (groupId === undefined ? countAll.get() : countGroup.get(groupId)).n; },
    canAsk(userId, groupId) { return allowed.get(userId, groupId) !== undefined; },
    // 7000: a context line is at least 21 chars plus a newline, so 150000 chars never hold more than ~6800 lines.
    // sinceTs 0 (a group without a memo) reads the newest 7000 whatever their age.
    recentTexts(groupId, sinceTs, limit = 7000) { return recent.all(groupId, sinceTs, limit).map((r) => ({ ...r })).reverse(); },
    // Everyone who ever wrote in the group, with their latest name: [{ sender_id, sender_name }], by id.
    senders(groupId) { return senders.all(groupId).map((r) => ({ sender_id: r.sender_id, sender_name: r.sender_name })); },
    // Every group with a stored message, newest first: [{ group_id, name | null, last_ts }].
    activeGroups() { return active.all().map((r) => ({ group_id: r.group_id, name: r.name, last_ts: r.last_ts })); },
    // Whether the operator lets this group's photos be read on request (off unless set on the admin page).
    canReadImages(groupId) { return imagesOn.get(groupId) !== undefined; },
    // A stored message's text, or null: what was read from a photo is kept as that photo's text, so no photo is read twice.
    textOf(groupId, msgId) { return getText.get(groupId, msgId)?.text ?? null; },
    setText(groupId, msgId, text) { putText.run(text, groupId, msgId); },
    // What the bot remembers of the group's messages up to upto_ts (see fold in ask.js): { text, upto_ts } or null.
    memo(groupId) { const r = getMemo.get(groupId); return r ? { ...r } : null; },
    // deadlines: what the same fold found, saved with the memo or not at all: { add: [{ due, text }], close: [ids], before } where
    // rows due before that day are dropped.
    setMemo(groupId, text, uptoTs, deadlines) {
      db.exec("BEGIN");
      try {
        putMemo.run(groupId, text, uptoTs);
        for (const id of deadlines?.close ?? []) closeDeadline.run(groupId, id);
        for (const d of deadlines?.add ?? []) if (!hasDeadline.get(groupId, d.due, d.text)) addDeadline.run(groupId, d.due, d.text);
        if (deadlines?.before) expireDeadlines.run(groupId, deadlines.before);
        db.exec("COMMIT");
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    // Tasks and appointments with a date ("YYYY-MM-DD") taken out of folded messages, so that no later fold can lose them: they
    // stay until a fold closes them by id or their day is long past. [{ id, due, text }] due on fromDay or later, soonest first.
    deadlines(groupId, fromDay = "") { return getDeadlines.all(groupId, fromDay).map((r) => ({ ...r })); },
    // Times of day ("HH:MM", Vietnam time) at which the bot reminds the group of what each member still has to do; [] for none.
    reminderTimes(groupId) { return getTimes.get(groupId)?.times.split(",") ?? []; },
    setReminderTimes(groupId, times) { if (times.length) putTimes.run(groupId, times.join(",")); else dropTimes.run(groupId); },
    // [{ group_id, times: [...], last_slot }]: last_slot is the latest reminder sent ("YYYY-MM-DD HH:MM"), see dueSlot in remind.js.
    reminders() { return allReminders.all().map((r) => ({ group_id: r.group_id, times: r.times.split(","), last_slot: r.last_slot })); },
    markReminded(groupId, slot) { putSlot.run(slot, groupId); },
    // One row per question or scheduled reminder the bot handled, for the admin page's counts. Never the question's text.
    // kind: "ask" (in a group), "direct" (private chat, groupId null) or "remind" (userId null); outcome: see record in ask.js.
    logAsk({ ts, groupId = null, userId = null, kind, outcome, ms }) { addAsk.run(ts, groupId, userId, kind, outcome, ms); },
    staleGroups(groupIds, olderThanTs) {
      return groupIds.filter((id) => (groupTs.get(id)?.updated_ts ?? -Infinity) < olderThanTs);
    },
    setGroupName(groupId, name, ts) { upsertGroup.run(groupId, name, ts); },
    backup(destPath) { db.prepare("VACUUM INTO ?").run(destPath); },
    close() { db.close(); },
  };
}

export function backupIfDue(store, backupDir, today, keep = 7) {
  const dest = path.join(backupDir, `${today}.sqlite`);
  if (fs.existsSync(dest)) return false;
  fs.mkdirSync(backupDir, { recursive: true });
  // write to a temp name first so a failed backup never looks like a finished one
  const tmp = `${dest}.tmp`;
  fs.rmSync(tmp, { force: true });
  store.backup(tmp);
  fs.renameSync(tmp, dest);
  const old = fs.readdirSync(backupDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.sqlite$/.test(f)).sort().slice(0, -keep);
  for (const f of old) fs.rmSync(path.join(backupDir, f));
  return true;
}
