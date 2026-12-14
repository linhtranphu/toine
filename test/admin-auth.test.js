import { test } from "node:test";
import assert from "node:assert/strict";
import { hashPassword, verifyPassword, createAuth } from "../src/admin-auth.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
const PW = "correct horse battery";
const HASH = hashPassword(PW); // scrypt once; shared by the tests below

function setup() {
  const clock = { t: 1_000_000 };
  const auth = createAuth({ passwordHash: HASH, now: () => clock.t });
  return { clock, auth };
}
const fail = (auth, n) => { for (let i = 0; i < n; i++) auth.login("admin", "sai-mat-khau-xxx"); };

test("hash/verify round trip, wrong password, format", () => {
  assert.match(HASH, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.equal(verifyPassword(PW, HASH), true);
  assert.equal(verifyPassword("wrong password!", HASH), false);
});

test("password shorter than 12 characters is rejected", () => {
  assert.throws(() => hashPassword("x".repeat(11)), { message: "mật khẩu phải có ít nhất 12 ký tự" });
  assert.doesNotThrow(() => hashPassword("x".repeat(12)));
});

test("verifyPassword returns false for malformed stored or non-string password", () => {
  for (const bad of ["", "garbage", "scrypt$zz$zz", "scrypt$abcd", "md5$aa$bb", undefined, null, 5]) {
    assert.equal(verifyPassword(PW, bad), false);
  }
  assert.equal(verifyPassword(undefined, HASH), false);
  assert.equal(verifyPassword(12345, HASH), false);
});

test("two hashes of the same password differ", () => {
  assert.notEqual(hashPassword(PW), hashPassword(PW));
});

test("login success gives a session that check accepts", () => {
  const { auth } = setup();
  const r = auth.login("admin", PW);
  assert.equal(r.ok, true);
  assert.match(r.sessionId, /^[0-9a-f]{64}$/);
  assert.equal(auth.check(r.sessionId), true);
});

test("check is false for unknown, empty and non-string ids", () => {
  const { auth } = setup();
  for (const id of ["nope", "", undefined, null, 123, {}]) assert.equal(auth.check(id), false);
});

test("session expires after 12 hours", () => {
  const { auth, clock } = setup();
  const { sessionId } = auth.login("admin", PW);
  clock.t += 12 * HOUR - 1;
  assert.equal(auth.check(sessionId), true);
  clock.t += 1;
  assert.equal(auth.check(sessionId), false);
  clock.t -= 5 * HOUR; // deleted on expiry, not merely hidden
  assert.equal(auth.check(sessionId), false);
});

test("logout invalidates the session", () => {
  const { auth } = setup();
  const { sessionId } = auth.login("admin", PW);
  auth.logout(sessionId);
  assert.equal(auth.check(sessionId), false);
  assert.doesNotThrow(() => auth.logout("unknown"));
});

test("a wrong password is not locked on the first failures", () => {
  const { auth } = setup();
  assert.deepEqual(auth.login("admin", "sai-mat-khau-xxx"), { ok: false, locked: false });
});

test("4 failures then success resets the counter", () => {
  const { auth } = setup();
  fail(auth, 4);
  assert.equal(auth.login("admin", PW).ok, true);
  fail(auth, 4);
  assert.equal(auth.login("admin", PW).ok, true);
});

test("5 failures lock for 15 minutes; correct password refused while locked", (t) => {
  const err = t.mock.method(console, "error", () => {});
  const { auth, clock } = setup();
  fail(auth, 4);
  assert.deepEqual(auth.login("admin", "sai-mat-khau-xxx"), { ok: false, locked: true });
  assert.deepEqual(auth.login("admin", PW), { ok: false, locked: true });
  assert.deepEqual(err.mock.calls.map((c) => c.arguments), [["đăng nhập admin bị khóa 15 phút sau 5 lần sai"]]);
  clock.t += 15 * MIN - 1;
  assert.deepEqual(auth.login("admin", PW), { ok: false, locked: true });
  clock.t += 1;
  assert.equal(auth.login("admin", PW).ok, true);
});

test("failures during the lock do not move its end; counter restarts from zero after", (t) => {
  const err = t.mock.method(console, "error", () => {});
  const { auth, clock } = setup();
  fail(auth, 5);
  clock.t += 10 * MIN;
  fail(auth, 3); // refused attempts must not extend the lock
  clock.t += 5 * MIN;
  fail(auth, 4); // lock is over: 4 fresh failures, not locked yet
  assert.equal(auth.login("admin", PW).ok, true);
  assert.equal(err.mock.callCount(), 1, "one line per lock, not per refused attempt");
});

test("a wrong login name fails even with the right password, and counts toward the lock", () => {
  const auth = createAuth({ user: "linh.quan-tri", passwordHash: HASH });
  assert.deepEqual(auth.login("admin", PW), { ok: false, locked: false });
  assert.deepEqual(auth.login("Linh.quan-tri", PW), { ok: false, locked: false });
  assert.equal(auth.login("linh.quan-tri", PW).ok, true);
  for (let i = 0; i < 4; i++) auth.login("ai-do", PW);
  assert.deepEqual(auth.login("ai-do", PW), { ok: false, locked: true });
});
