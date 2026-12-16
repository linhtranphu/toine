# Admin Enterprise UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restructure the admin page into a sidebar shell, a bot table and one page per bot, with no change in function.

**Architecture:** Still one server-rendered module, `src/admin-server.js`: inline CSS, fixed message codes, same POST paths. Two new GET routes (`/admin/tenants/<name>`, `/admin/system`); bot-scoped POSTs redirect to the bot's page instead of `/admin`.

**Tech Stack:** Node 24, `node:http`, `node:test`. No new dependency, no build step.

**Spec:** `docs/superpowers/specs/2026-12-16-admin-enterprise-ui-design.md`

## Global Constraints

- CSP, security headers, cookie, Origin check, body limits, `esc()` on every value: unchanged.
- POST paths and field names, `/q/*`, `/l/*`, `/zalo/webhook`, `/admin/state`: unchanged.
- A bot's page holds nothing of another bot, no bot list, no add-bot form, no alert-bot token form.
- Vietnamese copy is kept, except sentences that name an old position on the page.
- Mobile breakpoint 720px, CSS only.

## Review Focus

- A bot name with HTML-special or percent-encoded characters in the new `Location` headers and breadcrumb: must be the validated name, escaped in HTML. (Test in Task 2.)
- `GET /admin/tenants/<name>` and `/admin/system` without a cookie: 303 to `/admin`, before any tenant lookup. (Task 2, Task 3.)
- Bot A's page must not contain bot B's name. (Task 2.)
- Auto-refresh must reload the page it is on, never while an input holds text. (Task 2.)
- The list must flag a login waiting for confirmation and a refused alert. (Task 1.)

---

### Task 1: Shell and bot list

**Files:** Modify `src/admin-server.js` (`STYLE`, `shell`, `loginPage`, `dashboard`); Test `test/admin-server.test.js`.

**Interfaces — Produces:**
- `shell(body, at, nav = ADMIN_NAV)`: `ADMIN_NAV = [["bots", "/admin", "Bot"], ["general", "/admin/instructions", "Chỉ dẫn chung"], ["settings", "/admin/settings", "Cấu hình chung"], ["system", "/admin/system", "Hệ thống"]]`. Renders `<aside class="side">` with `<nav aria-label="Trang">`, the current item with `aria-current="page"`, the logout form last.
- `REFRESH`: the poll script as a constant, reloading `location.pathname`.
- `badgeOf(t)`: `[class, text]` — the existing four states.

- [ ] Step 1: Test "danh sách bot": after adding `a` and `b`, `GET /admin` has a `<table`, a link `href="/admin/tenants/a"`, no `name="credential"`, no `name="token"`, `nav` marks Bot current; with a `confirming` login the row holds `Chờ xác nhận`; after `markAlertFailed` (alerts enabled) the row holds `Cảnh báo lỗi`.
- [ ] Step 2: Run `npm test -- test/admin-server.test.js`; the new test fails.
- [ ] Step 3: Implement the shell, the styles and the table (columns Tên · Trạng thái · Phiên Zalo · Claude · Cảnh báo when enabled; empty state; add-bot card under it).
- [ ] Step 4: The new test passes (older ones may still fail until Task 2).

### Task 2: Bot overview page and redirects

**Files:** Modify `src/admin-server.js` (`row` → `overviewPage(name, msg)`, `TABS`, `botHead`, `post`, `handle`); Test same file.

**Interfaces — Consumes:** `shell`, `REFRESH`, `badgeOf`. **Produces:** `botUrl(name)` = `/admin/tenants/${encodeURIComponent(name)}`; `TABS` first entry `["", "Tổng quan"]`; `botHead(t, at, msg)` renders breadcrumb, badge, restart button, tabs (Chỉ dẫn / Cấu hình carry ` (riêng)`).

- [ ] Step 1: Tests: `GET /admin/tenants/a` → 200 with the sections Trạng thái, Phiên Zalo, Claude, `Vùng nguy hiểm`, and without the text of bot `b`'s name (`khac-bot`); no cookie → 303 `/admin`; unknown name → 404. Every bot-scoped POST (`claude`, `qr`, `confirm`, `restart`, `newlink`, `alertcode`, `alerttoggle`, failed `delete`) → `Location` starts with `/admin/tenants/a?msg=`; successful delete → `/admin?msg=deleted`; add → `/admin/tenants/<new>?msg=added`. The page's script contains `location.pathname`.
- [ ] Step 2: Run; they fail.
- [ ] Step 3: Implement. In `post`, a local `back = (msg) => send(res, 303, { Location: `${botUrl(name)}?msg=${msg}` })` replaces `redirect(res, …)` for tenant routes.
- [ ] Step 4: Update the older tests that read the bot card from `/admin` to read `/admin/tenants/<name>`, and their expected `Location`. `npm test` green.

### Task 3: System page, copy, README

**Files:** Modify `src/admin-server.js` (`systemPage(msg)`, `/admin/zalobot` redirect, `MESSAGES`), `README.md`; Test same file.

- [ ] Step 1: Tests: `GET /admin/system` → 200 with the token form, 303 without a cookie; `POST /admin/zalobot` → `Location` starts with `/admin/system?msg=`.
- [ ] Step 2: Run; they fail.
- [ ] Step 3: Implement; fix `MESSAGES` entries `confirmed`, `alert-code`, `zalobot-saved` and the README sentences that name old positions.
- [ ] Step 4: `npm test` green; `npm run admin -- --local` and look at each page, wide and narrow.
