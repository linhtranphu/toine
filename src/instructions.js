// The operator's instructions for answering questions: one text file per bot, one general file in DATA_DIR for bots without their own.
// Written by the admin page, read by each bot at every question (no restart needed).
import fs from "node:fs";

export const MAX_INSTRUCTIONS = 4000;

// The saved text, or null when there is none (missing, empty, unreadable).
export function readInstructions(file) {
  try {
    return fs.readFileSync(file, "utf8").trim().slice(0, MAX_INSTRUCTIONS) || null;
  } catch {
    return null;
  }
}

// Empty text removes the file. Throws "quá dài" beyond MAX_INSTRUCTIONS.
export function writeInstructions(file, text) {
  const clean = String(text).replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n\t]/gu, "").trim();
  if (clean.length > MAX_INSTRUCTIONS) throw new Error("quá dài");
  if (!clean) return fs.rmSync(file, { force: true });
  fs.writeFileSync(`${file}.tmp`, clean + "\n", { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}
