# Trang quản trị: giao diện enterprise, sẵn sàng cho tài khoản vendor

Ngày: 2026-12-16. Chỉ đụng tới `src/admin-server.js`, test của nó và README. Không đổi bot, không đổi dữ liệu trên đĩa.

## Ý định

Trang quản trị hiện trông như công cụ nội bộ: một trang `/admin` xếp mọi bot thành các thẻ dài, việc của chủ hệ thống lẫn với việc của từng bot. Người dùng muốn nó chuyên nghiệp, kiểu sản phẩm enterprise, và muốn bố cục sẵn cho bước sau: **mỗi vendor một tài khoản, chỉ thấy bot của mình và có toàn quyền trên bot đó**.

## Người dùng đã quyết (2026-12-16)

- Vendor sau này có **toàn quyền trên bot của họ**: mọi thao tác thuộc một bot (kể cả QR Zalo, đổi Claude, khởi động lại, xóa) nằm trong trang của bot đó.
- Cách làm: **hướng A** — khung có thanh bên trái, danh sách bot dạng bảng, mỗi bot một trang riêng có tab.
- Đợt này chỉ làm giao diện; chưa có đăng nhập vendor.

## Mục tiêu

1. Giao diện gọn, nhất quán, kiểu enterprise: thanh bên, bảng, tiêu đề trang có đường dẫn (breadcrumb), nhãn trạng thái rõ.
2. Mọi thứ của một bot nằm dưới `/admin/tenants/<tên>…`; mọi thứ chỉ chủ hệ thống dùng nằm ngoài đó. Thêm đăng nhập vendor sau này không phải dựng lại trang nào.
3. Dùng tốt trên điện thoại như hiện nay.

## Không làm

- Tài khoản vendor, phân quyền, bảng người dùng, nhật ký thao tác.
- Chức năng mới của bot. Không thêm, không bỏ thao tác nào.
- Tìm kiếm, lọc, phân trang cho danh sách bot.

## Điều phải tránh

- Không nới lỏng bảo mật: CSP giữ nguyên (không file CSS/JS/font/ảnh ngoài, mọi thứ nội tuyến), các header, cookie, kiểm tra Origin, giới hạn kích thước body, `esc()` cho mọi giá trị, thông báo chỉ qua mã cố định trong `MESSAGES`.
- Không đổi đường dẫn và tên trường của bất kỳ form POST nào, không đổi `/q/*`, `/l/*`, `/zalo/webhook`, `/admin/state`.
- Trang của bot không được chứa thứ gì của bot khác hay của cả hệ thống (token bot cảnh báo, danh sách bot, thêm bot). Đây là điều kiện để sau này cho vendor xem nguyên trang đó.
- Không thêm thư viện, không thêm bước build.

## Các hướng đã cân nhắc

- **A. Thanh bên + trang riêng cho từng bot (đã chọn).** Trông đúng kiểu enterprise, có chỗ cho mục mới (người dùng, vendor), và trang bot chính là thứ vendor sẽ thấy. Đổi nhiều nhất: thêm hai trang, sửa nhiều test.
- **B. Giữ thanh trên, chỉ tách danh sách và trang bot.** Ít thay đổi hơn nhưng vẫn giống công cụ nội bộ, thanh trên chật khi thêm mục.
- **C. Chỉ đổi màu và khoảng cách.** Rẻ nhất nhưng không chuẩn bị gì cho vendor. Loại.

## Thiết kế

### Khung trang

Mọi trang đã đăng nhập dùng chung một khung:

```
┌────────────┬────────────────────────────────────────────┐
│ Toine      │ Bot › Linh5515            ● Đang chạy [..] │
│            │ ────────────────────────────────────────── │
│ ▸ Bot      │ (nội dung)                                 │
│   Chỉ dẫn chung                                         │
│   Cấu hình chung                                        │
│   Hệ thống │                                            │
│            │                                            │
│ Đăng xuất  │                                            │
└────────────┴────────────────────────────────────────────┘
```

- Thanh bên rộng cố định (khoảng 220px), nền tối hơn nền trang, mục đang mở được tô nổi (`aria-current="page"`). Bốn mục: **Bot** (`/admin`), **Chỉ dẫn chung** (`/admin/instructions`), **Cấu hình chung** (`/admin/settings`), **Hệ thống** (`/admin/system`). Nút **Đăng xuất** ở đáy.
- Màn hình hẹp (≤ 720px): thanh bên thành một dải ngang trên cùng, cuộn ngang được, chỉ bằng CSS (không JS, không nút mở menu).
- Danh sách mục của thanh bên là một tham số của hàm `shell`, không viết cứng trong HTML: sau này vendor nhận một danh sách khác (chỉ bot của họ).
- Giữ hai chế độ sáng/tối theo `prefers-color-scheme`, phông hệ thống. Bảng màu trung tính (xám-xanh đậm cho thanh bên, một màu nhấn xanh), bo góc nhỏ, viền mảnh, chữ 14px.

### Các trang

| Đường dẫn | Nội dung | Ghi chú |
|---|---|---|
| `GET /admin` | Bảng bot + form "Thêm bot" | sửa |
| `GET /admin/tenants/<tên>` | Tab **Tổng quan** của bot | **mới** |
| `GET /admin/tenants/<tên>/access` `/memos` `/instructions` `/settings` | Bốn tab còn lại | chỉ đổi khung và đầu trang |
| `GET /admin/instructions`, `/admin/settings` | Chỉ dẫn chung, cấu hình chung | chỉ đổi khung |
| `GET /admin/system` | Token bot cảnh báo Zalo | **mới** (chuyển từ cuối trang `/admin`) |
| `GET /admin` khi chưa đăng nhập | Trang đăng nhập, cùng phong cách | sửa |

**Danh sách bot (`/admin`).** Một bảng, mỗi bot một dòng, tên bot là link sang trang Tổng quan: Tên · Trạng thái (nhãn: Đang chạy / Sự cố / Không phản hồi / Chưa chạy, cùng quy tắc hiện có) · Phiên Zalo (có + thời điểm lưu / chưa) · Claude (Pro hoặc API key + 4 ký tự cuối / chưa có) · Cảnh báo (tên người nhận / đang tắt / chưa có ai; cột này chỉ hiện khi đã có token cảnh báo). Trên màn hình hẹp bảng cuộn ngang trong khung của nó. Chưa có bot: một dòng trạng thái rỗng. Form "Thêm bot" nằm trong một thẻ ngay dưới bảng. Phần "Chỉ dẫn chung" và "Cảnh báo qua Zalo" ở cuối trang hiện nay bị bỏ khỏi trang này (đã có trên thanh bên).

**Trang một bot.** Đầu trang: breadcrumb `Bot › <tên>`, nhãn trạng thái, nút "Khởi động lại bot" (cùng điều kiện hiển thị hiện có). Dưới đó là năm tab: **Tổng quan**, Quyền hỏi, Ghi nhớ, Chỉ dẫn, Cấu hình. Tab Tổng quan chứa đúng nội dung của thẻ bot hiện nay, chia thành các khối: Trạng thái · Phiên Zalo (QR, xác nhận, link cố định, đổi link) · Claude · Cảnh báo Zalo (khi đã bật) · **Vùng nguy hiểm** (xóa bot, vẫn phải gõ tên để xác nhận). Khối "Trả lời trong group" với bốn nút bị bỏ vì các tab đã thay nó; nhãn "(riêng)" chuyển lên tên tab Chỉ dẫn và Cấu hình.

**Hệ thống (`/admin/system`).** Thẻ "Cảnh báo qua Zalo" hiện có, nguyên văn (tình trạng kênh, form dán token).

### Chuyển hướng sau khi bấm

Đường dẫn POST không đổi; chỉ đổi nơi quay về, để người dùng ở lại đúng trang vừa thao tác:

| Thao tác | Quay về |
|---|---|
| `claude`, `qr`, `confirm`, `restart`, `newlink`, `alertcode`, `alerttoggle`; `delete` khi thất bại | `/admin/tenants/<tên>?msg=…` |
| `delete` thành công | `/admin?msg=deleted` |
| Thêm bot thành công | `/admin/tenants/<tên mới>?msg=added` (bước kế tiếp là QR và Claude) |
| Thêm bot thất bại | `/admin?msg=add-failed` |
| `/admin/zalobot` | `/admin/system?msg=…` |
| `access/*`, `forget`, `instructions`, `settings`, đăng nhập, đăng xuất | như hiện nay |

Các câu trong `MESSAGES` nhắc tới vị trí cũ được sửa cho khớp (ví dụ "xem cột đăng nhập QR", "xem mục Cảnh báo Zalo của bot").

### Tự làm mới

Đoạn script hỏi `/admin/state` mỗi 3 giây hiện có được đặt ở cả trang danh sách và tab Tổng quan, và tải lại **chính trang đang mở** (không còn luôn về `/admin`). Quy tắc "không tải lại khi đang gõ dở" giữ nguyên. `/admin/state` vẫn trả trạng thái của mọi bot; lọc theo vendor là việc của đợt sau.

### Chuẩn bị cho vendor (chỉ là cách tổ chức, chưa có chức năng)

- Hàm dựng trang bot chỉ nhận dữ liệu của một bot.
- Thanh bên nhận danh sách mục làm tham số.
- Mọi route của bot đã chung một tiền tố `/admin/tenants/<tên>`, nên sau này chỉ cần một chỗ kiểm tra "tài khoản này có được vào bot này không".

## Quyết định của người viết (chưa hỏi người dùng)

- Thêm bot xong thì mở luôn trang của bot mới.
- Xóa bot nằm trong trang bot (thuộc "toàn quyền"); thêm bot là việc của chủ hệ thống.
- Không hiện tên người đang đăng nhập trên thanh bên (lớp `auth` hiện không trả tên; để dành cho đợt tài khoản vendor).
- Giữ nguyên toàn bộ câu chữ tiếng Việt hiện có, trừ những câu chỉ vị trí cũ.
- Tab Chỉ dẫn và Cấu hình của bot **vẫn hiện** chỉ dẫn chung (chỉ đọc) và giá trị cấu hình chung làm chữ mờ, như hiện nay: đó là thứ đang áp dụng cho chính bot này. Điều "trang bot không chứa thứ của cả hệ thống" nói về bí mật và thao tác (token cảnh báo, danh sách bot, thêm bot), không cấm phần chỉ đọc này. Có cho vendor xem chỉ dẫn chung hay không là việc của đợt tài khoản vendor.
- Danh sách bot có thêm nhãn "cần xử lý" cạnh tên bot, để không phải mở từng bot: **Chờ xác nhận** khi có lần đăng nhập QR đang ở bước `confirming`, **Cảnh báo lỗi** khi lần gửi cảnh báo gần nhất bị Zalo từ chối (`alert.failAt` khác null). Nội dung sự cố vẫn chỉ hiện ở trang bot; nhãn "Sự cố" trong cột Trạng thái là đủ để biết phải mở.
- "Khởi động lại bot" bấm từ tab nào cũng quay về tab Tổng quan (nơi hiện trạng thái), theo bảng chuyển hướng. Không dùng Referer.
- Thuộc tính `data-bot`, `data-part` giữ lại nếu test còn cần; không cam kết giữ.

## Để người làm tự quyết

- Giá trị màu, khoảng cách, cỡ chữ cụ thể; tên lớp CSS; cách tách hàm trong `admin-server.js` (file đang 699 dòng: được tách phần CSS và phần dựng trang ra file riêng nếu thấy gọn hơn).
- Cách viết lại các test đang kiểm tra HTML và `Location` cũ.

## Kiểm tra

- `npm test` xanh. Test được cập nhật theo nơi chuyển hướng mới; thêm test cho `GET /admin/tenants/<tên>` (200 khi đã đăng nhập, chuyển về `/admin` khi chưa, 404 khi tên không tồn tại) và `GET /admin/system` (tương tự), và một test rằng trang bot A không chứa tên bot B.
- Chạy `npm run admin -- --local`, xem bằng mắt các trang ở khổ rộng và khổ điện thoại, sáng và tối.
- README: sửa những câu chỉ vị trí cũ ("ở cuối trang admin", "trên dòng của bot", "cột Trạng thái").
