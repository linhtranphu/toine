import crypto from "node:crypto";
import { createQrPage } from "./qr-page.js";
import { describeError } from "./describe-error.js";
import { sanitizeName } from "./prompt.js";

const LINK_MS = 30 * 60 * 1000;
const GRACE_MS = 60 * 1000;
const CONFIRM_MS = 5 * 60 * 1000;
const ACTIVE = new Set(["pending", "running", "confirming"]);

// In-memory QR login sessions, one per tenant, for the admin server.
// onSaved({ tenant, uid, auto }) runs after a login saved its session; auto = accepted by a pinned account, no operator involved.
export function createLoginSessions({ startLogin, onSaved, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const sessions = new Map(); // tenant → session
  const timers = new Set();

  const later = (ms, fn) => {
    const t = setTimer(() => { timers.delete(t); fn(); }, ms);
    t?.unref?.();
    timers.add(t);
    return t;
  };
  const cancel = (t) => { if (timers.delete(t)) clearTimer(t); };

  const expire = (s) => {
    s.token = null;
    if (s.resolve) { s.resolve(false); s.state = "declined"; }
    else if (s.state === "pending") s.state = "declined"; // link never opened: nothing runs, so the tenant may retry
    else if (s.state === "running") s.state = "error"; // still logging in with no link left: free the tenant for a new link
  };
  const keepFor = (s, ms) => {
    cancel(s.expireTimer);
    s.expiresAt = now() + ms;
    s.expireTimer = later(ms, () => expire(s));
  };

  const finish = (s, result) => {
    s.state = result;
    if (s.token) keepFor(s, GRACE_MS); // an expired link is never revived
  };

  const confirmFor = (s) => (name, uid = null) => new Promise((resolve) => {
    s.uid = uid;
    if (!s.token) return resolve(false);
    if (s.pinnedUid) return resolve(uid === s.pinnedUid ? true : "wrong-account"); // the fixed link: only the registered account, nobody to ask
    s.state = "confirming";
    s.displayName = sanitizeName(name);
    const timer = later(CONFIRM_MS, () => s.resolve(false));
    s.resolve = (v) => {
      cancel(timer);
      s.resolve = null;
      s.state = "running";
      resolve(v);
    };
  });

  return {
    // pinnedUid: accept exactly this Zalo account without asking the operator.
    create(tenant, { pinnedUid = null } = {}) {
      const old = sessions.get(tenant);
      if (old && ACTIVE.has(old.state)) throw new Error("đang có một lần đăng nhập cho đối tác này");
      if (old) cancel(old.expireTimer);
      const token = crypto.randomBytes(16).toString("hex");
      const s = { tenant, token, page: createQrPage({ tenant, token, basePath: "/q" }), state: "pending", displayName: "", resolve: null, pinnedUid, uid: null };
      keepFor(s, LINK_MS);
      sessions.set(tenant, s);
      return token;
    },

    // start: false serves the page without starting the login (the HTML route: a link preview must not burn QR attempts).
    open(token, { start = true } = {}) {
      if (typeof token !== "string") return null;
      const buf = Buffer.from(token);
      let found = null;
      for (const s of sessions.values()) {
        if (!s.token) continue;
        const own = Buffer.from(s.token);
        if (own.length === buf.length && crypto.timingSafeEqual(own, buf)) found = s;
      }
      if (!found || now() >= found.expiresAt) return null;
      if (start && found.state === "pending") {
        found.state = "running";
        const { tenant, page } = found;
        new Promise((r) => r(startLogin({ tenant, page, confirm: confirmFor(found) })))
          .catch((e) => { console.error(describeError(e)); return "error"; })
          .then((result) => {
            finish(found, result);
            if (result === "saved" && onSaved) return onSaved({ tenant, uid: found.uid, auto: Boolean(found.pinnedUid) });
          })
          .catch((e) => console.error(describeError(e)));
      }
      return found.page;
    },

    decide(tenant, save) {
      const s = sessions.get(tenant);
      if (s?.state !== "confirming" || !s.resolve) return false;
      s.resolve(save === true);
      return true;
    },

    status() {
      return [...sessions.values()].map(({ tenant, state, displayName, token, pinnedUid }) => ({ tenant, state, displayName, token, auto: Boolean(pinnedUid) }));
    },

    stop() {
      for (const t of timers) clearTimer(t);
      timers.clear();
    },
  };
}
