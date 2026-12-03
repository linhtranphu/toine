# Bot Zalo nhắc việc — thiết kế

Ngày: 2026-12-03. Dự án thử nghiệm cá nhân.

## Mục đích

Một tài khoản Zalo cá nhân (tài khoản phụ) được add vào các group. Bot đọc tin nhắn, rút ra ai đang nợ việc gì, và nhắc từng người. Chủ bot phải biết ngay khi bot mất kết nối để login lại.

## Trọng tâm và thứ tự làm

Trọng tâm là giữ kết nối và lưu tin nhắn không sót. Làm thành hai giai đoạn:

- **Giai đoạn 1 — nền:** kết nối, lưu tin, bù tin sau khi rớt, thông báo, chạy nhiều đối tác. Xong khi một bot chạy liên tục 7 ngày trên tài khoản thật, số tin lưu khớp với group khi đối chiếu bằng tay, và mỗi lần rớt đều có thông báo.
- **Giai đoạn 2 — tính năng:** phân quyền, hỏi bot, nhắc cuối ngày. Chỉ bắt đầu sau khi giai đoạn 1 đạt.

## Mục tiêu

1. Lưu mọi tin nhắn văn bản của các group bot tham gia.
2. Cuối ngày (mặc định 17:30, cấu hình được) đăng vào từng group danh sách việc còn mở, tag từng người.
3. Người được phép tag bot trong group và hỏi thì bot trả lời dựa trên tin nhắn của group đó.
4. Chủ bot quản lý quyền hỏi bằng tin nhắn riêng cho bot.
5. Khi mất kết nối Zalo thì thông báo qua Telegram. (Tự login lại từ xa: chưa làm, xem "Không làm".)
6. Chủ dự án là nhà cung cấp: mỗi đối tác có tài khoản Zalo riêng nối với một bản bot riêng.

## Không làm

- Tạm thời chưa làm xử lý mất kết nối: không gửi QR qua Telegram, không tự chạy lại luồng login, không xử lý riêng từng mã lỗi. Mất phiên thì nhà cung cấp chạy lại bot, lấy QR mới gửi cho đối tác quét.
- Không có trang web tự đăng ký, thanh toán, quản trị cho đối tác; nhà cung cấp tự tay tạo từng bản bot.
- Không tải nội dung ảnh, file, voice về và không phân tích chúng (chỉ lưu bản ghi tin nhắn; phân tích chỉ dùng văn bản).
- Không có giao diện web, không tích hợp công cụ quản lý việc.
- Không trả lời câu hỏi qua tin nhắn riêng (chỉ lệnh quản lý quyền của chủ bot).
- Không lưu bảng "task" riêng: mỗi lần cần, LLM đọc lại tin nhắn 7 ngày gần nhất của group.

## Điều phải tránh

- Bot trả lời hoặc phản hồi người không có quyền (kể cả câu "bạn không có quyền") — im lặng hoàn toàn.
- Bot chết mà chủ bot không biết.
- Lộ cookie Zalo, khóa API (để trong `.env` và file cookie, không commit).

## Ràng buộc

- Zalo không có API chính thức cho việc này; dùng `zca-js` (không chính thức, vi phạm điều khoản Zalo, có thể bị khóa tài khoản hoặc gãy khi Zalo đổi giao thức).
- Một tài khoản chỉ có một phiên web: mở Zalo Web/PC bằng tài khoản bot sẽ đá bot ra (`CloseReason.DuplicateConnection`).

## Các hướng đã cân nhắc

| Hướng | Đánh đổi | Kết quả |
|---|---|---|
| Zalo Bot Platform chính thức | An toàn, nhưng không đọc được toàn bộ tin group | Loại |
| Tự động hóa trình duyệt Zalo Web | Nặng, dễ gãy, rủi ro khóa như nhau | Loại |
| `zca-js` | Nhẹ, có sẵn sự kiện tin nhắn và ngắt kết nối; rủi ro khóa tài khoản | Chọn |

Nhiều đối tác:

| Hướng | Đánh đổi | Kết quả |
|---|---|---|
| Mỗi đối tác một tiến trình, cùng code | Gần như không thêm code, dữ liệu tách sẵn; thêm đối tác bằng tay | Chọn |
| Một hệ thống chung, đối tác tự đăng ký qua web | Tự phục vụ được; lớn hơn nhiều lần (web, đăng nhập, quản trị) | Để sau khi có khách thật |

Lựa chọn của người viết thiết kế (chủ dự án chưa phản đối): Node.js + SQLite, Claude Haiku 5.5, thông báo qua Telegram, chạy thử trên máy cá nhân rồi chuyển VPS sau, nhà cung cấp tự tay tạo từng bản bot cho đối tác.

Lưu ý ngoài kỹ thuật: khi cung cấp cho đối tác, rủi ro khóa tài khoản Zalo thuộc về đối tác, và nhà cung cấp trở thành bên xử lý dữ liệu cá nhân của thành viên các group — cần thỏa thuận với đối tác và tư vấn pháp lý trước khi thu tiền.

## Thiết kế

Một tiến trình Node duy nhất.

### Kết nối và cảnh báo

- Khởi động: login bằng cookie đã lưu; nếu không có hoặc hỏng thì lưu ảnh QR vào `tenants/<tên>/qr.png` và in đường dẫn ra; nhà cung cấp gửi ảnh này cho đối tác, đối tác quét bằng Zalo của tài khoản bot; quét xong bot lưu cookie mới. QR của Zalo hết hạn nhanh (thời gian chính xác cần thử), hết hạn thì bot tạo QR mới đè lên file cũ — hai bên cần làm cùng lúc.
- `listener.start({ retryOnClose: true })` (có sẵn trong thư viện, bật lên là xong).
- Một hàm `notify(text)` duy nhất, hiện gửi Telegram. Gọi khi: `closed`, `error`, login thất bại lúc khởi động, và khi kết nối lại thành công (`connected` sau một lần rớt). Nội dung kèm tên đối tác và mã lý do.
- Người nhận: `TELEGRAM_CHAT_ID` là danh sách, mặc định gồm nhà cung cấp; thêm chat của đối tác nếu muốn.
- Mỗi 5 phút ping healthchecks.io; dịch vụ này báo nếu im quá 10 phút — bắt trường hợp tiến trình chết hoặc máy tắt, là lúc bot không tự báo được.

### Nhiều đối tác

Mỗi đối tác là một tiến trình riêng chạy cùng một code, với thư mục riêng `tenants/<tên>/` chứa `.env`, file cookie và file SQLite. Không dùng chung dữ liệu nào giữa các đối tác. Thêm đối tác = tạo thư mục, điền `.env`, chạy, gửi `qr.png` cho đối tác quét. Một trình quản lý tiến trình (pm2) giữ các bản chạy và tự khởi động lại khi chết.

Giới hạn đã biết: hợp với vài chục đối tác trên một máy; nhiều tài khoản Zalo chung một IP có thể tăng rủi ro bị khóa (chưa có số liệu). Khi cần đối tác tự phục vụ thì thiết kế lại thành hệ thống chung có trang web.

### Lưu tin

SQLite (chế độ WAL), bảng `messages(msg_id PRIMARY KEY, group_id, sender_id, sender_name, ts, type, text, raw)`.

- Lưu mọi tin group, mọi loại. `raw` giữ nguyên JSON thư viện trả về, để tin không phải văn bản (ảnh, file, sticker) vẫn có dấu vết và sau này đọc lại được mà không mất gì. `text` chỉ có với tin văn bản; phần phân tích chỉ dùng `text`.
- Ghi bằng `INSERT OR IGNORE` theo `msg_id`: tin đến trùng (do kết nối lại hoặc bù tin) không tạo bản ghi thứ hai.
- Ghi xuống đĩa ngay khi nhận, trước mọi xử lý khác; lỗi ghi thì gọi `notify()`.
- Tin bị thu hồi (`undo`): đánh dấu, không xóa.
- Bật `selfListen` để tin do chính bot gửi cũng được lưu.

### Bù tin sau khi rớt

Mỗi lần `connected` (kể cả lần đầu), gọi `requestOldMessages(ThreadType.Group, <msg_id mới nhất đã lưu>)`; kết quả về qua sự kiện `old_messages` và đi qua cùng đường ghi như tin thường (trùng thì tự bỏ). Cách phân trang và Zalo cho lấy lùi bao xa chưa rõ từ tài liệu — phải đo trong giai đoạn 1; kết quả đo quyết định bot được phép rớt tối đa bao lâu mà không mất tin.

### Phát hiện kết nối "chết lặng"

Kết nối có thể vẫn mở nhưng không còn nhận gì. Ghi lại thời điểm nhận sự kiện gần nhất; quá 30 phút không có gì thì đóng và mở lại listener (chỉ ghi log, vì group vắng ban đêm là bình thường). Chỉ gọi `notify()` nếu mở lại không thành công. Con số 30 phút sẽ chỉnh theo kết quả chạy 7 ngày.

### Khi kết nối hỏng hẳn

Thư viện hết lượt thử lại (`closed`) hoặc lỗi không lường trước: thông báo rồi thoát tiến trình; pm2 khởi động lại có giãn cách tăng dần. Khởi động lại sẽ login bằng cookie; cookie hỏng thì tạo QR mới và thông báo "cần quét QR".

### Sao lưu

Mỗi ngày sao chép file SQLite của từng đối tác sang thư mục sao lưu, giữ 7 bản.

### Quyền hỏi bot

- `.env` có `OWNER_ID` (uid Zalo của chủ bot). Để lấy uid lần đầu: bot in ra log uid của bất kỳ ai nhắn riêng cho nó.
- Bảng `permissions(user_id, group_id)`; `group_id = '*'` nghĩa là mọi group.
- Chủ bot luôn có quyền ở mọi group.
- Chỉ chủ bot dùng được lệnh, qua tin nhắn riêng với bot:
  - `them <sđt> all` — cho phép ở mọi group
  - `them <sđt> <tên group>` — cho phép ở một group (khớp tên không phân biệt hoa thường; nhiều group khớp thì bot liệt kê để chọn lại)
  - `xoa <sđt>` — gỡ mọi quyền của người đó
  - `ds` — liệt kê người được phép và phạm vi
- Xác định người bằng số điện thoại (`findUser`). Giới hạn đã biết: người tắt "tìm bằng số điện thoại" sẽ không thêm được; khi gặp thì bổ sung cách thêm theo tên thành viên group.
- Tin nhắn riêng từ người không phải chủ bot: bỏ qua.

### Hỏi bot trong group

Tin nhắn có tag bot + người gửi có quyền ở group đó → gửi câu hỏi và tin nhắn 7 ngày gần nhất của group cho LLM → trả lời ngay trong group (reply vào tin hỏi). Người không có quyền: im lặng.

### Nhắc cuối ngày

Đến giờ hẹn, với từng group có tin nhắn trong 7 ngày: LLM trả về danh sách `{user_id, việc, hạn nếu có}` còn mở → bot đăng một tin tổng hợp, tag từng người. Không có việc mở thì không đăng.

### Cấu hình (`.env`)

Mỗi đối tác một file: `TENANT_NAME`, `OWNER_ID`, `ANTHROPIC_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` (một hoặc nhiều, cách nhau dấu phẩy), `HEALTHCHECK_URL`, `DAILY_TIME=17:30`.

## Để người xây quyết định

- Cấu trúc file, thư viện cron/SQLite/Telegram cụ thể.
- Câu chữ prompt cho LLM và định dạng tin nhắc.
- Chống gửi thông báo dồn dập khi kết nối chập chờn (ví dụ gộp trong 1 phút).

## Kiểm thử

Test tự động cho phần logic thuần: ghi tin (trùng `msg_id` không nhân đôi, tin thường và tin bù đi chung một đường), phân tích lệnh của chủ bot và kiểm tra quyền (`them/xoa/ds`, phạm vi group vs `*`). Phần Zalo/Telegram/LLM kiểm tra bằng tay với tài khoản thật, gồm bài thử chủ động: tắt mạng 5 phút, mở Zalo Web bằng tài khoản bot, tắt tiến trình — mỗi trường hợp phải có thông báo và không sót tin.
