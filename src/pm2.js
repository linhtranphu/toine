import child_process from "node:child_process";

const NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/; // no leading "-": pm2 would read it as an option
const RESERVED = new Set(["all", "admin"]); // pm2 keyword, and the admin process itself

// Restarts the bot under pm2, or starts it the first time. Never rejects.
// pm2's output is discarded: it is neither logged nor shown.
export function restartBot({ name, runScript, spawn = child_process.spawn, timeoutMs = 30000 }) {
  if (typeof name !== "string" || !NAME_RE.test(name) || RESERVED.has(name.toLowerCase())) {
    return Promise.resolve({ ok: false, reason: "FAILED" });
  }
  return new Promise((resolve) => {
    let child = null, done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try { child?.kill("SIGKILL"); } catch {}
      finish({ ok: false, reason: "TIMEOUT" });
    }, timeoutMs);

    // exit code, or "ENOENT" when pm2 is not installed, or null for any other failure
    const run = (args) => new Promise((r) => {
      try {
        child = spawn("pm2", args, { shell: false, stdio: "ignore" }); // inherits env: the bot needs DATA_DIR, pm2 needs HOME
      } catch (e) {
        return r(e?.code === "ENOENT" ? "ENOENT" : null);
      }
      child.on("error", (e) => r(e?.code === "ENOENT" ? "ENOENT" : null));
      child.on("close", (code) => r(code));
    });

    (async () => {
      let code = await run(["restart", name]);
      if (done) return;
      if (code === "ENOENT") return finish({ ok: false, reason: "NOT_INSTALLED" });
      if (code === 0) return finish({ ok: true, started: false });
      // not under pm2 yet: same command as the README
      code = await run(["start", runScript, "--name", name, "--exp-backoff-restart-delay=5000", "--stop-exit-codes", "2", "--", name]);
      if (done) return;
      if (code === "ENOENT") return finish({ ok: false, reason: "NOT_INSTALLED" });
      if (code !== 0) return finish({ ok: false, reason: "FAILED" });
      if ((await run(["save"])) !== 0 && !done) console.error("pm2 save thất bại");
      finish({ ok: true, started: true });
    })();
  });
}
