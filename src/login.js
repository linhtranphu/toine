process.umask(0o077);

import fs from "node:fs";
import readline from "node:readline/promises";
import { Zalo, LoginQRCallbackEventType as E } from "zca-js";
import { loadConfig } from "./config.js";
import { saveCredentials } from "./session.js";
import { describeError } from "./describe-error.js";
import { createQrPage } from "./qr-page.js";

const MAX_ATTEMPTS = 10;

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

async function confirm(name) {
  if (!process.stdin.isTTY) return false; // no terminal to ask → never save
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(`Tài khoản vừa đăng nhập: ${name}. Lưu phiên? (y/n) `)).trim().toLowerCase() === "y";
  } finally {
    rl.close();
  }
}

async function cleanupAndExit(code) {
  await new Promise((r) => setTimeout(r, 3000)); // let the page show the final status
  page.server.closeAllConnections();
  page.server.close();
  fs.rmSync(config.qrPath, { force: true });
  process.exit(code);
}
process.on("SIGINT", () => cleanupAndExit(1));

let attempts = 0, displayName = "", info = null, exhausted = false, saved = false;
const retryOrStop = (event) => {
  if (attempts < MAX_ATTEMPTS) return event.actions.retry();
  exhausted = true;
  page.setStatus("exhausted");
  event.actions.abort();
};

try {
  await new Zalo({ checkUpdate: false }).loginQR({ qrPath: config.qrPath }, (event) => {
    switch (event.type) {
      case E.QRCodeGenerated:
        attempts++;
        page.setQr(Buffer.from(event.data.image, "base64"), attempts);
        page.setStatus("waiting");
        break;
      case E.QRCodeScanned:
        displayName = event.data.display_name;
        page.setStatus("scanned", displayName);
        break;
      case E.QRCodeExpired:
      case E.QRCodeDeclined:
        retryOrStop(event);
        break;
      case E.GotLoginInfo:
        info = event.data; // kept in memory only until the operator confirms
        break;
    }
  });
  if (info && (await confirm(displayName))) {
    saveCredentials(config.credentialsPath, info);
    saved = true;
    page.setStatus("done");
    console.log("đã login");
  } else {
    page.setStatus("declined");
    console.log("đã hủy");
  }
} catch (e) {
  console.error(describeError(e));
  if (!exhausted) page.setStatus("declined");
}
await cleanupAndExit(saved ? 0 : 1);
