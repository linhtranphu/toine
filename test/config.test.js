import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.js";

let tmp;
const FULL = { HEALTHCHECK_URL: "https://hc.example/ping/UUID" };

function makeTenant(name, vars) {
  fs.mkdirSync(path.join(tmp, name), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, name, ".env"),
    Object.entries(vars).map(([k, v]) => `${k}=${v}`).join("\n"),
  );
  return name;
}

before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cfg-")); });
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("đọc cấu hình hợp lệ: chỉ cần HEALTHCHECK_URL", () => {
  makeTenant("acme", FULL);
  const c = loadConfig("acme", tmp);
  assert.deepEqual(Object.keys(c).sort(), ["adminEnvPath", "backupDir", "claudeConfigDir", "credentialsPath", "dbPath", "defaultInstructionsPath", "dir", "envPath", "healthcheckUrl", "instructionsPath", "name", "qrPath", "statusPath"]);
  assert.equal(c.name, "acme");
  assert.equal(c.healthcheckUrl, "https://hc.example/ping/UUID");
  assert.equal(c.dbPath, path.join(tmp, "acme", "messages.sqlite"));
  assert.equal(c.credentialsPath, path.join(tmp, "acme", "credentials.json"));
  assert.equal(c.qrPath, path.join(tmp, "acme", "qr.png"));
  assert.equal(c.backupDir, path.join(tmp, "acme", "backups"));
  assert.equal(c.envPath, path.join(tmp, "acme", ".env"));
  assert.equal(c.claudeConfigDir, path.resolve(tmp, "acme", "claude"));
  assert.ok(path.isAbsolute(c.claudeConfigDir));
  assert.equal(c.adminEnvPath, path.join(tmp, "admin.env"));
});
test("từ chối tên không hợp lệ", () => {
  for (const bad of ["", "../x", "a/b", "a b", undefined])
    assert.throws(() => loadConfig(bad, tmp), /tên đối tác/);
});
test("thư mục không tồn tại", () => assert.throws(() => loadConfig("nope", tmp), /không tìm thấy/));
test("thiếu HEALTHCHECK_URL hoặc để trống → nêu đúng tên biến", () => {
  // neutral names: the error embeds the path, so it must not contain the variable name
  for (const [i, vars] of [{}, { HEALTHCHECK_URL: "" }, { HEALTHCHECK_URL: " " }].entries())
    assert.throws(() => loadConfig(makeTenant(`m${i}`, vars), tmp), /thiếu biến bắt buộc HEALTHCHECK_URL\b/);
});
test("HEALTHCHECK_URL không phải https → lỗi, thông điệp không chứa giá trị", () => {
  for (const [i, v] of ["http://x", "abc"].entries()) {
    const name = makeTenant(`h${i}`, { HEALTHCHECK_URL: v });
    assert.throws(() => loadConfig(name, tmp), (e) => /HEALTHCHECK_URL phải là URL https/.test(e.message) && !e.message.includes(v));
  }
});
