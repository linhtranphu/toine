import fs from "node:fs";
import { parseEnv } from "node:util";

const KEY_RE = /^[A-Z][A-Z0-9_]*$/;
// No whitespace, quotes, backslash, # or newline: a value can never start a new line or be re-parsed differently.
const VALUE_RE = /^[A-Za-z0-9_\-.:/?&=%+~@$,;!*()]+$/;

function readText(path) {
  try {
    return fs.readFileSync(path, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return "";
    throw new Error(`Không đọc được file cấu hình: ${path} (${e.code})`);
  }
}

export function readEnvFile(path) {
  return parseEnv(readText(path));
}

// Error messages name the key only, never the value (these files hold tokens).
export function updateEnvFile(path, changes) {
  for (const [k, v] of Object.entries(changes)) {
    if (!KEY_RE.test(k) || (v !== null && !(typeof v === "string" && VALUE_RE.test(v)))) {
      throw new Error(`giá trị không hợp lệ cho ${k}`);
    }
  }
  const lines = readText(path).split("\n");
  if (lines.at(-1) === "") lines.pop();
  const done = new Set();
  const out = [];
  for (const line of lines) {
    const key = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1];
    if (key === undefined || !Object.hasOwn(changes, key)) { out.push(line); continue; }
    // First occurrence is replaced in place, later duplicates are dropped.
    if (changes[key] !== null && !done.has(key)) out.push(`${key}=${changes[key]}`);
    done.add(key);
  }
  for (const [k, v] of Object.entries(changes)) if (v !== null && !done.has(k)) out.push(`${k}=${v}`);
  const tmp = `${path}.tmp`;
  fs.writeFileSync(tmp, out.length ? out.join("\n") + "\n" : "", { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, path);
}
