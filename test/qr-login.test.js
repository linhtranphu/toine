import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LoginQRCallbackEventType as E } from "zca-js";
import { qrLogin } from "../src/qr-login.js";

const INFO = { cookie: { c: 1 }, imei: "imei-1", userAgent: "ua" };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

let dir, qrPath, credentialsPath, page, statuses;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "qrlogin-"));
  qrPath = path.join(dir, "qr.png");
  credentialsPath = path.join(dir, "credentials.json");
  fs.writeFileSync(qrPath, "x");
  statuses = [];
  page = { qrs: [], setQr(buf, n) { this.qrs.push([buf, n]); }, setStatus(s, d = "") { statuses.push([s, d]); } };
});

const zcaError = (message) => Object.assign(new Error(message), { name: "ZcaApiError" });

// Generated → Scanned → GotLoginInfo, like a successful phone confirmation.
const happyZalo = {
  async loginQR(opts, cb) {
    assert.equal(opts.qrPath, qrPath);
    cb({ type: E.QRCodeGenerated, data: { image: PNG.toString("base64") } });
    cb({ type: E.QRCodeScanned, data: { display_name: "Lan\x1b[31m\n" } });
    cb({ type: E.GotLoginInfo, data: INFO });
    return {};
  },
};

test("xác nhận lưu → saved, ghi file phiên, confirm nhận tên đã làm sạch, trạng thái đúng thứ tự", async () => {
  const names = [];
  const r = await qrLogin({ zalo: happyZalo, qrPath, credentialsPath, page, confirm: async (n) => { names.push(n); return true; } });
  assert.equal(r, "saved");
  assert.deepEqual(names, ["Lan[31m"]);
  assert.deepEqual(statuses, [["waiting", ""], ["scanned", "Lan[31m"], ["confirming", "Lan[31m"], ["done", ""]]);
  assert.deepEqual(page.qrs, [[PNG, 1]]);
  assert.deepEqual(JSON.parse(fs.readFileSync(credentialsPath, "utf8")), INFO);
  assert.ok(!fs.existsSync(qrPath));
});

test("không lưu → declined, không có file phiên", async () => {
  const r = await qrLogin({ zalo: happyZalo, qrPath, credentialsPath, page, confirm: () => false });
  assert.equal(r, "declined");
  assert.deepEqual(statuses.at(-1), ["declined", ""]);
  assert.ok(!fs.existsSync(credentialsPath));
  assert.ok(!fs.existsSync(qrPath));
});

test("mã hết hạn: retry 9 lần, lần hết hạn thứ 10 thì abort → exhausted", async (t) => {
  const err = t.mock.method(console, "error", () => {});
  let retries = 0, aborts = 0;
  const zalo = {
    loginQR: (opts, cb) => new Promise((resolve, reject) => {
      const attempt = (i) => {
        cb({ type: E.QRCodeGenerated, data: { image: PNG.toString("base64") } });
        cb({ type: i % 2 ? E.QRCodeExpired : E.QRCodeDeclined, data: null, actions: {
          retry: () => { retries++; attempt(i + 1); },
          abort: () => { aborts++; reject(zcaError("aborted")); },
        } });
      };
      attempt(1);
    }),
  };
  const r = await qrLogin({ zalo, qrPath, credentialsPath, page, confirm: () => assert.fail("không được hỏi") });
  assert.equal(r, "exhausted");
  assert.equal(retries, 9);
  assert.equal(aborts, 1);
  assert.deepEqual(page.qrs.map(([, n]) => n), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(statuses.at(-1), ["exhausted", ""]);
  assert.ok(!statuses.some(([s]) => s === "declined"));
  assert.equal(err.mock.callCount(), 1);
  assert.ok(!fs.existsSync(credentialsPath));
  assert.ok(!fs.existsSync(qrPath));
});

test("loginQR lỗi chứa cookie → error, không in nguyên văn, trạng thái declined", async (t) => {
  const err = t.mock.method(console, "error", () => {});
  const zalo = { loginQR: async () => { throw zcaError("Response: cookie zpw_sek=SECRET123"); } };
  const r = await qrLogin({ zalo, qrPath, credentialsPath, page, confirm: () => true });
  assert.equal(r, "error");
  const logged = err.mock.calls.map((c) => c.arguments.join(" ")).join("\n");
  assert.ok(logged.includes("ZcaApiError"));
  assert.ok(!logged.includes("SECRET123"));
  assert.deepEqual(statuses, [["declined", ""]]);
  assert.ok(!fs.existsSync(credentialsPath));
  assert.ok(!fs.existsSync(qrPath));
});

test("xóa file QR lỗi → vẫn trả saved, chỉ ghi log mô tả lỗi", async (t) => {
  const err = t.mock.method(console, "error", () => {});
  t.mock.method(fs, "rmSync", () => { throw Object.assign(new Error("EPERM: không xóa được"), { code: "EPERM" }); });
  const r = await qrLogin({ zalo: happyZalo, qrPath, credentialsPath, page, confirm: async () => true });
  assert.equal(r, "saved");
  assert.equal(err.mock.callCount(), 1);
  assert.match(err.mock.calls[0].arguments.join(" "), /EPERM/);
  t.mock.restoreAll();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("confirm nhận mã tài khoản từ api.getOwnId(); trả 'wrong-account' → declined, trạng thái wrong-account, không có file phiên", async () => {
  const zalo = { loginQR: async (o, cb) => { await happyZalo.loginQR(o, cb); return { getOwnId: () => 4242 }; } };
  const seen = [];
  const r = await qrLogin({ zalo, qrPath, credentialsPath, page, confirm: async (n, uid) => { seen.push([n, uid]); return "wrong-account"; } });
  assert.equal(r, "declined");
  assert.deepEqual(seen, [[seen[0]?.[0], "4242"]]);
  assert.deepEqual(statuses.at(-1), ["wrong-account", seen[0][0]]);
  assert.equal(fs.existsSync(credentialsPath), false);
  const none = [];
  await qrLogin({ zalo: happyZalo, qrPath, credentialsPath, page, confirm: async (n, uid) => { none.push(uid); return false; } });
  assert.deepEqual(none, [null]); // no getOwnId: still asks, without an id
});
