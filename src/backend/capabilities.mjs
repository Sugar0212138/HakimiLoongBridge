import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { BRIDGE_CALLER_ENV_VAR, HOP_ENV_VAR, LIMITS, parseHopDepth, ToolCapabilitySchema, HealthReportSchema } from "../shared/schemas.mjs";
import { sessionHealth } from "./local-sessions.mjs";
import { loadOrProbeCodexProtocol } from "./codex-protocol.mjs";

export function applyProxyEnv(env = process.env, proxyUrl = "") {
  const clean = String(proxyUrl || "").trim();
  if (!clean) return env;
  return {
    ...env,
    HTTP_PROXY: clean,
    HTTPS_PROXY: clean,
    http_proxy: clean,
    https_proxy: clean,
  };
}

export function childEnvironment(caller = "antigravity", env = process.env) {
  const hop = parseHopDepth(env[HOP_ENV_VAR]);
  if (!hop.ok || hop.depth >= LIMITS.maxHopDepth) throw new Error(hop.error || "Blocked by bridge hop limit");
  return { ...env, [HOP_ENV_VAR]: String(hop.depth + 1), [BRIDGE_CALLER_ENV_VAR]: caller };
}

export async function discover(name, env = process.env) {
  const override = env[name.toUpperCase() + "_BINARY_PATH"];
  const extensions = process.platform === "win32" ? [".exe", ".cmd", ".bat", ".js", ".mjs", ""] : [""];
  const candidates = override ? [path.resolve(override)] : (env.PATH || env.Path || "").split(path.delimiter)
    .filter(Boolean).flatMap(dir => extensions.map(ext => path.resolve(dir.replace(/^"|"$/g, ""), name + ext)));
  for (const file of candidates) {
    try {
      const stat = await fs.stat(file);
      if (!stat.isFile()) continue;
      if (process.platform !== "win32") await fs.access(file, fs.constants.X_OK);
      const ext = path.extname(file).toLowerCase();
      const binaryKind = [".cmd", ".bat"].includes(ext) ? "cmd" : ext === ".exe" ? "exe" : "script";
      return { path: file, binaryKind, mtimeMs: stat.mtimeMs };
    } catch (e) { if (!["EACCES","ENOENT","ENOTDIR"].includes(e.code)) throw e; }
  }
  return null;
}

// Resolve the Node entrypoint of standard npm shims. Never execute a batch
// interpreter with caller-supplied arguments (including cwd or model names).
export async function resolveExecutable(binary) {
  let exe = binary.path;
  if (binary.binaryKind === "cmd") {
    const shim = await fs.readFile(exe, "utf8");
    const entry = shim.match(/"%(?:~dp0|dp0%)[\\/]?([^"%\r\n]+\.(?:[cm]?js))"\s+%\*/i);
    if (!entry) throw new Error("Unsupported batch shim. Set the binary override to a native executable or JS entrypoint");
    exe = path.resolve(path.dirname(exe), ...entry[1].split(/[\\/]/));
  }
  return /\.[cm]?js$/i.test(exe) ? { command: process.execPath, prefixArgs: [exe] } : { command: exe, prefixArgs: [] };
}

const launchEnvironments = new WeakMap();
const processGroups = new WeakSet();
export const ownsProcessGroup=child=>processGroups.has(child);
export async function launch(binary, args, { cwd, env = process.env, caller = "antigravity", stdio = "pipe", ownGroup = false } = {}) {
  const { command, prefixArgs } = await resolveExecutable(binary);
  const childEnv = childEnvironment(caller, env);
  const detached=ownGroup && process.platform!=="win32";
  const child = spawn(command, [...prefixArgs, ...args], { cwd, shell: false, windowsHide: true, stdio, env: childEnv, detached });
  if(detached && child.pid>1) processGroups.add(child);
  launchEnvironments.set(child, childEnv);
  child.stdin?.on("error", () => {}); // EPIPE is followed by process error/close.
  return child;
}

export function killTree(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    const tool = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
    try {
      const killer = spawn(tool, ["/pid", String(child.pid), "/t", "/f"], {
        windowsHide: true, stdio: "ignore", env: launchEnvironments.get(child) || childEnvironment("antigravity"),
      });
      killer.on("error", () => child.kill());
      killer.on("close", code => { if (code && child.exitCode === null) child.kill(); });
    } catch { child.kill(); }
  } else { child.kill("SIGKILL"); }
}
export async function collect(binary, args, options = {}) {
  let child;
  try { child = await launch(binary, args, options); }
  catch (e) {
    if (e.code !== "EPERM" || process.platform !== "win32" || options.input !== undefined) throw e;
    return collectViaFiles(binary, args, options);
  }
  return await new Promise((resolve, reject) => {
    let stdout = "", stderr = "", failure;
    const stop = message => {
      if (!failure) { failure = new Error(message); killTree(child); }
    };
    const timeout = setTimeout(() => stop("CLI timed out"), options.timeout ?? 8000);
    child.stdout.setEncoding("utf8").on("data", chunk => {
      if (stdout.length + chunk.length > (options.maxChars ?? 2_000_000)) stop("CLI output limit exceeded");
      else stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", chunk => { stderr = (stderr + chunk).slice(-64000); });
    child.once("error", e => { clearTimeout(timeout); reject(e); });
    child.once("close", code => {
      clearTimeout(timeout);
      if (failure) reject(failure);
      else if (code !== 0) reject(new Error(stderr.trim() || "CLI exited " + code));
      else resolve({ stdout, stderr });
    });
    child.stdin.end(options.input);
  });
}
// Some restricted Windows tokens can spawn a process but cannot create
// libuv named pipes. Only finite, noninteractive commands use this path.
async function collectViaFiles(binary, args, options) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-cli-"));
  const handles = [];
  try {
    for (const name of ["out","err"]) handles.push(await fs.open(path.join(dir, name), "wx+", 0o600));
    const child = await launch(binary, args, { ...options, stdio: ["ignore", ...handles.map(h => h.fd)] });
    const timer = setTimeout(() => killTree(child), options.timeout ?? 8000);
    let code;
    try { code = await new Promise((resolve, reject) => { child.once("error", reject); child.once("close", resolve); }); }
    finally { clearTimeout(timer); }
    const [out, err] = handles;
    if ((await out.stat()).size > (options.maxChars ?? 2000000) * 4) throw new Error("CLI output limit exceeded");
    const stdout = await fs.readFile(path.join(dir, "out"), "utf8");
    const buf = Buffer.alloc(64000);
    const { bytesRead } = await err.read(buf, 0, buf.length, Math.max(0, (await err.stat()).size - buf.length));
    const stderr = buf.toString("utf8", 0, bytesRead);
    if (code !== 0) throw new Error(stderr.trim() || "CLI exited " + code);
    return { stdout, stderr };
  } finally {
    await Promise.all(handles.map(h => h.close()));
    await fs.rm(dir, { recursive: true, force: true });
  }
}
const cache = new Map();
function has(help, flag) {
  return new RegExp("(?:^|[\\s,])" + flag + "(?=[\\s,=<]|$)", "m").test(help);
}
export async function probe(name, { env = process.env, refresh = false, caller = "antigravity", run = collect } = {}) {
  const binary = await discover(name, env);
  const key = [name, caller, binary?.path, binary?.mtimeMs, env[HOP_ENV_VAR]].join("|");
  if (!refresh && cache.has(key)) return cache.get(key);
  const flags = {}, warnings = [];
  const result = { found: !!binary, flags, warnings, probedAt: new Date().toISOString() };
  if (!binary) warnings.push(name + " executable not found");
  else {
    Object.assign(result, binary);
    const help = async args => {
      try {
        const out = await run(binary, args, { env, caller });
        return (out.stdout + "\n" + out.stderr).trim();
      } catch (e) { warnings.push(args.join(" ") + ": " + e.message); return ""; }
    };
    const commands = name === "codex" ? ["", "app-server", "exec", "exec resume", "resume", "queue"] : [""];
    const helps = await Promise.all(commands.map(c => help([...(c ? c.split(" ") : []), "--help"])));
    for (const [i, command] of commands.entries()) {
      const body = helps[i];
      if (command) flags[command] = !!body;
      for (const flag of ["--stdio","--listen","--json","-o","--sandbox","--cd","--config","--ask-for-approval","--skip-git-repo-check","--include-non-interactive","--thread","--message","--resume","--print","--mode","--disable-slash-commands","--output-format","-r","--model","--effort"])
        flags[[command, flag].filter(Boolean).join(" ")] = has(body, flag);
      if (command === "app-server") flags["app-server stdio://"] = body.includes("stdio://");
      if (command === "exec") for (const flag of ["--ignore-user-config","--ephemeral"])
        flags["exec "+flag] = has(body, flag);
      if (name === "agy") flags.plan = /\bplan\b/i.test(body);
    }
    if (name === "codex") {
      try { result.version = (await run(binary, ["--version"], { env, caller })).stdout.trim(); } catch (e) { warnings.push(e.message); }
    }
  }
  const parsed = ToolCapabilitySchema.parse(result);
  if (binary) cache.set(key, parsed);
  return parsed;
}
export async function healthReport(store, engine, options = {}) {
  const get = options.probe || probe;
  const [codex, agy, localSessions, logs] = await Promise.all([
    get("codex", options), get("agy", options), sessionHealth(options.home), store.reverseLogs(0),
  ]);
  const hop = parseHopDepth((options.env || process.env)[HOP_ENV_VAR]);
  let protocol;
  if (codex.found && codex.flags["app-server"]) {
    protocol = await loadOrProbeCodexProtocol(store.dir, codex, { ...options, background: !options.refresh });
  }
  const status = !codex.found && !agy.found ? "error" :
    (!codex.found || !agy.found || !localSessions.readable || codex.warnings.length || agy.warnings.length ||
      protocol?.drift?.missingRequired.length ||
      engine.state === "error" || engine.state === "degraded" || !agy.flags["--mode"] || !agy.flags["--disable-slash-commands"]) ? "degraded" : "ok";
  const warnings = [...codex.warnings, ...(protocol?.drift?.warnings || [])];
  return HealthReportSchema.parse({ status, codex: { ...codex, warnings }, codexProtocol: protocol?.capabilities,
    agy, engine, localSessions, checkedAt: new Date().toISOString(),
    reverseBridge: { dataDir: store.dir, logEntries: logs.total, currentHop: hop.depth, maxHopDepth: LIMITS.maxHopDepth } });
}

