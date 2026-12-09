import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import vm from "node:vm";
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

test("token cùng độ dài nhưng sai → 404", async () => {
  const res = await fetch(`${base}/tok124`);
  assert.equal(res.status, 404);
  assert.equal(await res.text(), "");
});

test("mọi phản hồi có CSP và Referrer-Policy", async () => {
  page.setQr(Buffer.from("x"), 1);
  for (const p of ["/tok123", "/tok123/state", "/tok123/qr.png", "/nope"]) {
    const res = await fetch(base + p);
    assert.equal(res.headers.get("content-security-policy"),
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'", p);
    assert.equal(res.headers.get("referrer-policy"), "no-referrer", p);
    await res.arrayBuffer();
  }
});

test("token chứa </script> không thể đóng khối script", async () => {
  const evil = createQrPage({ tenant: "t", token: "a</script><b>" });
  await new Promise((r) => evil.server.listen(0, "127.0.0.1", r));
  try {
    const url = `http://127.0.0.1:${evil.server.address().port}/${encodeURIComponent(evil.token)}`;
    const html = await (await fetch(url)).text();
    assert.equal(html.match(/<\/script>/g).length, 1);
    assert.ok(html.includes("\u003c/script>"));
  } finally {
    evil.server.closeAllConnections();
    await new Promise((r) => evil.server.close(r));
  }
});

test("trạng thái confirming có trong state và trang", async () => {
  page.setStatus("confirming", "Lan");
  const s = await (await fetch(`${base}/tok123/state`)).json();
  assert.equal(s.status, "confirming");
  const html = await (await fetch(`${base}/tok123`)).text();
  assert.match(html, /confirming/);
  assert.match(html, /chờ bên cung cấp/);
});

test("basePath: HTML dùng /q/<token>/..., handle phục vụ 3 đường dẫn và 404 sai token, giữ header", async () => {
  const q = createQrPage({ tenant: "t", token: "tok123", basePath: "/q" });
  const srv = http.createServer((req, res) => q.handle(req, res, req.url.split("?")[0].replace(/^\/q/, "")));
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const b = `http://127.0.0.1:${srv.address().port}/q`;
  try {
    q.setQr(Buffer.from("png"), 1);
    const html = await (await fetch(`${b}/tok123`)).text();
    assert.ok(html.includes("/q/tok123/state"));
    assert.ok(html.includes("/q/tok123/qr.png"));
    for (const p of ["/tok123", "/tok123/qr.png?n=1", "/tok123/state"]) {
      const res = await fetch(b + p);
      assert.equal(res.status, 200, p);
      assert.equal(res.headers.get("cache-control"), "no-store", p);
      assert.equal(res.headers.get("referrer-policy"), "no-referrer", p);
      assert.ok(res.headers.get("content-security-policy"), p);
      await res.arrayBuffer();
    }
    for (const p of ["/tok124", "/tok124/state", "/wrong/qr.png"]) {
      const res = await fetch(b + p);
      assert.equal(res.status, 404, p);
      assert.equal(await res.text(), "");
      assert.equal(res.headers.get("referrer-policy"), "no-referrer", p);
    }
  } finally {
    srv.closeAllConnections();
    await new Promise((r) => srv.close(r));
  }
});

test("script: /state trả 404 (link hết hạn) → báo hết hạn và ngừng poll", async () => {
  const html = await (await fetch(`${base}/tok123`)).text();
  const code = /<script>([\s\S]*)<\/script>/.exec(html)[1];
  const els = { status: { textContent: "" }, qr: { src: "" } };
  let tick = null, cleared = null;
  const run = (status) => {
    tick = null;
    vm.runInNewContext(code, {
      document: { getElementById: (id) => els[id] },
      fetch: async (url) => ({ status, json: async () => (status === 200 ? { status: "scanned", detail: "", attempt: 0 } : assert.fail("json on 404")) }),
      setInterval: (fn) => { tick = fn; return 42; },
      clearInterval: (id) => { cleared = id; },
    });
  };
  run(200);
  await tick();
  assert.equal(els.status.textContent, "Đã quét. Hãy xác nhận trên điện thoại.");
  assert.equal(cleared, null);
  run(404);
  await tick();
  assert.equal(els.status.textContent, "Link đã hết hạn. Hãy xin link mới.");
  assert.equal(cleared, 42);
  // the 404 the script relies on: an unknown or expired token's /state
  assert.equal((await fetch(`${base}/tok124/state`)).status, 404);
});
