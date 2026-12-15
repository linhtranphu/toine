// Internet-facing admin page (behind a Cloudflare tunnel). Every request is hostile: nothing from a request is reflected except through fixed message codes.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { isTenantName } from "./config.js";
import { listTenants, addTenant, setClaudeCredential, removeTenant, pinAccount, rotateLoginToken, newAlertCode, setAlertOff } from "./tenants.js";
import { credentialKind } from "./claude.js";
import { isPm2SafeName } from "./pm2.js";
import { describeError } from "./describe-error.js";
import { readAccess, saveDefault, saveGroup, readMemos, clearMemos } from "./access-db.js";
import { STALE_MS } from "./alerts.js";
import { ZALO_TOKEN_RE } from "./zalo-bot.js";
import { readInstructions, writeInstructions, MAX_INSTRUCTIONS } from "./instructions.js";
import { SETTINGS, SETTING_HELP, readSettings, savedSettings, writeSettings } from "./settings.js";
import { DEFAULT_INSTRUCTIONS } from "./ask.js";
import { parseTimes } from "./remind.js";

const MAX_BODY = 8 * 1024;
const MAX_WEBHOOK_BODY = 64 * 1024;
const MAX_ACCESS_BODY = 64 * 1024; // the permission forms carry one field per ticked member
const REASONS = ["máy chưa cài Claude Code", "quá 60 giây", "token bị từ chối", "key bị từ chối", "không kết nối được tới Claude API"];
const MESSAGES = {
  "bad-login": "Sai tên đăng nhập hoặc mật khẩu.",
  locked: "Đăng nhập sai quá nhiều lần. Hãy thử lại sau 15 phút.",
  added: "Đã thêm bot.",
  "add-failed": "Không thêm được bot. Tên chỉ gồm chữ, số, - và _ (tối đa 64 ký tự), không bắt đầu bằng -, không toàn số, không phải all/admin/default, chưa có bot trùng tên.",
  "bad-prefix": "Không nhận ra thông tin Claude: token Pro bắt đầu bằng sk-ant-oat, API key bắt đầu bằng sk-ant-api.",
  ...Object.fromEntries(REASONS.map((r, i) => [`check-failed-${i}`, `Kiểm tra thất bại: ${r}`])),
  "check-failed": "Kiểm tra thất bại.",
  "check-busy": "Đang kiểm tra một thông tin khác, thử lại sau",
  "claude-saved": "Đã lưu thông tin Claude.",
  "claude-save-failed": "Không lưu được thông tin Claude.",
  "qr-created": "Đã tạo link QR.",
  "qr-busy": "Bot này đang có một lần đăng nhập chưa xong.",
  "qr-failed": "Không tạo được link QR. Xem log của máy chủ.",
  confirmed: "Đã xác nhận — xem cột đăng nhập QR để biết kết quả.",
  cancelled: "Đã hủy đăng nhập.",
  "nothing-to-confirm": "Không có đăng nhập nào đang chờ xác nhận.",
  restarted: "Đã khởi động lại bot.",
  started: "Đã khởi động bot lần đầu dưới pm2.",
  "restart-no-session": "Bot này chưa có phiên Zalo. Hãy tạo link QR và lưu phiên trước.",
  "restart-bad-name": "Tên bot này không dùng được với pm2 (trùng từ khóa của pm2, toàn số, hoặc bắt đầu bằng -). Hãy tạo bot với tên khác.",
  "restart-busy": "Đang khởi động một bot khác, thử lại sau.",
  "restart-NOT_INSTALLED": "Máy chưa cài pm2 (npm install -g pm2).",
  "restart-TIMEOUT": "pm2 không trả lời sau 30 giây.",
  "restart-FAILED": "Không khởi động được bot. Xem pm2 logs của bot đó.",
  deleted: "Đã xóa bot. Dữ liệu của nó còn trong thư mục .deleted-… trên máy chủ.",
  "delete-mismatch": "Chưa xóa: tên gõ vào ô xác nhận không khớp tên bot.",
  "delete-busy": "Chưa xóa: bot này đang có một lần đăng nhập QR chưa xong.",
  "delete-failed": "Không xóa được bot. Xem log của máy chủ.",
  "link-rotated": "Đã đổi link cố định. Link cũ không còn dùng được.",
  "link-failed": "Không đổi được link cố định.",
  "alert-code": "Đã tạo mã cảnh báo — xem mục Cảnh báo Zalo của bot.",
  "alert-code-failed": "Không tạo được mã cảnh báo.",
  "alert-off": "Đã tắt cảnh báo Zalo cho bot này.",
  "alert-on": "Đã bật cảnh báo Zalo cho bot này.",
  "alert-toggle-failed": "Không đổi được cảnh báo.",
  "zalobot-saved": "Đã lưu token bot Zalo. Cảnh báo đã bật: bấm \"Tạo mã cảnh báo\" ở từng bot để đăng ký người nhận.",
  "zalobot-failed": "Không lưu được token bot Zalo. Token chỉ gồm chữ, số và các dấu : . _ -",
  "zalobot-rejected": "Zalo không nhận token này (sai, hoặc đã bị reset). Token chưa được lưu.",
  "zalobot-network": "Không kết nối được tới Zalo để kiểm tra token. Token chưa được lưu, hãy thử lại.",
  "instructions-saved": "Đã lưu chỉ dẫn. Bot dùng chỉ dẫn mới từ câu hỏi kế tiếp.",
  "settings-saved": "Đã lưu cấu hình. Có hiệu lực từ tin nhắn kế tiếp.",
  "settings-failed": "Không lưu được cấu hình: có giá trị nằm ngoài khoảng cho phép.",
  "instructions-failed": "Không lưu được chỉ dẫn (tối đa 4000 ký tự).",
  "memo-cleared": "Đã xóa ghi nhớ. Ở câu hỏi kế tiếp trong group đó, bot đọc lại tin gốc (150.000 ký tự mới nhất).",
  "memo-failed": "Không xóa được ghi nhớ (bot chưa có dữ liệu, hoặc chưa khởi động lại sau khi cập nhật).",
  "access-saved": "Đã lưu quyền hỏi.",
  "access-failed": "Không lưu được quyền hỏi.",
  "times-invalid": "Giờ nhắc không hợp lệ: ghi dạng 8:30, 17:00, tối đa 6 mốc. Chưa lưu gì.",
};
const LOGIN_ACTIVE = ["pending", "running", "confirming"];
const PUBLIC_LOGINS_PER_HOUR = 6;
const STATE_TEXT = {
  pending: "Chờ mở link",
  running: "Đang đăng nhập",
  confirming: "Chờ xác nhận tài khoản",
  saved: "Đã lưu phiên",
  declined: "Đã hủy",
  exhausted: "Hết số lần thử",
  error: "Lỗi",
};

const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'";
// addTenant / sessions.create errors that are expected outcomes, not faults: shown to the admin, not logged.
const ADD_INVALID = ["tên không hợp lệ", "đã có đối tác này"];
const BUSY = "đang có một lần đăng nhập cho đối tác này";
// same-origin, not no-referrer: under no-referrer browsers send `Origin: null` on form POSTs and every form is refused.
// /q/* responses use no-referrer (the token is in the URL): qr-page.js sets its own headers, NO_REFERRER covers our 404.
const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", "Content-Security-Policy": CSP };
const NO_REFERRER = { "Referrer-Policy": "no-referrer" };
const HTML = { "Content-Type": "text/html; charset=utf-8" };
const COOKIE = "HttpOnly; Secure; SameSite=Strict; Path=/admin";

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const time = (d) => (d ? d.toISOString().slice(0, 16).replace("T", " ") + " UTC" : "không rõ");

const send = (res, code, extra = {}, body = "") => {
  res.writeHead(code, { ...HEADERS, ...extra });
  res.end(body);
};
// msg is always one of the fixed codes above.
const redirect = (res, msg, extra = {}) => send(res, 303, { Location: msg ? `/admin?msg=${msg}` : "/admin", ...extra });

const sidOf = (req) => {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === "sid") return part.slice(i + 1).trim();
  }
  return null;
};

// Streams the body, stopping at limit: resolves the text, or null when too large.
const readBody = (req, limit) => new Promise((resolve, reject) => {
  const chunks = [];
  let size = 0;
  const onData = (c) => {
    size += c.length;
    if (size <= limit) return chunks.push(c);
    req.off("data", onData);
    req.pause();
    resolve(null);
  };
  req.on("data", onData);
  req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  req.on("error", reject);
});

// URLSearchParams, or an HTTP status for a refused body.
async function readForm(req, limit = MAX_BODY) {
  const type = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/x-www-form-urlencoded") return 415;
  if (Number(req.headers["content-length"]) > limit) return 413;
  const body = await readBody(req, limit);
  if (body === null) return 413;
  try { decodeURIComponent(body.replace(/\+/g, " ")); } catch { return 400; } // URLSearchParams would accept it silently
  return new URLSearchParams(body);
}

// Inline only: the CSP allows no external stylesheet or font.
const STYLE = `:root{--bg:#f6f7f9;--card:#fff;--text:#1f2328;--muted:#656d76;--border:#d8dee4;--accent:#0969da;--on-accent:#fff;--ok:#1a7f37;--ok-bg:#dafbe1;--err:#cf222e;--err-bg:#ffebe9}
@media (prefers-color-scheme:dark){:root{--bg:#0d1117;--card:#161b22;--text:#e6edf3;--muted:#8d96a0;--border:#30363d;--accent:#2f81f7;--ok:#3fb950;--ok-bg:#12261e;--err:#f85149;--err-bg:#2d1214}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{background:var(--card);border-bottom:1px solid var(--border)}
.bar,main{max-width:1080px;margin:auto;padding:10px 16px}
.bar{display:flex;align-items:center;gap:4px 16px;flex-wrap:wrap}
.brand{font-weight:600;font-size:16px;margin-right:auto}
.bar nav{display:flex;gap:4px}
.bar nav a{padding:6px 10px;border-radius:6px;color:var(--text)}
.bar nav a[aria-current]{background:var(--bg);font-weight:600}
main{padding-top:24px;padding-bottom:32px}
h1{font-size:20px;margin:0 0 16px}
h2{font-size:15px;margin:0 0 12px}
.card{background:var(--card);border:1px solid var(--border);border-radius:8px;padding:16px;margin-bottom:20px}
h3{font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);margin:0 0 8px}
.group{font-size:13px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);margin:28px 0 12px}
.bot-head{display:flex;align-items:center;justify-content:space-between;gap:8px 12px;flex-wrap:wrap;margin-bottom:12px}
.bot-head h2{margin:0;font-size:17px;overflow-wrap:anywhere}
.sections{display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:12px}
.sec{border:1px solid var(--border);border-radius:6px;padding:12px;min-width:0;overflow-wrap:anywhere}
.sec .row{margin-top:10px}
.sec a{word-break:break-all}
a.btn{display:inline-block;border:1px solid var(--border);border-radius:6px;padding:6px 12px;color:var(--text);background:var(--card);white-space:nowrap;word-break:normal}
a.btn:hover{background:var(--bg);text-decoration:none}
details.danger{margin-top:12px}
details.danger summary{cursor:pointer;color:var(--muted);padding:4px 0}
details.danger form{margin-top:8px}
.tabs{display:flex;gap:4px;overflow-x:auto;margin:0 0 20px;border-bottom:1px solid var(--border)}
.tabs a{padding:8px 12px;white-space:nowrap;color:var(--muted);border-bottom:2px solid transparent;margin-bottom:-1px}
.tabs a[aria-current]{color:var(--text);border-color:var(--accent);font-weight:600}
.back{margin:0 0 8px}
input{font:inherit;color:inherit}
input[type=password],input[type=url],input[type=text],textarea{background:var(--bg);border:1px solid var(--border);border-radius:6px;padding:6px 10px;min-width:0}
textarea{font:inherit;color:inherit;width:100%;min-height:220px;resize:vertical}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;margin:0}
input:focus-visible,button:focus-visible,a:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
button{font:inherit;cursor:pointer;border:1px solid var(--border);background:var(--card);color:var(--text);border-radius:6px;padding:6px 12px;white-space:nowrap}
button:hover{background:var(--bg)}
button.primary{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
button.primary:hover{filter:brightness(1.1)}
button.danger{color:var(--err)}
form{margin:0}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.row input{flex:1 1 180px}
.stack{display:flex;flex-direction:column;gap:12px}
.stack label{display:flex;flex-direction:column;gap:4px;font-weight:500}
.badge{display:inline-block;white-space:nowrap;padding:1px 8px;border-radius:999px;font-size:12px;font-weight:500;border:1px solid var(--border);color:var(--muted)}
.badge.ok{background:var(--ok-bg);color:var(--ok);border-color:transparent}
.badge.err{background:var(--err-bg);color:var(--err);border-color:transparent}
.notice{padding:10px 14px;border-radius:6px;margin:0 0 20px;border:1px solid}
.notice.ok{background:var(--ok-bg);color:var(--ok)}
.notice.err{background:var(--err-bg);color:var(--err)}
small,.muted{color:var(--muted)}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
.login{max-width:380px;margin:12vh auto;padding:0 16px}
.checks{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:4px 16px;margin-bottom:12px}
.checks label{display:flex;gap:8px;align-items:baseline;padding:4px 0}
label.check{display:flex;gap:8px;align-items:flex-start}
label.check input{margin-top:3px}
@media (max-width:720px){
.bar,main{padding-left:12px;padding-right:12px}
main{padding-top:16px}
input[type=password],input[type=url],input[type=text],textarea{font-size:16px;padding:9px 10px}
button,a.btn{padding:9px 14px}
.card{padding:12px;margin-bottom:14px}
.sections{grid-template-columns:1fr}
.wide{display:none}
.tabs a,.bar nav a{padding:10px 12px}
input[type=checkbox]{width:18px;height:18px;flex:none}
.checks{grid-template-columns:1fr}
.checks label{padding:8px 0;overflow-wrap:anywhere}
.login{margin-top:6vh}
}`;

const page = (title, body) => `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>${STYLE}</style></head>
<body>
${body}
</body></html>`;

// Signed-in pages: top bar with the top-level places and the logout button. at: "bots", "general" or "settings".
const shell = (body, at = "bots") => `<header><div class="bar"><span class="brand">Toine<span class="wide"> · Quản trị bot</span></span>
<nav aria-label="Trang"><a href="/admin"${at === "bots" ? ' aria-current="page"' : ""}>Bot</a><a href="/admin/instructions"${at === "general" ? ' aria-current="page"' : ""}>Chỉ dẫn chung</a><a href="/admin/settings"${at === "settings" ? ' aria-current="page"' : ""}>Cấu hình</a></nav>
<form method="post" action="/admin/logout"><button>Đăng xuất</button></form></div></header>
<main>
${body}
</main>`;

const OK_MSGS = new Set(["added", "claude-saved", "qr-created", "confirmed", "cancelled", "restarted", "started", "deleted", "access-saved", "alert-code", "alert-off", "alert-on", "instructions-saved", "settings-saved", "memo-cleared", "zalobot-saved"]);
const notice = (msg) => (Object.hasOwn(MESSAGES, msg) ? `<p id="msg" class="notice ${OK_MSGS.has(msg) ? "ok" : "err"}" role="status">${esc(MESSAGES[msg])}</p>\n` : "");

const loginPage = (msg) => page("Đăng nhập admin", `<div class="login"><div class="card">
<h1>Toine · Quản trị bot</h1>
${notice(msg)}<form method="post" action="/admin/login" class="stack">
<label>Tên đăng nhập <input name="user" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="64" required autofocus></label>
<label>Mật khẩu <input type="password" name="password" autocomplete="current-password" required></label>
<button class="primary">Đăng nhập</button></form></div></div>`);

export function createAdminServer({ dataDir, publicUrl, auth, sessions, checkCredential, restartBot, removeBot, alertsEnabled = () => false, alertsProblem = () => null, zaloWebhook = () => null, saveZaloBotToken, claudeBin = "claude", now = Date.now }) {
  // publicUrl may be a function: with --local the port is known only after listen.
  const base = () => (typeof publicUrl === "function" ? publicUrl() : publicUrl);
  const linkBase = () => base().replace(/\/+$/, "");

  let checking = false; // one credential check at a time for the whole server
  let restarting = false; // one pm2 command at a time
  let lastOriginLog = -Infinity;
  const publicStarts = new Map(); // tenant → times its fixed link started a login in the last hour

  // Percent-decoded, validated name of an existing tenant, or null.
  const tenantFrom = (segment) => {
    let name;
    try { name = decodeURIComponent(segment); } catch { return null; }
    return isTenantName(name) && listTenants(dataDir).some((t) => t.name === name) ? name : null;
  };

  const row = (t, s) => {
    const n = esc(t.name);
    const action = (what) => `/admin/tenants/${n}/${what}`;
    const c = t.claude;
    const claude = c
      ? `<span class="badge ok">${c.kind === "pro" ? "Pro" : "API key"} …${esc(c.last4)}</span><br><small>lưu ${time(c.savedAt)}${c.expiresAt ? `, hết hạn khoảng ${time(c.expiresAt)}` : ""}</small>`
      : `<span class="badge">chưa có</span>`;
    // the text is the bot's own notification (never a message or a secret), cut to 300 chars by notify.js
    const st = t.status;
    const status = !st ? "chưa có"
      : !st.ok ? `Sự cố lúc ${time(st.at)}: ${esc(st.text)}`
      : now() - st.at.getTime() > STALE_MS ? `Không phản hồi từ ${time(st.at)}`
      : `Đang chạy (ping ${time(st.at)})`;
    // name is the recipient's Zalo display name: their own text, always escaped
    const alert = !alertsEnabled() ? "" : `<small>Nhận cảnh báo Zalo: ${t.alert.chatId ? `<b>${esc(t.alert.name || "đã đăng ký")}</b>${t.alert.off ? " (đang tắt)" : ""}${t.alert.failAt === null ? "" : `<br><b>Gửi cảnh báo thất bại${t.alert.failCode ? ` (mã ${t.alert.failCode})` : ""}</b>: ${t.alert.failCode === 429 ? "bot cảnh báo đã hết hạn mức tin trong tháng." : "Zalo chỉ cho bot nhắn người đã nhắn cho nó. Nhờ người này mở bot cảnh báo trên Zalo và nhắn một tin bất kỳ; bot sẽ gửi lại trong một phút."}`}` : "chưa có ai"}${t.alert.code ? `<br>Mã đăng ký <b>${t.alert.code}</b>: người phụ trách nhắn mã này cho bot cảnh báo trên Zalo (dùng một lần, hết hạn sau 24 giờ).` : ""}</small>`;
    const expired = (s?.state === "declined" || s?.state === "error") && !s.token && !s.displayName; // never opened
    let login = s ? esc(expired ? "Link hết hạn" : STATE_TEXT[s.state] ?? "") : "";
    if (s?.token) {
      const link = `${linkBase()}/q/${s.token}`;
      login += `<br>Link: <a href="${esc(link)}">${esc(link)}</a>`;
    }
    if (s?.state === "confirming") {
      login += `<br>Tài khoản: <b>${esc(s.displayName)}</b>
<form method="post" action="${action("confirm")}" class="row" style="margin-top:6px"><button class="primary" name="decision" value="save">Lưu phiên</button> <button class="danger" name="decision" value="cancel">Hủy</button></form>`;
    }
    if (s?.state === "saved") login += `<br><small>${s.auto ? "Bot được tự khởi động lại." : "Bấm “Khởi động lại bot” để bot dùng phiên mới."}</small>`;
    if (t.zaloUid && t.loginToken) {
      const link = `${linkBase()}/l/${t.loginToken}`;
      login += `<br><small>Link cố định (chỉ tài khoản Zalo ${esc(t.zaloUid)} quét được, không cần xác nhận):</small> <a href="${esc(link)}">${esc(link)}</a>
<form method="post" action="${action("newlink")}" class="row" style="margin-top:6px"><button>Đổi link</button></form>`;
    }
    const restart = t.hasSession && isPm2SafeName(t.name) ? `<form method="post" action="${action("restart")}"><button>Khởi động lại bot</button></form>` : "";
    const badge = !st ? ["", "Chưa chạy"] : !st.ok ? ["err", "Sự cố"] : now() - st.at.getTime() > STALE_MS ? ["err", "Không phản hồi"] : ["ok", "Đang chạy"];
    return `<section class="card" data-bot="${n}">
<div class="bot-head"><h2>${n} <span class="badge ${badge[0]}">${badge[1]}</span></h2>${restart}</div>
<div class="sections">
<div class="sec"><h3>Trạng thái</h3><div data-part="status">${status}</div></div>
<div class="sec"><h3>Phiên Zalo</h3>${t.hasSession ? `<span class="badge ok">có</span> <small>${time(t.sessionSavedAt)}</small>` : `<span class="badge">chưa</span>`}
${login ? `<div data-part="login" style="margin-top:8px">${login}</div>` : ""}
<div class="row"><form method="post" action="${action("qr")}"><button>Tạo link QR</button></form></div></div>
<div class="sec"><h3>Claude</h3>${claude}
<form method="post" action="${action("claude")}" class="row"><input type="password" name="credential" autocomplete="new-password" placeholder="sk-ant-oat… hoặc sk-ant-api…" aria-label="Token hoặc API key Claude" required> <button>${c ? "Đổi Claude" : "Lưu Claude"}</button></form></div>
${alertsEnabled() ? `<div class="sec"><h3>Cảnh báo Zalo</h3><div data-part="alert">${alert}</div>
<div class="row"><form method="post" action="${action("alertcode")}"><button>Tạo mã cảnh báo</button></form>
${t.alert.chatId ? `<form method="post" action="${action("alerttoggle")}"><input type="hidden" name="off" value="${t.alert.off ? "0" : "1"}"><button>${t.alert.off ? "Bật cảnh báo" : "Tắt cảnh báo"}</button></form>` : ""}</div></div>` : ""}
<div class="sec"><h3>Trả lời trong group</h3><span class="muted">Ai được hỏi và group nào được đọc ảnh, bot đang nhớ gì, bot trả lời theo chỉ dẫn nào.</span>
<div class="row"><a class="btn" href="${action("access")}">Quyền hỏi</a> <a class="btn" href="${action("memos")}">Ghi nhớ</a> <a class="btn" href="${action("instructions")}">Chỉ dẫn${readInstructions(path.join(dataDir, t.name, "instructions.txt")) ? " (riêng)" : ""}</a> <a class="btn" href="${action("settings")}">Cấu hình${Object.keys(savedSettings(path.join(dataDir, t.name, "settings.json"))).length ? " (riêng)" : ""}</a></div></div>
</div>
<details class="danger"><summary>Xóa bot này</summary>
<form method="post" action="${action("delete")}" class="row"><input type="text" name="confirm" placeholder="gõ tên bot để xóa" aria-label="Gõ tên bot để xóa" required autocomplete="off"> <button class="danger">Xóa bot</button></form></details>
</section>`;
  };

  const dashboard = (msg) => {
    const status = new Map(sessions.status().map((s) => [s.tenant, s]));
    const rows = listTenants(dataDir).map((t) => row(t, status.get(t.name))).join("\n");
    return page("Trang admin", shell(`<h1>Bot</h1>
${notice(msg)}${rows || `<div class="card"><p class="muted" style="margin:0">Chưa có bot nào. Thêm bot ở bên dưới.</p></div>`}
<h2 class="group">Cài đặt chung</h2>
<div class="card"><h2>Thêm bot</h2>
<form method="post" action="/admin/tenants" class="row">
<input type="text" name="name" placeholder="Tên bot" aria-label="Tên bot" required maxlength="64" pattern="[A-Za-z0-9_\\-]+" autocomplete="off">
<button class="primary">Thêm bot</button></form>
<p class="muted" style="margin:8px 0 0">Tên chỉ gồm chữ, số, - và _ (tối đa 64 ký tự).</p></div>
<div class="card"><h2>Cảnh báo qua Zalo</h2>
<p class="muted" style="margin:0 0 8px">${!alertsEnabled() ? "Chưa có token: chưa có cảnh báo nào được gửi." : alertsProblem() ? `<b>Kênh cảnh báo đang lỗi (${esc(alertsProblem())})</b>: bot không nhận được tin đăng ký và có thể không gửi được cảnh báo. Trang tự thử lại; mã 401 là token đã bị reset: dán token mới.` : "Đã có token: cảnh báo đang bật. Dán token mới để thay."} Token lấy từ OA "Zalo Bot Manager" trong Zalo (chọn "Tạo bot"). Token không bao giờ hiện lại ở đây.</p>
<form method="post" action="/admin/zalobot" class="row">
<input type="password" name="token" placeholder="Token bot Zalo" aria-label="Token bot Zalo" required maxlength="200" autocomplete="off">
<button class="primary">Lưu token</button></form></div>
<div class="card"><h2>Chỉ dẫn chung</h2>
<p class="muted" style="margin:0 0 8px">Cách trả lời áp dụng cho mọi bot; từng bot có thể bổ sung chỉ dẫn riêng.</p>
<a class="btn" href="/admin/instructions">Chỉ dẫn chung cho mọi bot</a></div>
<script>
const state = () => fetch("/admin/state", { cache: "no-store" }).then((r) => r.text());
const first = state().catch(() => null); // baseline right at load
setInterval(async () => {
  try {
    const [was, now] = [await first, await state()];
    const busy = [...document.querySelectorAll("input:not([type=hidden])")].some((i) => i === document.activeElement || i.value);
    if (was !== null && now !== was && !busy) location.replace("/admin");
  } catch {}
}, 3000);
</script>`));
  };

  // Head of a bot's page: back link, title, and the bot's three pages as tabs. n is the escaped name.
  const TABS = [["access", "Quyền hỏi"], ["memos", "Ghi nhớ"], ["instructions", "Chỉ dẫn"], ["settings", "Cấu hình"]];
  const botHead = (n, at, msg) => `<p class="back"><a href="/admin">← Danh sách bot</a></p>
<h1>${TABS.find((x) => x[0] === at)[1]} — ${n}</h1>
<nav class="tabs" aria-label="Trang của bot">${TABS.map(([k, label]) => `<a href="/admin/tenants/${n}/${k}"${k === at ? ' aria-current="page"' : ""}>${label}</a>`).join("")}</nav>
${notice(msg)}`;

  // shortcut: one page with every group and member, no pagination, and each load scans all of messages synchronously (about 3.6 s at
  // 300k rows, blocking the whole admin server meanwhile); upgrade to a members table or a sender index kept by the bot when stores grow.
  const accessPage = (name, msg) => {
    const n = esc(name);
    const data = readAccess(path.join(dataDir, name, "messages.sqlite"));
    const head = botHead(n, "access", msg);
    if (!data) return page("Quyền hỏi", shell(`${head}<div class="card"><p class="muted" style="margin:0">Bot này chưa chạy lần nào nên chưa có dữ liệu. Hãy khởi động bot rồi quay lại.</p></div>`));
    const label = (x) => esc(x.name?.trim() ? x.name : x.id); // null or blank name: the id
    const box = (p, checked) => `<label><input type="checkbox" name="user_id" value="${esc(p.id)}"${checked ? " checked" : ""}> ${label(p)} <small>(${esc(p.id)})</small></label>`;
    const list = (people) => (people.length ? `<div class="checks">\n${people.join("\n")}\n</div>` : `<p class="muted">Chưa có ai.</p>`);
    const groups = data.groups.map((g) => `<div class="card"><h2>${label(g)}</h2>
<form method="post" action="/admin/tenants/${n}/access/group"><input type="hidden" name="group_id" value="${esc(g.id)}">
${list(g.members.map((m) => box(m, m.allowed)))}
<p><label>Giờ nhắc việc mỗi ngày <small>(ví dụ 8:30, 17:00; tối đa 6 mốc; để trống là không nhắc)</small><br><input name="times" value="${esc(g.times.join(", "))}" inputmode="text" autocomplete="off"></label><br><small class="muted">Đến giờ, bot tự tổng hợp việc còn dang dở của từng thành viên và gửi vào group, mỗi người một tin có tag tên. Người có quyền hỏi cũng đặt được trong group: tag bot rồi gõ "đặt nhắc 8h30, 17h", "giờ nhắc" hoặc "tắt nhắc".</small></p>
<p><label class="check"><input type="checkbox" name="images" value="1"${g.images ? " checked" : ""}> Cho đọc ảnh trong group này: khi một người có quyền hỏi trả lời (reply) vào một ảnh và tag bot, bot gửi ảnh đó cho Claude để đọc. Ảnh không ai hỏi thì không bao giờ được đọc.</label></p>
<button class="primary">Lưu</button></form></div>`).join("\n");
    return page("Quyền hỏi", shell(`${head}<p class="muted">Một người chỉ hiện ở đây sau khi đã nhắn ít nhất một tin trong một group có bot.</p>
<div class="card"><h2>Người hỏi mặc định (được hỏi ở mọi group)</h2>
<form method="post" action="/admin/tenants/${n}/access/default">
${list(data.people.map((p) => box(p, p.isDefault)))}
<button class="primary">Lưu</button></form></div>
${groups}`));
  };

  const memoTime = new Intl.DateTimeFormat("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", dateStyle: "short", timeStyle: "short" });
  // Lists which groups have a memo, never its text: this page shows no message content.
  const memosPage = (name, msg) => {
    const n = esc(name);
    const memos = readMemos(path.join(dataDir, name, "messages.sqlite"));
    const forget = (id, label) => `<form method="post" action="/admin/tenants/${n}/forget">${id ? `<input type="hidden" name="group_id" value="${esc(id)}">` : ""}<button>${label}</button></form>`;
    const body = !memos ? `<div class="card"><p class="muted" style="margin:0">Bot này chưa có dữ liệu ghi nhớ. Hãy khởi động (lại) bot rồi quay lại.</p></div>`
      : !memos.length ? `<div class="card"><p class="muted" style="margin:0">Chưa có bản ghi nhớ nào. Bản đầu tiên của một group được tạo sau một câu hỏi trong group đó, khi tin gốc của group đã vượt 150.000 ký tự.</p></div>`
      : `${memos.map((m) => `<div class="card"><h2>${esc(m.name?.trim() ? m.name : m.id)}</h2>
<p class="muted">Đã ghi nhớ tới ${esc(memoTime.format(m.uptoTs))} · ${m.chars} ký tự</p>
${forget(m.id, "Xóa ghi nhớ của group này")}</div>`).join("\n")}
${memos.length > 1 ? `<div class="card">${forget(null, "Xóa ghi nhớ của mọi group")}</div>` : ""}`;
    return page("Ghi nhớ", shell(`${botHead(n, "memos", msg)}<p class="muted">Bot gửi tin gốc của group cho Claude ở mỗi câu hỏi. Khi phần tin chưa ghi nhớ của một group vượt 150.000 ký tự, bot tóm các tin cũ hơn 3 ngày thành một bản ghi nhớ và từ đó không gửi lại các tin ấy nữa; group ít tin thì không bị tóm tắt. Nội dung bản ghi nhớ không hiện ở đây. Nếu bot nhắc việc đã xong hoặc nhớ sai, hãy xóa bản ghi nhớ của group đó: bot đọc lại tin gốc và ghi nhớ lại từ đầu.</p>
${body}`));
  };

  // name null: the general instructions. The saved text is the operator's own; it is escaped like every other value.
  const instructionsFile = (name) => (name ? path.join(dataDir, name, "instructions.txt") : path.join(dataDir, "instructions.txt"));
  const instructionsPage = (name, msg) => {
    const general = readInstructions(instructionsFile(null));
    const inEffect = name
      ? `<div class="card"><h2>Chỉ dẫn chung ${general ? "" : "(mặc định có sẵn) "}— luôn áp dụng cho bot này</h2><pre>${esc(general ?? DEFAULT_INSTRUCTIONS)}</pre></div>`
      : `<div class="card"><h2>Mặc định có sẵn — dùng khi ô trên để trống</h2><pre>${esc(DEFAULT_INSTRUCTIONS)}</pre></div>`;
    return page("Chỉ dẫn", shell(`${name ? botHead(esc(name), "instructions", msg) : `<h1>Chỉ dẫn chung cho mọi bot</h1>\n${notice(msg)}`}<p class="muted">Chỉ dẫn cho bot biết cách trả lời khi được hỏi trong group (vai trò, giọng văn, việc cần chú ý). ${name ? "Nội dung ở đây được thêm vào sau chỉ dẫn chung: bot vẫn theo chỉ dẫn chung, chỗ nào mâu thuẫn thì chỉ dẫn chung thắng. Để trống thì bot chỉ dùng chỉ dẫn chung." : "Áp dụng cho mọi bot; chỉ dẫn riêng của từng bot chỉ bổ sung thêm."} Tin nhắn trong group không thay đổi được chỉ dẫn này. Không ghi mật khẩu hay token vào đây.</p>
<div class="card"><form method="post" action="${name ? `/admin/tenants/${esc(name)}/instructions` : "/admin/instructions"}" class="stack">
<textarea name="instructions" maxlength="${MAX_INSTRUCTIONS}" aria-label="Chỉ dẫn">${esc(readInstructions(instructionsFile(name)) ?? "")}</textarea>
<div><button class="primary">Lưu</button></div></form></div>
${inEffect}`, name ? "bots" : "general"));
  };

  // name null: the general settings, used for whatever a bot's own leave out.
  const settingsFile = (name) => (name ? path.join(dataDir, name, "settings.json") : path.join(dataDir, "settings.json"));
  const settingsPage = (name, msg) => {
    const now = savedSettings(settingsFile(name));
    const base = name ? readSettings(settingsFile(null)) : readSettings(); // what an empty box falls back to
    return page("Cấu hình", shell(`${name ? botHead(esc(name), "settings", msg) : `<h1>Cấu hình chung cho mọi bot</h1>\n${notice(msg)}`}<p class="muted">${name ? "Cấu hình riêng của bot này. Ô để trống thì bot dùng cấu hình chung (giá trị mờ trong ô)." : "Dùng cho mọi bot không có cấu hình riêng ở ô tương ứng. Ô để trống thì dùng giá trị mặc định."} Có hiệu lực từ tin nhắn kế tiếp, không cần khởi động lại.</p>
<div class="card"><form method="post" action="${name ? `/admin/tenants/${esc(name)}/settings` : "/admin/settings"}" class="stack">
${SETTINGS.map(([k, def, label, min, max]) => `<label>${label} <small class="muted">(mặc định ${def}${typeof def === "string" ? "" : `; từ ${min} đến ${max}`})</small><small class="muted" style="font-weight:400">${esc(SETTING_HELP[k])}</small><input type="text" name="${k}" value="${esc(String(now[k] ?? ""))}" placeholder="${esc(String(base[k]))}" ${typeof def === "string" ? 'maxlength="64" spellcheck="false" autocapitalize="none"' : 'inputmode="numeric" maxlength="9"'} autocomplete="off"></label>`).join("\n")}
<div><button class="primary">Lưu</button></div></form></div>`, name ? "bots" : "settings"));
  };

  async function post(req, res, p) {
    const t = /^\/admin\/tenants\/([^/]+)\/(claude|qr|confirm|restart|delete|newlink|alertcode|alerttoggle|instructions|settings|forget|access\/default|access\/group)$/.exec(p);
    if (!t && !["/admin/login", "/admin/logout", "/admin/tenants", "/admin/instructions", "/admin/settings", "/admin/zalobot"].includes(p)) return send(res, 404);
    const sid = sidOf(req);
    if (p !== "/admin/login" && !auth.check(sid)) return redirect(res);
    const name = t ? tenantFrom(t[1]) : null;
    if (t && !name) return send(res, 404);
    const isAccess = t?.[2].startsWith("access/");
    const isInstructions = p.endsWith("/instructions"); // 4000 Vietnamese characters, percent-encoded
    const form = await readForm(req, isAccess || isInstructions ? MAX_ACCESS_BODY : MAX_BODY);
    if (typeof form === "number") return send(res, form, form === 413 ? { Connection: "close" } : {});
    const field = (k) => (form.get(k) ?? "").trim();

    if (p === "/admin/login") {
      const r = auth.login(form.get("user") ?? "", form.get("password") ?? "");
      if (r.ok) return redirect(res, null, { "Set-Cookie": `sid=${r.sessionId}; ${COOKIE}; Max-Age=43200` });
      return redirect(res, r.locked ? "locked" : "bad-login");
    }
    if (p === "/admin/logout") {
      auth.logout(sid);
      return redirect(res, null, { "Set-Cookie": `sid=; ${COOKIE}; Max-Age=0` });
    }
    if (p.endsWith("/settings")) {
      let ok = true;
      try { writeSettings(settingsFile(name), (k) => form.get(k)); } catch (e) {
        if (e?.message !== "sai") console.error(describeError(e));
        ok = false;
      }
      return send(res, 303, { Location: `${name ? `/admin/tenants/${name}/settings` : "/admin/settings"}?msg=${ok ? "settings-saved" : "settings-failed"}` });
    }
    if (isInstructions) {
      let ok = true;
      try { writeInstructions(instructionsFile(name), form.get("instructions") ?? ""); } catch (e) {
        if (e?.message !== "quá dài") console.error(describeError(e));
        ok = false;
      }
      return send(res, 303, { Location: `${name ? `/admin/tenants/${name}/instructions` : "/admin/instructions"}?msg=${ok ? "instructions-saved" : "instructions-failed"}` });
    }
    if (p === "/admin/zalobot") {
      const token = field("token");
      if (!ZALO_TOKEN_RE.test(token)) return redirect(res, "zalobot-failed");
      let r;
      try { r = await saveZaloBotToken(token); } catch (e) {
        console.error(describeError(e));
        return redirect(res, "zalobot-failed");
      }
      return redirect(res, r.ok ? "zalobot-saved" : ["rejected", "network"].includes(r.reason) ? `zalobot-${r.reason}` : "zalobot-failed");
    }
    if (p === "/admin/tenants") {
      try { addTenant(dataDir, field("name")); } catch (e) {
        if (!ADD_INVALID.includes(e?.message)) console.error(describeError(e));
        return redirect(res, "add-failed");
      }
      return redirect(res, "added");
    }
    if (isAccess) {
      // ids are checked against this bot's store by access-db; nothing from the form is echoed back
      const dbPath = path.join(dataDir, name, "messages.sqlite");
      const rawTimes = String(form.get("times") ?? "").trim();
      const times = rawTimes ? parseTimes(rawTimes) : [];
      if (!times) return send(res, 303, { Location: `/admin/tenants/${name}/access?msg=times-invalid` });
      let ok;
      try {
        ok = t[2] === "access/default" ? saveDefault(dbPath, form.getAll("user_id")) : saveGroup(dbPath, form.get("group_id") ?? "", form.getAll("user_id"), form.get("images") === "1", form.has("times") ? times : undefined);
      } catch (e) {
        console.error(describeError(e));
        ok = false;
      }
      return send(res, 303, { Location: `/admin/tenants/${name}/access?msg=${ok ? "access-saved" : "access-failed"}` });
    }
    if (t[2] === "claude") {
      const value = field("credential");
      const kind = credentialKind(value);
      if (!kind) return redirect(res, "bad-prefix");
      if (checking) return redirect(res, "check-busy");
      // absolute: the check runs with a temp cwd, where a relative CLAUDE_CONFIG_DIR would land
      const configDir = path.resolve(dataDir, name, "claude");
      let r;
      checking = true;
      try {
        fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
        r = await checkCredential({ kind, value, bin: claudeBin, configDir });
      } finally {
        checking = false;
      }
      if (!r?.ok) {
        const i = REASONS.indexOf(r?.reason);
        return redirect(res, i < 0 ? "check-failed" : `check-failed-${i}`);
      }
      try { setClaudeCredential(dataDir, name, kind, value); } catch (e) {
        console.error(describeError(e));
        return redirect(res, "claude-save-failed");
      }
      return redirect(res, "claude-saved");
    }
    if (t[2] === "qr") {
      try { sessions.create(name); } catch (e) {
        if (e?.message === BUSY) return redirect(res, "qr-busy");
        console.error(describeError(e));
        return redirect(res, "qr-failed");
      }
      return redirect(res, "qr-created");
    }
    if (t[2] === "restart") {
      // the only command this page runs: fixed pm2 argument lists, the validated tenant name is the one variable
      if (!isPm2SafeName(name)) return redirect(res, "restart-bad-name"); // a directory made by hand: addTenant refuses these
      if (!listTenants(dataDir).find((x) => x.name === name)?.hasSession) return redirect(res, "restart-no-session");
      if (restarting) return redirect(res, "restart-busy");
      let r;
      restarting = true;
      try { r = await restartBot({ name }); } finally { restarting = false; }
      if (r?.ok) return redirect(res, r.started ? "started" : "restarted");
      return redirect(res, Object.hasOwn(MESSAGES, `restart-${r?.reason}`) ? `restart-${r.reason}` : "restart-FAILED");
    }
    if (t[2] === "newlink") {
      try { rotateLoginToken(dataDir, name); } catch (e) {
        console.error(describeError(e));
        return redirect(res, "link-failed");
      }
      return redirect(res, "link-rotated");
    }
    if (t[2] === "forget") {
      return send(res, 303, { Location: `/admin/tenants/${name}/memos?msg=${clearMemos(path.join(dataDir, name, "messages.sqlite"), form.get("group_id")) ? "memo-cleared" : "memo-failed"}` });
    }
    if (t[2] === "alerttoggle") {
      const off = field("off") === "1"; // the form says which state it asks for, so a stale page or a double click cannot flip it back
      try { setAlertOff(dataDir, name, off); } catch (e) {
        console.error(describeError(e));
        return redirect(res, "alert-toggle-failed");
      }
      return redirect(res, off ? "alert-off" : "alert-on");
    }
    if (t[2] === "alertcode") {
      try { newAlertCode(dataDir, name, now()); } catch (e) {
        console.error(describeError(e));
        return redirect(res, "alert-code-failed");
      }
      return redirect(res, "alert-code");
    }
    if (t[2] === "delete") {
      if (field("confirm") !== name) return redirect(res, "delete-mismatch");
      // a login that finishes later would write its session into a directory that is gone
      if (sessions.status().some((x) => x.tenant === name && LOGIN_ACTIVE.includes(x.state))) return redirect(res, "delete-busy");
      if (restarting) return redirect(res, "restart-busy");
      let r = { ok: true }; // a name pm2 cannot take was never started from this page
      if (isPm2SafeName(name)) {
        restarting = true;
        try { r = await removeBot({ name }); } finally { restarting = false; }
      }
      // without pm2 there is no process to stop; any other failure may leave the bot running: keep its directory
      if (!r?.ok && r?.reason !== "NOT_INSTALLED") return redirect(res, "delete-failed");
      try { removeTenant(dataDir, name, now()); } catch (e) {
        console.error(describeError(e));
        return redirect(res, "delete-failed");
      }
      return redirect(res, "deleted");
    }
    const decision = field("decision");
    if (decision !== "save" && decision !== "cancel") return send(res, 400);
    if (!sessions.decide(name, decision === "save")) return redirect(res, "nothing-to-confirm");
    return redirect(res, decision === "save" ? "confirmed" : "cancelled");
  }

  // Events from the Zalo Bot Platform. The caller is not a browser: no cookie, no Origin, only the secret we gave Zalo.
  async function webhook(req, res) {
    const w = zaloWebhook();
    const given = Buffer.from(String(req.headers["x-bot-api-secret-token"] ?? ""));
    // 404 like any unknown path: a stranger learns nothing about this route
    if (req.method !== "POST" || !w || given.length !== w.secret.length || !crypto.timingSafeEqual(given, Buffer.from(w.secret))) return send(res, 404);
    const body = Number(req.headers["content-length"]) > MAX_WEBHOOK_BODY ? null : await readBody(req, MAX_WEBHOOK_BODY);
    let event = null;
    try { event = JSON.parse(body); } catch { /* not an event */ }
    send(res, 200); // Zalo wants a quick 2xx; the work follows
    if (event && typeof event === "object") {
      try { await w.onUpdate(event.result ?? event); } catch (e) { console.error(`[alerts] ${describeError(e)}`); }
    }
  }

  async function handle(req, res) {
    const [p, query = ""] = (req.url ?? "").split(/\?(.*)/s);
    if (p === "/zalo/webhook") return webhook(req, res);
    const isQ = /^\/[ql](\/|$)/.test(p);
    if (isQ && req.method !== "GET") return send(res, 404, NO_REFERRER);
    if (req.method === "POST") {
      if (req.headers.origin !== new URL(base()).origin) { // before any other work
        if (now() - lastOriginLog >= 60_000) { // at most one line a minute: refused requests must not flood the log
          lastOriginLog = now();
          console.error("yêu cầu POST bị từ chối: Origin không khớp PUBLIC_URL");
        }
        return send(res, 403);
      }
      return post(req, res, p);
    }
    if (req.method !== "GET") return send(res, 404);
    if (p === "/admin") {
      const msg = new URLSearchParams(query).get("msg");
      return send(res, 200, HTML, auth.check(sidOf(req)) ? dashboard(msg) : loginPage(msg));
    }
    if (p === "/admin/state") {
      if (!auth.check(sidOf(req))) return send(res, 401);
      const body = JSON.stringify(sessions.status().map(({ token, ...s }) => s));
      return send(res, 200, { "Content-Type": "application/json" }, body);
    }
    const set = /^\/admin(?:\/tenants\/([^/]+))?\/settings$/.exec(p);
    if (set) {
      if (!auth.check(sidOf(req))) return redirect(res);
      const name = set[1] === undefined ? null : tenantFrom(set[1]);
      if (set[1] !== undefined && !name) return send(res, 404);
      return send(res, 200, HTML, settingsPage(name, new URLSearchParams(query).get("msg")));
    }
    const ins = /^\/admin(?:\/tenants\/([^/]+))?\/instructions$/.exec(p);
    if (ins) {
      if (!auth.check(sidOf(req))) return redirect(res);
      const name = ins[1] === undefined ? null : tenantFrom(ins[1]);
      if (ins[1] !== undefined && !name) return send(res, 404);
      return send(res, 200, HTML, instructionsPage(name, new URLSearchParams(query).get("msg")));
    }
    const a = /^\/admin\/tenants\/([^/]+)\/(access|memos)$/.exec(p);
    if (a) {
      if (!auth.check(sidOf(req))) return redirect(res); // before the tenant lookup: anonymous callers must not learn which bots exist
      const name = tenantFrom(a[1]);
      if (!name) return send(res, 404);
      return send(res, 200, HTML, (a[2] === "memos" ? memosPage : accessPage)(name, new URLSearchParams(query).get("msg")));
    }
    // The bot's fixed link: starts (or rejoins) a login that only the pinned Zalo account can complete, then hands over to /q.
    const l = /^\/l\/([0-9a-f]{32})$/.exec(p);
    if (l) {
      const given = Buffer.from(l[1]);
      const t = listTenants(dataDir).find((x) => x.zaloUid && x.loginToken && crypto.timingSafeEqual(Buffer.from(x.loginToken), given));
      if (!t) return send(res, 404, NO_REFERRER);
      let token = sessions.status().find((x) => x.tenant === t.name && x.token && LOGIN_ACTIVE.includes(x.state))?.token;
      if (!token) {
        // shortcut: in-memory count per bot, reset by an admin restart; move the limit to Cloudflare if links get hammered.
        const recent = (publicStarts.get(t.name) ?? []).filter((at) => now() - at < 3_600_000);
        if (recent.length >= PUBLIC_LOGINS_PER_HOUR) {
          return send(res, 429, { ...NO_REFERRER, ...HTML }, page("Đăng nhập Zalo", "<p>Link này vừa được mở quá nhiều lần. Hãy thử lại sau một giờ.</p>"));
        }
        token = sessions.create(t.name, { pinnedUid: t.zaloUid });
        publicStarts.set(t.name, [...recent, now()]);
      }
      return send(res, 302, { ...NO_REFERRER, Location: `/q/${token}` });
    }
    const q = /^\/q\/([^/]+)(\/qr\.png|\/state)?$/.exec(p);
    // only the page's own requests (/state, /qr.png) start the login: a chat link preview fetches the HTML only
    const qrPage = q && sessions.open(q[1], { start: q[2] !== undefined });
    if (qrPage) return qrPage.handle(req, res, p.slice(2));
    send(res, 404, isQ ? NO_REFERRER : {});
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      console.error(describeError(e));
      if (res.headersSent) res.destroy();
      else send(res, 500);
    });
  });
  // Unparseable requests: Node's default 400 lacks the security headers.
  const rawHeaders = Object.entries(HEADERS).map(([k, v]) => `${k}: ${v}\r\n`).join("");
  server.on("clientError", (e, socket) => {
    if (socket.writable) socket.end(`HTTP/1.1 400 Bad Request\r\n${rawHeaders}Content-Length: 0\r\nConnection: close\r\n\r\n`);
    else socket.destroy();
  });
  // These bound receiving the request only; the 60-second credential check happens after, while responding.
  // For createLoginSessions' onSaved. Never rejects.
  server.loginSaved = async ({ tenant, uid, auto }) => {
    try {
      if (uid) pinAccount(dataDir, tenant, uid); // the operator's own confirmation (re)pins; an auto login already matches
      if (!auto || !isPm2SafeName(tenant)) return;
      for (let i = 0; restarting && i < 60; i++) await new Promise((r) => setTimeout(r, 1000)); // another pm2 command is running
      if (restarting) return console.error("không tự khởi động lại được bot sau khi đăng nhập: pm2 đang bận");
      let r;
      restarting = true;
      try { r = await restartBot({ name: tenant }); } finally { restarting = false; }
      if (!r?.ok) console.error("không tự khởi động lại được bot sau khi đăng nhập");
    } catch (e) {
      console.error(describeError(e));
    }
  };
  server.headersTimeout = 15_000;
  server.requestTimeout = 15_000;
  return server;
}
