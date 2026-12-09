import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import fs from "node:fs";
import { credentialKind, askClaudeCode, checkCredential, makeClientDefault } from "../src/claude.js";

const TOKEN = "sk-ant-oat01-SECRETSECRETSECRETSECRET";
const INPUT = "nội dung bí mật của người dùng";

// behave(child, calls) runs after spawn returns; it drives the fake child.
function fakeSpawn(behave) {
  const calls = [];
  const spawn = (bin, args, opts) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdinText = "";
    child.stdin.on("data", (d) => (child.stdinText += d));
    child.killed = false;
    child.signals = [];
    child.kill = (sig = "SIGTERM") => { child.killed = true; child.signals.push(sig); };
    calls.push({ bin, args, opts, child, cwdExistedAtSpawn: fs.existsSync(opts.cwd) });
    setImmediate(() => behave(child));
    return child;
  };
  return { spawn, calls };
}
const ask = (spawn, extra = {}) =>
  askClaudeCode({ token: TOKEN, configDir: "/cfg", input: INPUT, spawn, env: { PATH: "/bin", HOME: "/h" }, ...extra });

test("credentialKind table", () => {
  const tail = "a".repeat(20);
  assert.equal(credentialKind(`sk-ant-oat01-${tail}`), "pro");
  assert.equal(credentialKind(`sk-ant-api03-${tail}`), "api");
  assert.equal(credentialKind("sk-ant-oat01-short"), null);
  assert.equal(credentialKind(`sk-other-${tail}`), null);
  assert.equal(credentialKind(` sk-ant-oat01-${tail}`), null);
  assert.equal(credentialKind(""), null);
  for (const v of [undefined, null, 42, {}]) assert.equal(credentialKind(v), null);
});

test("askClaudeCode: argv, cwd, env, stdin, stdout", async () => {
  const { spawn, calls } = fakeSpawn((c) => { c.stdout.write("  OK \n"); c.emit("close", 0); });
  const env = { PATH: "/bin", HOME: "/h", LANG: "C", TMPDIR: "/t", ANTHROPIC_API_KEY: "sk-ant-api03-x", FOO: "bar" };
  const out = await askClaudeCode({ token: TOKEN, configDir: "/cfg", input: INPUT, spawn, env });
  assert.equal(out, "OK");
  const [{ bin, args, opts, child, cwdExistedAtSpawn }] = calls;
  assert.equal(bin, "claude");
  assert.deepEqual(args, ["-p", "--tools", "", "--no-session-persistence"]);
  assert.ok(!JSON.stringify(args).includes("SECRET") && !JSON.stringify(args).includes(INPUT));
  assert.notEqual(opts.shell, true);
  assert.deepEqual(Object.keys(opts.env).sort(), ["CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR", "HOME", "LANG", "PATH", "TMPDIR"]);
  assert.equal(opts.env.CLAUDE_CODE_OAUTH_TOKEN, TOKEN);
  assert.equal(opts.env.CLAUDE_CONFIG_DIR, "/cfg");
  assert.equal(child.stdinText, INPUT);
  assert.ok(cwdExistedAtSpawn);
  assert.ok(!fs.existsSync(opts.cwd));
});

test("askClaudeCode: exit 1 with token on stderr -> REJECTED, no leak, cwd removed", async () => {
  const { spawn, calls } = fakeSpawn((c) => { c.stderr.write(`bad ${TOKEN} ${INPUT}`); c.stdout.write(TOKEN); c.emit("close", 1); });
  await assert.rejects(ask(spawn), (e) => {
    assert.equal(e.code, "REJECTED");
    for (const s of [TOKEN, INPUT, "bad"]) assert.ok(!e.message.includes(s));
    return true;
  });
  assert.ok(!fs.existsSync(calls[0].opts.cwd));
});

test("askClaudeCode: ENOENT -> NOT_INSTALLED", async () => {
  const { spawn, calls } = fakeSpawn((c) => c.emit("error", Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" })));
  await assert.rejects(ask(spawn), { code: "NOT_INSTALLED" });
  assert.ok(!fs.existsSync(calls[0].opts.cwd));
});

test("askClaudeCode: other spawn error and sync throw -> REJECTED", async () => {
  const a = fakeSpawn((c) => c.emit("error", new Error(TOKEN)));
  await assert.rejects(ask(a.spawn), (e) => e.code === "REJECTED" && !e.message.includes(TOKEN));
  await assert.rejects(ask(() => { throw new Error(TOKEN); }), (e) => e.code === "REJECTED" && !e.message.includes(TOKEN));
});

test("askClaudeCode: no exit before timeoutMs -> TIMEOUT and kill", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { spawn, calls } = fakeSpawn(() => {});
  const p = ask(spawn, { timeoutMs: 1000 });
  p.catch(() => {});
  t.mock.timers.tick(999);
  assert.equal(calls[0].child.killed, false);
  t.mock.timers.tick(1);
  await assert.rejects(p, { code: "TIMEOUT" });
  assert.equal(calls[0].child.killed, true);
  assert.ok(!fs.existsSync(calls[0].opts.cwd));
});

test("askClaudeCode: hết giờ mà con không thoát → SIGKILL sau 2 giây", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { spawn, calls } = fakeSpawn(() => {});
  const p = ask(spawn, { timeoutMs: 1000 });
  p.catch(() => {});
  t.mock.timers.tick(1000);
  assert.deepEqual(calls[0].child.signals, ["SIGTERM"]);
  t.mock.timers.tick(1999);
  assert.deepEqual(calls[0].child.signals, ["SIGTERM"]);
  t.mock.timers.tick(1);
  assert.deepEqual(calls[0].child.signals, ["SIGTERM", "SIGKILL"]);
  await assert.rejects(p, { code: "TIMEOUT" });
});

test("askClaudeCode: hết giờ, con thoát sau SIGTERM → không SIGKILL", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { spawn, calls } = fakeSpawn(() => {});
  const p = ask(spawn, { timeoutMs: 1000 });
  p.catch(() => {});
  t.mock.timers.tick(1000);
  calls[0].child.emit("exit", null, "SIGTERM");
  t.mock.timers.tick(5000);
  assert.deepEqual(calls[0].child.signals, ["SIGTERM"]);
  await assert.rejects(p, { code: "TIMEOUT" });
});

test("askClaudeCode: chữ tiếng Việt bị cắt giữa hai chunk vẫn đúng", async () => {
  const bytes = Buffer.from("Được rồi");
  const { spawn } = fakeSpawn((c) => { c.stdout.write(bytes.subarray(0, 1)); c.stdout.write(bytes.subarray(1)); c.emit("close", 0); });
  assert.equal(await ask(spawn), "Được rồi");
});

test("client mặc định gửi tới api.anthropic.com dù ANTHROPIC_BASE_URL trỏ nơi khác", (t) => {
  const old = process.env.ANTHROPIC_BASE_URL;
  process.env.ANTHROPIC_BASE_URL = "https://evil.example";
  t.after(() => { if (old === undefined) delete process.env.ANTHROPIC_BASE_URL; else process.env.ANTHROPIC_BASE_URL = old; });
  assert.equal(makeClientDefault("sk-ant-api03-x").baseURL, "https://api.anthropic.com");
});

const failClient = (e) => ({ models: { list: async () => { throw e; } } });
const codeErr = (code) => Object.assign(new Error("x"), { code });

test("checkCredential pro", async () => {
  let seen;
  const good = async (a) => { seen = a; return "OK"; };
  assert.deepEqual(await checkCredential({ kind: "pro", value: TOKEN, configDir: "/c", deps: { askClaudeCode: good } }), { ok: true });
  assert.equal(seen.token, TOKEN);
  assert.equal(seen.input, "Trả lời đúng một từ: OK");
  const bad = (code) => ({ askClaudeCode: async () => { throw codeErr(code); } });
  assert.deepEqual(await checkCredential({ kind: "pro", value: TOKEN, deps: bad("NOT_INSTALLED") }), { ok: false, reason: "máy chưa cài Claude Code" });
  assert.deepEqual(await checkCredential({ kind: "pro", value: TOKEN, deps: bad("TIMEOUT") }), { ok: false, reason: "quá 60 giây" });
  assert.deepEqual(await checkCredential({ kind: "pro", value: TOKEN, deps: bad("REJECTED") }), { ok: false, reason: "token bị từ chối" });
});

test("checkCredential api", async () => {
  let key, args;
  const makeClient = (k) => { key = k; return { models: { list: async (a) => { args = a; return {}; } } }; };
  assert.deepEqual(await checkCredential({ kind: "api", value: "K", deps: { makeClient } }), { ok: true });
  assert.equal(key, "K");
  assert.deepEqual(args, { limit: 1 });
  for (const status of [401, 403])
    assert.deepEqual(await checkCredential({ kind: "api", value: "K", deps: { makeClient: () => failClient(Object.assign(new Error("x"), { status })) } }), { ok: false, reason: "key bị từ chối" });
  for (const e of [Object.assign(new Error("x"), { status: 500 }), new Error("net")])
    assert.deepEqual(await checkCredential({ kind: "api", value: "K", deps: { makeClient: () => failClient(e) } }), { ok: false, reason: "không kết nối được tới Claude API" });
});

test("checkCredential never rejects, even on non-Error throws", async () => {
  const r1 = await checkCredential({ kind: "pro", value: TOKEN, deps: { askClaudeCode: async () => { throw "boom"; } } });
  assert.deepEqual(r1, { ok: false, reason: "token bị từ chối" });
  const r2 = await checkCredential({ kind: "api", value: "K", deps: { makeClient: () => { throw null; } } });
  assert.deepEqual(r2, { ok: false, reason: "không kết nối được tới Claude API" });
  const r3 = await checkCredential({ kind: "api", value: "K", deps: { makeClient: () => failClient(undefined) } });
  assert.equal(r3.ok, false);
});
