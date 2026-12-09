// Tells a pasted Claude credential's kind apart and checks it works. Errors here carry fixed text only: the token, the input and the child's output never reach a message.
import { spawn as nodeSpawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";

export function credentialKind(value) {
  if (typeof value !== "string") return null;
  if (/^sk-ant-oat[A-Za-z0-9_-]{20,}$/.test(value)) return "pro";
  if (/^sk-ant-api[A-Za-z0-9_-]{20,}$/.test(value)) return "api";
  return null;
}

const fail = (code, text) => Object.assign(new Error(text), { code });
const KEEP = ["PATH", "HOME", "TMPDIR", "PREFIX", "LD_PRELOAD", "LANG"];

export function askClaudeCode({ bin = "claude", token, configDir, input, timeoutMs = 60000, spawn = nodeSpawn, env = process.env }) {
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
      const child = spawn(bin, ["-p", "--tools", "", "--no-session-persistence"], { cwd, env: childEnv, shell: false, stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let exited = false;
      child.on("exit", () => (exited = true));
      child.stdout.setEncoding("utf8"); // a multi-byte character split across chunks stays whole
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", () => {}); // drained, never read
      child.stdin.on("error", () => {}); // EPIPE if the child dies early; the exit path reports it
      child.on("error", (e) => finish(e?.code === "ENOENT" ? fail("NOT_INSTALLED", "Claude Code chưa được cài") : fail("REJECTED", "Claude Code bị từ chối")));
      child.on("close", (code) => finish(code === 0 ? null : fail("REJECTED", "Claude Code bị từ chối"), out.trim()));
      timer = setTimeout(() => {
        try { child.kill(); } catch {}
        setTimeout(() => { if (!exited) try { child.kill("SIGKILL"); } catch {} }, 2000).unref?.();
        finish(fail("TIMEOUT", "Claude Code không phản hồi kịp"));
      }, timeoutMs);
      child.stdin.end(input);
    } catch {
      finish(fail("REJECTED", "Claude Code bị từ chối"));
    }
  });
}

export const makeClientDefault = (apiKey) => new Anthropic({ apiKey, baseURL: "https://api.anthropic.com", maxRetries: 0, timeout: 60000 }); // pinned: ANTHROPIC_BASE_URL in the env must not redirect a pasted key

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
