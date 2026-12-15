// Scheduled reminders: a group may have a few times of day (Vietnam time) at which the bot posts what each member still has to do.
export const MAX_TIMES = 6; // each time costs one Claude call per group per day
const WINDOW_MIN = 30; // a time missed by more than this (bot down, disconnected) is skipped for that day
const VN_MS = 7 * 3600_000; // Vietnam: UTC+7, no daylight saving

// "8h30, 17h và 9:05" → ["08:30", "09:05", "17:00"]; null when a word is not a time, or there are none or more than MAX_TIMES.
export function parseTimes(text) {
  const out = new Set();
  for (const w of String(text).toLowerCase().split(/[\s,;]+/)) {
    if (!w || w === "và" || w === "va") continue;
    const m = /^(\d{1,2})(?::(\d{2})|h(\d{2})?)$/.exec(w);
    const h = Number(m?.[1]);
    const min = Number(m?.[2] ?? m?.[3] ?? 0);
    if (!m || h > 23 || min > 59) return null;
    out.add(`${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`);
  }
  return out.size && out.size <= MAX_TIMES ? [...out].sort() : null;
}

// The slot ("YYYY-MM-DD HH:MM") to remind for now, or null: the latest of today's times reached less than WINDOW_MIN ago,
// unless it is lastSlot (already sent). shortcut: a time missed across midnight (23:50, back at 00:05) is skipped, fine for daily reminders.
export function dueSlot(times, nowMs, lastSlot) {
  const vn = new Date(nowMs + VN_MS);
  const minute = vn.getUTCHours() * 60 + vn.getUTCMinutes();
  const due = times.filter((t) => { const d = minute - (Number(t.slice(0, 2)) * 60 + Number(t.slice(3))); return d >= 0 && d < WINDOW_MIN; }).sort().at(-1);
  const slot = due && `${vn.toISOString().slice(0, 10)} ${due}`;
  return slot && slot !== lastSlot ? slot : null;
}

// A command that only changes the group's reminder times (accents optional), or null for anything else, which goes to Claude.
// The reminder itself is always the summary of what each member still has to do: no command sets its text.
// { set: [times] }: "nhắc 8h30, 17h", "đặt nhắc lúc 8h30", "đổi giờ nhắc 9h mỗi ngày", "giờ nhắc 8:30"
// { off: true }: "tắt nhắc", "hủy lịch nhắc", "bỏ nhắc việc"…   { show: true }: "giờ nhắc", "xem lịch nhắc"
// { help: true }: "đặt nhắc …", "giờ nhắc …" whose times cannot be read. A plain "nhắc …" that is not times stays a question
// ("nhắc việc cho từng người").
export function reminderCommand(text) {
  const s = String(text).normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/gi, "d").toLowerCase().replace(/[.!?]+\s*$/, "").trim().replace(/\s+/g, " ");
  const what = "(gio |lich )?nhac( viec)?";
  if (new RegExp(`^(tat|huy|bo|ngung|dung|xoa)( het)? ${what}$`).test(s)) return { off: true };
  if (new RegExp(`^(xem )?(gio|lich) nhac( viec)?$`).test(s)) return { show: true };
  const m = new RegExp(`^((dat|doi|sua|chinh|cai) )?${what}( (luc|vao))? (.+?)( (hang|moi) ngay)?$`).exec(s);
  const times = m && parseTimes(m[7]);
  if (times) return { set: times };
  return new RegExp(`^((dat|doi|sua|chinh|cai) ${what}|(gio|lich) nhac)( |$)`).test(s) ? { help: true } : null;
}
