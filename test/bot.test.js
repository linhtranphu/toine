import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { openStore } from "../src/store.js";
import { startBot } from "../src/bot.js";

const MIN = 60_000;
const NOW = new Date(2026, 11, 3, 9, 0, 0).getTime(); // local time: backup file is named by the local date
const OK = { inserted: 0, deaf: false, failedGroups: [], truncatedGroups: [] };
const COOKIES = [{ key: "zpw_sek", value: "v", domain: "zalo.me" }];

// promise continuations run on the microtask queue; setImmediate is not mocked
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

const groupMsg = (id, { g = "g1", content = "tin", msgType = "webchat" } = {}) => ({
  type: 1, threadId: g, isSelf: false,
  data: { msgId: id, uidFrom: "u1", dName: "An", ts: String(NOW - 1000), msgType, content },
});

// reconcile: a function, or omitted for one that records `live` and succeeds at once
// stat: fake fs.statSync for credentials.json; the default says the file does not exist.
// apiExtra: extra/overriding fake api methods. consider: the fake asker's consider (default records its calls).
// sleep records its ms and resolves at once.
function setup(t, { reconcile, saveCredentials, backupIfDue, stat, notifyHangs = false, apiExtra = {}, consider, considerDirect, remind } = {}) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: NOW });
  t.mock.method(console, "log", () => {});
  const errors = t.mock.method(console, "error", () => {});

  const listener = new EventEmitter();
  listener.start = t.mock.fn();
  listener.stop = t.mock.fn();
  const api = {
    listener,
    getOwnId: () => "me",
    getCookie: () => ({ toJSON: () => ({ version: "tough-cookie@5", cookies: COOKIES }) }),
    getContext: () => ({ secretKey: "bí mật", settings: { features: { socket: { ping_interval: 30000 } } } }),
    getAllGroups: async () => ({ gridVerMap: {} }),
    getCloudMessage: async () => ({ groupMsgs: [], hasMore: 0 }),
    ...apiExtra,
  };
  const store = openStore(":memory:");
  const failures = [];
  const oks = [];
  const notify = (text) => { failures.push(text); return notifyHangs ? new Promise(() => {}) : Promise.resolve(); };
  notify.ok = (text = "") => { oks.push(text); return Promise.resolve(); };
  const exits = [];
  const runs = [];
  const saves = [];
  const backups = [];
  const considers = [];
  const directs = [];
  const askerArgs = [];
  const claudeCalls = [];
  const sleeps = [];
  const bot = startBot({
    api, store, notify,
    config: {
      credentialsPath: "/d/credentials.json", backupDir: "/d/backups", healthcheckUrl: "https://hc/secret",
      envPath: "/d/.env", claudeConfigDir: "/d/claude", adminEnvPath: "/a/.env",
    },
    creds: { cookie: [], imei: "imei-1", userAgent: "ua-1" },
    exit: (code) => exits.push(code),
    deps: {
      reconcile: reconcile ?? (async ({ live }) => { runs.push(live); return OK; }),
      saveCredentials: saveCredentials ?? ((p, c) => saves.push([p, c])),
      backupIfDue: backupIfDue ?? ((...a) => backups.push(a)),
      stat: stat ?? (() => undefined),
      sleep: async (ms) => { sleeps.push(ms); },
      askClaude: async (o) => { claudeCalls.push(o); return "đáp"; },
      createAsker: (o) => { askerArgs.push(o); return { consider: consider ?? ((m, r) => considers.push([m, r])), considerDirect: considerDirect ?? ((m) => directs.push(m)), remind: remind ?? (() => true) }; },
    },
  });
  t.after(() => bot.stop());
  const heartbeats = () => oks.filter((x) => x === "").length;
  const errorLines = () => errors.mock.calls.map((c) => c.arguments.join(" "));
  return {
    bot, api, listener, store, failures, oks, exits, runs, saves, backups, heartbeats, errorLines,
    considers, directs, askerArgs, claudeCalls, sleeps,
  };
}

// credentials.json on a fake disk: the bot's own saves bump its mtime, like a real write.
function fakeDisk(mtimeMs = 1000) {
  const disk = { mtimeMs, stats: [] };
  disk.stat = (p) => { disk.stats.push(p); return disk.mtimeMs === null ? undefined : { mtimeMs: disk.mtimeMs }; };
  disk.saveCredentials = (p, c) => { disk.saved = (disk.saved ?? 0) + 1; disk.mtimeMs = (disk.mtimeMs ?? 0) + 7; };
  return disk;
}
const REPLACED = "credentials.json đã được thay từ bên ngoài, không ghi đè";

// a reconcile whose runs the test settles one by one
function controlled() {
  const pending = [];
  const fn = ({ live }) => new Promise((resolve, reject) => pending.push({ live, resolve, reject }));
  return { fn, pending };
}

// ---------- Sự kiện ----------

test("tin nhóm được lưu với source live; tin không phải nhóm bị bỏ qua", (t) => {
  const b = setup(t);
  t.mock.method(b.store, "save");
  b.listener.emit("message", groupMsg("m1"));
  b.listener.emit("message", { ...groupMsg("m2"), type: 0 });
  assert.equal(b.store.count(), 1);
  assert.equal(b.store.save.mock.calls[0].arguments[1], "live");
  assert.equal(b.store.save.mock.callCount(), 1);
});

test("tin dạng thu hồi đánh dấu tin gốc đã thu hồi", (t) => {
  const b = setup(t);
  t.mock.method(b.store, "markUndone");
  b.listener.emit("message", groupMsg("m1"));
  b.listener.emit("message", groupMsg("m9", { msgType: "chat.undo", content: { deleteMsg: 1, globalMsgId: 111 } }));
  assert.deepEqual(b.store.markUndone.mock.calls.map((c) => c.arguments), [["g1", "111"]]);
  assert.equal(b.store.count(), 1);
});

test("sự kiện undo của nhóm đánh dấu tin gốc; undo không phải nhóm thì không làm gì", (t) => {
  const b = setup(t);
  t.mock.method(b.store, "markUndone");
  b.listener.emit("undo", { isGroup: true, threadId: "g1", data: { content: { globalMsgId: 123 } } });
  b.listener.emit("undo", { isGroup: false, threadId: "u1", data: { content: { globalMsgId: 456 } } });
  assert.deepEqual(b.store.markUndone.mock.calls.map((c) => c.arguments), [["g1", "123"]]);
});

test("handler ném lỗi → notify 'lỗi xử lý sự kiện', tin sau vẫn được lưu", (t) => {
  const b = setup(t);
  t.mock.method(b.store, "save", () => { throw new Error("hỏng"); }, { times: 1 });
  b.listener.emit("message", groupMsg("m1"));
  b.listener.emit("message", groupMsg("m2"));
  assert.equal(b.failures.length, 1);
  assert.match(b.failures[0], /lỗi xử lý sự kiện: Error: hỏng/);
  assert.equal(b.store.count(), 1);
});

test("group_event: bot bị đưa ra → notify; thành viên khác → không", (t) => {
  const b = setup(t);
  b.listener.emit("group_event", { type: "remove_member", threadId: "g7", isSelf: false, data: { updateMembers: [{ id: "u2" }] } });
  b.listener.emit("group_event", { type: "join", threadId: "g7", isSelf: true, data: { updateMembers: [{ id: "me" }] } });
  assert.deepEqual(b.failures, []);
  b.listener.emit("group_event", { type: "remove_member", threadId: "g7", isSelf: false, data: { updateMembers: [{ id: "me" }] } });
  b.listener.emit("group_event", { type: "leave", threadId: "g8", isSelf: true, data: {} }); // no updateMembers: isSelf decides
  assert.equal(b.failures.length, 2);
  assert.match(b.failures[0], /đã bị đưa ra khỏi group g7/);
  assert.match(b.failures[1], /đã bị đưa ra khỏi group g8/);
});

test("group_event: tài khoản bot xóa người khác (isSelf do là người thực hiện) → không báo", (t) => {
  const b = setup(t);
  b.listener.emit("group_event", { type: "remove_member", threadId: "g7", isSelf: true, data: { sourceId: "me", updateMembers: [{ id: "u2" }] } });
  b.listener.emit("group_event", { type: "block_member", threadId: "g7", isSelf: true, data: { sourceId: "me", updateMembers: [] } });
  assert.deepEqual(b.failures, []);
});

test("không có connected nào trong 2 phút đầu → notify 'mất kết nối quá 2 phút'", (t) => {
  const b = setup(t);
  t.mock.timers.tick(2 * MIN - 1);
  assert.deepEqual(b.failures, []);
  t.mock.timers.tick(1);
  assert.equal(b.failures.length, 1);
  assert.match(b.failures[0], /mất kết nối quá 2 phút/);
  t.mock.timers.tick(10 * MIN);
  assert.equal(b.failures.length, 1);
});

test("connected trước 2 phút đầu → không notify", async (t) => {
  const b = setup(t);
  t.mock.timers.tick(MIN);
  b.listener.emit("connected");
  t.mock.timers.tick(10 * MIN);
  await flush();
  assert.deepEqual(b.failures, []);
});

test("disconnected rồi im 2 phút → đúng một notify 'mất kết nối quá 2 phút'", (t) => {
  const b = setup(t);
  b.listener.emit("connected");
  b.listener.emit("disconnected", 1006, "");
  b.listener.emit("disconnected", 1006, "");
  t.mock.timers.tick(2 * MIN);
  b.listener.emit("disconnected", 1006, "");
  t.mock.timers.tick(10 * MIN);
  assert.equal(b.failures.length, 1);
  assert.match(b.failures[0], /mất kết nối quá 2 phút \(mã 1006\)/);
});

test("disconnected rồi connected trong 2 phút → không notify gì", async (t) => {
  const b = setup(t);
  b.listener.emit("disconnected", 1006, "");
  t.mock.timers.tick(MIN);
  b.listener.emit("connected");
  t.mock.timers.tick(5 * MIN);
  await flush();
  assert.deepEqual(b.failures, []);
  assert.ok(!b.oks.includes("đã kết nối lại"));
});

test("sau khi đã báo rớt, connected (đối soát đang ổn) → notify.ok('đã kết nối lại')", async (t) => {
  const b = setup(t);
  b.listener.emit("connected");
  await flush();
  b.listener.emit("disconnected", 1006, "");
  t.mock.timers.tick(2 * MIN);
  b.listener.emit("connected");
  assert.deepEqual(b.oks, ["đã kết nối lại"]);
});

test("sau khi đã báo rớt, connected khi đối soát chưa ổn → không notify.ok", async (t) => {
  const b = setup(t);
  t.mock.timers.tick(2 * MIN); // never connected: reported, reconcile never succeeded
  b.listener.emit("connected");
  await flush();
  assert.deepEqual(b.oks, []);
});

test("closed 3000 → notify 'đang được mở ở nơi khác' rồi exit(1)", async (t) => {
  const b = setup(t);
  b.listener.emit("closed", 3000, "");
  await flush();
  assert.match(b.failures[0], /đang được mở ở nơi khác/);
  assert.deepEqual(b.exits, [1]);
});

test("disconnected 3000 (thư viện sẽ thử lại) → cũng notify 'đang được mở ở nơi khác' rồi exit(1)", async (t) => {
  const b = setup(t);
  b.listener.emit("connected");
  b.listener.emit("disconnected", 3000, "");
  await flush();
  assert.deepEqual(b.failures, ["tài khoản đang được mở ở nơi khác (Zalo Web?)"]);
  assert.deepEqual(b.exits, [1]);
});

test("listener error là Error → notify chỉ tên lỗi, không có message", async (t) => {
  const b = setup(t);
  b.listener.emit("error", new SyntaxError("Unexpected token in JSON: SECRET nội dung"));
  assert.deepEqual(b.failures, ["lỗi listener: SyntaxError"]);
  const logged = [...console.log.mock.calls, ...console.error.mock.calls].map((c) => c.arguments.join(" ")).join("\n");
  assert.doesNotMatch(logged, /SECRET/);
});

test("listener error không phải Error → không notify, chỉ log 'lỗi websocket'", (t) => {
  const b = setup(t);
  b.listener.emit("error", { type: "error", message: "SECRET" });
  assert.deepEqual(b.failures, []);
  const logged = console.error.mock.calls.map((c) => c.arguments.join(" ")).join("\n");
  assert.match(logged, /lỗi websocket/);
  assert.doesNotMatch(logged, /SECRET/);
});

test("listener error (cả hai loại) → lần đối soát sau live false", async (t) => {
  const b = setup(t);
  b.listener.emit("connected"); await flush();             // false
  t.mock.timers.tick(15 * MIN); await flush();            // true
  b.listener.emit("error", new SyntaxError("x"));
  t.mock.timers.tick(15 * MIN); await flush();            // false
  t.mock.timers.tick(15 * MIN); await flush();            // true
  b.listener.emit("error", { type: "error" });
  t.mock.timers.tick(15 * MIN); await flush();            // false
  assert.deepEqual(b.runs, [false, true, false, true, false]);
});

test("closed mã khác → notify 'kết nối đóng hẳn' rồi exit(1)", async (t) => {
  const b = setup(t);
  b.listener.emit("closed", 1006, "");
  await flush();
  assert.match(b.failures[0], /kết nối đóng hẳn \(mã 1006\)/);
  assert.deepEqual(b.exits, [1]);
});

test("listener.start gọi một lần với retryOnClose; bot không gọi listener.stop", async (t) => {
  const b = setup(t);
  assert.equal(b.listener.start.mock.callCount(), 1);
  assert.deepEqual(b.listener.start.mock.calls[0].arguments, [{ retryOnClose: true }]);
  b.listener.emit("connected");
  b.listener.emit("disconnected", 1006, "");
  b.listener.emit("closed", 1006, "");
  await flush();
  b.bot.stop();
  assert.equal(b.listener.stop.mock.callCount(), 0);
});

test("log cấu hình socket chỉ in phần socket", (t) => {
  const b = setup(t);
  const logged = console.log.mock.calls.map((c) => c.arguments.join(" ")).join("\n");
  assert.match(logged, /ping_interval/);
  assert.doesNotMatch(logged, /bí mật|hc\/secret/);
  void b;
});

// ---------- Lịch đối soát ----------

test("connected kích hoạt đối soát; mỗi 15 phút thêm một lần", async (t) => {
  const b = setup(t);
  assert.equal(b.runs.length, 0);
  b.listener.emit("connected");
  await flush();
  assert.equal(b.runs.length, 1);
  t.mock.timers.tick(15 * MIN);
  await flush();
  assert.equal(b.runs.length, 2);
});

test("trigger đến khi đang chạy → đúng một lần chạy lại sau khi xong", async (t) => {
  const c = controlled();
  const b = setup(t, { reconcile: c.fn });
  b.listener.emit("connected");
  b.listener.emit("connected");
  b.listener.emit("connected");
  assert.equal(c.pending.length, 1);
  c.pending[0].resolve(OK);
  await flush();
  assert.equal(c.pending.length, 2);
  c.pending[1].resolve(OK);
  await flush();
  assert.equal(c.pending.length, 2);
});

test("live: false sau connected/disconnected, true khi không rớt; lần lỗi làm lần sau live false", async (t) => {
  const results = [OK, OK, OK, { ...OK, failedGroups: [{ groupId: "g1", error: "x" }] }, OK, OK];
  const lives = [];
  const b = setup(t, { reconcile: async ({ live }) => { lives.push(live); return results[lives.length - 1]; } });
  b.listener.emit("connected"); await flush();                 // 1: false
  t.mock.timers.tick(15 * MIN); await flush();                // 2: true
  b.listener.emit("disconnected", 1006, "");
  b.listener.emit("connected"); await flush();                 // 3: false (gap)
  t.mock.timers.tick(15 * MIN); await flush();                // 4: true, fails
  t.mock.timers.tick(15 * MIN); await flush();                // 5: false
  t.mock.timers.tick(15 * MIN); await flush();                // 6: true
  assert.deepEqual(lives, [false, true, false, true, false, true]);
});

test("connected lần hai đặt gapPossible → lần đối soát đó live false", async (t) => {
  const b = setup(t);
  b.listener.emit("connected"); await flush();
  t.mock.timers.tick(15 * MIN); await flush();
  b.listener.emit("connected"); await flush();
  assert.deepEqual(b.runs, [false, true, false]);
});

test("đang mất kết nối thì live luôn false, kể cả lần chạy thứ hai liên tiếp", async (t) => {
  const b = setup(t);
  b.listener.emit("connected"); await flush();
  b.listener.emit("disconnected", 1006, "");
  t.mock.timers.tick(15 * MIN); await flush();
  t.mock.timers.tick(15 * MIN); await flush();
  assert.deepEqual(b.runs, [false, false, false]);
});

test("deaf → notify 'kết nối điếc' rồi exit(1)", async (t) => {
  const b = setup(t, { reconcile: async () => ({ ...OK, deaf: true, inserted: 4 }) });
  b.listener.emit("connected");
  await flush();
  assert.match(b.failures[0], /kết nối điếc: bù được 4 tin/);
  assert.deepEqual(b.exits, [1]);
});

test("truncatedGroups không rỗng → notify 'ngừng quá 7 ngày'", async (t) => {
  const b = setup(t, { reconcile: async () => ({ ...OK, truncatedGroups: ["g1", "g2"] }) });
  b.listener.emit("connected");
  await flush();
  assert.equal(b.failures.length, 1);
  assert.match(b.failures[0], /ngừng quá 7 ngày: 2 group/);
  assert.deepEqual(b.exits, []);
});

test("3 lần đối soát không thành công liên tiếp → đúng một notify, không exit", async (t) => {
  const steps = [new Error("mạng"), { ...OK, failedGroups: [{ groupId: "g1", error: "e2" }] }, new Error("mạng"), new Error("mạng")];
  let i = 0;
  const b = setup(t, { reconcile: async () => { const s = steps[i++]; if (s instanceof Error) throw s; return s; } });
  b.listener.emit("connected"); await flush();
  for (let k = 0; k < 3; k++) { t.mock.timers.tick(15 * MIN); await flush(); }
  assert.equal(i, 4);
  const hits = b.failures.filter((x) => /đối soát thất bại 3 lần liên tiếp/.test(x));
  assert.equal(hits.length, 1);
  assert.match(hits[0], /Error: mạng/);
  assert.deepEqual(b.exits, []);
});

test("một lần thành công ở giữa đặt lại bộ đếm", async (t) => {
  const steps = [new Error("a"), new Error("b"), OK, new Error("c"), new Error("d")];
  let i = 0;
  const b = setup(t, { reconcile: async () => { const s = steps[i++]; if (s instanceof Error) throw s; return s; } });
  b.listener.emit("connected"); await flush();
  for (let k = 0; k < 4; k++) { t.mock.timers.tick(15 * MIN); await flush(); }
  assert.equal(i, 5);
  assert.deepEqual(b.failures, []);
});

test("đối soát không bao giờ xong → sau 10 phút notify 'đối soát treo' và exit(1)", async (t) => {
  const b = setup(t, { reconcile: () => new Promise(() => {}) });
  b.listener.emit("connected");
  t.mock.timers.tick(10 * MIN - 1);
  await flush();
  assert.deepEqual(b.exits, []);
  t.mock.timers.tick(1);
  await flush();
  assert.match(b.failures[0], /đối soát treo/);
  assert.deepEqual(b.exits, [1]);
});

for (const late of ["resolve", "reject"]) {
  test(`hết hạn đối soát rồi lần chạy treo mới ${late} → không die lần hai, không đổi trạng thái`, async (t) => {
    const c = controlled();
    const b = setup(t, { reconcile: c.fn });
    b.listener.emit("connected");
    t.mock.timers.tick(10 * MIN);
    await flush();
    assert.deepEqual(b.exits, [1]);
    const before = { ...b.bot.state };
    if (late === "resolve") c.pending[0].resolve({ ...OK, truncatedGroups: ["g1"] }); // không deaf: thiếu guard thì sẽ notify + đổi reconcileOk
    else c.pending[0].reject(new Error("muộn"));
    await flush();
    assert.deepEqual(b.exits, [1]);
    assert.deepEqual(b.failures, ["đối soát treo quá 10 phút"]);
    assert.deepEqual(b.bot.state, before);
  });
}

// ---------- Nhịp sống, cookie, sao lưu, dừng ----------

test("không có nhịp sống trước lần đối soát thành công đầu tiên", async (t) => {
  const c = controlled();
  const b = setup(t, { reconcile: c.fn });
  t.mock.timers.tick(5 * MIN);
  b.listener.emit("connected");
  t.mock.timers.tick(5 * MIN);
  await flush();
  assert.equal(b.heartbeats(), 0);
  c.pending[0].resolve(OK);
  await flush();
  t.mock.timers.tick(5 * MIN);
  assert.equal(b.heartbeats(), 1);
});

test("nhịp sống mỗi 5 phút khi đã kết nối và đối soát ổn; không có khi rớt", async (t) => {
  const b = setup(t);
  b.listener.emit("connected");
  await flush();
  t.mock.timers.tick(10 * MIN);
  assert.equal(b.heartbeats(), 2);
  b.listener.emit("disconnected", 1006, "");
  t.mock.timers.tick(10 * MIN);
  assert.equal(b.heartbeats(), 2);
});

test("không có nhịp sống sau một lần đối soát không thành công", async (t) => {
  const b = setup(t, { reconcile: async () => ({ ...OK, failedGroups: [{ groupId: "g1", error: "x" }] }) });
  b.listener.emit("connected");
  await flush();
  t.mock.timers.tick(5 * MIN);
  assert.equal(b.heartbeats(), 0);
});

test("lưu cookie mỗi 30 phút với cookie đã chuyển đổi", (t) => {
  const b = setup(t);
  t.mock.timers.tick(30 * MIN - 1);
  assert.equal(b.saves.length, 0);
  t.mock.timers.tick(1);
  assert.deepEqual(b.saves, [["/d/credentials.json", { cookie: COOKIES, imei: "imei-1", userAgent: "ua-1" }]]);
});

test("credentials.json không bị thay từ ngoài → lưu định kỳ và khi stop vẫn chạy", (t) => {
  const disk = fakeDisk();
  const b = setup(t, { stat: disk.stat, saveCredentials: disk.saveCredentials });
  t.mock.timers.tick(60 * MIN);
  assert.equal(disk.saved, 2);
  b.bot.stop();
  assert.equal(disk.saved, 3);
  assert.ok(disk.stats.every((p) => p === "/d/credentials.json"));
  assert.ok(!b.errorLines().includes(REPLACED));
});

test("credentials.json bị thay từ ngoài (pm2 restart sau khi admin lưu phiên) → không ghi đè, mỗi lần một dòng log cố định", (t) => {
  const disk = fakeDisk();
  const b = setup(t, { stat: disk.stat, saveCredentials: disk.saveCredentials });
  t.mock.timers.tick(30 * MIN);
  assert.equal(disk.saved, 1);
  disk.mtimeMs = 99_999; // the admin page saved a new login
  t.mock.timers.tick(30 * MIN);
  assert.equal(disk.saved, 1);
  b.bot.stop(); // SIGTERM from pm2 restart
  assert.equal(disk.saved, 1);
  assert.equal(b.errorLines().filter((l) => l === REPLACED).length, 2);
  assert.ok(!b.failures.some((f) => f.includes("phiên")), "not reported as a save failure");
});

test("credentials.json bị thay từ ngoài → die cũng không ghi đè", async (t) => {
  const disk = fakeDisk();
  const b = setup(t, { stat: disk.stat, saveCredentials: disk.saveCredentials });
  disk.mtimeMs = 2000;
  b.bot.die(1, "x");
  await flush();
  assert.deepEqual(b.exits, [1]);
  assert.equal(disk.saved, undefined);
  assert.ok(b.errorLines().includes(REPLACED));
});

test("credentials.json không có → vẫn ghi như trước", (t) => {
  const disk = fakeDisk(null);
  const b = setup(t, { stat: disk.stat, saveCredentials: disk.saveCredentials });
  t.mock.timers.tick(30 * MIN);
  assert.equal(disk.saved, 1);
  t.mock.timers.tick(30 * MIN);
  assert.equal(disk.saved, 2);
  assert.ok(!b.errorLines().includes(REPLACED));
});

test("credentials.json không có lúc khởi động, xuất hiện từ ngoài sau đó → không ghi đè", (t) => {
  const disk = fakeDisk(null);
  const b = setup(t, { stat: disk.stat, saveCredentials: disk.saveCredentials });
  disk.mtimeMs = 5000; // written by the admin page while the bot ran without a file
  b.bot.stop();
  assert.equal(disk.saved, undefined);
  assert.ok(b.errorLines().includes(REPLACED));
});

test("lưu cookie lỗi → notify 'không lưu được phiên', bot vẫn chạy", (t) => {
  let tries = 0;
  const b = setup(t, { saveCredentials: () => { tries++; throw new Error("sai dạng"); } });
  b.listener.emit("connected");
  t.mock.timers.tick(60 * MIN);
  assert.equal(tries, 2);
  assert.match(b.failures[0], /không lưu được phiên: Error: sai dạng/);
  assert.deepEqual(b.exits, []);
});

test("kiểm tra sao lưu mỗi giờ; lỗi → notify, bot vẫn chạy", (t) => {
  let tries = 0;
  const b = setup(t, { backupIfDue: (store, dir, today) => { tries++; assert.equal(dir, "/d/backups"); assert.equal(today, "2026-12-03"); throw new Error("đầy đĩa"); } });
  b.listener.emit("connected");
  t.mock.timers.tick(60 * MIN - 1);
  assert.equal(tries, 0);
  t.mock.timers.tick(1);
  assert.equal(tries, 1);
  assert.match(b.failures[0], /đầy đĩa/);
  t.mock.timers.tick(60 * MIN);
  assert.equal(tries, 2);
  assert.deepEqual(b.exits, []);
});

test("die gọi hai lần → exit một lần", async (t) => {
  const b = setup(t);
  b.bot.die(1, "một");
  b.bot.die(2, "hai");
  await flush();
  assert.deepEqual(b.exits, [1]);
  assert.deepEqual(b.failures, ["một"]);
});

test("die với notify không bao giờ xong → vẫn exit sau 10 giây", async (t) => {
  const b = setup(t, { notifyHangs: true });
  b.bot.die(1, "x");
  await flush();
  assert.deepEqual(b.exits, []);
  t.mock.timers.tick(10_000);
  await flush();
  assert.deepEqual(b.exits, [1]);
});

test("die vẫn exit khi lưu cookie và đóng store đều lỗi", async (t) => {
  const b = setup(t, { saveCredentials: () => { throw new Error("x"); } });
  b.store.close();
  b.bot.die(1, "x");
  await flush();
  assert.deepEqual(b.exits, [1]);
});

test("stop() → không còn hẹn giờ nào, handler không làm gì nữa", async (t) => {
  const b = setup(t);
  b.listener.emit("connected");
  await flush();
  b.bot.stop();
  const saves = b.saves.length;
  const runs = b.runs.length;
  const oks = b.oks.length;
  t.mock.timers.tick(60 * MIN);
  b.listener.emit("connected");
  await flush();
  assert.equal(b.runs.length, runs);
  assert.equal(b.oks.length, oks);
  assert.equal(b.saves.length, saves);
  assert.equal(b.backups.length, 0);
  assert.deepEqual(b.failures, []);
  assert.deepEqual(b.exits, []);
});

test("stop() trước 2 phút đầu → hẹn giờ báo rớt bị hủy", (t) => {
  const b = setup(t);
  b.bot.stop();
  t.mock.timers.tick(60 * MIN);
  assert.deepEqual(b.failures, []);
});

// ---------- Hỏi bot ----------

test("consider gọi đúng một lần cho tin live mới lưu; không cho tin trùng, thu hồi, không phải nhóm, lưu lỗi", (t) => {
  const b = setup(t);
  b.listener.emit("message", groupMsg("m1"));
  b.listener.emit("message", groupMsg("m1")); // trùng: save trả false
  b.listener.emit("message", groupMsg("m9", { msgType: "chat.undo", content: { deleteMsg: 1, globalMsgId: 111 } }));
  b.listener.emit("message", { ...groupMsg("m2"), type: 0 });
  t.mock.method(b.store, "save", () => { throw new Error("hỏng"); }, { times: 1 });
  b.listener.emit("message", groupMsg("m3"));
  assert.equal(b.considers.length, 1);
  const [msg, row] = b.considers[0];
  assert.equal(msg.data.msgId, "m1");
  assert.equal(row.msg_id, "m1");
  assert.equal(b.store.count(), 1);
});

test("consider ném lỗi → tin sau vẫn được lưu, không notify", (t) => {
  const b = setup(t, { consider: () => { throw new Error("SECRET"); } });
  b.listener.emit("message", groupMsg("m1"));
  b.listener.emit("message", groupMsg("m2"));
  assert.equal(b.store.count(), 2);
  assert.deepEqual(b.failures, []);
  assert.doesNotMatch(b.errorLines().join("\n"), /SECRET/);
});

test("tin riêng (type 0) → considerDirect đúng một lần với tin đó, không lưu vào store, không gọi consider; tin group vẫn như cũ", (t) => {
  const b = setup(t);
  const pm = { ...groupMsg("p1"), type: 0 };
  b.listener.emit("message", pm);
  assert.deepEqual(b.directs, [pm]);
  assert.equal(b.store.count(), 0);
  assert.equal(b.considers.length, 0);
  b.listener.emit("message", groupMsg("m1"));
  assert.equal(b.directs.length, 1);
  assert.equal(b.considers.length, 1);
  assert.equal(b.store.count(), 1);
});

test("considerDirect ném lỗi → không notify, tin group sau vẫn được lưu", (t) => {
  const b = setup(t, { considerDirect: () => { throw new Error("SECRET"); } });
  b.listener.emit("message", { ...groupMsg("p1"), type: 0 });
  b.listener.emit("message", groupMsg("m1"));
  assert.equal(b.store.count(), 1);
  assert.deepEqual(b.failures, []);
  assert.doesNotMatch(b.errorLines().join("\n"), /SECRET/);
});

test("createAsker nhận sleep của bot", (t) => {
  const b = setup(t);
  assert.equal(typeof b.askerArgs[0].sleep, "function");
});

test("asker tạo một lần, askClaude gắn sẵn ba đường dẫn của config", async (t) => {
  const b = setup(t);
  assert.equal(b.askerArgs.length, 1);
  const o = b.askerArgs[0];
  assert.equal(o.api, b.api);
  assert.equal(o.store, b.store);
  assert.equal(await o.askClaude({ system: "s", input: "i" }), "đáp");
  assert.deepEqual(b.claudeCalls, [{ envPath: "/d/.env", configDir: "/d/claude", adminEnvPath: "/a/.env", settingsPaths: undefined, system: "s", input: "i" }]);
});

// ---------- Id của chính bot ----------

const fromZero = (id) => { const m = groupMsg(id); m.data.uidFrom = "0"; return m; };

test("tin live có uidFrom '0' được lưu với sender_id là id của bot", (t) => {
  const b = setup(t);
  t.mock.method(b.store, "save");
  b.listener.emit("message", fromZero("m1"));
  b.listener.emit("message", groupMsg("m2"));
  assert.deepEqual(b.store.save.mock.calls.map((c) => c.arguments[0].sender_id), ["me", "u1"]);
  assert.equal(b.considers[0][1].sender_id, "me");
});

test("tin bù (backfill) có uidFrom '0' được lưu với sender_id là id của bot", async (t) => {
  const b = setup(t, {
    reconcile: async ({ store, toRow }) => { store.save(toRow(fromZero("m1")), "backfill"); store.save(toRow(groupMsg("m2")), "backfill"); return OK; },
  });
  t.mock.method(b.store, "save");
  b.listener.emit("connected");
  await flush();
  assert.deepEqual(b.store.save.mock.calls.map((c) => c.arguments[0].sender_id), ["me", "u1"]);
});

// ---------- Tên group ----------

const ids45 = Array.from({ length: 45 }, (_, i) => `g${i}`);
const DAY = 86_400_000;

function groupApi(ids, { info } = {}) {
  const calls = [];
  return {
    calls,
    apiExtra: {
      getAllGroups: async () => ({ gridVerMap: Object.fromEntries(ids.map((id) => [id, "1"])) }),
      getGroupInfo: async (batch) => {
        calls.push(batch);
        if (info) return info(batch);
        const gridInfoMap = Object.fromEntries(batch.filter((id) => id !== "g6").map((id) => [id, { name: `tên ${id}` }]));
        return { gridInfoMap, removedsGroup: batch.includes("g5") ? ["g5"] : [] };
      },
    },
  };
}

test("tên group: chỉ group cũ hơn 24 giờ, theo lô 20, ngủ giữa các lô; group bị xóa/thiếu → null", async (t) => {
  const g = groupApi(ids45);
  const b = setup(t, { apiExtra: g.apiExtra });
  b.store.setGroupName("g0", "cũ", NOW - DAY);     // đúng 24 giờ: chưa cũ
  b.store.setGroupName("g1", "cũ", NOW - DAY - 1); // vừa quá 24 giờ
  t.mock.method(b.store, "setGroupName");
  b.listener.emit("connected");
  await flush();
  const stale = ids45.filter((id) => id !== "g0");
  assert.deepEqual(g.calls, [stale.slice(0, 20), stale.slice(20, 40), stale.slice(40)]);
  assert.deepEqual(b.sleeps, [1500, 1500]);
  const named = Object.fromEntries(b.store.setGroupName.mock.calls.map((c) => [c.arguments[0], c.arguments]));
  assert.equal(Object.keys(named).length, 44);
  assert.deepEqual(named.g1, ["g1", "tên g1", NOW]);
  assert.deepEqual(named.g5, ["g5", null, NOW]);
  assert.deepEqual(named.g6, ["g6", null, NOW]);
  // lần đối soát sau (15 phút sau): chỉ g0 đã quá 24 giờ
  t.mock.timers.tick(15 * MIN);
  await flush();
  assert.deepEqual(g.calls.slice(3), [["g0"]]);
});

test("tên group: getGroupInfo lỗi → đúng một dòng log cố định, không notify, nhịp sống vẫn có, thử lại sau lần đối soát sau", async (t) => {
  let fail = true;
  const g = groupApi(ids45, { info: async (batch) => { if (fail) throw new Error("SECRET tên"); return { gridInfoMap: {} }; } });
  const b = setup(t, { apiExtra: g.apiExtra });
  t.mock.method(b.store, "setGroupName");
  b.listener.emit("connected");
  await flush();
  assert.equal(g.calls.length, 1); // dừng ở lô đầu tiên
  assert.deepEqual(b.errorLines(), ["không lấy được tên group"]);
  assert.deepEqual(b.failures, []);
  assert.equal(b.store.setGroupName.mock.callCount(), 0);
  assert.equal(b.bot.state.reconcileOk, true);
  t.mock.timers.tick(5 * MIN);
  assert.equal(b.heartbeats(), 1);
  fail = false;
  t.mock.timers.tick(10 * MIN);
  await flush();
  assert.equal(g.calls.length, 4);
  assert.equal(b.store.setGroupName.mock.callCount(), 45);
});

test("tên group: lô sau lỗi → các lô đã lưu vẫn còn", async (t) => {
  let n = 0;
  const g = groupApi(ids45, { info: async (batch) => { if (++n === 2) throw new Error("x"); return { gridInfoMap: {} }; } });
  const b = setup(t, { apiExtra: g.apiExtra });
  b.listener.emit("connected");
  await flush();
  assert.deepEqual(b.store.staleGroups(ids45, NOW - DAY + 1), ids45.slice(20));
  assert.deepEqual(b.errorLines(), ["không lấy được tên group"]);
});

test("tên group: chạy sau đối soát có group lỗi, không chạy sau đối soát ném lỗi", async (t) => {
  const steps = [new Error("mạng"), { ...OK, failedGroups: [{ groupId: "g1", error: "x" }] }];
  let i = 0;
  const g = groupApi(["g1"]);
  const b = setup(t, { apiExtra: g.apiExtra, reconcile: async () => { const s = steps[i++]; if (s instanceof Error) throw s; return s; } });
  b.listener.emit("connected");
  await flush();
  assert.equal(g.calls.length, 0);
  t.mock.timers.tick(15 * MIN);
  await flush();
  assert.equal(g.calls.length, 1);
});

test("tên group: không chạy chồng lên chính nó", async (t) => {
  const hangs = [];
  const g = groupApi(["g1"], { info: () => new Promise((r) => hangs.push(r)) });
  const b = setup(t, { apiExtra: g.apiExtra });
  b.listener.emit("connected");
  await flush();
  t.mock.timers.tick(15 * MIN);
  await flush();
  assert.equal(g.calls.length, 1);
  assert.equal(b.runs.length, 2);
  hangs[0]({ gridInfoMap: { g1: { name: "a" } } });
  await flush();
  assert.deepEqual(b.store.staleGroups(["g1"], NOW + 15 * MIN), ["g1"]); // lưu với now lúc bắt đầu
  assert.deepEqual(b.store.staleGroups(["g1"], NOW), []);
});

test("tên group: getGroupInfo trả về không có gridInfoMap → coi là lỗi, không ghi null đè cả lô", async (t) => {
  const g = groupApi(ids45, { info: async () => ({}) });
  const b = setup(t, { apiExtra: g.apiExtra });
  t.mock.method(b.store, "setGroupName");
  b.listener.emit("connected");
  await flush();
  assert.equal(g.calls.length, 1);
  assert.equal(b.store.setGroupName.mock.callCount(), 0);
  assert.deepEqual(b.errorLines(), ["không lấy được tên group"]);
});

test("tên group: stop trong lúc chờ getAllGroups → không đụng store, không log", async (t) => {
  const hangs = [];
  const b = setup(t, { apiExtra: { getAllGroups: () => new Promise((r) => hangs.push(r)), getGroupInfo: async () => ({ gridInfoMap: {} }) } });
  t.mock.method(b.store, "setGroupName");
  t.mock.method(b.store, "staleGroups");
  b.listener.emit("connected");
  await flush();
  assert.equal(hangs.length, 1);
  b.bot.stop();
  hangs[0]({ gridVerMap: { g1: "1" } });
  await flush();
  assert.equal(b.store.staleGroups.mock.callCount(), 0);
  assert.equal(b.store.setGroupName.mock.callCount(), 0);
  assert.deepEqual(b.errorLines(), []);
});

test("getOwnId ném lỗi → tin uidFrom '0' vẫn được lưu với sender_id '0'", (t) => {
  const b = setup(t, { apiExtra: { getOwnId: () => { throw new Error("x"); } } });
  t.mock.method(b.store, "save");
  b.listener.emit("message", fromZero("m1"));
  assert.equal(b.store.count(), 1);
  assert.equal(b.store.save.mock.calls[0].arguments[0].sender_id, "0");
});

test("nhắc việc theo lịch: chỉ khi đang kết nối, mỗi mốc một lần; hàng đợi đầy → thử lại phút sau", async (t) => {
  const reminds = [];
  let accept = false;
  const b = setup(t, { remind: (g) => { reminds.push(g); return accept; } });
  const hhmm = new Date(NOW + 7 * 3600_000 + MIN).toISOString().slice(11, 16); // one minute from now, Vietnam time
  b.store.setReminderTimes("g1", [hhmm]);
  t.mock.timers.tick(2 * MIN);
  assert.deepEqual(reminds, []); // not connected yet
  b.listener.emit("connected");
  t.mock.timers.tick(MIN);
  assert.deepEqual(reminds, ["g1"]); // queue full: not marked
  accept = true;
  t.mock.timers.tick(MIN);
  t.mock.timers.tick(5 * MIN);
  assert.deepEqual(reminds, ["g1", "g1"]);
  assert.equal(b.store.reminders()[0].last_slot.slice(11), hhmm);
});
