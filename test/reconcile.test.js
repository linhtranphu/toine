import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { toRow, openStore } from "../src/store.js";
import { reconcile } from "../src/reconcile.js";

const NOW = 1_800_000_000_000;
const T0 = NOW - 3_600_000;
const DEAF = 120_000;
const DAY = 86_400_000;

const msg = (id, ts, { g = "g1", msgType = "webchat", content = "tin" } = {}) => ({
  type: 1, threadId: g, isSelf: false,
  data: { msgId: id, uidFrom: "u1", dName: "An", ts: ts === null ? null : String(ts), msgType, content },
});
// m1..mN, m<i> at tsOf(i); m<N> newest
const cloud = (n, tsOf, g = "g1") => Array.from({ length: n }, (_, i) => msg(`m${i + 1}`, tsOf(i + 1), { g }));
const at = (i) => T0 + i * 1000;

// groups: { [groupId]: GroupMessage[] oldest -> newest }; served newest-first, 50 per page
function fakeApi(groups, { failGroup, events } = {}) {
  const calls = [];
  return {
    calls,
    async getAllGroups() { return { gridVerMap: Object.fromEntries(Object.keys(groups).map((g) => [g, "1"])) }; },
    async getCloudMessage(groupId, lastMsgId, opts) {
      calls.push({ groupId, lastMsgId, isOld: opts.isOld });
      events?.push("api");
      if (groupId === failGroup) throw new Error("boom");
      const all = groups[groupId];
      const end = lastMsgId === undefined ? all.length : all.findIndex((m) => m.data.msgId === lastMsgId);
      const page = all.slice(Math.max(0, end - 50), end).reverse();
      return { groupMsgs: page, lastMsgId: page.at(-1)?.data.msgId, hasMore: end - 50 > 0 ? 1 : 0, isOld: 1, isFiltered: 0 };
    },
  };
}
const scripted = (...steps) => {
  const calls = [];
  return {
    calls,
    async getAllGroups() { return { gridVerMap: { g1: "1" } }; },
    async getCloudMessage(groupId, lastMsgId, opts) {
      calls.push({ lastMsgId, isOld: opts.isOld });
      const step = steps[calls.length - 1];
      if (step instanceof Error) throw step;
      return step;
    },
  };
};

let s, sleeps, events;
const sleep = async (ms) => { sleeps.push(ms); events.push("sleep"); };
const run = (api, opts = {}) => reconcile({ api, store: s, toRow, live: false, now: () => NOW, sleep, ...opts });
const seed = (msgs) => { for (const m of msgs) s.save(toRow(m), "live"); };

beforeEach(() => { s = openStore(":memory:"); sleeps = []; events = []; });
afterEach(() => s.close());

test("group đã đủ tin: một lời gọi, inserted 0", async () => {
  const msgs = cloud(5, at);
  seed(msgs);
  s.setVerifiedTs("g1", NOW - 1_000_000);
  const api = fakeApi({ g1: msgs });
  const r = await run(api);
  assert.equal(api.calls.length, 1);
  assert.deepEqual(r, { inserted: 0, deaf: false, failedGroups: [] });
});

test("lấp lỗ hổng nằm sau tin trực tiếp mới hơn", async () => {
  const msgs = cloud(10, at);
  seed([...msgs.slice(0, 4), ...msgs.slice(8)]);
  s.setVerifiedTs("g1", at(4) + 500);
  const saved = [];
  const store = { ...s, save: (row, src) => { const ok = s.save(row, src); if (ok) saved.push([row.msg_id, src]); return ok; } };
  const r = await run(fakeApi({ g1: msgs }), { store });
  assert.equal(r.inserted, 4);
  assert.deepEqual(saved, [["m8", "backfill"], ["m7", "backfill"], ["m6", "backfill"], ["m5", "backfill"]]);
  assert.equal(s.count("g1"), 10);
});

test("lỗ hổng nằm sau hơn 50 tin trực tiếp mới hơn vẫn được lấp", async () => {
  const msgs = cloud(120, at);
  seed(msgs.slice(60)); // 60 tin mới nhất
  s.setVerifiedTs("g1", at(10) + 500); // cũ hơn tin thứ 100 tính từ mới nhất (m21)
  const api = fakeApi({ g1: msgs });
  const r = await run(api);
  assert.equal(api.calls.length, 3); // trang 1 toàn tin đã có nhưng không dừng
  assert.equal(r.inserted, 60);
  assert.equal(s.count("g1"), 120);
});

test("lùi nhiều trang, truyền lại lastMsgId và isOld của trang trước", async () => {
  const api = fakeApi({ g1: cloud(120, at) });
  const r = await run(api);
  assert.equal(api.calls.length, 3);
  assert.equal(r.inserted, 120);
  assert.deepEqual(api.calls.map((c) => [c.lastMsgId, c.isOld]), [[undefined, false], ["m71", 1], ["m21", 1]]);
});

test("dừng khi tin cũ nhất của trang đã cũ hơn mốc", async () => {
  s.setVerifiedTs("g1", at(120) + 500); // trong trang 2 (m101..m150)
  const api = fakeApi({ g1: cloud(200, at) });
  await run(api);
  assert.equal(api.calls.length, 2);
});

test("chưa có mốc: lùi tới trần 7 ngày rồi dừng", async () => {
  // 300 tin cách nhau 1 giờ; trang 4 có tin cũ nhất già 199h > 168h
  const api = fakeApi({ g1: cloud(300, (i) => NOW - (300 - i) * 3_600_000) });
  await run(api);
  assert.equal(api.calls.length, 4);
});

test("dừng khi hasMore = 0, khi trang rỗng, khi lastMsgId không đổi, khi lỗi mã -69", async () => {
  const page = (ids, hasMore, lastMsgId) => ({
    groupMsgs: ids.map((id) => msg(id, NOW - 1000)), lastMsgId, hasMore, isOld: 0, isFiltered: 0,
  });

  let api = scripted(page(["a"], 0, "a"));
  await run(api);
  assert.equal(api.calls.length, 1, "hasMore = 0");

  api = scripted({ groupMsgs: [], lastMsgId: undefined, hasMore: 1, isOld: 0, isFiltered: 0 });
  await run(api);
  assert.equal(api.calls.length, 1, "trang rỗng");

  api = scripted(page(["b"], 1, "b"), page(["b"], 1, "b"), page(["c"], 1, "c"));
  await run(api);
  assert.equal(api.calls.length, 2, "lastMsgId không đổi");

  const err = Object.assign(new Error("hết"), { code: -69 });
  api = scripted(page(["d"], 1, "d"), err, page(["e"], 1, "e"));
  const r = await run(api);
  assert.equal(api.calls.length, 2, "lỗi -69");
  assert.deepEqual(r.failedGroups, []);
  assert.equal(s.verifiedTs("g1"), NOW - DEAF, "-69 vẫn là kết thúc bình thường");
});

test("group xong không lỗi: mốc mới = thời điểm bắt đầu lần chạy − deafAfterMs", async () => {
  await run(fakeApi({ g1: cloud(5, at) }));
  assert.equal(s.verifiedTs("g1"), NOW - DEAF);
});

test("group lỗi giữa chừng: mốc giữ nguyên", async () => {
  s.setVerifiedTs("g1", 12345);
  const page = { groupMsgs: [msg("a", NOW - 1000)], lastMsgId: "a", hasMore: 1, isOld: 0, isFiltered: 0 };
  const r = await run(scripted(page, new Error("mạng đứt")));
  assert.equal(s.verifiedTs("g1"), 12345);
  assert.deepEqual(r.failedGroups, ["g1"]);
});

test("tin thu hồi trong trang: gọi markUndone, không lưu như tin thường", async () => {
  const msgs = [msg("m1", at(1)), msg("u1", at(2), { msgType: "chat.undo", content: { globalMsgId: "m1" } })];
  const undone = [];
  const store = { ...s, markUndone: (g, id) => { undone.push([g, id]); s.markUndone(g, id); } };
  const r = await run(fakeApi({ g1: msgs }), { store });
  assert.deepEqual(undone, [["g1", "m1"]]);
  assert.equal(r.inserted, 1);
  assert.equal(s.count("g1"), 1);
});

test("deaf: live = true, group đã có mốc, tìm thấy tin thiếu cũ hơn 2 phút", async () => {
  s.setVerifiedTs("g1", NOW - 1_000_000);
  const r = await run(fakeApi({ g1: [msg("m1", NOW - 300_000)] }), { live: true });
  assert.equal(r.inserted, 1);
  assert.equal(r.deaf, true);
});

test("không deaf: tin thiếu mới dưới 2 phút", async () => {
  s.setVerifiedTs("g1", NOW - 1_000_000);
  const r = await run(fakeApi({ g1: [msg("m1", NOW - 60_000)] }), { live: true });
  assert.equal(r.inserted, 1);
  assert.equal(r.deaf, false);
});

test("không deaf: live = false", async () => {
  s.setVerifiedTs("g1", NOW - 1_000_000);
  const r = await run(fakeApi({ g1: [msg("m1", NOW - 300_000)] }), { live: false });
  assert.equal(r.inserted, 1);
  assert.equal(r.deaf, false);
});

test("không deaf: group mới, chưa có mốc", async () => {
  const r = await run(fakeApi({ g1: [msg("m1", NOW - 300_000)] }), { live: true });
  assert.ok(r.inserted > 0);
  assert.equal(r.deaf, false);
});

test("tin không có ts: vẫn được lưu nhưng không tính vào oldest và deaf", async () => {
  s.setVerifiedTs("g1", NOW - 1_000_000);
  const page = { groupMsgs: [msg("a", null)], lastMsgId: "a", hasMore: 1, isOld: 0, isFiltered: 0 };
  const api = scripted(page, { groupMsgs: [], lastMsgId: undefined, hasMore: 0, isOld: 0, isFiltered: 0 });
  const r = await run(api, { live: true });
  assert.equal(r.inserted, 1);
  assert.equal(r.deaf, false);
  assert.equal(api.calls.length, 2); // oldest không bị coi là 0 nên không dừng sớm
});

test("một tin hỏng không làm mất các tin khác trong trang", async () => {
  const bad = (m) => { if (m.data.msgId === "m2") throw new Error("hỏng"); return toRow(m); };
  const r = await run(fakeApi({ g1: cloud(3, at) }), { toRow: bad });
  assert.equal(r.inserted, 2);
  assert.deepEqual(r.failedGroups, []);
});

test("một group ném lỗi: các group khác vẫn chạy, group lỗi nằm trong failedGroups", async () => {
  const api = fakeApi({ g1: cloud(3, at, "g1"), g2: cloud(3, at, "g2"), g3: cloud(3, at, "g3") }, { failGroup: "g2" });
  const r = await run(api);
  assert.equal(r.inserted, 6);
  assert.deepEqual(r.failedGroups, ["g2"]);
  assert.equal(s.verifiedTs("g1"), NOW - DEAF);
  assert.equal(s.verifiedTs("g2"), null);
  assert.equal(s.verifiedTs("g3"), NOW - DEAF);
});

test("getAllGroups hỏng thì reconcile ném lỗi", async () => {
  const api = { getAllGroups: async () => { throw new Error("không lấy được"); } };
  await assert.rejects(run(api), /không lấy được/);
});

test("sleep(pageDelayMs) được gọi giữa các lời gọi API", async () => {
  await run(fakeApi({ g1: cloud(120, at) }, { events }), { pageDelayMs: 7 });
  assert.deepEqual(events, ["api", "sleep", "api", "sleep", "api", "sleep"]);
  assert.deepEqual(sleeps, [7, 7, 7]);
});
