import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const MIN_LENGTH = 12;
const SESSION_MS = 12 * 60 * 60_000;
const LOCK_MS = 15 * 60_000;
const MAX_FAILS = 5;
export const USER_RE = /^[A-Za-z0-9._@-]{3,64}$/; // a subset of what admin.env can hold
export const DEFAULT_USER = "admin";
const digest = (s) => createHash("sha256").update(String(s)).digest(); // equal lengths for timingSafeEqual

export function hashPassword(password) {
  if (typeof password !== "string" || password.length < MIN_LENGTH) {
    throw new Error("mật khẩu phải có ít nhất 12 ký tự");
  }
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${scryptSync(password, salt, 64).toString("hex")}`;
}

export function verifyPassword(password, stored) {
  if (typeof password !== "string" || typeof stored !== "string") return false;
  const m = /^scrypt\$([0-9a-f]{32})\$([0-9a-f]{128})$/.exec(stored);
  if (!m) return false;
  const expected = Buffer.from(m[2], "hex");
  return timingSafeEqual(scryptSync(password, Buffer.from(m[1], "hex"), 64), expected);
}

export function createAuth({ user = DEFAULT_USER, passwordHash, now = Date.now }) {
  const sessions = new Map(); // sessionId -> expiry (ms)
  let fails = 0;
  let lockedUntil = 0;

  return {
    login(name, password) {
      if (now() < lockedUntil) return { ok: false, locked: true };
      // both checks always run, so the time taken does not tell which of the two was wrong
      const nameOk = timingSafeEqual(digest(name), digest(user));
      if (verifyPassword(password, passwordHash) && nameOk) {
        fails = 0;
        const sessionId = randomBytes(32).toString("hex");
        sessions.set(sessionId, now() + SESSION_MS);
        return { ok: true, sessionId };
      }
      if (++fails >= MAX_FAILS) {
        fails = 0;
        lockedUntil = now() + LOCK_MS;
        console.error("đăng nhập admin bị khóa 15 phút sau 5 lần sai");
        return { ok: false, locked: true };
      }
      return { ok: false, locked: false };
    },
    check(sessionId) {
      if (typeof sessionId !== "string") return false;
      const expiry = sessions.get(sessionId);
      if (expiry === undefined) return false;
      if (now() >= expiry) { sessions.delete(sessionId); return false; }
      return true;
    },
    logout(sessionId) {
      if (typeof sessionId === "string") sessions.delete(sessionId);
    },
  };
}
