import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { DEFAULT_SETTINGS, SettingsSchema, JobSignalSchema, ReverseCallRecordSchema, LIMITS } from "../shared/schemas.mjs";

export const now = () => new Date().toISOString();
export const isMain = url => process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(url);
export function dataDirectory(argv = process.argv.slice(2), env = process.env) {
  const index = argv.indexOf("--data-dir");
  if (index >= 0 && !argv[index + 1]) throw new Error("--data-dir requires a path");
  return path.resolve((index >= 0 && argv[index + 1]) || env.PLUGIN_DATA ||
    path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", "agy-codex-bridge"));
}

export async function readJSON(file, fallback) {
  try { return JSON.parse((await fs.readFile(file, "utf8")).replace(/^\uFEFF/, "")); }
  catch (e) { if (e.code === "ENOENT") return fallback; throw e; }
}

async function retrySharingViolation(operation) {
  const deadline = Date.now() + 3000;
  for (;;) {
    try { return await operation(); }
    catch (e) {
      if (process.platform !== "win32" || !["EBUSY","EACCES","EPERM"].includes(e.code) || Date.now() >= deadline) throw e;
      await delay(10 + Math.random() * 35);
    }
  }
}
export async function atomicJSON(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(tmp, JSON.stringify(value), { flag: "wx", mode: 0o600 });
    await retrySharingViolation(() => fs.rename(tmp, file));
  } finally { await fs.rm(tmp, { force: true }); }
}

export function ownerExited(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try { process.kill(pid, 0); return false; } catch (e) { return e.code === "ESRCH"; }
}

// Lamport tickets on a local filesystem. An empty ticket means its owner is
// choosing a number. Unique filenames allow concurrent recovery of dead
// owners without ever unlinking a replacement writer's lock.
export async function withLock(file, fn) {
  const dir = file + ".locks";
  await fs.mkdir(dir, { recursive: true });
  const name = process.pid + "-" + randomUUID();
  const ticket = path.join(dir, name);
  async function tickets() {
    const peers = [];
    for (const id of await fs.readdir(dir)) {
      if (id === name || !/^\d+-[\da-f-]{36}$/.test(id)) continue;
      const peer = path.join(dir, id);
      if (ownerExited(Number(id.split("-")[0]))) {
        await retrySharingViolation(() => fs.rm(peer, { force: true }));
        continue;
      }
      try { peers.push({ id, number: Number(await retrySharingViolation(() => fs.readFile(peer, "utf8"))) }); }
      catch (e) { if (e.code !== "ENOENT") throw e; }
    }
    return peers;
  }
  await fs.writeFile(ticket, "", { flag: "wx", mode: 0o600 });
  try {
    const number = (await tickets()).reduce((n, p) => Math.max(n, p.number), 0) + 1;
    await atomicJSON(ticket, number);
    const deadline = Date.now() + 30000;
    while ((await tickets()).some(p => p.number < number || (p.number === number && p.id < name))) {
      if (Date.now() > deadline) throw new Error("Timed out waiting for " + file);
      await delay(15 + Math.random() * 20);
    }
    return await fn();
  } finally { await retrySharingViolation(() => fs.rm(ticket, { force: true })); }
}

export function safeId(id) {
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,160}$/.test(id)) throw new Error("Invalid identifier");
  return id;
}
export const signalFile = (dir, id, round) => path.join(dir, "signals", safeId(id) + ".w" + round + ".json");
export function signalFor(job) {
  return JobSignalSchema.parse({ ...job, error: job.error ?? null });
}
export function findJob(jobs, id, sessionId) {
  const job = jobs.find(j => j.jobId === id && (sessionId === undefined || j.sessionId === sessionId));
  if (!job) throw new Error("Job not found for this session");
  return job;
}
export function assertThreadFree(jobs, threadId, except) {
  if (threadId && jobs.some(j => j.threadId === threadId && j.jobId !== except && j.status === "running"))
    throw new Error("Thread already has a running turn");
}
export class Storage {
  constructor(dir = dataDirectory()) { this.dir = path.resolve(dir); }
  file(name) { return path.join(this.dir, name); }
  jobs() { return readJSON(this.file("jobs.json"), []); }
  async settings() {
    return SettingsSchema.parse({ ...DEFAULT_SETTINGS, ...await readJSON(this.file("settings.json"), {}) });
  }
  updateSettings(changes) {
    const file = this.file("settings.json");
    return withLock(file, async () => {
      const settings = await this.settings();
      const next = SettingsSchema.parse({ ...settings, ...changes, revision: settings.revision + 1 });
      await atomicJSON(file, next);
      return next;
    });
  }
  mutateJobs(update) {
    const file = this.file("jobs.json");
    return withLock(file, async () => {
      const jobs = await this.jobs();
      const result = await update(jobs);
      await atomicJSON(file, jobs);
      return result;
    });
  }
  updateTurn(job, update) {
    return this.mutateJobs(jobs => {
      const current = findJob(jobs, job.jobId);
      if (current.whipCount !== job.whipCount || current.status !== "running")
        throw new Error("Turn is no longer active");
      return update(current, jobs);
    });
  }
  async finish(job, changes) {
    const signal = await this.updateTurn(job, current => {
      const stamp = now();
      const { turnTokenUsage, turnEventCount, ...jobChanges } = changes;
      Object.assign(current, jobChanges, { finishedAt: stamp, updatedAt: stamp });
      if (Array.isArray(current.turns)) {
        const turn = current.turns.find(t => t.round === current.whipCount);
        if (turn) {
          turn.status = current.status;
          turn.finishedAt = stamp;
          if (current.lastResponse !== undefined) turn.response = current.lastResponse;
          if (current.critiqueExcerpt !== undefined) turn.critiqueExcerpt = current.critiqueExcerpt;
          if (current.error !== undefined) turn.error = current.error;
          if (typeof turnEventCount === "number") turn.eventCount = turnEventCount;
          if (turnTokenUsage) turn.tokenUsage = turnTokenUsage;
        }
      }
      return signalFor(current);
    });
    await atomicJSON(signalFile(this.dir, signal.jobId, signal.whipCount), signal);
    return signal;
  }
  async recoverInterrupted() {
    for (const job of await this.jobs()) {
      if (job.status !== "running" || !ownerExited(job.ownerPid)) continue;
      const uncertain = job.sandbox !== "read-only";
      try {
        await this.finish(job, { status: "failed", ...(uncertain && { indeterminateMutation: true }),
          error: "Bridge process exited during this turn." + (uncertain ? " Inspect the working tree before retrying." : "") });
      } catch (e) { if (e.message !== "Turn is no longer active") throw e; }
    }
  }
  async ensureSignal(job) {
    const file = signalFile(this.dir, job.jobId, job.whipCount);
    if (!await readJSON(file, null)) await atomicJSON(file, signalFor(job));
  }
  async logReverse(record) {
    const file = this.file("reverse-calls.jsonl");
    await withLock(file, () => fs.appendFile(file, JSON.stringify(ReverseCallRecordSchema.parse(record)) + "\n", { mode: 0o600 }));
  }
  async reverseLogs(limit = LIMITS.maxReverseLogs) {
    const entries = [];
    let total = 0;
    try {
      const handle = await fs.open(this.file("reverse-calls.jsonl"));
      try {
        for await (const line of handle.readLines()) {
          let record;
          try { record = ReverseCallRecordSchema.parse(JSON.parse(line)); } catch { continue; }
          total++;
          entries.push(record);
          if (entries.length > limit) entries.shift();
        }
      } finally { await handle.close(); }
    } catch (e) { if (e.code !== "ENOENT") throw e; }
    return { entries: entries.reverse(), total };
  }
}

