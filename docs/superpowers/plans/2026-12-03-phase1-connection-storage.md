# Giai đoạn 1: kết nối và lưu tin — Implementation Plan (bản 2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Một bot Zalo cho mỗi đối tác, lưu mọi tin nhắn group không sót không trùng, tự bù tin đã lỡ, và báo (tạm thời qua healthchecks.io) khi kết nối có vấn đề.

**Architecture:** Mỗi đối tác một tiến trình Node đọc/ghi trong `<DATA_DIR>/<tên>/`. Hai lệnh: `login` (chạy tay, quét QR) và `run` (chạy lâu dài dưới pm2). Bot không tự viết logic kết nối lại: thư viện tự ping và thử lại, hỏng hẳn thì thoát cho pm2 chạy lại. Một hàm đối soát theo từng group vừa bù tin đã lỡ vừa phát hiện kết nối "điếc". Logic thuần tách khỏi phần nối Zalo để test không cần tài khoản thật.

**Tech Stack:** Node 24 (ESM, JavaScript thuần, không build), `zca-js` 2.4.x (phụ thuộc duy nhất), `node:sqlite`, `node:test`, `fetch` có sẵn, pm2.

**Spec:** `docs/superpowers/specs/2026-12-03-zalo-task-bot-design.md` (bản 2, phần giai đoạn 1)

## Global Constraints

- Không thêm phụ thuộc npm nào ngoài `zca-js`.
- Thư mục gốc dữ liệu: `process.env.DATA_DIR ?? "tenants"`. Bí mật và dữ liệu chỉ nằm trong `<DATA_DIR>/<tên>/`.
- Không ghi cookie, token, hay nội dung tin nhắn ra log.
- Lưu tin trước, mọi việc khác sau. Một tin lỗi không làm rơi tin khác.
- `notify()` không bao giờ ném lỗi. Mọi tin báo bắt đầu bằng `[<tên đối tác>]`.
- Không gọi `listener.stop()` rồi `start()` lại ở bất cứ đâu.
- Mã thoát: `0` dừng chủ động; `1` lỗi tạm, pm2 chạy lại; `2` cần người xử lý (cấu hình sai, phiên hỏng), pm2 không chạy lại.
- Trước mọi `process.exit` khác 0: `await` thông báo, tối đa 10 giây.
- Giai đoạn này không có LLM, không phân quyền, không gửi tin nhắn Zalo nào.

## Review Focus

1. Kênh thông báo không gọi được → bot vẫn lưu tin, không ném lỗi; nhịp sống ngừng nên healthchecks.io tự báo. (Task 8)
2. Tin không phải văn bản, tin thiếu mã, tin thu hồi → không ném lỗi, lưu đúng dạng. (Task 2)
3. Lỗ hổng nằm phía sau những tin trực tiếp mới hơn (bot rớt 10 phút rồi nhận tin mới) → đối soát vẫn lấp được. (Task 4)
4. Group bot vừa được add vào (chưa có tin nào trong bảng) → lịch sử được nạp mà không bị coi là kết nối "điếc"; một group lỗi không chặn các group khác. (Task 4)
5. Tiến trình bị giết giữa lúc ghi `credentials.json` → file cũ còn nguyên, không mất phiên. (Task 5)

---

### Task 1: Khung dự án và cấu hình

> Phần cấu hình Telegram ở đây đã bị Task 8 gỡ bỏ: `.env` chỉ còn `HEALTHCHECK_URL`.

**Files:**
- Create: `package.json`, `tenant.env.example`, `src/config.js`
- Test: `test/config.test.js`

**Interfaces:**
- Produces: `loadConfig(tenantName, dataDir = process.env.DATA_DIR ?? "tenants") → { name, dir, dbPath, credentialsPath, qrPath, backupDir, telegramToken, telegramChatIds: string[], healthcheckUrl }`. Ném `Error` có thông báo rõ khi không hợp lệ.

- [ ] **Step 1:** `package.json`: `"type": "module"`, `"engines": {"node": ">=24"}`, scripts `"start": "node src/run.js"`, `"login": "node src/login.js"`, `"test": "node --test"`. Chạy `npm install zca-js`.
- [ ] **Step 2:** `tenant.env.example`: `TELEGRAM_BOT_TOKEN=`, `TELEGRAM_CHAT_ID=` (nhiều id cách nhau dấu phẩy), `HEALTHCHECK_URL=`.
- [ ] **Step 3: Viết test thất bại** (thư mục tạm `fs.mkdtempSync`):

```js
test("đọc cấu hình hợp lệ", () => {
  // <tmp>/acme/.env: TELEGRAM_BOT_TOKEN=t  TELEGRAM_CHAT_ID=1, 2  HEALTHCHECK_URL=https://hc/x
  const c = loadConfig("acme", tmp);
  assert.equal(c.name, "acme");
  assert.deepEqual(c.telegramChatIds, ["1", "2"]);
  assert.equal(c.dbPath, path.join(tmp, "acme", "messages.sqlite"));
  assert.equal(c.credentialsPath, path.join(tmp, "acme", "credentials.json"));
  assert.equal(c.backupDir, path.join(tmp, "acme", "backups"));
});
test("từ chối tên không hợp lệ", () => {
  for (const bad of ["", "../x", "a/b", "a b", undefined])
    assert.throws(() => loadConfig(bad, tmp), /tên đối tác/);
});
test("thư mục không tồn tại", () => assert.throws(() => loadConfig("nope", tmp), /không tìm thấy/));
test("thiếu từng biến bắt buộc thì nêu đúng tên biến", () => {
  for (const key of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "HEALTHCHECK_URL"])
    assert.throws(() => loadConfig(tenantMissing(key), tmp), new RegExp(key));
});
```

- [ ] **Step 4:** `npm test` — FAIL (chưa có `loadConfig`).
- [ ] **Step 5: Viết `loadConfig`.** Tên hợp lệ: `/^[a-z0-9_-]+$/i`. Đọc `.env` bằng `util.parseEnv(fs.readFileSync(...))`, không ghi vào `process.env`.
- [ ] **Step 6:** `npm test` — PASS.
- [ ] **Step 7:** Commit `feat: project scaffold and tenant config`.

### Task 2: Lưu tin và sao lưu

**Files:**
- Create: `src/store.js`
- Test: `test/store.test.js`

**Interfaces:**
- Produces:
  - `toRow(message) → row | { undoOf: string, group_id: string } | null` — hàm thuần, nhận `GroupMessage` của zca-js.
    - Thường: `{ group_id: threadId, msg_id: String(data.msgId), sender_id: data.uidFrom, sender_name: data.dName, ts: Number(data.ts), type: data.msgType, text: typeof data.content === "string" ? data.content : null, raw: JSON.stringify(message) }`.
    - `data.msgType === "chat.undo"` và có `data.content.globalMsgId` → `{ undoOf: String(data.content.globalMsgId), group_id: threadId }`.
    - Thiếu `data.msgId` hoặc `threadId` → `null`.
  - `openStore(dbPath) → { save(row, source: "live" | "backfill"): boolean, markUndone(groupId, msgId): void, verifiedTs(groupId): number | null, setVerifiedTs(groupId, ts): void, count(groupId?): number, backup(destPath): void, close(): void }`. `save` trả `true` khi chèn mới.
  - `backupIfDue(store, backupDir, today: string /* YYYY-MM-DD */, keep = 7) → boolean` — tạo `<backupDir>/<today>.sqlite` nếu chưa có, rồi xóa bớt để còn `keep` file mới nhất theo tên.

- [ ] **Step 1: Viết test thất bại** (`openStore(":memory:")`, riêng backup dùng file tạm):

```js
const msg = (id, { content = "họp 3h nhé", g = "g1", ts = "1764750000000", msgType = "webchat" } = {}) => ({
  type: 1, threadId: g, isSelf: false,
  data: { msgId: id, uidFrom: "u1", dName: "An", ts, msgType, content },
});
test("toRow tin văn bản", () => {
  const { raw, ...r } = toRow(msg("100"));
  assert.deepEqual(r, { group_id: "g1", msg_id: "100", sender_id: "u1", sender_name: "An",
    ts: 1764750000000, type: "webchat", text: "họp 3h nhé" });
  assert.equal(JSON.parse(raw).data.msgId, "100");
});
test("toRow tin không phải văn bản: text null, raw giữ nguyên", () => {
  const r = toRow(msg("101", { content: { href: "http://x/a.jpg" } }));
  assert.equal(r.text, null);
  assert.equal(JSON.parse(r.raw).data.content.href, "http://x/a.jpg");
});
test("toRow tin thu hồi", () => assert.deepEqual(
  toRow(msg("102", { msgType: "chat.undo", content: { globalMsgId: 100 } })), { undoOf: "100", group_id: "g1" }));
test("toRow thiếu msgId hoặc threadId trả null", () => {
  assert.equal(toRow({ threadId: "g1", data: {} }), null);
  assert.equal(toRow({ data: { msgId: "1" } }), null);
});
test("lưu trùng trong cùng group chỉ một bản ghi; source giữ của lần đầu", () => {
  assert.equal(s.save(toRow(msg("100")), "live"), true);
  assert.equal(s.save(toRow(msg("100")), "backfill"), false);
  assert.equal(s.count(), 1);
});
test("cùng msg_id ở hai group là hai bản ghi", () => {
  s.save(toRow(msg("100")), "live"); s.save(toRow(msg("100", { g: "g2" })), "live");
  assert.equal(s.count(), 2); assert.equal(s.count("g2"), 1);
});
test("verifiedTs: null khi chưa đặt; setVerifiedTs rồi đọc lại; đặt lần hai ghi đè; riêng từng group", () => {});
test("markUndone đánh dấu, không xóa; mã không tồn tại thì không ném", () => {});
test("backupIfDue: tạo khi chưa có, bỏ qua khi đã có, giữ 7 file mới nhất", () => {
  // tạo sẵn 8 file 2026-11-20..27.sqlite; backupIfDue(s, dir, "2026-12-03") → true, còn 7 file, có 2026-12-03, mất 2 file cũ nhất
  // gọi lần hai cùng ngày → false, không ném
});
```

- [ ] **Step 2:** `npm test` — FAIL.
- [ ] **Step 3: Viết `src/store.js`** bằng `DatabaseSync` của `node:sqlite`. Bảng `messages(group_id TEXT, msg_id TEXT, sender_id TEXT, sender_name TEXT, ts INTEGER, type TEXT, text TEXT, raw TEXT NOT NULL, undone INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL, PRIMARY KEY (group_id, msg_id))`, chỉ mục `(group_id, ts)`. Bảng `sync(group_id TEXT PRIMARY KEY, verified_ts INTEGER NOT NULL)` cho mốc đã đối soát. `PRAGMA journal_mode = WAL`. `save` dùng `INSERT OR IGNORE`, trả `changes === 1`. `backup` dùng `VACUUM INTO ?`.
- [ ] **Step 4:** `npm test` — PASS.
- [ ] **Step 5:** Commit `feat: message store with dedup and daily backup`.

### Task 3: Thông báo

> **Đã thay thế bởi Task 8** (chủ dự án bỏ Telegram, tạm thời thông báo qua healthchecks.io). Phần dưới chỉ còn là lịch sử.

**Files:**
- Create: `src/notify.js`
- Test: `test/notify.test.js`

**Interfaces:**
- Produces: `createNotifier({ tenant, token, chatIds, fetch = globalThis.fetch, now = Date.now }) → notify`, với `notify(text): Promise<void>` và `notify.photo(pngBuffer, caption): Promise<void>`.

- [ ] **Step 1: Viết test thất bại** (fetch giả ghi lại lời gọi):

```js
test("gửi tới mọi chat, có tiền tố tên đối tác", async () => {
  await notify("mất kết nối");
  assert.equal(calls.length, 2);
  assert.ok(calls[0].url.endsWith("/botTOKEN/sendMessage"));
  assert.equal(JSON.parse(calls[0].body).text, "[acme] mất kết nối");
});
test("fetch ném lỗi hoặc trả 401: notify không ném", async () => {});
test("cùng nội dung trong 60 giây chỉ gửi một lần; sau 60 giây gửi lại; nội dung khác thì gửi ngay", async () => {});
test("tin gửi hỏng được gửi lại, đúng thứ tự, trước tin kế tiếp khi mạng có lại", async () => {
  // fetch hỏng: notify("a"), notify("b"); fetch chạy lại: notify("c") → mỗi chat nhận a, b, c
});
test("hàng đợi tối đa 20 tin, bỏ tin cũ nhất", async () => {});
test("photo gửi multipart tới /sendPhoto với caption có tiền tố; lỗi không ném", async () => {});
```

- [ ] **Step 2:** `npm test` — FAIL.
- [ ] **Step 3: Viết `createNotifier`.** `sendMessage`: POST JSON `{ chat_id, text }` tới `https://api.telegram.org/bot<token>/sendMessage`. `sendPhoto`: `FormData` với `chat_id`, `caption`, `photo` là `Blob` PNG. Mọi lời gọi có `AbortSignal.timeout(10_000)`. Lỗi chỉ `console.error` thông điệp lỗi, không in URL (URL chứa token). Ảnh không vào hàng đợi gửi lại (QR hết hạn sau 100 giây).
- [ ] **Step 4:** `npm test` — PASS.
- [ ] **Step 5:** Commit `feat: telegram notifier with retry queue`.

### Task 4: Đối soát bù tin

**Files:**
- Create: `src/reconcile.js`
- Test: `test/reconcile.test.js`

**Interfaces:**
- Consumes: `toRow`, `store.save`, `store.markUndone`, `store.verifiedTs`, `store.setVerifiedTs`; từ zca-js: `api.getAllGroups() → { gridVerMap: { [groupId]: string } }`, `api.getCloudMessage(groupId, lastMsgId?, { isOld }) → { groupMsgs: GroupMessage[], lastMsgId, hasMore: 0|1, isOld: 0|1, isFiltered: 0|1 }` (một trang tối đa 50 tin, từ mới về cũ; ném `ZaloApiError` mã `-69` khi hết).
- Produces: `reconcile({ api, store, toRow, live: boolean, now = Date.now, sleep, pageDelayMs = 1500, maxAgeMs = 7 * 86_400_000, deafAfterMs = 120_000 }) → Promise<{ inserted: number, deaf: boolean, failedGroups: string[] }>`. Ném lỗi chỉ khi `getAllGroups` hỏng.

- [ ] **Step 1: Viết test thất bại** với API giả (mỗi group là một mảng tin từ mới về cũ, cắt trang 50):

```js
// "mốc" = store.verifiedTs(group): thời điểm mà mọi tin cũ hơn nó đã được đối soát xong
test("group đã đủ tin: một lời gọi, inserted 0", async () => {});
test("lấp lỗ hổng nằm sau tin trực tiếp mới hơn", async () => {
  // cloud: m1..m10 (m10 mới nhất). store có m1..m4 và m9, m10; mốc nằm giữa m4 và m5. → inserted 4 (m5..m8), source "backfill"
});
test("lỗ hổng nằm sau hơn 50 tin trực tiếp mới hơn vẫn được lấp", async () => {
  // cloud 120 tin; store có 60 tin mới nhất; mốc cũ hơn tin thứ 100 → không dừng ở trang 1 dù trang 1 toàn tin đã có; inserted 40+
});
test("lùi nhiều trang, truyền lại lastMsgId và isOld của trang trước", async () => {
  // cloud 120 tin, store rỗng, chưa có mốc → 3 lời gọi, inserted 120
});
test("dừng khi tin cũ nhất của trang đã cũ hơn mốc", async () => { /* cloud 200 tin, mốc nằm trong trang 2 → đúng 2 lời gọi */ });
test("chưa có mốc: lùi tới trần 7 ngày rồi dừng", async () => {});
test("dừng khi hasMore = 0, khi trang rỗng, khi lastMsgId không đổi, khi lỗi mã -69", async () => {});
test("group xong không lỗi: mốc mới = thời điểm bắt đầu lần chạy − deafAfterMs", async () => {});
test("group lỗi giữa chừng: mốc giữ nguyên", async () => {});
test("tin thu hồi trong trang: gọi markUndone, không lưu như tin thường", async () => {});
test("deaf: live = true, group đã có mốc, tìm thấy tin thiếu cũ hơn 2 phút", async () => { /* deaf === true */ });
test("không deaf: tin thiếu mới dưới 2 phút", async () => {});
test("không deaf: live = false", async () => {});
test("không deaf: group mới, chưa có mốc", async () => { /* inserted > 0, deaf === false */ });
test("một group ném lỗi: các group khác vẫn chạy, group lỗi nằm trong failedGroups", async () => {});
test("sleep(pageDelayMs) được gọi giữa các lời gọi API", async () => {});
```

- [ ] **Step 2:** `npm test` — FAIL.
- [ ] **Step 3: Viết `reconcile`** theo thuật toán:

```
groups = Object.keys((await api.getAllGroups()).gridVerMap)
với mỗi groupId, trong try/catch (lỗi mã -69 = dừng bình thường; lỗi khác → failedGroups):
  started = now()
  mark = store.verifiedTs(groupId)                 // null = group mới
  floor = max(mark ?? 0, started - maxAgeMs)
  cursor = undefined; isOld = false
  lặp:
    page = await api.getCloudMessage(groupId, cursor, { isOld })
    oldest = Infinity
    với mỗi m trong page.groupMsgs (try/catch từng tin):
      r = toRow(m); bỏ qua nếu null
      nếu r.undoOf: store.markUndone(r.group_id, r.undoOf); tiếp
      oldest = min(oldest, r.ts)
      nếu store.save(r, "backfill"):
        inserted++
        nếu live && mark !== null && started - r.ts > deafAfterMs: deaf = true
    dừng nếu: page.groupMsgs rỗng | !page.hasMore | oldest < floor | page.lastMsgId === cursor
    cursor = page.lastMsgId; isOld = page.isOld
    await sleep(pageDelayMs)
  store.setVerifiedTs(groupId, started - deafAfterMs)   // chỉ khi group xong không lỗi (kể cả dừng vì -69)
  await sleep(pageDelayMs)
```

Không dừng theo "trang toàn tin đã có": sau khi nối lại, tin trực tiếp mới có thể lấp đầy trang đầu trong khi lỗ hổng nằm ở trang sau.

```
```

- [ ] **Step 4:** `npm test` — PASS.
- [ ] **Step 5:** Commit `feat: per-group reconciliation with deaf detection`.

### Task 5: File phiên đăng nhập

**Files:**
- Create: `src/session.js`
- Test: `test/session.test.js`

**Interfaces:**
- Produces:
  - `loadCredentials(path) → { cookie, imei, userAgent } | null` — `null` khi không có file; ném khi JSON hỏng hoặc thiếu trường.
  - `saveCredentials(path, creds): void` — ghi ra `<path>.tmp` rồi `fs.renameSync` sang `path`.
  - `isAuthError(err) → boolean` — `true` khi `err.name === "ZaloApiError"`; lỗi mạng (`TypeError` của fetch, `AbortError`, mã `ECONNRESET`/`ENOTFOUND`/`ETIMEDOUT`) → `false`.

- [ ] **Step 1: Viết test thất bại:**

```js
test("load: không có file → null", () => {});
test("save rồi load trả lại đúng dữ liệu; không còn file .tmp", () => {});
test("load: JSON hỏng hoặc thiếu imei → ném, thông báo nêu đường dẫn", () => {});
test("ghi dở không phá file cũ", () => {
  // có sẵn file hợp lệ; tạo <path>.tmp chứa rác (giả lập bị giết giữa chừng) → load vẫn trả dữ liệu cũ; save kế tiếp vẫn thành công
});
test("isAuthError", () => {
  assert.equal(isAuthError(Object.assign(new Error("x"), { name: "ZaloApiError" })), true);
  assert.equal(isAuthError(new TypeError("fetch failed")), false);
  assert.equal(isAuthError(Object.assign(new Error("x"), { code: "ENOTFOUND" })), false);
});
```

- [ ] **Step 2:** `npm test` — FAIL.
- [ ] **Step 3:** Viết `src/session.js`.
- [ ] **Step 4:** `npm test` — PASS.
- [ ] **Step 5:** Commit `feat: atomic session file`.

### Task 6: Hai lệnh `login` và `run`

**Files:**
- Create: `src/qr-page.js`, `src/login.js`, `src/run.js`, `README.md`
- Test: `test/qr-page.test.js`

**Interfaces:**
- Consumes: mọi thứ ở Task 1–5 **như code thật trên nhánh, không như chữ trong Task 1–5 ở trên** (đã đổi sau các vòng review): `reconcile` trả `{ inserted, deaf, failedGroups: [{ groupId, error }], truncatedGroups }`; `isAuthError` nhận diện lỗi tên `"ZcaApiError"`; `toRow` nhận diện tin thu hồi qua `content.deleteMsg`; `describeError(e)` trong `src/describe-error.js`; `saveCredentials` ném lỗi khi dữ liệu sai dạng. Tên đối tác lấy từ `process.argv[2]`.

Phụ thuộc Zalo thật nên không có test tự động; kiểm bằng tay ở Step 4–5.

- [ ] **Step 1: Viết trang QR và `src/login.js`.**
  - Tạo `src/qr-page.js` (test: `test/qr-page.test.js`), không import zca-js:
    - `createQrPage({ tenant, token = crypto.randomBytes(16).toString("hex") }) → { server, token, setQr(pngBuffer, attempt), setStatus(status, detail?) }`, `server` là `http.Server` chưa `listen`.
    - `GET /<token>` → 200, HTML tiếng Việt: tên đối tác, thẻ `<img src="/<token>/qr.png?n=...">`, dòng trạng thái; một đoạn script nhỏ gọi `GET /<token>/state` mỗi 2 giây để cập nhật ảnh (đổi `n`) và trạng thái.
    - `GET /<token>/qr.png` → PNG hiện tại (`Cache-Control: no-store`), 404 khi chưa có.
    - `GET /<token>/state` → JSON `{ status, detail, attempt }`; `status` thuộc `waiting | scanned | done | declined | exhausted`.
    - Mọi đường dẫn khác, kể cả sai token → 404 không có nội dung. Chỉ nhận `GET`.
    - Tên hiển thị và tên đối tác được escape HTML trước khi chèn vào trang.
    - Test bằng `server.listen(0, "127.0.0.1")` và `fetch` thật tới cổng đó: đúng token → 200 và có `<img`; sai token, `/`, `POST` → 404; `qr.png` trước `setQr` → 404, sau → đúng bytes và `no-store`; `state` phản ánh `setStatus`; `detail` chứa `<script>` không xuất hiện nguyên dạng trong HTML; không phản hồi nào chứa chữ "cookie".
  - `src/login.js`:
    - `process.umask(0o077)`; `loadConfig`. Lỗi cấu hình: in ra, thoát 2.
    - `createQrPage`, `server.listen(0, "127.0.0.1")`, in `http://127.0.0.1:<cổng>/<token>` và một dòng nhắc đưa cổng này ra HTTPS (xem README).
    - `new Zalo({ checkUpdate: false }).loginQR({ qrPath: config.qrPath }, callback)`:
      - `QRCodeGenerated`: `setQr(Buffer.from(event.data.image, "base64"), lần)`, `setStatus("waiting")`.
      - `QRCodeScanned`: `setStatus("scanned", event.data.display_name)`; ghi nhớ tên hiển thị.
      - `QRCodeExpired`, `QRCodeDeclined`: dưới 10 lần thì `event.actions.retry()`; đủ 10 thì `setStatus("exhausted")`, `event.actions.abort()`.
      - `GotLoginInfo`: giữ `event.data` trong bộ nhớ, **chưa ghi file**.
    - Khi `loginQR` trả về: hỏi ở terminal bằng `node:readline` "Tài khoản vừa đăng nhập: <tên>. Lưu phiên? (y/n)". `y` → `saveCredentials`, `setStatus("done")`, in "đã login"; khác → không ghi gì, `setStatus("declined")`, in "đã hủy".
    - Mọi đường kết thúc: chờ 3 giây cho trang kịp hiện trạng thái cuối, `server.close()`, xóa `qr.png` nếu có. Thoát 0 khi đã lưu, 1 khi không. Lỗi in bằng `describeError(e)`.
- [ ] **Step 2: Viết `src/run.js`** theo thứ tự:
  1. `loadConfig` → `createNotifier` → `openStore`. Lỗi cấu hình: in ra, thoát 2.
  2. Hàm `die(code, text)`: `await Promise.race([notify(text), chờ 10 giây])`, lưu cookie (mục 8), `store.close()`, `process.exit(code)`.
  0. Dòng đầu tiên của cả `run.js` và `login.js`: `process.umask(0o077)` (file phiên, DB, sao lưu không cho người dùng khác trên máy đọc). **Mọi thông điệp lỗi đưa vào `notify` hay log đều qua `describeError(e)` của `src/describe-error.js`** — không bao giờ dùng `e.message` của lỗi từ zca-js (có chỗ thư viện nhét cả ngữ cảnh kèm cookie vào thông điệp).
  3. `loadCredentials`: `null` → `die(2, "cần login lại: chưa có phiên")`; ném lỗi (file hỏng) → `die(2, "cần login lại: file phiên hỏng")`. `new Zalo({ selfListen: true, checkUpdate: false }).login(creds)`; lỗi: `isAuthError` → `die(2, "cần login lại: phiên bị từ chối (" + describeError(e) + ")")`, ngược lại → `die(1, "không kết nối được Zalo: " + describeError(e))`.
  4. `console.log` cấu hình socket máy chủ trả về (`api.getContext().settings.features.socket`), không in gì khác của context.
  5. Sự kiện `api.listener` — mỗi handler bọc `try/catch` toàn bộ, lỗi thì `notify("lỗi xử lý sự kiện: <thông điệp>")`:
     - `message`: chỉ `msg.type === ThreadType.Group`; `r = toRow(msg)`; `undoOf` → `markUndone`; row → `store.save(r, "live")`.
     - `undo`: nếu `undo.isGroup` → `store.markUndone(undo.threadId, String(undo.data.content.globalMsgId))`.
     - `group_event`: nếu `type` thuộc `leave`, `remove_member`, `block_member` và (`isSelf` hoặc `data.updateMembers` chứa `api.getOwnId()`) → `notify("bot đã bị đưa ra khỏi group <threadId>")`.
     - `connected`: `state.connected = true`; hủy hẹn giờ báo rớt; nếu đã báo rớt thì `notify.ok("đã kết nối lại")`; `state.gapPossible = true`; gọi `runReconcile()`.
     - `disconnected`: `state.connected = false`; `state.gapPossible = true`; hẹn 2 phút, nếu vẫn chưa `connected` thì `notify("mất kết nối quá 2 phút (mã <code>)")` và ghi nhớ đã báo.
     - `closed`: mã `3000` → `die(1, "tài khoản đang được mở ở nơi khác (Zalo Web?)")`; mã khác → `die(1, "kết nối đóng hẳn (mã <code>)")`.
     - `error`: `notify("lỗi listener: <thông điệp>")`.
  6. `api.listener.start({ retryOnClose: true })`.
  7. Đối soát: một hàm `runReconcile()`, gọi khi `connected` và mỗi 15 phút (`setInterval`).
     - Không chạy chồng: nếu đang chạy thì ghi nhớ "cần chạy lại" và chạy thêm đúng một lần ngay sau khi lần hiện tại xong (không bỏ qua).
     - `live` = `!state.gapPossible` tại lúc bắt đầu lần chạy; ngay khi bắt đầu thì đặt `state.gapPossible = false`. Nghĩa là: chỉ coi tin thiếu là dấu hiệu "điếc" khi không có lần rớt nào kể từ lần đối soát thành công gần nhất. Lần chạy không thành công (ném lỗi hoặc có `failedGroups`) đặt lại `state.gapPossible = true`.
     - Hạn chót: `Promise.race` với 10 phút (thư viện không đặt timeout cho request). Quá hạn → `die(1, "đối soát treo quá 10 phút")`.
     - Kết quả `deaf` → `die(1, "kết nối điếc: bù được <n> tin lẽ ra phải nhận trực tiếp")`.
     - `truncatedGroups` không rỗng → `notify("bot đã ngừng quá 7 ngày: <k> group có khoảng tin không lấy lại được")`.
     - Thành công = không ném lỗi và `failedGroups` rỗng → `state.reconcileOk = true`, đặt bộ đếm lỗi về 0.
     - Không thành công → `state.reconcileOk = false`, tăng bộ đếm; ghi log số group lỗi và `error` của từng group (đã an toàn, từ `describeError`). Đủ 3 lần liên tiếp → `notify("đối soát thất bại 3 lần liên tiếp: <error đầu tiên>")`. **Không** dùng `isAuthError` ở đây và không thoát: lỗi API bất kỳ không có nghĩa là phiên hỏng; healthcheck ngừng ping sẽ báo.
  8. Lưu cookie mỗi 30 phút và trong `die`: `saveCredentials(path, { ...creds, cookie: api.getCookie().toJSON().cookies })`, bọc `try/catch` — `saveCredentials` từ chối dữ liệu sai dạng và giữ nguyên file cũ; lỗi thì `notify("không lưu được phiên: " + describeError(e))`, không thoát.
  9. Nhịp sống mỗi 5 phút: chỉ gọi `notify.ok()` khi `state.connected && state.reconcileOk`.
  10. Sao lưu: mỗi giờ `backupIfDue(store, config.backupDir, <ngày hôm nay>)`; lỗi → `notify`.
  11. `SIGINT`/`SIGTERM`: lưu cookie, `store.close()`, thoát 0, không thông báo.
  12. `uncaughtException`/`unhandledRejection`: `die(1, "lỗi không lường trước: <thông điệp>")`.
- [ ] **Step 3: Viết `README.md`:** thêm đối tác (`mkdir tenants/<tên>`, chép `tenant.env.example` thành `.env`, tạo check trên healthchecks.io chu kỳ 5 phút, ân hạn 10 phút); `npm run login -- <tên>`, đưa cổng in ra lên HTTPS (ví dụ `cloudflared tunnel --url http://127.0.0.1:<cổng>`), gửi đường dẫn HTTPS kèm mã ngẫu nhiên cho đối tác, rồi trả lời `y` ở terminal sau khi kiểm tra tên tài khoản; cách cấu hình kênh báo (email…) trên healthchecks.io; chạy lâu dài `pm2 start src/run.js --name <tên> --exp-backoff-restart-delay=5000 --stop-exit-codes 2 -- <tên>`; bảng ý nghĩa từng tin báo và việc phải làm; cảnh báo không mở Zalo Web bằng tài khoản bot; cảnh báo đặt `DATA_DIR` ngoài OneDrive trước khi dùng dữ liệu thật; yêu cầu máy chạy bot đồng bộ giờ (NTP) — lệch quá 2 phút sẽ làm bot báo "điếc" sai hoặc bỏ sót lỗ hổng rất mới; không chạy hai tiến trình cho cùng một đối tác.
- [ ] **Step 4: Kiểm bằng tay với tài khoản phụ.** `npm run login -- test` → mở đường dẫn in ra trên trình duyệt, quét, trả lời `y`, có `credentials.json`. `npm start -- test` → gửi 3 tin vào một group, `SELECT count(*), source FROM messages GROUP BY source` cho thấy 3 tin `live` mới. Dừng (Ctrl+C), chạy lại: không cần QR.
- [ ] **Step 5: Đối chiếu giả định với dữ liệu thật** (in tạm `raw` của vài bản ghi từ SQLite, không qua log). Sai điểm nào thì sửa code và test của Task 2/4/5:
  - Cùng một tin đến qua `message` và qua `getCloudMessage` có cùng `threadId` và cùng `data.msgId` không. **Nếu khác, khử trùng và phát hiện "điếc" đều sai — phải sửa trước khi làm gì tiếp.**
  - Tin thu hồi trong trang cloud có đúng `msgType === "chat.undo"` và `content.globalMsgId` không; `globalMsgId` của sự kiện `undo` có bằng `msg_id` đã lưu không.
  - `api.getCookie().toJSON().cookies` có login lại được không (dừng, chạy lại sau lần lưu cookie định kỳ đầu tiên).
  - Xóa `credentials.json` → thoát 2 và báo "cần login lại"; rút mạng rồi chạy → thoát 1, không báo "cần login lại".
- [ ] **Step 6:** Commit `feat: login and run commands`.

### Task 7: Đo thực tế và chốt giai đoạn 1

**Files:**
- Modify: `docs/superpowers/specs/2026-12-03-zalo-task-bot-design.md` (thêm mục "Kết quả đo" ở cuối)

Không viết code mới trừ khi phép đo chỉ ra lỗi. Ghi từng kết quả vào spec.

- [ ] **Step 1: Bù tin lùi được bao xa.** Dừng bot 5 phút, 1 giờ, 8 giờ, 3 ngày; mỗi lần gửi tin đánh số vào group trong lúc bot tắt; bật lại, đếm tin `backfill`. Ghi cả phản hồi của Zalo khi gọi dồn (có bị giới hạn tần suất không). **Nếu sau 8 giờ không bù đủ: dừng, báo chủ dự án, xem lại thiết kế bù tin.**
- [ ] **Step 2: Hành vi rớt.** Ghi cấu hình socket đã in ở khởi động; đếm số lần `disconnected` và `closed` mỗi ngày khi mạng tốt.
- [ ] **Step 3: Ba bài thử rớt**, mỗi bài phải có tin báo và không sót tin: (a) tắt mạng 5 phút; (b) mở Zalo Web bằng tài khoản bot; (c) `pm2 stop` 20 phút — kỳ vọng healthchecks.io báo.
- [ ] **Step 4: Phiên và QR.** Login QR khi đối tác đang mở Zalo PC: PC có bị đá không. Ghi lại ngày phiên cookie hết hiệu lực nếu xảy ra trong 7 ngày.
- [ ] **Step 5: Chạy 7 ngày** dưới pm2. Mỗi ngày đối chiếu số tin của một group với `SELECT count(*) FROM messages WHERE group_id = ? AND ts BETWEEN ? AND ?`. Ghi số tin `backfill` mỗi ngày và số lần "kết nối điếc".
- [ ] **Step 6:** Commit `docs: phase 1 measurements`.

### Task 8: Thay thông báo Telegram bằng healthchecks.io

Chủ dự án bỏ Telegram: không muốn token hay mã chat. Tạm thời mọi thông báo đi qua healthchecks.io; bot chỉ biết URL của check.

**Files:**
- Modify (viết lại): `src/notify.js`, `test/notify.test.js`
- Modify: `src/config.js`, `test/config.test.js`, `tenant.env.example`

**Interfaces:**
- Produces:
  - `loadConfig(tenantName, dataDir?) → { name, dir, dbPath, credentialsPath, qrPath, backupDir, healthcheckUrl }`. Không còn `telegramToken`, `telegramChatIds`. `HEALTHCHECK_URL` bắt buộc và phải bắt đầu bằng `https://`; thiếu → lỗi "thiếu biến bắt buộc HEALTHCHECK_URL"; sai dạng → lỗi chứa "HEALTHCHECK_URL phải là URL https" (không in giá trị).
  - `createNotifier({ tenant, url, fetch = globalThis.fetch }) → notify`, với `notify(text): Promise<void>` và `notify.ok(text = ""): Promise<void>`.

- [ ] **Step 1: Viết test thất bại** (fetch giả ghi lại lời gọi; `console.log`/`console.error` giả trong từng test):

```js
// notify, với url = "https://hc.example/ping/UUID"
test("notify gửi POST tới <url>/fail với nội dung có tiền tố tên đối tác", async () => {
  await notify("mất kết nối");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://hc.example/ping/UUID/fail");
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].body, "[acme] mất kết nối");
});
test("notify.ok(text) gửi POST tới <url> với nội dung có tiền tố; notify.ok() gửi nội dung rỗng", async () => {});
test("url có dấu / ở cuối không tạo ra //fail", async () => {});
test("mọi lời gọi có AbortSignal", async () => {});
test("fetch ném lỗi, trả 500, hoặc trả 404: notify và notify.ok không ném", async () => {});
test("nội dung notify và notify.ok(text) được ghi ra console.log; notify.ok() rỗng thì không ghi", async () => {});
test("không lộ URL ra log", async () => {
  // fetch ném TypeError("Failed to parse URL from https://hc.example/ping/UUID/fail") → mọi thứ console.error/console.log nhận được không chứa "UUID" và không chứa "hc.example"
});
test("hai lần notify cùng nội dung đều được gửi (không gộp trùng, không hàng đợi)", async () => {});
// config
test("đọc cấu hình hợp lệ: chỉ cần HEALTHCHECK_URL", () => { /* không còn khóa telegramToken, telegramChatIds trong kết quả */ });
test("thiếu HEALTHCHECK_URL hoặc để trống → nêu đúng tên biến", () => {});
test("HEALTHCHECK_URL không phải https → lỗi, thông điệp không chứa giá trị", () => { /* "http://x", "abc" */ });
```

- [ ] **Step 2:** `npm test` — FAIL.
- [ ] **Step 3: Viết lại `src/notify.js`.** Mỗi lời gọi: `fetch(target, { method: "POST", body, signal: AbortSignal.timeout(10_000) })`. Lỗi và mã trả về khác 2xx chỉ `console.error`, sau khi thay mọi chỗ xuất hiện của `url` (và của `new URL(url).host`) bằng `***`. Xóa hết phần Telegram: hàng đợi, gộp trùng, `photo`, phân loại 4xx. Sửa `src/config.js`, `tenant.env.example` (chỉ còn `HEALTHCHECK_URL=`), và các test cấu hình cũ về Telegram.
- [ ] **Step 4:** `npm test` — PASS. `grep -ri telegram src test tenant.env.example` không còn kết quả.
- [ ] **Step 5:** Commit `feat: notify through healthchecks.io, drop Telegram`.

