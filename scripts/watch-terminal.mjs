import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { buildNewSessionArgs, buildResumeArgs, cleanTerminalEnv, TerminalSpecSchema } from "../src/backend/terminal-launcher.mjs";
import { isMain, ownerExited, Storage } from "../src/backend/storage.mjs";
import { ThreadLeaseStore } from "../src/backend/thread-leases.mjs";

const kindColor = { cmd: 36, patch: 32, tool: 35, search: 34, reasoning: 2, sandbox: 33, error: 31, system: 2 };
const plainText = value => String(value ?? "").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");

function duration(ms) {
  const seconds = Number.isFinite(ms) ? Math.max(0, ms) / 1000 : 0;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${(seconds % 60).toFixed(1).padStart(4, "0")}`;
}

export async function watchTerminal(spec, {
  input = process.stdin, output = process.stdout, error = process.stderr,
  env = process.env, spawnImpl = spawnSync, pollMs = 350,
} = {}) {
  const useTTY = Boolean(input.isTTY && output.isTTY);
  const paint = (text, color) => output.isTTY ? `\x1b[${color}m${text}\x1b[0m` : text;
  const clearTicker = () => { if (output.isTTY) output.write("\r\x1b[K"); };
  const print = (value, color = 0) => {
    clearTicker();
    output.write(paint(plainText(value), color) + "\n");
  };
  const pause = async () => {
    if (!useTTY) return;
    print("\n按 Enter 键关闭窗口。", 2);
    const reader = createInterface({ input });
    reader.once("line", () => reader.close());
    await once(reader, "close");
  };
  const fail = async (message, code = 1) => {
    clearTicker();
    error.write(`Codex Bridge: ${plainText(message)}\n`);
    await pause();
    return code;
  };
  const store = new Storage(spec.dataDir);
  const leases = new ThreadLeaseStore(spec.dataDir);

  async function runNewSession(cwd, sandbox) {
    if (!useTTY) return fail("codex interactive mode requires terminal input and output (TTY).");
    if (!spec.codex) return fail(spec.resumeError || "codex CLI is unavailable. Check bridge_health.");
    const { command, prefixArgs, flags } = spec.codex;
    const args = buildNewSessionArgs({ cwd, sandbox }, flags);
    print("\n正在该目录启动全新 Codex CLI…", "1;36");
    const result = spawnImpl(command, [...prefixArgs, ...args], {
      cwd, stdio: "inherit", shell: false, env: cleanTerminalEnv(env),
    });
    if (result.error) return fail(result.error.message);
    if (result.signal) return fail(`Codex CLI stopped by ${result.signal}.`, result.signal === "SIGINT" ? 130 : 1);
    if (result.status !== 0) return fail(`Codex CLI exited with code ${result.status}.`, result.status ?? 1);
    return 0;
  }

  async function resume(threadId, cwd, sandbox) {
    if (!useTTY) return fail("codex resume requires terminal input and output (TTY).");
    if (!spec.codex) return fail(spec.resumeError || "codex resume is unavailable. Check bridge_health.");
    // Recheck the whole store because a whip or another job may have acquired
    // the thread while this window was displaying the previous round.
    if ((await store.jobs()).some(job => job.threadId === threadId && job.status === "running")) {
      return fail("This thread has a running bridge turn. Open the terminal again after it finishes.");
    }
    let claimed;
    try {
      claimed = await leases.claim({
        threadId,
        leaseId: spec.leaseId || undefined,
        kind: "terminal_tui",
        ownerPid: process.pid,
        cwd,
        label: spec.title,
      });
    } catch (err) {
      return fail(err.message);
    }
    const { command, prefixArgs, flags } = spec.codex;
    const args = buildResumeArgs({ threadId, cwd, sandbox }, flags);
    print("\n正在打开 Codex CLI…（已锁定该对话，防止其他窗口重复占用）", "1;36");
    try {
      const result = spawnImpl(command, [...prefixArgs, ...args], {
        cwd, stdio: "inherit", shell: false, env: cleanTerminalEnv(env),
      });
      if (result.error) return await fail(result.error.message);
      if (result.signal) return await fail(`Codex CLI stopped by ${result.signal}.`, result.signal === "SIGINT" ? 130 : 1);
      if (result.status !== 0) return await fail(`Codex CLI exited with code ${result.status}.`, result.status ?? 1);
      return 0;
    } finally {
      await leases.release({ threadId, leaseId: claimed.leaseId }).catch(() => {});
    }
  }

  try {
    if (output.isTTY) output.write(`\x1b]0;Codex Bridge · ${plainText(spec.title).replace(/[\n\t]/g, " ")}\x07`);
    print("Codex Bridge Standalone Terminal", 1);
    print(`任务 ${spec.title}\n目录 ${spec.cwd}`, 2);
    if (spec.mode === "tui-only" && !useTTY) return await fail("codex resume requires terminal input and output (TTY).");
    if (!spec.jobId) {
      if (spec.newSession) return await runNewSession(spec.cwd, spec.sandbox);
      return await resume(spec.threadId, spec.cwd, spec.sandbox);
    }

    let printedTotal = 0;
    let startedAt;
    for (;;) {
      const job = (await store.jobs()).find(row => row.jobId === spec.jobId);
      if (!job) return await fail(`Job ${spec.jobId} is no longer available.`);
      if (job.whipCount !== spec.whipCount) return await fail(`Job ${spec.jobId} has moved to another round.`);
      startedAt ??= Date.parse(job.prompts?.findLast(prompt => prompt.whipCount === spec.whipCount)?.ts || job.startedAt);
      if (spec.mode !== "tui-only") {
        const events = job.events || [];
        const total = Math.max(events.length, job.eventCount || 0);
        const unseen = total - printedTotal;
        if (unseen > 0) {
          for (const event of events.slice(-unseen)) {
            print(`[+${duration(Date.parse(event.ts) - startedAt)}] ${event.type.padEnd(9)} ${event.text}`, kindColor[event.type]);
          }
          printedTotal = total;
        }
      }
      if (job.status !== "running") {
        const elapsed = duration(Date.parse(job.finishedAt || job.updatedAt) - startedAt);
        print(`\n任务结束 ${job.status.toUpperCase()} (${elapsed})`, job.status === "completed" ? 32 : 31);
        if (job.critiqueExcerpt && spec.mode !== "tui-only") print(`\n## Plan Critique & Risks\n${job.critiqueExcerpt}`, 33);
        if (job.lastResponse && spec.mode !== "tui-only") print(`\n## Codex Reply\n${job.lastResponse}`);
        if (job.error) print(`\nError: ${job.error}`, 31);
        if (spec.mode !== "log-only") {
          if (!job.threadId) return await fail("This job has no resumable thread.");
          return await resume(job.threadId, job.executionCwd || job.cwd || spec.cwd, job.sandbox || spec.sandbox);
        }
        await pause();
        return 0;
      }
      if (ownerExited(job.ownerPid)) return await fail("The bridge process exited before this round was committed.");
      if (output.isTTY) {
        clearTicker();
        output.write(paint(`正在运行 ${duration(Date.now() - startedAt)}  Ctrl+C 关闭此窗口`, 34));
      }
      await delay(pollMs);
    }
  } catch (err) {
    return fail(err.message);
  }
}

if (isMain(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { spec: { type: "string" } } });
    if (!values.spec) throw new Error("Usage: node scripts/watch-terminal.mjs --spec <file>");
    const raw = await fs.readFile(values.spec, "utf8");
    await fs.unlink(values.spec);
    process.exitCode = await watchTerminal(TerminalSpecSchema.parse(JSON.parse(raw)));
  } catch (err) {
    console.error("Codex Bridge: " + plainText(err.message));
    process.exitCode = 1;
  }
}
