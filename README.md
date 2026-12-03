# bot-zalo

Bot lưu trữ tin nhắn group Zalo, mỗi đối tác (tenant) một tiến trình, một tài khoản Zalo, một file SQLite riêng. Dùng thư viện không chính thức `zca-js`.

## Yêu cầu

- Node.js 24, `npm install`.
- pm2 (`npm install -g pm2`) để chạy lâu dài.
- Mỗi đối tác một check trên [healthchecks.io](https://healthchecks.io): **Period 5 phút, Grace 10 phút**. Kênh báo (email, Slack…) cấu hình ở mục *Integrations* của project trên healthchecks.io; bot chỉ gửi ping, không tự gửi email.
- Đồng hồ máy chạy bot đồng bộ NTP. Lệch quá 2 phút sẽ làm bot báo "điếc" sai hoặc bỏ sót khoảng tin rất mới.

## Thêm đối tác

```sh
mkdir tenants/<tên>
cp tenant.env.example tenants/<tên>/.env
```

Điền `HEALTHCHECK_URL` (URL ping của check, dạng `https://hc-ping.com/...`) vào `tenants/<tên>/.env`. URL này là bí mật: ai có nó đều gửi được tin báo giả.

`<tên>` chỉ gồm chữ, số, `-`, `_`. Thư mục dữ liệu mặc định là `tenants/`; đổi bằng biến môi trường `DATA_DIR`.

## Đăng nhập (QR)

```sh
npm run login -- <tên>
```

1. Lệnh in ra `http://127.0.0.1:<cổng>/<mã>`. Đưa cổng đó ra HTTPS, ví dụ:
   ```sh
   cloudflared tunnel --url http://127.0.0.1:<cổng>
   ```
2. Gửi cho đối tác đường dẫn HTTPS mà cloudflared in ra, **kèm** `/<mã>` ở cuối (thiếu mã thì trang trả 404).
3. Đối tác mở trang, quét QR bằng Zalo trên điện thoại của tài khoản bot. QR hết hạn thì trang tự đổi mã mới (tối đa 10 lần).
4. Terminal hỏi `Tài khoản vừa đăng nhập: <tên>. Lưu phiên? (y/n)`. Kiểm tra đúng tài khoản rồi gõ `y`. Phiên được lưu vào `tenants/<tên>/credentials.json`.
5. Tắt cloudflared.

## Chạy lâu dài

```sh
pm2 start src/run.js --name <tên> --exp-backoff-restart-delay=5000 --stop-exit-codes 2 -- <tên>
pm2 save
```

Nếu dùng `DATA_DIR`, đặt nó trong môi trường khi chạy `pm2 start`. Xem log: `pm2 logs <tên>`. Dừng: `pm2 stop <tên>`.

Sau khi bot thoát mã 2 (cần login lại): chạy lại phần *Đăng nhập* rồi `pm2 restart <tên>`.

## Mã thoát

| Mã | Ý nghĩa | pm2 |
|----|---------|-----|
| 0 | Dừng có chủ đích (Ctrl+C, `pm2 stop`) | không khởi động lại |
| 1 | Lỗi tạm thời (mạng, kết nối rớt hẳn, đối soát treo…) | khởi động lại, chờ tăng dần |
| 2 | Cần người xử lý (cấu hình sai, thiếu/hỏng/bị từ chối phiên, không mở được DB) | dừng hẳn |

## Tin báo

Bot ping healthchecks.io mỗi 5 phút khi đang kết nối và lần đối soát gần nhất thành công. Tin lỗi gửi qua ping `/fail` (check chuyển sang *down*); nội dung tin xem ở mục *Events* của check. Mọi tin có dạng `[<tên>] <nội dung>`.

| Tin báo | Ý nghĩa | Việc phải làm |
|---------|---------|---------------|
| *(healthchecks.io báo check down, không có tin của bot)* | Bot không ping quá 15 phút: tiến trình chết, máy tắt, mất mạng, hoặc chưa đối soát thành công | `pm2 status`, `pm2 logs <tên>` |
| `cần login lại: chưa có phiên` | Chưa có `credentials.json` (thoát 2) | Làm phần *Đăng nhập*, rồi `pm2 restart <tên>` |
| `cần login lại: file phiên hỏng` | `credentials.json` không đọc được (thoát 2) | Như trên |
| `cần login lại: phiên bị từ chối (...)` | Zalo không nhận phiên đã lưu (thoát 2). Có thể là lỗi mạng tạm thời lúc đăng nhập | Thử `pm2 restart <tên>` một lần; vẫn báo thì đăng nhập lại |
| `không kết nối được Zalo: ...` | Đăng nhập lỗi do mạng hoặc Zalo (thoát 1) | pm2 tự chạy lại; lặp lại nhiều lần thì kiểm tra mạng |
| `không mở được cơ sở dữ liệu: ...` | Không mở được file SQLite (thoát 2) | Kiểm tra quyền, dung lượng đĩa, file `messages.sqlite` |
| `mất kết nối quá 2 phút (mã ...)` | Kết nối realtime rớt chưa nối lại được | Thường tự hết; tin bị lỡ sẽ được bù khi nối lại |
| `đã kết nối lại` | Nối lại sau tin báo trên (ping thành công) | Không cần làm gì |
| `kết nối đóng hẳn (mã ...)` | Hết lượt thử nối lại (thoát 1) | pm2 tự chạy lại |
| `tài khoản đang được mở ở nơi khác (Zalo Web?)` | Tài khoản bot vừa mở trên Zalo Web/PC khác (thoát 1) | Đăng xuất phiên kia. Không mở Zalo Web bằng tài khoản bot |
| `lỗi listener: ...` | Kết nối realtime báo lỗi | Theo dõi; đi kèm tin rớt kết nối thì xử lý theo tin đó |
| `lỗi xử lý sự kiện: ...` | Một sự kiện (tin, thu hồi…) xử lý lỗi; các sự kiện sau vẫn chạy | Xem `pm2 logs`; lặp lại thì báo người phát triển |
| `bot đã bị đưa ra khỏi group <id>` | Tài khoản bot rời / bị xóa / bị chặn khỏi group | Liên hệ đối tác thêm lại bot nếu cần |
| `kết nối điếc: bù được <n> tin lẽ ra phải nhận trực tiếp` | Kết nối realtime đang mở nhưng không nhận tin (thoát 1, tin đã được bù) | pm2 tự chạy lại; lặp lại thì kiểm tra đồng hồ máy (NTP) |
| `đối soát treo quá 10 phút` | Lần bù tin không xong sau 10 phút (thoát 1) | pm2 tự chạy lại |
| `đối soát thất bại 3 lần liên tiếp: ...` | Bù tin lỗi 3 lần liền (mỗi 15 phút); bot vẫn chạy nhưng ngừng ping | Xem `pm2 logs`; có thể phiên đã hỏng → đăng nhập lại |
| `bot đã ngừng quá 7 ngày: <k> group có khoảng tin không lấy lại được` | Bot ngừng quá 7 ngày; tin cũ hơn 7 ngày trong khoảng đó không bù được | Ghi nhận khoảng trống với đối tác |
| `không lưu được phiên: ...` | Không ghi được cookie mới (file cũ giữ nguyên) | Kiểm tra quyền ghi / dung lượng đĩa |
| `sao lưu thất bại: ...` | Sao lưu hằng ngày (`tenants/<tên>/backups/`, giữ 7 bản) lỗi | Kiểm tra dung lượng đĩa |
| `không khởi động được listener: ...` | Không mở được kết nối realtime (thoát 1) | pm2 tự chạy lại |
| `lỗi không lường trước: ...` | Lỗi chưa xử lý trong code (thoát 1) | pm2 tự chạy lại; báo người phát triển kèm `pm2 logs` |

## Cảnh báo

- **Không mở Zalo Web / Zalo PC bằng tài khoản bot.** Zalo chỉ cho một kết nối web; bot sẽ bị đá ra.
- **Mỗi đối tác đúng một tiến trình.** Không chạy hai tiến trình cho cùng một `<tên>`.
- **Đặt `DATA_DIR` ra ngoài thư mục OneDrive** trước khi dùng dữ liệu thật của đối tác (file phiên, tin nhắn, sao lưu không được đồng bộ lên cloud).
- `zca-js` là thư viện không chính thức: Zalo có thể khóa tài khoản bot bất cứ lúc nào. Dùng tài khoản riêng cho bot.
