# Admin Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One command, `npm run admin`, serves a password-protected admin page and per-login QR pages on one local port, exposed at a fixed Cloudflare hostname, where the admin lists bots, adds one, creates a QR login link, confirms the scanned account, and stores a validated Claude credential per bot.

**Architecture:** Small modules with injected dependencies, each tested with `node:test`: env-file editing, tenant directory operations, Claude credential checking, password/session auth, QR-login sessions, the HTTP server, and a thin CLI that wires them and spawns `cloudflared`. The QR login logic is extracted from `src/login.js` so the CLI and the admin page share it. HTML is server-rendered with plain forms; no client framework.

**Tech Stack:** Node 24 ESM, `node:http`, `node:crypto` (scrypt), `node:child_process`, `node:test`; `zca-js` (existing); `@anthropic-ai/sdk` (new, API-key check only).

**Spec:** `docs/superpowers/specs/2026-12-03-zalo-task-bot-design.md`, section "Trang admin (công khai qua Cloudflare)".

## Global Constraints

- Project priorities, in order: never lose a message; never fail silently; never leak a cookie / token / key / message content (including via logs, error text, HTML, redirects, process arguments); tenants isolated.
- Node `>=24`, ESM, no build step. The deployment machine is Termux on Android: **no native/compiled modules**. The only new dependency allowed is `@anthropic-ai/sdk`.
- Tenant name regex is the existing one, `/^[a-z0-9_-]+$/i`, plus a length cap of 64. Every tenant name taken from a URL or form is validated against it before touching the filesystem.
- `DATA_DIR` default `tenants` (relative to cwd), same as `src/config.js`. Admin settings live in `<DATA_DIR>/admin.env`: `ADMIN_PASSWORD_HASH`, `TUNNEL_NAME`, `PUBLIC_URL`, optional `CLAUDE_BIN` (default `claude`).
- Every file holding a secret is written atomically (tmp file + rename) with mode `0o600`; directories `0o700`.
- Every HTTP response carries `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy` (`no-referrer` on `/q/*`, because the QR token is in that URL; `same-origin` on `/admin*`, because under `no-referrer` browsers send `Origin: null` on form POSTs and the Origin check would refuse every admin form) and a `Content-Security-Policy` at least as strict as the one in `src/qr-page.js`.
- All user-visible text is Vietnamese. Every value interpolated into HTML goes through an escape function; nothing from a request is reflected except through fixed message codes.
- Fixed numbers from the spec: password minimum 12 characters; session 12 hours; lockout 15 minutes after 5 consecutive failures (global); QR link lives 30 minutes, or 1 minute after the login finishes; account confirmation times out after 5 minutes (= cancel); Claude check timeout 60 seconds.
- The admin page never returns stored secrets: no message content, no Zalo cookie, no stored key/token beyond its last 4 characters, no healthcheck URL.
- The admin page starts no bot and runs no command chosen by a request. The only child processes are `cloudflared` (CLI start) and `<CLAUDE_BIN>` (credential check), both with fixed argument lists.
- Tests use a real `http` server on port 0 and fakes for zca-js, `cloudflared`, `claude` and the Anthropic client. No test touches the network. `npm test` must stay green (currently 123 tests).
- Commit after each task; do not push.

## Review Focus

1. A pasted credential or form value with surrounding whitespace, an embedded newline, or `=`/`#`/quote characters — must be trimmed or rejected, never written so that it adds or alters another line of a `.env` (Task 1 tests).
2. Entries in `DATA_DIR` that are not tenants — `admin.env`, stray files, directories with invalid names or without `.env` — must be ignored by the list and unreachable by name (Task 2 tests).
3. Two "Tạo link QR" requests for the same bot, or one arriving while a login is awaiting confirmation — exactly one active login; the second is refused with a message (Task 5 tests).
4. Oversized, malformed or wrong-method requests (body over 8 KB, bad percent-encoding, `HEAD`, `POST` to a `GET` route) — a 4xx with security headers, never a crash or a hang (Task 6 tests).
5. `claude` missing, hanging, or printing the token/prompt on stderr during the credential check — a fixed reason string; nothing from the child's output reaches the page or the log (Task 3 tests).

---

### Task 1: Env-file editing

**Files:**
- Create: `src/env-file.js`
- Test: `test/env-file.test.js`

**Interfaces:**
- Produces:
  - `readEnvFile(path): Record<string,string>` — `{}` when the file does not exist; parses with `node:util` `parseEnv`.
  - `updateEnvFile(path, changes: Record<string, string|null>): void` — for each key: a string sets `KEY=value` (replacing every existing line for that key, or appending), `null` removes every line for that key. All other lines are kept byte-for-byte and in order. Atomic write, mode `0o600`. Creates the file if missing.
  - Throws `Error("giá trị không hợp lệ cho <KEY>")` (never including the value) when a key does not match `/^[A-Z][A-Z0-9_]*$/` or a value is empty or contains anything outside `/^[A-Za-z0-9_\-.:\/?&=%+~@$,;!*()]+$/`.

- [ ] **Step 1: Write failing tests** covering: missing file → `{}`; set on a new file; replace keeps comments, blank lines and other keys in order; duplicate lines for a key collapse to one; `null` removes; set + remove in one call; value with space, newline, `#`, quote or backslash throws and leaves the file unchanged; error message does not contain the value; file mode is `0o600` (skip the mode assertion on `win32`); no `.tmp` file left behind.
- [ ] **Step 2: Run** `npm test -- test/env-file.test.js` — expect failures (module missing).
- [ ] **Step 3: Implement** `src/env-file.js`.
- [ ] **Step 4: Run** `npm test` — all pass.
- [ ] **Step 5: Commit** `feat: env-file read/update helper`.

---

### Task 2: Tenant directory operations

**Files:**
- Create: `src/tenants.js`
- Modify: `src/config.js` (export the name check, reuse it)
- Test: `test/tenants.test.js`, `test/config.test.js` (only if behaviour changes: it must not)

**Interfaces:**
- Consumes: `readEnvFile`, `updateEnvFile` (Task 1).
- Produces:
  - `isTenantName(s): boolean` exported from `src/config.js` — string, matches `/^[a-z0-9_-]+$/i`, length ≤ 64. `loadConfig` uses it; its error text is unchanged.
  - `listTenants(dataDir): Array<{ name, hasSession: boolean, sessionSavedAt: Date|null, claude: null | { kind: "pro"|"api", last4: string, savedAt: Date|null, expiresAt: Date|null } }>` sorted by name. A tenant is a subdirectory whose name passes `isTenantName` and which contains `.env`. `hasSession`/`sessionSavedAt` come from the existence and mtime of `credentials.json`. `claude.kind` is `"pro"` when `CLAUDE_CODE_OAUTH_TOKEN` is set, else `"api"` when `ANTHROPIC_API_KEY` is set, else `claude` is `null`. `savedAt` from `CLAUDE_SAVED_AT` (ISO string; invalid → `null`). `expiresAt` = `savedAt` + 365 days for `"pro"`, `null` otherwise. Missing `dataDir` → `[]`. The returned objects contain no other field.
  - `addTenant(dataDir, name, healthcheckUrl): void` — throws `Error` with a Vietnamese message for: invalid name (`"tên không hợp lệ"`), URL not starting with `https://` or rejected by `updateEnvFile` (`"HEALTHCHECK_URL phải là URL https"`), already exists (`"đã có đối tác này"`). Creates `<dataDir>/<name>/` (`0o700`, recursive) and `.env` with `HEALTHCHECK_URL`.
  - `setClaudeCredential(dataDir, name, kind: "pro"|"api", value, now = new Date()): void` — throws `"không có đối tác này"` if the tenant is not in `listTenants`. One `updateEnvFile` call: sets `CLAUDE_CODE_OAUTH_TOKEN` (pro) or `ANTHROPIC_API_KEY` (api), sets the other to `null`, sets `CLAUDE_SAVED_AT` to `now.toISOString()`.

- [ ] **Step 1: Write failing tests** in a temp dir: list ignores `admin.env`, a stray file, a dir named `bad name`, a dir without `.env`; session fields; claude fields for none / pro / api / both present (pro wins); `last4` is the last 4 characters and the full value appears nowhere in `JSON.stringify(result)`; nor does `HEALTHCHECK_URL`; `addTenant` happy path then `loadConfig(name, dataDir)` succeeds; each `addTenant` error; `setClaudeCredential` pro then api leaves exactly one credential line and keeps `HEALTHCHECK_URL`; unknown tenant throws; name `..` and `a/b` are rejected by both write functions without creating anything.
- [ ] **Step 2: Run** the new test file — expect failures.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` — all pass.
- [ ] **Step 5: Commit** `feat: tenant list/add and Claude credential storage`.

---

### Task 3: Claude credential check

**Files:**
- Create: `src/claude.js`
- Modify: `package.json` (add `@anthropic-ai/sdk`), `package-lock.json`
- Test: `test/claude.test.js`

**Interfaces:**
- Produces:
  - `credentialKind(value): "pro"|"api"|null` — `"pro"` for `/^sk-ant-oat[A-Za-z0-9_-]{20,}$/`, `"api"` for `/^sk-ant-api[A-Za-z0-9_-]{20,}$/`, else `null`. No trimming here.
  - `askClaudeCode({ bin = "claude", token, configDir, input, timeoutMs = 60000, spawn = child_process.spawn, env = process.env }): Promise<string>` — spawns `bin` with exactly `["-p", "--tools", "", "--no-session-persistence"]`, no shell; `cwd` is a fresh empty directory from `fs.mkdtempSync` under `os.tmpdir()`, removed afterwards; child env is exactly: `PATH`, `HOME`, and `TMPDIR`, `PREFIX`, `LD_PRELOAD`, `LANG` when set in `env`, plus `CLAUDE_CODE_OAUTH_TOKEN = token` and `CLAUDE_CONFIG_DIR = configDir`. `input` is written to stdin, then stdin is closed. Resolves with trimmed stdout on exit code 0. Rejects with an `Error` whose `code` is `"NOT_INSTALLED"` (spawn `ENOENT`), `"TIMEOUT"` (kills the child), or `"REJECTED"` (any other failure); the message is the fixed code text and never contains stdout, stderr, the token or the input.
  - `checkCredential({ kind, value, bin, configDir, deps = {} }): Promise<{ ok: true } | { ok: false, reason: string }>` — `deps.askClaudeCode` and `deps.makeClient` default to the real ones. `"pro"`: `askClaudeCode({ token: value, input: "Trả lời đúng một từ: OK" })`; success → ok; `NOT_INSTALLED` → reason `"máy chưa cài Claude Code"`; `TIMEOUT` → `"quá 60 giây"`; else `"token bị từ chối"`. `"api"`: `makeClient(value).models.list({ limit: 1 })`; success → ok; an error with `status` 401 or 403 → `"key bị từ chối"`; anything else → `"không kết nối được tới Claude API"`. Never throws.
  - Default `makeClient = (apiKey) => new Anthropic({ apiKey, maxRetries: 0, timeout: 60000 })`. Before writing it, read the installed SDK's own README/types in `node_modules/@anthropic-ai/sdk` and use the constructor options and the models-list call exactly as documented there; if a name differs from this plan, follow the SDK and say so in the report.

- [ ] **Step 1: Install** `npm install @anthropic-ai/sdk` and confirm `find node_modules -name "*.node"` prints nothing new.
- [ ] **Step 2: Write failing tests** with a fake `spawn` (an `EventEmitter` with `stdin`/`stdout`/`stderr` streams and `kill`): argument list and absence of the token/input in it; child env keys are exactly the allowed set and exclude `ANTHROPIC_API_KEY` even when present in `env`; stdin receives the input; exit 0 → stdout; exit 1 with the token echoed on stderr → `REJECTED` and the error text lacks the token; `ENOENT` → `NOT_INSTALLED`; no exit before `timeoutMs` (use `node:test` mock timers) → `TIMEOUT` and `kill` called; temp cwd removed in every case. `credentialKind` table: both prefixes, too short, other prefix, leading space, empty, non-string. `checkCredential`: each reason string, and that it resolves (never rejects) when a dep throws a non-Error.
- [ ] **Step 3: Run** the new test file — expect failures.
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** `npm test` — all pass.
- [ ] **Step 6: Commit** `feat: Claude credential kind + validity check`.

---

### Task 4: Admin password and sessions

**Files:**
- Create: `src/admin-auth.js`
- Test: `test/admin-auth.test.js`

**Interfaces:**
- Produces:
  - `hashPassword(password): string` — throws `Error("mật khẩu phải có ít nhất 12 ký tự")` when shorter than 12 characters; returns `scrypt$<saltHex>$<hashHex>` (16-byte random salt, 64-byte key, `crypto.scryptSync` defaults).
  - `verifyPassword(password, stored): boolean` — `crypto.timingSafeEqual` on the derived key; `false` (never a throw) for a malformed `stored` or non-string password.
  - `createAuth({ passwordHash, now = Date.now }): { login(password): { ok: true, sessionId: string } | { ok: false, locked: boolean }, check(sessionId): boolean, logout(sessionId): void }` — `sessionId` is 32 random bytes as hex. A session is valid for 12 hours from login. Five consecutive failed logins start a 15-minute lock; while locked, `login` returns `{ ok: false, locked: true }` without checking the password (a correct password is refused too) and does not extend the lock; after the lock the failure counter starts from zero; a successful login resets the counter. Expired sessions are deleted when checked.

- [ ] **Step 1: Write failing tests** with an injected clock: hash/verify round trip; wrong password; 11-character password rejected; malformed stored hash → `false`; two hashes of one password differ; login success → `check` true; `check` false for unknown, empty, non-string ids; expiry at 12 h; logout; 4 failures then success resets; 5 failures → locked, correct password refused while locked, accepted after 15 minutes; failures during the lock do not move its end.
- [ ] **Step 2: Run** the new test file — expect failures.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` — all pass.
- [ ] **Step 5: Commit** `feat: admin password hashing, sessions and lockout`.

---

### Task 5: Shared QR login and login sessions

**Files:**
- Create: `src/qr-login.js`, `src/login-sessions.js`
- Modify: `src/qr-page.js`, `src/login.js`
- Test: `test/qr-login.test.js`, `test/login-sessions.test.js`, `test/qr-page.test.js`

**Interfaces:**
- Consumes: `saveCredentials` (`src/session.js`), `sanitizeName` (`src/prompt.js`), `describeError`.
- Produces:
  - `createQrPage({ tenant, token, basePath = "" })` — unchanged behaviour when `basePath` is `""`. New: every URL the page emits is prefixed with `basePath` (e.g. `/q/<token>/state`), and the returned object gains `handle(req, res, path)`, where `path` is the request path with `basePath` and the query string already removed (`/<token>`, `/<token>/qr.png`, `/<token>/state`); `server` keeps working by calling `handle`.
  - `qrLogin({ zalo, qrPath, credentialsPath, page, confirm, maxAttempts = 10 }): Promise<"saved"|"declined"|"exhausted"|"error">` — the event handling now in `src/login.js` (QRCodeGenerated → `page.setQr` + `"waiting"`; Scanned → sanitised name + `"scanned"`; Expired/Declined → retry until `maxAttempts`, then `"exhausted"` + abort; GotLoginInfo → kept in memory). After `loginQR` resolves with login info: `page.setStatus("confirming", name)`, `await confirm(name)`; `true` → `saveCredentials` + `"done"` → `"saved"`; `false` → `"declined"`. A thrown error → `console.error(describeError(e))`, status `"declined"` unless already exhausted, result `"error"` (or `"exhausted"`). `qrPath` is removed in every case. `zalo` is any object with `loginQR(options, callback)`.
  - `src/login.js` keeps its command-line behaviour and exit codes (0 only for `"saved"`), now by calling `qrLogin` with the terminal `confirm`.
  - `createLoginSessions({ startLogin, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }): { create(tenant): string, open(token): page|null, decide(tenant, save: boolean): boolean, status(): Array<{ tenant, state: "pending"|"running"|"confirming"|"saved"|"declined"|"exhausted"|"error", displayName: string, token: string|null }>, stop(): void }`
    - `create` makes a 16-byte hex token and a `createQrPage({ tenant, token, basePath: "/q" })`; throws `Error("đang có một lần đăng nhập cho đối tác này")` if that tenant has a session in `pending`, `running` or `confirming`. Creating a new session for a tenant replaces its finished one.
    - `open(token)` returns the session's page, or `null` for an unknown/expired token (compare tokens in constant time). The first `open` of a `pending` session calls `startLogin({ tenant, page, confirm })` once and sets `running`.
    - `confirm(name)` (handed to `startLogin`) sets `confirming` + `displayName` and returns a promise resolved by `decide`, or with `false` after 5 minutes.
    - `decide(tenant, save)` resolves the pending confirmation; returns `false` when that tenant is not `confirming`.
    - When `startLogin`'s promise settles, the state becomes its result (`"error"` on rejection); the token stays openable for 1 more minute, then `token` becomes `null`. A session not finished 30 minutes after `create` expires the same way, and a pending confirmation resolves `false`.
    - `status()` lists one entry per tenant that has a session; `token` is `null` once expired.
    - `stop()` clears every timer.

- [ ] **Step 1: Write failing tests.** `qr-page`: with `basePath: "/q"`, the HTML contains `/q/<token>/state` and `/q/<token>/qr.png`; `handle` serves the three paths and 404s a wrong token; existing tests untouched and green. `qr-login`: a fake `zalo.loginQR` driving each event sequence → the four results, the page statuses in order, `saveCredentials` file written only for `"saved"`, `confirm` receives the sanitised name, `qrPath` removed, retry called 9 times then abort on the 10th expiry, a `loginQR` rejection carrying a cookie-looking message is not printed verbatim (assert on captured `console.error`). `login-sessions` with fake timers and a fake `startLogin`: lazy start (no call before first `open`, one call after two opens); second `create` refused while pending/running/confirming, allowed after finish; `decide` true/false paths; `decide` when not confirming → `false`; 5-minute confirm timeout → `false`; 30-minute expiry → `open` `null` and confirmation `false`; 1-minute grace after finish; unknown token and wrong-length token → `null`; `status()` never contains a token for an expired session.
- [ ] **Step 2: Run** the three test files — expect failures.
- [ ] **Step 3: Implement**, moving the logic out of `src/login.js` rather than copying it.
- [ ] **Step 4: Run** `npm test` — all pass.
- [ ] **Step 5: Commit** `feat: shared QR login and admin login sessions`.

---

### Task 6: Admin HTTP server

**Files:**
- Create: `src/admin-server.js`
- Test: `test/admin-server.test.js`

**Interfaces:**
- Consumes: `createAuth` (Task 4); `listTenants`, `addTenant`, `setClaudeCredential` (Task 2); `credentialKind`, `checkCredential` (Task 3); `createLoginSessions` (Task 5).
- Produces: `createAdminServer({ dataDir, publicUrl, auth, sessions, checkCredential, claudeBin = "claude" }): http.Server` (not listening).

**Routes** (anything else → 404; wrong method → 404):

| Method, path | Auth | Behaviour |
|---|---|---|
| `GET /admin` | no | Without a valid session cookie: login form. With one: dashboard. `?msg=<code>` shows the fixed text for a known code, nothing for an unknown one. |
| `GET /admin/state` | yes | JSON `sessions.status()` without the `token` field; 401 without a session. |
| `POST /admin/login` | no | Field `password`. Success → `Set-Cookie: sid=<id>; HttpOnly; Secure; SameSite=Strict; Path=/admin; Max-Age=43200` and 303 to `/admin`. Failure → 303 to `/admin?msg=bad-login` or `?msg=locked`. |
| `POST /admin/logout` | yes | `auth.logout`, expire the cookie, 303 to `/admin`. |
| `POST /admin/tenants` | yes | Fields `name`, `healthcheckUrl` (trimmed) → `addTenant`; 303 with `msg=added` or `msg=add-failed`. |
| `POST /admin/tenants/<name>/claude` | yes | Field `credential` (trimmed). `credentialKind` null → `msg=bad-prefix`. Else `checkCredential({ kind, value, bin: claudeBin, configDir: <dataDir>/<name>/claude })`; not ok → `msg=check-failed-<n>` where `<n>` indexes a fixed list of the reason strings; ok → `setClaudeCredential`, `msg=claude-saved`. |
| `POST /admin/tenants/<name>/qr` | yes | `sessions.create(name)` for an existing tenant → 303 `msg=qr-created`; refused → `msg=qr-busy`. |
| `POST /admin/tenants/<name>/confirm` | yes | Field `decision` = `save` or `cancel` → `sessions.decide`; `msg=confirmed` / `msg=cancelled` / `msg=nothing-to-confirm`. |
| `GET /q/<token>`, `/q/<token>/qr.png`, `/q/<token>/state` | no | `sessions.open(token)`; `null` → 404; else `page.handle(req, res, path)`. |

**Rules:**
- Every `POST` requires an `Origin` header equal to `new URL(publicUrl).origin`, else 403 — checked before anything else, including for `/admin/login`.
- Every authenticated route without a valid session: `GET` → as in the table; `POST` → 303 to `/admin` with no side effect.
- Request bodies: `application/x-www-form-urlencoded` only, at most 8 KB (larger → 413 and the connection is closed), malformed percent-encoding → 400.
- `<name>` is percent-decoded then checked with `isTenantName` and against `listTenants`; anything else → 404.
- Dashboard content: one row per bot with name, Zalo session (có/chưa + time), Claude (loại, 4 ký tự cuối, ngày lưu, ngày hết hạn ước tính for Pro), the login state from `sessions.status()`; when a session has a token, the full link `<publicUrl>/q/<token>`; when `confirming`, the display name with "Lưu phiên" and "Hủy" buttons; when `saved`, the text `pm2 restart <name>`. Forms: add bot, set Claude credential (password-type input, `autocomplete="off"`), create QR link, logout. A small inline script polls `/admin/state` every 3 s and reloads the page when the JSON differs from the first response, unless an input has focus or holds text.
- Headers per Global Constraints; CSP additionally has `form-action 'self'` and `frame-ancestors 'none'`.
- No handler logs request bodies. Unexpected errors → 500 with an empty body and `console.error(describeError(e))`.

- [ ] **Step 1: Write failing tests** against a server on port 0 with a temp `dataDir`, real `createAuth` (fixed clock), real `createLoginSessions` with a fake `startLogin`, and a fake `checkCredential`: every authenticated route refuses without a cookie and with a wrong cookie; login sets the cookie with all five attributes; bad password → `bad-login`; sixth attempt → `locked`; `POST` with missing or foreign `Origin` → 403 on every POST route and nothing changes on disk; add bot → directory and `.env` exist; add with a bad name / http URL → `add-failed` and nothing created; credential with bad prefix → not written; check fails → not written and the right message index; check ok → written, other kind removed, dashboard shows last 4 only; the full credential, the healthcheck URL and the password never appear in any response body or `Location` header across the whole test file (one helper asserting this on every response); QR: create → dashboard contains `<publicUrl>/q/<token>`; `GET /q/<token>` → 200 and `startLogin` called once; wrong token → 404; second create → `qr-busy`; confirm save / cancel / nothing; `/admin/state` has no token; body of 9 KB → 413; `%E0%A4%A` in a path or body → 400/404; `HEAD /admin`, `PUT /admin`, `GET /admin/login`, `GET /`, `GET /admin/tenants/x/qr` → 404; `GET /admin/tenants/..%2f..%2fx/qr` style names → 404 and nothing touched; security headers present on a 200, a 303, a 403, a 404 and a 413; unknown `msg` code renders no message and is not reflected.
- [ ] **Step 2: Run** the new test file — expect failures.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` — all pass.
- [ ] **Step 5: Commit** `feat: admin HTTP server`.

---

### Task 7: `npm run admin` command, tunnel and docs

**Files:**
- Create: `src/admin.js`, `src/tunnel.js`
- Modify: `package.json` (script `"admin": "node --disable-warning=ExperimentalWarning src/admin.js"`), `README.md`, `.gitignore` (only if `admin.env` under a non-default `DATA_DIR` would not be covered — `tenants/` already is)
- Test: `test/tunnel.test.js`, `test/admin-cli.test.js`

**Interfaces:**
- Consumes: everything above; `askYesNo`-style terminal input is NOT reused for the password — read it with echo off (see Step 3).
- Produces:
  - `startTunnel({ name, port, spawn = child_process.spawn, onExit }): { stop(): void }` — spawns `cloudflared` with exactly `["tunnel", "run", "--url", "http://127.0.0.1:<port>", name]`, no shell, stdout/stderr ignored; spawn `ENOENT` → `onExit("chưa cài cloudflared")`; any exit → `onExit("cloudflared đã thoát (mã <code>)")`; `stop()` kills the child and suppresses `onExit`.
  - `parseAdminArgs(argv): { mode: "serve"|"set-password", local: boolean }` — `--set-password`, `--local`; anything else throws `Error("tham số không hợp lệ: <arg>")`.
  - `loadAdminSettings(dataDir, { local }): { passwordHash, publicUrl, tunnelName, claudeBin }` — reads `<dataDir>/admin.env`; throws a Vietnamese error naming the missing key and the command that fixes it: `ADMIN_PASSWORD_HASH` → `npm run admin -- --set-password`; without `--local`, `TUNNEL_NAME` / `PUBLIC_URL` (must start with `https://`) → the three `cloudflared tunnel …` setup commands. With `--local`, `publicUrl` is `http://127.0.0.1:<port>` and is filled in by the caller after `listen`.
  - `src/admin.js` (thin, top-level): `process.umask(0o077)`; `--set-password` → prompt twice with echo off, require a match, `hashPassword`, `updateEnvFile(admin.env, { ADMIN_PASSWORD_HASH })`, print `đã đặt mật khẩu admin`, exit 0 (mismatch or too short → message, exit 2); refuses to run when stdin is not a TTY. Serve → settings; `listen(0, "127.0.0.1")`; real `startLogin` = `({ tenant, page, confirm }) => qrLogin({ zalo: new Zalo({ checkUpdate: false, logging: false }), qrPath, credentialsPath, page, confirm })` with paths from `loadConfig(tenant, dataDir)`; start the tunnel unless `--local`; print `Trang admin: <publicUrl>/admin`; tunnel `onExit` → print the reason and exit 1; `SIGINT`/`SIGTERM` → stop tunnel, `sessions.stop()`, close server, exit 0. Settings errors → message, exit 2.
- README gains a section "Trang admin": one-time setup on the deployment machine (Termux: `pkg install cloudflared`; `cloudflared tunnel login`, `tunnel create toine`, `tunnel route dns toine chatbot.tplinh.io.vn`; contents of `admin.env`; `--set-password`), running under pm2 (`pm2 start npm --name admin -- run admin`), what the page can and cannot do, how to get a Pro token (`claude setup-token`, valid one year, paste only into the admin page), `CLAUDE_BIN` for a Termux `proot-distro` wrapper, the two known limits from the spec (Pro token only for the admin's own use; `setup-token` 401 reports), and that `pm2 restart <tên>` is still run by hand after a new login.

- [ ] **Step 1: Write failing tests.** `tunnel`: argument list for a given name/port; `ENOENT` and exit-code messages; `stop()` kills and silences. `admin-cli`: `parseAdminArgs` table; `loadAdminSettings` for a complete file, each missing key (message names the key and the fixing command), `http://` `PUBLIC_URL` rejected, `--local` needing only the hash; and one end-to-end test that builds the server the way `src/admin.js` does with `--local` wiring (export a `buildAdmin({ dataDir, settings, deps })` helper from `src/admin.js`'s sibling module if needed to keep `admin.js` thin) and logs in with a password set through `hashPassword`.
- [ ] **Step 2: Run** the new test files — expect failures.
- [ ] **Step 3: Implement.** Echo-off password input: `readline` on `process.stdin` with the output stream muted while typing (write nothing for typed characters), restore on close; no dependency.
- [ ] **Step 4: Run** `npm test` — all pass. Then run by hand: `DATA_DIR=<temp> npm run admin -- --local` without a password (expect exit 2 and the hint), and report the output.
- [ ] **Step 5: Commit** `feat: npm run admin (tunnel, password setup) + README`.
