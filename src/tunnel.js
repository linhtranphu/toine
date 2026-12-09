import { spawn as nodeSpawn } from "node:child_process";

// cloudflared gets only this fixed argument list (no shell, no secrets: the tunnel credentials live in ~/.cloudflared).
export const TUNNEL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/; // a leading "-" would be read by cloudflared as an option

export function startTunnel({ name, port, spawn = nodeSpawn, onExit }) {
  if (!TUNNEL_NAME_RE.test(name ?? "")) throw new Error("TUNNEL_NAME không hợp lệ");
  let active = true;
  const end = (reason) => {
    if (!active) return;
    active = false;
    onExit(reason);
  };
  const child = spawn("cloudflared", ["tunnel", "run", "--url", `http://127.0.0.1:${port}`, name], { shell: false, stdio: "ignore" });
  child.on("error", (e) => end(e.code === "ENOENT" ? "chưa cài cloudflared — cài bằng: pkg install cloudflared" : `không chạy được cloudflared (${e.code ?? "lỗi"})`));
  child.on("exit", (code, signal) => end(`cloudflared đã thoát (${code === null ? `tín hiệu ${signal}` : `mã ${code}`})`));
  return { stop() { active = false; child.kill(); } };
}
