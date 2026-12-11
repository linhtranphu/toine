import http from "node:http";
import crypto from "node:crypto";

const STATUS_TEXT = {
  waiting: "Đang chờ quét mã QR bằng ứng dụng Zalo...",
  scanned: "Đã quét. Hãy xác nhận trên điện thoại.",
  done: "Đăng nhập xong. Có thể đóng trang này.",
  declined: "Đã hủy. Có thể đóng trang này.",
  "wrong-account": "Sai tài khoản Zalo: bot này chỉ nhận đúng tài khoản đã đăng ký. Mở lại link rồi quét bằng tài khoản đó.",
  exhausted: "Hết số lần thử. Hãy báo người vận hành.",
  confirming: "Đã xác nhận trên điện thoại. Đang chờ bên cung cấp dịch vụ xác nhận...",
};

const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'";

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function createQrPage({ tenant, token = crypto.randomBytes(16).toString("hex"), basePath = "" }) {
  let png = null;
  let state = { status: "waiting", detail: "", attempt: 0 };
  const tokenBuf = Buffer.from(token);
  const root = `${basePath}/${token}`;

  const statusLine = () => {
    const base = STATUS_TEXT[state.status] ?? "";
    return state.detail ? `${base} (${state.detail})` : base;
  };

  const html = () => `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Đăng nhập Zalo</title></head>
<body style="font-family:sans-serif;text-align:center">
<h2>Đăng nhập Zalo: <span id="tenant">${esc(tenant)}</span></h2>
<img id="qr" alt="Mã QR" width="256" height="256" src="${esc(root)}/qr.png?n=${state.attempt}">
<p id="status">${esc(statusLine())}</p>
<script>
const TEXT = ${JSON.stringify(STATUS_TEXT).replace(/</g, "\\u003c")};
let last = ${state.attempt};
const poll = setInterval(async () => {
  try {
    const r = await fetch(${JSON.stringify(root + "/state").replace(/</g, "\\u003c")}, { cache: "no-store" });
    if (r.status === 404) {
      clearInterval(poll);
      document.getElementById("status").textContent = "Link đã hết hạn. Hãy xin link mới.";
      return;
    }
    const s = await r.json();
    if (s.attempt !== last) { last = s.attempt; document.getElementById("qr").src = ${JSON.stringify(root + "/qr.png?n=").replace(/</g, "\\u003c")} + s.attempt; }
    document.getElementById("status").textContent = (TEXT[s.status] || "") + (s.detail ? " (" + s.detail + ")" : "");
  } catch {}
}, 2000);
</script></body></html>`;

  // path: request path without basePath and query string.
  const handle = (req, res, path) => {
    const send = (code, type, body = "") => {
      res.writeHead(code, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Content-Security-Policy": CSP, ...(body.length ? { "Content-Type": type } : {}) });
      res.end(body);
    };
    const notFound = () => send(404);
    if (req.method !== "GET") return notFound();
    const [, first = "", rest = ""] = /^\/([^/]*)(\/.*)?$/.exec(path) ?? [];
    let decoded = first;
    try { decoded = decodeURIComponent(first); } catch {}
    const firstBuf = Buffer.from(decoded);
    if (firstBuf.length !== tokenBuf.length || !crypto.timingSafeEqual(firstBuf, tokenBuf)) return notFound();
    if (rest === "") return send(200, "text/html; charset=utf-8", html());
    if (rest === "/qr.png") return png ? send(200, "image/png", png) : notFound();
    if (rest === "/state") return send(200, "application/json", JSON.stringify(state));
    notFound();
  };
  const server = http.createServer((req, res) => handle(req, res, req.url.split("?")[0]));

  return {
    server,
    handle,
    token,
    setQr(buf, attempt) { png = buf; state = { ...state, attempt }; },
    setStatus(status, detail = "") { state = { ...state, status, detail }; },
  };
}
