import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createNotifier } from "../src/notify.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let logSpy;
beforeEach((t) => { logSpy = t.mock.method(console, "log", () => {}); });

test("nội dung notify và notify.ok(text) được ghi ra console.log với tiền tố tên đối tác; notify.ok() rỗng thì không ghi", async () => {
  const notify = createNotifier({ tenant: "acme" });
  await notify("lỗi");
  await notify.ok("ổn");
  await notify.ok();
  assert.deepEqual(logSpy.mock.calls.map((c) => c.arguments.join(" ")), ["[acme] lỗi", "[acme] ổn"]);
});

test("statusPath: mỗi lần báo ghi { at, ok, text }, cắt 300 ký tự; không ghi được thì không ném", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "notify-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const statusPath = path.join(dir, "status.json");
  const read = () => JSON.parse(fs.readFileSync(statusPath, "utf8"));
  const n = createNotifier({ tenant: "acme", statusPath, now: () => 42 });
  await n("lỗi " + "x".repeat(400));
  const s = read();
  assert.deepEqual([s.at, s.ok, s.text.length], [42, false, 300]);
  assert.ok(s.text.startsWith("lỗi x"));
  await n.ok();
  assert.deepEqual(read(), { at: 42, ok: true, text: "" });
  const broken = createNotifier({ tenant: "acme", statusPath: path.join(dir, "khong-co", "status.json") });
  await broken("x");
  await broken.ok();
});
