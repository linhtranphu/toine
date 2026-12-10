import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { restartBot, removeBot, isPm2SafeName } from "../src/pm2.js";

// Fake spawn: `plan` gives each call's outcome — an exit code, "ENOENT", "throw", "hang",
// or { out, code } for a command whose stdout is read (jlist).
function fakeSpawn(plan) {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    const outcome = plan[calls.length];
    const child = new EventEmitter();
    child.stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
    child.killed = null;
    child.kill = (sig) => { child.killed = sig; };
    calls.push({ cmd, args, opts, child });
    if (outcome === "throw") throw Object.assign(new Error("spawn pm2 ENOENT"), { code: "ENOENT" });
    if (outcome === "ENOENT") setImmediate(() => child.emit("error", Object.assign(new Error("spawn pm2 ENOENT"), { code: "ENOENT" })));
    else if (typeof outcome === "object") setImmediate(() => { child.stdout.emit("data", outcome.out); child.emit("close", outcome.code ?? 0); });
    else if (outcome !== "hang") setImmediate(() => child.emit("close", outcome));
    return child;
  };
  return { spawn, calls };
}
const RUN = "/repo/src/run.js";
const START = ["start", RUN, "--name", "lan", "--exp-backoff-restart-delay=5000", "--stop-exit-codes", "2", "--", "lan"];
const jlist = (...names) => ({ out: "[PM2] Spawning PM2 daemon\n" + JSON.stringify(names.map((name) => ({ name, pm2_env: { BI_MAT: "x" } }))) + "\n" });
const go = (f, extra = {}) => restartBot({ name: "lan", runScript: RUN, spawn: f.spawn, ...extra });
const args = (f) => f.calls.map((c) => c.args);

test("đã có tiến trình đúng tên: jlist rồi pm2 restart <tên>, không shell, không lấy đầu ra của restart", async () => {
  const f = fakeSpawn([jlist("admin", "lan"), 0]);
  assert.deepEqual(await go(f), { ok: true, started: false });
  assert.deepEqual(args(f), [["jlist"], ["restart", "lan"]]);
  for (const c of f.calls) {
    assert.equal(c.cmd, "pm2");
    assert.equal(c.opts.shell, false);
  }
  assert.deepEqual(f.calls[0].opts.stdio, ["ignore", "pipe", "ignore"]);
  assert.equal(f.calls[1].opts.stdio, "ignore");
});

test("restart thất bại → FAILED, không chạy pm2 start (tránh hai bản của một bot)", async () => {
  const f = fakeSpawn([jlist("lan"), 1]);
  assert.deepEqual(await go(f), { ok: false, reason: "FAILED" });
  assert.equal(f.calls.length, 2);
});

test("chưa có tiến trình đúng tên: pm2 start đúng tham số README rồi pm2 save, không restart", async () => {
  for (const list of [jlist(), jlist("admin", "lan2", "LAN"), { out: "[]" }]) {
    const f = fakeSpawn([list, 0, 0]);
    assert.deepEqual(await go(f), { ok: true, started: true });
    assert.deepEqual(args(f), [["jlist"], START, ["save"]]);
  }
});

test("jlist lỗi hoặc đầu ra không phải danh sách → FAILED, không restart cũng không start", async (t) => {
  const logged = [];
  t.mock.method(console, "error", (...a) => logged.push(a.join(" ")));
  for (const list of [{ out: "", code: 1 }, { out: jlist("lan").out, code: 1 }, { out: "[PM2] lỗi\n" }, { out: "{}" }, { out: "" }, 0]) {
    const f = fakeSpawn([list]);
    assert.deepEqual(await go(f), { ok: false, reason: "FAILED" });
    assert.equal(f.calls.length, 1);
  }
  assert.deepEqual(logged, []); // the list holds other processes' environment: never logged
});

test("pm2 save thất bại: vẫn ok, ghi một dòng cố định", async (t) => {
  const logged = [];
  t.mock.method(console, "error", (...a) => logged.push(a.join(" ")));
  const f = fakeSpawn([jlist(), 0, 1]);
  assert.deepEqual(await go(f), { ok: true, started: true });
  assert.deepEqual(logged, ["pm2 save thất bại"]);
});

test("pm2 start thất bại → FAILED, không save", async () => {
  const f = fakeSpawn([jlist(), 1]);
  assert.deepEqual(await go(f), { ok: false, reason: "FAILED" });
  assert.equal(f.calls.length, 2);
});

test("chưa cài pm2 (ENOENT qua sự kiện hoặc ném thẳng) → NOT_INSTALLED", async () => {
  for (const how of ["ENOENT", "throw"]) {
    const f = fakeSpawn([how]);
    assert.deepEqual(await go(f), { ok: false, reason: "NOT_INSTALLED" });
    assert.equal(f.calls.length, 1);
  }
});

const tick = () => new Promise((r) => setImmediate(r));

test("pm2 treo quá hạn ở jlist, restart hoặc start → TIMEOUT, đúng tiến trình con bị kill, không chạy lệnh tiếp", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const plan of [["hang"], [jlist("lan"), "hang"], [jlist(), "hang"]]) {
    const f = fakeSpawn(plan);
    const p = go(f, { timeoutMs: 1000 });
    while (f.calls.length < plan.length) await tick();
    t.mock.timers.tick(999);
    assert.equal(f.calls.at(-1).child.killed, null);
    t.mock.timers.tick(1);
    assert.deepEqual(await p, { ok: false, reason: "TIMEOUT" });
    assert.equal(f.calls.at(-1).child.killed, "SIGKILL");
    f.calls.at(-1).child.emit("close", null); // late exit must not start the next command
    await tick();
    assert.equal(f.calls.length, plan.length);
  }
});

test("chỉ pm2 save treo quá hạn: bot đã chạy → vẫn báo started, không kill pm2 đang ghi, ghi một dòng", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const logged = [];
  t.mock.method(console, "error", (...a) => logged.push(a.join(" ")));
  const f = fakeSpawn([jlist(), 0, "hang"]);
  const p = go(f, { timeoutMs: 1000 });
  while (f.calls.length < 3) await tick();
  t.mock.timers.tick(1000);
  assert.deepEqual(await p, { ok: true, started: true });
  assert.equal(f.calls[2].child.killed, null);
  f.calls[2].child.emit("close", 1);
  await tick();
  assert.deepEqual(logged, ["pm2 save thất bại"]);
});

test("tên pm2 có thể hiểu thành thứ khác (tùy chọn, all, namespace default, id số): FAILED và không spawn gì", async () => {
  const f = fakeSpawn([]);
  const bad = ["-x", "--help", "all", "ALL", "admin", "default", "Default", "0", "12", "a b", "a;b", "a/b", "", "x".repeat(65), undefined, null, 7];
  for (const name of bad) {
    assert.equal(isPm2SafeName(name), false, String(name));
    assert.deepEqual(await restartBot({ name, runScript: RUN, spawn: f.spawn }), { ok: false, reason: "FAILED" }, String(name));
  }
  assert.equal(f.calls.length, 0);
  for (const name of ["lan", "a-b", "0a", "admin2", "x".repeat(64)]) assert.equal(isPm2SafeName(name), true, name);
});

test("removeBot: có tiến trình → pm2 delete <tên> rồi save; không có → ok, không chạy gì thêm; delete lỗi → FAILED; chưa cài pm2 → NOT_INSTALLED", async () => {
  let f = fakeSpawn([jlist("admin", "lan"), 0, 0]);
  assert.deepEqual(await removeBot({ name: "lan", spawn: f.spawn }), { ok: true });
  assert.deepEqual(args(f), [["jlist"], ["delete", "lan"], ["save"]]);
  f = fakeSpawn([jlist("admin", "lan2")]);
  assert.deepEqual(await removeBot({ name: "lan", spawn: f.spawn }), { ok: true });
  assert.equal(f.calls.length, 1);
  f = fakeSpawn([jlist("lan"), 1]);
  assert.deepEqual(await removeBot({ name: "lan", spawn: f.spawn }), { ok: false, reason: "FAILED" });
  assert.equal(f.calls.length, 2);
  f = fakeSpawn(["ENOENT"]);
  assert.deepEqual(await removeBot({ name: "lan", spawn: f.spawn }), { ok: false, reason: "NOT_INSTALLED" });
  f = fakeSpawn([]);
  assert.deepEqual(await removeBot({ name: "all", spawn: f.spawn }), { ok: false, reason: "FAILED" });
  assert.equal(f.calls.length, 0);
});
