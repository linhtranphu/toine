import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listTenants, addTenant, setClaudeCredential } from "../src/tenants.js";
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
  assert.deepEqual(Object.keys(t.none).sort(), ["claude", "hasSession", "name", "sessionSavedAt"]);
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
