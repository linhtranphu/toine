import readline from "node:readline";

// Resolves false (never hangs) when the input closes or timeoutMs passes without an answer.
export function askYesNo(question, { input, output, timeoutMs }) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input, output });
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      rl.close();
      resolve(v);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    rl.on("close", () => finish(false));
    rl.question(question, (a) => finish(a.trim().toLowerCase() === "y"));
  });
}

// The display name is chosen by whoever scans the QR: strip control chars (ANSI/OSC, newlines) before printing.
export function sanitizeName(name) {
  const s = String(name ?? "").replace(/[\x00-\x1f\x7f-\x9f]/g, "").slice(0, 80);
  return s === "" ? "(không có tên)" : s;
}
