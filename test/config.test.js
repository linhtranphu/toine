import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.js";

let tmp;
const FULL = { TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "1, 2", HEALTHCHECK_URL: "https://hc/x" };

function makeTenant(name, vars) {
  fs.mkdirSync(path.join(tmp, name), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, name, ".env"),
    Object.entries(vars).map(([k, v]) => `${k}=${v}`).join("\n"),
  );
  return name;
}
function tenantMissing(key) {
  const vars = { ...FULL };
  delete vars[key];
  // neutral name: the error embeds the path, so it must not contain the variable name
  return makeTenant(`t${Object.keys(FULL).indexOf(key)}`, vars);
}

before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cfg-")); });
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("đọc cấu hình hợp lệ", () => {
  makeTenant("acme", FULL);
  const c = loadConfig("acme", tmp);
  assert.equal(c.name, "acme");
  assert.deepEqual(c.telegramChatIds, ["1", "2"]);
  assert.equal(c.telegramToken, "t");
  assert.equal(c.healthcheckUrl, "https://hc/x");
  assert.equal(c.dbPath, path.join(tmp, "acme", "messages.sqlite"));
  assert.equal(c.credentialsPath, path.join(tmp, "acme", "credentials.json"));
  assert.equal(c.qrPath, path.join(tmp, "acme", "qr.png"));
  assert.equal(c.backupDir, path.join(tmp, "acme", "backups"));
});
test("từ chối tên không hợp lệ", () => {
  for (const bad of ["", "../x", "a/b", "a b", undefined])
    assert.throws(() => loadConfig(bad, tmp), /tên đối tác/);
});
test("thư mục không tồn tại", () => assert.throws(() => loadConfig("nope", tmp), /không tìm thấy/));
test("thiếu từng biến bắt buộc thì nêu đúng tên biến", () => {
  for (const key of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "HEALTHCHECK_URL"])
    assert.throws(() => loadConfig(tenantMissing(key), tmp), new RegExp(`thiếu biến bắt buộc ${key}\\b`));
});
test("danh sách chat rỗng sau khi tách thì báo thiếu TELEGRAM_CHAT_ID", () => {
  for (const [i, v] of [",", " , ", "", "\" \""].entries())
    assert.throws(
      () => loadConfig(makeTenant(`e${i}`, { ...FULL, TELEGRAM_CHAT_ID: v }), tmp),
      /thiếu biến bắt buộc TELEGRAM_CHAT_ID\b/,
    );
});
