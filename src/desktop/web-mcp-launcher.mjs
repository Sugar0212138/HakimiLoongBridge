import { spawn } from "node:child_process";
import { mkdir, open, readFile } from "node:fs/promises";
import { connect } from "node:net";
import path from "node:path";
import { DaemonClient } from "../backend/job-daemon.mjs";
import { ProjectRegistry } from "../backend/project-registry.mjs";
import { WebAuthStore } from "../backend/web-auth.mjs";
import { resolveNodeExecutable } from "./desktop-security.mjs";

function occupied(port) {
  return new Promise(resolve => {
    const socket = connect(port, "127.0.0.1");
    const finish = value => { socket.destroy(); resolve(value); };
    socket.setTimeout(500, () => finish(true));
    socket.once("connect", () => finish(true));
    socket.once("error", err => finish(err.code !== "ECONNREFUSED"));
  });
}

export function createWebMcpLauncher({
  repoRoot, dataDir, port = 8787, launch = spawn, get = fetch, checkPort = occupied,
  getDaemon = dir => DaemonClient.connect(dir, {timeoutMs: 500}),
  nodePath = resolveNodeExecutable,
  pause = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  const upstream = `http://127.0.0.1:${port}`;
  const config = path.join(dataDir, "web-mcp-launch.json");
  const log = path.join(dataDir, "web-mcp-startup.log");
  let pending, launched;
  async function json(url) {
    const result = await get(url, {redirect: "error", signal: AbortSignal.timeout(650)});
    if (!result.ok) throw Error("HTTP " + result.status);
    return result.json();
  }
  function origin(value) {
    const u = new URL(value);
    if (u.protocol !== "https:" || u.username || u.password || u.port || u.search || u.hash ||
        !["/", "/mcp"].includes(u.pathname) || !u.hostname.includes(".") ||
        u.hostname.endsWith(".localhost")) throw Error("Invalid HTTPS endpoint");
    return u.origin;
  }
  async function verify(daemon, expectedOrigin) {
    if (!daemon) return false;
    const [d, live, meta] = await Promise.all([
      daemon.health({timeoutMs: 650}),
      json(upstream + "/healthz"),
      json(upstream + "/.well-known/oauth-protected-resource"),
    ]).catch(() => []);
    return d?.ok && d.webMcpUrl === upstream + "/mcp" && live?.ok &&
      live.transport === "streamable-http" && live.mode === "read-only" &&
      live.loopbackOnly === true &&
      (!expectedOrigin || meta?.resource === expectedOrigin + "/mcp");
  }
  async function startOnce() {
    let base, invalidConfig = false;
    try { base = origin(JSON.parse(await readFile(config, "utf8")).publicBaseUrl); }
    catch (err) { invalidConfig = err.code !== "ENOENT"; }
    const current = await getDaemon(dataDir);
    if (current) {
      if (!invalidConfig && await verify(current, base)) return {reused: true};
      throw Error("当前数据目录已有后台服务，但 Web MCP 未启用或地址不匹配。请不要重复启动；先核对原服务配置。");
    }
    if (launched) throw Error("Web MCP 仍在后台启动，请稍后重试。");
    if (await checkPort(port)) throw Error(`本机 ${port} 端口已被占用，未启动 Web MCP。`);
    if (!base) throw Error("请先在 Bridge 数据目录的 web-mcp-launch.json 中填写 publicBaseUrl（已关联的公网 HTTPS 地址）。");

    await mkdir(dataDir, {recursive: true});
    const fd = await open(log, "a", 0o600);
    let child, ended = false;
    try {
      child = launch(nodePath(), [
        path.join(repoRoot, "scripts", "bridge-service.mjs"), "start",
        "--web-mcp", "--web-host", "127.0.0.1", "--web-port", String(port),
        "--public-base-url", base, "--data-dir", dataDir,
      ], {cwd: repoRoot, windowsHide: true, detached: true, shell: false, stdio: ["ignore", fd.fd, fd.fd]});
      launched = child;
      const onEnd = () => { ended = true; if (launched === child) launched = null; };
      child.once("error", onEnd);
      child.once("exit", onEnd);
      child.unref();
    } finally { await fd.close(); }
    for (let i = 0; i < 30 && !ended; i++) {
      const daemon = await getDaemon(dataDir);
      if (daemon && daemon.pid === child.pid && await verify(daemon, base) && !ended) return {reused: false};
      await pause(350);
    }
    // A slow but live daemon may still finish recovering; do not terminate jobs.
    throw Error("未确认 Web MCP 已就绪。请查看数据目录下的 web-mcp-startup.log，再重试。");
  }
  return {
    // No start, external requests, OAuth grants or task submissions during inspection.
    async check(projectId, tunnel) {
      const {project} = await new ProjectRegistry(dataDir).resolve(projectId);
      const {status:grant} = await new WebAuthStore(dataDir).projectAccess(project);
      let base;
      try { base = origin(JSON.parse(await readFile(config, "utf8")).publicBaseUrl); }
      catch { return {webMcp:"unconfigured", tunnel:"unconfirmed", grant}; }
      const [daemon, tunnelState] = await Promise.all([getDaemon(dataDir), tunnel.status(base)]);
      return {webMcp:await verify(daemon, base) ? "verified" : daemon ? "mismatch" : "offline",
        tunnel:tunnelState, grant};
    },
    start() {
      if (!pending) pending = startOnce().finally(() => { pending = null; });
      return pending;
    },
  };
}
