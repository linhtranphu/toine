import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createQrPage } from "../src/qr-page.js";

let page, base;
beforeEach(async () => {
  page = createQrPage({ tenant: "Cô <b>Lan</b>", token: "tok123" });
  await new Promise((r) => page.server.listen(0, "127.0.0.1", r));
  const { address, port } = page.server.address();
  assert.equal(address, "127.0.0.1");
  base = `http://127.0.0.1:${port}`;
});
afterEach(async () => {
  page.server.closeAllConnections();
  await new Promise((r) => page.server.close(r));
});

test("đúng token → 200, có <img, tên đối tác đã escape, no-store", async () => {
  const res = await fetch(`${base}/tok123`);
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.match(html, /<img /);
  assert.ok(!html.includes("<b>Lan</b>"));
  assert.ok(html.includes("Cô &lt;b&gt;Lan&lt;/b&gt;"));
});

test("sai token, thiếu token, đường dẫn thừa → 404 rỗng, no-store", async () => {
  for (const p of ["/", "/wrong", "/tok1234", "/tok123/other", "/tok123x/state"]) {
    const res = await fetch(base + p);
    assert.equal(res.status, 404, p);
    assert.equal(await res.text(), "");
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
});

test("POST → 404", async () => {
  for (const p of ["/tok123", "/tok123/state"]) {
    const res = await fetch(base + p, { method: "POST" });
    assert.equal(res.status, 404);
    assert.equal(await res.text(), "");
  }
});

test("qr.png: 404 trước setQr, sau đó đúng bytes và no-store", async () => {
  assert.equal((await fetch(`${base}/tok123/qr.png`)).status, 404);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  page.setQr(png, 2);
  const res = await fetch(`${base}/tok123/qr.png?n=2`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), png);
});

test("state phản ánh setStatus và setQr", async () => {
  let s = await (await fetch(`${base}/tok123/state`)).json();
  assert.equal(s.status, "waiting");
  page.setQr(Buffer.from("x"), 3);
  page.setStatus("scanned", "Lan");
  s = await (await fetch(`${base}/tok123/state`)).json();
  assert.deepEqual(s, { status: "scanned", detail: "Lan", attempt: 3 });
});

test("detail chứa <script> không xuất hiện nguyên dạng trong HTML", async () => {
  page.setStatus("scanned", "<script>alert(1)</script>");
  const html = await (await fetch(`${base}/tok123`)).text();
  assert.ok(!html.includes("<script>alert(1)"));
  assert.ok(html.includes("&lt;script&gt;alert(1)"));
});

test("không phản hồi nào chứa chữ cookie", async () => {
  page.setQr(Buffer.from("x"), 1);
  for (const p of ["/tok123", "/tok123/state", "/nope"]) {
    const res = await fetch(base + p);
    const text = await res.text();
    assert.ok(!/cookie/i.test(text + JSON.stringify([...res.headers])), p);
  }
});
