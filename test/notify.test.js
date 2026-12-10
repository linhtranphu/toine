import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createNotifier } from "../src/notify.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const URL_ = "https://hc.example/ping/UUID";
let calls, mode, notify, logSpy, errSpy;
const fakeFetch = async (url, init) => {
  calls.push({ url, method: init.method, body: init.body, signal: init.signal });
  if (mode === "throw") throw new TypeError(`Failed to parse URL from ${url}`);
  if (mode === "500") return { ok: false, status: 500 };
  if (mode === "404") return { ok: false, status: 404 };
  return { ok: true, status: 200 };
};
const logged = (spy) => spy.mock.calls.flatMap((c) => c.arguments).join(" ");

beforeEach((t) => {
  calls = []; mode = "ok";
  logSpy = t.mock.method(console, "log", () => {});
  errSpy = t.mock.method(console, "error", () => {});
  notify = createNotifier({ tenant: "acme", url: URL_, fetch: fakeFetch });
});

test("notify gửi POST tới <url>/fail với nội dung có tiền tố tên đối tác", async () => {
  await notify("mất kết nối");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://hc.example/ping/UUID/fail");
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].body, "[acme] mất kết nối");
});

test("notify.ok(text) gửi POST tới <url> với nội dung có tiền tố; notify.ok() gửi nội dung rỗng", async () => {
  await notify.ok("đã kết nối");
  await notify.ok();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, URL_);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].body, "[acme] đã kết nối");
  assert.equal(calls[1].url, URL_);
  assert.equal(calls[1].body, "");
});

test("url có dấu / ở cuối không tạo ra //fail", async () => {
  const n = createNotifier({ tenant: "acme", url: URL_ + "/", fetch: fakeFetch });
  await n("x");
  await n.ok();
  assert.equal(calls[0].url, "https://hc.example/ping/UUID/fail");
  assert.equal(calls[1].url, URL_);
});

test("mọi lời gọi có AbortSignal", async () => {
  await notify("a");
  await notify.ok("b");
  await notify.ok();
  assert.equal(calls.length, 3);
  for (const c of calls) assert.ok(c.signal instanceof AbortSignal);
});

test("fetch ném lỗi, trả 500, hoặc trả 404: notify và notify.ok không ném", async () => {
  for (const m of ["throw", "500", "404"]) {
    mode = m;
    await notify("a");
    await notify.ok("b");
    await notify.ok();
  }
  assert.equal(calls.length, 9);
  assert.ok(errSpy.mock.calls.length > 0);
  assert.ok(logged(errSpy).includes("404"));
  const sync = createNotifier({ tenant: "acme", url: URL_, fetch: () => { throw new Error("đồng bộ"); } });
  await sync("a");
  await sync.ok();
});

test("nội dung notify và notify.ok(text) được ghi ra console.log; notify.ok() rỗng thì không ghi", async () => {
  await notify("lỗi");
  await notify.ok("ổn");
  assert.deepEqual(logSpy.mock.calls.map((c) => c.arguments.join(" ")), ["[acme] lỗi", "[acme] ổn"]);
  logSpy.mock.resetCalls();
  await notify.ok();
  assert.equal(logSpy.mock.calls.length, 0);
});

test("không lộ URL ra log", async () => {
  mode = "throw";
  await notify("a");
  await notify.ok("b");
  await notify.ok();
  const out = logged(errSpy) + " " + logged(logSpy);
  assert.ok(logged(errSpy).length > 0);
  assert.ok(!out.includes("UUID"));
  assert.ok(!out.includes("hc.example"));
});

test("hai lần notify cùng nội dung đều được gửi (không gộp trùng, không hàng đợi)", async () => {
  await notify("a");
  await notify("a");
  mode = "throw";
  await notify("a");
  mode = "ok";
  calls = [];
  await notify("b");
  assert.deepEqual(calls.map((c) => c.body), ["[acme] b"]);
});

test("statusPath: mỗi ping ghi { at, ok, text } không lộ URL, cắt 300 ký tự; không ghi được thì vẫn ping", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "notify-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const statusPath = path.join(dir, "status.json");
  const read = () => JSON.parse(fs.readFileSync(statusPath, "utf8"));
  const n = createNotifier({ tenant: "acme", url: URL_, fetch: fakeFetch, statusPath, now: () => 42 });
  await n(`lỗi ở ${URL_} ` + "x".repeat(400));
  const s = read();
  assert.deepEqual([s.at, s.ok, s.text.length], [42, false, 300]);
  assert.ok(s.text.startsWith("lỗi ở *** x"));
  await n.ok();
  assert.deepEqual(read(), { at: 42, ok: true, text: "" });
  const broken = createNotifier({ tenant: "acme", url: URL_, fetch: fakeFetch, statusPath: path.join(dir, "khong-co", "status.json") });
  await broken("x");
  await broken.ok();
  assert.equal(calls.length, 4);
});
