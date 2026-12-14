import { isPm2SafeName } from "./pm2.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isTenantName } from "./config.js";
import { readEnvFile, updateEnvFile } from "./env-file.js";

const UID_RE = /^\d{1,32}$/;
const TOKEN_RE = /^[0-9a-f]{32}$/;
const CHAT_RE = /^[\w.\-]{1,128}$/;
const CODE_RE = /^\d{8}$/;
const CODE_TTL_MS = 24 * 60 * 60 * 1000;
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

function claudeInfo(env) {
  const kind = env.CLAUDE_CODE_OAUTH_TOKEN ? "pro" : env.ANTHROPIC_API_KEY ? "api" : null;
  if (!kind) return null;
  const value = kind === "pro" ? env.CLAUDE_CODE_OAUTH_TOKEN : env.ANTHROPIC_API_KEY;
  const t = new Date(env.CLAUDE_SAVED_AT ?? NaN);
  const savedAt = Number.isNaN(t.getTime()) ? null : t;
  return {
    kind,
    last4: value.slice(-4),
    savedAt,
    expiresAt: kind === "pro" && savedAt ? new Date(savedAt.getTime() + YEAR_MS) : null,
  };
}

// The bot's latest ping as notify.js wrote it: { at: Date, ok, text }, or null when missing or malformed.
function readStatus(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, "utf8"));
    if (Number.isFinite(s?.at) && typeof s.ok === "boolean" && typeof s.text === "string") return { at: new Date(s.at), ok: s.ok, text: s.text };
  } catch { /* never ran, or caught mid-write */ }
  return null;
}

// Who gets this bot's Zalo alerts (alert.json, kept by the admin process): { chatId, name, code, codeAt, alertedAt }, each null when unset, and off (true: the operator paused this bot's alerts).
// failAt / failCode: the last alert Zalo refused (when, and Zalo's error code); null once one goes through.
function readAlert(file) {
  let a = null;
  try { a = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* none yet */ }
  const num = (x) => (Number.isFinite(x) ? x : null);
  return {
    chatId: typeof a?.chatId === "string" && CHAT_RE.test(a.chatId) ? a.chatId : null,
    name: typeof a?.name === "string" ? a.name : null,
    code: typeof a?.code === "string" && CODE_RE.test(a.code) ? a.code : null,
    codeAt: num(a?.codeAt),
    alertedAt: num(a?.alertedAt),
    off: a?.off === true,
    failAt: num(a?.failAt),
    failCode: num(a?.failCode),
  };
}

export function listTenants(dataDir) {
  let entries;
  try {
    entries = fs.readdirSync(dataDir, { withFileTypes: true });
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  return entries
    .filter((d) => d.isDirectory() && isTenantName(d.name) && fs.existsSync(path.join(dataDir, d.name, ".env")))
    .map((d) => {
      const dir = path.join(dataDir, d.name);
      const env = readEnvFile(path.join(dir, ".env"));
      let sessionSavedAt = null;
      try { sessionSavedAt = fs.statSync(path.join(dir, "credentials.json")).mtime; } catch { /* no session */ }
      return {
        name: d.name,
        hasSession: sessionSavedAt !== null,
        sessionSavedAt,
        status: readStatus(path.join(dir, "status.json")),
        claude: claudeInfo(env),
        // the fixed login link works only when both are set (see pinAccount)
        zaloUid: UID_RE.test(env.ZALO_UID ?? "") ? env.ZALO_UID : null,
        loginToken: TOKEN_RE.test(env.LOGIN_TOKEN ?? "") ? env.LOGIN_TOKEN : null,
        alert: readAlert(path.join(dir, "alert.json")),
      };
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export function addTenant(dataDir, name) {
  // the admin page runs `pm2 restart <name>`: "-x", "all", "admin", "default" or "12" would be a flag or other processes
  if (!isTenantName(name) || !isPm2SafeName(name)) throw new Error("tên không hợp lệ");
  const dir = path.join(dataDir, name);
  if (fs.existsSync(dir)) throw new Error("đã có đối tác này");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(path.join(dir, ".env"), "", { mode: 0o600 }); // the bot's start-up needs the file; the Claude credential goes here later
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

export function setClaudeCredential(dataDir, name, kind, value, now = new Date()) {
  if (!isTenantName(name) || !listTenants(dataDir).some((t) => t.name === name)) throw new Error("không có đối tác này");
  const [set, clear] = kind === "pro"
    ? ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"]
    : ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"];
  updateEnvFile(path.join(dataDir, name, ".env"), { [set]: value, [clear]: null, CLAUDE_SAVED_AT: now.toISOString() });
}

// Moves the bot's whole directory to <dataDir>/.deleted-<name>-<ms>: gone from the page (a leading "." is no tenant name),
// still on disk. Stop the bot first: it would keep writing into the moved files.
export function removeTenant(dataDir, name, now = Date.now()) {
  if (!isTenantName(name) || !listTenants(dataDir).some((t) => t.name === name)) throw new Error("không có đối tác này");
  fs.renameSync(path.join(dataDir, name), path.join(dataDir, `.deleted-${name}-${now}`));
}

const newToken = () => crypto.randomBytes(16).toString("hex");
const find = (dataDir, name) => {
  const t = isTenantName(name) ? listTenants(dataDir).find((x) => x.name === name) : null;
  if (!t) throw new Error("không có đối tác này");
  return t;
};

// Records the Zalo account the operator accepted for this bot and gives the bot its fixed login link (kept when it has one).
export function pinAccount(dataDir, name, uid) {
  const t = find(dataDir, name);
  if (typeof uid !== "string" || !UID_RE.test(uid)) throw new Error("mã tài khoản Zalo không hợp lệ");
  updateEnvFile(path.join(dataDir, name, ".env"), { ZALO_UID: uid, LOGIN_TOKEN: t.loginToken ?? newToken() });
}

// The old fixed link stops working at once.
export function rotateLoginToken(dataDir, name) {
  find(dataDir, name);
  updateEnvFile(path.join(dataDir, name, ".env"), { LOGIN_TOKEN: newToken() });
}

function patchAlert(dataDir, name, patch) {
  const file = path.join(dataDir, name, "alert.json");
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ ...find(dataDir, name).alert, ...patch }), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

// A one-time code the responsible person sends to the alert bot on Zalo; replaces any earlier code.
export function newAlertCode(dataDir, name, now = Date.now()) {
  const code = String(crypto.randomInt(10 ** 8)).padStart(8, "0");
  patchAlert(dataDir, name, { code, codeAt: now });
  return code;
}

// Makes chatId the alert recipient of the bot holding this code (used once, valid 24 hours). Returns the bot's name, or null.
export function linkAlert(dataDir, code, chatId, displayName, now = Date.now()) {
  if (typeof code !== "string" || !CODE_RE.test(code) || typeof chatId !== "string" || !CHAT_RE.test(chatId)) return null;
  const given = Buffer.from(code);
  const t = listTenants(dataDir).find((x) => x.alert.code && now - x.alert.codeAt < CODE_TTL_MS && crypto.timingSafeEqual(Buffer.from(x.alert.code), given));
  if (!t) return null;
  const name = String(displayName ?? "").replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 64);
  patchAlert(dataDir, t.name, { chatId, name, code: null, codeAt: null, alertedAt: null, failAt: null, failCode: null });
  return t.name;
}

// Pauses or resumes this bot's alerts. alertedAt is cleared so a bot still down when alerts resume is reported afresh.
export function setAlertOff(dataDir, name, off) {
  patchAlert(dataDir, name, { off: off === true, alertedAt: null, failAt: null, failCode: null });
}

// at: when the "down" alert went out, or null once the bot is back.
export function markAlerted(dataDir, name, at) {
  patchAlert(dataDir, name, { alertedAt: at, failAt: null, failCode: null });
}

// Zalo refused an alert for this bot; at null forgets the failure, so the next check sends again at once.
export function markAlertFailed(dataDir, name, code, at) {
  patchAlert(dataDir, name, at === null ? { failAt: null, failCode: null } : { failAt: at, failCode: code });
}
