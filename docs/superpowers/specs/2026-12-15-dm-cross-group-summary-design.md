# Hỏi bot qua tin nhắn riêng: tổng hợp các group mà người hỏi có mặt

Ngày: 2026-12-15. Nối tiếp `2026-12-09-ask-bot-permissions-design.md` (hỏi trong group, quyền hỏi); mọi "điều phải tránh" ở đó vẫn áp dụng, trừ dòng "Không làm: trả lời câu hỏi qua tin nhắn riêng", mà spec này thay.

## Ý định

Người dùng muốn hỏi bot một lần và nhận câu trả lời dựa trên **mọi group** mình đang ở, chứ không chỉ một group, ví dụ "tổng hợp công việc ở các group mà tôi có mặt". Hỏi trong một group thì không được, vì câu trả lời sẽ để lộ tin của group khác cho thành viên group đó; nên người hỏi nhắn **riêng** cho bot, và bot trả lời riêng cho người đó.

## Người dùng đã quyết (2026-12-15)

- Chỉ **người hỏi mặc định** (có quyền ở mọi group, dòng `permissions` với `group_id = '*'`) được hỏi qua tin nhắn riêng.
- Group được tổng hợp: group mà **bot và người hỏi đều đang là thành viên**.
- Bot trả lời ngay trong tin nhắn riêng với người hỏi.
- Cách làm: **hướng B** — hỏi Claude riêng từng group, rồi một lần gộp (xem "Các hướng đã cân nhắc").

## Mục tiêu

1. Người hỏi mặc định nhắn riêng cho bot một câu (bất kỳ, không chỉ "tổng hợp công việc") → bot trả lời trong tin nhắn riêng, dựa trên tin của mọi group mà cả hai đang có mặt, ghi rõ điều gì thuộc group nào.
2. Không làm chậm việc trả lời trong group.

## Không làm

- Người chỉ có quyền ở một vài group hỏi qua tin nhắn riêng (để sau nếu cần: khi đó chỉ tổng hợp các group họ có quyền).
- Lệnh nhắc việc (`đặt nhắc…`) qua tin nhắn riêng; tag người trong câu trả lời; đọc ảnh trong tin nhắn riêng.
- Lưu tin nhắn riêng, hay nhớ hội thoại giữa các câu hỏi (mỗi câu độc lập).
- Group bot đang ở nhưng chưa có tin nào trong store (bot không có gì để đọc).

## Điều phải tránh (thêm)

- Người không phải người hỏi mặc định (kể cả người lạ) nhận được bất cứ phản hồi nào: im lặng hoàn toàn, như trong group.
- Câu trả lời có nội dung của một group mà người hỏi **không còn** là thành viên lúc hỏi.
- Một câu hỏi qua tin nhắn riêng làm group phải chờ (hàng đợi group không bị chặn bởi nó).
- Nội dung câu hỏi, câu trả lời, tin nhắn riêng xuất hiện trong log, thông báo cho nhà cung cấp, hay trang admin.

## Các hướng đã cân nhắc

| Hướng | Đánh đổi | Kết quả |
|---|---|---|
| A. Một lần gọi, chia đều 150.000 ký tự cho các group | Rẻ, nhanh, dùng lại gần hết; người ở nhiều group thì mỗi group còn ít tin | Không chọn |
| **B. Mỗi group một lần gọi, rồi một lần gộp** | Không mất chi tiết khi nhiều group; tốn N+1 lần gọi, chậm (vài phút) | **Người dùng chọn** |
| C. Chỉ đọc bản ghi nhớ (memo) của từng group | Rẻ nhất; thiếu đúng phần mới nhất (3 ngày gần đây) | Loại |

## Thiết kế

### Nhận câu hỏi (`src/bot.js`)

Handler `message` hiện bỏ mọi tin không phải group. Thêm: tin `type === 0` (ThreadType.User) đưa cho `asker.considerDirect(msg)`, **không lưu** vào store. Bỏ qua khi: tin của chính bot (`isSelf`, `uidFrom` là bot hoặc `"0"`), nội dung không phải chuỗi, tin cũ hơn `MAX_AGE` (5 phút), hoặc `!store.canAsk(uid, "*")`. Câu hỏi rỗng → câu mặc định "Tôi đang cần làm gì?".

Vì tin nhắn riêng không được lưu, store không khử trùng lặp cho nó như với tin group (`store.save` trả false khi trùng): giữ trong bộ nhớ các `msgId` tin nhắn riêng đã nhận trong `MAX_AGE` gần nhất và bỏ tin trùng, để một tin Zalo giao hai lần không chạy hai lượt tổng hợp. Tuổi của tin lấy từ `msg.data.ts` (không có `row`).

Trả lời gửi bằng `api.sendMessage(..., msg.threadId, 0)` (ThreadType.User; `reply` hiện ghi cứng `1`), không `quote`.

**Mọi tin nhắn riêng dạng chữ của người hỏi mặc định đều là câu hỏi** (người dùng quyết, 2026-12-15): không cần từ khóa. Hệ quả đã nêu với người dùng: "ok", "cảm ơn" cũng chạy một lượt tổng hợp, và tài khoản bot không nên dùng để nhắn tin thường với người hỏi mặc định.

### Tìm group (khi câu hỏi bắt đầu chạy, không dùng bộ nhớ đệm)

Không có hàng chờ (xem "Hàng đợi") nên câu hỏi chạy ngay khi đến: danh sách group và quyền `*` được xét lúc đó. Thành viên không được xét lại giữa lượt chạy (người bị mời ra giữa chừng vẫn nhận câu trả lời của lượt đang chạy).

1. `api.getAllGroups()` → danh sách group của bot.
2. Chỉ giữ group đã có tin trong store.
3. `api.getGroupInfo` theo lô 20 (cách `refreshNames` đang làm, nghỉ 1,5 giây giữa các lô) → `gridInfoMap[id].memVerList` (dạng `"<uid>_<ver>"`): giữ group có uid người hỏi. Group nằm trong `removedsGroup` hoặc thiếu trong `gridInfoMap` thì bỏ. Chưa kiểm tra trên Zalo thật xem `memVerList` có đủ mọi thành viên ở group lớn không: nếu `memVerList.length < totalMember` và không thấy uid người hỏi thì bỏ group đó (an toàn) nhưng ghi ở cuối câu trả lời "Không kiểm tra được thành viên của <số> group.", để thiếu sót không bị im lặng. Dòng này chỉ nêu số group, không nêu tên: tên group sẽ cho người hỏi biết về một group mà có thể họ không ở trong. Cần thử trên máy chạy thật với một group lớn.
4. Lấy Zalo lỗi → trả lời SORRY, báo nhà cung cấp "lỗi khi lấy danh sách group". Không có group nào → trả lời "Bạn chưa ở group nào có bot." (không gọi Claude).

### Hỏi Claude (`src/ask.js`)

- **Báo đang làm**: trước khi gọi Claude, gửi một tin "Đang đọc N group, có thể mất vài phút." (để người hỏi không tưởng bot im).
- **Từng group** (tuần tự): dựng ngữ cảnh như `answer()` (cùng hàng rào `<<<TIN-NHAN mark>>>`), nhưng chỉ gồm memo của group + tin trong **3 ngày gần nhất** (`RAW_MS`), tối đa `MAX_CONTEXT` = 150.000 ký tự, bỏ tin cũ nhất trước (người dùng quyết, 2026-12-15). Tin cũ hơn 3 ngày được đưa vào memo trước khi đọc (xem "Nén trước khi đọc"), cùng câu hỏi và người hỏi (tên của họ trong group đó, không dùng mã `ID<n>` vì đường này không tag ai; người hỏi chưa từng nhắn trong group thì không có mã: dùng tên hiển thị `dName` của tin nhắn riêng và nói rõ với Claude là người này chưa nhắn tin nào trong group). Prompt hệ thống riêng: trích từ group này những gì liên quan tới câu hỏi, văn bản thuần, tối đa ~2000 ký tự; không có gì liên quan thì trả đúng `KHONG-CO`. 
- **Nén trước khi đọc** (người dùng chọn, 2026-12-15, để việc cũ không bị sót ở group chưa ai hỏi): trước khi đọc một group, nếu còn tin cũ hơn 3 ngày chưa nằm trong memo (sau `memo.upto_ts`, hoặc mọi tin khi chưa có memo) thì gọi Claude một lần để nén chúng vào memo, cùng prompt và cùng cách ghi như `fold` hiện có (`buildFoldSystem`, `setMemo`), rồi mới dựng ngữ cảnh. Group không còn tin như vậy thì không tốn lần gọi này, nên từ lần hỏi sau mỗi group chỉ một lần gọi. Giới hạn sẵn có của `fold` giữ nguyên: một lần nén chỉ đọc 150.000 ký tự mới nhất của phần tồn đọng, phần cũ hơn bị bỏ (shortcut: nén nhiều lượt nếu lịch sử đó cần).
  - Nén lỗi → báo nhà cung cấp (`FOLD_FAIL`), vẫn đọc group với memo cũ + 3 ngày, và cuối câu trả lời ghi "Có thể thiếu tin cũ hơn 3 ngày: <tên group>".
  - **Khóa theo group**: hai đường (group và tin nhắn riêng) giờ cùng ghi memo, nên phần "đọc memo → nén → ghi memo" của một group chỉ chạy một nơi một lúc (một khóa theo `group_id` dùng chung trong asker). Đường group giữ khóa suốt câu trả lời của group đó như hiện nay nó vẫn chạy tuần tự; đường tin nhắn riêng chỉ giữ khóa trong lúc nén và đọc dữ liệu của group, **thả khóa trước** lần gọi Claude trích nội dung, để câu hỏi trong group không phải chờ lần gọi đó. 
- **Gộp**: một lần gọi, đầu vào là các kết quả khác `KHONG-CO`, mỗi khối mở bằng tên group, đặt trong một hàng rào có mã ngẫu nhiên (kết quả sinh ra từ tin của thành viên nên vẫn là dữ liệu không tin cậy), kèm câu hỏi. Chỉ dẫn quản trị viên (`instructions()`) áp dụng ở bước này. Trả lời theo từng group, nêu tên group.
- **Gửi**: không chia theo `---`; gửi thành các tin liên tiếp, mỗi tin tối đa 2000 ký tự, cắt ở cuối dòng; không tag, không trích dẫn. Lưu ý: `answer()` hiện cắt **cả câu trả lời** còn `MAX_REPLY` = 2000 ký tự trước khi chia, và `askClaude` mặc định `maxTokens` 1024; với 30 group thì quá ít. Đường tin nhắn riêng dùng giới hạn riêng: câu trả lời gộp tối đa 8000 ký tự (`maxTokens` 4000 cho bước gộp), mỗi tin gửi đi tối đa 2000 ký tự (đoạn dài hơn thì cắt thành nhiều tin).
- Group không có tên trong store (`groups.name` null) → gọi là "group chưa có tên" kèm 4 số cuối của mã group, để hai group như vậy không lẫn nhau.
- Mọi group đều `KHONG-CO` → không gọi bước gộp, trả lời "Không thấy gì liên quan trong N group."
- Một group lỗi → bỏ group đó, cuối câu trả lời ghi "Chưa đọc được: <tên group>"; báo nhà cung cấp một lần. Mọi group lỗi, hoặc bước gộp lỗi → SORRY. `NO_CREDENTIAL` → NO_CLAUDE như hiện nay.
- Trước mỗi lần gọi, kiểm tra lại `canAsk(uid, "*")`: bị thu quyền giữa chừng thì dừng, không gửi gì thêm.

### Hàng đợi

Đường tin nhắn riêng độc lập với hàng đợi group và **không có hàng chờ**: mỗi lúc chỉ 1 câu chạy; câu đến trong lúc đó (của bất kỳ ai) nhận BUSY ngay. Lý do: một lượt mất nhiều phút, người hỏi mặc định chỉ 1–3 người; cho chờ thì câu thứ hai chỉ nhận được trả lời hoặc BUSY sau hàng chục phút. Lúc cao điểm có thể có 2 lần gọi Claude cùng lúc (1 group + 1 tin nhắn riêng); chưa thử `claude -p` chạy hai tiến trình cùng một token.

### Giới hạn

- Tối đa 30 group mỗi câu hỏi; nhiều hơn thì lấy 30 group có tin mới nhất và ghi ở cuối "Chỉ đọc 30 group có tin mới nhất trong số N." shortcut: giới hạn cứng, nâng khi có người dùng thật ở nhiều group hơn.
- Không tính thời gian tổng; mỗi lần gọi Claude đã có giới hạn 120 giây sẵn có.

### Bảo mật

Câu hỏi qua tin nhắn riêng không đổi vai trò của Claude (cùng bộ quy tắc cố định như trong group); bot vẫn không có công cụ nào, chỉ gửi văn bản vào đúng tin nhắn riêng của người hỏi. Tin của group lọt sang người hỏi chỉ khi người đó đang là thành viên group, kiểm tra ngay lúc hỏi.

## Test (Zalo giả, Claude giả)

- Người không có quyền `*`, người chỉ có quyền theo group, người lạ, tin của chính bot → không gửi gì, không gọi Claude.
- Chỉ group có uid người hỏi trong `memVerList` được đọc; group đã rời (`removedsGroup`) không được đọc.
- N group → N lần gọi từng group + 1 lần gộp; group `KHONG-CO` không vào bước gộp; mọi group `KHONG-CO` → không gộp.
- Một group lỗi → các group khác vẫn trả lời, có dòng "Chưa đọc được".
- Hàng đợi group vẫn chạy trong lúc một câu tin nhắn riêng đang chạy.
- Trên 30 group → đúng 30 group mới nhất.
- Câu đến khi đang có một lượt chạy → BUSY ngay, không xếp hàng. Cùng một `msgId` đến hai lần → chỉ chạy một lượt.
- Câu trả lời gộp dài hơn 2000 ký tự không bị cắt còn 2000; người hỏi chưa từng nhắn trong một group vẫn được đọc group đó.
- Group có tin cũ hơn 3 ngày chưa vào memo → một lần nén rồi mới đọc, memo được ghi; hỏi lần hai không nén lại. Nén lỗi → vẫn trả lời, có dòng "Có thể thiếu tin cũ hơn 3 ngày".
- Câu hỏi trong group G và lượt tin nhắn riêng đang nén G không ghi memo chồng nhau (`upto_ts` không lùi).
- Mỗi group chỉ gửi memo + tin trong 3 ngày gần nhất, không quá 150.000 ký tự; tin cũ hơn 3 ngày không có trong đầu vào.
- Mọi tin nhắn riêng dạng chữ của người hỏi mặc định đều chạy một lượt, không cần từ khóa.
- `memVerList` ngắn hơn `totalMember` và thiếu người hỏi → group bị bỏ và có dòng "Không kiểm tra được thành viên của <số> group." (chỉ số group, không nêu tên, vì tên sẽ cho người hỏi biết về group mà có thể họ không ở trong).
- Không có tin nhắn riêng nào được lưu vào store.

## Để người làm tự quyết

Tên hàm, cách tách code giữa `ask.js` và file mới, chữ chính xác của prompt và các câu trả lời cố định (giữ ý như trên), cách dùng lại phần dựng ngữ cảnh của `answer()`.
