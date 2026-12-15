// The admin process's only access to a bot's messages.sqlite. The bot owns the schema (openStore): this file never creates the
// file or a table, only SELECTs from messages/groups/permissions, INSERTs/DELETEs in permissions and image_groups, writes of reminders.times, SELECTs/DELETEs in memos and DELETEs in deadlines, one short connection per call.
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const MAX_IDS = 2000;
// "0" is the bot's own account in old reconciled rows: never a person.
const PERSON = "sender_id IS NOT NULL AND sender_id <> '0'";

// An existing store holding all three tables, or null. A plain read-write open creates a missing file: mode=rw never does,
// and existsSync keeps the common case from even trying.
function open(dbPath, readOnly, Database = DatabaseSync) {
  if (!fs.existsSync(dbPath)) return null;
  const db = readOnly ? new Database(dbPath, { readOnly: true }) : new Database(new URL(`${pathToFileURL(dbPath).href}?mode=rw`));
  let ok = false;
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    ok = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('messages', 'groups', 'permissions')").get().n === 3;
  } finally {
    if (!ok) db.close();
  }
  return ok ? db : null;
}

// One row per partition: the sender_name of that sender's newest message. Scans all of messages (see the shortcut in admin-server.js).
const newest = (partition) => `SELECT group_id, sender_id AS id, sender_name AS name FROM (SELECT group_id, sender_id, sender_name,
  ROW_NUMBER() OVER (PARTITION BY ${partition} ORDER BY ts DESC, rowid DESC) AS k FROM messages WHERE ${PERSON}) WHERE k = 1
  ORDER BY name IS NULL, name, id`;

// Database is for tests only.
export function readAccess(dbPath, { Database } = {}) {
  const db = open(dbPath, true, Database);
  if (!db) return null;
  try {
    db.exec("BEGIN"); // one snapshot for all the queries: the bot may store a new group's first message meanwhile
    const allowed = new Set(db.prepare("SELECT user_id, group_id FROM permissions").all().map((r) => `${r.group_id}\n${r.user_id}`));
    const people = db.prepare(newest("sender_id")).all().map((r) => ({ id: r.id, name: r.name, isDefault: allowed.has(`*\n${r.id}`) }));
    const groups = db.prepare(`SELECT m.group_id AS id, g.name AS name FROM (SELECT DISTINCT group_id FROM messages WHERE group_id IS NOT NULL) m
      LEFT JOIN groups g ON g.group_id = m.group_id ORDER BY g.name IS NULL, g.name, m.group_id`).all()
      .map((r) => ({ id: r.id, name: r.name, members: [], images: false, times: [] }));
    try { // a store from before image_groups existed: every group is off
      const on = new Set(db.prepare("SELECT group_id FROM image_groups").all().map((r) => r.group_id));
      for (const g of groups) g.images = on.has(g.id);
    } catch { /* off */ }
    try { // a store from before reminders existed: no group has any
      const times = new Map(db.prepare("SELECT group_id, times FROM reminders").all().map((r) => [r.group_id, r.times.split(",")]));
      for (const g of groups) g.times = times.get(g.id) ?? [];
    } catch { /* none */ }
    const byId = new Map(groups.map((g) => [g.id, g]));
    for (const r of db.prepare(newest("group_id, sender_id")).all()) {
      byId.get(r.group_id)?.members.push({ id: r.id, name: r.name, allowed: allowed.has(`${r.group_id}\n${r.id}`) });
    }
    return { people, groups };
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
    db.close();
  }
}

// Replaces every permission row of groupKey ('*' = default askers) with userIds.
// Refuses, writing nothing, unless the group is in messages and every id is a sender there (any group for '*').
// images (a boolean, groups only): whether the group's photos may be read on request; undefined leaves it as it is.
// times (groups only): the group's reminder times, already checked by parseTimes, [] for none; undefined leaves them as they are.
function replace(dbPath, groupKey, userIds, images, times) {
  if (userIds.length > MAX_IDS) return false;
  const db = open(dbPath, false);
  if (!db) return false;
  try {
    // validated before taking the write lock (these scans can be long and the bot must keep storing):
    // messages is append-only, so a sender or group known now is still known at COMMIT
    const one = groupKey !== "*";
    if (one && !db.prepare("SELECT 1 FROM messages WHERE group_id = ? LIMIT 1").get(groupKey)) return false;
    const known = new Set(db.prepare(`SELECT DISTINCT sender_id AS id FROM messages WHERE ${PERSON}${one ? " AND group_id = ?" : ""}`)
      .all(...(one ? [groupKey] : [])).map((r) => r.id));
    const ids = [...new Set(userIds)];
    if (!ids.every((id) => known.has(id))) return false;
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("DELETE FROM permissions WHERE group_id = ?").run(groupKey);
      const insert = db.prepare("INSERT INTO permissions (user_id, group_id) VALUES (?, ?)");
      for (const id of ids) insert.run(id, groupKey);
      if (images !== undefined) {
        db.prepare("DELETE FROM image_groups WHERE group_id = ?").run(groupKey);
        if (images) db.prepare("INSERT INTO image_groups (group_id) VALUES (?)").run(groupKey);
      }
      if (times !== undefined) {
        if (times.length) db.prepare(`INSERT INTO reminders (group_id, times) VALUES (?, ?)
          ON CONFLICT (group_id) DO UPDATE SET times = excluded.times`).run(groupKey, times.join(","));
        else db.prepare("DELETE FROM reminders WHERE group_id = ?").run(groupKey);
      }
      db.exec("COMMIT");
      return true;
    } finally {
      if (db.isTransaction) db.exec("ROLLBACK");
    }
  } finally {
    db.close();
  }
}

// Which groups have a memo of their older messages: [{ id, name, chars, uptoTs }] by group name, or null when the bot has no store yet
// or one from before memos existed. Never the memo text: it summarises what members wrote, and the admin page shows no message content.
export function readMemos(dbPath) {
  const db = open(dbPath, true);
  if (!db) return null;
  try {
    return db.prepare(`SELECT m.group_id AS id, g.name AS name, LENGTH(m.text) AS chars, m.upto_ts AS uptoTs FROM memos m
      LEFT JOIN groups g ON g.group_id = m.group_id ORDER BY g.name IS NULL, g.name, m.group_id`).all().map((r) => ({ ...r }));
  } catch { return null; } finally { db.close(); }
}

// Drops the memo of one group, or of every group without groupId; the bot starts again from the stored messages. false as readMemos is null.
export function clearMemos(dbPath, groupId) {
  const db = open(dbPath, false);
  if (!db) return false;
  try {
    if (groupId) db.prepare("DELETE FROM memos WHERE group_id = ?").run(groupId);
    else db.exec("DELETE FROM memos");
    try { // the deadlines came from the same messages as the memo, and are read again with it; a store from before them has none
      if (groupId) db.prepare("DELETE FROM deadlines WHERE group_id = ?").run(groupId);
      else db.exec("DELETE FROM deadlines");
    } catch { /* no such table yet */ }
    return true;
  } catch { return false; } finally { db.close(); }
}

export const saveDefault = (dbPath, userIds) => replace(dbPath, "*", userIds);

export const saveGroup = (dbPath, groupId, userIds, images, times) => groupId !== "*" && replace(dbPath, groupId, userIds, images, times);
