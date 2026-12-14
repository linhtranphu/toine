import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readEnvFile, updateEnvFile } from "./env-file.js";
import { createAuth, USER_RE, DEFAULT_USER } from "./admin-auth.js";
import { createLoginSessions } from "./login-sessions.js";
import { createAdminServer } from "./admin-server.js";
import { TUNNEL_NAME_RE } from "./tunnel.js";
import { checkCredential as realCheck } from "./claude.js";
import { createZaloBot, ZALO_TOKEN_RE } from "./zalo-bot.js";
import { createAlerts } from "./alerts.js";
import { restartBot as realRestart, removeBot as realRemove } from "./pm2.js";

const RUN_SCRIPT = fileURLToPath(new URL("./run.js", import.meta.url));

export function parseAdminArgs(argv) {
  const out = { mode: "serve", local: false };
  for (const a of argv) {
    if (a === "--set-password") out.mode = "set-password";
    else if (a === "--local") out.local = true;
    else throw new Error(`tham số không hợp lệ: ${a}`);
  }
  return out;
}

export const adminEnvPath = (dataDir) => path.join(dataDir, "admin.env");

const TUNNEL_HELP = `Thiết lập tunnel một lần (xem README, mục "Trang admin"):
  cloudflared tunnel login
  cloudflared tunnel create toine
  cloudflared tunnel route dns toine chatbot.tplinh.io.vn
rồi ghi TUNNEL_NAME và PUBLIC_URL vào file trên.`;

// With --local, publicUrl is null: the caller fills it in after listen (the port is random).
export function loadAdminSettings(dataDir, { local }) {
  const file = adminEnvPath(dataDir);
  const env = readEnvFile(file);
  const get = (k) => env[k]?.trim();
  const passwordHash = get("ADMIN_PASSWORD_HASH");
  if (!passwordHash) throw new Error(`thiếu ADMIN_PASSWORD_HASH trong ${file}. Chạy: npm run admin -- --set-password`);
  if (!/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/.test(passwordHash)) {
    throw new Error(`ADMIN_PASSWORD_HASH trong ${file} sai dạng (mọi lần đăng nhập sẽ bị báo sai mật khẩu). Đặt lại: npm run admin -- --set-password`);
  }
  // shortcut: an admin.env from before login names has none and gets "admin"; set a real one with --set-password
  const user = get("ADMIN_USER") || DEFAULT_USER;
  if (!USER_RE.test(user)) throw new Error(`ADMIN_USER trong ${file} sai dạng (3-64 ký tự: chữ không dấu, số, . _ @ -). Đặt lại: npm run admin -- --set-password`);
  const claudeBin = get("CLAUDE_BIN") || "claude";
  // optional: token of the Zalo Bot Platform bot that sends alerts; it goes into request URLs
  const zaloBotToken = get("ZALO_BOT_TOKEN") || null;
  if (zaloBotToken && !ZALO_TOKEN_RE.test(zaloBotToken)) throw new Error(`ZALO_BOT_TOKEN trong ${file} sai dạng`);
  // made by this program; anything else is replaced the next time alerts start
  const zaloWebhookSecret = /^[0-9a-f]{48}$/.test(get("ZALO_WEBHOOK_SECRET") ?? "") ? get("ZALO_WEBHOOK_SECRET") : null;
  if (local) return { user, passwordHash, publicUrl: null, tunnelName: null, claudeBin, zaloBotToken, zaloWebhookSecret };
  const tunnelName = get("TUNNEL_NAME");
  if (!tunnelName) throw new Error(`thiếu TUNNEL_NAME trong ${file}.\n${TUNNEL_HELP}`);
  if (!TUNNEL_NAME_RE.test(tunnelName)) throw new Error(`TUNNEL_NAME không hợp lệ (chỉ chữ, số, . _ -, không bắt đầu bằng - hoặc .) trong ${file}`);
  const publicUrl = get("PUBLIC_URL");
  if (!publicUrl) throw new Error(`thiếu PUBLIC_URL trong ${file}.\n${TUNNEL_HELP}`);
  if (!/^https:\/\/[^/?#\s]+$/.test(publicUrl) || !URL.canParse(publicUrl)) {
    throw new Error(`PUBLIC_URL phải bắt đầu bằng https:// và chỉ gồm tên miền, không có đường dẫn, dấu / ở cuối hay tham số (trong ${file})`);
  }
  return { user, passwordHash, publicUrl, tunnelName, claudeBin, zaloBotToken, zaloWebhookSecret };
}

// deps: { startLogin, checkCredential, restartBot, removeBot } (injected by tests; admin.js passes the real startLogin).
export function buildAdmin({ dataDir, settings, deps }) {
  const auth = createAuth({ user: settings.user, passwordHash: settings.passwordHash });
  const sessions = createLoginSessions({ startLogin: deps.startLogin, onSaved: (x) => server.loginSaved(x) });
  const server = createAdminServer({
    dataDir,
    publicUrl: () => settings.publicUrl, // read per request: --local sets it after listen
    auth,
    sessions,
    checkCredential: deps.checkCredential ?? realCheck,
    restartBot: deps.restartBot ?? (({ name }) => realRestart({ name, runScript: RUN_SCRIPT })),
    removeBot: deps.removeBot ?? realRemove,
    alertsEnabled: () => Boolean(settings.zaloBotToken),
    // A token saved on the page takes effect at once: the old watcher stops and one with the new token takes over.
    alertsProblem: () => current?.problem?.() ?? null,
    zaloWebhook: () => (current && settings.zaloWebhookSecret ? { secret: settings.zaloWebhookSecret, onUpdate: (u) => current.onUpdate(u) } : null),
    saveZaloBotToken: async (token) => {
      const checked = await (deps.createZaloBot ?? createZaloBot)({ token }).check();
      if (!checked.ok) return checked;
      const secret = newSecret(); // a new one per token: events of the bot being replaced stop being accepted
      updateEnvFile(adminEnvPath(dataDir), { ZALO_BOT_TOKEN: token, ZALO_WEBHOOK_SECRET: secret });
      settings.zaloBotToken = token;
      settings.zaloWebhookSecret = secret;
      current?.stop();
      current = makeAlerts();
      if (started) current.start();
      return checked;
    },
    claudeBin: settings.claudeBin,
  });
  const newSecret = () => crypto.randomBytes(24).toString("hex");
  const makeAlerts = () => {
    if (!settings.zaloBotToken) return null;
    if (!settings.zaloWebhookSecret) { // token written into admin.env by hand
      settings.zaloWebhookSecret = newSecret();
      updateEnvFile(adminEnvPath(dataDir), { ZALO_WEBHOOK_SECRET: settings.zaloWebhookSecret });
    }
    return (deps.createAlerts ?? createAlerts)({
      dataDir,
      bot: (deps.createZaloBot ?? createZaloBot)({ token: settings.zaloBotToken }),
      publicUrl: () => settings.publicUrl,
      // Zalo refuses localhost and private addresses: with --local the events come by long polling instead
      webhook: () => (/^https:\/\//.test(settings.publicUrl ?? "") ? { url: `${settings.publicUrl}/zalo/webhook`, secret: settings.zaloWebhookSecret } : null),
    });
  };
  let current = makeAlerts();
  let started = false;
  const alerts = { start() { started = true; current?.start(); }, stop() { started = false; current?.stop(); } };
  return { server, sessions, alerts };
}
