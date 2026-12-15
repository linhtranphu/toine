// Settings the operator tunes on the admin page ("Cấu hình"): one JSON file per bot, and a general one in DATA_DIR that
// supplies whatever a bot's own file leaves out.
// Written by the admin page, read by each bot at every message (no restart needed).
import fs from "node:fs";

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/; // no leading "-": claude would read it as an option

// [key, default, label, minimum, maximum]; a text default marks a model name
export const SETTINGS = [
  ["ASK_CONTEXT_CHARS", 150000, "Số ký tự tin nhắn tối đa gửi kèm một câu hỏi", 1000, 2000000],
  ["ASK_RAW_DAYS", 3, "Số ngày tin nhắn được giữ nguyên văn (cũ hơn thì gộp vào ghi nhớ)", 1, 365],
  ["ASK_WAITING", 3, "Số câu hỏi được chờ sau câu đang trả lời", 0, 20],
  ["ASK_MAX_AGE_MIN", 5, "Câu hỏi cũ hơn số phút này không được trả lời", 1, 60],
  ["DM_MAX_GROUPS", 30, "Số group tối đa một câu hỏi qua tin nhắn riêng đọc", 1, 200],
  ["DM_LIST_TIMEOUT_SEC", 120, "Thời hạn lấy danh sách group từ Zalo (giây)", 1, 600],
  ["CLAUDE_TIMEOUT_SEC", 120, "Thời hạn một lần gọi Claude (giây)", 1, 600],
  ["REMIND_DUE_SOON_DAYS", 3, "Nhắc việc có hạn từ trước hạn mấy ngày", 0, 60],
  ["REMIND_OVERDUE_DAYS", 7, "Còn nhắc việc đã quá hạn trong mấy ngày", 0, 365],
  ["REMIND_STALE_DAYS", 7, "Việc không có hạn: thôi nhắc sau mấy ngày không ai nhắc lại", 1, 365],
  ["REMIND_WEEKEND", 0, "Nhắc việc theo lịch vào thứ Bảy, Chủ nhật (1: có, 0: không)", 0, 1],
  ["CLAUDE_CODE_MODEL", "sonnet", "Model khi bot dùng token Claude Code"],
  ["ANTHROPIC_MODEL", "claude-haiku-5-5", "Model khi bot dùng API key"],
];
// What each setting does and what a larger or smaller value costs, shown under its label on the admin page.
export const SETTING_HELP = {
  ASK_CONTEXT_CHARS: "Mỗi câu hỏi, bot gửi cho Claude các tin mới nhất của group cho tới khi đủ số ký tự này. Group nhiều tin hơn mức này thì tin cũ được tóm vào bản ghi nhớ của group và không gửi nguyên văn nữa. Số lớn hơn: Claude đọc được nhiều tin nguyên văn hơn, nhưng mỗi câu hỏi tốn hơn và trả lời chậm hơn.",
  ASK_RAW_DAYS: "Chỉ có tác dụng khi tin của group đã vượt số ký tự ở trên: tin trong số ngày gần nhất này vẫn được giữ nguyên văn, tin cũ hơn được tóm vào bản ghi nhớ. Câu hỏi qua tin nhắn riêng cũng chỉ đọc nguyên văn tin của số ngày này ở mỗi group. Số lớn hơn: bot nhớ chi tiết lâu hơn, nhưng dễ chạm giới hạn ký tự.",
  ASK_WAITING: "Mỗi bot trả lời từng câu một. Trong lúc đang trả lời, bot giữ tối đa chừng này câu hỏi tiếp theo để trả lời lần lượt; câu đến sau nữa nhận ngay tin \"Bot đang bận, hãy hỏi lại sau ít phút\". Đặt 0 thì không xếp hàng câu nào.",
  ASK_MAX_AGE_MIN: "Câu hỏi đã gửi quá số phút này mà bot chưa kịp trả lời thì bị bỏ: câu đến lúc bot mất kết nối thì không được trả lời, câu chờ trong hàng quá lâu thì nhận tin \"Bot đang bận\". Nhờ vậy bot không trả lời dồn dập các câu cũ khi kết nối lại.",
  DM_MAX_GROUPS: "Khi một người hỏi bot qua tin nhắn riêng, bot đọc các group người đó đang ở, bắt đầu từ group có tin mới nhất, tối đa chừng này group, và báo cho người hỏi nếu còn group chưa đọc. Mỗi group là một lần gọi Claude, nên số lớn hơn thì đầy đủ hơn nhưng tốn hơn và lâu hơn.",
  DM_LIST_TIMEOUT_SEC: "Trước khi trả lời tin nhắn riêng, bot hỏi Zalo danh sách group và thành viên để biết người hỏi đang ở group nào. Quá thời hạn này mà chưa lấy xong thì bot báo chưa trả lời được. Chỉ nên tăng khi bot ở rất nhiều group.",
  CLAUDE_TIMEOUT_SEC: "Thời gian tối đa bot chờ Claude ở mỗi lần gọi. Quá thời hạn thì người hỏi nhận tin \"Bot chưa trả lời được, hãy thử lại sau\" và quản trị viên nhận cảnh báo. Nên tăng khi group nhiều tin hoặc dùng model chậm.",
  REMIND_DUE_SOON_DAYS: "Áp dụng cho lần nhắc việc tự động theo giờ đã đặt của group: việc hoặc lịch hẹn có ngày cụ thể được nhắc từ chừng này ngày trước hạn cho tới đúng ngày hạn; trước đó bot không nhắc để khỏi làm ồn, nhưng vẫn nêu khi có người hỏi. Đặt 0 thì chỉ nhắc đúng ngày hạn. Bot ghi việc có hạn vào một sổ riêng nên không quên dù việc được nói từ rất lâu.",
  REMIND_OVERDUE_DAYS: "Việc có hạn đã qua ngày hạn mà chưa ai báo xong vẫn được nhắc, kèm chữ quá hạn, trong chừng này ngày; sau đó bot thôi nhắc và bỏ việc đó khỏi sổ hạn. Đặt 0 thì qua ngày hạn là thôi nhắc.",
  REMIND_STALE_DAYS: "Việc không có ngày hạn chỉ được nhắc và liệt kê nếu được giao hoặc được nhắc lại trong chừng này ngày gần đây. Việc cũ hơn thì bot im lặng, trừ khi có người hỏi rõ về việc cũ. Muốn một việc không bị thôi nhắc thì nói rõ ngày hạn khi giao.",
  REMIND_WEEKEND: "Đặt 0 thì thứ Bảy và Chủ nhật bot không tự nhắc việc theo giờ đã đặt; lần nhắc ngày thứ Sáu khi đó nhắc luôn các việc có hạn rơi vào hai ngày nghỉ. Hỏi bot trực tiếp thì ngày nào cũng trả lời.",
  CLAUDE_CODE_MODEL: "Dùng cho bot đang lưu token Claude Code (nhãn Pro ở trang Bot). Ghi tên ngắn: haiku (nhanh nhất, rẻ nhất), sonnet (cân bằng) hoặc opus (kỹ nhất, chậm nhất, hết hạn mức nhanh nhất), hoặc tên đầy đủ của một model.",
  ANTHROPIC_MODEL: "Dùng cho bot đang lưu API key (nhãn API key ở trang Bot), tính tiền theo lượng chữ gửi và nhận. Ghi tên đầy đủ của model, ví dụ claude-haiku-5-5 hoặc claude-sonnet-5-5. Tên sai thì bot không trả lời được.",
};
const fits = ([, def, , min, max], v) => (typeof def === "string" ? typeof v === "string" && MODEL_RE.test(v) : Number.isInteger(v) && v >= min && v <= max);

// What one file holds: only the settings saved there with a value that fits (none for a missing or broken file). Never throws.
export function savedSettings(file) {
  let saved;
  try { saved = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* none */ }
  return Object.fromEntries(SETTINGS.filter((s) => saved && Object.hasOwn(saved, s[0]) && fits(s, saved[s[0]])).map((s) => [s[0], saved[s[0]]]));
}

// Every setting: from the first of the files that has it (the bot's own, then the general one), else the default.
export function readSettings(...files) {
  return Object.assign(Object.fromEntries(SETTINGS.map((s) => [s[0], s[1]])), ...files.reverse().map(savedSettings));
}

// get(key): the text typed for that setting; empty means not set here. Throws "sai" when a value does not fit, and saves nothing.
export function writeSettings(file, get) {
  const out = {};
  for (const s of SETTINGS) {
    const text = String(get(s[0]) ?? "").trim();
    if (!text) continue;
    const v = typeof s[1] === "string" ? text : /^\d{1,9}$/.test(text) ? Number(text) : NaN;
    if (!fits(s, v)) throw new Error("sai");
    out[s[0]] = v;
  }
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(out, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}
