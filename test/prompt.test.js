import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { askYesNo, sanitizeName } from "../src/prompt.js";

const streams = () => ({ input: new PassThrough(), output: new PassThrough() });

for (const [answer, expected] of [["y", true], ["Y", true], ["n", false], ["", false], ["yes please", false]]) {
  test(`askYesNo: trả lời ${JSON.stringify(answer)} → ${expected}`, async () => {
    const s = streams();
    const p = askYesNo("Lưu? ", { ...s, timeoutMs: 60000 });
    s.input.write(answer + "\n");
    assert.equal(await p, expected);
    assert.equal(s.input.listenerCount("data"), 0);
    assert.equal(s.input.listenerCount("end"), 0);
  });
}

test("askYesNo: stream đóng trước khi trả lời → false", async () => {
  const s = streams();
  const p = askYesNo("Lưu? ", { ...s, timeoutMs: 60000 });
  s.input.end();
  assert.equal(await p, false);
});

test("askYesNo: hết giờ → false, không để lại listener", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const s = streams();
    const p = askYesNo("Lưu? ", { ...s, timeoutMs: 300000 });
    mock.timers.tick(300000);
    assert.equal(await p, false);
    assert.equal(s.input.listenerCount("data"), 0);
    assert.equal(s.input.listenerCount("end"), 0);
  } finally {
    mock.timers.reset();
  }
});

test("sanitizeName: bỏ mã điều khiển ESC/OSC và xuống dòng", () => {
  assert.equal(sanitizeName("Lan\x1b[2J\x1b]0;hack\x07\nTên giả\r"), "Lan[2J]0;hackTên giả");
  assert.ok(!/[\x00-\x1f\x7f-\x9f]/.test(sanitizeName("a\x9bb\x7fc\n")));
});

test("sanitizeName: cắt còn 80 ký tự; rỗng → (không có tên)", () => {
  assert.equal(sanitizeName("x".repeat(500)).length, 80);
  assert.equal(sanitizeName("\x1b\n"), "(không có tên)");
  assert.equal(sanitizeName(undefined), "(không có tên)");
});
