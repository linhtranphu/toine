import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listTenants, addTenant, setClaudeCredential, removeTenant, pinAccount, rotateLoginToken } from "../src/tenants.js";
import { isTenantName, loadConfig } from "../src/config.js";

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "tenants-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const mk = (name, env = "HEALTHCHECK_URL=https://hc.example/secret-ping\n") => {
  fs.mkdirSync(path.join(dir, name));
  if (env !== null) fs.writeFileSync(path.join(dir, name, ".env"), env);
};

test("isTenantName: hợp lệ, ký tự lạ, rỗng, quá 64", () => {
  assert.equal(isTenantName("a-b_C1"), true);
  assert.equal(isTenantName("a".repeat(64)), true);
  assert.equal(isTenantName("a".repeat(65)), false);
  for (const s of ["", "..", "a/b", "bad name", null, 5]) assert.equal(isTenantName(s), false);
});

test("listTenants: thiếu dataDir → []", () => {
  assert.deepEqual(listTenants(path.join(dir, "nope")), []);
});

test("listTenants: bỏ qua file lạ, tên sai, thư mục không có .env; sắp theo tên", () => {
  mk("zeta"); mk("alpha"); mk("bad name"); mk("noenv", null);
  fs.writeFileSync(path.join(dir, "admin.env"), "X=1\n");
  fs.writeFileSync(path.join(dir, "stray.txt"), "x");
  assert.deepEqual(listTenants(dir).map((t) => t.name), ["alpha", "zeta"]);
});

test("listTenants: session theo credentials.json", () => {
  mk("a"); mk("b");
  fs.writeFileSync(path.join(dir, "b", "credentials.json"), "{}");
  const [a, b] = listTenants(dir);
  assert.equal(a.hasSession, false);
  assert.equal(a.sessionSavedAt, null);
  assert.equal(b.hasSession, true);
  assert.ok(b.sessionSavedAt instanceof Date);
});

test("listTenants: claude none / pro / api / cả hai / ngày hỏng", () => {
  const base = "HEALTHCHECK_URL=https://hc.example/p\n";
  mk("none");
  mk("pro", base + "CLAUDE_CODE_OAUTH_TOKEN=tok-PRO12345\nCLAUDE_SAVED_AT=2026-01-02T03:04:05.000Z\n");
  mk("api", base + "ANTHROPIC_API_KEY=key-API98765\nCLAUDE_SAVED_AT=2026-01-02T03:04:05.000Z\n");
  mk("both", base + "CLAUDE_CODE_OAUTH_TOKEN=tok-PRO12345\nANTHROPIC_API_KEY=key-API98765\n");
  mk("bad", base + "ANTHROPIC_API_KEY=key-API98765\nCLAUDE_SAVED_AT=garbage\n");
  const t = Object.fromEntries(listTenants(dir).map((x) => [x.name, x]));
  assert.equal(t.none.claude, null);
  assert.deepEqual(t.pro.claude, {
    kind: "pro", last4: "2345",
    savedAt: new Date("2026-01-02T03:04:05.000Z"),
    expiresAt: new Date("2027-01-02T03:04:05.000Z"),
  });
  assert.deepEqual(t.api.claude, {
    kind: "api", last4: "8765", savedAt: new Date("2026-01-02T03:04:05.000Z"), expiresAt: null,
  });
  assert.equal(t.both.claude.kind, "pro");
  assert.equal(t.both.claude.savedAt, null);
  assert.equal(t.bad.claude.savedAt, null);
  const json = JSON.stringify(listTenants(dir));
  for (const secret of ["tok-PRO12345", "key-API98765", "https://hc.example"]) assert.ok(!json.includes(secret));
  assert.deepEqual(Object.keys(t.none).sort(), ["alert", "claude", "hasSession", "loginToken", "name", "sessionSavedAt", "status", "zaloUid"]);
});

test("addTenant: tạo thư mục 0o700, loadConfig đọc được", () => {
  addTenant(dir, "new1", "https://hc.example/x");
  assert.equal(loadConfig("new1", dir).healthcheckUrl, "https://hc.example/x");
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(dir, "new1")).mode & 0o777, 0o700);
  assert.deepEqual(listTenants(dir).map((t) => t.name), ["new1"]);
});

test("addTenant: lỗi, không để lại thư mục", () => {
  mk("dup");
  assert.throws(() => addTenant(dir, "bad name", "https://x.y"), { message: "tên không hợp lệ" });
  assert.throws(() => addTenant(dir, "n", "http://x.y"), { message: "HEALTHCHECK_URL phải là URL https" });
  assert.throws(() => addTenant(dir, "n", "https://x y"), { message: "HEALTHCHECK_URL phải là URL https" });
  assert.throws(() => addTenant(dir, "dup", "https://x.y"), { message: "đã có đối tác này" });
  assert.deepEqual(fs.readdirSync(dir), ["dup"]);
});

test("setClaudeCredential: pro rồi api chỉ còn một dòng credential, giữ HEALTHCHECK_URL", () => {
  addTenant(dir, "t", "https://hc.example/x");
  const env = path.join(dir, "t", ".env");
  setClaudeCredential(dir, "t", "pro", "tok-1", new Date("2026-05-06T00:00:00.000Z"));
  setClaudeCredential(dir, "t", "api", "key-2", new Date("2026-05-07T00:00:00.000Z"));
  assert.deepEqual(fs.readFileSync(env, "utf8").trim().split("\n").sort(), [
    "ANTHROPIC_API_KEY=key-2", "CLAUDE_SAVED_AT=2026-05-07T00:00:00.000Z", "HEALTHCHECK_URL=https://hc.example/x",
  ]);
});

test("write functions: tên lạ/không có → lỗi, không tạo gì", () => {
  assert.throws(() => setClaudeCredential(dir, "ghost", "pro", "tok"), { message: "không có đối tác này" });
  for (const n of ["..", "a/b"]) {
    assert.throws(() => addTenant(dir, n, "https://x.y"), { message: "tên không hợp lệ" });
    assert.throws(() => setClaudeCredential(dir, n, "pro", "tok"), { message: "không có đối tác này" });
  }
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.ok(!fs.existsSync(path.join(path.dirname(dir), ".env")));
});

test("addTenant: tên bắt đầu bằng -, all, admin → tên không hợp lệ; tên có - ở giữa vẫn được", () => {
  for (const n of ["-x", "--help", "all", "admin", "ALL", "Admin", "default", "Default", "0", "123"]) {
    assert.throws(() => addTenant(dir, n, "https://x.y"), { message: "tên không hợp lệ" }, n);
  }
  assert.deepEqual(fs.readdirSync(dir), []);
  addTenant(dir, "a-b", "https://x.y");
  addTenant(dir, "admin2", "https://x.y");
  assert.deepEqual(listTenants(dir).map((t) => t.name), ["a-b", "admin2"]);
});

test("đối tác cũ tên all/-x vẫn được liệt kê (chỉ chặn khi thêm mới)", () => {
  for (const n of ["all", "-x"]) mk(n);
  assert.deepEqual(listTenants(dir).map((t) => t.name), ["-x", "all"]);
});

test("listTenants: status theo status.json; thiếu, hỏng hoặc sai kiểu → null", () => {
  for (const n of ["a", "b", "c", "d"]) mk(n);
  fs.writeFileSync(path.join(dir, "a", "status.json"), JSON.stringify({ at: 1_800_000_000_000, ok: false, text: "mất kết nối" }));
  fs.writeFileSync(path.join(dir, "b", "status.json"), "{\"at\": 1");
  fs.writeFileSync(path.join(dir, "c", "status.json"), JSON.stringify({ at: "x", ok: 1, text: null }));
  const [a, b, c, d] = listTenants(dir).map((t) => t.status);
  assert.deepEqual(a, { at: new Date(1_800_000_000_000), ok: false, text: "mất kết nối" });
  assert.deepEqual([b, c, d], [null, null, null]);
});

test("removeTenant: thư mục chuyển thành .deleted-<tên>-<ms>, còn nguyên dữ liệu, hết trong danh sách, thêm lại cùng tên được; tên lạ → lỗi", () => {
  mk("lan"); mk("mai");
  fs.writeFileSync(path.join(dir, "lan", "messages.sqlite"), "dữ liệu");
  removeTenant(dir, "lan", 123);
  assert.deepEqual(listTenants(dir).map((t) => t.name), ["mai"]);
  assert.equal(fs.readFileSync(path.join(dir, ".deleted-lan-123", "messages.sqlite"), "utf8"), "dữ liệu");
  addTenant(dir, "lan", "https://hc.example/x");
  for (const bad of ["khong-co", "..", ".deleted-lan-123", ""]) assert.throws(() => removeTenant(dir, bad, 124), /không có đối tác này/);
  assert.deepEqual(fs.readdirSync(dir).sort(), [".deleted-lan-123", "lan", "mai"]);
});

test("pinAccount: ghi ZALO_UID và tạo LOGIN_TOKEN một lần, ghim lại giữ nguyên link; rotateLoginToken đổi link; uid lạ hoặc bot lạ → lỗi, không ghi", () => {
  mk("lan");
  assert.deepEqual([listTenants(dir)[0].zaloUid, listTenants(dir)[0].loginToken], [null, null]);
  pinAccount(dir, "lan", "123456");
  const first = listTenants(dir)[0];
  assert.equal(first.zaloUid, "123456");
  assert.match(first.loginToken, /^[0-9a-f]{32}$/);
  pinAccount(dir, "lan", "777");
  assert.deepEqual([listTenants(dir)[0].zaloUid, listTenants(dir)[0].loginToken], ["777", first.loginToken]);
  rotateLoginToken(dir, "lan");
  const rotated = listTenants(dir)[0].loginToken;
  assert.match(rotated, /^[0-9a-f]{32}$/);
  assert.notEqual(rotated, first.loginToken);
  const before = fs.readFileSync(path.join(dir, "lan", ".env"), "utf8");
  assert.ok(before.includes("HEALTHCHECK_URL=https://hc.example/secret-ping"));
  for (const uid of ["", "12a", "1 2", null, 5, "1".repeat(33)]) assert.throws(() => pinAccount(dir, "lan", uid), /không hợp lệ/);
  assert.throws(() => pinAccount(dir, "khong-co", "1"), /không có đối tác này/);
  assert.throws(() => rotateLoginToken(dir, ".."), /không có đối tác này/);
  assert.equal(fs.readFileSync(path.join(dir, "lan", ".env"), "utf8"), before);
});

test("listTenants: ZALO_UID / LOGIN_TOKEN sai dạng trong .env → null", () => {
  mk("lan", "HEALTHCHECK_URL=https://hc.example/x\nZALO_UID=abc\nLOGIN_TOKEN=ngan\n");
  assert.deepEqual([listTenants(dir)[0].zaloUid, listTenants(dir)[0].loginToken], [null, null]);
});
