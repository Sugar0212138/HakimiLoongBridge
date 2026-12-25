import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { LIMITS, TERMINAL_THREAD_ID, normalizeTokenUsage, reportedInputTokens } from "../shared/schemas.mjs";
import { childEnvironment, launch, killTree, ownsProcessGroup } from "./capabilities.mjs";
import { ownerExited, safeId } from "./storage.mjs";

/**
 * Default model alias table preserving short names while preventing CLI flag injection.
 * Empty string means "use local Codex default model".
 */
export const DEFAULT_MODEL_ALIASES = Object.freeze({
  default: "",
  mini: "gpt-5.1-codex-mini",
  codex: "gpt-5.3-codex",
  spark: "gpt-5.3-codex-spark",
});

const SAFE_MODEL_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,79}$/;
const TEST_CMD_RE = /\b(npm\s+test|pnpm\s+test|yarn\s+test|node\s+--test|pytest|ctest|cargo\s+test|go\s+test|vitest|jest|unittest)\b/i;

export function windowsSandbox(env = process.env) {
  const value = env.CODEX_WINDOWS_SANDBOX || "unelevated";
  if (!["unelevated", "elevated", "disabled"].includes(value)) {
    throw new Error("Invalid CODEX_WINDOWS_SANDBOX");
  }
  return value;
}

export function resolveModelAlias(model, aliases = DEFAULT_MODEL_ALIASES) {
  if (model === undefined || model === null) return "";
  const raw = String(model).trim();
  if (!raw) return "";
  if (raw.startsWith("-")) {
    throw new Error(`Invalid model identifier (leading dash rejected): ${raw}`);
  }
  const key = raw.toLowerCase();
  const resolved = Object.hasOwn(aliases, key) ? aliases[key] : raw;
  if (!resolved) return "";
  if (!SAFE_MODEL_RE.test(resolved)) {
    throw new Error(`Invalid model identifier: ${resolved}`);
  }
  return resolved;
}

/**
 * Strictly validate an explicit Codex thread/session ID for resume.
 * Rejects "--last", "last", leading dashes, spaces, or path traversal tokens.
 */
export function validateResumeSessionId(sessionId) {
  if (sessionId === undefined || sessionId === null || sessionId === "") return undefined;
  const trimmed = String(sessionId).trim();
  if (!trimmed) return undefined;
  const lowered = trimmed.toLowerCase();
  if (lowered === "--last" || lowered === "last" || trimmed.startsWith("-")) {
    throw new Error("Ambiguous resume selector (such as --last) is forbidden; provide an explicit Codex session ID");
  }
  const parsed = TERMINAL_THREAD_ID.safeParse(trimmed);
  if (!parsed.success) {
    throw new Error(`Invalid Codex resume session ID: ${trimmed}`);
  }
  return parsed.data;
}

export function eventType(item) {
  const name = (item?.type || "").toLowerCase();
  if (/command|exec/.test(name)) return "cmd";
  if (/file.change|filechange|patch/.test(name)) return "patch";
  if (name.includes("search")) return "search";
  if (name.includes("reasoning")) return "reasoning";
  if (name.includes("tool")) return "tool";
  return "system";
}

/**
 * Build an argv array for `codex exec` or `codex exec resume`.
 * Never builds a shell string; prompt is ALWAYS passed over stdin (`-- -`).
 */
export function buildCodexExecArgs(
  job,
  cap,
  outFile,
  { platform = process.platform, env = process.env, mcpServers = {}, modelAliases = DEFAULT_MODEL_ALIASES, isolatedCopy = false } = {}
) {
  const resumeId = validateResumeSessionId(job.threadId || job.codexSessionId || job.resumeSessionId);
  const sub = resumeId ? "exec resume" : "exec";
  const has = (flag) => Boolean(cap?.flags?.[sub + " " + flag]);
  // Some CLIs expose these two options only on the parent 'exec' command.
  const scopeFlags = ["--sandbox", "--cd"];
  const parentScope = resumeId && !scopeFlags.every(has) && scopeFlags.every(flag => cap?.flags?.["exec " + flag]);
  if (!cap?.found || !["--json", "-o", "--config"].every(has) || (!parentScope && !scopeFlags.every(has))) {
    throw new Error(sub + " cannot enforce the required sandbox, approval, cwd and JSON output options");
  }
  const resolvedModel = resolveModelAlias(job.model, modelAliases);
  const reasoningEffort = String(job.reasoningEffort || "high").trim();
  if (!/^[a-z0-9_-]{1,32}$/.test(reasoningEffort)) {
    throw new Error(`Invalid reasoningEffort: ${reasoningEffort}`);
  }
  const scope = ["--sandbox", job.sandbox, "--cd", job.executionCwd || job.cwd];
  const args = [
    ...(parentScope ? ["exec", ...scope, "resume"] : sub.split(" ")),
    "--json",
    "-o",
    outFile,
    ...(parentScope ? [] : scope),
    "-c",
    'approval_policy="never"',
    "-c",
    "model_reasoning_effort=" + JSON.stringify(reasoningEffort),
  ];
  if (platform === "win32") {
    args.push("-c", "windows.sandbox=" + JSON.stringify(windowsSandbox(env)));
  }
  if (isolatedCopy) {
    if (resumeId || !has("--ignore-user-config") || !has("--ephemeral") || !has("--skip-git-repo-check"))
      throw Error("此版本的 Codex 不支持隔离运行");
    args.push("--ignore-user-config","--ephemeral",
      "-c","sandbox_workspace_write.exclude_slash_tmp=true",
      "-c","sandbox_workspace_write.exclude_tmpdir_env_var=true",
      "-c","sandbox_workspace_write.network_access=false");
  }
  if (has("--skip-git-repo-check")) args.push("--skip-git-repo-check");
  if (resolvedModel) args.push("--model", resolvedModel);
  if (job.developerInstructions) {
    args.push("-c", "developer_instructions=" + JSON.stringify(job.developerInstructions));
  }
  for (const [name, server] of Object.entries(mcpServers || {})) {
    const prefix = "mcp_servers." + name + ".";
    args.push(
      "-c",
      prefix + "command=" + JSON.stringify(server.command),
      "-c",
      prefix + "args=" + JSON.stringify(server.args)
    );
    for (const [key, value] of Object.entries(server.env || {})) {
      args.push("-c", prefix + "env." + key + "=" + JSON.stringify(value));
    }
  }
  for (const image of job.images || []) args.push("--image", image);
  args.push("--");
  if (resumeId) args.push(resumeId);
  args.push("-");
  return args;
}

/**
 * Verify that a child process and any dedicated POSIX group have exited.
 * Never falsely claims success if the process still responds to liveness checks.
 */
export async function killProcessTreeVerified(
  child,
  { env = process.env, timeoutMs = 4000, pollIntervalMs = 50, platform = process.platform, isExited = ownerExited } = {}
) {
  if (!child) return { confirmedStopped: true, pid: undefined, exitCode: null, signalCode: null };
  const pid = child.pid;
  // Only signal groups created here. In particular never target a shared
  // terminal group, a restored PID or an injected launcher by assumption.
  const group = platform!=="win32" && ownsProcessGroup(child);
  const alreadyGone = () => {
    if(group) {
      try {process.kill(-pid,0);return false;}
      catch(e) {return e.code==="ESRCH";}
    }
    return (
    (child.exitCode !== null && child.exitCode !== undefined) ||
    (child.signalCode !== null && child.signalCode !== undefined) ||
    (Number.isSafeInteger(pid) && pid > 0 && isExited(pid)));
  };

  if (!pid || alreadyGone()) {
    return { confirmedStopped: true, pid, exitCode: child.exitCode ?? null, signalCode: child.signalCode ?? null };
  }

  let killError;
  if (platform === "win32") {
    const tool = path.join(env.SystemRoot || process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
    await new Promise((resolve) => {
      try {
        let killerEnv = env;
        try {
          killerEnv = childEnvironment("antigravity", env);
        } catch {
          killerEnv = env;
        }
        const killer = spawn(tool, ["/pid", String(pid), "/t", "/f"], {
          shell: false,
          windowsHide: true,
          stdio: "ignore",
          env: killerEnv,
        });
        killer.once("error", (err) => {
          killError = err.message;
          try { child.kill(); } catch {}
          resolve();
        });
        killer.once("close", (code) => {
          if (code && !alreadyGone()) {
            try { child.kill(); } catch {}
          }
          resolve();
        });
      } catch (err) {
        killError = err.message;
        try { child.kill(); } catch {}
        resolve();
      }
    });
  } else {
    try {
      if(group) process.kill(-pid,"SIGKILL");
      else child.kill("SIGKILL");
    } catch (err) {
      killError = err.message;
    }
  }

  const deadline = Date.now() + Math.max(100, timeoutMs);
  while (Date.now() < deadline) {
    if (alreadyGone()) {
      return {
        confirmedStopped: true,
        pid,
        exitCode: child.exitCode ?? null,
        signalCode: child.signalCode ?? null,
      };
    }
    await delay(Math.min(pollIntervalMs, Math.max(10, deadline - Date.now())));
  }

  const confirmedStopped = alreadyGone();
  return {
    confirmedStopped,
    pid,
    exitCode: child.exitCode ?? null,
    signalCode: child.signalCode ?? null,
    ...(confirmedStopped ? {} : { error: killError || `Process ${pid} still alive after ${timeoutMs}ms` }),
  };
}

/**
 * Unified Codex execution runner:
 * - Launches Codex via argv array (`shell: false`), sends prompt over stdin, closes stdin
 * - Streams NDJSON events, persists optional local NDJSON log file
 * - Supports explicit timeout + verified cancellation
 * - Captures explicit threadId, exitCode, tokenUsage, executedTests, and final response
 */
export async function runCodexExec(job, prompt, ctx) {
  const round = job.whipCount ?? 0;
  const outFile = path.join(ctx.dir, "tmp", safeId(job.jobId) + ".w" + round + ".last.txt");
  const args = buildCodexExecArgs(job, ctx.cap, outFile, ctx);
  const externalSignal = ctx.signal;
  externalSignal?.throwIfAborted?.();
  await fs.mkdir(path.dirname(outFile), { recursive: true });

  const logFile = ctx.logFile || null;
  let logHandle = null;
  if (logFile) {
    await fs.mkdir(path.dirname(logFile), { recursive: true });
    logHandle = await fs.open(logFile, "a", 0o600);
  }

  const internalAbort = new AbortController();
  let timedOut = false;
  let cancelled = false;
  let cancelConfirmed = true;
  let timeoutTimer = null;

  const onExternalAbort = () => {
    cancelled = true;
    internalAbort.abort(externalSignal.reason || new Error("Aborted"));
  };
  externalSignal?.addEventListener?.("abort", onExternalAbort, { once: true });
  if (externalSignal?.aborted) onExternalAbort();

  if (typeof ctx.timeoutMs === "number" && ctx.timeoutMs > 0) {
    const remaining = ctx.deadlineAt ? Math.min(ctx.timeoutMs, Date.parse(ctx.deadlineAt) - Date.now()) : ctx.timeoutMs;
    timeoutTimer = setTimeout(() => {
      timedOut = true;
      internalAbort.abort(new Error(`Codex turn timed out after ${ctx.timeoutMs}ms`));
    }, Math.max(1, remaining));
    if (!(remaining > 0)) {
      timedOut = true;
      internalAbort.abort(new Error("Codex execution deadline elapsed before launch"));
    }
    timeoutTimer.unref?.();
  }

  let child;
  try {
    internalAbort.signal.throwIfAborted();
    child = await (ctx.launch || launch)(ctx.cap, args, {
      cwd: job.executionCwd || job.cwd,
      env: ctx.env,
      caller: ctx.caller || "antigravity",
      ownGroup:true,
    });
  } catch (error) {
    clearTimeout(timeoutTimer);
    externalSignal?.removeEventListener?.("abort", onExternalAbort);
    await logHandle?.close().catch(() => {});
    if (timedOut || cancelled) throw Object.assign(new Error(error.message), { timedOut, cancelled, cancelConfirmed: true });
    throw error;
  }
  const closePromise = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, sig) => resolve({ code, sig }));
  });
  closePromise.catch(() => {});

  let killPromise = null;
  const triggerKill = () => {
    if (!killPromise) {
      if (ctx.killTreeVerified) {
        killPromise = Promise.resolve().then(() => ctx.killTreeVerified(child, ctx));
      } else if (child.pid) {
        killPromise = killProcessTreeVerified(child, {
          env: ctx.env,
          timeoutMs: ctx.cancelVerifyTimeoutMs ?? 4000,
          platform: ctx.platform ?? process.platform,
        });
      } else {
        // Virtual/in-memory mock child without a real OS PID
        killTree(child);
        killPromise = Promise.resolve({ confirmedStopped: true, pid: undefined, exitCode: child.exitCode ?? null, signalCode: child.signalCode ?? null });
      }
      killPromise = killPromise.catch(() => ({ confirmedStopped: false, pid: child.pid }));
    }
    return killPromise;
  };

  let stderr = "";
  let complete = false;
  let response = "";
  let failure;
  const expected = validateResumeSessionId(job.threadId || job.codexSessionId || job.resumeSessionId);
  let threadId = job.source === "gemini-web" ? undefined : expected;
  let tokenUsage;
  let codexInputTokens;
  let eventCount = 0;
  let exitCode = null;
  const executedTests = [];

  child.stderr.setEncoding("utf8").on("data", (s) => {
    stderr = (stderr + s).slice(-8000);
  });

  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  // readline starts consuming stdout immediately. Subscribe before onSpawn
  // awaits the ownership lock, or a fast CLI can lose its thread.started.
  const events = lines[Symbol.asyncIterator]();
  // A live process can retain either pipe indefinitely after an unconfirmed
  // interrupt. Stop waiting on IO and report that the lock must be retained.
  const interrupted = new Promise(resolve => {
    const stop = () => { lines.close(); void triggerKill().then(resolve); };
    if (internalAbort.signal.aborted) stop();
    else internalAbort.signal.addEventListener("abort", stop, { once: true });
  });
  const completed = new Set();
  const writeLogLine = async (rawLine) => {
    if (!logHandle) return;
    try {
      await logHandle.write(rawLine + "\n");
    } catch {
      /* Local log file write is best-effort once started. */
    }
  };

  try {
    child.stdin.on?.("error", () => {});
    // Register ownership before the first byte of the prompt. Failures here
    // take the normal verified-cancellation path, with all listeners installed.
    await ctx.onSpawn?.(child.pid, child);
    if (!internalAbort.signal.aborted) child.stdin.end(prompt);
    for await (const line of events) {
      if (internalAbort.signal.aborted) break;
      if (!line.trim()) continue;
      await writeLogLine(line);
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        throw new Error("Invalid exec JSON event");
      }
      if (row.type === "thread.started") {
        const nextThread = validateResumeSessionId(row.thread_id);
        const boundThread = expected || threadId;
        if (job.source === "gemini-web" && (!nextThread || (boundThread && nextThread !== boundThread))) {
          throw new Error("Codex 对话 ID 与指定对话不一致，已停止执行");
        }
        if (nextThread) {
          threadId = nextThread;
          await ctx.onThread?.(nextThread);
        }
      }
      if (row.type === "turn.completed") {
        complete = true;
        try {
          const rawUsage = row.usage || row.token_usage;
          codexInputTokens = reportedInputTokens(rawUsage);
          const parsedUsage = normalizeTokenUsage(rawUsage, {
            model: job.model,
            source: "exec",
            updatedAt: new Date().toISOString(),
          });
          if (parsedUsage) {
            tokenUsage = parsedUsage;
            ctx.onUsage?.(parsedUsage);
          }
        } catch {
          /* Malformed telemetry does not invalidate a completed turn. */
        }
      }
      if (row.type === "turn.failed" || row.type === "error") {
        failure = row.error?.message || row.message || row.type;
      }
      const item = row.item;
      if (item?.type === "agent_message" && row.type === "item.completed") {
        response = item.text || "";
      }
      if (item || failure) {
        eventCount++;
        const kind = failure ? "error" : eventType(item);
        const text = failure || item.command || item.text || JSON.stringify(item);
        if (kind === "cmd" && typeof text === "string" && TEST_CMD_RE.test(text) && executedTests.length < 50) {
          executedTests.push(text.slice(0, 300));
        }
        const progress = row.type === "item.completed" && (kind === "cmd" || kind === "patch") &&
          !!item?.id && !completed.has(item.id);
        if (progress) completed.add(item.id);
        ctx.onEvent?.(kind, text, progress);
      }
    }

    if (internalAbort.signal.aborted) {
      const verify = await triggerKill();
      cancelConfirmed = verify.confirmedStopped;
      if (cancelConfirmed) {
        const closed = await Promise.race([
          closePromise,
          delay(500).then(() => ({ code: verify.exitCode, sig: verify.signalCode })),
        ]);
        exitCode = closed.code ?? verify.exitCode ?? null;
      }
      const err = new Error(
        timedOut
          ? `Codex turn timed out after ${ctx.timeoutMs}ms`
          : (internalAbort.signal.reason?.message || "Codex turn cancelled")
      );
      err.timedOut = timedOut;
      err.cancelled = cancelled;
      err.cancelConfirmed = cancelConfirmed;
      err.exitCode = exitCode;
      err.threadId = threadId;
      err.childPid = child.pid;
      throw err;
    }

    const closed = await Promise.race([closePromise, interrupted]);
    exitCode = closed.code ?? null;

    if (internalAbort.signal.aborted) {
      const verify = await triggerKill();
      cancelConfirmed = verify.confirmedStopped;
      const err = new Error(
        timedOut
          ? `Codex turn timed out after ${ctx.timeoutMs}ms`
          : (internalAbort.signal.reason?.message || "Codex turn cancelled")
      );
      err.timedOut = timedOut;
      err.cancelled = cancelled;
      err.cancelConfirmed = cancelConfirmed;
      err.exitCode = exitCode;
      err.threadId = threadId;
      err.childPid = child.pid;
      throw err;
    }

    if (exitCode !== 0 || !complete || failure) {
      const err = new Error(failure || stderr.trim() || "Incomplete exec turn (exit " + exitCode + ")");
      err.exitCode = exitCode;
      err.threadId = threadId;
      err.executedTests = executedTests;
      err.eventCount = eventCount;
      err.logFile = logFile || undefined;
      throw err;
    }

    if (job.source === "gemini-web" && !threadId) throw new Error("Codex 未确认实际对话 ID，无法核对执行结果");
    try {
      const handle = await fs.open(outFile);
      try {
        const buf = Buffer.alloc(LIMITS.maxStoredResponseChars * 4);
        const { bytesRead } = await handle.read(buf);
        response = buf.toString("utf8", 0, bytesRead) || response;
      } finally {
        await handle.close();
      }
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }

    return {
      response: (response || "").slice(0, LIMITS.maxStoredResponseChars),
      threadId,
      exitCode,
      timedOut: false,
      cancelled: false,
      cancelConfirmed: true,
      executedTests,
      tokenUsage,
      codexInputTokens,
      eventCount,
      logFile: logFile || undefined,
    };
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null && !(await triggerKill()).confirmedStopped) {
      error.cancelConfirmed = false;
      error.childPid = child.pid;
    }
    throw error;
  } finally {
    clearTimeout(timeoutTimer);
    externalSignal?.removeEventListener?.("abort", onExternalAbort);
    lines.close();
    if (ctx.isolatedCopy && cancelConfirmed && (child.exitCode !== null || child.signalCode !== null))
      await fs.unlink(outFile).catch(() => {});
    if (logHandle) await logHandle.close().catch(() => {});
    if (child.exitCode === null && child.signalCode === null) {
      const verify = await triggerKill();
      cancelConfirmed = verify.confirmedStopped;
      if (verify.confirmedStopped) {
        await Promise.race([closePromise.catch(() => {}), delay(500)]);
      }
    } else {
      await Promise.race([closePromise.catch(() => {}), delay(500)]);
    }
  }
}
