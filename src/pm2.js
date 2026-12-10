import child_process from "node:child_process";

const NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/; // no leading "-": pm2 would read it as an option
const RESERVED = new Set(["all", "admin", "default"]); // pm2 keyword, the admin process itself, pm2's default namespace
const MAX_LIST = 4 * 1024 * 1024;

// A name pm2 can only read as this bot's own process: `pm2 restart <x>` also accepts "all", a namespace or a numeric id.
export const isPm2SafeName = (name) =>
  typeof name === "string" && NAME_RE.test(name) && !/^\d+$/.test(name) && !RESERVED.has(name.toLowerCase());

// Names of the processes pm2 manages, or null when the output is not a pm2 list.
// jlist prints the JSON on one line, possibly after "[PM2] ..." notice lines.
function processNames(out) {
  for (const line of out.split("\n").reverse()) {
    try {
      const list = JSON.parse(line);
      if (Array.isArray(list)) return list.map((p) => p?.name);
    } catch {}
  }
  return null;
}

// One pm2 job on the process named `name`: reads the process list, then runs task({ run, has, isDone, save }).
// task returns the result, or ends with save(result). Never rejects.
// pm2's output is never logged or shown; the process list is read in memory only to look for this bot's name.
function pm2Job({ name, spawn = child_process.spawn, timeoutMs = 30000 }, task) {
  if (!isPm2SafeName(name)) return Promise.resolve({ ok: false, reason: "FAILED" });
  return new Promise((resolve) => {
    let child = null, done = false, saving = null;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      if (saving) { // only `pm2 save` is late: the job itself is done, and killing pm2 while it writes its dump could truncate it
        console.error("pm2 save thất bại");
        return finish(saving);
      }
      try { child?.kill("SIGKILL"); } catch {}
      // the pm2 daemon may still be finishing the operation after this
      finish({ ok: false, reason: "TIMEOUT" });
    }, timeoutMs);

    // { code, out }: code is the exit code, "ENOENT" when pm2 is not installed, or null for any other failure
    const run = (args, capture = false) => new Promise((r) => {
      let out = "";
      const failed = (e) => r({ code: e?.code === "ENOENT" ? "ENOENT" : null, out });
      try {
        // inherits env: the bot needs DATA_DIR, pm2 needs HOME
        child = spawn("pm2", args, { shell: false, stdio: capture ? ["ignore", "pipe", "ignore"] : "ignore" });
      } catch (e) {
        return failed(e);
      }
      if (capture) {
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (d) => { if (out.length < MAX_LIST) out += d; });
      }
      child.on("error", failed);
      child.on("close", (code) => r({ code, out }));
    });
    const save = async (result) => {
      saving = result;
      if ((await run(["save"])).code !== 0 && !done) console.error("pm2 save thất bại");
      finish(result);
    };

    (async () => {
      const list = await run(["jlist"], true);
      if (done) return;
      if (list.code === "ENOENT") return finish({ ok: false, reason: "NOT_INSTALLED" });
      const names = list.code === 0 ? processNames(list.out) : null;
      if (!names) return finish({ ok: false, reason: "FAILED" });
      const result = await task({ run, has: names.includes(name), isDone: () => done, save });
      if (result) finish(result);
    })();
  });
}

const FAILED = { ok: false, reason: "FAILED" };

// Restarts the bot under pm2, or starts it the first time.
export function restartBot({ name, runScript, spawn, timeoutMs }) {
  // Restart only a process with exactly this name, start only when there is none:
  // a blind `pm2 start` after any failed restart could run a second copy of the bot.
  return pm2Job({ name, spawn, timeoutMs }, async ({ run, has, isDone, save }) => {
    if (has) return (await run(["restart", name])).code === 0 ? { ok: true, started: false } : FAILED;
    // same command as the README
    const { code } = await run(["start", runScript, "--name", name, "--exp-backoff-restart-delay=5000", "--stop-exit-codes", "2", "--", name]);
    if (isDone()) return;
    if (code !== 0) return FAILED;
    await save({ ok: true, started: true });
  });
}

// Stops the bot and takes it off pm2's list; ok when pm2 has no process of that name.
export function removeBot({ name, spawn, timeoutMs }) {
  return pm2Job({ name, spawn, timeoutMs }, async ({ run, has, isDone, save }) => {
    if (!has) return { ok: true };
    const { code } = await run(["delete", name]);
    if (isDone()) return;
    if (code !== 0) return FAILED;
    await save({ ok: true });
  });
}
