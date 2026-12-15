// Settings the operator tunes on the admin page ("Cấu hình"): one JSON file per bot, and a general one in DATA_DIR that
// supplies whatever a bot's own file leaves out.
// Written by the admin page, read by each bot at every message (no restart needed).
import fs from "node:fs";

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/; // no leading "-": claude would read it as an option

// [key, default, label, minimum, maximum]; a text default marks a model name
export const SETTINGS = [
  ["ASK_CONTEXT_CHARS", 150000, "Số ký tự tin nhắn tối đa gửi kèm một câu hỏi", 1000, 2000000],
  ["ASK_RAW_DAYS", 3, "Số ngày tin nhắn được giữ nguyên văn (cũ hơn thì gộp vào ghi nhớ)", 1, 365],
  ["ASK_WAITING", 3, "Số câu hỏi được chờ sau câu đang trả lời", 0, 20],
  ["ASK_MAX_AGE_MIN", 5, "Câu hỏi cũ hơn số phút này không được trả lời", 1, 60],
  ["DM_MAX_GROUPS", 30, "Số group tối đa một câu hỏi qua tin nhắn riêng đọc", 1, 200],
  ["DM_LIST_TIMEOUT_SEC", 120, "Thời hạn lấy danh sách group từ Zalo (giây)", 1, 600],
  ["CLAUDE_TIMEOUT_SEC", 120, "Thời hạn một lần gọi Claude (giây)", 1, 600],
  ["CLAUDE_CODE_MODEL", "sonnet", "Model khi bot dùng token Claude Code"],
  ["ANTHROPIC_MODEL", "claude-haiku-5-5", "Model khi bot dùng API key"],
];
const fits = ([, def, , min, max], v) => (typeof def === "string" ? typeof v === "string" && MODEL_RE.test(v) : Number.isInteger(v) && v >= min && v <= max);

// What one file holds: only the settings saved there with a value that fits (none for a missing or broken file). Never throws.
export function savedSettings(file) {
  let saved;
  try { saved = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* none */ }
  return Object.fromEntries(SETTINGS.filter((s) => saved && Object.hasOwn(saved, s[0]) && fits(s, saved[s[0]])).map((s) => [s[0], saved[s[0]]]));
}

// Every setting: from the first of the files that has it (the bot's own, then the general one), else the default.
export function readSettings(...files) {
  return Object.assign(Object.fromEntries(SETTINGS.map((s) => [s[0], s[1]])), ...files.reverse().map(savedSettings));
}

// get(key): the text typed for that setting; empty means not set here. Throws "sai" when a value does not fit, and saves nothing.
export function writeSettings(file, get) {
  const out = {};
  for (const s of SETTINGS) {
    const text = String(get(s[0]) ?? "").trim();
    if (!text) continue;
    const v = typeof s[1] === "string" ? text : /^\d{1,9}$/.test(text) ? Number(text) : NaN;
    if (!fits(s, v)) throw new Error("sai");
    out[s[0]] = v;
  }
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(out, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}
