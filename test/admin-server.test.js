import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createAdminServer } from "../src/admin-server.js";
import { hashPassword, createAuth } from "../src/admin-auth.js";
import { createLoginSessions } from "../src/login-sessions.js";
import { addTenant, pinAccount, listTenants, linkAlert, markAlertFailed } from "../src/tenants.js";
import { readEnvFile } from "../src/env-file.js";
import { openStore } from "../src/store.js";
import { SETTINGS } from "../src/settings.js";
import { DatabaseSync } from "node:sqlite";

const PUBLIC = "https://admin.example.test";
const PW = "mat-khau-admin-rat-dai-123";
const HASH = hashPassword(PW);
const HC = "https://hc-ping.example/bi-mat-healthcheck-9f8e7d";
const PRO = "sk-ant-oat01-" + "Pp".repeat(15) + "WXYZ";
const API = "sk-ant-api03-" + "Aa".repeat(15) + "QRST";
const REASONS = ["máy chưa cài Claude Code", "quá 60 giây", "token bị từ chối", "key bị từ chối", "không kết nối được tới Claude API"];
// Never allowed in any response body or Location header, across the whole file.
const SECRETS = [PW, HC, PRO, API, PRO.slice(0, -4), API.slice(0, -4)];
const seenSids = new Set();

// Referrer-Policy: same-origin on /admin* (no-referrer makes browsers send `Origin: null` on form POSTs); no-referrer on /q/* (the token is in the URL).
function assertSafe(res, p) {
  for (const h of ["cache-control", "x-content-type-options", "referrer-policy", "content-security-policy"]) assert.ok(res.headers[h], `${h} on ${res.status}`);
  assert.equal(res.headers["cache-control"], "no-store");
  assert.equal(res.headers["x-content-type-options"], "nosniff");
  assert.equal(res.headers["referrer-policy"], /^\/[ql](\/|$)/.test(p) ? "no-referrer" : "same-origin", p);
  for (const d of ["default-src 'none'", "form-action 'self'", "frame-ancestors 'none'"]) assert.ok(res.headers["content-security-policy"].includes(d), `${d} on ${res.status}`);
  const exposed = res.text + "\n" + (res.headers.location ?? "");
  for (const s of [...SECRETS, ...seenSids]) assert.ok(!exposed.includes(s), "secret leaked");
}

// relative: the server gets dataDir as a path relative to the cwd, like the default DATA_DIR "tenants".
async function setup(t, { check = async () => ({ ok: true }), restart = async () => ({ ok: true, started: false }), remove = async () => ({ ok: true }), wrapSessions = (x) => x, relative = false, alertsEnabled = false, alertsProblem = null, zaloWebhook = null } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "admin-server-"));
  const clock = { t: 1_800_000_000_000 };
  const auth = createAuth({ passwordHash: HASH, now: () => clock.t });
  const starts = [];
  const sessions = wrapSessions(createLoginSessions({ startLogin: (args) => new Promise((resolve) => starts.push({ ...args, finish: resolve })) }));
  const checks = [];
  const checkCredential = async (a) => { checks.push(a); return check(a); };
  const removes = [];
  const removeBot = async (a) => { removes.push(a); return remove(a); };
  const restarts = [];
  const zaloTokens = [];
  const restartBot = async (a) => { restarts.push(a); return restart(a); };
  const server = createAdminServer({
    dataDir: relative ? path.relative(process.cwd(), dataDir) : dataDir,
    publicUrl: PUBLIC, auth, sessions, checkCredential, restartBot, removeBot, alertsEnabled: () => alertsEnabled, alertsProblem: () => alertsProblem, zaloWebhook: () => zaloWebhook, saveZaloBotToken: async (x) => { if (x === "no") throw new Error("EACCES"); if (x === "bad") return { ok: false, reason: "rejected" }; zaloTokens.push(x); return { ok: true }; }, claudeBin: "fake-claude", now: () => clock.t,
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  t.after(async () => {
    sessions.stop();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const call = (method, p, { cookie, origin = PUBLIC, form, body, type } = {}) => new Promise((resolve, reject) => {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    if (method === "POST" && origin) headers.origin = origin;
    if (form !== undefined) {
      body = typeof form === "string" ? form : new URLSearchParams(form).toString();
      headers["content-type"] = type ?? "application/x-www-form-urlencoded";
    }
    if (body !== undefined) headers["content-length"] = Buffer.byteLength(body);
    const req = http.request({ host: "127.0.0.1", port, method, path: p, headers, agent: false }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (text += d));
      res.on("end", () => {
        const out = { status: res.statusCode, headers: res.headers, text, location: res.headers.location };
        try { assertSafe(out, p); resolve(out); } catch (e) { reject(e); }
      });
    });
    req.on("error", reject);
    req.end(body);
  });

  const login = async () => {
    const res = await call("POST", "/admin/login", { form: { user: "admin", password: PW } });
    assert.equal(res.status, 303);
    const sid = /^sid=([0-9a-f]+);/.exec(res.headers["set-cookie"][0])[1];
    seenSids.add(sid);
    return `sid=${sid}`;
  };
  const dashboard = async (cookie, q = "") => (await call("GET", "/admin" + q, { cookie })).text;
  const bot = async (cookie, name = "lan", q = "") => (await call("GET", `/admin/tenants/${name}` + q, { cookie })).text; // the bot's overview page
  const system = async (cookie, q = "") => (await call("GET", "/admin/system" + q, { cookie })).text;
  return { dataDir, auth, sessions, starts, checks, restarts, removes, zaloTokens, call, login, dashboard, bot, system, clock, port, server };
}

const snapshot = (dir) => fs.readdirSync(dir, { recursive: true }).sort().map((f) => {
  const p = path.join(dir, f);
  return fs.statSync(p).isFile() ? `${f}:${fs.readFileSync(p, "utf8")}` : f;
}).join("\n");

const POSTS = ["/admin/login", "/admin/logout", "/admin/tenants", "/admin/tenants/lan/claude", "/admin/tenants/lan/qr", "/admin/tenants/lan/confirm", "/admin/tenants/lan/restart", "/admin/tenants/lan/delete"];
const FORMS = { user: "admin", password: PW, name: "moi", healthcheckUrl: HC, credential: PRO, decision: "save", confirm: "lan" };

test("không có cookie hoặc cookie sai: GET /admin là form đăng nhập, /admin/state 401, mọi POST 303 về /admin và không đổi gì", async (t) => {
  const s = await setup(t);
  addTenant(s.dataDir, "lan", HC);
  const before = snapshot(s.dataDir);
  for (const cookie of [undefined, "sid=" + "0".repeat(64), "other=1; sid=", "session=abc"]) {
    const page = await s.call("GET", "/admin", { cookie });
    assert.equal(page.status, 200);
    assert.match(page.text, /name="password"/);
    assert.match(page.text, /name="user" autocomplete="username"/);
    assert.ok(!page.text.includes("Thêm bot"));
    const state = await s.call("GET", "/admin/state", { cookie });
    assert.equal(state.status, 401);
    assert.equal(state.text, "");
    for (const p of POSTS.slice(1)) {
      const res = await s.call("POST", p, { cookie, form: FORMS });
      assert.equal(res.status, 303, p);
      assert.equal(res.location, "/admin", p);
    }
  }
  assert.equal(snapshot(s.dataDir), before);
  assert.equal(s.checks.length, 0);
  assert.equal(s.restarts.length, 0);
  assert.deepEqual(s.sessions.status(), []);
});

test("đăng nhập đúng: cookie đủ 5 thuộc tính, 303 về /admin, vào được dashboard", async (t) => {
  const s = await setup(t);
  const res = await s.call("POST", "/admin/login", { form: { user: "admin", password: PW } });
  assert.equal(res.status, 303);
  assert.equal(res.location, "/admin");
  const [cookie] = res.headers["set-cookie"];
  assert.match(cookie, /^sid=[0-9a-f]{64}; HttpOnly; Secure; SameSite=Strict; Path=\/admin; Max-Age=43200$/);
  const sid = cookie.split(";")[0];
  seenSids.add(sid.slice(4));
  const page = await s.dashboard(sid);
  assert.match(page, /Thêm bot/);
  assert.ok(!page.includes('name="password"'));
});

test("sai mật khẩu → bad-login; lần thứ 5 và 6 → locked, kể cả mật khẩu đúng", async (t) => {
  const s = await setup(t);
  const logged = [];
  t.mock.method(console, "error", (...a) => logged.push(a.join(" ")));
  for (let i = 1; i <= 4; i++) {
    const res = await s.call("POST", "/admin/login", { form: { user: "admin", password: "sai-mat-khau-" + i } });
    assert.equal(res.location, "/admin?msg=bad-login");
    assert.equal(res.headers["set-cookie"], undefined);
  }
  assert.equal((await s.call("POST", "/admin/login", { form: { user: "admin", password: "sai-5" } })).location, "/admin?msg=locked");
  const sixth = await s.call("POST", "/admin/login", { form: { user: "admin", password: PW } });
  assert.equal(sixth.location, "/admin?msg=locked");
  assert.equal(sixth.headers["set-cookie"], undefined);
  assert.match((await s.call("GET", "/admin?msg=locked")).text, /15 phút/);
  assert.deepEqual(logged, ["đăng nhập admin bị khóa 15 phút sau 5 lần sai"]);
});

test("POST thiếu Origin hoặc Origin lạ → 403 trên mọi route POST, kể cả có cookie; không đổi gì trên đĩa", async (t) => {
  const s = await setup(t);
  const logged = [];
  t.mock.method(console, "error", (...a) => logged.push(a.join(" ")));
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  const before = snapshot(s.dataDir);
  for (const origin of [null, "https://evil.example", "null", "http://admin.example.test", "https://admin.example.test:8443"]) {
    for (const p of [...POSTS, "/admin/khong-co"]) {
      const res = await s.call("POST", p, { cookie, origin, form: FORMS });
      assert.equal(res.status, 403, `${origin} ${p}`);
      assert.equal(res.text, "");
    }
  }
  assert.equal(snapshot(s.dataDir), before);
  assert.equal(s.checks.length, 0);
  assert.equal(s.restarts.length, 0);
  assert.deepEqual(s.sessions.status(), []);
  assert.equal((await s.call("GET", "/admin/state", { cookie })).status, 200, "logout did not run");
  // one fixed line per minute at most, never the header value
  assert.deepEqual(logged, ["yêu cầu POST bị từ chối: Origin không khớp PUBLIC_URL"]);
  s.clock.t += 60_000 - 1;
  await s.call("POST", "/admin/login", { origin: "https://evil.example", form: FORMS });
  assert.equal(logged.length, 1);
  s.clock.t += 1;
  await s.call("POST", "/admin/login", { origin: "https://evil.example", form: FORMS });
  assert.deepEqual(logged, ["yêu cầu POST bị từ chối: Origin không khớp PUBLIC_URL", "yêu cầu POST bị từ chối: Origin không khớp PUBLIC_URL"]);
});

test("Origin đúng PUBLIC_URL → POST được; Referrer-Policy same-origin trên /admin, no-referrer trên /q", async (t) => {
  const s = await setup(t);
  const ok = await s.call("POST", "/admin/login", { origin: PUBLIC, form: { user: "admin", password: PW } });
  assert.equal(ok.status, 303);
  assert.equal(ok.headers["referrer-policy"], "same-origin");
  seenSids.add(/^sid=([0-9a-f]+);/.exec(ok.headers["set-cookie"][0])[1]);
  const cookie = ok.headers["set-cookie"][0].split(";")[0];
  assert.equal((await s.call("GET", "/admin", { cookie })).headers["referrer-policy"], "same-origin");
  assert.equal((await s.call("GET", "/admin/state", { cookie })).headers["referrer-policy"], "same-origin");
  addTenant(s.dataDir, "lan", HC);
  await s.call("POST", "/admin/tenants/lan/qr", { cookie, form: "" });
  const { token } = s.sessions.status()[0];
  for (const p of [`/q/${token}`, `/q/${token}/state`, `/q/${"0".repeat(32)}`]) {
    assert.equal((await s.call("GET", p)).headers["referrer-policy"], "no-referrer", p);
  }
});

test("thêm bot → thư mục và .env có; dashboard liệt kê", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  const res = await s.call("POST", "/admin/tenants", { cookie, form: { name: "  lan  ", healthcheckUrl: ` ${HC} ` } });
  assert.equal(res.location, "/admin/tenants/lan?msg=added");
  assert.ok(fs.existsSync(path.join(s.dataDir, "lan", ".env")));
  const page = await s.bot(cookie, "lan", "?msg=added");
  assert.match(page, /Đã thêm bot/);
  assert.match(page, /<h1>lan </);
});

test("thêm bot tên sai / trùng tên → add-failed, không tạo gì", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  const before = snapshot(s.dataDir);
  for (const form of [
    { name: `../${path.basename(s.dataDir)}-x`, healthcheckUrl: HC },
    { name: "a b", healthcheckUrl: HC },
    { name: "", healthcheckUrl: HC },
    { name: "lan", healthcheckUrl: HC },
  ]) {
    const res = await s.call("POST", "/admin/tenants", { cookie, form });
    assert.equal(res.location, "/admin?msg=add-failed", JSON.stringify(form));
  }
  assert.equal(snapshot(s.dataDir), before);
  assert.ok(!fs.existsSync(s.dataDir + "-x"));
});

test("credential sai tiền tố → bad-prefix, không kiểm tra, không ghi", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  const before = snapshot(s.dataDir);
  for (const credential of ["sk-ant-xyz" + "a".repeat(30), "", "abc", PRO + "\nX=1"]) {
    const res = await s.call("POST", "/admin/tenants/lan/claude", { cookie, form: { credential } });
    assert.equal(res.location, "/admin/tenants/lan?msg=bad-prefix");
  }
  assert.equal(s.checks.length, 0);
  assert.equal(snapshot(s.dataDir), before);
});

test("kiểm tra thất bại → không ghi, đúng chỉ số lý do, trang hiện đúng lý do", async (t) => {
  let reason;
  const s = await setup(t, { check: async () => ({ ok: false, reason }) });
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  fs.mkdirSync(path.join(s.dataDir, "lan", "claude")); // the config dir is created before every check; nothing else may change
  const before = snapshot(s.dataDir);
  for (const [i, r] of REASONS.entries()) {
    reason = r;
    const res = await s.call("POST", "/admin/tenants/lan/claude", { cookie, form: { credential: i % 2 ? API : PRO } });
    assert.equal(res.location, `/admin/tenants/lan?msg=check-failed-${i}`);
    assert.ok((await s.dashboard(cookie, `?msg=check-failed-${i}`)).includes(`Kiểm tra thất bại: ${r}`));
  }
  reason = "lý do lạ <b>";
  const odd = await s.call("POST", "/admin/tenants/lan/claude", { cookie, form: { credential: PRO } });
  assert.equal(odd.location, "/admin/tenants/lan?msg=check-failed");
  assert.equal(snapshot(s.dataDir), before);
});

test("kiểm tra ok → ghi đúng loại, xóa loại kia; dashboard chỉ hiện 4 ký tự cuối", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  const envPath = path.join(s.dataDir, "lan", ".env");

  let res = await s.call("POST", "/admin/tenants/lan/claude", { cookie, form: { credential: `  ${API}  ` } });
  assert.equal(res.location, "/admin/tenants/lan?msg=claude-saved");
  assert.deepEqual(s.checks[0], { kind: "api", value: API, bin: "fake-claude", configDir: path.join(s.dataDir, "lan", "claude") });
  assert.equal(readEnvFile(envPath).ANTHROPIC_API_KEY, API);

  res = await s.call("POST", "/admin/tenants/lan/claude", { cookie, form: { credential: PRO } });
  assert.equal(res.location, "/admin/tenants/lan?msg=claude-saved");
  assert.equal(s.checks[1].kind, "pro");
  const env = readEnvFile(envPath);
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, PRO);
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  const page = await s.bot(cookie);
  assert.match(page, /Pro …WXYZ/);
  assert.match(page, /lưu \d{4}-\d\d-\d\d \d\d:\d\d UTC, hết hạn khoảng \d{4}-\d\d-\d\d \d\d:\d\d UTC/);
  assert.match(page, /type="password" name="credential" autocomplete="new-password"/);
});

test("CLAUDE_CONFIG_DIR tuyệt đối, đã tạo, nằm trong thư mục đối tác, kể cả khi dataDir là đường dẫn tương đối", async (t) => {
  let existed = false;
  const s = await setup(t, { relative: true, check: async (a) => { existed = fs.statSync(a.configDir, { throwIfNoEntry: false })?.isDirectory(); return { ok: true }; } });
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  const res = await s.call("POST", "/admin/tenants/lan/claude", { cookie, form: { credential: PRO } });
  assert.equal(res.location, "/admin/tenants/lan?msg=claude-saved");
  const { configDir } = s.checks[0];
  assert.ok(path.isAbsolute(configDir), configDir);
  assert.equal(existed, true, "created before the check");
  assert.equal(fs.realpathSync(configDir), fs.realpathSync(path.join(s.dataDir, "lan", "claude")));
});

test("một lần kiểm tra credential tại một thời điểm: lần thứ hai → check-busy, không chạy; lỗi cũng gỡ cờ", async (t) => {
  let release;
  let mode = "hold";
  const s = await setup(t, { check: () => {
    if (mode === "throw") { mode = "ok"; throw new Error("boom"); }
    if (mode === "ok") return { ok: true };
    return new Promise((r) => { release = r; });
  } });
  const logged = captureErrors(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  addTenant(s.dataDir, "mai", HC);
  const first = s.call("POST", "/admin/tenants/lan/claude", { cookie, form: { credential: PRO } });
  while (s.checks.length === 0) await new Promise((r) => setImmediate(r));
  const second = await s.call("POST", "/admin/tenants/mai/claude", { cookie, form: { credential: API } });
  assert.equal(second.location, "/admin/tenants/mai?msg=check-busy");
  assert.equal(s.checks.length, 1);
  assert.match(await s.dashboard(cookie, "?msg=check-busy"), /Đang kiểm tra một thông tin khác, thử lại sau/);
  release({ ok: true });
  assert.equal((await first).location, "/admin/tenants/lan?msg=claude-saved");
  mode = "throw";
  assert.equal((await s.call("POST", "/admin/tenants/mai/claude", { cookie, form: { credential: API } })).status, 500);
  assert.equal((await s.call("POST", "/admin/tenants/mai/claude", { cookie, form: { credential: API } })).location, "/admin/tenants/mai?msg=claude-saved");
  assert.deepEqual(logged, ["Error: boom"]);
});

test("link hết hạn chưa từng mở → 'Link hết hạn'; đã có tên → 'Đã hủy'", async (t) => {
  let fake = [];
  const s = await setup(t, { wrapSessions: (real) => ({ ...real, status: () => fake }) });
  const cookie = await s.login();
  for (const n of ["a", "b", "c", "d"]) addTenant(s.dataDir, n, HC);
  fake = [
    { tenant: "a", state: "declined", displayName: "", token: null },
    { tenant: "b", state: "error", displayName: "", token: null },
    { tenant: "c", state: "declined", displayName: "Lan", token: null },
    { tenant: "d", state: "error", displayName: "", token: "f".repeat(32) },
  ];
  
  const cell = async (n) => /<div data-part="login"[^>]*>(.*?)(?:<br>|<\/div>)/s.exec(await s.bot(cookie, n))[1];
  assert.equal(await cell("a"), "Link hết hạn");
  assert.equal(await cell("b"), "Link hết hạn");
  assert.equal(await cell("c"), "Đã hủy");
  assert.equal(await cell("d"), "Lỗi");
});

test("thông báo confirmed không nói đã lưu khi chưa lưu", async (t) => {
  const s = await setup(t);
  const page = (await s.call("GET", "/admin?msg=confirmed")).text;
  assert.match(page, /Đã xác nhận — xem mục Phiên Zalo để biết kết quả\./);
  assert.ok(!page.includes("Đã lưu phiên Zalo"));
});

test("credential cho bot không tồn tại hoặc tên lạ → 404, không kiểm tra", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  fs.mkdirSync(path.join(s.dataDir, "khong-env"));
  const before = snapshot(s.dataDir);
  for (const name of ["khong-co", "khong-env", "..%2f..%2fx", "..%2Flan", "%2e%2e", "lan%00", "%E0%A4%A", "a".repeat(65), "admin.env"]) {
    for (const what of ["claude", "qr", "confirm"]) {
      const res = await s.call("POST", `/admin/tenants/${name}/${what}`, { cookie, form: FORMS });
      assert.equal(res.status, 404, `${name}/${what}`);
    }
  }
  assert.equal(s.checks.length, 0);
  assert.deepEqual(s.sessions.status(), []);
  assert.equal(snapshot(s.dataDir), before);
});

test("QR: trang HTML không bắt đầu đăng nhập (xem trước link), /state bắt đầu một lần, sai token 404, tạo lần hai qr-busy", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  const res = await s.call("POST", "/admin/tenants/lan/qr", { cookie, form: "" });
  assert.equal(res.location, "/admin/tenants/lan?msg=qr-created");
  const { token } = s.sessions.status()[0];
  assert.ok((await s.bot(cookie)).includes(`${PUBLIC}/q/${token}`));
  assert.equal(s.starts.length, 0);

  for (let i = 0; i < 3; i++) assert.equal((await s.call("GET", `/q/${token}`)).status, 200);
  assert.equal(s.starts.length, 0, "a link preview must not start the login");
  assert.equal(s.sessions.status()[0].state, "pending");
  assert.equal((await s.call("GET", `/q/${token}/state?x=1`)).status, 200);
  assert.equal(s.starts.length, 1);
  assert.equal(s.starts[0].tenant, "lan");
  assert.equal((await s.call("GET", `/q/${token}/qr.png`)).status, 404);
  assert.equal(s.starts.length, 1);

  for (const p of [`/q/${"0".repeat(32)}`, "/q/", "/q", `/q/${token}/khac`, `/q/${token}x`]) {
    assert.equal((await s.call("GET", p)).status, 404, p);
  }
  assert.equal((await s.call("HEAD", `/q/${token}`)).status, 404);
  assert.equal((await s.call("POST", `/q/${token}`, { form: "" })).status, 404);

  assert.equal((await s.call("POST", "/admin/tenants/lan/qr", { cookie, form: "" })).location, "/admin/tenants/lan?msg=qr-busy");
});

test("QR: qr.png cũng bắt đầu đăng nhập", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  await s.call("POST", "/admin/tenants/lan/qr", { cookie, form: "" });
  const { token } = s.sessions.status()[0];
  assert.equal((await s.call("GET", `/q/${token}/qr.png?n=0`)).status, 404); // no QR yet
  assert.equal(s.starts.length, 1);
});

test("xác nhận: không có gì → nothing-to-confirm; lưu → confirmed rồi gợi ý bấm nút khởi động lại; hủy → cancelled", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  addTenant(s.dataDir, "mai", HC);
  assert.equal((await s.call("POST", "/admin/tenants/lan/confirm", { cookie, form: { decision: "save" } })).location, "/admin/tenants/lan?msg=nothing-to-confirm");

  for (const name of ["lan", "mai"]) {
    await s.call("POST", `/admin/tenants/${name}/qr`, { cookie, form: "" });
    const { token } = s.sessions.status().find((x) => x.tenant === name);
    await s.call("GET", `/q/${token}/state`);
  }
  const [lan, mai] = s.starts;
  const lanAnswer = lan.confirm("Cô <b>Lan</b>");
  const maiAnswer = mai.confirm("Mai");
  let page = await s.bot(cookie);
  assert.ok(page.includes("Cô &lt;b&gt;Lan&lt;/b&gt;"));
  assert.ok(!page.includes("<b>Lan</b>"));
  assert.match(page, /Lưu phiên/);
  assert.match(page, /Hủy/);

  assert.equal((await s.call("POST", "/admin/tenants/lan/confirm", { cookie, form: { decision: "khac" } })).status, 400);
  assert.equal((await s.call("POST", "/admin/tenants/lan/confirm", { cookie, form: { decision: "save" } })).location, "/admin/tenants/lan?msg=confirmed");
  assert.equal(await lanAnswer, true);
  assert.equal((await s.call("POST", "/admin/tenants/mai/confirm", { cookie, form: { decision: "cancel" } })).location, "/admin/tenants/mai?msg=cancelled");
  assert.equal(await maiAnswer, false);

  lan.finish("saved");
  await new Promise((r) => setImmediate(r));
  page = await s.bot(cookie);
  assert.match(page, /Bấm “Khởi động lại bot”/);
  assert.ok(!page.includes("pm2 restart"));
});

test("/admin/state: JSON của status() không có token", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  await s.call("POST", "/admin/tenants/lan/qr", { cookie, form: "" });
  const { token } = s.sessions.status()[0];
  const res = await s.call("GET", "/admin/state", { cookie });
  assert.equal(res.status, 200);
  assert.match(res.headers["content-type"], /^application\/json/);
  assert.deepEqual(JSON.parse(res.text), [{ tenant: "lan", state: "pending", displayName: "", auto: false }]);
  assert.ok(!res.text.includes(token));
  assert.ok(!res.text.includes("token"));
});

test("đăng xuất: hết hạn cookie, phiên không dùng được nữa", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  const res = await s.call("POST", "/admin/logout", { cookie, form: "" });
  assert.equal(res.status, 303);
  assert.equal(res.location, "/admin");
  assert.match(res.headers["set-cookie"][0], /^sid=; HttpOnly; Secure; SameSite=Strict; Path=\/admin; Max-Age=0$/);
  assert.equal((await s.call("GET", "/admin/state", { cookie })).status, 401);
});

test("body 9 KB → 413 và đóng kết nối, không chạy hành động", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  const big = "name=x&healthcheckUrl=" + "a".repeat(9 * 1024);
  for (const [p, c] of [["/admin/login", undefined], ["/admin/tenants", cookie]]) {
    const res = await s.call("POST", p, { cookie: c, form: big });
    assert.equal(res.status, 413);
    assert.equal(res.headers.connection, "close");
  }
  assert.deepEqual(fs.readdirSync(s.dataDir), []);
});

test("body chunked quá 8 KB → 413 khi đang đọc", async (t) => {
  const s = await setup(t);
  const status = await new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: s.port, method: "POST", path: "/admin/login", agent: false,
      headers: { origin: PUBLIC, "content-type": "application/x-www-form-urlencoded" } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on("error", reject);
    req.write("password=" + "a".repeat(5000));
    setTimeout(() => req.write("a".repeat(5000)), 20); // request left open: the server must answer without waiting for the end
  });
  assert.equal(status, 413);
});

test("percent-encoding hỏng: trong body → 400, trong đường dẫn → 404; sai content-type → 415", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  assert.equal((await s.call("POST", "/admin/login", { form: "password=%E0%A4%A" })).status, 400);
  assert.equal((await s.call("POST", "/admin/tenants", { cookie, form: "name=a%ZZ&healthcheckUrl=x" })).status, 400);
  assert.equal((await s.call("POST", "/admin/tenants/%E0%A4%A/qr", { cookie, form: "" })).status, 404);
  assert.equal((await s.call("GET", "/q/%E0%A4%A")).status, 404);
  assert.equal((await s.call("POST", "/admin/login", { form: JSON.stringify({ user: "admin", password: PW }), type: "application/json" })).status, 415);
  assert.equal((await s.call("POST", "/admin/tenants", { cookie, form: "name=x", type: "text/plain" })).status, 415);
  assert.equal(fs.readdirSync(s.dataDir).length, 1);
});

test("sai method hoặc đường dẫn → 404", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "x", HC);
  for (const [m, p] of [["HEAD", "/admin"], ["PUT", "/admin"], ["DELETE", "/admin"], ["OPTIONS", "/admin"], ["GET", "/admin/login"], ["GET", "/"],
    ["GET", "/admin/"], ["GET", "/admin/tenants"], ["GET", "/admin/tenants/x/qr"], ["GET", "/admin/logout"], ["POST", "/admin"], ["POST", "/admin/state"],
    ["GET", "/admin/tenants/..%2f..%2fx/qr"], ["POST", "/admin/tenants/x/khac"], ["POST", "/admin/tenants/x/qr/y"]]) {
    const res = await s.call(m, p, { cookie, form: m === "POST" ? "" : undefined });
    assert.equal(res.status, 404, `${m} ${p}`);
  }
  assert.deepEqual(s.sessions.status(), []);
});

test("msg lạ không hiện gì và không bị phản chiếu; msg đã biết hiện đúng chữ", async (t) => {
  const s = await setup(t);
  const plain = (await s.call("GET", "/admin")).text;
  for (const q of ["?msg=%3Cscript%3Ezzqq", "?msg=constructor", "?msg=__proto__", "?msg=zzqq"]) {
    const page = (await s.call("GET", "/admin" + q)).text;
    assert.equal(page, plain, q);
    assert.ok(!page.includes("zzqq"));
  }
  assert.match((await s.call("GET", "/admin?msg=bad-login")).text, /Sai tên đăng nhập hoặc mật khẩu/);
});

test("trang có CSP đủ chặt và script poll /admin/state", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  const res = await s.call("GET", "/admin", { cookie });
  const csp = res.headers["content-security-policy"];
  for (const d of ["default-src 'none'", "form-action 'self'", "frame-ancestors 'none'"]) assert.ok(csp.includes(d), d);
  assert.match(res.text, /fetch\("\/admin\/state"/);
  assert.match(res.text, /3000/);
});

test("lỗi bất ngờ → 500 rỗng, console.error không chứa bí mật", async (t) => {
  const s = await setup(t, { check: async () => { throw new Error("boom"); } });
  const logged = [];
  t.mock.method(console, "error", (...a) => logged.push(a.join(" ")));
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  const res = await s.call("POST", "/admin/tenants/lan/claude", { cookie, form: { credential: PRO } });
  assert.equal(res.status, 500);
  assert.equal(res.text, "");
  assert.deepEqual(logged, ["Error: boom"]);
});

test("request HTTP hỏng → 400 kèm header bảo mật", async (t) => {
  const s = await setup(t);
  const raw = await new Promise((resolve, reject) => {
    const sock = net.connect(s.port, "127.0.0.1", () => sock.write("BLAH /admin HTTP/1.1\r\n\r\n"));
    let out = "";
    sock.on("data", (d) => (out += d));
    sock.on("end", () => resolve(out));
    sock.on("error", reject);
  });
  assert.match(raw, /^HTTP\/1\.1 400/);
  assert.match(raw, /Cache-Control: no-store/);
  assert.match(raw, /Content-Security-Policy: default-src 'none'/);
});

test("publicUrl là hàm: origin được tính lại ở mỗi request", async (t) => {
  captureErrors(t); // the 403s log one line
  let url = "https://truoc.example.test";
  const sessions = createLoginSessions({ startLogin: () => new Promise(() => {}) });
  const server = createAdminServer({
    dataDir: os.tmpdir(), publicUrl: () => url, sessions, checkCredential: async () => ({ ok: true }),
    auth: createAuth({ passwordHash: HASH }),
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(async () => { sessions.stop(); server.closeAllConnections(); await new Promise((r) => server.close(r)); });
  const post = (origin) => fetch(`http://127.0.0.1:${server.address().port}/admin/login`, {
    method: "POST", redirect: "manual", headers: { origin, "content-type": "application/x-www-form-urlencoded" }, body: "password=sai",
  }).then((r) => r.status);
  assert.equal(await post("https://truoc.example.test"), 303);
  assert.equal(await post("http://127.0.0.1:5555"), 403);
  url = "http://127.0.0.1:5555";
  assert.equal(await post("http://127.0.0.1:5555"), 303);
  assert.equal(await post("https://truoc.example.test"), 403);
});

const captureErrors = (t) => {
  const logged = [];
  t.mock.method(console, "error", (...a) => logged.push(a.join(" ")));
  return logged;
};

test("lưu credential lỗi sau khi kiểm tra ok → claude-save-failed và có ghi log", async (t) => {
  let dir;
  // The tenant disappears during the check, so setClaudeCredential throws.
  const s = await setup(t, { check: async () => { fs.rmSync(path.join(dir, "lan", ".env")); return { ok: true }; } });
  dir = s.dataDir;
  const logged = captureErrors(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  const res = await s.call("POST", "/admin/tenants/lan/claude", { cookie, form: { credential: PRO } });
  assert.equal(res.location, "/admin/tenants/lan?msg=claude-save-failed");
  assert.deepEqual(logged, ["Error: không có đối tác này"]);
});

test("sessions.create: bận → qr-busy không log; lỗi khác → qr-failed có log", async (t) => {
  let boom = false;
  const s = await setup(t, { wrapSessions: (real) => ({ ...real, create: (n) => { if (boom) throw new Error("hỏng"); return real.create(n); } }) });
  const logged = captureErrors(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  assert.equal((await s.call("POST", "/admin/tenants/lan/qr", { cookie, form: "" })).location, "/admin/tenants/lan?msg=qr-created");
  assert.equal((await s.call("POST", "/admin/tenants/lan/qr", { cookie, form: "" })).location, "/admin/tenants/lan?msg=qr-busy");
  assert.deepEqual(logged, []);
  boom = true;
  assert.equal((await s.call("POST", "/admin/tenants/lan/qr", { cookie, form: "" })).location, "/admin/tenants/lan?msg=qr-failed");
  assert.deepEqual(logged, ["Error: hỏng"]);
  assert.match(await s.dashboard(cookie, "?msg=qr-failed"), /Không tạo được link QR/);
});

test("addTenant: lỗi kiểm tra dữ liệu không log; lỗi hệ thống → add-failed có log", async (t) => {
  const s = await setup(t);
  const logged = captureErrors(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  for (const form of [{ name: "a b" }, { name: "lan" }]) {
    assert.equal((await s.call("POST", "/admin/tenants", { cookie, form })).location, "/admin?msg=add-failed");
  }
  assert.deepEqual(logged, []);
  fs.rmSync(s.dataDir, { recursive: true });
  fs.writeFileSync(s.dataDir, ""); // dataDir is now a file: mkdir fails
  assert.equal((await s.call("POST", "/admin/tenants", { cookie, form: { name: "moi", healthcheckUrl: HC } })).location, "/admin?msg=add-failed");
  assert.equal(logged.length, 1);
  fs.rmSync(s.dataDir);
  fs.mkdirSync(s.dataDir);
});

test("/q/<token> 200 có CSP đủ chỉ thị (helper kiểm tra)", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  await s.call("POST", "/admin/tenants/lan/qr", { cookie, form: "" });
  const { token } = s.sessions.status()[0];
  for (const p of [`/q/${token}`, `/q/${token}/state`]) assert.equal((await s.call("GET", p)).status, 200);
});

test("script: lấy mốc ngay khi tải, đổi thì về /admin không kèm msg", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  const html = await s.dashboard(cookie, "?msg=added");
  assert.ok(html.includes('const state = () => fetch("/admin/state"'));
  assert.ok(html.includes("const first = state()"));
  assert.ok(html.includes("location.replace(location.pathname)"));
  assert.ok(!html.includes("location.reload"));
  assert.ok(html.includes("i === document.activeElement || i.value"));
});

test("headersTimeout và requestTimeout 15 giây", async (t) => {
  const s = await setup(t);
  assert.equal(s.server.headersTimeout, 15_000);
  assert.equal(s.server.requestTimeout, 15_000);
});

const withSession = (dataDir, name) => fs.writeFileSync(path.join(dataDir, name, "credentials.json"), "{}");

test("khởi động lại bot: nút chỉ hiện ở bot đã có phiên; chưa có phiên → restart-no-session, không chạy gì", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  addTenant(s.dataDir, "mai", HC);
  withSession(s.dataDir, "lan");
  const page = (await s.bot(cookie)) + (await s.bot(cookie, "mai"));
  assert.ok(page.includes('action="/admin/tenants/lan/restart"'));
  assert.ok(!page.includes('action="/admin/tenants/mai/restart"'));
  assert.equal((await s.call("POST", "/admin/tenants/mai/restart", { cookie, form: "" })).location, "/admin/tenants/mai?msg=restart-no-session");
  assert.equal((await s.call("POST", "/admin/tenants/khong-co/restart", { cookie, form: "" })).status, 404);
  assert.equal((await s.call("POST", "/admin/tenants/-x/restart", { cookie, form: "" })).status, 404);
  assert.equal(s.restarts.length, 0);
});

test("khởi động lại bot: mỗi kết quả của pm2 ra đúng một thông báo cố định; chỉ tên bot được truyền đi", async (t) => {
  let result;
  const s = await setup(t, { restart: async () => result });
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  withSession(s.dataDir, "lan");
  const cases = [
    [{ ok: true, started: false }, "restarted", /Đã khởi động lại bot/],
    [{ ok: true, started: true }, "started", /lần đầu/],
    [{ ok: false, reason: "NOT_INSTALLED" }, "restart-NOT_INSTALLED", /chưa cài pm2/],
    [{ ok: false, reason: "TIMEOUT" }, "restart-TIMEOUT", /30 giây/],
    [{ ok: false, reason: "FAILED" }, "restart-FAILED", /pm2 logs/],
    [{ ok: false, reason: "<script>" }, "restart-FAILED", /pm2 logs/],
    [undefined, "restart-FAILED", /pm2 logs/],
  ];
  for (const [r, code, text] of cases) {
    result = r;
    const res = await s.call("POST", "/admin/tenants/lan/restart", { cookie, form: { name: "khac", x: "; rm -rf" } });
    assert.equal(res.location, `/admin/tenants/lan?msg=${code}`);
    assert.match(await s.dashboard(cookie, `?msg=${code}`), text);
  }
  assert.deepEqual(s.restarts, cases.map(() => ({ name: "lan" })));
});

test("khởi động lại bot: mỗi lúc một lệnh; lệnh ném lỗi thì cờ vẫn được gỡ", async (t) => {
  let release, calls = 0;
  const s = await setup(t, {
    restart: () => {
      calls++;
      if (calls === 1) return new Promise((r) => (release = r));
      if (calls === 2) throw new Error("hỏng");
      return { ok: true, started: false };
    },
  });
  const logged = [];
  t.mock.method(console, "error", (...a) => logged.push(a.join(" ")));
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  withSession(s.dataDir, "lan");
  const first = s.call("POST", "/admin/tenants/lan/restart", { cookie, form: "" });
  while (!release) await new Promise((r) => setImmediate(r));
  assert.equal((await s.call("POST", "/admin/tenants/lan/restart", { cookie, form: "" })).location, "/admin/tenants/lan?msg=restart-busy");
  assert.equal(calls, 1);
  release({ ok: true, started: false });
  assert.equal((await first).location, "/admin/tenants/lan?msg=restarted");
  assert.equal((await s.call("POST", "/admin/tenants/lan/restart", { cookie, form: "" })).status, 500); // throws
  assert.equal(logged.length, 1);
  assert.equal((await s.call("POST", "/admin/tenants/lan/restart", { cookie, form: "" })).location, "/admin/tenants/lan?msg=restarted");
});

test("khởi động lại bot: thư mục cũ có tên pm2 hiểu thành thứ khác (-x, all, default, 0) → không có nút, restart-bad-name, không chạy gì", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  for (const name of ["-x", "all", "default", "0"]) {
    fs.mkdirSync(path.join(s.dataDir, name));
    fs.writeFileSync(path.join(s.dataDir, name, ".env"), `HEALTHCHECK_URL=${HC}\n`);
    withSession(s.dataDir, name);
    assert.ok(!(await s.dashboard(cookie)).includes(`action="/admin/tenants/${name}/restart"`), name);
    assert.equal((await s.call("POST", `/admin/tenants/${name}/restart`, { cookie, form: "" })).location, `/admin/tenants/${name}?msg=restart-bad-name`, name);
  }
  assert.match(await s.dashboard(cookie, "?msg=restart-bad-name"), /không dùng được với pm2/);
  assert.equal(s.restarts.length, 0);
});

const ACCESS_TEXT = "NOI-DUNG-TIN-BI-MAT";
// Store made by the bot's own code, as on a real machine.
function seedStore(dataDir, name, rows, groupNames = {}) {
  const st = openStore(path.join(dataDir, name, "messages.sqlite"));
  let i = 0;
  for (const [g, uid, dName] of rows) st.save({ group_id: g, msg_id: String(++i), sender_id: uid, sender_name: dName, ts: 1000 + i, type: "webchat", text: ACCESS_TEXT, raw: "{}" }, "live");
  for (const [g, gName] of Object.entries(groupNames)) st.setGroupName(g, gName, 1);
  st.close();
}
const ACCESS_POSTS = ["/admin/tenants/lan/access/default", "/admin/tenants/lan/access/group"];
const permRows = (dataDir) => {
  const db = new DatabaseSync(path.join(dataDir, "lan", "messages.sqlite"));
  try { return db.prepare("SELECT group_id, user_id FROM permissions ORDER BY group_id, user_id").all().map((r) => `${r.group_id}:${r.user_id}`); } finally { db.close(); }
};

test("quyền hỏi: chưa đăng nhập → 303 về /admin ở GET và cả hai POST, không ghi gì; sai Origin → 403", async (t) => {
  const s = await setup(t);
  captureErrors(t);
  addTenant(s.dataDir, "lan", HC);
  seedStore(s.dataDir, "lan", [["g1", "u1", "Anh-Ten-Rieng"]]);
  for (const cookie of [undefined, "sid=" + "0".repeat(64)]) {
    for (const p of ["/admin/tenants/lan/access", "/admin/tenants/khong-co/access"]) {
      const res = await s.call("GET", p, { cookie });
      assert.equal(res.status, 303, p);
      assert.equal(res.location, "/admin");
      assert.ok(!res.text.includes("Anh-Ten-Rieng"));
    }
    for (const p of ACCESS_POSTS) {
      const res = await s.call("POST", p, { cookie, form: { group_id: "g1", user_id: "u1" } });
      assert.equal(res.status, 303, p);
      assert.equal(res.location, "/admin");
    }
  }
  const cookie = await s.login();
  for (const p of ACCESS_POSTS) {
    assert.equal((await s.call("POST", p, { cookie, origin: "https://evil.example", form: { group_id: "g1", user_id: "u1" } })).status, 403);
  }
  assert.deepEqual(permRows(s.dataDir), []);
});

test("quyền hỏi: bot không có → 404; kho chưa có → câu cố định, không tạo file, POST → access-failed", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  for (const p of ["/admin/tenants/khong-co/access", "/admin/tenants/..%2flan/access", "/admin/tenants/%E0%A4%A/access", "/admin/tenants/lan/access/x"]) {
    assert.equal((await s.call("GET", p, { cookie })).status, 404, p);
  }
  for (const p of ["/admin/tenants/khong-co/access/default", "/admin/tenants/khong-co/access/group", "/admin/tenants/lan/access"]) {
    assert.equal((await s.call("POST", p, { cookie, form: "user_id=u1" })).status, 404, p);
  }
  const page = await s.call("GET", "/admin/tenants/lan/access", { cookie });
  assert.equal(page.status, 200);
  assert.ok(page.text.includes("Bot này chưa chạy lần nào nên chưa có dữ liệu. Hãy khởi động bot rồi quay lại."));
  assert.ok(!page.text.includes('action="/admin/tenants/lan/access/'), "no permission form; only the header's logout form");
  for (const p of ACCESS_POSTS) {
    const res = await s.call("POST", p, { cookie, form: { group_id: "g1", user_id: "u1" } });
    assert.equal(res.location, "/admin/tenants/lan/access?msg=access-failed");
  }
  assert.ok(!fs.existsSync(path.join(s.dataDir, "lan", "messages.sqlite")));
});

test("quyền hỏi: tên có HTML được escape, kể cả trong thuộc tính; không hiện nội dung tin; dashboard có liên kết", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  seedStore(s.dataDir, "lan", [["g\"><b>1", "u\"><i>1", "<script>alert(1)</script>\"An"], ["g2", "u2", null], ["g2", "u5", "   "]], { "g\"><b>1": "<script>nhom</script>\"" });
  const page = (await s.call("GET", "/admin/tenants/lan/access", { cookie })).text;
  assert.ok(!page.includes("<script>"));
  assert.ok(!page.includes("<b>") && !page.includes("<i>"));
  assert.ok(page.includes("&lt;script&gt;alert(1)&lt;/script&gt;&quot;An"));
  assert.ok(page.includes("&lt;script&gt;nhom&lt;/script&gt;&quot;"));
  assert.ok(page.includes('value="u&quot;&gt;&lt;i&gt;1"'));
  assert.ok(page.includes('name="group_id" value="g&quot;&gt;&lt;b&gt;1"'));
  assert.ok(page.includes(">g2<"), "a group without a name shows its id");
  for (const id of ["u2", "u5"]) assert.ok(page.includes(`> ${id} <small>(${id})</small>`), `${id}: a null or blank name shows the id`);
  assert.ok(page.includes("Người hỏi mặc định (được hỏi ở mọi group)"));
  assert.ok(page.includes('href="/admin"'));
  assert.ok(!page.includes(ACCESS_TEXT));
  assert.ok((await s.bot(cookie)).includes('<a href="/admin/tenants/lan/access">Quyền hỏi</a>'));
});

test("quyền hỏi: tick rồi lưu → trang hiện đã tick; id lạ → access-failed, không ghi; msg hiện đúng chữ", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  seedStore(s.dataDir, "lan", [["g1", "u1", "An"], ["g1", "u2", "Bình"], ["g2", "u3", "Chi"]], { g1: "Nhóm A" });
  const DEFAULT = "/admin/tenants/lan/access/default", GROUP = "/admin/tenants/lan/access/group";
  const SAVED = "/admin/tenants/lan/access?msg=access-saved", FAILED = "/admin/tenants/lan/access?msg=access-failed";
  assert.equal((await s.call("POST", DEFAULT, { cookie, form: "user_id=u1&user_id=u3" })).location, SAVED);
  assert.equal((await s.call("POST", GROUP, { cookie, form: "group_id=g1&user_id=u2" })).location, SAVED);
  assert.deepEqual(permRows(s.dataDir), ["*:u1", "*:u3", "g1:u2"]);
  const page = (await s.call("GET", "/admin/tenants/lan/access?msg=access-saved", { cookie })).text;
  assert.ok(page.includes("Đã lưu quyền hỏi."));
  const checked = [...page.matchAll(/<input type="checkbox" name="user_id" value="([^"]+)" checked>/g)].map((m) => m[1]);
  assert.deepEqual(checked, ["u1", "u3", "u2"]); // default list u1, u3; then g1's member u2

  for (const [p, form] of [[DEFAULT, "user_id=u9"], [DEFAULT, "user_id=0"], [GROUP, "group_id=g1&user_id=u3"], [GROUP, "group_id=g9"],
    [GROUP, "group_id=*&user_id=u1"], [GROUP, "user_id=u1"]]) {
    assert.equal((await s.call("POST", p, { cookie, form })).location, FAILED, form);
  }
  assert.deepEqual(permRows(s.dataDir), ["*:u1", "*:u3", "g1:u2"]);
  assert.match((await s.call("GET", "/admin/tenants/lan/access?msg=access-failed", { cookie })).text, /Không lưu được quyền hỏi\./);
  const plain = (await s.call("GET", "/admin/tenants/lan/access", { cookie })).text;
  for (const q of ["?msg=%3Cscript%3Ezzqq", "?msg=__proto__", "?msg=zzqq"]) {
    assert.equal((await s.call("GET", "/admin/tenants/lan/access" + q, { cookie })).text, plain, q);
  }
  assert.equal((await s.call("POST", DEFAULT, { cookie, form: "" })).location, SAVED); // an empty list clears it
  assert.deepEqual(permRows(s.dataDir), ["g1:u2"]);
  // photo reading: one switch per group, off until ticked, saved with the group's form
  const imagesOn = async () => [...(await s.call("GET", "/admin/tenants/lan/access", { cookie })).text.matchAll(/name="group_id" value="([^"]+)">[^]*?name="images" value="1"( checked)?>/g)].map((m) => m[1] + (m[2] ? ":on" : ":off"));
  assert.deepEqual(await imagesOn(), ["g1:off", "g2:off"]);
  assert.equal((await s.call("POST", GROUP, { cookie, form: "group_id=g2&images=1" })).location, SAVED);
  assert.deepEqual(await imagesOn(), ["g1:off", "g2:on"]);
  assert.equal((await s.call("POST", GROUP, { cookie, form: "group_id=g2" })).location, SAVED);
  assert.deepEqual(await imagesOn(), ["g1:off", "g2:off"]);
  assert.deepEqual(permRows(s.dataDir), ["g1:u2"]);
  // reminder times: saved with the group's form, checked first; a bad value saves nothing
  const timesOf = async () => [...(await s.call("GET", "/admin/tenants/lan/access", { cookie })).text.matchAll(/name="group_id" value="([^"]+)">[^]*?name="times" value="([^"]*)"/g)].map((m) => `${m[1]}=${m[2]}`);
  assert.equal((await s.call("POST", GROUP, { cookie, form: "group_id=g2&user_id=u3&times=17h%2C+8h30" })).location, SAVED);
  assert.deepEqual(await timesOf(), ["g1=", "g2=08:30, 17:00"]);
  assert.equal((await s.call("POST", GROUP, { cookie, form: "group_id=g2&times=8h30+s%C3%A1ng" })).location, "/admin/tenants/lan/access?msg=times-invalid");
  assert.deepEqual(permRows(s.dataDir), ["g1:u2", "g2:u3"]);
  assert.match((await s.call("GET", "/admin/tenants/lan/access?msg=times-invalid", { cookie })).text, /Giờ nhắc không hợp lệ/);
  assert.equal((await s.call("POST", GROUP, { cookie, form: "group_id=g2&times=" })).location, SAVED);
  assert.deepEqual(await timesOf(), ["g1=", "g2="]);
});

test("quyền hỏi: body 20 KB được nhận ở access/group nhưng 413 ở /claude; quá 64 KB → 413", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  seedStore(s.dataDir, "lan", [["g1", "u1", "An"]]);
  const big = "group_id=g1&" + Array(1800).fill("user_id=u1").join("&");
  assert.ok(big.length > 19 * 1024 && big.length < 64 * 1024);
  assert.equal((await s.call("POST", "/admin/tenants/lan/access/group", { cookie, form: big })).location, "/admin/tenants/lan/access?msg=access-saved");
  assert.deepEqual(permRows(s.dataDir), ["g1:u1"]);
  const claude = await s.call("POST", "/admin/tenants/lan/claude", { cookie, form: "credential=" + "a".repeat(20 * 1024) });
  assert.equal(claude.status, 413);
  assert.equal(s.checks.length, 0);
  const huge = await s.call("POST", "/admin/tenants/lan/access/default", { cookie, form: "user_id=" + "a".repeat(65 * 1024) });
  assert.equal(huge.status, 413);
  assert.equal(huge.headers.connection, "close");
});

test("quyền hỏi: lỗi bất ngờ khi lưu → access-failed, có một dòng log không chứa id", async (t) => {
  const s = await setup(t);
  const logged = captureErrors(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  fs.writeFileSync(path.join(s.dataDir, "lan", "messages.sqlite"), "không phải sqlite ".repeat(100));
  const res = await s.call("POST", "/admin/tenants/lan/access/default", { cookie, form: "user_id=uid-rieng" });
  assert.equal(res.location, "/admin/tenants/lan/access?msg=access-failed");
  assert.equal(logged.length, 1);
  assert.ok(!logged[0].includes("uid-rieng"));
});

test("cột Trạng thái: chưa có / đang chạy / không phản hồi sau 15 phút / sự cố (chữ được escape); nút Claude đổi nhãn khi đã có credential", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  for (const n of ["a", "b", "c", "d"]) addTenant(s.dataDir, n, HC);
  const put = (n, st) => fs.writeFileSync(path.join(s.dataDir, n, "status.json"), JSON.stringify(st));
  put("b", { at: s.clock.t - 15 * 60_000, ok: true, text: "" });
  put("c", { at: s.clock.t - 15 * 60_000 - 1, ok: true, text: "" });
  put("d", { at: s.clock.t, ok: false, text: "cần login lại: <b>phiên</b> bị từ chối" });
  const pages = {};
  for (const n of ["a", "b", "c", "d"]) pages[n] = await s.bot(cookie, n);
  let page = await s.dashboard(cookie);
  const cell = (n) => /<div data-part="status">(.*?)<\/div>/s.exec(pages[n])[1];
  assert.equal(cell("a"), "chưa có");
  assert.match(cell("b"), /^Đang chạy \(ping /);
  assert.match(cell("c"), /^Không phản hồi từ /);
  assert.match(cell("d"), /^Sự cố lúc .*: cần login lại: &lt;b&gt;phiên&lt;\/b&gt; bị từ chối$/);
  assert.deepEqual([...page.matchAll(/<tr data-bot="(\w)">.*?<span class="badge (\w*)">([^<]+)</gs)].map((m) => m.slice(1).join("|")), ["a||Chưa chạy", "b|ok|Đang chạy", "c|err|Không phản hồi", "d|err|Sự cố"]);
  assert.ok(pages.a.includes("<button>Lưu Claude</button>") && !pages.a.includes("<button>Đổi Claude</button>"));
  await s.call("POST", "/admin/tenants/a/claude", { cookie, form: { credential: PRO } });
  page = await s.bot(cookie, "a");
  assert.ok(page.includes("<button>Đổi Claude</button>"));
});

test("xóa bot: gõ sai tên → delete-mismatch, không chạy gì; đúng tên → dừng pm2 rồi chuyển thư mục, hết trên trang", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  addTenant(s.dataDir, "mai", HC);
  assert.ok((await s.bot(cookie)).includes('action="/admin/tenants/lan/delete"'));
  for (const confirm of ["", "mai", "LAN", "lan2"]) {
    assert.equal((await s.call("POST", "/admin/tenants/lan/delete", { cookie, form: { confirm } })).location, "/admin/tenants/lan?msg=delete-mismatch");
  }
  assert.equal(s.removes.length, 0);
  assert.ok(fs.existsSync(path.join(s.dataDir, "lan")));
  assert.equal((await s.call("POST", "/admin/tenants/lan/delete", { cookie, form: { confirm: " lan " } })).location, "/admin?msg=deleted");
  assert.deepEqual(s.removes, [{ name: "lan" }]);
  assert.deepEqual(fs.readdirSync(s.dataDir).sort(), [`.deleted-lan-${s.clock.t}`, "mai"]);
  assert.ok(fs.existsSync(path.join(s.dataDir, `.deleted-lan-${s.clock.t}`, ".env")));
  const page = await s.dashboard(cookie, "?msg=deleted");
  assert.ok(!page.includes("/admin/tenants/lan") && page.includes("Đã xóa bot."));
  assert.equal((await s.call("POST", "/admin/tenants/lan/delete", { cookie, form: { confirm: "lan" } })).status, 404);
});

test("xóa bot: pm2 lỗi hoặc treo → delete-failed, thư mục còn nguyên; chưa cài pm2 → vẫn xóa; đang đăng nhập QR → delete-busy", async (t) => {
  let result = { ok: false, reason: "FAILED" };
  const s = await setup(t, { remove: async () => result });
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  const del = async () => (await s.call("POST", "/admin/tenants/lan/delete", { cookie, form: { confirm: "lan" } })).location;
  assert.equal(await del(), "/admin/tenants/lan?msg=delete-failed");
  result = { ok: false, reason: "TIMEOUT" };
  assert.equal(await del(), "/admin/tenants/lan?msg=delete-failed");
  assert.ok(fs.existsSync(path.join(s.dataDir, "lan", ".env")));
  await s.call("POST", "/admin/tenants/lan/qr", { cookie, form: "" });
  assert.equal(await del(), "/admin/tenants/lan?msg=delete-busy");
  assert.equal(s.removes.length, 2);
  addTenant(s.dataDir, "mai", HC);
  result = { ok: false, reason: "NOT_INSTALLED" };
  assert.equal((await s.call("POST", "/admin/tenants/mai/delete", { cookie, form: { confirm: "mai" } })).location, "/admin?msg=deleted");
  assert.ok(!fs.existsSync(path.join(s.dataDir, "mai")));
});

test("link cố định: bot chưa ghim hoặc token lạ → 404; đã ghim → 302 sang /q của một phiên auto, mở lại dùng chung phiên; quá 6 lần một giờ → 429", async (t) => {
  const s = await setup(t);
  addTenant(s.dataDir, "lan", HC);
  addTenant(s.dataDir, "mai", HC);
  pinAccount(s.dataDir, "lan", "123456");
  const token = listTenants(s.dataDir).find((x) => x.name === "lan").loginToken;
  for (const p of ["/l/" + "0".repeat(32), "/l/" + token.toUpperCase(), "/l/" + token + "/x", "/l/"]) assert.equal((await s.call("GET", p)).status, 404, p);
  assert.equal((await s.call("POST", "/l/" + token, { form: "" })).status, 404);
  assert.equal(s.sessions.status().length, 0);

  const first = await s.call("GET", "/l/" + token);
  assert.equal(first.status, 302);
  assert.match(first.location, /^\/q\/[0-9a-f]{32}$/);
  assert.deepEqual(s.sessions.status().map((x) => [x.tenant, x.state, x.auto]), [["lan", "pending", true]]);
  assert.equal((await s.call("GET", "/l/" + token)).location, first.location);
  assert.equal(s.starts.length, 0); // the redirect alone starts no login
  assert.equal((await s.call("GET", first.location + "/state")).status, 200);
  assert.equal(await s.starts[0].confirm("Lan", "999"), "wrong-account");
  assert.equal(await s.starts[0].confirm("Lan", "123456"), true);

  for (let i = 1; i < 6; i++) {
    s.starts.at(-1).finish("declined");
    await new Promise((r) => setImmediate(r));
    const again = await s.call("GET", "/l/" + token);
    assert.equal(again.status, 302, `lần ${i + 1}`);
    await s.call("GET", again.location + "/state");
  }
  s.starts.at(-1).finish("declined");
  await new Promise((r) => setImmediate(r));
  const limited = await s.call("GET", "/l/" + token);
  assert.equal(limited.status, 429);
  assert.match(limited.text, /thử lại sau một giờ/);
  s.clock.t += 3_600_000;
  assert.equal((await s.call("GET", "/l/" + token)).status, 302);
});

test("link cố định: dashboard hiện link và mã tài khoản; Đổi link → link cũ 404, link mới chạy; chưa đăng nhập không đổi được", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  assert.ok(!(await s.bot(cookie)).includes("/l/"));
  pinAccount(s.dataDir, "lan", "123456");
  const tokenOf = () => listTenants(s.dataDir)[0].loginToken;
  const old = tokenOf();
  const page = await s.bot(cookie);
  assert.ok(page.includes(`href="${PUBLIC}/l/${old}"`) && page.includes("123456") && page.includes('action="/admin/tenants/lan/newlink"'));
  assert.equal((await s.call("POST", "/admin/tenants/lan/newlink", { form: "" })).location, "/admin");
  assert.equal(tokenOf(), old);
  assert.equal((await s.call("POST", "/admin/tenants/lan/newlink", { cookie, form: "" })).location, "/admin/tenants/lan?msg=link-rotated");
  assert.notEqual(tokenOf(), old);
  assert.equal((await s.call("GET", "/l/" + old)).status, 404);
  assert.equal((await s.call("GET", "/l/" + tokenOf())).status, 302);
});

test("chỉ dẫn: trang chung và trang riêng từng bot; lưu, hiện lại (escape), để trống → xóa file; quá dài → từ chối; chưa đăng nhập → không đọc không ghi", async (t) => {
  const s = await setup(t);
  addTenant(s.dataDir, "lan", HC);
  const own = path.join(s.dataDir, "lan", "instructions.txt"), general = path.join(s.dataDir, "instructions.txt");
  for (const p of ["/admin/instructions", "/admin/tenants/lan/instructions"]) {
    assert.equal((await s.call("GET", p)).location, "/admin");
    assert.equal((await s.call("POST", p, { form: { instructions: "x" } })).location, "/admin");
  }
  assert.ok(!fs.existsSync(own) && !fs.existsSync(general));
  const cookie = await s.login();
  assert.ok(!(await s.call("GET", "/admin/instructions", { cookie })).text.includes("<pre>"));
  assert.ok((await s.call("GET", "/admin/tenants/lan/instructions", { cookie })).text.includes("Chưa có chỉ dẫn chung."));
  assert.equal((await s.call("GET", "/admin/tenants/khong-co/instructions", { cookie })).status, 404);
  assert.ok((await s.bot(cookie)).includes('<a href="/admin/tenants/lan/instructions">Chỉ dẫn</a>'));

  assert.equal((await s.call("POST", "/admin/instructions", { cookie, form: { instructions: "Chung: xưng tôi.\r\n<b>x</b>" } })).location, "/admin/instructions?msg=instructions-saved");
  assert.equal(fs.readFileSync(general, "utf8"), "Chung: xưng tôi.\n<b>x</b>\n");
  let page = (await s.call("GET", "/admin/tenants/lan/instructions", { cookie })).text;
  assert.ok(page.includes("Chung: xưng tôi.\n&lt;b&gt;x&lt;/b&gt;") && !page.includes("<b>x</b>"));

  assert.equal((await s.call("POST", "/admin/tenants/lan/instructions", { cookie, form: { instructions: "Riêng của Lan" } })).location, "/admin/tenants/lan/instructions?msg=instructions-saved");
  assert.equal(fs.readFileSync(own, "utf8"), "Riêng của Lan\n");
  page = (await s.call("GET", "/admin/tenants/lan/instructions?msg=instructions-saved", { cookie })).text;
  assert.ok(page.includes(">Riêng của Lan</textarea>") && page.includes("Đã lưu chỉ dẫn"));
  assert.ok((await s.bot(cookie)).includes("Chỉ dẫn (riêng)"));

  assert.equal((await s.call("POST", "/admin/tenants/lan/instructions", { cookie, form: { instructions: "a".repeat(4001) } })).location, "/admin/tenants/lan/instructions?msg=instructions-failed");
  assert.equal(fs.readFileSync(own, "utf8"), "Riêng của Lan\n");
  assert.equal((await s.call("POST", "/admin/tenants/lan/instructions", { cookie, form: { instructions: "  " } })).location, "/admin/tenants/lan/instructions?msg=instructions-saved");
  assert.ok(!fs.existsSync(own));
});

test("cảnh báo Zalo: tắt → không có nút; bật → Tạo mã cảnh báo hiện mã, tên người nhận được escape; chưa đăng nhập không tạo được", async (t) => {
  const off = await setup(t);
  addTenant(off.dataDir, "lan", HC);
  assert.ok(!(await off.bot(await off.login())).includes("alertcode"));

  const s = await setup(t, { alertsEnabled: true });
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  const alert = () => listTenants(s.dataDir)[0].alert;
  assert.ok((await s.bot(cookie)).includes("chưa có ai"));
  assert.equal((await s.call("POST", "/admin/tenants/lan/alertcode", { form: "" })).location, "/admin");
  assert.equal(alert().code, null);
  assert.equal((await s.call("POST", "/admin/tenants/lan/alertcode", { cookie, form: "" })).location, "/admin/tenants/lan?msg=alert-code");
  const code = alert().code;
  assert.ok((await s.bot(cookie)).includes(`<b>${code}</b>`));
  assert.equal(linkAlert(s.dataDir, code, "chat-1", "<b>Lan</b>", s.clock.t), "lan");
  const page = (await s.bot(cookie)) + (await s.dashboard(cookie));
  assert.ok(page.includes("&lt;b&gt;Lan&lt;/b&gt;") && !page.includes("<b>Lan</b>") && !page.includes(code) && !page.includes("chat-1"));
});

test("loginSaved: ghim tài khoản vừa lưu; auto → tự khởi động lại đúng bot đó, người vận hành xác nhận → không; lỗi chỉ ghi log", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const s = await setup(t);
  addTenant(s.dataDir, "lan", HC);
  await s.server.loginSaved({ tenant: "lan", uid: "123456", auto: false });
  assert.equal(listTenants(s.dataDir)[0].zaloUid, "123456");
  assert.equal(s.restarts.length, 0);
  await s.server.loginSaved({ tenant: "lan", uid: "123456", auto: true });
  assert.deepEqual(s.restarts, [{ name: "lan" }]);
  assert.equal(errors.mock.calls.length, 0);
  await s.server.loginSaved({ tenant: "khong-co", uid: "1", auto: true });
  await s.server.loginSaved({ tenant: "lan", uid: null, auto: false });
  assert.equal(errors.mock.calls.length, 1);
  assert.equal(s.restarts.length, 1);
});

test("token bot Zalo: lưu qua trang admin, không hiện lại; sai dạng hoặc lỗi ghi → zalobot-failed; chưa đăng nhập → không lưu", async (t) => {
  const s = await setup(t);
  const logged = captureErrors(t);
  const TOKEN = "123456789:abc-XYZ_1";
  assert.equal((await s.call("GET", "/admin/system")).location, "/admin");
  assert.equal((await s.call("POST", "/admin/zalobot", { form: { token: TOKEN } })).location, "/admin");
  const cookie = await s.login();
  assert.ok((await s.system(cookie)).includes("Chưa có token"));
  for (const bad of ["", "a b", "123/../x", "a\nB=1", "x".repeat(201)]) {
    assert.equal((await s.call("POST", "/admin/zalobot", { cookie, form: { token: bad } })).location, "/admin/system?msg=zalobot-failed", bad);
  }
  assert.deepEqual([s.zaloTokens, logged], [[], []]);
  assert.equal((await s.call("POST", "/admin/zalobot", { cookie, form: { token: ` ${TOKEN} ` } })).location, "/admin/system?msg=zalobot-saved");
  assert.deepEqual(s.zaloTokens, [TOKEN]);
  assert.ok(!(await s.system(cookie, "?msg=zalobot-saved")).includes(TOKEN));
  assert.equal((await s.call("POST", "/admin/zalobot", { cookie, form: { token: "no" } })).location, "/admin/system?msg=zalobot-failed");
  assert.equal(logged.length, 1);
  assert.equal((await s.call("POST", "/admin/zalobot", { cookie, form: { token: "bad" } })).location, "/admin/system?msg=zalobot-rejected");
  assert.ok((await s.system(cookie, "?msg=zalobot-rejected")).includes("Zalo không nhận token này"));
  assert.deepEqual(s.zaloTokens, [TOKEN]);
  const broken = await setup(t, { alertsEnabled: true, alertsProblem: "getUpdates: mã 401" });
  assert.ok((await broken.system(await broken.login())).includes("Kênh cảnh báo đang lỗi (getUpdates: mã 401)"));
});

test("bật/tắt cảnh báo từng bot: nút chỉ hiện khi đã có người nhận; lưu đúng trạng thái được yêu cầu; chưa đăng nhập → không đổi", async (t) => {
  const s = await setup(t, { alertsEnabled: true });
  const cookie = await s.login();
  addTenant(s.dataDir, "lan");
  const alert = () => listTenants(s.dataDir)[0].alert;
  assert.ok(!(await s.bot(cookie)).includes("alerttoggle"));
  linkAlert(s.dataDir, (await s.call("POST", "/admin/tenants/lan/alertcode", { cookie, form: "" }), alert().code), "chat-1", "Lan", s.clock.t);
  assert.ok((await s.bot(cookie)).includes(">Tắt cảnh báo<"));
  assert.equal((await s.call("POST", "/admin/tenants/lan/alerttoggle", { form: { off: "1" } })).location, "/admin");
  assert.equal(alert().off, false);
  for (let i = 0; i < 2; i++) assert.equal((await s.call("POST", "/admin/tenants/lan/alerttoggle", { cookie, form: { off: "1" } })).location, "/admin/tenants/lan?msg=alert-off");
  assert.equal(alert().off, true);
  const page = await s.bot(cookie, "lan", "?msg=alert-off");
  assert.ok(page.includes("(đang tắt)") && page.includes(">Bật cảnh báo<") && page.includes("Đã tắt cảnh báo"));
  assert.equal((await s.call("POST", "/admin/tenants/lan/alerttoggle", { cookie, form: { off: "0" } })).location, "/admin/tenants/lan?msg=alert-on");
  assert.deepEqual([alert().off, alert().chatId], [false, "chat-1"]);
  assert.ok(!(await s.bot(cookie)).includes("Gửi cảnh báo thất bại"));
  markAlertFailed(s.dataDir, "lan", 422, s.clock.t);
  assert.ok((await s.bot(cookie)).includes("Gửi cảnh báo thất bại (mã 422)</b>: Zalo chỉ cho bot nhắn người đã nhắn cho nó"));
});

test("webhook Zalo: đúng secret → 200 và sự kiện tới bộ cảnh báo (không cần cookie hay Origin); sai secret, GET, chưa bật → 404; thân hỏng hay quá lớn → không có sự kiện", async (t) => {
  const SECRET = "ab".repeat(24);
  const events = [];
  const s = await setup(t, { zaloWebhook: { secret: SECRET, onUpdate: async (u) => { events.push(u); if (u.boom) throw new Error("x"); } } });
  const logged = captureErrors(t);
  const post = (secret, body, extra = {}) => fetch(`http://127.0.0.1:${s.port}/zalo/webhook`, { method: "POST", headers: { "content-type": "application/json", ...(secret ? { "x-bot-api-secret-token": secret } : {}) }, body, ...extra });
  const ev = { event_name: "message.text.received", message: { chat: { id: "c1", chat_type: "PRIVATE" }, text: "12345678" } };
  assert.equal((await post(SECRET, JSON.stringify(ev))).status, 200);
  assert.equal((await post(SECRET, JSON.stringify({ ok: true, result: ev }))).status, 200);
  assert.deepEqual(events, [ev, ev]);
  for (const bad of [null, "sai", SECRET.slice(1) + "0", SECRET + "a"]) assert.equal((await post(bad, JSON.stringify(ev))).status, 404);
  assert.equal((await fetch(`http://127.0.0.1:${s.port}/zalo/webhook`, { headers: { "x-bot-api-secret-token": SECRET } })).status, 404);
  assert.equal((await post(SECRET, "{khong phai json")).status, 200);
  assert.equal((await post(SECRET, JSON.stringify({ pad: "x".repeat(70 * 1024) }))).status, 200);
  assert.equal(events.length, 2);
  assert.equal((await post(SECRET, JSON.stringify({ boom: true }))).status, 200);
  await new Promise((r) => setImmediate(r));
  assert.equal(logged.length, 1, "lỗi khi xử lý sự kiện chỉ ghi log");
  const off = await setup(t);
  assert.equal((await fetch(`http://127.0.0.1:${off.port}/zalo/webhook`, { method: "POST", headers: { "x-bot-api-secret-token": SECRET }, body: "{}" })).status, 404);
});

test("trang ghi nhớ: link ở dòng của bot; hiện tên group và mốc, không hiện nội dung; xóa riêng một group hoặc mọi group, giữ tin nhắn; chưa có dữ liệu → báo lỗi; chưa đăng nhập → không xem, không xóa", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan");
  const memos = "/admin/tenants/lan/memos";
  const view = async (q = "") => (await s.call("GET", memos + q, { cookie })).text;
  assert.ok((await s.bot(cookie)).includes(`href="${memos}">Ghi nhớ</a>`));
  assert.equal((await s.call("GET", memos)).location, "/admin");
  assert.equal((await s.call("GET", "/admin/tenants/nobody/memos", { cookie })).status, 404);
  assert.ok((await view()).includes("chưa có dữ liệu ghi nhớ"));
  assert.equal((await s.call("POST", "/admin/tenants/lan/forget", { cookie, form: "" })).location, memos + "?msg=memo-failed");
  const file = path.join(s.dataDir, "lan", "messages.sqlite");
  const store = openStore(file);
  store.save({ group_id: "g1", msg_id: "1", sender_id: "u1", sender_name: "An", ts: 1, type: "webchat", text: "x", raw: "{}" }, "live");
  assert.ok((await view()).includes("Chưa có bản ghi nhớ nào"));
  store.setGroupName("g1", "Nhóm <A>", 1);
  store.setMemo("g1", "- nhớ <b>1</b>", Date.UTC(2026, 11, 6, 9, 0));
  store.setMemo("g2", "- nhớ", 1, { add: [{ due: "2026-12-23", text: "g2: thuế" }] });
  store.setMemo("g3", "- nhớ", 1, { add: [{ due: "2026-12-23", text: "g3: thuế" }] });
  const page = await view();
  assert.ok(page.includes("<h2>Nhóm &lt;A&gt;</h2>") && page.includes("<h2>g2</h2>") && !page.includes("nhớ &lt;b") && !page.includes("nhớ <b>"));
  assert.match(page, /Đã ghi nhớ tới [^<]*6\/12\/26[^<]* · 14 ký tự/);
  assert.ok(page.includes('name="group_id" value="g3"') && page.includes("Xóa ghi nhớ của mọi group"));
  assert.equal((await s.call("POST", "/admin/tenants/lan/forget", { cookie, form: { group_id: "g3" } })).location, memos + "?msg=memo-cleared");
  assert.deepEqual([store.memo("g3"), store.memo("g2")], [null, { text: "- nhớ", upto_ts: 1 }]);
  assert.deepEqual([store.deadlines("g3").length, store.deadlines("g2").length], [0, 1], "a group's deadlines go with its memo");
  assert.equal((await s.call("POST", "/admin/tenants/lan/forget", { form: "" })).location, "/admin");
  assert.notEqual(store.memo("g1"), null);
  assert.equal((await s.call("POST", "/admin/tenants/lan/forget", { cookie, form: "" })).location, memos + "?msg=memo-cleared");
  assert.deepEqual([store.memo("g1"), store.memo("g2"), store.count(), store.deadlines("g2").length], [null, null, 1, 0]);
  store.close();
  assert.ok((await view("?msg=memo-cleared")).includes("Đã xóa ghi nhớ"));
});

test("bố cục: thanh bên đánh dấu trang đang xem; trang bot chia mục theo công năng và có 5 tab; xóa bot nằm trong vùng nguy hiểm", async (t) => {
  const s = await setup(t, { alertsEnabled: true });
  const cookie = await s.login();
  addTenant(s.dataDir, "lan");
  const page = await s.bot(cookie);
  assert.deepEqual([...page.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1]), ["Trạng thái", "Phiên Zalo", "Claude", "Cảnh báo Zalo", "Vùng nguy hiểm"]);
  assert.ok(page.includes('<a href="/admin" aria-current="page">Bot</a><a href="/admin/instructions">Chỉ dẫn chung</a><a href="/admin/settings">Cấu hình chung</a><a href="/admin/system">Hệ thống</a>'));
  assert.ok(page.includes('<a href="/admin/tenants/lan" aria-current="page">Tổng quan</a>'));
  assert.match(page, /<section class="card danger"><h2>Vùng nguy hiểm<\/h2>.*?<form method="post" action="\/admin\/tenants\/lan\/delete"/s);
  assert.ok(page.includes('name="viewport" content="width=device-width,initial-scale=1"') && page.includes('input:not([type=hidden])') && page.includes("location.replace(location.pathname)"));
  for (const [k, label] of [["stats", "Thống kê"], ["access", "Quyền hỏi"], ["memos", "Ghi nhớ"], ["instructions", "Chỉ dẫn"], ["settings", "Cấu hình"]]) {
    const sub = (await s.call("GET", `/admin/tenants/lan/${k}`, { cookie })).text;
    assert.ok(sub.includes(`<a href="/admin">Bot</a> › lan › ${label}</p>`) && sub.includes(`<a href="/admin/tenants/lan/${k}" aria-current="page">${label}</a>`), k);
    assert.equal(sub.match(/aria-current="page"/g).length, 2, "the Bot entry of the side bar and this tab");
  }
  for (const [p, label] of [["/admin/instructions", "Chỉ dẫn chung"], ["/admin/system", "Hệ thống"]]) {
    const general = (await s.call("GET", p, { cookie })).text;
    assert.ok(general.includes(`<a href="${p}" aria-current="page">${label}</a>`) && !general.includes('class="tabs"'), p);
  }
});

test("danh sách bot: một bảng, tên dẫn sang trang bot, không có form nào của bot hay của hệ thống; nhãn cần xử lý", async (t) => {
  let fake = [];
  const s = await setup(t, { alertsEnabled: true, wrapSessions: (real) => ({ ...real, status: () => fake }) });
  const cookie = await s.login();
  assert.ok((await s.dashboard(cookie)).includes("Chưa có bot nào"));
  addTenant(s.dataDir, "lan");
  addTenant(s.dataDir, "mai");
  let page = await s.dashboard(cookie);
  assert.deepEqual([...page.matchAll(/<th>([^<]+)<\/th>/g)].map((m) => m[1]), ["Tên", "Trạng thái", "Phiên Zalo", "Claude", "Cảnh báo"]);
  assert.ok(page.includes('<a class="name" href="/admin/tenants/lan">lan</a>') && page.includes('<a class="name" href="/admin/tenants/mai">mai</a>'));
  for (const gone of ['name="credential"', 'name="token"', 'name="confirm"', "/qr", "Chờ xác nhận", "Cảnh báo lỗi"]) assert.ok(!page.includes(gone), gone);
  assert.deepEqual([...page.matchAll(/<form method="post" action="([^"]+)"/g)].map((m) => m[1]), ["/admin/logout", "/admin/tenants"]);
  fake = [{ tenant: "mai", state: "confirming", displayName: "Mai", token: null }];
  linkAlert(s.dataDir, (await s.call("POST", "/admin/tenants/lan/alertcode", { cookie, form: "" }), listTenants(s.dataDir)[0].alert.code), "chat-1", "Lan", s.clock.t);
  markAlertFailed(s.dataDir, "lan", 422, s.clock.t);
  page = await s.dashboard(cookie);
  const row = (n) => new RegExp(`<tr data-bot="${n}">(.*?)</tr>`, "s").exec(page)[1];
  assert.ok(row("lan").includes("Cảnh báo lỗi") && !row("lan").includes("Chờ xác nhận"));
  assert.ok(row("mai").includes("Chờ xác nhận") && !row("mai").includes("Cảnh báo lỗi"));
  const quiet = await setup(t);
  assert.ok(!(await quiet.dashboard(await quiet.login())).includes("<th>Cảnh báo</th>"));
});

test("trang bot: cần đăng nhập, tên lạ → 404; chỉ chứa bot đó, không có thứ của hệ thống", async (t) => {
  const s = await setup(t, { alertsEnabled: true });
  addTenant(s.dataDir, "lan");
  addTenant(s.dataDir, "khac-bot");
  for (const p of ["/admin/tenants/lan", "/admin/tenants/khong-co"]) assert.equal((await s.call("GET", p)).location, "/admin", p);
  const cookie = await s.login();
  for (const name of ["khong-co", "..%2Flan", "%2e%2e", "lan%00", "admin.env"]) assert.equal((await s.call("GET", `/admin/tenants/${name}`, { cookie })).status, 404, name);
  for (const k of ["", "/stats", "/access", "/memos", "/instructions", "/settings"]) {
    const page = (await s.call("GET", `/admin/tenants/lan${k}`, { cookie })).text;
    for (const gone of ["khac-bot", 'action="/admin/tenants"', 'action="/admin/zalobot"', 'name="token"']) assert.ok(!page.includes(gone), `${k}: ${gone}`);
  }
});

test("cấu hình: cần đăng nhập; lưu vào settings.json, ô trống là mặc định; giá trị sai → không lưu gì", async (t) => {
  const s = await setup(t);
  const file = path.join(s.dataDir, "settings.json");
  assert.equal((await s.call("GET", "/admin/settings")).location, "/admin");
  assert.equal((await s.call("POST", "/admin/settings", { form: { ASK_RAW_DAYS: "7" } })).location, "/admin");
  assert.ok(!fs.existsSync(file));
  const cookie = await s.login();
  let page = (await s.call("GET", "/admin/settings", { cookie })).text;
  assert.ok(page.includes('<a href="/admin/settings" aria-current="page">Cấu hình chung</a>'));
  assert.ok(page.includes('name="ASK_CONTEXT_CHARS" value="" placeholder="150000"') && page.includes('name="CLAUDE_CODE_MODEL" value="" placeholder="sonnet"'));
  assert.equal(page.split('<small class="muted" style="font-weight:400">').length - 1, SETTINGS.length); // every setting explains itself
  assert.ok(!page.includes(">undefined<"));
  assert.equal((await s.call("POST", "/admin/settings", { cookie, form: { ASK_RAW_DAYS: "7", ASK_CONTEXT_CHARS: " ", CLAUDE_CODE_MODEL: "opus" } })).location, "/admin/settings?msg=settings-saved");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { ASK_RAW_DAYS: 7, CLAUDE_CODE_MODEL: "opus" });
  page = (await s.call("GET", "/admin/settings?msg=settings-saved", { cookie })).text;
  assert.ok(page.includes('name="ASK_RAW_DAYS" value="7"') && page.includes('name="ASK_CONTEXT_CHARS" value="" placeholder="150000"') && page.includes("Đã lưu cấu hình"));
  for (const bad of [{ ASK_RAW_DAYS: "0" }, { ASK_RAW_DAYS: "abc" }, { ASK_WAITING: "21" }, { CLAUDE_CODE_MODEL: "--evil" }, { ANTHROPIC_MODEL: "<b>" }])
    assert.equal((await s.call("POST", "/admin/settings", { cookie, form: { ASK_MAX_AGE_MIN: "9", ...bad } })).location, "/admin/settings?msg=settings-failed");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { ASK_RAW_DAYS: 7, CLAUDE_CODE_MODEL: "opus" });

  // per bot: its own file; an empty box shows the general value it falls back to
  addTenant(s.dataDir, "lan", HC);
  const own = path.join(s.dataDir, "lan", "settings.json");
  assert.equal((await s.call("GET", "/admin/tenants/lan/settings")).location, "/admin");
  assert.equal((await s.call("GET", "/admin/tenants/khong-co/settings", { cookie })).status, 404);
  page = (await s.call("GET", "/admin/tenants/lan/settings", { cookie })).text;
  assert.ok(page.includes('name="ASK_RAW_DAYS" value="" placeholder="7"') && page.includes('name="DM_MAX_GROUPS" value="" placeholder="30"'));
  assert.equal((await s.call("POST", "/admin/tenants/lan/settings", { cookie, form: { DM_MAX_GROUPS: "5" } })).location, "/admin/tenants/lan/settings?msg=settings-saved");
  assert.deepEqual(JSON.parse(fs.readFileSync(own, "utf8")), { DM_MAX_GROUPS: 5 });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { ASK_RAW_DAYS: 7, CLAUDE_CODE_MODEL: "opus" }, "cấu hình chung không đổi");
  page = (await s.call("GET", "/admin/tenants/lan/settings", { cookie })).text;
  assert.ok(page.includes('name="DM_MAX_GROUPS" value="5" placeholder="30"'));
  assert.ok((await s.bot(cookie)).includes('<a href="/admin/tenants/lan/settings">Cấu hình (riêng)</a>'));
  assert.equal((await s.call("POST", "/admin/tenants/lan/settings", { cookie, form: { DM_MAX_GROUPS: "0" } })).location, "/admin/tenants/lan/settings?msg=settings-failed");
});

test("trang thống kê: cần đăng nhập, tên lạ → 404; chưa có dữ liệu → báo; chỉ có số đếm của bot đó, không có nội dung hay tên người", async (t) => {
  const s = await setup(t);
  addTenant(s.dataDir, "lan");
  addTenant(s.dataDir, "khac");
  const stats = "/admin/tenants/lan/stats";
  assert.equal((await s.call("GET", stats)).location, "/admin");
  const cookie = await s.login();
  assert.equal((await s.call("GET", "/admin/tenants/nobody/stats", { cookie })).status, 404);
  const view = async () => (await s.call("GET", stats, { cookie })).text;
  assert.ok((await view()).includes("Bot này chưa có dữ liệu"));
  const now = 1_800_000_000_000; // the clock of setup
  const store = openStore(path.join(s.dataDir, "lan", "messages.sqlite"));
  store.save({ group_id: "g1", msg_id: "1", sender_id: "u1", sender_name: "An-SECRET", ts: now, type: "webchat", text: "NOI-DUNG-SECRET", raw: "{}" }, "live");
  store.setGroupName("g1", "Nhóm <A>", 1);
  assert.ok((await view()).includes("Chưa có câu hỏi nào kể từ khi bot bắt đầu đếm."));
  store.logAsk({ ts: now, groupId: "g1", userId: "UID-SECRET", kind: "ask", outcome: "ok", ms: 9 });
  store.logAsk({ ts: now, groupId: "g1", userId: "UID-SECRET", kind: "ask", outcome: "fail", ms: 9 });
  store.logAsk({ ts: now, userId: "UID-2", kind: "direct", outcome: "ok", ms: 9 });
  store.logAsk({ ts: now, groupId: "g1", kind: "remind", outcome: "ok", ms: 9 });
  const other = openStore(path.join(s.dataDir, "khac", "messages.sqlite"));
  for (let i = 0; i < 40; i++) other.logAsk({ ts: now, groupId: "gx", userId: "x", kind: "ask", outcome: "ok", ms: 1 });
  other.close();
  store.close(); // before setup removes the folder
  const page = await view();
  assert.deepEqual([...page.matchAll(/<div class="card"><b>([^<]+)<\/b>([^<]+)/g)].map((m) => m[1] + " " + m[2]),
    ["3 câu hỏi", "2 người hỏi", "0 người quay lại", "1 lần nhắc việc", "1 tin đã theo dõi", "1 / 1 group có tin mới", "67% câu hỏi trả lời được"]);
  assert.match(page, /<tr><td>Nhóm &lt;A&gt;<\/td><td>1<\/td><td>2<\/td><td>1<\/td><td>[^<]+<\/td><\/tr>\n<tr><td>Chat riêng với bot<\/td><td>–<\/td><td>1<\/td><td>1<\/td>/);
  assert.equal(page.match(/<i style="height:/g).length, 30);
  assert.ok(page.includes('<i style="height:100%"') && page.includes("▲ 3 so với 7 ngày trước đó"));
  for (const gone of ["SECRET", "UID-2", "khac", "<b>40</b>", "<td>40</td>"]) assert.ok(!page.includes(gone), gone);
});
