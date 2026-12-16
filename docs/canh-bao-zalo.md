# Cảnh báo qua Zalo: ai làm gì ở từng bước

Tài liệu này mô tả toàn bộ quy trình cảnh báo, từ lúc tạo bot cảnh báo tới lúc người phụ trách (vendor) nhận tin. Cách thiết lập ngắn gọn và bảng tra lỗi nằm trong [README](../README.md), mục *Cảnh báo qua Zalo*.

Có hai bot khác nhau, đừng nhầm:

- **Bot của đối tác** (ví dụ `Linh5515`): tài khoản Zalo thật của đối tác, đọc tin trong group và trả lời câu hỏi.
- **Bot cảnh báo**: một bot riêng trên [Zalo Bot Platform](https://bot.zaloplatforms.com/), chỉ dùng để nhắn cho người phụ trách khi bot của đối tác gặp sự cố.

## 1. Quản trị viên tạo bot cảnh báo (một lần)

1. Trong Zalo, tìm OA "Zalo Bot Manager", chọn "Tạo bot", đặt tên bắt đầu bằng "Bot" (ví dụ "Bot Canh Bao").
2. Zalo nhắn lại **token** của bot. Token là chìa khóa điều khiển bot: ai có nó thì nhắn được dưới tên bot.

## 2. Quản trị viên dán token vào trang admin (một lần)

1. Mở trang admin, vào "Hệ thống" trên thanh bên, mục "Cảnh báo qua Zalo", dán token, bấm "Lưu token".
2. Trang admin tự làm ba việc:
   - Hỏi Zalo xem token có đúng không (`getMe`). Sai thì báo lỗi và không lưu.
   - Tự sinh một **mã bí mật webhook** ngẫu nhiên (48 ký tự), lưu cùng token trong `admin.env`.
   - Đăng ký với Zalo (`setWebhook`): "ai nhắn cho bot này thì gửi tin về `<PUBLIC_URL>/zalo/webhook`, kèm mã bí mật này".

Webhook nghĩa là Zalo tự gọi tới trang admin mỗi khi có tin, thay vì trang admin phải hỏi Zalo liên tục.

Mã bí mật webhook là mật khẩu giữa máy chủ Zalo và trang admin. Quản trị viên và người phụ trách không bao giờ thấy hay gõ nó. Nó cần có vì địa chỉ webhook nằm trên Internet, ai cũng gọi vào được: trang admin chỉ xử lý yêu cầu mang đúng mã này, còn lại trả lời như thể địa chỉ không tồn tại. Nhờ vậy người lạ không giả làm Zalo để tự đăng ký mình làm người nhận được.

## 3. Quản trị viên chọn người phụ trách cho một bot

1. Trên trang admin, bấm tên bot rồi bấm "Tạo mã cảnh báo".
2. Cột "Trạng thái" hiện một **mã đăng ký 8 chữ số**, dùng một lần, hết hạn sau 24 giờ.
3. Gửi cho người phụ trách hai thứ: link (hoặc QR) của bot cảnh báo, và mã 8 chữ số đó.

## 4. Người phụ trách nhắn tin cho bot cảnh báo

1. Người phụ trách mở bot cảnh báo trên Zalo và nhắn đúng mã 8 chữ số.
2. Zalo gọi tới `<PUBLIC_URL>/zalo/webhook`, mang theo nội dung tin và mã bí mật webhook.
3. Trang admin kiểm tra mã bí mật, rồi so mã 8 chữ số. Khớp với bot nào thì người nhắn thành người nhận cảnh báo của bot đó.
4. Bot cảnh báo trả lời "Đã đăng ký…". Trên trang admin, cột "Trạng thái" hiện tên Zalo của người phụ trách.

Bước này cũng thỏa điều kiện của Zalo: **bot chỉ nhắn được cho người đã nhắn cho nó trước**. Vì vậy không thể chọn người nhận bằng cách nhập số điện thoại hay tên; người đó phải tự nhắn mã.

## 5. Khi bot của đối tác gặp sự cố

1. Trang admin đọc trạng thái từng bot mỗi phút (file `status.json` do bot ghi).
2. Bot bị đăng xuất, hoặc ngừng hoạt động quá 15 phút: trang admin dùng token để bot cảnh báo nhắn cho người phụ trách. Chiều này trang admin gọi tới Zalo, không qua webhook.
3. Nếu là bị đăng xuất, tin kèm link quét QR để đăng nhập lại.
4. Bot vẫn hỏng: nhắc lại mỗi ngày một lần. Bot chạy lại: nhắn "đã hoạt động lại".

Tạm ngừng cảnh báo của riêng một bot: bấm "Tắt cảnh báo" trong trang của bot. Người nhận vẫn được giữ.

## 6. Khi Zalo từ chối gửi cho người phụ trách

1. Cột "Trạng thái" hiện "Gửi cảnh báo thất bại (mã …)". Trang admin thử lại sau 15 phút.
2. Nhờ người phụ trách mở bot cảnh báo và nhắn một tin bất kỳ.
3. Tin đó tới trang admin qua webhook như bước 4. Trang admin nhận ra đây là người nhận đã đăng ký và gửi lại cảnh báo đang chờ trong vòng một phút.

## Ba loại mã

| Mã | Ai tạo | Ai dùng | Để làm gì |
|---|---|---|---|
| Token bot | Zalo | Quản trị viên dán vào trang admin | Trang admin điều khiển bot cảnh báo |
| Mã bí mật webhook | Trang admin tự sinh | Zalo gửi kèm mỗi lần gọi về | Trang admin biết yêu cầu đúng là của Zalo |
| Mã đăng ký 8 chữ số | Trang admin, khi bấm "Tạo mã cảnh báo" | Người phụ trách nhắn cho bot cảnh báo | Gắn người phụ trách với đúng một bot |

## Giới hạn

- Bộ theo dõi nằm trong tiến trình admin trên cùng máy với các bot. Máy tắt, mất mạng, hoặc tiến trình admin dừng thì không có cảnh báo nào.
- Tài liệu của Zalo không nêu rõ điều kiện được phép nhắn cho một người, cũng không nói Zalo có gửi lại sự kiện khi trang admin không trả lời kịp hay không. Nếu một tin mã đăng ký không được trả lời, người phụ trách nhắn lại mã.
- Lưu một token đang dùng cho hệ thống khác sẽ chuyển webhook của bot đó về trang admin này.
