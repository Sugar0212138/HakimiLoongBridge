import fs from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { LIMITS, normalizeTokenUsage } from "../shared/schemas.mjs";
import { launch, killTree } from "./capabilities.mjs";
import { safeId } from "./storage.mjs";

export function windowsSandbox(env = process.env) {
  const value = env.CODEX_WINDOWS_SANDBOX || "unelevated";
  if (!["unelevated","elevated","disabled"].includes(value)) throw new Error("Invalid CODEX_WINDOWS_SANDBOX");
  return value;
}
export function eventType(item) {
  const name = (item.type || "").toLowerCase();
  if (/command|exec/.test(name)) return "cmd";
  if (/file.change|filechange|patch/.test(name)) return "patch";
  if (name.includes("search")) return "search";
  if (name.includes("reasoning")) return "reasoning";
  if (name.includes("tool")) return "tool";
  return "system";
}
export function execArgs(job, cap, file, { platform = process.platform, env = process.env, mcpServers = {} } = {}) {
  const sub = job.threadId ? "exec resume" : "exec";
  const has = flag => cap.flags[sub + " " + flag];
  if (!cap.found || !["--json","-o","--sandbox","--cd","--config"].every(has))
    throw new Error(sub + " cannot enforce the required sandbox, approval, cwd and JSON output options");
  const args = [...sub.split(" "), "--json", "-o", file, "--sandbox", job.sandbox, "--cd", job.executionCwd || job.cwd,
    "-c", 'approval_policy="never"', "-c", "model_reasoning_effort=" + JSON.stringify(job.reasoningEffort)];
  if (platform === "win32") args.push("-c", "windows.sandbox=" + JSON.stringify(windowsSandbox(env)));
  if (has("--skip-git-repo-check")) args.push("--skip-git-repo-check");
  if (job.model) args.push("--model", job.model);
  if (job.developerInstructions) args.push("-c", "developer_instructions=" + JSON.stringify(job.developerInstructions));
  for (const [name, server] of Object.entries(mcpServers)) {
    const prefix = "mcp_servers." + name + ".";
    args.push("-c", prefix + "command=" + JSON.stringify(server.command), "-c", prefix + "args=" + JSON.stringify(server.args));
    for (const [key, value] of Object.entries(server.env || {}))
      args.push("-c", prefix + "env." + key + "=" + JSON.stringify(value));
  }
  args.push("--");
  if (job.threadId) args.push(job.threadId);
  args.push("-");
  return args;
}
export async function runExec(job, prompt, ctx) {
  const file = path.join(ctx.dir, "tmp", safeId(job.jobId) + ".w" + job.whipCount + ".last.txt");
  await fs.mkdir(path.dirname(file), { recursive: true });
  const args = execArgs(job, ctx.cap, file, ctx);
  ctx.signal.throwIfAborted();
  const child = await (ctx.launch || launch)(ctx.cap, args, { cwd: job.executionCwd || job.cwd, env: ctx.env });
  const close = new Promise((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });
  close.catch(() => {});
  const abort = () => killTree(child);
  ctx.signal.addEventListener("abort", abort, { once: true });
  if (ctx.signal.aborted) abort();
  let stderr = "", complete = false, response = "", failure;
  child.stderr.setEncoding("utf8").on("data", s => { stderr = (stderr + s).slice(-8000); });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  try {
    child.stdin.end(prompt);
    for await (const line of lines) {
      if (!line.trim()) continue;
      let row;
      try { row = JSON.parse(line); } catch { throw new Error("Invalid exec JSON event"); }
      if (row.type === "thread.started") await ctx.onThread(row.thread_id);
      if (row.type === "turn.completed") {
        complete = true;
        let usage;
        try {
          usage = normalizeTokenUsage(row.usage || row.token_usage, { model: job.model, source: "exec", updatedAt: new Date().toISOString() });
        } catch { /* Malformed telemetry does not invalidate a completed turn. */ }
        if (usage) ctx.onUsage?.(usage);
      }
      if (row.type === "turn.failed" || row.type === "error") failure = row.error?.message || row.message || row.type;
      const item = row.item;
      if (item?.type === "agent_message" && row.type === "item.completed") response = item.text;
      if (item || failure) ctx.onEvent(failure ? "error" : eventType(item), failure || item.command || item.text || JSON.stringify(item));
    }
    const code = await close;
    ctx.signal.throwIfAborted();
    if (code !== 0 || !complete || failure) throw new Error(failure || stderr.trim() || "Incomplete exec turn (exit " + code + ")");
    try {
      const handle = await fs.open(file);
      try {
        const buf = Buffer.alloc(LIMITS.maxStoredResponseChars * 4);
        const { bytesRead } = await handle.read(buf);
        response = buf.toString("utf8", 0, bytesRead) || response;
      } finally { await handle.close(); }
    } catch (e) { if (e.code !== "ENOENT") throw e; }
    return (response || "").slice(0, LIMITS.maxStoredResponseChars);
  } finally {
    ctx.signal.removeEventListener("abort", abort);
    lines.close(); killTree(child); await close.catch(() => {});
  }
}

