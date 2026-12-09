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
import { addTenant } from "../src/tenants.js";
import { readEnvFile } from "../src/env-file.js";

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

function assertSafe(res) {
  for (const h of ["cache-control", "x-content-type-options", "referrer-policy", "content-security-policy"]) assert.ok(res.headers[h], `${h} on ${res.status}`);
  assert.equal(res.headers["cache-control"], "no-store");
  assert.equal(res.headers["x-content-type-options"], "nosniff");
  assert.equal(res.headers["referrer-policy"], "no-referrer");
  for (const d of ["default-src 'none'", "form-action 'self'", "frame-ancestors 'none'"]) assert.ok(res.headers["content-security-policy"].includes(d), `${d} on ${res.status}`);
  const exposed = res.text + "\n" + (res.headers.location ?? "");
  for (const s of [...SECRETS, ...seenSids]) assert.ok(!exposed.includes(s), "secret leaked");
}

async function setup(t, { check = async () => ({ ok: true }), wrapSessions = (x) => x } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "admin-server-"));
  const clock = { t: 1_800_000_000_000 };
  const auth = createAuth({ passwordHash: HASH, now: () => clock.t });
  const starts = [];
  const sessions = wrapSessions(createLoginSessions({ startLogin: (args) => new Promise((resolve) => starts.push({ ...args, finish: resolve })) }));
  const checks = [];
  const checkCredential = async (a) => { checks.push(a); return check(a); };
  const server = createAdminServer({ dataDir, publicUrl: PUBLIC, auth, sessions, checkCredential, claudeBin: "fake-claude" });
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
        try { assertSafe(out); resolve(out); } catch (e) { reject(e); }
      });
    });
    req.on("error", reject);
    req.end(body);
  });

  const login = async () => {
    const res = await call("POST", "/admin/login", { form: { password: PW } });
    assert.equal(res.status, 303);
    const sid = /^sid=([0-9a-f]+);/.exec(res.headers["set-cookie"][0])[1];
    seenSids.add(sid);
    return `sid=${sid}`;
  };
  const dashboard = async (cookie, q = "") => (await call("GET", "/admin" + q, { cookie })).text;
  return { dataDir, auth, sessions, starts, checks, call, login, dashboard, clock, port, server };
}

const snapshot = (dir) => fs.readdirSync(dir, { recursive: true }).sort().map((f) => {
  const p = path.join(dir, f);
  return fs.statSync(p).isFile() ? `${f}:${fs.readFileSync(p, "utf8")}` : f;
}).join("\n");

const POSTS = ["/admin/login", "/admin/logout", "/admin/tenants", "/admin/tenants/lan/claude", "/admin/tenants/lan/qr", "/admin/tenants/lan/confirm"];
const FORMS = { password: PW, name: "moi", healthcheckUrl: HC, credential: PRO, decision: "save" };

test("không có cookie hoặc cookie sai: GET /admin là form đăng nhập, /admin/state 401, mọi POST 303 về /admin và không đổi gì", async (t) => {
  const s = await setup(t);
  addTenant(s.dataDir, "lan", HC);
  const before = snapshot(s.dataDir);
  for (const cookie of [undefined, "sid=" + "0".repeat(64), "other=1; sid=", "session=abc"]) {
    const page = await s.call("GET", "/admin", { cookie });
    assert.equal(page.status, 200);
    assert.match(page.text, /name="password"/);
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
  assert.deepEqual(s.sessions.status(), []);
});

test("đăng nhập đúng: cookie đủ 5 thuộc tính, 303 về /admin, vào được dashboard", async (t) => {
  const s = await setup(t);
  const res = await s.call("POST", "/admin/login", { form: { password: PW } });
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
  for (let i = 1; i <= 4; i++) {
    const res = await s.call("POST", "/admin/login", { form: { password: "sai-mat-khau-" + i } });
    assert.equal(res.location, "/admin?msg=bad-login");
    assert.equal(res.headers["set-cookie"], undefined);
  }
  assert.equal((await s.call("POST", "/admin/login", { form: { password: "sai-5" } })).location, "/admin?msg=locked");
  const sixth = await s.call("POST", "/admin/login", { form: { password: PW } });
  assert.equal(sixth.location, "/admin?msg=locked");
  assert.equal(sixth.headers["set-cookie"], undefined);
  assert.match((await s.call("GET", "/admin?msg=locked")).text, /15 phút/);
});

test("POST thiếu Origin hoặc Origin lạ → 403 trên mọi route POST, kể cả có cookie; không đổi gì trên đĩa", async (t) => {
  const s = await setup(t);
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
  assert.deepEqual(s.sessions.status(), []);
  assert.equal((await s.call("GET", "/admin/state", { cookie })).status, 200, "logout did not run");
});

test("thêm bot → thư mục và .env có; dashboard liệt kê, không lộ healthcheck URL", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  const res = await s.call("POST", "/admin/tenants", { cookie, form: { name: "  lan  ", healthcheckUrl: ` ${HC} ` } });
  assert.equal(res.location, "/admin?msg=added");
  assert.ok(fs.existsSync(path.join(s.dataDir, "lan", ".env")));
  assert.equal(readEnvFile(path.join(s.dataDir, "lan", ".env")).HEALTHCHECK_URL, HC);
  const page = await s.dashboard(cookie, "?msg=added");
  assert.match(page, /Đã thêm bot/);
  assert.match(page, />lan</);
});

test("thêm bot tên sai / URL http / trùng tên → add-failed, không tạo gì", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  const before = snapshot(s.dataDir);
  for (const form of [
    { name: `../${path.basename(s.dataDir)}-x`, healthcheckUrl: HC },
    { name: "a b", healthcheckUrl: HC },
    { name: "", healthcheckUrl: HC },
    { name: "moi", healthcheckUrl: "http://hc.example/x" },
    { name: "moi", healthcheckUrl: HC + "\nEVIL=1" },
    { name: "moi" },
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
    assert.equal(res.location, "/admin?msg=bad-prefix");
  }
  assert.equal(s.checks.length, 0);
  assert.equal(snapshot(s.dataDir), before);
});

test("kiểm tra thất bại → không ghi, đúng chỉ số lý do, trang hiện đúng lý do", async (t) => {
  let reason;
  const s = await setup(t, { check: async () => ({ ok: false, reason }) });
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  const before = snapshot(s.dataDir);
  for (const [i, r] of REASONS.entries()) {
    reason = r;
    const res = await s.call("POST", "/admin/tenants/lan/claude", { cookie, form: { credential: i % 2 ? API : PRO } });
    assert.equal(res.location, `/admin?msg=check-failed-${i}`);
    assert.ok((await s.dashboard(cookie, `?msg=check-failed-${i}`)).includes(`Kiểm tra thất bại: ${r}`));
  }
  reason = "lý do lạ <b>";
  const odd = await s.call("POST", "/admin/tenants/lan/claude", { cookie, form: { credential: PRO } });
  assert.equal(odd.location, "/admin?msg=check-failed");
  assert.equal(snapshot(s.dataDir), before);
});

test("kiểm tra ok → ghi đúng loại, xóa loại kia; dashboard chỉ hiện 4 ký tự cuối", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  const envPath = path.join(s.dataDir, "lan", ".env");

  let res = await s.call("POST", "/admin/tenants/lan/claude", { cookie, form: { credential: `  ${API}  ` } });
  assert.equal(res.location, "/admin?msg=claude-saved");
  assert.deepEqual(s.checks[0], { kind: "api", value: API, bin: "fake-claude", configDir: path.join(s.dataDir, "lan", "claude") });
  assert.equal(readEnvFile(envPath).ANTHROPIC_API_KEY, API);

  res = await s.call("POST", "/admin/tenants/lan/claude", { cookie, form: { credential: PRO } });
  assert.equal(res.location, "/admin?msg=claude-saved");
  assert.equal(s.checks[1].kind, "pro");
  const env = readEnvFile(envPath);
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, PRO);
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  const page = await s.dashboard(cookie);
  assert.match(page, /Pro …WXYZ/);
  assert.match(page, /hết hạn khoảng \d{4}-\d\d-\d\d \d\d:\d\d/);
  assert.match(page, /type="password" name="credential" autocomplete="off"/);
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

test("QR: tạo link, mở link bắt đầu đăng nhập một lần, sai token 404, tạo lần hai qr-busy", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  const res = await s.call("POST", "/admin/tenants/lan/qr", { cookie, form: "" });
  assert.equal(res.location, "/admin?msg=qr-created");
  const { token } = s.sessions.status()[0];
  assert.ok((await s.dashboard(cookie)).includes(`${PUBLIC}/q/${token}`));
  assert.equal(s.starts.length, 0);

  const qr = await s.call("GET", `/q/${token}`);
  assert.equal(qr.status, 200);
  assert.equal(s.starts.length, 1);
  assert.equal(s.starts[0].tenant, "lan");
  assert.equal((await s.call("GET", `/q/${token}/state?x=1`)).status, 200);
  assert.equal((await s.call("GET", `/q/${token}/qr.png`)).status, 404);
  assert.equal(s.starts.length, 1);

  for (const p of [`/q/${"0".repeat(32)}`, "/q/", "/q", `/q/${token}/khac`, `/q/${token}x`]) {
    assert.equal((await s.call("GET", p)).status, 404, p);
  }
  assert.equal((await s.call("HEAD", `/q/${token}`)).status, 404);
  assert.equal((await s.call("POST", `/q/${token}`, { form: "" })).status, 404);

  assert.equal((await s.call("POST", "/admin/tenants/lan/qr", { cookie, form: "" })).location, "/admin?msg=qr-busy");
});

test("xác nhận: không có gì → nothing-to-confirm; lưu → confirmed rồi pm2 restart; hủy → cancelled", async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  addTenant(s.dataDir, "mai", HC);
  assert.equal((await s.call("POST", "/admin/tenants/lan/confirm", { cookie, form: { decision: "save" } })).location, "/admin?msg=nothing-to-confirm");

  for (const name of ["lan", "mai"]) {
    await s.call("POST", `/admin/tenants/${name}/qr`, { cookie, form: "" });
    const { token } = s.sessions.status().find((x) => x.tenant === name);
    await s.call("GET", `/q/${token}`);
  }
  const [lan, mai] = s.starts;
  const lanAnswer = lan.confirm("Cô <b>Lan</b>");
  const maiAnswer = mai.confirm("Mai");
  let page = await s.dashboard(cookie);
  assert.ok(page.includes("Cô &lt;b&gt;Lan&lt;/b&gt;"));
  assert.ok(!page.includes("<b>Lan</b>"));
  assert.match(page, /Lưu phiên/);
  assert.match(page, /Hủy/);

  assert.equal((await s.call("POST", "/admin/tenants/lan/confirm", { cookie, form: { decision: "khac" } })).status, 400);
  assert.equal((await s.call("POST", "/admin/tenants/lan/confirm", { cookie, form: { decision: "save" } })).location, "/admin?msg=confirmed");
  assert.equal(await lanAnswer, true);
  assert.equal((await s.call("POST", "/admin/tenants/mai/confirm", { cookie, form: { decision: "cancel" } })).location, "/admin?msg=cancelled");
  assert.equal(await maiAnswer, false);

  lan.finish("saved");
  await new Promise((r) => setImmediate(r));
  page = await s.dashboard(cookie);
  assert.match(page, /pm2 restart lan/);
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
  assert.deepEqual(JSON.parse(res.text), [{ tenant: "lan", state: "pending", displayName: "" }]);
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
  assert.equal((await s.call("POST", "/admin/login", { form: JSON.stringify({ password: PW }), type: "application/json" })).status, 415);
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
  assert.match((await s.call("GET", "/admin?msg=bad-login")).text, /Sai mật khẩu/);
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
  assert.equal(res.location, "/admin?msg=claude-save-failed");
  assert.deepEqual(logged, ["Error: không có đối tác này"]);
});

test("sessions.create: bận → qr-busy không log; lỗi khác → qr-failed có log", async (t) => {
  let boom = false;
  const s = await setup(t, { wrapSessions: (real) => ({ ...real, create: (n) => { if (boom) throw new Error("hỏng"); return real.create(n); } }) });
  const logged = captureErrors(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  assert.equal((await s.call("POST", "/admin/tenants/lan/qr", { cookie, form: "" })).location, "/admin?msg=qr-created");
  assert.equal((await s.call("POST", "/admin/tenants/lan/qr", { cookie, form: "" })).location, "/admin?msg=qr-busy");
  assert.deepEqual(logged, []);
  boom = true;
  assert.equal((await s.call("POST", "/admin/tenants/lan/qr", { cookie, form: "" })).location, "/admin?msg=qr-failed");
  assert.deepEqual(logged, ["Error: hỏng"]);
  assert.match(await s.dashboard(cookie, "?msg=qr-failed"), /Không tạo được link QR/);
});

test("addTenant: lỗi kiểm tra dữ liệu không log; lỗi hệ thống → add-failed có log", async (t) => {
  const s = await setup(t);
  const logged = captureErrors(t);
  const cookie = await s.login();
  addTenant(s.dataDir, "lan", HC);
  for (const form of [{ name: "a b", healthcheckUrl: HC }, { name: "moi", healthcheckUrl: "http://x" }, { name: "lan", healthcheckUrl: HC }]) {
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
  assert.ok(html.includes('location.replace("/admin")'));
  assert.ok(!html.includes("location.reload"));
  assert.ok(html.includes("i === document.activeElement || i.value"));
});

test("headersTimeout và requestTimeout 15 giây", async (t) => {
  const s = await setup(t);
  assert.equal(s.server.headersTimeout, 15_000);
  assert.equal(s.server.requestTimeout, 15_000);
});
