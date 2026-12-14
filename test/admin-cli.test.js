import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseAdminArgs, loadAdminSettings, buildAdmin } from "../src/admin-app.js";
import { hashPassword } from "../src/admin-auth.js";
import { updateEnvFile } from "../src/env-file.js";

const PW = "mat-khau-admin-rat-dai-123";
const tmp = (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "admin-cli-"));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};
const write = (d, changes) => updateEnvFile(path.join(d, "admin.env"), changes);
const FULL = { ADMIN_PASSWORD_HASH: hashPassword(PW), TUNNEL_NAME: "toine", PUBLIC_URL: "https://chatbot.tplinh.io.vn" };

test("parseAdminArgs", () => {
  assert.deepEqual(parseAdminArgs([]), { mode: "serve", local: false });
  assert.deepEqual(parseAdminArgs(["--local"]), { mode: "serve", local: true });
  assert.deepEqual(parseAdminArgs(["--set-password"]), { mode: "set-password", local: false });
  assert.deepEqual(parseAdminArgs(["--local", "--set-password"]), { mode: "set-password", local: true });
  assert.throws(() => parseAdminArgs(["--lcoal"]), /^Error: tham số không hợp lệ: --lcoal$/);
  assert.throws(() => parseAdminArgs(["x"]), /tham số không hợp lệ: x/);
});

test("loadAdminSettings: file đầy đủ", (t) => {
  const d = tmp(t);
  write(d, { ...FULL, CLAUDE_BIN: "/usr/bin/wrap" });
  const s = loadAdminSettings(d, { local: false });
  assert.equal(s.passwordHash, FULL.ADMIN_PASSWORD_HASH);
  assert.equal(s.publicUrl, "https://chatbot.tplinh.io.vn");
  assert.equal(s.tunnelName, "toine");
  assert.equal(s.claudeBin, "/usr/bin/wrap");
  assert.equal(s.zaloBotToken, null);
  write(d, { ZALO_BOT_TOKEN: "123456789:abc-XYZ_1" });
  assert.equal(loadAdminSettings(d, { local: false }).zaloBotToken, "123456789:abc-XYZ_1");
  write(d, { ZALO_BOT_TOKEN: "123/../x" });
  assert.throws(() => loadAdminSettings(d, { local: true }), (e) => /ZALO_BOT_TOKEN/.test(e.message) && !e.message.includes("123/"));
  write(d, { ZALO_BOT_TOKEN: null });
  write(d, { CLAUDE_BIN: null });
  assert.equal(loadAdminSettings(d, { local: false }).claudeBin, "claude");
});

test("loadAdminSettings: thiếu khóa → nêu tên khóa và lệnh sửa", (t) => {
  const d = tmp(t);
  assert.throws(() => loadAdminSettings(d, { local: true }), /ADMIN_PASSWORD_HASH.*npm run admin -- --set-password/s);
  write(d, { ADMIN_PASSWORD_HASH: FULL.ADMIN_PASSWORD_HASH });
  for (const key of ["TUNNEL_NAME", "PUBLIC_URL"]) {
    const dd = tmp(t);
    write(dd, { ...FULL, [key]: null });
    assert.throws(() => loadAdminSettings(dd, { local: false }), (e) =>
      e.message.includes(key) && ["cloudflared tunnel login", "cloudflared tunnel create", "cloudflared tunnel route dns"].every((c) => e.message.includes(c)));
  }
});

test("loadAdminSettings: PUBLIC_URL phải là https://host không có đường dẫn", (t) => {
  for (const bad of ["http://chatbot.tplinh.io.vn", "https://chatbot.tplinh.io.vn/", "https://chatbot.tplinh.io.vn/admin", "https://chatbot.tplinh.io.vn?x=1", "https://"]) {
    const d = tmp(t);
    write(d, { ...FULL, PUBLIC_URL: bad });
    assert.throws(() => loadAdminSettings(d, { local: false }), /PUBLIC_URL/, bad);
  }
});

test("--local chỉ cần mã băm mật khẩu", (t) => {
  const d = tmp(t);
  write(d, { ADMIN_PASSWORD_HASH: FULL.ADMIN_PASSWORD_HASH });
  const s = loadAdminSettings(d, { local: true });
  assert.equal(s.passwordHash, FULL.ADMIN_PASSWORD_HASH);
  assert.equal(s.publicUrl, null);
});

test("buildAdmin kiểu --local: nghe cổng ngẫu nhiên, publicUrl điền sau listen, đăng nhập bằng mật khẩu đã băm", async (t) => {
  const d = tmp(t);
  write(d, { ADMIN_PASSWORD_HASH: FULL.ADMIN_PASSWORD_HASH });
  const settings = loadAdminSettings(d, { local: true });
  const { server, sessions } = buildAdmin({ dataDir: d, settings, deps: { startLogin: async () => "declined", checkCredential: async () => ({ ok: true }) } });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(async () => { sessions.stop(); server.closeAllConnections(); await new Promise((r) => server.close(r)); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  settings.publicUrl = origin;
  const login = (password) => fetch(`${origin}/admin/login`, {
    method: "POST", redirect: "manual", headers: { origin, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ user: "admin", password }),
  });
  const bad = await login("sai-mat-khau-ne");
  assert.match(bad.headers.get("location"), /msg=bad-login/);
  const ok = await login(PW);
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get("location"), "/admin");
  assert.match(ok.headers.get("set-cookie"), /^sid=[0-9a-f]{64};/);
});

test("loadAdminSettings: TUNNEL_NAME hợp lệ / không hợp lệ", (t) => {
  for (const ok of ["toine", "a", "toine-1", "to.ine_2", "9x"]) {
    const d = tmp(t);
    write(d, { ...FULL, TUNNEL_NAME: ok });
    assert.equal(loadAdminSettings(d, { local: false }).tunnelName, ok);
  }
  for (const bad of ["--help", "-x", "--token=abc", "a b", "a;b", ".x"]) {
    const d = tmp(t);
    write(d, { ...FULL, TUNNEL_NAME: null });
    fs.appendFileSync(path.join(d, "admin.env"), `TUNNEL_NAME="${bad}"
`); // raw: updateEnvFile would refuse a space
    assert.throws(() => loadAdminSettings(d, { local: false }), /TUNNEL_NAME không hợp lệ/, bad);
  }
});

test("loadAdminSettings: ADMIN_PASSWORD_HASH sai dạng → lỗi chỉ lệnh --set-password, không lộ giá trị", (t) => {
  const d = tmp(t);
  const good = FULL.ADMIN_PASSWORD_HASH;
  for (const bad of ["mat-khau-thuong", good.slice(0, -1), good + "0", good.toUpperCase(), good.replace("scrypt$", "bcrypt$")]) {
    write(d, { ADMIN_PASSWORD_HASH: bad });
    assert.throws(() => loadAdminSettings(d, { local: true }), (e) =>
      /ADMIN_PASSWORD_HASH/.test(e.message) && e.message.includes("npm run admin -- --set-password") && !e.message.includes(bad), bad);
  }
  write(d, { ADMIN_PASSWORD_HASH: good });
  assert.equal(loadAdminSettings(d, { local: true }).passwordHash, good);
});

test("buildAdmin: token bot Zalo lưu từ trang admin ghi vào admin.env và thay bộ cảnh báo đang chạy ngay", async (t) => {
  const d = tmp(t);
  write(d, { ADMIN_PASSWORD_HASH: FULL.ADMIN_PASSWORD_HASH });
  const settings = loadAdminSettings(d, { local: true });
  const made = [];
  const createAlerts = () => { const a = { started: 0, stopped: 0, start() { a.started++; }, stop() { a.stopped++; } }; made.push(a); return a; };
  const { server, sessions, alerts } = buildAdmin({ dataDir: d, settings, deps: { startLogin: async () => "declined", createAlerts, createZaloBot: ({ token }) => ({ check: async () => (token === "999:bad" ? { ok: false, reason: "rejected" } : { ok: true }) }) } });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(async () => { sessions.stop(); server.closeAllConnections(); await new Promise((r) => server.close(r)); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  settings.publicUrl = origin;
  alerts.start(); // no token yet: nothing to start
  assert.equal(made.length, 0);
  const post = (p, body, cookie) => fetch(origin + p, { method: "POST", redirect: "manual", headers: { origin, "content-type": "application/x-www-form-urlencoded", ...(cookie ? { cookie } : {}) }, body: new URLSearchParams(body) });
  const cookie = (await post("/admin/login", { user: "admin", password: PW })).headers.get("set-cookie").split(";")[0];
  const secrets = [];
  for (const token of ["111:aaa", "222:bbb"]) {
    assert.match((await post("/admin/zalobot", { token }, cookie)).headers.get("location"), /msg=zalobot-saved/);
    assert.equal(loadAdminSettings(d, { local: true }).zaloBotToken, token);
    secrets.push(loadAdminSettings(d, { local: true }).zaloWebhookSecret);
  }
  assert.ok(/^[0-9a-f]{48}$/.test(secrets[0]) && secrets[0] !== secrets[1], "mỗi token một secret webhook mới");
  assert.match((await post("/admin/zalobot", { token: "999:bad" }, cookie)).headers.get("location"), /msg=zalobot-rejected/);
  assert.equal(loadAdminSettings(d, { local: true }).zaloBotToken, "222:bbb", "token bị Zalo từ chối không được lưu");
  assert.deepEqual(made.map((a) => [a.started, a.stopped]), [[1, 1], [1, 0]]);
  alerts.stop();
  assert.equal(made[1].stopped, 1);
});

test("loadAdminSettings: ADMIN_USER được đọc, thiếu thì là admin, sai dạng thì báo lỗi", (t) => {
  const d = tmp(t);
  write(d, { ADMIN_PASSWORD_HASH: FULL.ADMIN_PASSWORD_HASH });
  assert.equal(loadAdminSettings(d, { local: true }).user, "admin");
  write(d, { ADMIN_PASSWORD_HASH: FULL.ADMIN_PASSWORD_HASH, ADMIN_USER: "linh.quan-tri" });
  assert.equal(loadAdminSettings(d, { local: true }).user, "linh.quan-tri");
  write(d, { ADMIN_PASSWORD_HASH: FULL.ADMIN_PASSWORD_HASH, ADMIN_USER: "ab" });
  assert.throws(() => loadAdminSettings(d, { local: true }), /ADMIN_USER.*--set-password/s);
});
