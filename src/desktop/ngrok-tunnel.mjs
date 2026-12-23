import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const upstream = "http://127.0.0.1:8787";
const inspectorOrigin = "http://127.0.0.1:4040";
const inspector = inspectorOrigin + "/api/tunnels";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function createNgrokTunnel({get = fetch, launch = spawn, pause = sleep, env = process.env} = {}) {
  let child, pending, stopped = false;
  async function json(url) {
    const response = await get(url, {redirect:"error", signal:AbortSignal.timeout(900)});
    if (!response.ok) throw Error("HTTP " + response.status);
    return response.json();
  }
  async function publicOrigin() {
    const health = await json(upstream + "/healthz").catch(() => null);
    if (!health?.ok || health.transport !== "streamable-http" || health.mode !== "read-only" || health.loopbackOnly !== true)
      throw Error("请先启动 Bridge 的 Web MCP 服务（127.0.0.1:8787）。");
    let url;
    try { url = new URL((await json(upstream + "/.well-known/oauth-protected-resource")).resource); } catch {}
    if (!url || url.protocol !== "https:" || url.pathname !== "/mcp" || url.username || url.password ||
        url.port || url.search || url.hash || !url.hostname.includes(".") || url.hostname.endsWith(".localhost"))
      throw Error("Web MCP 尚未配置公网 HTTPS 地址，请用现有 ngrok 地址设置 --public-base-url。");
    return url.origin;
  }
  async function active(origin) {
    const list = await json(inspector).catch(() => null);
    if (!Array.isArray(list?.tunnels)) return null;
    const match = list.tunnels.find(t => t.public_url === origin &&
      ["http://127.0.0.1:8787", "http://localhost:8787", "127.0.0.1:8787", "localhost:8787", "8787"].includes(
        String(t.config?.addr || "").replace(/\/$/, "")));
    if (match) return {url:origin + "/mcp", owned:!!child};
    if (list.tunnels.length) throw Error("检测到其他 ngrok 隧道，未重复启动。请核对它的地址和转发端口。");
    return null;
  }
  async function startOnce() {
    const origin = await publicOrigin();
    const existing = await active(origin);
    if (existing) return existing;
    if (stopped) throw Error("Bridge 正在退出。");
    const alias = env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Microsoft", "WindowsApps", "ngrok.exe");
    const exe = alias && existsSync(alias) ? alias : (process.platform === "win32" ? "ngrok.exe" : "ngrok");
    let failure = "", ended = false;
    const owned = child = launch(exe, ["http", upstream, "--url", origin], {windowsHide:true, stdio:"ignore", shell:false});
    owned.once("error", err => {
      ended = true;
      failure = err.code === "ENOENT" ? "找不到 ngrok CLI。请确认已安装，或重新启动 Bridge 以读取 PATH。" : "无法启动 ngrok CLI。";
      if (child === owned) child = null;
    });
    owned.once("exit", code => {
      ended = true;
      failure ||= "ngrok 已退出（" + (code ?? "信号") + "）。请核对 ngrok 登录配置或同名隧道。";
      if (child === owned) child = null;
    });
    try {
      for (let i = 0; i < 24 && !ended && !stopped; i++) {
        const ready = await active(origin);
        if (ready && !ended && !stopped) return ready;
        await pause(500);
      }
      throw Error(failure || "未能确认 ngrok 隧道已上线，请检查 ngrok 的连接和本机 4040 检查接口。");
    } catch (err) {
      if (child === owned) { child = null; owned.kill(); }
      throw err;
    }
  }
  return {
    async status(origin) {
      try { return await active(origin) ? "matched" : "unconfirmed"; }
      catch { return "conflict"; }
    },
    async inspectorUrl() {
      const list = await json(inspector).catch(() => null);
      if (!Array.isArray(list?.tunnels)) throw Error("找不到本机 ngrok 检查页，请先启动 ngrok。");
      return inspectorOrigin + "/";
    },
    start() {
      if (!pending) pending = startOnce().finally(() => { pending = null; });
      return pending;
    },
    stop() {
      const owned = child;
      child = null;
      owned?.kill();
      return !!owned;
    },
    shutdown() { stopped = true; this.stop(); },
  };
}
