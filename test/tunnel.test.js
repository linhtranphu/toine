import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { startTunnel } from "../src/tunnel.js";

function fake() {
  const calls = [];
  const child = Object.assign(new EventEmitter(), { killed: 0, kill() { this.killed++; } });
  const spawn = (...a) => { calls.push(a); return child; };
  return { calls, child, spawn };
}

test("chạy cloudflared đúng danh sách tham số, không shell, bỏ qua stdout/stderr", () => {
  const f = fake();
  startTunnel({ name: "toine", port: 4321, spawn: f.spawn, onExit() {} });
  assert.equal(f.calls.length, 1);
  const [cmd, args, opts] = f.calls[0];
  assert.equal(cmd, "cloudflared");
  assert.deepEqual(args, ["tunnel", "run", "--url", "http://127.0.0.1:4321", "toine"]);
  assert.ok(!opts.shell);
  assert.equal(opts.stdio, "ignore");
});

test("ENOENT → chưa cài cloudflared; mã thoát → báo mã; chỉ báo một lần", () => {
  const f = fake();
  const reasons = [];
  startTunnel({ name: "t", port: 1, spawn: f.spawn, onExit: (r) => reasons.push(r) });
  f.child.emit("error", Object.assign(new Error("x"), { code: "ENOENT" }));
  f.child.emit("exit", 1);
  assert.deepEqual(reasons, ["chưa cài cloudflared — cài bằng: pkg install cloudflared"]);

  const g = fake();
  const r2 = [];
  startTunnel({ name: "t", port: 1, spawn: g.spawn, onExit: (r) => r2.push(r) });
  g.child.emit("exit", 7, null);
  assert.deepEqual(r2, ["cloudflared đã thoát (mã 7)"]);
});

test("stop() kill tiến trình và không gọi onExit nữa", () => {
  const f = fake();
  const reasons = [];
  const tunnel = startTunnel({ name: "t", port: 1, spawn: f.spawn, onExit: (r) => reasons.push(r) });
  tunnel.stop();
  assert.equal(f.child.killed, 1);
  f.child.emit("exit", null, "SIGTERM");
  assert.deepEqual(reasons, []);
});

test("tín hiệu → báo tên tín hiệu, không phải mã null", () => {
  const f = fake();
  const reasons = [];
  startTunnel({ name: "t", port: 1, spawn: f.spawn, onExit: (r) => reasons.push(r) });
  f.child.emit("exit", null, "SIGKILL");
  assert.deepEqual(reasons, ["cloudflared đã thoát (tín hiệu SIGKILL)"]);
});

test("tên tunnel không hợp lệ: throw trước khi spawn", () => {
  for (const name of ["--help", "-x", "a b", "", undefined]) {
    const f = fake();
    assert.throws(() => startTunnel({ name, port: 1, spawn: f.spawn, onExit() {} }), /TUNNEL_NAME/);
    assert.equal(f.calls.length, 0);
  }
});
