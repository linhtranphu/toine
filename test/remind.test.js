import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTimes, dueSlot, reminderCommand } from "../src/remind.js";

test("parseTimes: các cách viết giờ; sai một chữ, rỗng, quá 6 mốc → null", () => {
  assert.deepEqual(parseTimes("17h, 8h30 và 9:05;8:30"), ["08:30", "09:05", "17:00"]);
  assert.deepEqual(parseTimes("0h 23:59"), ["00:00", "23:59"]);
  for (const s of ["", "8", "24h", "8:60", "8h3", "8h30 sáng", "1h 2h 3h 4h 5h 6h 7h"]) assert.equal(parseTimes(s), null, s);
});

const at = (iso) => Date.parse(iso + "+07:00");
test("dueSlot: theo giờ Việt Nam, trong 30 phút sau mốc, một lần mỗi mốc", () => {
  const times = ["08:30", "17:00"];
  assert.equal(dueSlot(times, at("2026-12-15T08:29:59"), null), null);
  assert.equal(dueSlot(times, at("2026-12-15T08:30:00"), null), "2026-12-15 08:30");
  assert.equal(dueSlot(times, at("2026-12-15T08:59:00"), null), "2026-12-15 08:30");
  assert.equal(dueSlot(times, at("2026-12-15T08:45:00"), "2026-12-15 08:30"), null);
  assert.equal(dueSlot(times, at("2026-12-15T09:00:00"), null), null); // missed: skipped for the day
  assert.equal(dueSlot(times, at("2026-12-16T08:31:00"), "2026-12-15 08:30"), "2026-12-16 08:30");
  assert.equal(dueSlot(["08:30", "08:40"], at("2026-12-15T08:45:00"), null), "2026-12-15 08:40");
});

test("reminderCommand: lệnh chỉ đổi giờ, có dấu hoặc không, nhiều cách nói; đặt giờ mà giờ sai → help; câu khác → null", () => {
  const set = { set: ["08:30", "17:00"] };
  for (const s of ["Nhắc việc lúc 8h30, 17h mỗi ngày.", "đặt nhắc 8h30 17h", "Đặt giờ nhắc lúc 8:30 và 17:00", "doi lich nhac 17h, 8h30 hang ngay", "giờ nhắc 8h30, 17h", "sửa  giờ nhắc   vào 8h30, 17h!"])
    assert.deepEqual(reminderCommand(s), set, s);
  for (const s of ["Tắt nhắc", "dừng nhắc việc", "hủy lịch nhắc", "bỏ hết giờ nhắc", "ngừng nhắc."]) assert.deepEqual(reminderCommand(s), { off: true }, s);
  for (const s of ["giờ nhắc?", "xem lịch nhắc", "lich nhac viec"]) assert.deepEqual(reminderCommand(s), { show: true }, s);
  for (const s of ["đặt nhắc nộp báo cáo lúc 9h", "đặt nhắc", "giờ nhắc 25h", "đổi giờ nhắc 1h 2h 3h 4h 5h 6h 7h"]) assert.deepEqual(reminderCommand(s), { help: true }, s);
  for (const s of ["nhắc anh Bình nộp báo cáo", "nhắc việc cho từng người", "nhắc", "hôm nay nhắc 8h", "Tôi đang cần làm gì?"]) assert.equal(reminderCommand(s), null, s);
});
