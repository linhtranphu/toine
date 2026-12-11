import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

export const isTenantName = (s) => typeof s === "string" && s.length <= 64 && /^[a-z0-9_-]+$/i.test(s);

const REQUIRED = ["HEALTHCHECK_URL"];

export function loadConfig(tenantName, dataDir = process.env.DATA_DIR ?? "tenants") {
  if (!isTenantName(tenantName))
    throw new Error(`tên đối tác không hợp lệ: ${JSON.stringify(tenantName)}`);
  const dir = path.join(dataDir, tenantName);
  const envPath = path.join(dir, ".env");
  if (!fs.existsSync(envPath)) throw new Error(`không tìm thấy cấu hình: ${envPath}`);
  const env = parseEnv(fs.readFileSync(envPath, "utf8"));
  for (const key of REQUIRED)
    if (!env[key]?.trim()) throw new Error(`thiếu biến bắt buộc ${key} trong ${envPath}`);
  const healthcheckUrl = env.HEALTHCHECK_URL.trim();
  if (!healthcheckUrl.startsWith("https://")) throw new Error(`HEALTHCHECK_URL phải là URL https (trong ${envPath})`);
  return {
    name: tenantName,
    dir,
    envPath,
    claudeConfigDir: path.resolve(dir, "claude"),
    adminEnvPath: path.join(dataDir, "admin.env"),
    dbPath: path.join(dir, "messages.sqlite"),
    credentialsPath: path.join(dir, "credentials.json"),
    qrPath: path.join(dir, "qr.png"),
    backupDir: path.join(dir, "backups"),
    statusPath: path.join(dir, "status.json"),
    instructionsPath: path.join(dir, "instructions.txt"),
    defaultInstructionsPath: path.join(dataDir, "instructions.txt"),
    healthcheckUrl,
  };
}
