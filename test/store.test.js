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
