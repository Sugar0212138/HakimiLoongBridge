import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { constants, accessSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { SANDBOX_ENUM, TERMINAL_MODE_ENUM, TERMINAL_THREAD_ID } from "../shared/schemas.mjs";
import { probe, resolveExecutable } from "./capabilities.mjs";

const defaultWatchScript = fileURLToPath(new URL("../../scripts/watch-terminal.mjs", import.meta.url));
const resumeFlags = z.object({ includeNonInteractive: z.boolean(), cd: z.boolean(), sandbox: z.boolean() });
export const TerminalSpecSchema = z.object({
  jobId: z.string().min(1).nullable(),
  whipCount: z.number().int().nonnegative().nullable(),
  threadId: TERMINAL_THREAD_ID.nullable(),
  cwd: z.string().min(1),
  sandbox: SANDBOX_ENUM.nullable(),
  title: z.string(),
  mode: TERMINAL_MODE_ENUM,
  dataDir: z.string().min(1),
  codex: z.object({ command: z.string().min(1), prefixArgs: z.array(z.string()), flags: resumeFlags }).nullable(),
  resumeError: z.string().optional(),
}).refine(spec => spec.jobId ? spec.whipCount !== null : spec.threadId !== null && spec.mode === "tui-only",
  "Expected a job round or a local thread in tui-only mode");

export function cleanTerminalEnv(env = process.env) {
  const next = { ...env };
  for (const key of Object.keys(next)) {
    if (key.toUpperCase() === "TERM" && String(next[key]).trim().toLowerCase() === "dumb") delete next[key];
  }
  return next;
}

function executable(file) {
  try { accessSync(file, constants.X_OK); return true; }
  catch { return false; }
}

export function discoverTerminal({ platform = process.platform, env = process.env, exists = executable } = {}) {
  const paths = platform === "win32" ? path.win32 : path.posix;
  const dirs = String(env.PATH || env.Path || "").split(paths.delimiter).filter(Boolean).map(dir => dir.replace(/^"|"$/g, ""));
  if (platform === "win32") {
    const candidates = dirs.map(dir => paths.join(dir, "wt.exe"));
    if (env.LOCALAPPDATA) candidates.unshift(paths.join(env.LOCALAPPDATA, "Microsoft", "WindowsApps", "wt.exe"));
    const wt = candidates.find(exists);
    const fallback = paths.join(env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    return wt ? { kind: "wt", command: wt, fallback } : { kind: "powershell", command: fallback };
  }
  if (platform === "darwin") return { kind: "osascript", command: "/usr/bin/osascript" };
  for (const kind of ["x-terminal-emulator", "gnome-terminal", "konsole", "xfce4-terminal", "wezterm", "kitty", "alacritty"]) {
    const command = dirs.map(dir => paths.join(dir, kind)).find(exists);
    if (command) return { kind, command };
  }
  return null;
}

export function buildResumeArgs({ threadId, cwd, sandbox }, flags) {
  const id = TERMINAL_THREAD_ID.parse(threadId);
  const args = ["resume"];
  if (flags.includeNonInteractive) args.push("--include-non-interactive");
  if (cwd && flags.cd) args.push("--cd", cwd);
  if (sandbox) {
    if (!flags.sandbox) throw new Error("This Codex CLI cannot apply the job sandbox to resume");
    args.push("--sandbox", SANDBOX_ENUM.parse(sandbox));
  }
  args.push(id);
  return args;
}

export async function resolveCodexExecutable(cap) {
  if (!cap?.found || !cap.path || cap.flags?.resume === false) {
    throw new Error("codex resume is unavailable. Check bridge_health.");
  }
  return resolveExecutable(cap);
}

const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const psQuote = value => "'" + value.replaceAll("'", "''") + "'";

export function buildTerminalSpawnSpec(terminal, nodeExe, watchScript, specPath) {
  const argv = [nodeExe, watchScript, "--spec", specPath];
  let { command, kind } = terminal;
  // Windows Terminal splits on semicolons even inside a quoted argument.
  if (kind === "wt" && argv.some(arg => arg.includes(";"))) {
    command = terminal.fallback;
    kind = "powershell";
  }
  let args;
  if (kind === "wt") {
    args = ["-w", "new", "new-tab", "--title", "Codex Bridge", "--", ...argv];
  } else if (kind === "powershell") {
    // Windows paths cannot contain double quotes. Preserve spaces and CMD
    // metacharacters by passing a literal argv string to Start-Process.
    const argumentsLine = `"${watchScript}" --spec "${specPath}"`;
    const script = `$ErrorActionPreference = 'Stop'; Start-Process -FilePath ${psQuote(nodeExe)} -ArgumentList ${psQuote(argumentsLine)}`;
    args = ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
  } else if (kind === "osascript") {
    args = ["-e", `tell application "Terminal" to do script ${JSON.stringify(argv.map(shellQuote).join(" "))}`];
  } else {
    const prefixes = { "gnome-terminal": ["--"], "xfce4-terminal": ["-x"], wezterm: ["start", "--"], kitty: ["--"] };
    args = [...(prefixes[kind] || ["-e"]), ...argv];
  }
  return { command, args, terminalKind: kind };
}

export async function launchJobTerminal({
  dataDir, mode = "watch-then-tui", job, threadId, cwd,
  env = process.env, platform = process.platform, probeImpl = probe, spawnImpl = spawn,
  terminalInfo, watchScriptPath = defaultWatchScript,
} = {}) {
  if (!job && !threadId) throw new Error("Provide a job or threadId to open in a standalone terminal");
  TERMINAL_MODE_ENUM.parse(mode);
  if (!job && mode !== "tui-only") throw new Error("A local thread requires tui-only mode");
  const targetThread = job ? job.threadId : threadId;
  if (targetThread != null) TERMINAL_THREAD_ID.parse(targetThread);
  const terminal = terminalInfo || discoverTerminal({ platform, env });
  if (!terminal) throw new Error(`No supported standalone terminal found on platform ${platform}`);
  const targetCwd = path.resolve(job?.executionCwd || job?.cwd || cwd || process.cwd());
  let codex = null, resumeError;
  if (mode !== "log-only") {
    // The watcher can still display the job results if interactive Codex
    // is unavailable. A direct local resume has no log to display.
    try {
      const cap = await probeImpl("codex", { env, caller: "antigravity" });
      codex = {
        ...await resolveCodexExecutable(cap),
        flags: {
          includeNonInteractive: cap.flags?.["resume --include-non-interactive"] === true,
          cd: cap.flags?.["resume --cd"] === true,
          sandbox: cap.flags?.["resume --sandbox"] === true,
        },
      };
    } catch (err) {
      if (mode === "tui-only") throw err;
      resumeError = err.message;
    }
  }
  const spec = TerminalSpecSchema.parse({
    jobId: job?.jobId ?? null, whipCount: job?.whipCount ?? null,
    threadId: targetThread ?? null, cwd: targetCwd, sandbox: job?.sandbox ?? null,
    title: String(job?.title || targetThread || job?.jobId).slice(0, 100),
    mode, dataDir: path.resolve(dataDir), codex, resumeError,
  });
  const tmpDir = path.join(spec.dataDir, "tmp");
  await fs.mkdir(tmpDir, { recursive: true });
  const specPath = path.join(tmpDir, `term-${randomUUID()}.json`);
  await fs.writeFile(specPath, JSON.stringify(spec), { flag: "wx", mode: 0o600 });

  const cleanup = () => fs.rm(specPath, { force: true }).catch(() => {});
  try {
    const { command, args, terminalKind } = buildTerminalSpawnSpec(terminal, process.execPath, watchScriptPath, specPath);
    const child = spawnImpl(command, args, {
      cwd: path.dirname(watchScriptPath), detached: true, stdio: "ignore",
      windowsHide: terminalKind === "powershell", shell: false, env: cleanTerminalEnv(env),
    });
    child.on("error", cleanup);
    child.once("exit", code => { if (code !== 0) void cleanup(); });
    await once(child, "spawn");
    child.unref();
    return { launched: true, terminalKind, mode, jobId: spec.jobId, threadId: spec.threadId, pid: child.pid ?? null };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
