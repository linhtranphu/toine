import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

const REQUIRED = ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "HEALTHCHECK_URL"];

export function loadConfig(tenantName, dataDir = process.env.DATA_DIR ?? "tenants") {
  if (typeof tenantName !== "string" || !/^[a-z0-9_-]+$/i.test(tenantName))
    throw new Error(`tên đối tác không hợp lệ: ${JSON.stringify(tenantName)}`);
  const dir = path.join(dataDir, tenantName);
  const envPath = path.join(dir, ".env");
  if (!fs.existsSync(envPath)) throw new Error(`không tìm thấy cấu hình: ${envPath}`);
  const env = parseEnv(fs.readFileSync(envPath, "utf8"));
  for (const key of REQUIRED)
    if (!env[key]?.trim()) throw new Error(`thiếu biến bắt buộc ${key} trong ${envPath}`);
  const telegramChatIds = env.TELEGRAM_CHAT_ID.split(",").map((s) => s.trim()).filter(Boolean);
  if (!telegramChatIds.length) throw new Error(`thiếu biến bắt buộc TELEGRAM_CHAT_ID trong ${envPath}`);
  return {
    name: tenantName,
    dir,
    dbPath: path.join(dir, "messages.sqlite"),
    credentialsPath: path.join(dir, "credentials.json"),
    qrPath: path.join(dir, "qr.png"),
    backupDir: path.join(dir, "backups"),
    telegramToken: env.TELEGRAM_BOT_TOKEN.trim(),
    telegramChatIds,
    healthcheckUrl: env.HEALTHCHECK_URL.trim(),
  };
}
