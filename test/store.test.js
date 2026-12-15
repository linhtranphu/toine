import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { toRow, openStore, backupIfDue } from "../src/store.js";

const msg = (id, { content = "họp 3h nhé", g = "g1", ts = "1764750000000", msgType = "webchat" } = {}) => ({
  type: 1, threadId: g, isSelf: false,
  data: { msgId: id, uidFrom: "u1", dName: "An", ts, msgType, content },
});

let s;
beforeEach(() => { s = openStore(":memory:"); });
afterEach(() => s.close());

test("toRow tin văn bản", () => {
  const { raw, ...r } = toRow(msg("100"));
  assert.deepEqual(r, { group_id: "g1", msg_id: "100", sender_id: "u1", sender_name: "An",
    ts: 1764750000000, type: "webchat", text: "họp 3h nhé" });
  assert.equal(JSON.parse(raw).data.msgId, "100");
});
test("toRow tin không phải văn bản: text null, raw giữ nguyên", () => {
  const r = toRow(msg("101", { content: { href: "http://x/a.jpg" } }));
  assert.equal(r.text, null);
  assert.equal(JSON.parse(r.raw).data.content.href, "http://x/a.jpg");
});
test("toRow tin thu hồi", () => assert.deepEqual(
  toRow(msg("102", { msgType: "chat.undo", content: { globalMsgId: 100 } })), { undoOf: "100", group_id: "g1" }));
test("toRow thiếu msgId hoặc threadId trả null", () => {
  assert.equal(toRow({ threadId: "g1", data: {} }), null);
  assert.equal(toRow({ data: { msgId: "1" } }), null);
});
test("lưu trùng trong cùng group chỉ một bản ghi; source giữ của lần đầu", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dup-"));
  const file = path.join(dir, "m.sqlite");
  const st = openStore(file);
  try {
    assert.equal(st.save(toRow(msg("100")), "live"), true);
    assert.equal(st.save(toRow(msg("100")), "backfill"), false);
    assert.equal(st.count(), 1);
    const db = new DatabaseSync(file);
    assert.equal(db.prepare("SELECT source FROM messages WHERE msg_id = '100'").get().source, "live");
    db.close();
  } finally { st.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
test("tin thiếu trường tùy chọn vẫn được lưu: trường thiếu là null", () => {
  const m = { threadId: "g", data: { msgId: "1", content: "x" } };
  const { raw, ...r } = toRow(m);
  assert.deepEqual(r, { group_id: "g", msg_id: "1", sender_id: null, sender_name: null, ts: null, type: null, text: "x" });
  assert.equal(JSON.parse(raw).data.msgId, "1");
  assert.equal(s.save(toRow(m), "live"), true);
  assert.equal(s.count(), 1);
});
test("ts không phải số thì ts null nhưng vẫn lưu", () => {
  const r = toRow(msg("5", { ts: "abc" }));
  assert.equal(r.ts, null);
  assert.equal(s.save(r, "live"), true);
  assert.equal(s.count(), 1);
});
test("cùng msg_id ở hai group là hai bản ghi", () => {
  s.save(toRow(msg("100")), "live"); s.save(toRow(msg("100", { g: "g2" })), "live");
  assert.equal(s.count(), 2); assert.equal(s.count("g2"), 1);
});
test("verifiedTs: null khi chưa đặt; setVerifiedTs rồi đọc lại; đặt lần hai ghi đè; riêng từng group", () => {
  assert.equal(s.verifiedTs("g1"), null);
  s.setVerifiedTs("g1", 100);
  assert.equal(s.verifiedTs("g1"), 100);
  s.setVerifiedTs("g1", 200);
  assert.equal(s.verifiedTs("g1"), 200);
  assert.equal(s.verifiedTs("g2"), null);
});
test("markUndone đánh dấu, không xóa; mã không tồn tại thì không ném", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "undo-"));
  const file = path.join(dir, "m.sqlite");
  const st = openStore(file);
  try {
    st.save(toRow(msg("100")), "live");
    st.markUndone("g1", "100");
    assert.equal(st.count(), 1);
    assert.doesNotThrow(() => st.markUndone("g1", "nope"));
    const db = new DatabaseSync(file);
    assert.equal(db.prepare("SELECT undone FROM messages WHERE msg_id = '100'").get().undone, 1);
    db.close();
  } finally { st.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
test("backupIfDue: tạo khi chưa có, bỏ qua khi đã có, giữ 7 file mới nhất", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bak-"));
  try {
    s.save(toRow(msg("100")), "live");
    for (let d = 20; d <= 27; d++) fs.writeFileSync(path.join(dir, `2026-11-${d}.sqlite`), "x");
    assert.equal(backupIfDue(s, dir, "2026-12-03"), true);
    const files = fs.readdirSync(dir).sort();
    assert.equal(files.length, 7);
    assert.ok(files.includes("2026-12-03.sqlite"));
    assert.ok(!files.includes("2026-11-20.sqlite") && !files.includes("2026-11-21.sqlite"));
    assert.equal(backupIfDue(s, dir, "2026-12-03"), false);
    // bản sao lưu mở được và chứa dữ liệu
    const b = openStore(path.join(dir, "2026-12-03.sqlite"));
    assert.equal(b.count(), 1);
    b.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test("toRow nhận diện thu hồi qua content.deleteMsg như zca-js, không cần msgType", () => {
  assert.deepEqual(
    toRow(msg("103", { content: { deleteMsg: 1, globalMsgId: 100 } })), { undoOf: "100", group_id: "g1" });
});
test("toRow giống thu hồi nhưng thiếu globalMsgId thì lưu như tin thường", () => {
  for (const m of [msg("104", { msgType: "chat.undo", content: {} }), msg("105", { content: { deleteMsg: 1 } })]) {
    const r = toRow(m);
    assert.equal(r.undoOf, undefined);
    assert.ok(r.msg_id);
  }
});
test("toRow: ts rỗng, bằng 0, âm hoặc không phải số thì null", () => {
  for (const ts of [null, "", "  ", "abc", 0, "0", -5, true, false])
    assert.equal(toRow(msg("6", { ts })).ts, null, `ts = ${JSON.stringify(ts)}`);
  assert.equal(toRow(msg("6", { ts: "1764750000000" })).ts, 1764750000000);
});

// store mở trên file thật để một kết nối thứ hai chèn dữ liệu bằng SQL thuần
const withFile = (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "perm-"));
  const file = path.join(dir, "m.sqlite");
  const opened = [];
  const open = () => { const st = openStore(file); opened.push(st); return st; };
  try { fn(file, open); } finally {
    for (const st of opened) try { st.close(); } catch {} // a failed assertion must not leave the file locked
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
test("canAsk: đúng group, '*', group khác, người lạ", () => withFile((file, open) => {
  const st = open();
  const raw = new DatabaseSync(file);
  raw.prepare("INSERT INTO permissions (user_id, group_id) VALUES (?, ?)").run("u1", "g1");
  raw.prepare("INSERT INTO permissions (user_id, group_id) VALUES (?, ?)").run("u2", "*");
  raw.close();
  assert.equal(st.canAsk("u1", "g1"), true);
  assert.equal(st.canAsk("u1", "g2"), false);
  assert.equal(st.canAsk("u2", "g9"), true);
  assert.equal(st.canAsk("u3", "g1"), false);
}));
test("recentTexts: loại group khác, tin thu hồi, text null, tin cũ; sắp theo ts rồi msg_id", () => {
  const save = (id, o) => s.save(toRow(msg(id, o)), "live");
  save("3", { ts: "300", content: "c" }); save("2", { ts: "300", content: "b" }); save("1", { ts: "200", content: "a" });
  save("4", { ts: "400", g: "g2" });
  save("5", { ts: "500", content: { href: "x" } });
  save("6", { ts: "600" }); s.markUndone("g1", "6");
  save("7", { ts: "100" });
  assert.deepEqual(s.recentTexts("g1", 200), [
    { ts: 200, sender_id: "u1", sender_name: "An", text: "a" }, { ts: 300, sender_id: "u1", sender_name: "An", text: "b" }, { ts: 300, sender_id: "u1", sender_name: "An", text: "c" }]);
});
test("senders: mỗi tài khoản một dòng với tên mới nhất, chỉ group được hỏi, bỏ người không có tên", () => {
  const save = (id, { uid, dName, ...o }) => { const m = msg(id, o); Object.assign(m.data, { uidFrom: uid, dName }); s.save(toRow(m), "live"); };
  save("s1", { ts: "100", uid: "u1", dName: "Tên cũ" }); save("s2", { ts: "300", uid: "u1", dName: "Tên mới" }); save("s3", { ts: "200", uid: "u1", dName: "Tên giữa" });
  save("s4", { ts: "100", uid: "u2", dName: null }); save("s5", { ts: "100", uid: "u3", dName: "Khác", g: "g2" });
  assert.deepEqual(s.senders("g1"), [{ sender_id: "u1", sender_name: "Tên mới" }]);
});
test("recentTexts có limit: chỉ trả limit tin mới nhất, vẫn tăng dần theo ts rồi msg_id", () => {
  const save = (id, ts) => s.save(toRow(msg(id, { ts: String(ts), content: `t${id}` })), "live");
  save("1", 100); save("2", 200); save("4", 300); save("3", 300); save("5", 400);
  assert.deepEqual(s.recentTexts("g1", 0, 3).map((r) => r.text), ["t3", "t4", "t5"]);
  assert.deepEqual(s.recentTexts("g1", 0, 10).map((r) => r.text), ["t1", "t2", "t3", "t4", "t5"]);
  assert.equal(s.recentTexts("g1", 0).length, 5);
});
test("recentTexts mặc định tối đa 7000 tin", () => {
  for (let i = 1; i <= 7002; i++) s.save(toRow(msg(String(i), { ts: String(i) })), "live");
  const r = s.recentTexts("g1", 0);
  assert.equal(r.length, 7000);
  assert.deepEqual([r[0].ts, r.at(-1).ts], [3, 7002]);
});
test("staleGroups và setGroupName", () => {
  assert.deepEqual(s.staleGroups(["a", "b"], 100), ["a", "b"]);
  s.setGroupName("a", "Nhóm A", 200);
  s.setGroupName("b", null, 50);
  assert.deepEqual(s.staleGroups(["a", "b", "c"], 100), ["b", "c"]);
  s.setGroupName("b", null, 300);
  assert.deepEqual(s.staleGroups(["a", "b"], 100), []);
  assert.deepEqual(s.staleGroups([], 100), []);
  s.setGroupName("d", "x", 100);
  assert.deepEqual(s.staleGroups(["d"], 100), []); // updated_ts = mốc thì chưa cũ
});
test("activeGroups: mỗi group có tin một dòng, mới nhất trước, tên từ bảng groups hoặc null; group chỉ có tên mà chưa có tin thì không có", () => {
  s.save(toRow(msg("1", { g: "g1", ts: "1000" })), "live");
  s.save(toRow(msg("2", { g: "g2", ts: "2000" })), "live");
  s.save(toRow(msg("3", { g: "g1", ts: "3000" })), "live");
  s.setGroupName("g2", "Nhóm B", 1);
  s.setGroupName("g9", "Trống", 1);
  assert.deepEqual(s.activeGroups(), [
    { group_id: "g1", name: null, last_ts: 3000 },
    { group_id: "g2", name: "Nhóm B", last_ts: 2000 },
  ]);
});
test("setGroupName ghi đúng name và updated_ts; gọi lần hai ghi đè; null được lưu", () => withFile((file, open) => {
  const st = open();
  const raw = new DatabaseSync(file);
  const row = (id) => raw.prepare("SELECT name, updated_ts FROM groups WHERE group_id = ?").get(id);
  try {
    st.setGroupName("a", "Nhóm A", 10);
    assert.deepEqual({ ...row("a") }, { name: "Nhóm A", updated_ts: 10 });
    st.setGroupName("a", "Nhóm B", 20);
    assert.deepEqual({ ...row("a") }, { name: "Nhóm B", updated_ts: 20 });
    st.setGroupName("n", null, 30);
    assert.deepEqual({ ...row("n") }, { name: null, updated_ts: 30 });
    st.setGroupName("a", null, 40);
    assert.deepEqual({ ...row("a") }, { name: null, updated_ts: 40 });
  } finally { raw.close(); }
}));
test("mở lại DB giai đoạn 1 chỉ có messages và sync: thêm bảng mới, giữ dòng cũ", () => withFile((file, open) => {
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE messages (group_id TEXT, msg_id TEXT, sender_id TEXT, sender_name TEXT, ts INTEGER, type TEXT,
    text TEXT, raw TEXT NOT NULL, undone INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL, PRIMARY KEY (group_id, msg_id));
    CREATE TABLE sync (group_id TEXT PRIMARY KEY, verified_ts INTEGER NOT NULL);
    INSERT INTO messages (group_id, msg_id, ts, text, raw, source) VALUES ('g1', '1', 10, 'cũ', '{}', 'live');
    INSERT INTO sync (group_id, verified_ts) VALUES ('g1', 99);`);
  old.close();
  const st = open();
  assert.equal(st.count(), 1);
  assert.equal(st.verifiedTs("g1"), 99);
  assert.equal(st.canAsk("u", "g1"), false);
  assert.equal(st.recentTexts("g1", 0).length, 1);
  st.setGroupName("g1", "N", 5);
}));

test("deadlines: lưu cùng memo; trùng thì không thêm; đóng theo mã chỉ trong group đó; hạn cũ hơn before thì bỏ; đọc từ một ngày, gần nhất trước", () => {
  s.setMemo("g1", "m", 1, { add: [{ due: "2026-12-23", text: "An: thuế" }, { due: "2026-12-11", text: "Bình: báo cáo" }, { due: "2026-12-23", text: "An: thuế" }] });
  s.setMemo("g2", "m", 1, { add: [{ due: "2026-12-20", text: "khác" }] });
  assert.deepEqual(s.deadlines("g1"), [{ id: 2, due: "2026-12-11", text: "Bình: báo cáo" }, { id: 1, due: "2026-12-23", text: "An: thuế" }]);
  assert.deepEqual(s.deadlines("g1", "2026-12-12").map((d) => d.id), [1]);
  s.setMemo("g1", "m2", 2, { close: [3, 99] }); // 3 is g2's
  assert.deepEqual([s.deadlines("g1").length, s.deadlines("g2").length], [2, 1]);
  s.setMemo("g1", "m3", 3, { close: [1], add: [{ due: "2026-12-24", text: "An: thuế" }, { due: "2026-11-01", text: "quá cũ" }], before: "2026-12-12" });
  assert.deepEqual(s.deadlines("g1").map((d) => [d.due, d.text]), [["2026-12-24", "An: thuế"]]);
  assert.deepEqual([s.memo("g1").text, s.deadlines("g2").length], ["m3", 1]);
  s.setMemo("g1", "m4", 4); // a memo alone changes no deadline
  assert.equal(s.deadlines("g1").length, 1);
});
