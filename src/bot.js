// Runtime of the `run` command, without zca-js: listener handlers, reconcile scheduling, cookie saving,
// heartbeat, backups and the exit routine. Never logs a message, an event payload or a cookie.
import { reconcile as realReconcile } from "./reconcile.js";
import { toRow as realToRow, backupIfDue as realBackupIfDue } from "./store.js";
import { saveCredentials as realSaveCredentials } from "./session.js";
import { describeError as realDescribeError } from "./describe-error.js";
import { createAsker as realCreateAsker, mergeInstructions } from "./ask.js";
import { askClaude as realAskClaude } from "./claude.js";
import { readInstructions } from "./instructions.js";
import { readSettings } from "./settings.js";
import { dueSlot } from "./remind.js";
import fs from "node:fs";

const MIN = 60_000;
const GROUP = 1; // zca-js ThreadType.Group
const DUPLICATE_CONNECTION = 3000; // zca-js CloseReason.DuplicateConnection
const LEFT = new Set(["leave", "remove_member", "block_member"]); // zca-js GroupEventType values

const localDate = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function startBot({ api, store, notify, config, creds, exit, deps = {} }) {
  const {
    reconcile = realReconcile,
    toRow = realToRow,
    saveCredentials = realSaveCredentials,
    backupIfDue = realBackupIfDue,
    describeError = realDescribeError,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    stat = (p) => fs.statSync(p, { throwIfNoEntry: false }),
    createAsker = realCreateAsker,
    askClaude = realAskClaude,
    now = () => Date.now(),
  } = deps;

  const asker = createAsker({
    api, store, notify, now, sleep, settings: () => readSettings(...(config.settingsPaths ?? [])),
    instructions: () => mergeInstructions(readInstructions(config.defaultInstructionsPath), readInstructions(config.instructionsPath)),
    askClaude: (o) => askClaude({ ...o, envPath: config.envPath, configDir: config.claudeConfigDir, adminEnvPath: config.adminEnvPath, settingsPaths: config.settingsPaths }),
  });

  // zca-js gives the bot's own messages uidFrom "0"
  const toRowOwn = (m) => {
    const r = toRow(m);
    if (r?.sender_id === "0") {
      try { r.sender_id = String(api.getOwnId()); } catch { /* keep "0": storing comes first */ }
    }
    return r;
  };

  const state = { connected: false, reconcileOk: false, gapPossible: true, stopped: false };
  const intervals = [];
  let dropTimer = null;
  let dropReported = false;
  let dropCode; // close code of the latest drop; undefined until the first one
  let deadlineTimer = null;
  let running = false;
  let rerun = false;
  let failures = 0;
  let dying = null;
  let naming = false;

  function clearTimers() {
    intervals.forEach(clearInterval);
    clearTimeout(dropTimer);
    clearTimeout(deadlineTimer);
  }

  // mtime of credentials.json as the bot last saw it (start-up or its own write); undefined while there is no file.
  // A different mtime on disk means the admin page saved a new login: writing our old cookie would undo it.
  let knownMtime;
  try { knownMtime = stat(config.credentialsPath)?.mtimeMs; } catch { /* unreadable: the first save reports it */ }

  function saveCookie(report = notify) {
    try {
      const onDisk = stat(config.credentialsPath)?.mtimeMs;
      if (onDisk !== undefined && onDisk !== knownMtime) {
        console.error("credentials.json đã được thay từ bên ngoài, không ghi đè");
        return;
      }
      saveCredentials(config.credentialsPath, { ...creds, cookie: api.getCookie().toJSON().cookies });
      knownMtime = stat(config.credentialsPath)?.mtimeMs;
    } catch (e) {
      report("không lưu được phiên: " + describeError(e));
    }
  }

  // At most once; every step guarded so exit is always reached.
  function die(code, text) {
    if (dying) return dying;
    state.stopped = true;
    clearTimers();
    dying = (async () => {
      let timer;
      try {
        await Promise.race([Promise.resolve().then(() => notify(text)), new Promise((r) => { timer = setTimeout(r, 10_000); })]);
      } catch { /* exit regardless */ }
      clearTimeout(timer);
      saveCookie((t) => console.error(t)); // the process ends now: a notify would not get out
      try { store.close(); } catch { /* exit regardless */ }
      exit(code);
    })();
    return dying;
  }

  // Graceful: no notification.
  function stop() {
    if (state.stopped) return;
    state.stopped = true;
    clearTimers();
    saveCookie((t) => console.error(t));
    try { store.close(); } catch (e) { console.error("[bot] đóng cơ sở dữ liệu lỗi: " + describeError(e)); }
  }

  async function reconcileOnce() {
    const live = !state.gapPossible && state.connected;
    state.gapPossible = false;
    const HUNG = Symbol("hung");
    let result, error;
    try {
      result = await Promise.race([
        reconcile({ api, store, toRow: toRowOwn, live, sleep }),
        new Promise((r) => { deadlineTimer = setTimeout(() => r(HUNG), 10 * MIN); }),
      ]);
    } catch (e) {
      error = e;
    } finally {
      clearTimeout(deadlineTimer);
    }
    if (state.stopped) return;
    if (result === HUNG) return die(1, "đối soát treo quá 10 phút");
    if (result?.deaf) return die(1, `kết nối điếc: bù được ${result.inserted} tin lẽ ra phải nhận trực tiếp`);
    if (!error) refreshNames().catch(() => {}); // not awaited: never delays or changes what follows
    if (result?.truncatedGroups?.length)
      notify(`bot đã ngừng quá 7 ngày: ${result.truncatedGroups.length} group có khoảng tin không lấy lại được`);
    const failed = error ? [] : result.failedGroups;
    if (!error && !failed.length) {
      state.reconcileOk = true;
      failures = 0;
      return;
    }
    state.reconcileOk = false;
    state.gapPossible = true;
    failures++;
    // isAuthError is deliberately not used: an API error does not prove the session is dead; the stopped heartbeat reports it
    if (error) console.error("[bot] đối soát lỗi: " + describeError(error));
    else {
      console.error(`[bot] đối soát: ${failed.length} group lỗi`);
      for (const f of failed) console.error(`[bot]   group ${f.groupId}: ${f.error}`);
    }
    if (failures === 3) notify("đối soát thất bại 3 lần liên tiếp: " + (error ? describeError(error) : failed[0].error));
  }

  // Names of groups not refreshed for 24h, 20 per call. Never rejects, never overlaps (a call during a run is skipped).
  async function refreshNames() {
    if (naming) return;
    naming = true;
    try {
      const t = now();
      const all = await api.getAllGroups();
      if (state.stopped) return; // after stop: the store may be closed, and nothing is logged
      const ids = store.staleGroups(Object.keys(all.gridVerMap), t - 24 * 60 * MIN);
      for (let i = 0; i < ids.length; i += 20) {
        if (i) await sleep(1500); // the reconcile's page delay
        if (state.stopped) return;
        const batch = ids.slice(i, i + 20);
        const info = await api.getGroupInfo(batch);
        if (state.stopped) return;
        if (typeof info?.gridInfoMap !== "object" || info.gridInfoMap === null) throw new Error("no gridInfoMap"); // never null a whole batch
        for (const id of batch)
          store.setGroupName(id, info.removedsGroup?.includes(id) ? null : info.gridInfoMap[id]?.name ?? null, t);
      }
    } catch {
      console.error("không lấy được tên group");
    } finally {
      naming = false;
    }
  }

  // Never overlaps: a trigger during a run causes exactly one more run right after it.
  async function runReconcile() {
    if (state.stopped) return;
    if (running) { rerun = true; return; }
    running = true;
    try {
      do {
        rerun = false;
        await reconcileOnce();
      } while (rerun && !state.stopped);
    } catch (e) {
      notify("lỗi xử lý sự kiện: " + describeError(e));
    } finally {
      running = false;
    }
  }

  // Every handler: inert after stop/die; one bad event never stops the next.
  const on = (event, fn) => api.listener.on(event, (...args) => {
    if (state.stopped) return;
    try { fn(...args); } catch (e) { notify("lỗi xử lý sự kiện: " + describeError(e)); }
  });

  on("message", (msg) => {
    // private messages are answered but never stored
    if (msg?.type === 0) {
      try { asker.considerDirect(msg); } catch { /* the asker must not reach the handler */ }
      return;
    }
    if (msg?.type !== GROUP) return;
    const r = toRowOwn(msg);
    if (!r) return console.error(`[bot] bỏ qua một tin nhóm không có msgId (group ${msg.threadId})`);
    if (r.undoOf) store.markUndone(r.group_id, r.undoOf);
    else if (store.save(r, "live")) {
      try { asker.consider(msg, r); } catch { /* the message is stored; the asker must not reach the handler */ }
    }
  });

  on("undo", (undo) => {
    if (undo.isGroup) store.markUndone(undo.threadId, String(undo.data.content.globalMsgId));
  });

  on("group_event", (ev) => {
    if (!LEFT.has(ev.type)) return;
    const me = String(api.getOwnId());
    const members = ev.data?.updateMembers;
    // isSelf is also true when the bot account is the actor (sourceId): only a fallback when members are missing
    if (Array.isArray(members) ? members.some((m) => String(m?.id) === me) : ev.isSelf)
      notify(`bot đã bị đưa ra khỏi group ${ev.threadId}`);
  });

  on("connected", () => {
    state.connected = true;
    clearTimeout(dropTimer);
    dropTimer = null;
    if (dropReported) {
      dropReported = false;
      if (state.reconcileOk) notify.ok("đã kết nối lại"); // otherwise the check stays down until a reconcile succeeds
    }
    state.gapPossible = true;
    runReconcile();
  });

  // Counts from the first drop (or from start-up), reported once until `connected`.
  function armDropTimer() {
    if (dropTimer || dropReported) return;
    dropTimer = setTimeout(() => {
      dropTimer = null;
      if (state.connected) return;
      dropReported = true;
      notify(`mất kết nối quá 2 phút (${dropCode === undefined ? "chưa kết nối lần nào" : "mã " + dropCode})`);
    }, 2 * MIN);
  }

  const KICKED = "tài khoản đang được mở ở nơi khác (Zalo Web?)";

  on("disconnected", (code) => {
    state.connected = false;
    state.gapPossible = true;
    dropCode = code;
    // the library may retry 3000 (server's close_and_retry_codes), and then `closed` never comes
    if (code === DUPLICATE_CONNECTION) return die(1, KICKED);
    armDropTimer();
  });

  on("closed", (code) => {
    die(1, code === DUPLICATE_CONNECTION ? KICKED : `kết nối đóng hẳn (mã ${code})`);
  });

  // A decode failure drops the rest of that batch: the next reconcile must not count backfilled messages as deaf.
  // Error messages here can hold decrypted message content, so only the name goes out; non-Errors are websocket events.
  on("error", (e) => {
    state.gapPossible = true;
    if (e instanceof Error) notify("lỗi listener: " + e.name);
    else console.error("lỗi websocket");
  });

  // no stopped-guard here: clearTimers() is what ends them
  const every = (ms, fn) => intervals.push(setInterval(fn, ms));
  every(15 * MIN, runReconcile);
  every(30 * MIN, () => saveCookie());
  every(5 * MIN, () => { if (state.connected && state.reconcileOk) notify.ok(); });
  // Scheduled reminders: a slot is marked sent once queued; while disconnected it waits, up to the window dueSlot allows.
  every(MIN, () => {
    if (!state.connected) return;
    try {
      for (const r of store.reminders()) {
        const slot = dueSlot(r.times, now(), r.last_slot);
        if (slot && asker.remind(r.group_id)) store.markReminded(r.group_id, slot);
      }
    } catch (e) { notify("lỗi nhắc việc: " + describeError(e)); }
  });
  every(60 * MIN, () => {
    try { backupIfDue(store, config.backupDir, localDate()); } catch (e) { notify("sao lưu thất bại: " + describeError(e)); }
  });

  try {
    console.log("[bot] cấu hình socket máy chủ: " + JSON.stringify(api.getContext().settings.features.socket));
  } catch (e) {
    console.error("[bot] không đọc được cấu hình socket: " + describeError(e));
  }

  armDropTimer(); // also alerts when `connected` never arrives
  try {
    api.listener.start({ retryOnClose: true });
  } catch (e) {
    die(1, "không khởi động được listener: " + describeError(e));
  }

  return { die, stop, state };
}
