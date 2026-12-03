import fs from "node:fs";

const isNonEmptyString = (v) => typeof v === "string" && v !== "";

// Error messages carry the path only, never the file contents (it holds the login cookie).
export function loadCredentials(path) {
  let text;
  try {
    text = fs.readFileSync(path, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw new Error(`Không đọc được file phiên đăng nhập: ${path} (${e.code})`);
  }
  let c;
  try {
    c = JSON.parse(text);
  } catch {
    throw new Error(`File phiên đăng nhập không phải JSON hợp lệ: ${path}`);
  }
  const bad = [];
  if (!c || typeof c !== "object") bad.push("cookie", "imei", "userAgent");
  else {
    if (!c.cookie || typeof c.cookie !== "object") bad.push("cookie");
    if (!isNonEmptyString(c.imei)) bad.push("imei");
    if (!isNonEmptyString(c.userAgent)) bad.push("userAgent");
  }
  if (bad.length) throw new Error(`File phiên đăng nhập thiếu hoặc sai trường ${bad.join(", ")}: ${path}`);
  return { cookie: c.cookie, imei: c.imei, userAgent: c.userAgent };
}

export function saveCredentials(path, { cookie, imei, userAgent }) {
  const tmp = `${path}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ cookie, imei, userAgent }));
  fs.renameSync(tmp, path);
}

const NET_CODES = new Set(["ECONNRESET", "ENOTFOUND", "ETIMEDOUT", "EAI_AGAIN"]);

// Only Zalo's own API error means the session is rejected; a network failure (even wrapped) is not.
export function isAuthError(err) {
  if (!(err instanceof Error) || err.name !== "ZaloApiError") return false;
  return !NET_CODES.has(err.code) && !NET_CODES.has(err.cause?.code);
}
