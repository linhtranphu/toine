import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createLoginSessions } from "../src/login-sessions.js";

const MIN = 60_000;
const flush = () => new Promise((r) => setImmediate(r));

let calls, sessions;
// startLogin resolves with whatever the test passes to calls[i].finish(result).
const startLogin = (args) => new Promise((resolve, reject) => calls.push({ ...args, finish: resolve, fail: reject }));

beforeEach((t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  calls = [];
  sessions = createLoginSessions({ startLogin });
});

const stateOf = (tenant) => sessions.status().find((s) => s.tenant === tenant);

test("token 32 ký tự hex; chỉ bắt đầu đăng nhập ở lần open đầu tiên, một lần duy nhất", () => {
  const token = sessions.create("lan");
  assert.match(token, /^[0-9a-f]{32}$/);
  assert.equal(calls.length, 0);
  assert.deepEqual(stateOf("lan"), { tenant: "lan", state: "pending", displayName: "", token, auto: false });
  const page = sessions.open(token);
  assert.ok(page);
  assert.equal(sessions.open(token), page);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tenant, "lan");
  assert.equal(calls[0].page, page);
  assert.equal(stateOf("lan").state, "running");
});

test("trang dùng basePath /q", () => {
  const token = sessions.create("lan");
  let body = "";
  sessions.open(token).handle({ method: "GET" }, { writeHead() {}, end(b) { body = String(b); } }, `/${token}`);
  assert.ok(body.includes(`/q/${token}/state`));
});

test("không tạo lần thứ hai khi pending/running/confirming; được tạo lại sau khi xong", async () => {
  const token = sessions.create("lan");
  assert.throws(() => sessions.create("lan"), /đang có một lần đăng nhập cho đối tác này/);
  sessions.open(token);
  assert.throws(() => sessions.create("lan"), /đang có một lần đăng nhập/);
  calls[0].confirm("Lan");
  assert.equal(stateOf("lan").state, "confirming");
  assert.throws(() => sessions.create("lan"), /đang có một lần đăng nhập/);
  sessions.decide("lan", false);
  calls[0].finish("declined");
  await flush();
  assert.equal(stateOf("lan").state, "declined");
  const token2 = sessions.create("lan");
  assert.notEqual(token2, token);
  assert.equal(sessions.open(token), null);
  assert.deepEqual(stateOf("lan"), { tenant: "lan", state: "pending", displayName: "", token: token2, auto: false });
  assert.equal(sessions.status().length, 1);
  sessions.create("hoa"); // other tenants are independent
});

test("decide true/false trả kết quả cho confirm; tên hiển thị đã làm sạch", async () => {
  sessions.open(sessions.create("lan"));
  const p = calls[0].confirm("Lan\x1b[2J");
  assert.deepEqual(stateOf("lan").displayName, "Lan[2J");
  assert.equal(sessions.decide("lan", true), true);
  assert.equal(await p, true);
  assert.equal(sessions.decide("lan", true), false);

  sessions.open(sessions.create("hoa"));
  const q = calls[1].confirm("Hoa");
  assert.equal(sessions.decide("hoa", false), true);
  assert.equal(await q, false);
});

test("decide khi không ở confirming → false", () => {
  assert.equal(sessions.decide("nobody", true), false);
  const token = sessions.create("lan");
  assert.equal(sessions.decide("lan", true), false);
  sessions.open(token);
  assert.equal(sessions.decide("lan", true), false);
});

test("confirm hết 5 phút → false", async (t) => {
  sessions.open(sessions.create("lan"));
  const p = calls[0].confirm("Lan");
  t.mock.timers.tick(5 * MIN - 1);
  assert.equal(stateOf("lan").state, "confirming");
  t.mock.timers.tick(1);
  assert.equal(await p, false);
  assert.equal(sessions.decide("lan", true), false);
});

test("sau 30 phút: open → null, confirm đang chờ → false, trạng thái declined, kết thúc muộn không hồi sinh token", async (t) => {
  const token = sessions.create("lan");
  sessions.open(token);
  t.mock.timers.tick(28 * MIN);
  const p = calls[0].confirm("Lan");
  t.mock.timers.tick(2 * MIN - 1);
  assert.ok(sessions.open(token));
  t.mock.timers.tick(1);
  assert.equal(await p, false);
  assert.equal(sessions.open(token), null);
  assert.deepEqual(stateOf("lan"), { tenant: "lan", state: "declined", displayName: "Lan", token: null, auto: false });
  calls[0].finish("declined");
  await flush();
  assert.equal(stateOf("lan").token, null);
  assert.equal(sessions.open(token), null);
});

test("link chưa mở hết 30 phút → null, không bắt đầu đăng nhập, được tạo lại", (t) => {
  const token = sessions.create("lan");
  t.mock.timers.tick(30 * MIN);
  assert.equal(sessions.open(token), null);
  assert.equal(calls.length, 0);
  assert.equal(stateOf("lan").token, null);
  assert.ok(sessions.create("lan"));
});

test("xong rồi còn mở được thêm 1 phút, sau đó token null", async (t) => {
  const token = sessions.create("lan");
  sessions.open(token);
  calls[0].finish("saved");
  await flush();
  assert.equal(stateOf("lan").state, "saved");
  t.mock.timers.tick(MIN - 1);
  assert.ok(sessions.open(token));
  assert.equal(stateOf("lan").token, token);
  t.mock.timers.tick(1);
  assert.equal(sessions.open(token), null);
  assert.deepEqual(stateOf("lan"), { tenant: "lan", state: "saved", displayName: "", token: null, auto: false });
});

test("startLogin từ chối hoặc ném lỗi → error, không unhandled rejection", async (t) => {
  const err = t.mock.method(console, "error", () => {});
  sessions.open(sessions.create("lan"));
  calls[0].fail(Object.assign(new Error("cookie=SECRET"), { name: "ZcaApiError" }));
  await flush();
  assert.equal(stateOf("lan").state, "error");

  const throwing = createLoginSessions({ startLogin: () => { throw new Error("hỏng"); } });
  throwing.open(throwing.create("hoa"));
  await flush();
  assert.equal(throwing.status()[0].state, "error");
  assert.ok(!err.mock.calls.map((c) => c.arguments.join(" ")).join("\n").includes("SECRET"));
  throwing.stop();
});

test("token lạ, sai độ dài, không phải chuỗi → null", () => {
  const token = sessions.create("lan");
  assert.equal(sessions.open("0".repeat(32)), null);
  assert.equal(sessions.open(token.slice(1)), null);
  assert.equal(sessions.open(token + "0"), null);
  assert.equal(sessions.open(""), null);
  assert.equal(sessions.open(undefined), null);
  assert.equal(calls.length, 0);
});

test("status() không bao giờ chứa token của phiên đã hết hạn", async (t) => {
  sessions.open(sessions.create("a"));
  sessions.create("b");
  t.mock.timers.tick(30 * MIN);
  assert.ok(sessions.status().every((s) => s.token === null));
  calls[0].finish("exhausted");
  await flush();
  assert.ok(sessions.status().every((s) => s.token === null));
});

test("stop() xoá mọi timer; timer được unref", () => {
  const live = new Set();
  let unrefs = 0;
  const s = createLoginSessions({
    startLogin,
    setTimer: (fn, ms) => { const h = { ms, unref() { unrefs++; } }; live.add(h); return h; },
    clearTimer: (h) => live.delete(h),
  });
  s.open(s.create("lan"));
  calls[0].confirm("Lan");
  assert.equal(live.size, 2);
  assert.equal(unrefs, 2);
  s.stop();
  assert.equal(live.size, 0);
});

test("đang running (chưa confirming) mà hết 30 phút → error, tạo được link mới; kết thúc muộn không hồi sinh", async (t) => {
  const token = sessions.create("lan");
  sessions.open(token);
  t.mock.timers.tick(30 * MIN);
  assert.deepEqual(stateOf("lan"), { tenant: "lan", state: "error", displayName: "", token: null, auto: false });
  const token2 = sessions.create("lan");
  calls[0].finish("saved"); // late settlement of the first login
  await flush();
  assert.deepEqual(stateOf("lan"), { tenant: "lan", state: "pending", displayName: "", token: token2, auto: false });
  assert.equal(sessions.open(token), null);
});

test("open(token, { start: false }) trả trang nhưng không bắt đầu đăng nhập", () => {
  const token = sessions.create("lan");
  const page = sessions.open(token, { start: false });
  assert.ok(page);
  assert.equal(calls.length, 0);
  assert.equal(stateOf("lan").state, "pending");
  assert.equal(sessions.open(token), page);
  assert.equal(calls.length, 1);
  assert.equal(sessions.open("0".repeat(32), { start: false }), null);
});

test("pinnedUid: đúng tài khoản → true ngay, không cần decide, onSaved auto; sai tài khoản → 'wrong-account'; không ghim → onSaved kèm uid, auto false", async () => {
  const saved = [];
  const s = createLoginSessions({ startLogin, onSaved: (x) => saved.push(x) });
  s.open(s.create("lan", { pinnedUid: "111" }));
  assert.equal(s.status()[0].auto, true);
  assert.equal(await calls[0].confirm("Lan", "222"), "wrong-account");
  assert.equal(await calls[0].confirm("Lan", null), "wrong-account");
  assert.equal(await calls[0].confirm("Lan", "111"), true);
  assert.equal(s.decide("lan", true), false); // never waits for the operator
  calls[0].finish("saved");
  await flush();
  assert.deepEqual(saved, [{ tenant: "lan", uid: "111", auto: true }]);

  s.open(s.create("mai"));
  const answer = calls[1].confirm("Mai", "333");
  s.decide("mai", true);
  assert.equal(await answer, true);
  calls[1].finish("saved");
  await flush();
  assert.deepEqual(saved[1], { tenant: "mai", uid: "333", auto: false });

  s.open(s.create("lan"));
  calls[2].finish("declined");
  await flush();
  assert.equal(saved.length, 2);
  s.stop();
});

test("onSaved ném lỗi hoặc từ chối → chỉ ghi log, không unhandled rejection", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const s = createLoginSessions({ startLogin, onSaved: async () => { throw new Error("hỏng"); } });
  s.open(s.create("lan"));
  calls[0].finish("saved");
  await flush();
  assert.equal(errors.mock.calls.length, 1);
  assert.equal(s.status()[0].state, "saved");
  s.stop();
});
