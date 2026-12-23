import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { ownerExited, readJSON } from "./storage.mjs";
import { LongTaskSchema } from "../shared/schemas.mjs";

const active = j => j.status === "running" || j.status === "queued" || j.status === "awaiting_approval";
const pick = (j, service) => ({
  jobId: j.jobId, round: j.whipCount || 0, projectId: j.projectId, source: j.source || "local",
  status: j.status, service, longTask: j.longTask, finishedAt: j.finishedAt,
  lastEventAt: j.logStatus?.lastEventAt || j.events?.at(-1)?.ts,
  needsHumanAction: !!j.needsHumanAction || j.cancelConfirmed === false,
  pid: service ? j.childPid : j.ownerPid, worker: service ? j.workerPid : undefined,
});

// Both the tray and renderer use this projection. Keep neither full service logs
// nor prompts in the desktop cache. Sampling never starts a worker or a model.
export function createLongTaskMonitor(dir, { clock = Date.now, isExited = ownerExited, onReminder } = {}) {
  const file = path.join(dir, "service-jobs.json");
  const seen = new Map();
  let version, cache = [], reading;
  async function serviceTasks() {
    try {
      const stat = await fs.stat(file, { bigint: true });
      const key = [stat.ino, stat.mtimeNs, stat.size].join("-");
      if (key !== version) {
        const data = await readJSON(file, { jobs: [] });
        const rows = Array.isArray(data) ? data : data.jobs;
        cache = rows.filter(j => j.longTask && LongTaskSchema.safeParse(j.longTask).success).map(j => pick(j, true));
        version = key;
      }
      return cache;
    } catch (e) {
      if (e.code === "ENOENT") { version = undefined; cache = []; }
      return cache.map(j => ({ ...j, needsHumanAction: true }));
    }
  }
  async function remind(id, job) {
    const folder = path.join(dir, "long-task-notices");
    await fs.mkdir(folder, { recursive: true });
    const key = createHash("sha256").update(id).digest("hex");
    try {
      await fs.writeFile(path.join(folder, key), String(clock()), { flag: "wx", mode: 0o600 });
    } catch (e) {
      if (e.code === "EEXIST") return;
      throw e;
    }
    await onReminder(job);
  }
  return async function read(local = []) {
    reading ??= serviceTasks().finally(() => { reading = null; });
    const jobs = [...await reading, ...local.filter(j => j.longTask).map(j => pick(j, false))];
    const rows = jobs.filter(active).concat(jobs.filter(j => !active(j))
      .sort((a,b) => String(b.finishedAt).localeCompare(String(a.finishedAt))).slice(0, 12));
    const keys = new Set();
    const now = clock();
    const output = [];
    for (const { pid, worker, ...job } of rows) {
      const { startedAt, remindAt } = job.longTask;
      const id = JSON.stringify([job.projectId, job.jobId, job.round, startedAt]);
      keys.add(id);
      let observation = seen.get(id);
      if (job.status === "running" && startedAt) {
        const identity = [worker,pid].join("/");
        if (!observation || observation.identity !== identity || observation.next <= now) {
          const interval = Math.min((observation?.interval || 15_000) * 2, 300_000);
          const alive = !!pid && !isExited(pid) && (!worker || !isExited(worker));
          observation = { ...observation, identity, interval, next:now + interval, alive,
            lastAliveAt:alive ? new Date(now).toISOString() : observation?.lastAliveAt };
          seen.set(id, observation);
        }
        job.overdue = Date.parse(remindAt) <= now;
        if (!observation.alive) job.needsHumanAction = true;
        if (job.overdue && !job.needsHumanAction && onReminder && !observation.reminded) {
          observation.reminded = true;
          await remind(id, job).catch(() => { observation.reminded = false; });
        }
      }
      if (observation?.lastAliveAt) job.lastAliveAt = observation.lastAliveAt;
      output.push(job);
    }
    for (const id of seen.keys()) if (!keys.has(id)) seen.delete(id);
    return output;
  };
}
