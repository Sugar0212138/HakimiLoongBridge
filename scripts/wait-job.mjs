import { watch } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { BoardStore, resolveSession } from "../src/backend/board-store.mjs";
import { dataDirectory, isMain, readJSON, safeId, signalFile, signalFor } from "../src/backend/storage.mjs";
import { JobSignalSchema } from "../src/shared/schemas.mjs";

function integer(value, name) {
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value))) throw new Error("Invalid " + name);
  return Number(value);
}
export function waitOptions(argv) {
  const names = ["data-dir","job","jobs","whip","whip-count","mode","session","session-id","board-session","board-since","timeout","timeout-seconds"];
  const { values: v } = parseArgs({ args: argv, options: Object.fromEntries(names.map(n => [n, { type: "string" }])) });
  if (Boolean(v.job) === Boolean(v.jobs)) throw new Error("Specify --job or --jobs");
  const mode = v.mode ?? "any";
  if (!["any","all"].includes(mode)) throw new Error("Invalid --mode");
  const raw = v.job ? [v.job] : v.jobs.startsWith("[") ? JSON.parse(v.jobs) : v.jobs.split(",");
  if (!Array.isArray(raw) || !raw.length) throw new Error("Empty job list");
  const jobs = raw.map(item => {
    if (typeof item === "object" && item) return { jobId: safeId(item.jobId), whipCount: integer(item.whipCount ?? 0, "whip count") };
    const match = /^([a-zA-Z0-9_-]+)(?:(?::|\.w)(\d+))?$/.exec(String(item));
    if (!match) throw new Error("Invalid job selector");
    return { jobId: safeId(match[1]), whipCount: integer(match[2] ?? v["whip-count"] ?? v.whip ?? 0, "whip count") };
  });
  const id = v.session ?? v["session-id"] ?? v["board-session"];
  if (v["board-since"] !== undefined && !id) throw new Error("--board-since requires --session-id");
  return { jobs, mode, single: !!v.job, dir: dataDirectory(argv), sessionId: id === undefined ? undefined : resolveSession(id),
    boardSince: integer(v["board-since"] ?? 0, "board cursor"), timeout: integer(v["timeout-seconds"] ?? v.timeout ?? 600, "timeout") };
}
// Keep just the selected terminal rows. Rescanning idle stores should not
// deserialize all historical job logs every five seconds.
async function terminalRows(opts, filename, cache) {
  const file = path.join(opts.dir, filename);
  const stat = await fs.stat(file, { bigint: true }).catch(e => { if (e.code !== "ENOENT") throw e; });
  if (!stat) return [];
  const key = [stat.ino, stat.mtimeNs, stat.size].join("-");
  if (cache.get(file)?.key === key) return cache.get(file).rows;
  const data = await readJSON(file, []);
  const rows = [];
  for (const job of (Array.isArray(data) ? data : data.jobs)) {
    if (!opts.jobs.some(t => t.jobId === job.jobId)) continue;
    if (filename === "jobs.json") {
      if (job.status !== "running") rows.push(signalFor(job));
    } else if (["succeeded","failed","cancelled","interrupted"].includes(job.status)) {
      rows.push(signalFor({ ...job, whipCount:0, driver:"exec", finishedAt:job.finishedAt || job.updatedAt,
        status:job.status === "succeeded" ? "completed" : job.status === "cancelled" ? "aborted" : "failed" }));
    }
  }
  cache.set(file, {key, rows});
  return rows;
}
export async function scan(opts, cache = new Map()) {
  let local, service;
  const completed = [], pending = [];
  for (const target of opts.jobs) {
    let signal = await readJSON(signalFile(opts.dir, target.jobId, target.whipCount), null);
    if (!signal) {
      local ??= await terminalRows(opts, "jobs.json", cache);
      const match = j => j.jobId === target.jobId && j.whipCount === target.whipCount;
      signal = local.find(match);
      if (!signal && target.whipCount === 0) {
        service ??= await terminalRows(opts, "service-jobs.json", cache);
        signal = service.find(match);
      }
    }
    if (signal) {
      signal = JobSignalSchema.parse(signal);
      if (signal.jobId !== target.jobId || signal.whipCount !== target.whipCount ||
        (opts.sessionId && signal.sessionId !== opts.sessionId)) throw new Error("Signal does not match job/session");
      completed.push(signal);
    } else pending.push(target);
  }
  if (completed.length && (opts.mode === "any" || !pending.length)) return opts.single
    ? { trigger: "job_done", signal: completed[0] } : { trigger: "jobs_done", mode: opts.mode, completed, pending };
  if (opts.sessionId) {
    const board = await new BoardStore(opts.dir).read(opts.sessionId, { since_seq: opts.boardSince });
    const lastMessage = board.messages.findLast(m => m.to === "overseer" || ["blocker","question","critique"].includes(m.type));
    if (lastMessage) return { trigger: "board_alert", sessionId: opts.sessionId, seq: board.seq, gap: board.gap, lastMessage };
  }
}
export async function waitJob(opts) {
  const directory = path.join(opts.dir, "signals");
  await fs.mkdir(directory, { recursive: true });
  let wake, dirty = true;
  const notify = () => { dirty = true; wake?.(); };
  const watcher = watch(directory, notify);
  watcher.on("error", () => { watcher.close(); notify(); });
  const stop = Date.now() + opts.timeout * 1000;
  const cache = new Map();
  try {
    for (;;) {
      dirty = false;
      const result = await scan(opts, cache);
      if (result) return result;
      const remaining = stop - Date.now();
      if (remaining <= 0) return null;
      if (!dirty) {
        let timer;
        try { await new Promise(resolve => { wake = resolve; timer = setTimeout(resolve, Math.min(5000, remaining)); }); }
        finally { clearTimeout(timer); wake = undefined; }
      }
    }
  } finally { watcher.close(); }
}
if (isMain(import.meta.url)) {
  try {
    const result = await waitJob(waitOptions(process.argv.slice(2)));
    if (result) console.log(JSON.stringify(result));
    else process.exitCode = 2;
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}

