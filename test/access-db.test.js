import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openStore } from "../src/store.js";
import { readAccess, saveDefault, saveGroup } from "../src/access-db.js";

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "access-db-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "messages.sqlite");
};

let n = 0;
const row = (g, uid, name, ts) => ({ group_id: g, msg_id: String(++n), sender_id: uid, sender_name: name, ts, type: "webchat", text: "nội dung", raw: "{}" });

// g1: An (renamed to "An mới"), Bình; g2: An, Chi, bot "0", a null sender. g2 has a name, g1 has none.
function seed(file) {
  const st = openStore(file);
  st.save(row("g1", "u1", "An cũ", 100), "live");
  st.save(row("g1", "u1", "An mới", 300), "live");
  st.save(row("g1", "u2", "Bình", 200), "live");
  st.save(row("g2", "u1", "An g2", 150), "live");
  st.save(row("g2", "u3", "Chi", 100), "live");
  st.save(row("g2", "0", "Bot", 500), "reconcile");
  st.save(row("g2", null, null, 600), "live");
  st.setGroupName("g2", "Nhóm B", 1);
  st.close();
}

const perms = (file) => {
  const db = new DatabaseSync(file);
  try { return db.prepare("SELECT user_id, group_id FROM permissions ORDER BY group_id, user_id").all().map((r) => `${r.group_id}:${r.user_id}`); } finally { db.close(); }
};

test("readAccess: hình dạng và thứ tự; bỏ người gửi 0 và null; tên lấy từ tin mới nhất", (t) => {
  const file = tmp(t);
  seed(file);
  assert.equal(saveDefault(file, ["u2"]), true);
  assert.equal(saveGroup(file, "g2", ["u3"]), true);
  assert.deepEqual(JSON.parse(JSON.stringify(readAccess(file))), {
    people: [
      { id: "u1", name: "An mới", isDefault: false },
      { id: "u2", name: "Bình", isDefault: true },
      { id: "u3", name: "Chi", isDefault: false },
    ],
    groups: [
      { id: "g2", name: "Nhóm B", members: [{ id: "u1", name: "An g2", allowed: false }, { id: "u3", name: "Chi", allowed: true }], images: false, times: [] },
      { id: "g1", name: null, members: [{ id: "u1", name: "An mới", allowed: false }, { id: "u2", name: "Bình", allowed: false }], images: false, times: [] },
    ],
  });
});

test("readAccess: file chưa có → null và vẫn không có file; kho giai đoạn 1 (thiếu bảng) → null", (t) => {
  const file = tmp(t);
  assert.equal(readAccess(file), null);
  assert.equal(saveDefault(file, []), false);
  assert.equal(saveGroup(file, "g1", []), false);
  assert.equal(fs.existsSync(file), false);
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE messages (group_id TEXT, msg_id TEXT, sender_id TEXT, sender_name TEXT, ts INTEGER, type TEXT, text TEXT, raw TEXT NOT NULL, undone INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL)");
  db.exec("INSERT INTO messages VALUES ('g1', '1', 'u1', 'An', 1, 'webchat', 'x', '{}', 0, 'live')");
  db.close();
  assert.equal(readAccess(file), null);
  assert.equal(saveDefault(file, ["u1"]), false);
  const check = new DatabaseSync(file);
  assert.deepEqual(check.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name), ["messages"]);
  check.close();
});

test("saveDefault thay toàn bộ danh sách mặc định, không đụng quyền group; trùng thì gộp; rỗng thì xóa hết", (t) => {
  const file = tmp(t);
  seed(file);
  assert.equal(saveGroup(file, "g1", ["u2"]), true);
  assert.equal(saveDefault(file, ["u1", "u2", "u3", "u1"]), true);
  assert.deepEqual(perms(file), ["*:u1", "*:u2", "*:u3", "g1:u2"]);
  assert.equal(saveDefault(file, ["u3"]), true);
  assert.deepEqual(perms(file), ["*:u3", "g1:u2"]);
  assert.equal(saveDefault(file, []), true);
  assert.deepEqual(perms(file), ["g1:u2"]);
});

test("saveGroup chỉ thay quyền của đúng group đó", (t) => {
  const file = tmp(t);
  seed(file);
  assert.equal(saveDefault(file, ["u1"]), true);
  assert.equal(saveGroup(file, "g2", ["u1", "u3"]), true);
  assert.equal(saveGroup(file, "g1", ["u1", "u2"]), true);
  assert.equal(saveGroup(file, "g1", ["u2"]), true);
  assert.deepEqual(perms(file), ["*:u1", "g1:u2", "g2:u1", "g2:u3"]);
});

test("id lạ, người của group khác, group lạ, '*' làm group, người gửi 0, quá 2000 id → false, không ghi gì", (t) => {
  const file = tmp(t);
  seed(file);
  assert.equal(saveDefault(file, ["u1"]), true);
  assert.equal(saveGroup(file, "g1", ["u2"]), true);
  const before = perms(file);
  for (const ok of [
    saveDefault(file, ["u1", "khong-co"]),
    saveDefault(file, ["0"]),
    saveDefault(file, ["u1' OR 1=1 --"]),
    saveGroup(file, "g1", ["u3"]),
    saveGroup(file, "g2", ["u2", "u3"]),
    saveGroup(file, "g1", ["0"]),
    saveGroup(file, "g-la", []),
    saveGroup(file, "*", []),
    saveGroup(file, "*", ["u1"]),
    saveDefault(file, Array.from({ length: 2001 }, () => "u1")),
  ]) assert.equal(ok, false);
  assert.deepEqual(perms(file), before);
});

// Another process (like the bot) holding a write transaction for ms; resolves once it holds the lock, with { exited }.
async function holdWriteLock(file, ms) {
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "-e", `
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(process.argv[1]);
    db.exec("PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE");
    db.exec("INSERT INTO messages (group_id, msg_id, sender_id, sender_name, ts, type, text, raw, source) VALUES ('g1', 'khac', 'u2', 'Bình', 900, 'webchat', 'x', '{}', 'live')");
    process.stdout.write("locked\\n");
    setTimeout(() => { db.exec("COMMIT"); db.close(); }, ${ms});
  `, file], { stdio: ["ignore", "pipe", "pipe"] });
  let err = "";
  child.stderr.on("data", (d) => (err += d));
  const exited = new Promise((r) => child.on("exit", (code) => r({ code, err })));
  await new Promise((resolve, reject) => {
    child.stdout.on("data", (d) => String(d).includes("locked") && resolve());
    exited.then(({ code }) => reject(new Error(`child exited ${code}: ${err}`)));
  });
  return { exited }; // wrapped: an async function returning a promise would wait for it
}

test("kiểm tra id chạy trước khi giữ khóa ghi: bị từ chối thì không phải chờ tiến trình đang ghi", async (t) => {
  const file = tmp(t);
  seed(file);
  const { exited } = await holdWriteLock(file, 600);
  const started = Date.now();
  assert.equal(saveDefault(file, ["khong-co"]), false);
  assert.equal(saveGroup(file, "g-la", []), false);
  assert.equal(saveGroup(file, "g1", ["u3"]), false);
  assert.ok(Date.now() - started < 300, `refusals waited ${Date.now() - started} ms for the write lock`);
  const { code, err } = await exited;
  assert.equal(code, 0, err);
  assert.deepEqual(perms(file), []);
});

test("readAccess mở kết nối chỉ đọc", (t) => {
  const file = tmp(t);
  seed(file);
  const writable = [];
  class Spy extends DatabaseSync {
    constructor(...a) {
      super(...a);
      try { this.exec("CREATE TABLE spy (a)"); writable.push(true); } catch { writable.push(false); }
    }
  }
  assert.equal(readAccess(file, { Database: Spy }).people.length, 3);
  assert.deepEqual(writable, [false]);
});

test("ghi được trong lúc một tiến trình khác giữ giao dịch ghi 200 ms", async (t) => {
  const file = tmp(t);
  seed(file);
  const { exited } = await holdWriteLock(file, 200);
  const started = Date.now();
  assert.equal(saveDefault(file, ["u1"]), true);
  assert.ok(Date.now() - started >= 100, "waited for the other writer");
  const { code, err } = await exited;
  assert.equal(code, 0, err);
  assert.deepEqual(perms(file), ["*:u1"]);
  const db = new DatabaseSync(file);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM messages WHERE msg_id = 'khac'").get().n, 1);
  db.close();
});
