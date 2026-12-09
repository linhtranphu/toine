import { spawn as nodeSpawn } from "node:child_process";

// cloudflared gets only this fixed argument list (no shell, no secrets: the tunnel credentials live in ~/.cloudflared).
export function startTunnel({ name, port, spawn = nodeSpawn, onExit }) {
  let active = true;
  const end = (reason) => {
    if (!active) return;
    active = false;
    onExit(reason);
  };
  const child = spawn("cloudflared", ["tunnel", "run", "--url", `http://127.0.0.1:${port}`, name], { shell: false, stdio: "ignore" });
  child.on("error", (e) => end(e.code === "ENOENT" ? "chưa cài cloudflared" : `không chạy được cloudflared (${e.code ?? "lỗi"})`));
  child.on("exit", (code) => end(`cloudflared đã thoát (mã ${code})`));
  return { stop() { active = false; child.kill(); } };
}
