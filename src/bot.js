// Runtime of the `run` command, without zca-js: listener handlers, reconcile scheduling, cookie saving,
// heartbeat, backups and the exit routine. Never logs a message, an event payload, a cookie or the ping URL.
import { reconcile as realReconcile } from "./reconcile.js";
import { toRow as realToRow, backupIfDue as realBackupIfDue } from "./store.js";
import { saveCredentials as realSaveCredentials } from "./session.js";
import { describeError as realDescribeError } from "./describe-error.js";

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
  } = deps;

  const state = { connected: false, reconcileOk: false, gapPossible: true, stopped: false };
  const intervals = [];
  let dropTimer = null;
  let dropReported = false;
  let deadlineTimer = null;
  let running = false;
  let rerun = false;
  let failures = 0;
  let dying = null;

  function clearTimers() {
    intervals.forEach(clearInterval);
    clearTimeout(dropTimer);
    clearTimeout(deadlineTimer);
  }

  function saveCookie(report = notify) {
    try {
      saveCredentials(config.credentialsPath, { ...creds, cookie: api.getCookie().toJSON().cookies });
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
    const live = !state.gapPossible;
    state.gapPossible = false;
    const HUNG = Symbol("hung");
    let result, error;
    try {
      result = await Promise.race([
        reconcile({ api, store, toRow, live, sleep }),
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
    if (msg?.type !== GROUP) return;
    const r = toRow(msg);
    if (!r) return console.error(`[bot] bỏ qua một tin nhóm không có msgId (group ${msg.threadId})`);
    if (r.undoOf) store.markUndone(r.group_id, r.undoOf);
    else store.save(r, "live");
  });

  on("undo", (undo) => {
    if (undo.isGroup) store.markUndone(undo.threadId, String(undo.data.content.globalMsgId));
  });

  on("group_event", (ev) => {
    if (!LEFT.has(ev.type)) return;
    const me = String(api.getOwnId());
    if (ev.isSelf || ev.data?.updateMembers?.some((m) => String(m?.id) === me))
      notify(`bot đã bị đưa ra khỏi group ${ev.threadId}`);
  });

  on("connected", () => {
    state.connected = true;
    clearTimeout(dropTimer);
    dropTimer = null;
    if (dropReported) {
      dropReported = false;
      notify.ok("đã kết nối lại");
    }
    state.gapPossible = true;
    runReconcile();
  });

  on("disconnected", (code) => {
    state.connected = false;
    state.gapPossible = true;
    if (dropTimer || dropReported) return; // counting from the first drop, reported once
    dropTimer = setTimeout(() => {
      dropTimer = null;
      if (state.connected || state.stopped) return;
      dropReported = true;
      notify(`mất kết nối quá 2 phút (mã ${code})`);
    }, 2 * MIN);
  });

  on("closed", (code) => {
    die(1, code === DUPLICATE_CONNECTION ? "tài khoản đang được mở ở nơi khác (Zalo Web?)" : `kết nối đóng hẳn (mã ${code})`);
  });

  on("error", (e) => notify("lỗi listener: " + describeError(e)));

  const every = (ms, fn) => intervals.push(setInterval(() => { if (!state.stopped) fn(); }, ms));
  every(15 * MIN, runReconcile);
  every(30 * MIN, () => saveCookie());
  every(5 * MIN, () => { if (state.connected && state.reconcileOk) notify.ok(); });
  every(60 * MIN, () => {
    try { backupIfDue(store, config.backupDir, localDate()); } catch (e) { notify("sao lưu thất bại: " + describeError(e)); }
  });

  try {
    console.log("[bot] cấu hình socket máy chủ: " + JSON.stringify(api.getContext().settings.features.socket));
  } catch (e) {
    console.error("[bot] không đọc được cấu hình socket: " + describeError(e));
  }

  try {
    api.listener.start({ retryOnClose: true });
  } catch (e) {
    die(1, "không khởi động được listener: " + describeError(e));
  }

  return { die, stop, state };
}
