# Giai đoạn 1: kết nối và lưu tin — Implementation Plan

> **LỖI THỜI — KHÔNG THỰC HIỆN.** Plan này viết theo spec bản 1. Spec bản 2 đã bỏ watchdog, đổi cách bù tin, tách lệnh login. Viết lại plan sau khi spec bản 2 được duyệt.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Một bot Zalo cho mỗi đối tác, giữ kết nối, lưu mọi tin nhắn group không sót không trùng, và thông báo Telegram khi rớt.

**Architecture:** Một tiến trình Node cho mỗi đối tác (`node src/main.js <tên>`), đọc cấu hình và ghi dữ liệu trong `tenants/<tên>/`. Logic thuần (cấu hình, lưu tin, thông báo, tiếp nhận tin, watchdog) tách khỏi phần nối Zalo để test được không cần tài khoản thật. Khi kết nối hỏng hẳn, tiến trình thông báo rồi thoát; pm2 khởi động lại có giãn cách.

**Tech Stack:** Node 24 (ESM, JavaScript thuần, không build), `zca-js` 2.4.x (phụ thuộc duy nhất), `node:sqlite`, `node:test`, `fetch` có sẵn cho Telegram và healthchecks.io, pm2 để giữ tiến trình.

**Spec:** `docs/superpowers/specs/2026-12-03-zalo-task-bot-design.md` (phần Giai đoạn 1)

## Global Constraints

- Không thêm phụ thuộc npm nào ngoài `zca-js`.
- Bí mật và dữ liệu chỉ nằm trong `tenants/<tên>/` (đã có trong `.gitignore`): `.env`, `credentials.json`, `messages.sqlite`, `qr.png`. Không log cookie hay token.
- Thư mục gốc dữ liệu: `process.env.DATA_DIR ?? "tenants"`.
- `notify()` không bao giờ ném lỗi và không bao giờ làm dừng việc lưu tin.
- Lưu tin trước, mọi việc khác sau.
- Mọi tin báo bắt đầu bằng `[<tên đối tác>]`.
- Giai đoạn này không có LLM, không phân quyền, không trả lời tin nhắn.

## Review Focus

1. Telegram không gọi được (mất mạng, token sai) → bot vẫn chạy, vẫn lưu tin, lỗi chỉ ra log. (Task 3)
2. Tin không phải văn bản (`content` là object: ảnh, file, sticker) → vẫn lưu, `text` là `null`, `raw` đầy đủ. (Task 2)
3. Cùng một tin đến hai lần (bù tin chồng lên tin trực tiếp) → đúng một bản ghi. (Task 2)
4. Ghi SQLite lỗi (đĩa đầy, file bị khóa) → báo một lần qua `notify`, tin sau vẫn được thử ghi, tiến trình không chết. (Task 4)
5. Tên đối tác sai hoặc độc hại (`../x`, rỗng, thư mục không tồn tại, thiếu biến bắt buộc) → thoát ngay với thông báo nói rõ thiếu gì. (Task 1)

---

### Task 1: Khung dự án và cấu hình

**Files:**
- Create: `package.json`, `tenant.env.example`, `src/config.js`
- Test: `test/config.test.js`

**Interfaces:**
- Produces: `loadConfig(tenantName: string, dataDir?: string) → { name, dir, dbPath, credentialsPath, qrPath, backupDir, telegramToken, telegramChatIds: string[], healthcheckUrl: string | null }`. Ném `Error` có thông báo rõ khi không hợp lệ.

- [ ] **Step 1:** Tạo `package.json`: `"type": "module"`, `"engines": {"node": ">=24"}`, scripts `"start": "node src/main.js"`, `"test": "node --test"`; chạy `npm install zca-js`.
- [ ] **Step 2:** Tạo `tenant.env.example` với `TELEGRAM_BOT_TOKEN=`, `TELEGRAM_CHAT_ID=` (nhiều id cách nhau dấu phẩy), `HEALTHCHECK_URL=` (tùy chọn).
- [ ] **Step 3: Viết test thất bại** trong `test/config.test.js` (dùng thư mục tạm `fs.mkdtempSync`):

```js
test("đọc cấu hình hợp lệ", () => {
  // tenants/acme/.env: TELEGRAM_BOT_TOKEN=t, TELEGRAM_CHAT_ID=1, 2
  const c = loadConfig("acme", tmp);
  assert.equal(c.name, "acme");
  assert.deepEqual(c.telegramChatIds, ["1", "2"]);
  assert.equal(c.healthcheckUrl, null);
  assert.equal(c.dbPath, path.join(tmp, "acme", "messages.sqlite"));
});
test("từ chối tên không hợp lệ", () => {
  for (const bad of ["", "../x", "a/b", "a b", undefined])
    assert.throws(() => loadConfig(bad, tmp), /tên đối tác/);
});
test("thư mục không tồn tại", () => assert.throws(() => loadConfig("nope", tmp), /không tìm thấy/));
test("thiếu biến bắt buộc nêu đúng tên biến", () => {
  // tenants/thieu/.env chỉ có TELEGRAM_BOT_TOKEN
  assert.throws(() => loadConfig("thieu", tmp), /TELEGRAM_CHAT_ID/);
});
```

- [ ] **Step 4:** Chạy `npm test` — FAIL vì chưa có `loadConfig`.
- [ ] **Step 5: Viết `loadConfig`** trong `src/config.js`. Tên hợp lệ: `/^[a-z0-9_-]+$/i`. Đọc `.env` bằng `util.parseEnv(fs.readFileSync(...))` (không ghi vào `process.env`, để nhiều test không lẫn nhau). `backupDir` = `<dir>/backups`.
- [ ] **Step 6:** Chạy `npm test` — PASS.
- [ ] **Step 7:** Commit `feat: project scaffold and tenant config`.

### Task 2: Lưu tin

**Files:**
- Create: `src/store.js`
- Test: `test/store.test.js`

**Interfaces:**
- Produces:
  - `toRow(message) → { msg_id, group_id, sender_id, sender_name, ts, type, text, raw } | null` — hàm thuần. Ánh xạ từ `GroupMessage` của zca-js: `msg_id = data.msgId`, `group_id = threadId`, `sender_id = data.uidFrom`, `sender_name = data.dName`, `ts = Number(data.ts)`, `type = data.msgType`, `text = typeof data.content === "string" ? data.content : null`, `raw = JSON.stringify(message)`. Trả `null` nếu thiếu `data.msgId`.
  - `openStore(dbPath) → { save(row): boolean, markUndone(msgId): void, lastMsgId(): string | null, count(): number, backup(destPath): void, close(): void }`. `save` trả `true` nếu chèn mới, `false` nếu đã có.

- [ ] **Step 1: Viết test thất bại** (`openStore(":memory:")`):

```js
const msg = (id, content = "họp 3h nhé") => ({
  type: 1, threadId: "g1", isSelf: false,
  data: { msgId: id, uidFrom: "u1", dName: "An", ts: "1764750000000", msgType: "webchat", content },
});
test("toRow tin văn bản", () => {
  const r = toRow(msg("100"));
  assert.deepEqual({ ...r, raw: undefined },
    { msg_id: "100", group_id: "g1", sender_id: "u1", sender_name: "An",
      ts: 1764750000000, type: "webchat", text: "họp 3h nhé", raw: undefined });
  assert.equal(JSON.parse(r.raw).data.msgId, "100");
});
test("toRow tin không phải văn bản: text null, raw giữ nguyên", () => {
  const r = toRow(msg("101", { href: "http://x/a.jpg" }));
  assert.equal(r.text, null);
  assert.equal(JSON.parse(r.raw).data.content.href, "http://x/a.jpg");
});
test("toRow thiếu msgId trả null", () => assert.equal(toRow({ threadId: "g1", data: {} }), null));
test("lưu trùng chỉ có một bản ghi", () => {
  assert.equal(s.save(toRow(msg("100"))), true);
  assert.equal(s.save(toRow(msg("100"))), false);
  assert.equal(s.count(), 1);
});
test("lastMsgId là tin có ts lớn nhất, null khi trống", () => { /* trống → null; lưu ts 1 và 2 → id của ts 2 */ });
test("markUndone đánh dấu, không xóa", () => { /* count() không đổi; cột undone = 1 */ });
test("backup tạo file đọc lại được với cùng count", () => { /* store trên file tạm */ });
```

- [ ] **Step 2:** Chạy `npm test` — FAIL.
- [ ] **Step 3: Viết `src/store.js`** bằng `node:sqlite` (`DatabaseSync`). Bảng `messages(msg_id TEXT PRIMARY KEY, group_id TEXT, sender_id TEXT, sender_name TEXT, ts INTEGER, type TEXT, text TEXT, raw TEXT NOT NULL, undone INTEGER NOT NULL DEFAULT 0)`, chỉ mục `(group_id, ts)`. Bật `PRAGMA journal_mode = WAL`. `save` dùng `INSERT OR IGNORE` và trả `changes === 1`. `backup` dùng `VACUUM INTO ?` (an toàn khi đang ghi, khác với copy file).
- [ ] **Step 4:** Chạy `npm test` — PASS.
- [ ] **Step 5:** Commit `feat: message store with dedup and backup`.

### Task 3: Thông báo

**Files:**
- Create: `src/notify.js`
- Test: `test/notify.test.js`

**Interfaces:**
- Consumes: các trường `name`, `telegramToken`, `telegramChatIds` của `loadConfig`.
- Produces: `createNotifier({ tenant, token, chatIds, fetch = globalThis.fetch, now = Date.now }) → notify(text: string): Promise<void>`.

- [ ] **Step 1: Viết test thất bại** (fetch giả ghi lại lời gọi):

```js
test("gửi tới mọi chat, có tiền tố tên đối tác", async () => {
  await notify("mất kết nối");
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /bot.*TOKEN.*\/sendMessage$/);
  assert.equal(JSON.parse(calls[0].body).text, "[acme] mất kết nối");
});
test("fetch ném lỗi hoặc trả 401: notify không ném", async () => {
  await assert.doesNotReject(createNotifier({ ...opts, fetch: async () => { throw new Error("net"); } })("x"));
  await assert.doesNotReject(createNotifier({ ...opts, fetch: async () => ({ ok: false, status: 401 }) })("x"));
});
test("cùng nội dung trong 60 giây chỉ gửi một lần; sau 60 giây gửi lại", async () => { /* now giả */ });
test("nội dung khác nhau trong 60 giây đều được gửi", async () => {});
```

- [ ] **Step 2:** Chạy `npm test` — FAIL.
- [ ] **Step 3: Viết `createNotifier`.** POST JSON `{ chat_id, text }` tới `https://api.telegram.org/bot<token>/sendMessage`, `AbortSignal.timeout(10_000)`. Lỗi chỉ `console.error` (không in token). Chống dồn dập: `Map<text, thời điểm gửi cuối>`.
- [ ] **Step 4:** Chạy `npm test` — PASS.
- [ ] **Step 5:** Commit `feat: telegram notifier`.

### Task 4: Tiếp nhận tin và watchdog

**Files:**
- Create: `src/ingest.js`, `src/watchdog.js`
- Test: `test/ingest.test.js`, `test/watchdog.test.js`

**Interfaces:**
- Consumes: `toRow`, `store.save`, `store.markUndone`, `notify`.
- Produces:
  - `createIngest({ store, notify, toRow }) → { message(msg): void, oldMessages(msgs: object[]): void }`. Chỉ nhận tin group (`msg.type === 1`, tức `ThreadType.Group`); bỏ qua tin `toRow` trả `null`.
  - `createWatchdog({ timeoutMs, onStale, now = Date.now }) → { touch(): void, check(): void }`. `check()` gọi `onStale()` nếu đã quá `timeoutMs` kể từ `touch()` gần nhất, rồi tự `touch()` để không gọi lặp.

- [ ] **Step 1: Viết test thất bại:**

```js
// ingest
test("tin group được lưu; tin riêng (type 0) bị bỏ qua", () => {});
test("oldMessages lưu từng tin; tin đã có không nhân đôi", () => {});
test("store.save ném lỗi: không ném ra ngoài, notify được gọi với /lỗi ghi/, tin kế tiếp vẫn được thử lưu", () => {});
test("tin thiếu msgId: không lưu, không ném", () => {});
// watchdog
test("chưa quá hạn: không gọi onStale", () => {});
test("quá hạn: gọi onStale đúng một lần cho đến khi quá hạn lần nữa", () => {});
test("touch() đặt lại đồng hồ", () => {});
```

- [ ] **Step 2:** Chạy `npm test` — FAIL.
- [ ] **Step 3:** Viết hai file. Trong `ingest`, bọc mỗi lần `save` bằng `try/catch`; khi lỗi gọi `notify("lỗi ghi tin: " + err.message)` (chống dồn dập đã có trong notifier).
- [ ] **Step 4:** Chạy `npm test` — PASS.
- [ ] **Step 5:** Commit `feat: ingest and watchdog`.

### Task 5: Nối Zalo và chạy thật

**Files:**
- Create: `src/zalo.js`, `src/main.js`, `README.md`

**Interfaces:**
- Consumes: mọi thứ ở Task 1–4.
- Produces: `login(config, notify) → Promise<API>` trong `src/zalo.js`; `src/main.js` là điểm chạy, nhận tên đối tác từ `process.argv[2]`.

Phần này phụ thuộc Zalo thật nên không có test tự động; kiểm bằng tay ở Step 4.

- [ ] **Step 1: Viết `login`.**
  - Có `credentials.json` → `new Zalo({ selfListen: true, checkUpdate: false }).login(credentials)`.
  - Không có, hoặc login bằng cookie ném lỗi → `notify("cần quét QR: " + config.qrPath)` rồi `zalo.loginQR({ qrPath: config.qrPath }, callback)`. Trong callback: `QRCodeGenerated` → `await event.actions.saveToFile()`; `QRCodeExpired` và `QRCodeDeclined` → `event.actions.retry()`; `GotLoginInfo` → ghi `event.data` vào `credentials.json`.
  - Login xong xóa `qr.png`.
- [ ] **Step 2: Viết `main.js`** theo thứ tự:
  1. `loadConfig` → `createNotifier` → `openStore` → `createIngest`. Lỗi cấu hình: in ra, `process.exit(2)`.
  2. `login`. Thất bại: `notify("login thất bại: ...")`, `process.exit(1)`.
  3. Đăng ký sự kiện trên `api.listener`:
     - `message` → `watchdog.touch()`, `ingest.message(msg)`
     - `old_messages` → `watchdog.touch()`, `ingest.oldMessages(msgs)`
     - `undo` → `console.log` nguyên sự kiện (xem Step 5), rồi `store.markUndone(...)`
     - `connected` → `watchdog.touch()`; `api.listener.requestOldMessages(ThreadType.Group, store.lastMsgId())`; nếu trước đó đã rớt thì `notify("đã kết nối lại")`
     - `disconnected` → ghi nhớ đã rớt, `notify("mất kết nối, đang thử lại (mã " + code + ")")`
     - `closed` → `notify("kết nối đóng hẳn (mã " + code + "), khởi động lại")`, `process.exit(1)`
     - `error` → `notify("lỗi listener: " + message)`
  4. `api.listener.start({ retryOnClose: true })`.
  5. Watchdog: `timeoutMs` 30 phút, `setInterval(check, 60_000)`. `onStale`: `api.listener.stop()` rồi `start({ retryOnClose: true })`, chỉ ghi log; nếu sau 60 giây chưa có `connected` thì `notify("không kết nối lại được")` và `process.exit(1)`.
  6. Healthcheck: nếu có `healthcheckUrl`, `fetch` mỗi 5 phút, nuốt lỗi.
  7. Sao lưu: mỗi 24 giờ `store.backup(<backupDir>/<YYYY-MM-DD>.sqlite)`, xóa bớt để còn 7 file mới nhất.
  8. `SIGINT`/`SIGTERM`: `store.close()`, thoát 0, không thông báo.
  9. `uncaughtException`/`unhandledRejection`: `notify`, thoát 1.
- [ ] **Step 3: Viết `README.md`:** tạo đối tác (`mkdir tenants/<tên>`, chép `tenant.env.example` thành `.env`), chạy thử (`npm start -- <tên>`), gửi `tenants/<tên>/qr.png` cho đối tác quét, chạy lâu dài (`pm2 start src/main.js --name <tên> --exp-backoff-restart-delay=5000 -- <tên>`), và cảnh báo: không mở Zalo Web/PC bằng tài khoản bot.
- [ ] **Step 4: Kiểm bằng tay với tài khoản phụ.** Chạy `npm start -- test`, quét QR. Kỳ vọng: có `credentials.json`; gửi 3 tin vào một group → `SELECT count(*) FROM messages` tăng 3; chạy lại không cần QR.
- [ ] **Step 5:** Đối chiếu một tin group thật và một sự kiện `undo` thật trong log với ánh xạ của `toRow` và tham số `markUndone`. Sai trường nào thì sửa `toRow`, test của nó, và lời gọi `markUndone`.
- [ ] **Step 6:** Commit `feat: zalo login, listener wiring, backup, healthcheck`.

### Task 6: Đo thực tế và chốt giai đoạn 1

**Files:**
- Modify: `docs/superpowers/specs/2026-12-03-zalo-task-bot-design.md` (thêm mục "Kết quả đo")

Không viết code mới trừ khi phép đo chỉ ra lỗi. Ghi từng kết quả vào spec.

- [ ] **Step 1: QR sống bao lâu.** Bấm giờ từ lúc có `qr.png` đến lúc bị thay.
- [ ] **Step 2: Bù tin lấy lùi được bao xa.** Dừng bot 5 phút, 1 giờ, 8 giờ; mỗi lần gửi tin đánh số vào group trong lúc bot tắt; bật lại, đếm tin được bù. Ghi lại cả cách `old_messages` phân trang (một lần hay nhiều lần, có cần gọi tiếp với `lastMsgId` cũ hơn không). Nếu chỉ bù được một trang: thêm vòng gọi tiếp cho đến khi gặp tin đã có, kèm test trong `test/ingest.test.js`.
- [ ] **Step 3: Ba bài thử rớt**, mỗi bài phải có tin Telegram và không sót tin: (a) tắt mạng 5 phút; (b) mở Zalo Web bằng tài khoản bot; (c) `pm2 stop` 10 phút — kỳ vọng healthchecks.io báo.
- [ ] **Step 4: Chạy 7 ngày** dưới pm2. Mỗi ngày đối chiếu số tin của một group với `SELECT count(*) ... WHERE group_id = ? AND ts BETWEEN ? AND ?`. Ghi số lần watchdog khởi động lại listener; nếu đêm nào cũng kích hoạt nhiều lần thì chỉnh `timeoutMs`.
- [ ] **Step 5:** Commit `docs: phase 1 measurements`.
