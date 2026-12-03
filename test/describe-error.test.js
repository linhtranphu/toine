import { test } from "node:test";
import assert from "node:assert/strict";
import { ZaloApiError } from "zca-js";
import { describeError } from "../src/describe-error.js";

test("ZcaApiError: chỉ tên và mã, không bao giờ có message", () => {
  const e = new ZaloApiError('Invalid context {"cookie":"SECRET"}', 123);
  assert.equal(describeError(e), "ZcaApiError (code 123)");
  assert.ok(!describeError(e).includes("SECRET"));
  assert.equal(describeError(new ZaloApiError("SECRET")), "ZcaApiError");
  assert.equal(describeError(Object.assign(new ZaloApiError("x"), { code: 0 })), "ZcaApiError (code 0)");
});
test("Error khác: tên và message, cắt 200 ký tự", () => {
  assert.equal(describeError(new TypeError("hỏng")), "TypeError: hỏng");
  assert.equal(describeError(new Error("x".repeat(500))), `Error: ${"x".repeat(200)}`);
});
test("giá trị không phải Error", () => {
  for (const v of ["chuỗi", null, undefined, 5, { name: "ZcaApiError" }])
    assert.equal(describeError(v), "lỗi không xác định");
});
