process.umask(0o077);

// Exit codes: 0 graceful stop, 1 transient (pm2 restarts), 2 needs a human (pm2 --stop-exit-codes 2).
import { Zalo } from "zca-js";
import { loadConfig } from "./config.js";
import { createNotifier } from "./notify.js";
import { openStore } from "./store.js";
import { loadCredentials, isAuthError } from "./session.js";
import { describeError } from "./describe-error.js";
import { startBot } from "./bot.js";

let config;
try {
  config = loadConfig(process.argv[2]);
} catch (e) {
  console.error(describeError(e));
  process.exit(2);
}
const notify = createNotifier({ tenant: config.name, url: config.healthcheckUrl, statusPath: config.statusPath });

let store = null;
let bot = null;
let earlyDying = false;

// before the bot exists there is no cookie to save yet
async function earlyDie(code, text) {
  if (earlyDying) return;
  earlyDying = true;
  let timer;
  try {
    await Promise.race([notify(text), new Promise((r) => { timer = setTimeout(r, 10_000); })]);
  } catch { /* exit regardless */ }
  clearTimeout(timer);
  try { store?.close(); } catch { /* exit regardless */ }
  process.exit(code);
}
const die = (code, text) => (bot ? bot.die(code, text) : earlyDie(code, text));

process.on("uncaughtException", (e) => die(1, "lỗi không lường trước: " + describeError(e)));
process.on("unhandledRejection", (e) => die(1, "lỗi không lường trước: " + describeError(e)));
// SIGTERM during die: stop() is a no-op (already stopped) and we exit 0 at once, possibly before die's notify is sent.
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    try { if (bot) bot.stop(); else store?.close(); } catch { /* exit regardless */ }
    process.exit(0);
  });
}

try {
  store = openStore(config.dbPath);
} catch (e) {
  await earlyDie(2, "không mở được cơ sở dữ liệu: " + describeError(e));
}

let creds;
try {
  creds = loadCredentials(config.credentialsPath);
} catch {
  await die(2, "cần login lại: file phiên hỏng");
}
if (creds === null) await die(2, "cần login lại: chưa có phiên");

let api;
const LOGIN_HUNG = Symbol("login hung");
let loginTimer;
try {
  // logging off: zca-js logs raw error objects, which can carry request context with the cookie
  api = await Promise.race([
    new Zalo({ selfListen: true, checkUpdate: false, logging: false }).login(creds),
    new Promise((r) => { loginTimer = setTimeout(() => r(LOGIN_HUNG), 120_000); }), // the library sets no request timeout
  ]);
} catch (e) {
  if (isAuthError(e)) await die(2, "cần login lại: phiên bị từ chối (" + describeError(e) + ")");
  else await die(1, "không kết nối được Zalo: " + describeError(e));
} finally {
  clearTimeout(loginTimer);
}
if (api === LOGIN_HUNG) await die(1, "không kết nối được Zalo: đăng nhập treo");

bot = startBot({ api, store, notify, config, creds, exit: (code) => process.exit(code) });
console.log(`[run] ${config.name}: đã đăng nhập, đang lắng nghe`);
