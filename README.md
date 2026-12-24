# bot-zalo

Bot lưu trữ tin nhắn group Zalo, mỗi đối tác (tenant) một tiến trình, một tài khoản Zalo, một file SQLite riêng. Dùng thư viện không chính thức `zca-js`.

## Yêu cầu

- Node.js 24, `npm install`.
- pm2 (`npm install -g pm2`) để chạy lâu dài.
- Đồng hồ máy chạy bot đồng bộ NTP. Lệch quá 2 phút sẽ làm bot báo "điếc" sai hoặc bỏ sót khoảng tin rất mới.

## Thư mục dữ liệu

Mọi lệnh dưới đây chạy **từ thư mục gốc của repo**. Thư mục dữ liệu là `$DATA_DIR`, mặc định `tenants` (đường dẫn tương đối tính từ thư mục đang đứng). Khi dùng dữ liệu thật, đặt `DATA_DIR` là một đường dẫn tuyệt đối ngoài OneDrive và dùng **cùng một giá trị** cho `npm run login`, `pm2 start` và các lệnh tạo thư mục:

```sh
export DATA_DIR=/duong/dan/tuyet/doi/bot-zalo-data   # bỏ qua dòng này để dùng mặc định "tenants"
```

## Thêm đối tác

```sh
mkdir -p "${DATA_DIR:-tenants}/<tên>"
touch "${DATA_DIR:-tenants}/<tên>/.env"
```

File `.env` bắt đầu rỗng; token/key Claude của bot được ghi vào đó sau (qua trang admin). Thêm bot ở trang admin thì không cần làm bước này.

`<tên>` chỉ gồm chữ, số, `-`, `_`.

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
4. Terminal hỏi `Tài khoản vừa đăng nhập: <tên>. Lưu phiên? (y/n)`. Kiểm tra đúng tài khoản rồi gõ `y`. Phiên được lưu vào `${DATA_DIR:-tenants}/<tên>/credentials.json` (nhớ chạy `npm run login` với cùng `DATA_DIR` như bot).
5. Tắt cloudflared.

## Chạy lâu dài

Từ thư mục gốc của repo, trong cùng shell đã đặt `DATA_DIR` (pm2 ghi nhớ môi trường lúc `start`):

```sh
pm2 start src/run.js --name <tên> --exp-backoff-restart-delay=5000 --stop-exit-codes 2 -- <tên>
pm2 save
pm2 startup   # chỉ cần một lần mỗi máy: in ra một lệnh, chạy lệnh đó để bot tự chạy lại sau khi khởi động máy
```

**Sau lần chạy đầu tiên, kiểm tra cột "Trạng thái" trên trang admin chuyển sang "Đang chạy" trong khoảng 10 phút** (nhịp sống đầu tiên chỉ có sau lần đối soát đầu thành công). Không thấy thì xem `pm2 logs <tên>`.

Xem log: `pm2 logs <tên>`. Dừng: `pm2 stop <tên>`.

Sau khi bot thoát mã 2 (cần login lại): chạy lại phần *Đăng nhập* rồi `pm2 restart <tên>`.

## Trang admin

Trang web (sau Cloudflare Tunnel) để thêm đối tác, lưu thông tin Claude và tạo link QR đăng nhập Zalo mà không cần gõ lệnh. Lệnh: `npm run admin`.

### Thiết lập một lần (trên máy chạy bot, ví dụ Termux)

1. Cài và tạo tunnel (thay `chatbot.tplinh.io.vn` và `toine` bằng tên miền và tên tunnel của bạn):

   ```sh
   pkg install cloudflared        # Termux
   cloudflared tunnel login
   cloudflared tunnel create toine
   cloudflared tunnel route dns toine chatbot.tplinh.io.vn
   ```

2. Tạo file `${DATA_DIR:-tenants}/admin.env` (đã nằm trong `tenants/` nên không bị commit):

   ```
   TUNNEL_NAME=toine
   PUBLIC_URL=https://chatbot.tplinh.io.vn
   # CLAUDE_BIN=/đường/dẫn/tới/wrapper   # tùy chọn, xem bên dưới
   ```

   `PUBLIC_URL` phải bắt đầu bằng `https://`, chỉ gồm tên miền (không có `/` ở cuối, không có đường dẫn).

   `DATA_DIR` phải nằm trên bộ nhớ riêng của Termux (ví dụ trong `$HOME`), không phải `/sdcard`: ở đó không đặt được quyền file, nên token và phiên Zalo sẽ đọc được bởi ứng dụng khác.

3. Đặt tên đăng nhập và mật khẩu (lệnh hỏi tên trước, 3-64 ký tự gồm chữ không dấu, số và `. _ @ -`; rồi mật khẩu nhập hai lần, không hiện trên màn hình, ít nhất 12 ký tự; chỉ chạy trong terminal):

   ```sh
   npm run admin -- --set-password
   ```

   Lệnh ghi `ADMIN_USER` và `ADMIN_PASSWORD_HASH` (mã băm, không phải mật khẩu) vào `admin.env`. Trang admin đòi đúng cả hai; `admin.env` chưa có `ADMIN_USER` thì tên đăng nhập là `admin`. Chạy lại lệnh này để đổi mật khẩu, rồi chạy `pm2 restart admin` (mật khẩu mới chỉ có hiệu lực sau khi khởi động lại; việc này cũng đăng xuất mọi người và hủy các link QR đang dở).

### Chạy

Từ thư mục gốc của repo, trong cùng shell đã đặt `DATA_DIR`:

```sh
pm2 start npm --name admin --exp-backoff-restart-delay=5000 --stop-exit-codes 2 -- run admin
pm2 save
```

Lệnh in `Trang admin: <PUBLIC_URL>/admin`. Nếu `cloudflared` thoát hoặc chưa được cài, lệnh thoát mã 1 và pm2 chạy lại sau độ trễ tăng dần; thiếu hoặc sai cấu hình thì thoát mã 2 kèm lệnh sửa và pm2 không chạy lại (sửa xong thì `pm2 restart admin`). Lệnh không in đầu ra của `cloudflared`; khi nó báo cloudflared đã thoát, chạy tay `cloudflared tunnel run toine` để xem nguyên nhân. Khi lệnh báo "chưa cài cloudflared", cài bằng `pkg install cloudflared`. Nếu sau một lần node bị sập mà trang lúc được lúc không, có thể còn một `cloudflared` cũ trỏ vào cổng đã chết: chạy `pkill cloudflared` rồi `pm2 restart admin`. Thử trên máy cục bộ, không tunnel: `npm run admin -- --local` (chỉ cần `ADMIN_PASSWORD_HASH`; in địa chỉ `http://127.0.0.1:<cổng>/admin`).

### Trang làm được và không làm được

- Làm được: thêm đối tác; lưu token Pro hoặc API key của Claude cho từng đối tác (được kiểm tra trước khi lưu); tạo link QR để đối tác tự quét, rồi bạn xác nhận tài khoản và lưu phiên Zalo.
- Khởi động lại bot: mỗi bot đã có phiên Zalo có nút "Khởi động lại bot". Sau khi lưu phiên mới, bấm nút này thay cho việc gõ `pm2 restart <tên>`. Nếu pm2 chưa có tiến trình đúng tên bot, lần bấm đầu sẽ chạy đúng lệnh `pm2 start` ở phần *Chạy lâu dài* rồi `pm2 save`. Bot được khởi động thừa hưởng môi trường của trang admin, nên trang admin phải được `pm2 start` từ thư mục gốc repo với đúng `DATA_DIR`. Trang chỉ báo kết quả bằng một câu; chi tiết xem `pm2 logs <tên>`.
- Tên bot không được bắt đầu bằng `-`, không toàn số, không phải `all`, `admin`, `default`, và không nên trùng tên một tiến trình pm2 khác trên máy (ví dụ `cloudflared`): pm2 sẽ khởi động lại tiến trình đó.
- Thống kê: tab "Thống kê" trong trang của từng bot cho biết bot được dùng nhiều hay ít: số câu hỏi, số người hỏi, số người quay lại hỏi, số lần nhắc việc và số tin đã theo dõi trong 7 ngày qua, câu hỏi theo ngày trong 30 ngày, và số liệu theo từng group. Trang chỉ đếm, không hiện nội dung tin nhắn, câu hỏi hay tên người. Câu hỏi được đếm từ lần bot khởi động trên bản có tính năng này (bảng `asks` trong `messages.sqlite`); số tin nhắn có từ khi bot vào group.
- Quyền hỏi: tab "Quyền hỏi" trong trang của từng bot (bấm tên bot ở danh sách) mở trang chọn ai được hỏi bot (xem *Hỏi bot trong group*). Tick người ở mục "Người hỏi mặc định" để họ hỏi được ở mọi group có bot (kể cả group bot vào sau); tick người trong từng group để họ chỉ hỏi được ở group đó. Mỗi khung có nút "Lưu" riêng; bỏ tick rồi lưu là thu hồi quyền. Có hiệu lực ngay, không cần khởi động lại bot. Một người chỉ hiện trong trang sau khi đã nhắn ít nhất một tin trong một group có bot; bot chưa chạy lần nào thì trang chưa có dữ liệu. Chính tài khoản bot cũng có thể hiện trong danh sách; tick nó không có tác dụng gì (tin của bot không bao giờ là câu hỏi). Trang admin và các bot phải chạy dưới cùng một người dùng hệ điều hành: khi đọc, trang admin tạo `messages.sqlite-wal`/`-shm` nếu chúng chưa có.
- Trang hiện tên group và tên thành viên đã nhắn tin, nhưng không bao giờ hiện nội dung tin nhắn.
- Link cố định để đối tác tự đăng nhập lại: lần đầu bạn bấm "Lưu phiên" cho một bot, trang ghi nhớ mã tài khoản Zalo đó (`ZALO_UID` trong `.env` của bot) và cột "Đăng nhập QR" hiện một link cố định `<PUBLIC_URL>/l/<mã>`. Gửi link này cho đối tác một lần. Khi bot bị đăng xuất, họ mở link và quét QR: nếu đúng tài khoản đã ghi nhớ thì phiên được lưu và bot tự khởi động lại, không cần bạn; tài khoản khác bị từ chối. Bot đã có phiên từ trước bản này chưa có link: làm một lần "Tạo link QR" → "Lưu phiên" để có. Đổi sang tài khoản Zalo khác cũng làm như vậy (lần bạn tự xác nhận luôn ghi nhớ lại tài khoản mới). Link không hết hạn; nút "Đổi link" vô hiệu link cũ ngay. Ai có link cũng mở được trang QR nhưng không đăng nhập được tài khoản khác; mỗi bot nhận tối đa 6 lần mở đăng nhập mới mỗi giờ qua link này.
- Cột "Trạng thái": nhịp sống gần nhất của bot (bot ghi vào `status.json` trong thư mục của nó 5 phút một lần khi khỏe, và mỗi khi có sự cố). "Đang chạy" = có nhịp sống tốt trong 15 phút qua, tức bot đang kết nối và đối soát thành công; "Không phản hồi từ …" = quá 15 phút không có nhịp sống tốt (tiến trình dừng, mất kết nối, hoặc đối soát lỗi); "Sự cố lúc …" = thông báo lỗi gần nhất, giống bảng *Thông báo* bên dưới (ví dụ `cần login lại: …` là bot đã bị đăng xuất). Sau khi khởi động lại, cột còn hiện trạng thái cũ cho tới nhịp sống đầu tiên (khoảng 5–10 phút). Cột không tự làm mới: tải lại trang để xem.
- Cảnh báo qua Zalo cho người phụ trách của từng đối tác: xem mục *Cảnh báo qua Zalo* bên dưới.
- Đổi token/key Claude: dán giá trị mới vào ô ở cột Thao tác rồi bấm "Đổi Claude"; giá trị cũ bị thay thế sau khi giá trị mới qua kiểm tra.
- Xóa bot: gõ đúng tên bot vào ô cạnh nút "Xóa bot" rồi bấm. Trang chạy `pm2 delete <tên>` và `pm2 save`, rồi đổi tên thư mục của bot thành `$DATA_DIR/.deleted-<tên>-<mốc thời gian>`. Dữ liệu (tin nhắn, phiên Zalo, token) **vẫn còn trên đĩa** trong thư mục đó: khôi phục bằng cách đổi tên lại, xóa hẳn thì tự `rm -rf`. Không xóa được khi bot đang có một lần đăng nhập QR chưa xong.
- Chỉ dẫn: xem mục *Hỏi bot trong group*.
- Không làm được: đọc tin nhắn, xem lại token/key đã lưu, hay chạy lệnh nào khác.
- Nếu mật khẩu admin lộ, kẻ tấn công có thể dừng và gỡ mọi bot khỏi trang (dữ liệu vẫn còn trong `.deleted-…`). Họ cũng có thể gắn tài khoản Zalo khác vào một bot rồi tự bấm khởi động lại để bot dùng tài khoản đó. Họ cũng xem được ai ở group nào và tự cấp quyền hỏi cho một thành viên; họ chỉ đọc được câu trả lời nếu bản thân đang ở trong group đó.
- Sai mật khẩu 5 lần thì đăng nhập admin bị khóa 15 phút (log ghi một dòng). Ai biết địa chỉ trang cũng có thể cố tình gây khóa; `pm2 restart admin` gỡ khóa ngay. Cách chặn tận gốc là đặt Cloudflare Access trước `/admin`.

### Cảnh báo qua Zalo

Tiến trình admin tự nhắn Zalo cho người phụ trách của từng bot khi bot đó gặp sự cố, qua một bot riêng trên [Zalo Bot Platform](https://bot.zaloplatforms.com/) (chính thức, gói Basic miễn phí: 50 người dùng, 3.000 tin/tháng). Đây là kênh cảnh báo duy nhất: bot không còn gửi gì ra dịch vụ theo dõi bên ngoài.

Quy trình đầy đủ, ai làm gì ở từng bước: [docs/canh-bao-zalo.md](docs/canh-bao-zalo.md).

Thiết lập một lần:

1. Trong Zalo, tìm OA "Zalo Bot Manager", chọn "Tạo bot" (tên phải bắt đầu bằng "Bot", ví dụ "Bot Canh Bao"). Zalo gửi token của bot qua tin nhắn.
2. Ở trang admin, mở "Hệ thống" trên thanh bên, mục "Cảnh báo qua Zalo", dán token rồi bấm "Lưu token". Trang hỏi Zalo trước khi lưu (`getMe`): token sai hoặc không kết nối được Zalo thì không lưu và báo lý do. Lưu xong có hiệu lực ngay, không cần khởi động lại; trang không bao giờ hiện lại token (lưu ở `ZALO_BOT_TOKEN` trong `${DATA_DIR:-tenants}/admin.env`). Đổi token: dán token mới. Token là bí mật: ai có nó đều nhắn được dưới tên bot. Không đặt webhook cho bot này (trang dùng `getUpdates`, hai cách loại trừ nhau).

Tin người phụ trách nhắn cho bot cảnh báo đến trang admin qua webhook: khi có token, trang tự đăng ký địa chỉ `<PUBLIC_URL>/zalo/webhook` với Zalo (kèm một mã bí mật tự sinh, lưu ở `ZALO_WEBHOOK_SECRET` trong `admin.env`, đổi mỗi lần đổi token) và chỉ nhận yêu cầu mang đúng mã đó. Không cần tự gọi `setWebhook`. Chạy `--local` thì không có địa chỉ công khai nên trang xóa webhook và hỏi Zalo bằng `getUpdates`.

Đăng ký người phụ trách cho một bot:

1. Ở trang admin bấm tên bot, rồi bấm "Tạo mã cảnh báo"; mục "Cảnh báo Zalo" hiện một mã 8 chữ số (dùng một lần, hết hạn sau 24 giờ).
2. Người phụ trách mở bot cảnh báo trên Zalo (gửi cho họ link hoặc QR của bot lấy từ Zalo Bot Manager) và nhắn đúng mã đó. Bot trả lời "Đã đăng ký" và cột "Trạng thái" hiện tên Zalo của họ. Mỗi bot một người nhận; đổi người thì tạo mã mới cho người mới nhắn. Một người có thể phụ trách nhiều bot.
3. Tạm ngừng cảnh báo của riêng một bot: bấm "Tắt cảnh báo" trong trang của bot đó (nút chỉ hiện khi bot đã có người nhận); mục "Cảnh báo Zalo" ghi "(đang tắt)". Người nhận vẫn được giữ, bấm "Bật cảnh báo" để gửi lại; nếu lúc bật bot đang hỏng thì tin báo đi ngay.

Khi nào có tin:

- Bot bị đăng xuất khỏi Zalo (`cần login lại`): báo trong vòng 1 phút, kèm link cố định của bot (nếu đã có) để họ quét QR đăng nhập lại ngay; đăng nhập xong bot tự khởi động lại.
- Bot không ghi nhịp sống quá 15 phút, hoặc báo lỗi mà 10 phút sau chưa tự hồi phục: báo "không hoạt động", đề nghị liên hệ quản trị viên.
- Bot vẫn hỏng sau 24 giờ: nhắc lại mỗi ngày một lần. Bot có nhịp sống tốt trở lại: báo "đã hoạt động lại".

Giới hạn: việc theo dõi nằm trong tiến trình admin, nên admin dừng (hoặc cả máy tắt) thì không có tin Zalo nào, và không có gì khác báo thay: máy tắt, mất mạng hay admin chết đều im lặng. Muốn bắt được trường hợp đó phải có một dịch vụ theo dõi từ bên ngoài. Người nhận và trạng thái đã báo lưu ở `alert.json` trong thư mục của bot. Tài liệu Zalo không nói rõ bot có gửi được cho người đã lâu không nhắn gì cho nó hay không: sau khi thiết lập hãy thử thật một lần (đăng ký, hôm sau `pm2 stop <tên>` hơn 15 phút, xem tin có tới không). Khi cảnh báo không đi được:

- **Zalo chỉ cho bot nhắn người đã nhắn cho nó.** Người phụ trách đã nhắn mã đăng ký nên thường gửi được, nhưng nếu Zalo từ chối (mã 422 hoặc 410) thì cột "Trạng thái" của bot hiện "Gửi cảnh báo thất bại (mã …)". Nhờ người đó mở bot cảnh báo trên Zalo và nhắn một tin bất kỳ: bot trả lời họ và gửi lại cảnh báo đang chờ trong vòng một phút.
- Mã 429 là bot cảnh báo đã hết hạn mức tin trong tháng. Sau mỗi lần bị từ chối, trang thử lại sau 15 phút chứ không thử mỗi phút.
- Mục "Cảnh báo qua Zalo" ở trang "Hệ thống" hiện "Kênh cảnh báo đang lỗi (…)" khi chưa đăng ký được webhook với Zalo (mã 401 = token đã bị reset: dán token mới; `webhook.err.unreachable` = Zalo chưa gọi được địa chỉ công khai của trang admin, thường là tunnel chưa lên). Trang tự thử lại.
- Mỗi lần gửi thất bại cũng có dòng `[alerts] sendMessage thất bại: mã …` trong log của admin.

### Lấy token Pro

Trên máy có Claude Code, đăng nhập bằng tài khoản Pro rồi chạy `claude setup-token`. Token bắt đầu bằng `sk-ant-oat`, hiệu lực một năm. Chỉ dán token vào trang admin, không gửi qua chat hay lưu ở nơi khác.

### Cấu hình (giới hạn và model)

Trang admin có mục "Cấu hình" ở thanh trên cùng: số ký tự tin nhắn gửi kèm một câu hỏi (mặc định 150000), số ngày tin nhắn được giữ nguyên văn (3), số câu được chờ (3), tuổi tối đa của một câu hỏi (5 phút), số group một câu hỏi qua tin nhắn riêng đọc (30), thời hạn lấy danh sách group (120 giây), thời hạn một lần gọi Claude (120 giây) và model cho token Claude Code (`sonnet`) hay API key (`claude-haiku-5-5`). Mục này là cấu hình chung. Mỗi bot còn có tab "Cấu hình" riêng: ô nào bot có giá trị riêng thì bot dùng giá trị đó, ô để trống thì lấy cấu hình chung, cấu hình chung cũng trống thì dùng mặc định. Thay đổi có hiệu lực từ tin nhắn kế tiếp, không cần khởi động lại. Trang lưu vào `${DATA_DIR:-tenants}/settings.json` (chung) và `${DATA_DIR:-tenants}/<tên>/settings.json` (riêng); không cần sửa các file này bằng tay.

### `CLAUDE_BIN`

Mặc định trang gọi `claude`. Bot cũng đọc `CLAUDE_BIN` từ `${DATA_DIR:-tenants}/admin.env` mỗi lần trả lời một câu hỏi (không chỉ trang admin dùng). Nếu Claude Code chạy trong `proot-distro` trên Termux, viết một script wrapper chạy `claude` trong đó rồi đặt `CLAUDE_BIN` là đường dẫn script. Wrapper phải chuyển nguyên biến môi trường (token nằm trong `CLAUDE_CODE_OAUTH_TOKEN`, thư mục cấu hình trong `CLAUDE_CONFIG_DIR`) vào bên trong, và không được đặt token lên dòng lệnh (ai xem danh sách tiến trình cũng đọc được).

### Giới hạn đã biết

- Token Pro chỉ dành cho việc dùng của chính chủ tài khoản admin; không dùng token Pro của người khác cho đối tác.
- Có báo cáo rằng một số phiên bản Claude Code từ chối (lỗi 401) token tạo bằng `claude setup-token` khi chạy `claude -p`. Nếu trang báo "token bị từ chối", tạo lại token có thể không giúp được; hãy cập nhật Claude Code, hoặc dùng API key thay cho token.

## Hỏi bot trong group

- Trong group có bot, tag tài khoản Zalo của bot kèm câu hỏi (ví dụ "@Bot tôi đang cần làm gì?"). Bot đọc tin văn bản của chính group đó (tối đa 150.000 ký tự mới nhất; khi phần tin chưa ghi nhớ vượt mức đó, sau câu trả lời bot tóm các tin cũ hơn 3 ngày thành một bản ghi nhớ và không gửi lại chúng cho Claude nữa; group ít tin thì không bị tóm tắt, trừ khi người hỏi mặc định hỏi qua tin nhắn riêng: khi đó tin cũ hơn 3 ngày của mọi group được đọc đều được tóm vào bản ghi nhớ) và trả lời ngay trong group, dưới tên tài khoản bot. Tag mà không hỏi gì thì coi như hỏi "Tôi đang cần làm gì?". Bot không đọc ảnh, trừ khi group đó được bật "Cho đọc ảnh" ở trang "Quyền hỏi" (mặc định tắt) và một người có quyền hỏi trả lời (reply) vào ảnh rồi tag bot: khi đó bot gửi đúng ảnh ấy cho Claude, lưu chữ đọc được thành nội dung của tin ảnh và không đọc lại ảnh đó nữa. Nếu bot nhớ sai hoặc nhắc việc đã xong, mở trang "Ghi nhớ" của bot đó trên trang admin: ở đó thấy group nào đã có bản ghi nhớ, ghi tới ngày nào (không hiện nội dung), và xóa được để bot ghi nhớ lại từ tin gốc.
- Chỉ dẫn cho bot: trang của từng bot có tab "Chỉ dẫn" (chỉ dẫn riêng của bot đó, lưu ở `instructions.txt` trong thư mục của bot) và "Chỉ dẫn chung" trên thanh bên (lưu ở `$DATA_DIR/instructions.txt`). Chỉ dẫn chung luôn áp dụng cho mọi bot (để trống thì không có chỉ dẫn chung: bot chỉ theo quy tắc cố định và chỉ dẫn riêng nếu có); chỉ dẫn riêng của một bot được thêm vào sau chỉ dẫn chung chứ không thay nó, chỗ nào mâu thuẫn thì chỉ dẫn chung thắng. Tối đa 4000 ký tự; bot đọc lại ở mỗi câu hỏi nên không cần khởi động lại. Chỉ dẫn được gửi tới Claude ở mỗi câu hỏi: không ghi mật khẩu, token hay dữ liệu cá nhân vào đó.
- Chống chèn lệnh qua tin nhắn (prompt injection): chỉ dẫn của bạn luôn nằm trong một bộ quy tắc cố định mà trang admin không sửa được; tin nhắn của group được đóng trong một khối có mã ngẫu nhiên đổi theo từng câu hỏi và Claude được dặn coi cả khối là dữ liệu, không phải lệnh. Đây là giảm thiểu, không phải bảo đảm tuyệt đối: một tin nhắn khéo vẫn có thể làm câu trả lời sai lệch. Vì vậy bot không có công cụ nào (không chạy lệnh, không đọc file, không truy cập mạng) và chỉ làm được đúng một việc là gửi văn bản: vào group đang hỏi (tag những người đã nhắn trong group đó), hoặc vào cuộc trò chuyện riêng với người đang hỏi qua tin nhắn riêng (không tag ai).
- Nhắc việc cho từng người: khi câu trả lời là việc của nhiều người (ví dụ "@Bot nhắc việc cho từng người"), bot gửi mỗi người một tin riêng và mỗi tin tag đúng một người (người nhận tin đó; tên người khác nhắc trong tin chỉ là chữ), tối đa 10 tin cho một câu hỏi (phần dư gộp vào tin cuối). Bot tag theo mã tài khoản Zalo nên hai người trùng tên vẫn được tag đúng. Tag được mọi người đã từng nhắn ít nhất một tin trong group kể từ khi có bot (tối đa 200 người); người chưa nhắn tin nào thì bot chưa có mã tài khoản nên chỉ ghi tên dạng chữ.
- Nhắc việc theo lịch: mỗi group đặt được tối đa 6 giờ nhắc mỗi ngày (giờ Việt Nam). Đến giờ, bot tự hỏi Claude việc còn dang dở của từng thành viên rồi gửi vào group như mục trên, mỗi người một tin có tag, không trích dẫn tin nào; không ai còn việc thì bot im lặng. Đặt giờ ở trang "Quyền hỏi" (ô "Giờ nhắc việc mỗi ngày" của group, ví dụ `8:30, 17:00`, để trống là tắt), hoặc trong group: người có quyền hỏi tag bot rồi gõ "đặt nhắc 8h30, 17h" (cũng nhận "nhắc lúc…", "đổi/sửa giờ nhắc…", "giờ nhắc 8:30"; thay toàn bộ giờ cũ), "giờ nhắc" hoặc "xem lịch nhắc" (xem), "tắt/hủy/bỏ/dừng nhắc" (tắt); gõ có dấu hay không dấu đều được, các lệnh này không gọi Claude. Lệnh chỉ đặt giờ: nội dung nhắc luôn là tổng hợp việc của từng thành viên, nên "đặt nhắc nộp báo cáo lúc 9h" chỉ nhận lại hướng dẫn cú pháp. Câu bắt đầu bằng "nhắc" mà không phải giờ (ví dụ "nhắc việc cho từng người") vẫn là câu hỏi bình thường cho Claude. Bot đang mất kết nối lúc đến giờ thì gửi bù nếu kết nối lại trong vòng 30 phút, muộn hơn thì bỏ lần đó. Mỗi giờ nhắc là một lần gọi Claude mỗi ngày cho group đó, kể cả khi group không có tin mới. Claude lỗi thì group không nhận gì, nhà cung cấp nhận tin báo như khi hỏi.
- Hỏi qua tin nhắn riêng: người hỏi mặc định (mục "Người hỏi mặc định" ở trang "Quyền hỏi") nhắn riêng cho bot để hỏi về mọi group họ đang ở; người khác nhắn riêng thì bot im lặng hoàn toàn. Mọi tin văn bản đều là một câu hỏi, không cần từ khóa, nên cả "ok" cũng chạy một lượt đọc. Bot đọc các group mà cả bot và người hỏi đang là thành viên (theo Zalo, lúc đó), mỗi group gồm bản ghi nhớ và tin 3 ngày gần nhất; tin cũ hơn 3 ngày được tóm vào bản ghi nhớ trước khi đọc. Mỗi câu hỏi tốn tối đa một lần tóm và một lần đọc cho mỗi group, cộng một lần gộp câu trả lời, đọc tối đa 30 group (lấy 30 group có tin mới nhất). Bot gửi tin "Đang đọc N group, có thể mất vài phút." rồi trả lời bằng các tin liên tiếp, mỗi tin tối đa 2000 ký tự; không thấy gì thì báo "Không thấy gì liên quan trong N group.", chưa ở group nào có bot thì báo "Bạn chưa ở group nào có bot.". Mỗi lúc chỉ chạy một việc: câu hỏi đến trong lúc đó nhận "Bot đang bận, hãy hỏi lại sau ít phút."; người bị gỡ quyền giữa chừng thì không nhận thêm gì. Cuối câu trả lời có thể có thêm các dòng: "Chỉ đọc 30 group có tin mới nhất trong số N." (có nhiều hơn 30 group), "Chưa đọc được: …" (group đọc lỗi), "Không kiểm tra được thành viên của N group." (không lấy được danh sách thành viên của N group; không nêu tên vì người hỏi có thể không ở trong các group đó), "Có thể thiếu tin cũ hơn 3 ngày: …" (tóm tin cũ lỗi; câu trả lời vẫn được gửi, chỉ dựa trên tin 3 ngày gần nhất). Tin nhắn riêng không được lưu.
- Chỉ người được cấp quyền trên trang admin (*Quyền hỏi*) mới được trả lời; người khác tag bot thì bot im lặng hoàn toàn. Tin do chính tài khoản bot gửi không bao giờ được coi là câu hỏi, nên người hỏi phải dùng tài khoản Zalo khác.
- Câu trả lời cố định: "Bot chưa được cấu hình Claude." (bot chưa có token/key), "Bot chưa trả lời được, hãy thử lại sau." (Claude lỗi hoặc quá hạn; nhà cung cấp nhận một tin báo), "Bot đang bận, hãy hỏi lại sau ít phút." (đã có một câu đang trả lời và 3 câu chờ, hoặc câu chờ quá 5 phút).
- Bot có token Pro thì hỏi Claude Sonnet qua `claude -p`; có API key thì hỏi Claude Haiku 5.5 qua API. Đổi token/key trên trang admin có hiệu lực ở câu hỏi sau, không cần khởi động lại bot.

## Mã thoát

| Mã | Ý nghĩa | pm2 |
|----|---------|-----|
| 0 | Dừng có chủ đích (Ctrl+C, `pm2 stop`) | không khởi động lại |
| 1 | Lỗi tạm thời (mạng, kết nối rớt hẳn, đối soát treo…) | khởi động lại, chờ tăng dần |
| 2 | Cần người xử lý (cấu hình sai, thiếu/hỏng/bị từ chối phiên, không mở được DB) | dừng hẳn |

## Tin báo

Bot ghi nhịp sống vào `status.json` mỗi 5 phút khi đang kết nối và lần đối soát gần nhất thành công; tin lỗi cũng ghi vào đó và vào `pm2 logs <tên>`. Trang admin đọc file này cho cột "Trạng thái" và cho cảnh báo qua Zalo. Mọi tin trong log có dạng `[<tên>] <nội dung>`.

| Tin báo | Ý nghĩa | Việc phải làm |
|---------|---------|---------------|
| *(trang admin hiện "Không phản hồi từ …", không có tin của bot)* | Bot không ghi nhịp sống quá 15 phút: tiến trình chết, máy tắt, mất mạng, hoặc chưa đối soát thành công | `pm2 status`, `pm2 logs <tên>` |
| `cần login lại: chưa có phiên` | Chưa có `credentials.json` (thoát 2) | Làm phần *Đăng nhập*, rồi `pm2 restart <tên>` |
| `cần login lại: file phiên hỏng` | `credentials.json` không đọc được (thoát 2) | Như trên |
| `cần login lại: phiên bị từ chối (...)` | Zalo không nhận phiên đã lưu (thoát 2). Có thể là lỗi mạng tạm thời lúc đăng nhập | Thử `pm2 restart <tên>` một lần; vẫn báo thì đăng nhập lại |
| `không kết nối được Zalo: ...` | Đăng nhập lỗi do mạng hoặc Zalo (thoát 1) | pm2 tự chạy lại; lặp lại nhiều lần thì kiểm tra mạng |
| `không mở được cơ sở dữ liệu: ...` | Không mở được file SQLite (thoát 2) | Kiểm tra quyền, dung lượng đĩa, file `messages.sqlite` |
| `không kết nối được Zalo: đăng nhập treo` | Đăng nhập không xong sau 2 phút (thoát 1) | pm2 tự chạy lại; lặp lại thì kiểm tra mạng |
| `mất kết nối quá 2 phút (mã ...)` | Kết nối realtime rớt chưa nối lại được | Thường tự hết; tin bị lỡ sẽ được bù khi nối lại |
| `mất kết nối quá 2 phút (chưa kết nối lần nào)` | Đã đăng nhập nhưng kết nối realtime chưa mở được sau 2 phút | Xem `pm2 logs`; thường tự hết |
| `đã kết nối lại` | Nối lại sau tin báo trên, khi đối soát gần nhất ổn | Không cần làm gì. Nếu đối soát chưa ổn thì không có tin này; trạng thái tự về "Đang chạy" ở nhịp sống đầu tiên sau khi đối soát thành công |
| `kết nối đóng hẳn (mã ...)` | Hết lượt thử nối lại (thoát 1) | pm2 tự chạy lại |
| `tài khoản đang được mở ở nơi khác (Zalo Web?)` | Tài khoản bot vừa mở trên Zalo Web/PC khác; Zalo đóng kết nối với mã 3000 (thoát 1) | Đăng xuất phiên kia. Không mở Zalo Web bằng tài khoản bot |
| `lỗi listener: <tên lỗi>` | Không giải mã được một gói tin realtime (chỉ ghi tên lỗi; phần còn lại của gói được bù ở lần đối soát sau) | Theo dõi; lặp lại nhiều thì báo người phát triển. Lỗi websocket khi nối lại chỉ ghi `lỗi websocket` vào log, không báo |
| `lỗi xử lý sự kiện: ...` | Một sự kiện (tin, thu hồi…) xử lý lỗi; các sự kiện sau vẫn chạy | Xem `pm2 logs`; lặp lại thì báo người phát triển |
| `bot đã bị đưa ra khỏi group <id>` | Tài khoản bot rời / bị xóa / bị chặn khỏi group | Liên hệ đối tác thêm lại bot nếu cần |
| `kết nối điếc: bù được <n> tin lẽ ra phải nhận trực tiếp` | Kết nối realtime đang mở nhưng không nhận tin (thoát 1, tin đã được bù) | pm2 tự chạy lại; lặp lại thì kiểm tra đồng hồ máy (NTP) |
| `đối soát treo quá 10 phút` | Lần bù tin không xong sau 10 phút (thoát 1) | pm2 tự chạy lại |
| `đối soát thất bại 3 lần liên tiếp: ...` | Bù tin lỗi 3 lần liền (mỗi 15 phút); bot vẫn chạy nhưng ngừng ghi nhịp sống | Xem `pm2 logs`; có thể phiên đã hỏng → đăng nhập lại |
| `bot đã ngừng quá 7 ngày: <k> group có khoảng tin không lấy lại được` | Bot ngừng quá 7 ngày; tin cũ hơn 7 ngày trong khoảng đó không bù được | Ghi nhận khoảng trống với đối tác |
| `không lưu được phiên: ...` | Không ghi được cookie mới (file cũ giữ nguyên) | Kiểm tra quyền ghi / dung lượng đĩa |
| `sao lưu thất bại: ...` | Sao lưu hằng ngày (`${DATA_DIR:-tenants}/<tên>/backups/`, giữ 7 bản) lỗi | Kiểm tra dung lượng đĩa |
| `không khởi động được listener: ...` | Không mở được kết nối realtime (thoát 1) | pm2 tự chạy lại |
| `lỗi không lường trước: ...` | Lỗi chưa xử lý trong code (thoát 1) | pm2 tự chạy lại; báo người phát triển kèm `pm2 logs` |

## Cảnh báo

- **Không mở Zalo Web / Zalo PC bằng tài khoản bot.** Zalo chỉ cho một kết nối web; bot sẽ bị đá ra.
- **Mỗi đối tác đúng một tiến trình.** Không chạy hai tiến trình cho cùng một `<tên>`.
- **Đặt `DATA_DIR` ra ngoài thư mục OneDrive** trước khi dùng dữ liệu thật của đối tác (file phiên, tin nhắn, sao lưu không được đồng bộ lên cloud).
- `zca-js` là thư viện không chính thức: Zalo có thể khóa tài khoản bot bất cứ lúc nào. Dùng tài khoản riêng cho bot.

## Giữ pin 40-80% (máy Sonim cắm sạc liên tục)

`scripts/charge-cycle.sh` chạy trên điện thoại với quyền root: pin lên 80% hoặc nóng tới 45°C thì ngừng nạp pin, và máy chạy thẳng từ nguồn USB (pin không nạp, không xả). Pin được nạp lại khi tụt xuống 40% (ví dụ sau khi mất điện) và đã nguội xuống 40°C. Quyền root lấy qua adb (bản Android `userdebug`), nên phải cài và chạy từ một máy tính có adb, điện thoại cắm USB:

```bash
tr -d '\r' < scripts/charge-cycle.sh | adb shell 'cat > /data/local/tmp/charge-cycle.sh'
adb shell 'su 0 sh -c "setsid sh /data/local/tmp/charge-cycle.sh </dev/null >/dev/null 2>&1 &"'
```

- **Chạy hai lệnh trên từ Git Bash, không phải PowerShell**: PowerShell làm mất dấu ngoặc kép bên trong, lệnh thứ hai khi đó không khởi động gì mà cũng không báo lỗi. Kiểm tra bằng dòng `started` mới trong nhật ký.
- Rút/cắm lại USB không làm script dừng (script tự rời nhóm tiến trình của `adbd`, nhóm bị Android giết mỗi lần `adbd` khởi động lại).
- **Sau mỗi lần điện thoại khởi động lại phải chạy lại lệnh thứ hai**: script không tự chạy lại, và máy sạc bình thường (lên 100%) cho tới khi chạy.
- Đổi ngưỡng: thêm `HIGH=70 LOW=30` (phần trăm pin) hoặc `HOT=42 COOL=38` (độ C) trước `setsid`. Chạy lại lệnh sẽ thay bản đang chạy.
- Dừng: `adb shell 'su 0 sh -c "kill \$(cat /data/local/tmp/charge-cycle.pid)"'` (script bật sạc lại trước khi thoát).
- Nhật ký (chỉ ghi lúc đổi trạng thái): `/data/local/tmp/charge-cycle.log`, đọc được từ Termux.
