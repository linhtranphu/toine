import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { credentialKind, askClaudeCode, askClaude, checkCredential, makeClientDefault } from "../src/claude.js";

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

test("askClaudeCode: có model → argv thêm --model", async () => {
  const { spawn, calls } = fakeSpawn((c) => { c.stdout.write("OK"); c.emit("close", 0); });
  await ask(spawn, { model: "sonnet" });
  assert.deepEqual(calls[0].args, ["-p", "--model", "sonnet", "--tools", "", "--no-session-persistence"]);
});

test("makeClientDefault: timeout tuỳ chọn, mặc định 60000", () => {
  assert.equal(makeClientDefault("k").timeout, 60000);
  assert.equal(makeClientDefault("k", 5000).timeout, 5000);
  const c = makeClientDefault("k", 5000);
  assert.equal(c.baseURL, "https://api.anthropic.com");
  assert.equal(c.maxRetries, 0);
});

// ---- askClaude ----
const KEY = "sk-ant-api03-KEYKEYKEYKEYKEYKEYKEY";
const OUTPUT = "câu trả lời bí mật của claude";
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "askclaude-"));
test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
let n = 0;
function setup(envText, adminText) {
  const d = path.join(tmpDir, String(n++));
  fs.mkdirSync(d);
  const envPath = path.join(d, ".env");
  const adminEnvPath = path.join(d, "admin.env");
  if (envText != null) fs.writeFileSync(envPath, envText);
  if (adminText != null) fs.writeFileSync(adminEnvPath, adminText);
  return { envPath, adminEnvPath, configDir: path.join(d, "claude", "deep") };
}
const proEnv = `CLAUDE_CODE_OAUTH_TOKEN=${TOKEN}\n`;
const apiEnv = `ANTHROPIC_API_KEY=${KEY}\n`;
const run = (paths, deps, extra = {}) => askClaude({ ...paths, system: "SYS", input: INPUT, deps, ...extra });
const apiClient = (create) => ({ messages: { create } });

test("askClaude: token Pro → askClaudeCode với sonnet, bin mặc định, tạo configDir", async () => {
  const p = setup(proEnv);
  let seen;
  const out = await run(p, { askClaudeCode: async (a) => { seen = a; return "xong"; } }, { timeoutMs: 777 });
  assert.equal(out, "xong");
  assert.deepEqual(seen, { bin: "claude", token: TOKEN, configDir: p.configDir, model: "sonnet", input: `SYS\n\n${INPUT}`, image: undefined, timeoutMs: 777 });
  assert.ok(fs.statSync(p.configDir).isDirectory());
});

test("askClaude: CLAUDE_BIN từ admin.env; thiếu key → claude", async () => {
  let bin;
  const deps = { askClaudeCode: async (a) => { bin = a.bin; return "ok"; } };
  await run(setup(proEnv, "CLAUDE_BIN=/opt/claude\n"), deps);
  assert.equal(bin, "/opt/claude");
  await run(setup(proEnv, "OTHER=1\n"), deps);
  assert.equal(bin, "claude");
});

test("askClaude: mã lỗi của askClaudeCode đi qua", async () => {
  for (const code of ["REJECTED", "TIMEOUT", "NOT_INSTALLED"])
    await assert.rejects(run(setup(proEnv), { askClaudeCode: async () => { throw codeErr(code); } }), { code });
});

test("askClaude: API key → body đúng, timeout truyền xuống, ghép block text", async () => {
  const p = setup(apiEnv);
  let key, tmo, body;
  const makeClient = (k, t) => { key = k; tmo = t; return apiClient(async (b) => { body = b; return { content: [{ type: "text", text: " a" }, { type: "tool_use" }, { type: "text", text: "b " }] }; }); };
  assert.equal(await run(p, { makeClient }, { timeoutMs: 4321 }), "ab");
  assert.equal(key, KEY);
  assert.equal(tmo, 4321);
  assert.deepEqual(body, { model: "claude-haiku-5-5", max_tokens: 1024, system: "SYS", messages: [{ role: "user", content: INPUT }] });
});

test("askClaude: có cả hai → ưu tiên token Pro", async () => {
  let used;
  await run(setup(proEnv + apiEnv), { askClaudeCode: async () => { used = "pro"; return "x"; }, makeClient: () => { used = "api"; } });
  assert.equal(used, "pro");
});

test("askClaude: không có gì (kể cả thiếu .env) → NO_CREDENTIAL", async () => {
  await assert.rejects(run(setup("OTHER=1\n"), {}), { code: "NO_CREDENTIAL" });
  await assert.rejects(run(setup(null), {}), { code: "NO_CREDENTIAL" });
});

test("askClaude: đọc lại .env mỗi lần gọi", async () => {
  const p = setup(null);
  const deps = { askClaudeCode: async () => "ok" };
  await assert.rejects(run(p, deps), { code: "NO_CREDENTIAL" });
  fs.writeFileSync(p.envPath, proEnv);
  assert.equal(await run(p, deps), "ok");
  fs.writeFileSync(p.envPath, "");
  await assert.rejects(run(p, deps), { code: "NO_CREDENTIAL" });
});

test("askClaude: lỗi API ánh xạ mã", async () => {
  const via = (e) => run(setup(apiEnv), { makeClient: () => apiClient(async () => { throw e; }) });
  for (const status of [401, 403]) await assert.rejects(via(Object.assign(new Error(KEY), { status })), { code: "REJECTED" });
  await assert.rejects(via(new Anthropic.APIConnectionTimeoutError()), { code: "TIMEOUT" });
  await assert.rejects(via(Object.assign(new Error(KEY), { status: 500 })), { code: "FAILED" });
  await assert.rejects(via(new Error("net")), { code: "FAILED" });
  await assert.rejects(via(undefined), { code: "FAILED" });
});

test("askClaude: câu trả lời rỗng → FAILED (cả hai đường)", async () => {
  await assert.rejects(run(setup(proEnv), { askClaudeCode: async () => "  \n" }), { code: "FAILED" });
  await assert.rejects(run(setup(apiEnv), { makeClient: () => apiClient(async () => ({ content: [{ type: "text", text: " " }] })) }), { code: "FAILED" });
});

test("askClaude: thông điệp lỗi không chứa token, key, input hay output", async () => {
  const leaks = [TOKEN, KEY, INPUT, OUTPUT, "SYS"];
  const cases = [
    [proEnv, { askClaudeCode: async () => { throw Object.assign(new Error(`${TOKEN} ${INPUT} ${OUTPUT}`), { code: "WEIRD" }); } }],
    [proEnv, { askClaudeCode: async () => "" }],
    [apiEnv, { makeClient: () => apiClient(async () => { throw Object.assign(new Error(`${KEY} ${INPUT} ${OUTPUT}`), { status: 401 }); }) }],
    [apiEnv, { makeClient: () => apiClient(async () => { throw new Error(`${KEY} ${INPUT} ${OUTPUT}`); }) }],
    [apiEnv, { makeClient: () => { throw new Error(KEY); } }],
    [proEnv, { askClaudeCode: async () => { throw Object.assign(new Error(`${TOKEN} ${INPUT} ${OUTPUT}`), { code: "REJECTED" }); } }],
    ["", {}],
  ];
  for (const [envText, deps] of cases)
    await assert.rejects(run(setup(envText), deps), (e) => {
      assert.match(e.code, /^(NO_CREDENTIAL|REJECTED|TIMEOUT|NOT_INSTALLED|FAILED)$/);
      for (const s of leaks) assert.ok(!e.message.includes(s));
      return true;
    });
});

test("askClaude: với askClaudeCode thật + spawn giả, token và input không vào argv, input qua stdin", async () => {
  const { spawn, calls } = fakeSpawn((c) => { c.stdout.write(OUTPUT); c.emit("close", 0); });
  const out = await run(setup(proEnv), { askClaudeCode: (a) => askClaudeCode({ ...a, spawn, env: { PATH: "/bin" } }) });
  assert.equal(out, OUTPUT);
  assert.ok(!JSON.stringify(calls[0].args).includes(TOKEN) && !JSON.stringify(calls[0].args).includes(INPUT));
  assert.equal(calls[0].child.stdinText, `SYS\n\n${INPUT}`);
});

test("askClaude: lỗi bất ngờ (đọc file, tạo thư mục) → FAILED, thông điệp không chứa đường dẫn", async () => {
  const check = (promise, p) => assert.rejects(promise, (e) => {
    assert.equal(e.code, "FAILED");
    assert.ok(!e.message.includes(p) && !e.message.includes("EACCES"));
    return true;
  });
  const a = setup(proEnv);
  await check(run(a, { readEnvFile: (p) => { throw Object.assign(new Error(p), { code: "EISDIR" }); } }), a.envPath);
  const b = setup(proEnv);
  await check(run(b, { readEnvFile: (p) => { if (p === b.adminEnvPath) throw new Error(p); return { CLAUDE_CODE_OAUTH_TOKEN: TOKEN }; }, askClaudeCode: async () => "x" }), b.adminEnvPath);
  const c = setup(proEnv);
  fs.mkdirSync(path.dirname(c.configDir));
  fs.writeFileSync(c.configDir, "file");
  await check(run(c, { askClaudeCode: async () => "x" }), c.configDir);
});

test("askClaudeCode có ảnh: ảnh đi qua stdin dạng stream-json, công cụ vẫn tắt hết; câu trả lời lấy từ dòng result; result lỗi hoặc thiếu → ném", async () => {
  const image = { data: Buffer.from("PNGDATA"), mediaType: "image/png" };
  const ok = fakeSpawn((c) => { c.stdout.write('{"type":"system"}\nrác\n{"type":"result","is_error":false,"result":"  chữ trong ảnh "}\n'); c.emit("close", 0); });
  assert.equal(await ask(ok.spawn, { image }), "chữ trong ảnh");
  assert.deepEqual(ok.calls[0].args, ["-p", "--tools", "", "--no-session-persistence", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"]);
  assert.deepEqual(JSON.parse(ok.calls[0].child.stdinText), { type: "user", message: { role: "user", content: [
    { type: "image", source: { type: "base64", media_type: "image/png", data: image.data.toString("base64") } },
    { type: "text", text: INPUT },
  ] } });
  for (const out of ['{"type":"result","is_error":true,"result":"x"}\n', '{"type":"assistant"}\n', ""]) {
    const bad = fakeSpawn((c) => { c.stdout.write(out); c.emit("close", 0); });
    await assert.rejects(ask(bad.spawn, { image }), (e) => e.code === "FAILED" && !e.message.includes("x"));
  }
});

test("askClaude: model và thời hạn lấy từ settings.json; cấu hình riêng của bot thắng cấu hình chung; không có file thì dùng mặc định", async () => {
  let seen;
  const code = { askClaudeCode: async (a) => { seen = a; return "x"; } };
  const p = setup(proEnv);
  const settingsPath = path.join(path.dirname(p.envPath), "settings.json");
  const own = path.join(path.dirname(p.envPath), "own.json"), settingsPaths = [own, settingsPath];
  await run(p, code, { settingsPaths });
  assert.deepEqual([seen.model, seen.timeoutMs], ["sonnet", 120000]);
  fs.writeFileSync(settingsPath, JSON.stringify({ CLAUDE_CODE_MODEL: "opus", CLAUDE_TIMEOUT_SEC: 300, ANTHROPIC_MODEL: "claude-sonnet-5-5" }));
  await run(p, code, { settingsPaths });
  assert.deepEqual([seen.model, seen.timeoutMs], ["opus", 300000]);
  fs.writeFileSync(own, JSON.stringify({ CLAUDE_CODE_MODEL: "haiku", CLAUDE_TIMEOUT_SEC: "sai" }));
  await run(p, code, { settingsPaths });
  assert.deepEqual([seen.model, seen.timeoutMs], ["haiku", 300000], "riêng thắng chung; giá trị riêng sai thì lấy chung");
  let body;
  await run({ ...setup(apiEnv), settingsPaths: [settingsPath] }, { makeClient: () => apiClient(async (b) => { body = b; return { content: [{ type: "text", text: "x" }] }; }) });
  assert.equal(body.model, "claude-sonnet-5-5");
});
