import fs from "node:fs";
import { LoginQRCallbackEventType as E } from "zca-js";
import { saveCredentials } from "./session.js";
import { describeError } from "./describe-error.js";
import { sanitizeName } from "./prompt.js";

// One QR login, shared by the CLI and the admin server. zalo: anything with loginQR(options, callback).
export async function qrLogin({ zalo, qrPath, credentialsPath, page, confirm, maxAttempts = 10 }) {
  let attempts = 0, displayName = "", info = null, exhausted = false;
  const retryOrStop = (event) => {
    if (attempts < maxAttempts) return event.actions.retry();
    exhausted = true;
    page.setStatus("exhausted");
    event.actions.abort();
  };
  try {
    const api = await zalo.loginQR({ qrPath }, (event) => {
      switch (event.type) {
        case E.QRCodeGenerated:
          attempts++;
          page.setQr(Buffer.from(event.data.image, "base64"), attempts);
          page.setStatus("waiting");
          break;
        case E.QRCodeScanned:
          displayName = sanitizeName(event.data.display_name);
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
    if (exhausted) return "exhausted";
    if (info) {
      page.setStatus("confirming", displayName);
      let uid = null; // the account's Zalo id: what a fixed login link is pinned to
      try { uid = String(api.getOwnId()); } catch { /* confirm decides without it */ }
      const answer = await confirm(displayName, uid);
      if (answer === "wrong-account") {
        page.setStatus("wrong-account", displayName);
        return "declined";
      }
      if (answer) {
        saveCredentials(credentialsPath, info);
        page.setStatus("done");
        return "saved";
      }
    }
    page.setStatus("declined");
    return "declined";
  } catch (e) {
    console.error(describeError(e));
    if (exhausted) return "exhausted";
    page.setStatus("declined");
    return "error";
  } finally {
    try { fs.rmSync(qrPath, { force: true }); } catch (e) { console.error(describeError(e)); } // must not replace the result
  }
}
