import fs from "node:fs";

const isNonEmptyString = (v) => typeof v === "string" && v !== "";

// Throws naming the path and the bad field names only, never the values.
function validate(c, path) {
  const bad = [];
  if (!c || typeof c !== "object") bad.push("cookie", "imei", "userAgent");
  else {
    if (!c.cookie || typeof c.cookie !== "object") bad.push("cookie");
    if (!isNonEmptyString(c.imei)) bad.push("imei");
    if (!isNonEmptyString(c.userAgent)) bad.push("userAgent");
  }
  if (bad.length) throw new Error(`File phiên đăng nhập thiếu hoặc sai trường ${bad.join(", ")}: ${path}`);
}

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
  validate(c, path);
  return { cookie: c.cookie, imei: c.imei, userAgent: c.userAgent };
}

export function saveCredentials(path, creds) {
  validate(creds, path);
  const { cookie, imei, userAgent } = creds;
  const tmp = `${path}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ cookie, imei, userAgent }), { mode: 0o600 });
  fs.renameSync(tmp, path);
}

const NET_CODES = new Set(["ECONNRESET", "ENOTFOUND", "ETIMEDOUT", "EAI_AGAIN"]);

// zca-js names its error class "ZcaApiError", not "ZaloApiError".
// shortcut: any ZcaApiError counts as a rejected session, including a transient HTTP failure at login ("Failed to fetch login info: ..."); refine once the real error of a revoked session has been observed.
export function isAuthError(err) {
  if (!(err instanceof Error) || err.name !== "ZcaApiError") return false;
  return !NET_CODES.has(err.code) && !NET_CODES.has(err.cause?.code);
}
