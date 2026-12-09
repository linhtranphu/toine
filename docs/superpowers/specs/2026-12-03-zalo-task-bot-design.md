# Bot Zalo nhắc việc — spec

Ngày: 2026-12-03 (bản 2, sau vòng phản biện độc lập đối chiếu mã nguồn `zca-js` 2.4.0).

## Mục đích

Chủ dự án là nhà cung cấp dịch vụ bot Zalo cho các đối tác. Mỗi đối tác có một tài khoản Zalo cá nhân nối với một bản bot riêng. Bot nằm trong các group của đối tác, lưu tin nhắn, rút ra ai đang nợ việc gì và nhắc từng người.

**Trọng tâm: giữ kết nối và lưu tin nhắn không sót.** Tính năng nhắc việc chỉ làm sau khi nền này đã được chứng minh trên tài khoản thật.

## Hai giai đoạn

- **Giai đoạn 1 — nền:** kết nối, lưu tin, đối soát bù tin, thông báo, chạy nhiều đối tác.
- **Giai đoạn 2 — tính năng:** phân quyền, hỏi bot, nhắc cuối ngày. Chỉ bắt đầu khi giai đoạn 1 đạt.

Giai đoạn 1 đạt khi: một bot chạy 7 ngày liên tục trên tài khoản thật; số tin lưu khớp với group khi đối chiếu bằng tay; mọi lần rớt đều có thông báo; các phép đo ở mục "Phải đo" đã có kết quả ghi vào file này.

## Mục tiêu

Giai đoạn 1:

1. Lưu mọi tin nhắn của mọi group bot tham gia, không sót, không trùng, giữ nguyên bản gốc.
2. Tự bù tin đã lỡ (khi bot tắt, khi rớt mạng, khi kết nối "điếc").
3. Thông báo cho nhà cung cấp (tạm thời qua healthchecks.io, xem mục "Thông báo") khi: mất kết nối, kết nối lại, cần login lại, bot bị đưa ra khỏi group, lỗi ghi dữ liệu. Khi tiến trình chết hoặc máy tắt thì dịch vụ giám sát bên ngoài báo.
4. Mỗi đối tác một bản bot, dữ liệu tách biệt hoàn toàn.
5. Login bằng QR: nhà cung cấp nhận ảnh QR, chuyển cho đối tác quét.

Giai đoạn 2:

6. Cuối ngày (mặc định 17:30) đăng vào từng group danh sách việc còn mở, tag từng người.
7. Người được phép tag bot trong group và hỏi thì bot trả lời dựa trên tin nhắn của group đó.
8. Chủ bot của từng đối tác quản lý quyền hỏi bằng tin nhắn riêng cho bot.

## Không làm

- Không tự hồi phục phiên đăng nhập từ xa: khi cookie hỏng, bot báo "cần login lại" rồi dừng; nhà cung cấp chạy lệnh login bằng tay.
- Không có trang web tự đăng ký, thanh toán, quản trị cho đối tác.
- Không tải nội dung ảnh, file, voice về; chỉ lưu bản ghi tin nhắn. Phân tích chỉ dùng văn bản.
- Không trả lời câu hỏi qua tin nhắn riêng (tin riêng chỉ dành cho lệnh quản lý quyền của chủ bot).
- Không lưu bảng công việc riêng: mỗi lần cần, LLM đọc lại tin 7 ngày gần nhất của group.
- Không proxy riêng từng đối tác (thư viện có tùy chọn `agent`, nhưng phần HTTP cần thêm thư viện fetch ngoài — để sau, khi có dấu hiệu Zalo chặn theo IP).
- Chưa làm trước khi có khách trả tiền: mã hóa `credentials.json`, chính sách thời hạn giữ dữ liệu.

## Điều phải tránh

- Mất tin mà không ai biết.
- Bot chết hoặc "điếc" mà không ai được báo.
- Lộ cookie Zalo (toàn quyền tài khoản đối tác), token, hoặc nội dung tin nhắn — kể cả qua log.
- Dữ liệu đối tác này lẫn sang đối tác khác.
- (Giai đoạn 2) Bot phản hồi người không có quyền, dù chỉ là câu "bạn không có quyền".

## Ràng buộc

- Zalo không có API chính thức cho việc này. `zca-js` không chính thức, vi phạm điều khoản Zalo: tài khoản đối tác có thể bị khóa, và thư viện có thể gãy khi Zalo đổi giao thức.
- Mỗi tài khoản chỉ có một phiên web: mở Zalo Web bằng tài khoản bot sẽ đá bot ra (mã đóng 3000).
- QR đăng nhập sống đúng 100 giây.
- Phụ thuộc npm duy nhất là `zca-js`; còn lại dùng sẵn có của Node 24 (`node:sqlite`, `node:test`, `fetch`).

## Các hướng đã cân nhắc

Kết nối Zalo:

| Hướng | Đánh đổi | Kết quả |
|---|---|---|
| Zalo Bot Platform chính thức | An toàn, nhưng không đọc được toàn bộ tin group | Loại |
| Tự động hóa trình duyệt Zalo Web | Nặng, dễ gãy, rủi ro khóa như nhau | Loại |
| `zca-js` | Nhẹ, có sự kiện tin nhắn, có API lấy lại tin theo group | Chọn |

Nhiều đối tác:

| Hướng | Đánh đổi | Kết quả |
|---|---|---|
| Mỗi đối tác một tiến trình, cùng code | Gần như không thêm code, dữ liệu tách sẵn; thêm đối tác bằng tay | Chọn |
| Một hệ thống chung, tự đăng ký qua web | Tự phục vụ; lớn hơn nhiều lần | Để sau khi có khách thật |

Bù tin đã lỡ:

| Hướng | Đánh đổi | Kết quả |
|---|---|---|
| `listener.requestOldMessages` | Không theo group, không phân trang, không rõ lấy tin cũ hay mới hơn con trỏ | Loại |
| `getGroupChatHistory` | Zalo đã gỡ endpoint | Loại |
| `api.getCloudMessage(groupId, lastMsgId)` theo từng group | 50 tin/trang, từ mới về cũ, có `hasMore`; phải tự lặp | Chọn |

Giữ kết nối sống:

| Hướng | Đánh đổi | Kết quả |
|---|---|---|
| Watchdog tự `stop()`/`start()` listener | Mã nguồn thư viện cho thấy làm vậy sẽ phá chính kết nối mới | Loại |
| Để thư viện tự ping và tự thử lại; hỏng hẳn thì thoát cho pm2 chạy lại; phát hiện "điếc" bằng đối soát | Không tự viết logic kết nối nào | Chọn |

Lựa chọn của người viết (chủ dự án chưa phản đối): Node.js thuần, SQLite, Claude Haiku 5.5 cho giai đoạn 2, chạy thử trên máy cá nhân rồi chuyển VPS.

## Thiết kế giai đoạn 1

### Bố cục

Mỗi đối tác: thư mục `<DATA_DIR>/<tên>/` chứa `.env`, `credentials.json`, `messages.sqlite`, `backups/`. `DATA_DIR` mặc định là `tenants/` trong dự án (đã chặn trong `.gitignore`).

Hai lệnh:

- `login <tên>` — chạy tay, tương tác: tạo QR, chờ quét, lưu phiên.
- `run <tên>` — chạy lâu dài dưới pm2: nghe, lưu, đối soát, thông báo.

### Lệnh login

Đối tác quét QR trên một trang web tạm thời do chính lệnh login dựng lên.

1. Lệnh login mở một máy chủ web nhỏ (có sẵn của Node, không thêm thư viện), chỉ nghe trên `127.0.0.1`, cổng ngẫu nhiên, và in ra đường dẫn `http://127.0.0.1:<cổng>/<mã ngẫu nhiên>`. Việc đưa trang ra internet bằng HTTPS là việc của nơi chạy: lúc thử trên máy cá nhân dùng đường hầm tạm (ví dụ `cloudflared tunnel --url`), trên VPS dùng tên miền và reverse proxy. Nhà cung cấp gửi đường dẫn HTTPS (kèm mã ngẫu nhiên) cho đối tác.
2. Trang hiển thị mã QR và trạng thái, tự cập nhật vài giây một lần: đang chờ quét → đã quét bởi <tên hiển thị>, hãy xác nhận trên điện thoại → xong. QR hết hạn (100 giây) hoặc bị từ chối thì bot tạo mã mới và trang tự đổi, tối đa 10 lần (khoảng 17 phút), rồi trang báo hết lượt.
3. Đường dẫn sai mã ngẫu nhiên trả 404. Trang không chứa gì ngoài QR, trạng thái và tên đối tác; không bao giờ trả cookie hay dữ liệu phiên.
4. Sau khi đối tác xác nhận trên điện thoại, lệnh login hỏi nhà cung cấp ở terminal: "Tài khoản vừa đăng nhập: <tên hiển thị>. Lưu phiên? (y/n)". Chỉ khi trả lời `y` mới ghi `credentials.json` (cookie, imei, userAgent). Bước này chặn trường hợp người lạ có đường dẫn quét bằng tài khoản của họ.
5. Xong (lưu, từ chối, hoặc hết lượt): máy chủ web tắt, đường dẫn chết. Lệnh login không gửi thông báo nào.

Lưu ý cho đối tác: mở đường dẫn trên máy tính rồi quét bằng điện thoại; màn hình xác nhận của Zalo sẽ ghi thiết bị và vị trí của máy chạy bot, không phải của họ.

### Trang admin (công khai qua Cloudflare)

Làm rõ của người dùng (2026-12-09): mỗi vendor quét QR Zalo để cấp quyền cho bot đọc tin nhắn; admin xem được có những bot nào và cấu hình token Claude cho từng bot.

Quyết định của người dùng (2026-12-04): bot chạy trên máy riêng; có một trang admin để quản trị đối tác; trang admin mở ra internet; chỉ admin được nhập API key Claude; đối tác chỉ quét QR.

**Các hướng đã cân nhắc**

- *Admin chỉ ở 127.0.0.1, chỉ trang QR ra internet* — an toàn nhất, không cần mật khẩu. Người dùng không chọn: muốn vào admin từ xa.
- *Quick tunnel + mật khẩu trong ứng dụng* — không cần tên miền, nhưng địa chỉ đổi mỗi lần khởi động và Cloudflare không cam kết thời gian hoạt động. Bỏ khi người dùng cho biết có tên miền.
- *Named tunnel + mật khẩu trong ứng dụng* — **được chọn**. Người dùng có tên miền `tplinh.io.vn` trên Cloudflare; địa chỉ cố định `https://chatbot.tplinh.io.vn`.
- *Thêm Cloudflare Access trước `/admin`* — Cloudflare xác thực email trước khi tới ứng dụng; cấu hình trên dashboard, không cần đổi code. Làm sau nếu muốn thêm một lớp (mật khẩu trong ứng dụng vẫn giữ).

**Thiết lập một lần** (người vận hành tự chạy, ghi trong README): `cloudflared tunnel login` → `cloudflared tunnel create toine` → `cloudflared tunnel route dns toine chatbot.tplinh.io.vn`. Tên tunnel và địa chỉ công khai đặt trong `<DATA_DIR>/admin.env`: `TUNNEL_NAME=toine`, `PUBLIC_URL=https://chatbot.tplinh.io.vn`.

**Lệnh**: `npm run admin` — một tiến trình, một cổng ở `127.0.0.1`, tự chạy `cloudflared tunnel run --url http://127.0.0.1:<cổng> <TUNNEL_NAME>`, in `PUBLIC_URL` ra terminal. Thiếu `cloudflared`, thiếu `TUNNEL_NAME`/`PUBLIC_URL`, hoặc `cloudflared` thoát: báo lỗi kèm lệnh cần chạy rồi thoát. `--local` thì không mở tunnel. `Origin` hợp lệ và link QR hiển thị đều lấy từ `PUBLIC_URL`.

**Đường dẫn**

- `/admin` — trang quản trị, bắt buộc đăng nhập.
- `/q/<token>` — trang QR của một lần đăng nhập, không cần đăng nhập; token ngẫu nhiên 128 bit, sai token → 404.
- Mọi đường dẫn khác → 404.

**Xác thực admin**

- `ADMIN_PASSWORD_HASH` (scrypt) trong `<DATA_DIR>/admin.env`; `npm run admin -- --set-password` hỏi mật khẩu ở terminal (tối thiểu 12 ký tự) và ghi hash. Chưa đặt mật khẩu thì lệnh admin từ chối khởi động.
- Đăng nhập đúng → cookie phiên ngẫu nhiên, `HttpOnly; Secure; SameSite=Strict`, sống 12 giờ, lưu trong bộ nhớ (khởi động lại là đăng nhập lại).
- Sai mật khẩu: so sánh thời gian hằng; sau 5 lần sai liên tiếp khóa đăng nhập 15 phút (toàn cục, không theo IP vì mọi yêu cầu đều đến từ tunnel).
- Mọi yêu cầu thay đổi dữ liệu là POST và phải có `Origin` trùng với host đang phục vụ.
- Header an toàn như trang QR hiện tại (CSP), thêm `Cache-Control: no-store`. `Referrer-Policy`: `same-origin` cho `/admin*` (với `no-referrer` trình duyệt gửi `Origin: null` và mọi form bị từ chối), `no-referrer` cho `/q/*` (token nằm trong URL).

**Trang admin làm được**

- Danh sách đối tác (thư mục con của `DATA_DIR`): tên, có phiên Zalo chưa và lưu lúc nào, thông tin Claude: loại (Pro/API), 4 ký tự cuối, ngày lưu; với token Pro thêm ngày hết hạn ước tính (ngày lưu + 1 năm).
- Thêm đối tác: tên (theo regex tên hiện có) + `HEALTHCHECK_URL` → tạo thư mục và `.env`.
- "Tạo link QR" cho một đối tác: sinh token, hiện link `/q/<token>` để gửi đối tác. QR chỉ bắt đầu sinh khi trang QR được mở trong trình duyệt lần đầu (yêu cầu `/state` hoặc `/qr.png` của trang, không phải lượt tải HTML — để bản xem trước link của ứng dụng chat không kích hoạt đăng nhập); link hết hạn sau 30 phút, hoặc 1 phút sau khi đăng nhập xong/hủy (để trang QR kịp hiện kết quả). Mỗi đối tác tối đa một lần đăng nhập đang chạy.
- Xác nhận tài khoản: khi đối tác quét xong, admin thấy tên hiển thị (đã lọc ký tự điều khiển) và bấm "Lưu phiên" hoặc "Hủy"; không bấm trong 5 phút = hủy. Thay cho câu hỏi y/n ở terminal.
- Nhập thông tin Claude cho một đối tác — một ô, nhận một trong hai loại, phân biệt theo tiền tố; loại khác bị từ chối:
  - `sk-ant-oat…` — token gói Pro, lấy bằng `claude setup-token` trên máy đã đăng nhập tài khoản Pro đó (sống 1 năm, không tự gia hạn). Ghi vào `.env` của đối tác là `CLAUDE_CODE_OAUTH_TOKEN`.
  - `sk-ant-api…` — API key Console. Ghi là `ANTHROPIC_API_KEY`.
  - Mỗi đối tác chỉ giữ một loại: ghi loại này thì xóa dòng loại kia (nếu còn cả hai, `claude -p` ưu tiên API key).
  - Kiểm tra trước khi ghi, sai thì không ghi và hiện lý do (bị từ chối / chưa cài Claude Code / quá 60 giây): token Pro → chạy thử một lần `claude -p` theo cách gọi bên dưới; API key → một lời gọi liệt kê model (SDK `@anthropic-ai/sdk`).
  - Ghi nguyên tử. Giai đoạn này chỉ kiểm tra và lưu; việc hỏi Claude khi được tag thuộc giai đoạn 2.

**Cách gọi Claude Code bằng token Pro** (quyết định của người dùng 2026-12-09: người dùng có nhiều tài khoản Pro của chính mình, mỗi tài khoản bot Zalo dùng một tài khoản Pro; máy triển khai dự kiến là Sonim XP8800 chạy Termux 64-bit)

- Một hàm duy nhất nhận văn bản, trả văn bản; chọn `claude -p` hay API theo dòng nào có trong `.env` của đối tác.
- Lệnh: `<CLAUDE_BIN> -p --tools "" --no-session-persistence`, câu hỏi và tin nhắn đưa qua stdin. `CLAUDE_BIN` đặt trong `<DATA_DIR>/admin.env`, mặc định `claude` (trên Termux có thể là lệnh bọc qua `proot-distro`).
- Tắt hết công cụ là bắt buộc: tin nhắn nhóm là nội dung không tin cậy, Claude Code không được có quyền chạy lệnh hay đọc file.
- Cách ly từng đối tác: môi trường tiến trình con chỉ gồm `PATH`, `HOME`, các biến Termux cần để chạy lệnh (`TMPDIR`, `PREFIX`, `LD_PRELOAD`, `LANG`, nếu có), `CLAUDE_CODE_OAUTH_TOKEN` của đối tác đó và `CLAUDE_CONFIG_DIR=<DATA_DIR>/<tên>/claude`; không truyền `ANTHROPIC_API_KEY`; thư mục làm việc là một thư mục rỗng. Token không bao giờ nằm trên dòng lệnh hay trong log.
- Token bị từ chối hoặc hết hạn khi đang chạy: báo qua healthchecks `/fail` với nội dung cố định "token Claude bị từ chối", không kèm chi tiết lỗi.
- Giới hạn đã biết: token Pro chỉ hợp điều khoản khi bot phục vụ chính chủ tài khoản Pro; tài khoản Zalo của đối tác bên ngoài phải dùng API key. Có báo cáo token `setup-token` bị 401 với `claude -p` ở một số phiên bản; `CLAUDE_CONFIG_DIR` và các cờ trên phải được chạy thử trên máy triển khai trước khi dựa vào.

**Trang admin KHÔNG làm được** (giới hạn thiệt hại nếu mật khẩu lộ)

- Không đọc được tin nhắn, cookie Zalo, API key đã lưu, hay URL healthchecks.
- Không chạy lệnh nào do yêu cầu chọn; không dừng hay xóa bot. Ngoại lệ duy nhất là nút khởi động lại bot (mục dưới).
- Hệ quả còn lại nếu lộ mật khẩu: kẻ tấn công có thể gắn tài khoản Zalo khác vào một đối tác, thay API key, thêm đối tác rỗng, và (từ khi có nút khởi động lại) tự kích hoạt tài khoản vừa gắn mà không cần người vận hành chạy lệnh.
- Từ giai đoạn 2A (trang "Quyền hỏi", xem `2026-12-09-ask-bot-permissions-design.md`) trang hiện tên group và tên thành viên đã nhắn tin, vẫn không hiện nội dung tin. Lộ mật khẩu thì kẻ tấn công còn xem được ai ở group nào và tự cấp quyền hỏi cho một thành viên; họ chỉ đọc được câu trả lời nếu bản thân đang ở trong group đó.

**Nút "Khởi động lại bot"** (quyết định của người dùng 2026-12-09: bước `pm2 restart <tên>` phải là một nút trong trang admin)

- Mỗi dòng bot đã có phiên Zalo có nút này: `POST /admin/tenants/<tên>/restart` (cần đăng nhập, kiểm tra `Origin` như mọi POST).
- Máy chủ chạy `pm2 jlist` và chỉ đọc tên các tiến trình (trong bộ nhớ, không ghi log). Có tiến trình đúng tên bot thì chạy `pm2 restart <tên>` (danh sách tham số cố định, không qua shell); restart lỗi thì báo lỗi, không chạy `pm2 start` (tránh hai bản của một bot). Chưa có tiến trình đúng tên thì chạy `pm2 start <đường dẫn tuyệt đối src/run.js> --name <tên> --exp-backoff-restart-delay=5000 --stop-exit-codes 2 -- <tên>` rồi `pm2 save` — đúng lệnh trong README.
- Tên phải qua kiểm tra tên bot, là một bot đang có, không bắt đầu bằng `-`, không toàn số, không phải `all`/`admin`/`default` (pm2 hiểu các tên này thành tùy chọn, mọi tiến trình, namespace mặc định hoặc id); nếu không thì từ chối, không chạy gì. Quy tắc này cũng áp dụng khi thêm bot.
- Mỗi lúc một lệnh; quá 30 giây thì dừng và báo lỗi. Đầu ra của pm2 không hiện lên trang và không ghi log; trang chỉ hiện một trong các thông báo cố định (đã khởi động lại / đã khởi động lần đầu / máy chưa cài pm2 / không khởi động được, xem `pm2 logs <tên>`).
- Trang admin vẫn không dừng, không xóa bot và không chạy lệnh nào khác.

**Dùng lại**: logic đăng nhập QR tách khỏi `src/login.js` thành một hàm dùng chung; lệnh `npm run login -- <tên>` ở terminal giữ nguyên hành vi.

**Kiểm thử**: mọi route bằng server thật trên cổng ngẫu nhiên với zca-js, cloudflared và fetch giả — chưa đăng nhập bị chặn ở mọi route admin, khóa sau 5 lần sai, `Origin` sai bị từ chối, token QR sai → 404, key/token không hợp lệ không được ghi, tiền tố lạ bị từ chối, ghi loại này xóa loại kia, `claude` giả nhận đúng môi trường và không thấy token trên dòng lệnh, không route nào trả về bí mật.

### Lệnh run — khởi động

1. Đọc cấu hình. Sai hoặc thiếu: in rõ thiếu gì, thoát mã 2.
2. Login bằng `credentials.json`:
   - Không có file, hoặc Zalo từ chối phiên: thông báo "cần login lại", thoát mã 2. pm2 được cấu hình **không** khởi động lại với mã 2.
   - Lỗi mạng: thoát mã 1, pm2 thử lại có giãn cách. Không được coi lỗi mạng là phiên hỏng.
3. Ghi ra log cấu hình socket máy chủ trả về (mã nào được thử lại, bao nhiêu lần, chu kỳ ping) — không có trong thư viện, cần để hiểu hành vi rớt.
4. Bật listener với `retryOnClose: true`, `selfListen: true`.

### Lưu tin

Bảng `messages`, khóa chính `(group_id, msg_id)`:

`group_id, msg_id, sender_id, sender_name, ts, type, text, raw, undone, source`

- `msg_id` là mã toàn cục của Zalo, lưu dạng chuỗi. Sắp xếp theo `ts`, không theo `msg_id`.
- `raw` là nguyên JSON thư viện trả về. `text` chỉ có khi nội dung là chuỗi.
- `source` là `live` hoặc `backfill`, để đo được bao nhiêu tin đến qua đường bù.
- Ghi bằng `INSERT OR IGNORE`: tin đến hai lần chỉ có một bản ghi.
- Ghi xuống đĩa trước mọi xử lý khác. SQLite chế độ WAL.
- Tin thu hồi: đánh dấu `undone` theo `globalMsgId` của sự kiện thu hồi, không xóa. Tin thu hồi đến qua đường bù cũng phải được nhận diện, không lưu như tin thường.
- Mọi hàm xử lý sự kiện bọc lỗi toàn bộ: một tin lỗi không được làm rơi các tin còn lại trong cùng lô. Lỗi ghi thì thông báo.
- Không ghi nội dung tin nhắn ra log.

### Đối soát bù tin

Một hàm đối soát duy nhất, chạy khi listener vừa `connected` và định kỳ mỗi 15 phút:

1. Lấy danh sách group bot đang tham gia.
2. Với từng group: gọi `getCloudMessage` từ tin mới nhất lùi về cũ, lưu từng tin, dừng khi đã lùi qua **mốc đã đối soát** của group đó, hoặc hết `hasMore`, hoặc chạm trần 7 ngày. Group xong không lỗi thì mốc được đẩy lên thời điểm bắt đầu lần chạy (trừ 2 phút dự phòng); group lỗi giữa chừng giữ mốc cũ để lần sau làm lại.
3. Giãn cách giữa các lời gọi để không dồn dập lên Zalo.

Mốc lưu theo từng group trong SQLite (sống qua lần khởi động lại). Không dừng theo "gặp tin đã có" hay "tin mới nhất toàn bảng": tin trực tiếp đến sau khi nối lại có thể lấp đầy trang đầu và che mất lỗ hổng phía sau.

Đối soát cũng là máy dò kết nối "điếc": nếu lần chạy định kỳ tìm thấy tin mà listener đang `connected` lẽ ra phải nhận trực tiếp (tin cũ hơn 2 phút, chưa có trong bảng, thuộc group đã có mốc), thì thông báo "kết nối điếc" và thoát mã 1 để pm2 chạy lại. Lời gọi đối soát thất bại vì phiên hỏng cũng được xử lý như phiên hỏng lúc khởi động.

### Kết nối

- Không tự viết logic kết nối lại, không tự `stop()`/`start()` listener.
- `disconnected` (thư viện sẽ tự thử lại): ghi log; chỉ thông báo nếu sau 2 phút vẫn chưa `connected`.
- `connected` sau một lần đã thông báo rớt: thông báo "đã kết nối lại", rồi chạy đối soát.
- `closed` (thư viện bỏ cuộc): thông báo kèm mã, thoát mã 1. Riêng mã 3000 (tài khoản mở ở nơi khác): thông báo nói rõ điều đó.
- Lỗi không lường trước của tiến trình: thông báo, thoát mã 1.
- Mọi thông báo trước khi thoát phải được chờ gửi xong (tối đa 10 giây).
- Mỗi 30 phút và khi thoát: ghi lại cookie hiện tại vào `credentials.json` (thư viện cập nhật cookie trong bộ nhớ, không tự lưu).
- Bot bị đưa ra khỏi group, hoặc group giải tán: thông báo.

### Thông báo

Tạm thời chỉ dùng một kênh: healthchecks.io. Mỗi đối tác một check riêng; bot chỉ biết URL của check (`HEALTHCHECK_URL`). Việc báo đến ai, bằng gì (email, SMS, app…) cấu hình ở phía healthchecks.io, bot không biết và không cần tài khoản hay mã chat nào. Không dùng Telegram.

- **Nhịp sống:** bot ping URL mỗi 5 phút **chỉ khi listener đang `connected` và lần đối soát gần nhất thành công**. Check đặt chu kỳ 5 phút, ân hạn 10 phút: im quá hạn thì healthchecks.io báo "down". Đây là lưới cho mọi trường hợp bot không tự báo được: tiến trình chết, máy tắt, mất mạng, treo.
- **Báo sự cố:** một hàm `notify(text)` gửi ping `/fail` kèm nội dung `[<tên đối tác>] <text>`. Check chuyển "down" ngay và healthchecks.io báo; nội dung nằm trong nhật ký của check.
- **Báo tin tốt** (đã kết nối lại): `notify.ok(text)` gửi ping thành công kèm nội dung; check trở lại "up".
- Sự cố không làm bot ngừng (bị đưa ra khỏi group, group bị cắt quá 7 ngày, không lưu được phiên): vẫn gửi `/fail`; nhịp sống kế tiếp sẽ đưa check về "up". Nhà cung cấp nhận một cặp báo down/up và đọc lý do trong nhật ký.
- `notify` không bao giờ ném lỗi, không bao giờ làm dừng việc lưu tin. Không có hàng đợi gửi lại và không gộp trùng: nếu không gửi được thì nhịp sống cũng ngừng và healthchecks.io tự báo; healthchecks.io chỉ báo khi trạng thái đổi nên không dồn dập.
- Mọi nội dung thông báo cũng được ghi ra log của tiến trình. URL của check không được xuất hiện trong log (ai có URL đều ping giả được).
- Hàm `notify(text)` là điểm duy nhất phải thay khi đổi sang cơ chế thông báo khác.

Giới hạn của cách tạm thời này: chỉ có hai trạng thái up/down, không phân mức độ; nội dung thông báo có hiện trong email báo down hay phải mở nhật ký để đọc thì chưa kiểm chứng.

### Sao lưu

Mỗi giờ kiểm: nếu hôm nay chưa có bản sao lưu thì tạo `backups/<YYYY-MM-DD>.sqlite` bằng `VACUUM INTO`, giữ 7 bản mới nhất. (Hẹn giờ 24 tiếng sẽ bị đặt lại mỗi lần pm2 khởi động lại; `VACUUM INTO` báo lỗi nếu file đã tồn tại.)

### Cấu hình (`.env` của từng đối tác)

`HEALTHCHECK_URL` — bắt buộc, phải là URL `https://`. Giai đoạn 2 thêm `OWNER_ID`, `ANTHROPIC_API_KEY`, `DAILY_TIME=17:30`.

Tên đối tác chỉ gồm chữ, số, `-`, `_`.

### Kiểm thử

Test tự động cho logic thuần: đọc cấu hình; ánh xạ và lưu tin (trùng, tin không phải văn bản, tin thiếu mã, thu hồi); thông báo (không ném lỗi, đúng đường `/fail` và đường thành công, không lộ URL ra log); đối soát với API giả (dừng đúng chỗ, lấp được lỗ hổng nằm sau tin trực tiếp mới hơn, phát hiện "điếc", một group lỗi không chặn group khác).

Kiểm bằng tay với tài khoản thật: mục "Phải đo" và ba bài thử rớt — tắt mạng 5 phút; mở Zalo Web bằng tài khoản bot; dừng tiến trình 10 phút. Mỗi bài phải có thông báo và không sót tin.

## Phải đo trên tài khoản thật (đầu giai đoạn 1)

Mã nguồn thư viện không trả lời được những điều này; kết quả ghi vào cuối file.

1. `getCloudMessage` lùi được bao xa (5 phút, 1 giờ, 8 giờ, 3 ngày offline) và giới hạn tần suất gọi. **Nếu không bù được tin sau vài giờ offline, thiết kế bù tin phải xem lại trước khi làm tiếp.**
2. Cấu hình socket máy chủ trả về, và `closed` xảy ra thường xuyên đến mức nào khi mạng tốt (bộ đếm thử lại của thư viện không tự đặt lại).
3. Phiên cookie sống bao lâu; điều gì làm nó mất hiệu lực.
4. Login QR có đá phiên Zalo PC của đối tác không.
5. `msg_id` có duy nhất toàn tài khoản không (thiết kế không phụ thuộc điều này nhờ khóa `(group_id, msg_id)`).

## Thiết kế giai đoạn 2 (tóm tắt, sẽ chi tiết hóa khi giai đoạn 1 đạt)

> Quyền hỏi và hỏi bot đã được chi tiết hóa, và thay phần dưới đây, trong `2026-12-09-ask-bot-permissions-design.md` (giai đoạn 2A): quyền đặt trên trang admin (người hỏi mặc định và quyền theo group), không có `OWNER_ID` hay lệnh qua tin nhắn riêng. Nhắc cuối ngày là giai đoạn 2B.

- **Quyền hỏi bot:** `OWNER_ID` là chủ bot của đối tác, luôn có quyền ở mọi group. Bảng `permissions(user_id, group_id)`, `group_id = '*'` là mọi group. Chỉ chủ bot ra lệnh, qua tin nhắn riêng: `them <sđt> all`, `them <sđt> <tên group>`, `xoa <sđt>`, `ds`. Xác định người bằng số điện thoại; người tắt tìm kiếm theo số thì chưa thêm được.
- **Hỏi bot:** tin có tag bot từ người có quyền ở group đó → LLM đọc tin 7 ngày của group → trả lời trong group. Người không có quyền: im lặng.
- **Nhắc cuối ngày:** mỗi group có tin trong 7 ngày → LLM trả danh sách việc còn mở theo người → một tin tổng hợp, tag từng người. Không có việc mở thì không đăng. Quyền chỉ áp dụng cho việc hỏi, không cho việc được nhắc.

## Lưu ý ngoài kỹ thuật

- Rủi ro khóa tài khoản Zalo thuộc về đối tác; phải nói rõ với họ.
- Nhà cung cấp là bên xử lý dữ liệu cá nhân của thành viên các group: cần thỏa thuận với đối tác và tư vấn pháp lý trước khi thu tiền.
- Thư mục dự án đang nằm trong OneDrive công ty. Chủ dự án đã quyết định chưa quan tâm trong lúc chỉ viết code. Trước khi chạy với dữ liệu thật của đối tác, phải đặt `DATA_DIR` ra ngoài OneDrive: cookie và tin nhắn sẽ bị đồng bộ lên đám mây công ty, và SQLite trong thư mục đồng bộ dễ hỏng.

## Để người xây quyết định

- Cấu trúc file và tên hàm.
- Giãn cách cụ thể giữa các lời gọi đối soát (bắt đầu thận trọng, chỉnh theo phép đo 1).
- Câu chữ thông báo.
- (Giai đoạn 2) prompt cho LLM và định dạng tin nhắc.
