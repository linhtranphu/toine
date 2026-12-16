# Tab "Thống kê" ở trang mỗi bot

## Mục đích

Cho vendor (và người quản trị) thấy bot có được dùng hay không: bao nhiêu câu hỏi, bao nhiêu người hỏi, có ai quay lại hỏi tiếp, bot đang theo dõi bao nhiêu group và tin nhắn. Trọng tâm là mức độ dùng. Chất lượng câu trả lời (nhãn tự đánh giá, reaction, danh sách câu hỏi hỏng) là bước sau, không nằm trong bản này.

## Mục tiêu

- Một tab "Thống kê" ở `/admin/tenants/<tên>/stats`, cạnh các tab hiện có.
- Số liệu chỉ của bot đó.
- Chỉ đếm. Không hiển thị nội dung câu hỏi, không hiển thị tên hay xếp hạng từng người.

## Không làm

- Nhãn chất lượng, reaction, "hỏi lại ngay", danh sách câu hỏi nguyên văn.
- Chi phí token.
- Uptime và số lần rớt (đã có ở Tổng quan và kênh cảnh báo).
- Xuất file, chọn khoảng ngày tùy ý, so sánh giữa các bot.
- Dựng lại lịch sử câu hỏi trước ngày triển khai.

## Các cách đã cân nhắc

- **A. Chỉ đếm** (đã chọn): bot ghi một dòng cho mỗi lần hỏi. Đủ để thấy mức độ dùng; không biết câu trả lời có tốt không.
- **B. Đếm cộng tín hiệu chất lượng không đọc nội dung:** thêm reaction, hỏi lại ngay, nhãn do Claude tự gắn. Nói được cần cải tiến gì, nhưng phải sửa chỉ dẫn hệ thống của bot.
- **C. B cộng danh sách câu hỏi hỏng:** rõ nhất, nhưng đưa nội dung trao đổi của thành viên lên màn hình.

Người dùng chọn A vì trước mắt trang này để vendor thấy bot có ích. Bảng ghi của A được thiết kế để B thêm cột sau này mà không phải đổi cấu trúc.

## Dữ liệu

Bảng mới `asks` trong `messages.sqlite` của mỗi bot, tạo trong `openStore` (`src/store.js`):

| Cột | Ý nghĩa |
|---|---|
| `ts` | thời điểm bot xử lý xong, mili giây |
| `group_id` | group; `NULL` khi hỏi qua chat riêng |
| `user_id` | người hỏi; `NULL` với lần nhắc việc tự động |
| `kind` | `ask` (hỏi trong group), `direct` (chat riêng), `remind` (nhắc việc tự động) |
| `outcome` | `ok`, `busy`, `fail`, `no_claude`, `no_image`, `empty` (lần nhắc không có gì để nhắc) |
| `ms` | thời gian từ lúc nhận câu hỏi đến lúc gửi xong câu trả lời |

Index theo `ts`. Không lưu nội dung. Không xóa dòng cũ (mỗi dòng vài chục byte).

Bot ghi một dòng ở mỗi lối ra của `answer()` và `direct()` trong `src/ask.js`. Lệnh đặt giờ nhắc không tính là câu hỏi. Ghi lỗi thì bỏ qua, không được làm hỏng việc trả lời.

Trang admin đọc qua `src/access-db.js`, cùng kiểu kết nối ngắn chỉ đọc như các tab khác. Bot cũ chưa có bảng `asks` thì trang hiện "Chưa có số liệu".

## Trang

Ngày tính theo giờ Việt Nam.

```
Thống kê                                   Đếm câu hỏi từ 16/12/2026

7 ngày qua (so với 7 ngày trước đó)
[ 42 câu hỏi  ▲ 12 ] [ 9 người hỏi ] [ 6 người quay lại ] [ 14 lần nhắc việc ]
[ 1.930 tin đã theo dõi ] [ 5 group có hoạt động / 7 ] [ 95% trả lời được ]

Câu hỏi theo ngày, 30 ngày        (cột dựng bằng CSS, kèm bảng số cho trình đọc màn hình)

Group               Tin 7 ngày   Câu hỏi 7 ngày   Người hỏi   Tin gần nhất
Phòng kinh doanh        1.204          18             4        hôm nay
Dự án A                   310           9             2        3 ngày trước
Chat riêng                  –          15             3        –
```

- **Câu hỏi:** dòng `ask` và `direct`, mọi kết quả.
- **Người hỏi:** số `user_id` khác nhau trong 7 ngày.
- **Người quay lại:** người hỏi trong 7 ngày qua và đã hỏi ít nhất một lần trong 28 ngày trước đó.
- **Lần nhắc việc:** dòng `remind` có kết quả `ok`.
- **Tin đã theo dõi, group có hoạt động, tin gần nhất:** từ bảng `messages` sẵn có, nên có số ngay cả với ngày trước khi triển khai.
- **Trả lời được:** `ok` trên tổng câu hỏi. Một ô nhỏ, không nhấn mạnh.
- Bảng group xếp theo số câu hỏi giảm dần; group không có tin trong 30 ngày vẫn hiện, để thấy group im lặng.

Không tự làm mới bằng JS; tải lại trang là thấy số mới.

## Ràng buộc

- Giữ các quy tắc của trang admin: HTML dựng ở máy chủ, CSS và JS nội tuyến, mọi giá trị qua `esc()`, kiểm tra đăng nhập trước khi tra bot, tên bot lạ trả 404.
- Chạy trên điện thoại: mỗi lần mở trang là vài câu `SELECT` có index, không quét toàn bảng `messages` (dùng `idx_messages_group_ts` với mốc thời gian).

## Kiểm thử

- `store`: ghi một dòng cho từng kết quả; lỗi ghi không ném ra ngoài.
- `ask`: mỗi lối ra của `answer()` và `direct()` ghi đúng `kind` và `outcome`; lệnh đặt giờ không ghi.
- `access-db`: các phép đếm với dữ liệu mẫu qua ranh giới ngày và ranh giới 7/28 ngày; cơ sở dữ liệu chưa có bảng `asks`.
- `admin-server`: tab cần đăng nhập, tên lạ 404, chỉ chứa số của bot đó, không chứa nội dung tin nhắn hay tên người.

## Để người làm quyết định

- Tên hàm và cách chia câu truy vấn.
- Cách vẽ cột (chiều cao theo phần trăm của ngày cao nhất).
