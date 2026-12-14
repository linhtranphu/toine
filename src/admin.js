process.umask(0o077);

// Exit codes: 0 graceful stop, 1 transient (pm2 restarts), 2 needs a human (bad settings, bad input).
import readline from "node:readline";
import { Writable } from "node:stream";
import { Zalo } from "zca-js";
import { loadConfig } from "./config.js";
import { qrLogin } from "./qr-login.js";
import { hashPassword, USER_RE, DEFAULT_USER } from "./admin-auth.js";
import { readEnvFile, updateEnvFile } from "./env-file.js";
import { parseAdminArgs, loadAdminSettings, buildAdmin, adminEnvPath } from "./admin-app.js";
import { startTunnel } from "./tunnel.js";

const dataDir = process.env.DATA_DIR ?? "tenants";

// Reads one line with echo off: readline writes to a stream that drops everything while we wait for the answer.
function askHidden(question) {
  return new Promise((resolve) => {
    let muted = false;
    const output = new Writable({ write(chunk, enc, cb) { if (!muted) process.stdout.write(chunk, enc); cb(); } });
    const rl = readline.createInterface({ input: process.stdin, output, terminal: true });
    let answer = null;
    rl.on("close", () => { process.stdout.write("\n"); resolve(answer); });
    process.stdout.write(question);
    muted = true;
    rl.question("", (a) => { answer = a; rl.close(); });
  });
}

async function setPassword() {
  if (!process.stdin.isTTY) throw new Error("cần chạy trong terminal để nhập mật khẩu");
  const current = readEnvFile(adminEnvPath(dataDir)).ADMIN_USER?.trim() || DEFAULT_USER;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const typed = await new Promise((resolve) => { rl.once("close", () => resolve(null)); rl.question(`Tên đăng nhập (Enter để giữ "${current}"): `, resolve); });
  rl.close();
  if (typed === null) throw new Error("đã hủy");
  const user = typed.trim() || current;
  if (!USER_RE.test(user)) throw new Error("tên đăng nhập phải có 3-64 ký tự, chỉ gồm chữ không dấu, số và . _ @ -");
  const first = await askHidden("Mật khẩu admin (ít nhất 12 ký tự): ");
  const second = first === null ? null : await askHidden("Nhập lại mật khẩu: ");
  if (first === null || second === null) throw new Error("đã hủy");
  if (first !== second) throw new Error("hai lần nhập không khớp");
  updateEnvFile(adminEnvPath(dataDir), { ADMIN_USER: user, ADMIN_PASSWORD_HASH: hashPassword(first) });
  console.log(`đã đặt tên đăng nhập "${user}" và mật khẩu admin`);
}

let args;
try {
  args = parseAdminArgs(process.argv.slice(2));
  if (args.mode === "set-password") {
    await setPassword();
    process.exit(0);
  }
} catch (e) {
  console.error(e.message); // our own messages: no values, and describeError would cut the setup hint at 200 chars
  process.exit(2);
}

let settings;
try {
  settings = loadAdminSettings(dataDir, { local: args.local });
} catch (e) {
  console.error(e.message); // our own messages: no values, and describeError would cut the setup hint at 200 chars
  process.exit(2);
}

const startLogin = ({ tenant, page, confirm }) => {
  const config = loadConfig(tenant, dataDir);
  return qrLogin({
    zalo: new Zalo({ checkUpdate: false, logging: false }), // zca-js's logger prints raw errors that can hold the cookie
    qrPath: config.qrPath,
    credentialsPath: config.credentialsPath,
    page,
    confirm,
  });
};

const { server, sessions, alerts } = buildAdmin({ dataDir, settings, deps: { startLogin } });
await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
const { port } = server.address();
if (args.local) settings.publicUrl = `http://127.0.0.1:${port}`;
alerts?.start(); // after publicUrl is known: alerts carry the bot's login link

let tunnel = null;
let announce = null;
function shutdown(code) {
  clearTimeout(announce);
  tunnel?.stop();
  sessions.stop();
  alerts?.stop();
  server.closeAllConnections();
  server.close();
  process.exit(code);
}
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => shutdown(0));
process.on("exit", () => tunnel?.stop()); // a crash without shutdown must not leave cloudflared pointing at a dead port

if (!args.local) {
  tunnel = startTunnel({
    name: settings.tunnelName,
    port,
    onExit: (reason) => {
      console.error(`tunnel dừng: ${reason}`);
      shutdown(1);
    },
  });
}
const announceUrl = () => console.log(`Trang admin: ${settings.publicUrl}/admin`);
if (args.local) announceUrl();
else announce = setTimeout(announceUrl, 1000).unref(); // onExit (e.g. cloudflared missing) exits first, so a dead tunnel is never announced
