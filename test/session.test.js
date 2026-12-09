import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ZaloApiError } from "zca-js";
import { loadCredentials, saveCredentials, isAuthError } from "../src/session.js";

const creds = { cookie: [{ key: "a", value: "b" }], imei: "imei-1", userAgent: "UA/1.0" };

let dir, file;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "session-")); file = path.join(dir, "cred.json"); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test("load: không có file → null", () => {
  assert.equal(loadCredentials(file), null);
});

test("save rồi load trả lại đúng dữ liệu; không còn file .tmp", () => {
  saveCredentials(file, creds);
  assert.deepEqual(loadCredentials(file), creds);
  assert.equal(fs.existsSync(file + ".tmp"), false);
});

test("load: JSON hỏng hoặc thiếu imei → ném, thông báo nêu đường dẫn", () => {
  fs.writeFileSync(file, "{not json SECRET");
  assert.throws(() => loadCredentials(file), (e) => e.message.includes(file) && !e.message.includes("SECRET"));
  const { imei, ...noImei } = creds;
  fs.writeFileSync(file, JSON.stringify(noImei));
  assert.throws(() => loadCredentials(file), (e) => e.message.includes(file) && /imei/.test(e.message));
});

test("ghi dở không phá file cũ", () => {
  saveCredentials(file, creds);
  fs.writeFileSync(file + ".tmp", "rác dở dang {");
  assert.deepEqual(loadCredentials(file), creds);
  const next = { ...creds, imei: "imei-2" };
  saveCredentials(file, next);
  assert.deepEqual(loadCredentials(file), next);
  assert.equal(fs.existsSync(file + ".tmp"), false);
});

test("isAuthError", () => {
  const named = (name, extra = {}) => Object.assign(new Error("x"), { name, ...extra });
  assert.equal(isAuthError(new ZaloApiError("Đăng nhập thất bại")), true);
  assert.equal(isAuthError(named("ZaloApiError")), false); // wrong name
  assert.equal(isAuthError(named("ZaloApiLoginQRAborted")), false);
  assert.equal(isAuthError(new TypeError("fetch failed")), false);
  assert.equal(isAuthError(named("AbortError")), false);
  assert.equal(isAuthError(named("TimeoutError")), false);
  for (const code of ["ECONNRESET", "ENOTFOUND", "ETIMEDOUT", "EAI_AGAIN"]) {
    assert.equal(isAuthError(Object.assign(new Error("x"), { code })), false);
    assert.equal(isAuthError(new TypeError("fetch failed", { cause: { code } })), false);
    assert.equal(isAuthError(Object.assign(new ZaloApiError("x"), { cause: { code } })), false);
  }
  assert.equal(isAuthError(null), false);
  assert.equal(isAuthError(undefined), false);
  assert.equal(isAuthError("ZaloApiError"), false);
  assert.equal(isAuthError({ name: "ZaloApiError" }), false);
});

test("save: dữ liệu sai thì ném trước khi ghi, file cũ còn nguyên, thông báo nêu đường dẫn không nêu nội dung", () => {
  saveCredentials(file, creds);
  const bads = [
    { ...creds, cookie: null }, { ...creds, cookie: "SECRET" }, { ...creds, imei: "" },
    { ...creds, userAgent: undefined }, { ...creds, imei: 5 },
  ];
  for (const bad of bads) {
    assert.throws(() => saveCredentials(file, bad), (e) => e.message.includes(file) && !e.message.includes("SECRET"));
    assert.deepEqual(loadCredentials(file), creds);
    assert.equal(fs.existsSync(file + ".tmp"), false);
  }
  assert.throws(() => saveCredentials(path.join(dir, "new.json"), { ...creds, imei: "" }));
  assert.equal(fs.existsSync(path.join(dir, "new.json")), false);
});

test("save: ghi file tạm với mode 0o600 rõ ràng", (t) => {
  const spy = t.mock.method(fs, "writeFileSync");
  saveCredentials(file, creds);
  assert.equal(spy.mock.calls[0].arguments[2]?.mode, 0o600);
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});
