import { isPm2SafeName } from "./pm2.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isTenantName } from "./config.js";
import { readEnvFile, updateEnvFile } from "./env-file.js";

const UID_RE = /^\d{1,32}$/;
const TOKEN_RE = /^[0-9a-f]{32}$/;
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
      };
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export function addTenant(dataDir, name, healthcheckUrl) {
  // the admin page runs `pm2 restart <name>`: "-x", "all", "admin", "default" or "12" would be a flag or other processes
  if (!isTenantName(name) || !isPm2SafeName(name)) throw new Error("tên không hợp lệ");
  const badUrl = () => new Error("HEALTHCHECK_URL phải là URL https");
  if (typeof healthcheckUrl !== "string" || !healthcheckUrl.startsWith("https://")) throw badUrl();
  const dir = path.join(dataDir, name);
  if (fs.existsSync(dir)) throw new Error("đã có đối tác này");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    updateEnvFile(path.join(dir, ".env"), { HEALTHCHECK_URL: healthcheckUrl });
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e.message.startsWith("giá trị không hợp lệ") ? badUrl() : e;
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
