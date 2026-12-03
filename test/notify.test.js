import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createNotifier } from "../src/notify.js";

let calls, mode, clock, notify;
const fakeFetch = async (url, init) => {
  calls.push({ url, body: init.body, signal: init.signal });
  if (mode === "throw") throw new Error("mạng đứt");
  if (mode === "401") return { ok: false, status: 401 };
  return { ok: true, status: 200 };
};
const texts = () => calls.map((c) => JSON.parse(c.body).text);

beforeEach(() => {
  calls = []; mode = "ok"; clock = 1_000_000;
  notify = createNotifier({ tenant: "acme", token: "TOKEN", chatIds: ["1", "2"], fetch: fakeFetch, now: () => clock });
});

test("gửi tới mọi chat, có tiền tố tên đối tác", async () => {
  await notify("mất kết nối");
  assert.equal(calls.length, 2);
  assert.ok(calls[0].url.endsWith("/botTOKEN/sendMessage"));
  assert.equal(JSON.parse(calls[0].body).text, "[acme] mất kết nối");
  assert.deepEqual(calls.map((c) => JSON.parse(c.body).chat_id), ["1", "2"]);
  assert.ok(calls[0].signal instanceof AbortSignal);
});

test("fetch ném lỗi hoặc trả 401: notify không ném, không in token", async (t) => {
  const err = t.mock.method(console, "error", () => {});
  for (const m of ["throw", "401"]) {
    mode = m;
    clock += 100_000;
    await notify("x" + m);
  }
  assert.ok(err.mock.calls.length > 0);
  assert.ok(!err.mock.calls.flatMap((c) => c.arguments).join(" ").includes("TOKEN"));
});

test("cùng nội dung trong 60 giây chỉ gửi một lần; sau 60 giây gửi lại; nội dung khác thì gửi ngay", async () => {
  await notify("a");
  clock += 59_000;
  await notify("a");
  assert.equal(calls.length, 2);
  await notify("b");
  assert.equal(calls.length, 4);
  clock += 2_000; // 61s từ lần "a" đầu
  await notify("a");
  assert.deepEqual(texts(), ["[acme] a", "[acme] a", "[acme] b", "[acme] b", "[acme] a", "[acme] a"]);
});

test("tin gửi hỏng được gửi lại, đúng thứ tự, trước tin kế tiếp khi mạng có lại", async (t) => {
  t.mock.method(console, "error", () => {});
  mode = "throw";
  await notify("a");
  await notify("b");
  mode = "ok";
  calls = [];
  await notify("c");
  assert.deepEqual(texts(), ["[acme] a", "[acme] a", "[acme] b", "[acme] b", "[acme] c", "[acme] c"]);
  calls = [];
  clock += 100_000;
  await notify("d");
  assert.deepEqual(texts(), ["[acme] d", "[acme] d"]); // hàng đợi đã rỗng
});

test("một chat lỗi tạm thời (ném lỗi) thì tin vào hàng đợi và gửi lại cho mọi chat", async (t) => {
  t.mock.method(console, "error", () => {});
  let n = 0;
  const flaky = createNotifier({
    tenant: "acme", token: "TOKEN", chatIds: ["1", "2"], now: () => clock,
    fetch: async (url, init) => { calls.push({ body: init.body }); if (++n === 2) throw new Error("x"); return { ok: true }; },
  });
  await flaky("a");
  calls = [];
  await flaky("b");
  assert.deepEqual(texts(), ["[acme] a", "[acme] a", "[acme] b", "[acme] b"]);
});

test("lỗi 4xx (trừ 429) là vĩnh viễn: ghi log trạng thái, không gửi lại, không vào hàng đợi", async (t) => {
  const err = t.mock.method(console, "error", () => {});
  const bad = createNotifier({
    tenant: "acme", token: "TOKEN", chatIds: ["A", "B"], now: () => clock,
    fetch: async (url, init) => {
      const chat = JSON.parse(init.body).chat_id;
      calls.push({ body: init.body });
      return chat === "A" ? { ok: false, status: 403 } : { ok: true, status: 200 };
    },
  });
  for (const x of ["a", "b", "c"]) await bad(x);
  assert.equal(calls.length, 6); // mỗi tin một lần cho mỗi chat, không gửi lại
  assert.deepEqual(calls.filter((c) => JSON.parse(c.body).chat_id === "B").map((c) => JSON.parse(c.body).text),
    ["[acme] a", "[acme] b", "[acme] c"]);
  assert.ok(err.mock.calls.flatMap((c) => c.arguments).join(" ").includes("403"));
});

test("429 và 5xx là lỗi tạm thời: vào hàng đợi", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const status of [429, 500, 503]) {
    mode = String(status);
    const n = createNotifier({
      tenant: "acme", token: "TOKEN", chatIds: ["1"], now: () => clock,
      fetch: async (url, init) => { calls.push({ body: init.body }); return mode === "ok" ? { ok: true } : { ok: false, status }; },
    });
    calls = [];
    await n("a");
    mode = "ok";
    calls = [];
    await n("b");
    assert.deepEqual(texts(), ["[acme] a", "[acme] b"], `status ${status}`);
    clock += 100_000;
  }
});

test("token trong thông báo lỗi của fetch bị thay bằng *** trước khi ghi log", async (t) => {
  const err = t.mock.method(console, "error", () => {});
  const leaky = createNotifier({
    tenant: "acme", token: "TOKEN", chatIds: ["1"], now: () => clock,
    fetch: async () => { throw new TypeError("Failed to parse URL from https://api.telegram.org/botTOKEN/sendMessage"); },
  });
  await leaky("a");
  const out = err.mock.calls.flatMap((c) => c.arguments).join(" ");
  assert.ok(out.length > 0);
  assert.ok(!out.includes("TOKEN"));
  assert.ok(out.includes("***"));
});

test("hàng đợi tối đa 20 tin, bỏ tin cũ nhất", async (t) => {
  t.mock.method(console, "error", () => {});
  mode = "throw";
  for (let i = 0; i < 25; i++) await notify("m" + i);
  mode = "ok";
  calls = [];
  await notify("last");
  const sent = texts().filter((_, i) => i % 2 === 0);
  assert.equal(sent.length, 21);
  assert.equal(sent[0], "[acme] m5");
  assert.equal(sent[19], "[acme] m24");
  assert.equal(sent[20], "[acme] last");
});

test("photo gửi multipart tới /sendPhoto với caption có tiền tố; lỗi không ném", async (t) => {
  t.mock.method(console, "error", () => {});
  await notify.photo(Buffer.from("png"), "QR");
  assert.equal(calls.length, 2);
  assert.ok(calls[0].url.endsWith("/botTOKEN/sendPhoto"));
  assert.ok(calls[0].body instanceof FormData);
  assert.equal(calls[0].body.get("caption"), "[acme] QR");
  assert.equal(calls[0].body.get("chat_id"), "1");
  assert.ok(calls[0].body.get("photo") instanceof Blob);
  mode = "throw";
  await notify.photo(Buffer.from("png"), "QR");
  mode = "401";
  await notify.photo(Buffer.from("png"), "QR");
  // ảnh không vào hàng đợi
  mode = "ok";
  calls = [];
  await notify("z");
  assert.equal(calls.length, 2);
});
