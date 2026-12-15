// Tells a pasted Claude credential's kind apart and checks it works. Errors here carry fixed text only: the token, the input and the child's output never reach a message.
import { spawn as nodeSpawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { readEnvFile as readEnvFileDefault } from "./env-file.js";
import { readSettings } from "./settings.js";

export function credentialKind(value) {
  if (typeof value !== "string") return null;
  if (/^sk-ant-oat[A-Za-z0-9_-]{20,}$/.test(value)) return "pro";
  if (/^sk-ant-api[A-Za-z0-9_-]{20,}$/.test(value)) return "api";
  return null;
}

const fail = (code, text) => Object.assign(new Error(text), { code });
const KEEP = ["PATH", "HOME", "TMPDIR", "PREFIX", "LD_PRELOAD", "LANG"];

// image ({ data: Buffer, mediaType }) goes in on stdin as one stream-json user message, so the model sees it with every tool still off.
export function askClaudeCode({ bin = "claude", token, configDir, model, input, image, timeoutMs = 60000, spawn = nodeSpawn, env = process.env }) {
  return new Promise((resolve, reject) => {
    let cwd;
    let timer;
    let done = false;
    const finish = (err, out) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (cwd) try { fs.rmSync(cwd, { recursive: true, force: true }); } catch {}
      if (err) reject(err); else resolve(out);
    };
    try {
      cwd = fs.mkdtempSync(path.join(os.tmpdir(), "claude-check-"));
      const childEnv = {};
      for (const k of KEEP) if (env[k] != null) childEnv[k] = env[k];
      childEnv.CLAUDE_CODE_OAUTH_TOKEN = token;
      childEnv.CLAUDE_CONFIG_DIR = configDir;
      const child = spawn(bin, ["-p", ...(model ? ["--model", model] : []), "--tools", "", "--no-session-persistence", ...(image ? ["--input-format", "stream-json", "--output-format", "stream-json", "--verbose"] : [])], { cwd, env: childEnv, shell: false, stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let exited = false;
      child.on("exit", () => (exited = true));
      child.stdout.setEncoding("utf8"); // a multi-byte character split across chunks stays whole
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", () => {}); // drained, never read
      child.stdin.on("error", () => {}); // EPIPE if the child dies early; the exit path reports it
      child.on("error", (e) => finish(e?.code === "ENOENT" ? fail("NOT_INSTALLED", "Claude Code chưa được cài") : fail("REJECTED", "Claude Code bị từ chối")));
      child.on("close", (code) => {
        if (code !== 0) return finish(fail("REJECTED", "Claude Code bị từ chối"));
        if (!image) return finish(null, out.trim());
        let result;
        for (const line of out.split("\n")) {
          try { const j = JSON.parse(line); if (j?.type === "result") result = j; } catch { /* not a JSON line */ }
        }
        if (!result || result.is_error || typeof result.result !== "string") return finish(fail("FAILED", "Không gọi được Claude"));
        finish(null, result.result.trim());
      });
      timer = setTimeout(() => {
        try { child.kill(); } catch {}
        setTimeout(() => { if (!exited) try { child.kill("SIGKILL"); } catch {} }, 2000).unref?.();
        finish(fail("TIMEOUT", "Claude Code không phản hồi kịp"));
      }, timeoutMs);
      child.stdin.end(image ? JSON.stringify({ type: "user", message: { role: "user", content: [
        { type: "image", source: { type: "base64", media_type: image.mediaType, data: image.data.toString("base64") } },
        { type: "text", text: input },
      ] } }) + "\n" : input);
    } catch {
      finish(fail("REJECTED", "Claude Code bị từ chối"));
    }
  });
}

export const makeClientDefault = (apiKey, timeout = 60000) => new Anthropic({ apiKey, baseURL: "https://api.anthropic.com", maxRetries: 0, timeout }); // pinned: ANTHROPIC_BASE_URL in the env must not redirect a pasted key

// Answers one prompt with the bot's own credential: Pro token (claude CLI, sonnet) first, else API key (haiku). Errors carry a code and fixed text only.
const ASK_ERRORS = {
  NO_CREDENTIAL: "Bot chưa có thông tin đăng nhập Claude",
  REJECTED: "Claude từ chối thông tin đăng nhập của bot",
  TIMEOUT: "Claude không phản hồi kịp",
  NOT_INSTALLED: "Claude Code chưa được cài",
  FAILED: "Không gọi được Claude",
};

export async function askClaude(opts) {
  try {
    return await askClaudeInner(opts);
  } catch (e) {
    // Rebuilt from our own text per code: nothing from a callee, a file path or the SDK reaches the message.
    const code = Object.hasOwn(ASK_ERRORS, e?.code) ? e.code : "FAILED";
    throw fail(code, ASK_ERRORS[code]);
  }
}

async function askClaudeInner({ envPath, configDir, adminEnvPath, settingsPaths = [], system, input, image, maxTokens = 1024, timeoutMs, deps = {} }) {
  const set = readSettings(...settingsPaths); // the admin page's "Cấu hình"; defaults when there is none
  timeoutMs ??= set.CLAUDE_TIMEOUT_SEC * 1000;
  const readEnv = deps.readEnvFile ?? readEnvFileDefault;
  const env = readEnv(envPath);
  const token = env.CLAUDE_CODE_OAUTH_TOKEN?.trim();
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  let answer;
  if (token) {
    const bin = readEnv(adminEnvPath).CLAUDE_BIN?.trim() || "claude";
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
    try {
      answer = await (deps.askClaudeCode ?? askClaudeCode)({ bin, token, configDir, model: set.CLAUDE_CODE_MODEL, input: system + "\n\n" + input, image, timeoutMs });
    } catch (e) {
      if (e?.code === "REJECTED" || e?.code === "TIMEOUT" || e?.code === "NOT_INSTALLED") throw e; // fixed text, set by askClaudeCode
      throw fail("FAILED", "Không gọi được Claude");
    }
  } else if (apiKey) {
    try {
      const res = await (deps.makeClient ?? makeClientDefault)(apiKey, timeoutMs).messages.create({
        model: set.ANTHROPIC_MODEL, max_tokens: maxTokens, system, messages: [{ role: "user", content: image ? [{ type: "image", source: { type: "base64", media_type: image.mediaType, data: image.data.toString("base64") } }, { type: "text", text: input }] : input }],
      });
      answer = res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
    } catch (e) {
      if (e?.status === 401 || e?.status === 403) throw fail("REJECTED", "Claude từ chối thông tin đăng nhập của bot");
      if (e instanceof Anthropic.APIConnectionTimeoutError) throw fail("TIMEOUT", "Claude không phản hồi kịp");
      throw fail("FAILED", "Không gọi được Claude");
    }
  } else throw fail("NO_CREDENTIAL", "Bot chưa có thông tin đăng nhập Claude");
  if (typeof answer !== "string" || !answer.trim()) throw fail("FAILED", "Claude không trả lời");
  return answer.trim();
}

export async function checkCredential({ kind, value, bin, configDir, deps = {} }) {
  const ask = deps.askClaudeCode ?? askClaudeCode;
  const makeClient = deps.makeClient ?? makeClientDefault;
  if (kind === "pro") {
    try {
      await ask({ bin, token: value, configDir, input: "Trả lời đúng một từ: OK" });
      return { ok: true };
    } catch (e) {
      const code = e?.code;
      if (code === "NOT_INSTALLED") return { ok: false, reason: "máy chưa cài Claude Code" };
      if (code === "TIMEOUT") return { ok: false, reason: "quá 60 giây" };
      return { ok: false, reason: "token bị từ chối" };
    }
  }
  try {
    await makeClient(value).models.list({ limit: 1 });
    return { ok: true };
  } catch (e) {
    const s = e?.status;
    return { ok: false, reason: s === 401 || s === 403 ? "key bị từ chối" : "không kết nối được tới Claude API" };
  }
}
