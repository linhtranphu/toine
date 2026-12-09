import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readEnvFile, updateEnvFile } from "../src/env-file.js";

let dir, file;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "envfile-")); file = path.join(dir, ".env"); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test("read: không có file → {}", () => {
  assert.deepEqual(readEnvFile(file), {});
});

test("update: tạo file mới; read trả lại giá trị", () => {
  updateEnvFile(file, { A_KEY: "abc-1.2" });
  assert.equal(fs.readFileSync(file, "utf8"), "A_KEY=abc-1.2\n");
  assert.deepEqual(readEnvFile(file), { A_KEY: "abc-1.2" });
});

test("update: thay giá trị, giữ nguyên chú thích, dòng trống và thứ tự", () => {
  fs.writeFileSync(file, "# ghi chú\nA=1\n\nB=2\n  # khác\nC=3\n");
  updateEnvFile(file, { B: "9", D: "4" });
  assert.equal(fs.readFileSync(file, "utf8"), "# ghi chú\nA=1\n\nB=9\n  # khác\nC=3\nD=4\n");
});

test("update: nhiều dòng trùng key gộp thành một", () => {
  fs.writeFileSync(file, "A=1\nB=2\nA=3\nexport A=4\n");
  updateEnvFile(file, { A: "7" });
  assert.equal(fs.readFileSync(file, "utf8"), "A=7\nB=2\n");
});

test("update: null xóa mọi dòng của key; set + xóa trong một lần gọi", () => {
  fs.writeFileSync(file, "A=1\nB=2\nA=3\nC=4\n");
  updateEnvFile(file, { A: null, C: "5" });
  assert.equal(fs.readFileSync(file, "utf8"), "B=2\nC=5\n");
});

test("update: file không có xuống dòng cuối vẫn nối đúng", () => {
  fs.writeFileSync(file, "A=1");
  updateEnvFile(file, { B: "2" });
  assert.equal(fs.readFileSync(file, "utf8"), "A=1\nB=2\n");
});

test("update: giá trị hoặc key không hợp lệ → ném, file không đổi, thông báo không lộ giá trị", () => {
  const orig = "A=1\n";
  fs.writeFileSync(file, orig);
  // "a\\b" is a real backslash; "a\b" is a backspace (control character)
  for (const v of ["a b", "a\nB=evil", "a#b", 'a"b', "a'b", "a\\b", "a\b", "", "x\r"]) {
    assert.throws(() => updateEnvFile(file, { OK: "fine", A: v }), (e) => e.message === "giá trị không hợp lệ cho A" && !e.message.includes(v || "\0"));
    assert.equal(fs.readFileSync(file, "utf8"), orig);
  }
  assert.throws(() => updateEnvFile(file, { "a=b": "x" }), /giá trị không hợp lệ cho a=b/);
  assert.throws(() => updateEnvFile(file, { "1A": "x" }), /không hợp lệ/);
  assert.equal(fs.readFileSync(file, "utf8"), orig);
});

test("update: quyền 0o600 (trừ win32), không còn file .tmp", () => {
  updateEnvFile(file, { A: "1" });
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(file + ".tmp"), false);
});

test("update: dòng có tên trùng thuộc tính của Object.prototype giữ nguyên", () => {
  fs.writeFileSync(file, "constructor=x\ntoString=y\n");
  updateEnvFile(file, { A: "1" });
  assert.equal(fs.readFileSync(file, "utf8"), "constructor=x\ntoString=y\nA=1\n");
});
