process.umask(0o077);

import fs from "node:fs";
import { Zalo } from "zca-js";
import { loadConfig } from "./config.js";
import { describeError } from "./describe-error.js";
import { createQrPage } from "./qr-page.js";
import { qrLogin } from "./qr-login.js";
import { askYesNo } from "./prompt.js";

let config;
try {
  config = loadConfig(process.argv[2]);
} catch (e) {
  console.error(describeError(e));
  process.exit(2);
}

const page = createQrPage({ tenant: config.name });
await new Promise((resolve, reject) => page.server.once("error", reject).listen(0, "127.0.0.1", resolve));
const { port } = page.server.address();
console.log(`Mở trang QR: http://127.0.0.1:${port}/${page.token}`);
console.log("Đưa cổng này ra HTTPS để đối tác mở được (xem README), rồi gửi đường dẫn kèm mã ngẫu nhiên cho họ.");

const confirm = (name) =>
  process.stdin.isTTY // no terminal to ask → never save
    ? askYesNo(`Tài khoản vừa đăng nhập: ${name}. Lưu phiên? (y/n) `, { input: process.stdin, output: process.stdout, timeoutMs: 5 * 60 * 1000 })
    : false;

async function cleanupAndExit(code) {
  await new Promise((r) => setTimeout(r, 3000)); // let the page show the final status
  page.server.closeAllConnections();
  page.server.close();
  fs.rmSync(config.qrPath, { force: true });
  process.exit(code);
}
process.on("SIGINT", () => cleanupAndExit(1));

const result = await qrLogin({
  zalo: new Zalo({ checkUpdate: false, logging: false }), // zca-js's logger prints raw errors that can hold the cookie
  qrPath: config.qrPath,
  credentialsPath: config.credentialsPath,
  page,
  confirm,
});
if (result === "saved") console.log("đã login");
else if (result === "declined") console.log("đã hủy");
await cleanupAndExit(result === "saved" ? 0 : 1);
