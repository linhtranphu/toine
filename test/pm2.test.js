import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { restartBot } from "../src/pm2.js";

// Fake spawn: `plan` gives each call's outcome — an exit code, "ENOENT", "throw", or "hang".
function fakeSpawn(plan) {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    const outcome = plan[calls.length];
    const child = new EventEmitter();
    child.killed = null;
    child.kill = (sig) => { child.killed = sig; };
    calls.push({ cmd, args, opts, child });
    if (outcome === "throw") throw Object.assign(new Error("spawn pm2 ENOENT"), { code: "ENOENT" });
    if (outcome === "ENOENT") setImmediate(() => child.emit("error", Object.assign(new Error("spawn pm2 ENOENT"), { code: "ENOENT" })));
    else if (outcome !== "hang") setImmediate(() => child.emit("close", outcome));
    return child;
  };
  return { spawn, calls };
}
const RUN = "/repo/src/run.js";
const START = ["start", RUN, "--name", "lan", "--exp-backoff-restart-delay=5000", "--stop-exit-codes", "2", "--", "lan"];

test("restart thành công: một lệnh pm2 restart <tên>, không shell, bỏ đầu ra", async () => {
  const f = fakeSpawn([0]);
  assert.deepEqual(await restartBot({ name: "lan", runScript: RUN, spawn: f.spawn }), { ok: true, started: false });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].cmd, "pm2");
  assert.deepEqual(f.calls[0].args, ["restart", "lan"]);
  assert.equal(f.calls[0].opts.shell, false);
  assert.equal(f.calls[0].opts.stdio, "ignore");
});

test("chưa có tiến trình: pm2 start đúng tham số README rồi pm2 save", async () => {
  const f = fakeSpawn([1, 0, 0]);
  assert.deepEqual(await restartBot({ name: "lan", runScript: RUN, spawn: f.spawn }), { ok: true, started: true });
  assert.deepEqual(f.calls.map((c) => c.args), [["restart", "lan"], START, ["save"]]);
});

test("pm2 save thất bại: vẫn ok, ghi một dòng cố định", async (t) => {
  const logged = [];
  t.mock.method(console, "error", (...a) => logged.push(a.join(" ")));
  const f = fakeSpawn([1, 0, 1]);
  assert.deepEqual(await restartBot({ name: "lan", runScript: RUN, spawn: f.spawn }), { ok: true, started: true });
  assert.deepEqual(logged, ["pm2 save thất bại"]);
});

test("pm2 start thất bại → FAILED, không save", async () => {
  const f = fakeSpawn([1, 1]);
  assert.deepEqual(await restartBot({ name: "lan", runScript: RUN, spawn: f.spawn }), { ok: false, reason: "FAILED" });
  assert.equal(f.calls.length, 2);
});

test("chưa cài pm2 (ENOENT qua sự kiện hoặc ném thẳng) → NOT_INSTALLED", async () => {
  for (const how of ["ENOENT", "throw"]) {
    const f = fakeSpawn([how]);
    assert.deepEqual(await restartBot({ name: "lan", runScript: RUN, spawn: f.spawn }), { ok: false, reason: "NOT_INSTALLED" });
    assert.equal(f.calls.length, 1);
  }
});

test("pm2 treo quá hạn → TIMEOUT, tiến trình con bị kill, không chạy lệnh tiếp", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fakeSpawn(["hang"]);
  const p = restartBot({ name: "lan", runScript: RUN, spawn: f.spawn, timeoutMs: 1000 });
  t.mock.timers.tick(999);
  assert.equal(f.calls[0].child.killed, null);
  t.mock.timers.tick(1);
  assert.deepEqual(await p, { ok: false, reason: "TIMEOUT" });
  assert.equal(f.calls[0].child.killed, "SIGKILL");
  f.calls[0].child.emit("close", null); // late exit must not start the next command
  await new Promise((r) => setImmediate(r));
  assert.equal(f.calls.length, 1);
});

test("tên không hợp lệ: FAILED và không spawn gì", async () => {
  const f = fakeSpawn([]);
  for (const name of ["-x", "--help", "all", "ALL", "admin", "a b", "a;b", "a/b", "", "x".repeat(65), undefined, null, 7]) {
    assert.deepEqual(await restartBot({ name, runScript: RUN, spawn: f.spawn }), { ok: false, reason: "FAILED" }, String(name));
  }
  assert.equal(f.calls.length, 0);
});
