import path from "node:path";
import { randomUUID } from "node:crypto";
import { ThreadLeaseSchema } from "../shared/schemas.mjs";
import { atomicJSON, now, ownerExited, readJSON, withLock } from "./storage.mjs";

function isLeaseAlive(lease, nowMs = Date.now(), isExited = ownerExited) {
  if (!lease || typeof lease.threadId !== "string") return false;
  if (lease.pendingUntil) {
    const deadline = Date.parse(lease.pendingUntil);
    if (Number.isFinite(deadline) && nowMs > deadline) return false;
  }
  if (isExited(lease.ownerPid)) return false;
  return true;
}

export function formatLeaseConflict(existing) {
  const who = existing.kind === "terminal_tui" ? "独立终端 Codex TUI" : "后台桥接任务";
  const extra = existing.label ? ` (${existing.label})` : existing.jobId ? ` (${existing.jobId.slice(0, 8)})` : "";
  return `Codex 对话 ${existing.threadId} 正被${who}${extra} [PID ${existing.ownerPid}] 占用，同一对话同时只能由一个实例执行。请等待完成或关闭原终端后再试。`;
}

/**
 * Cross-process single-occupant mutex registry for Codex threads (${DATA_DIR}/thread-leases.json).
 * Ensures a Codex conversation thread can never be occupied simultaneously by two bridge turns
 * or by a bridge turn and an interactive standalone terminal.
 */
export class ThreadLeaseStore {
  constructor(dataDir, { isExited = ownerExited } = {}) {
    this.dir = path.resolve(dataDir);
    this.file = path.join(this.dir, "thread-leases.json");
    this.isExited = isExited;
  }

  async readRaw() {
    const data = await readJSON(this.file, []);
    if (!Array.isArray(data)) return [];
    const valid = [];
    for (const row of data) {
      const parsed = ThreadLeaseSchema.safeParse(row);
      if (parsed.success) valid.push(parsed.data);
    }
    return valid;
  }

  async listActive({ prune = false } = {}) {
    const nowMs = Date.now();
    if (!prune) {
      const rows = await this.readRaw();
      return rows.filter((l) => isLeaseAlive(l, nowMs, this.isExited));
    }
    return withLock(this.file, async () => {
      const rows = await this.readRaw();
      const alive = rows.filter((l) => isLeaseAlive(l, nowMs, this.isExited));
      if (alive.length !== rows.length) await atomicJSON(this.file, alive);
      return alive;
    });
  }

  async findConflict(threadId, { excludeJobId, excludeLeaseId } = {}) {
    if (!threadId) return null;
    const active = await this.listActive();
    return (
      active.find(
        (l) =>
          l.threadId === threadId &&
          (!excludeJobId || l.jobId !== excludeJobId) &&
          (!excludeLeaseId || l.leaseId !== excludeLeaseId)
      ) || null
    );
  }

  async acquire({
    threadId,
    kind,
    ownerPid = process.pid,
    ownerInstanceId,
    jobId,
    cwd,
    label,
    leaseId = randomUUID(),
    pendingTtlMs,
    excludeJobId,
  }) {
    if (!threadId) throw new Error("threadId is required to acquire a thread lease");
    return withLock(this.file, async () => {
      const nowMs = Date.now();
      const rows = (await this.readRaw()).filter((l) => isLeaseAlive(l, nowMs, this.isExited));
      const conflict = rows.find(
        (l) =>
          l.threadId === threadId &&
          l.leaseId !== leaseId &&
          (!excludeJobId || l.jobId !== excludeJobId)
      );
      if (conflict) throw new Error(formatLeaseConflict(conflict));

      const filtered = rows.filter((l) => l.leaseId !== leaseId && !(excludeJobId && l.jobId === excludeJobId && l.threadId === threadId));
      const next = ThreadLeaseSchema.parse({
        leaseId,
        threadId,
        kind,
        ownerPid,
        ...(ownerInstanceId && { ownerInstanceId }),
        ...(jobId && { jobId }),
        ...(cwd && { cwd }),
        ...(label && { label: String(label).slice(0, 120) }),
        acquiredAt: now(),
        ...(pendingTtlMs ? { pendingUntil: new Date(nowMs + pendingTtlMs).toISOString() } : {}),
      });
      filtered.push(next);
      await atomicJSON(this.file, filtered);
      return next;
    });
  }

  /**
   * Adopt a pre-reserved pending terminal lease once watch-terminal.mjs is running,
   * replacing ownerPid with the watcher's live PID and clearing pendingUntil.
   */
  async claim({ threadId, leaseId, kind = "terminal_tui", ownerPid = process.pid, cwd, label }) {
    if (!threadId) throw new Error("threadId is required to claim a thread lease");
    return withLock(this.file, async () => {
      const nowMs = Date.now();
      const rows = (await this.readRaw()).filter((l) => isLeaseAlive(l, nowMs, this.isExited));
      const conflict = rows.find((l) => l.threadId === threadId && (!leaseId || l.leaseId !== leaseId));
      if (conflict) throw new Error(formatLeaseConflict(conflict));

      const id = leaseId || randomUUID();
      const filtered = rows.filter((l) => l.leaseId !== id && l.threadId !== threadId);
      const next = ThreadLeaseSchema.parse({
        leaseId: id,
        threadId,
        kind,
        ownerPid,
        ...(cwd && { cwd }),
        ...(label && { label: String(label).slice(0, 120) }),
        acquiredAt: now(),
      });
      filtered.push(next);
      await atomicJSON(this.file, filtered);
      return next;
    });
  }

  async release({ threadId, leaseId, jobId, ownerPid } = {}) {
    return withLock(this.file, async () => {
      const nowMs = Date.now();
      const rows = (await this.readRaw()).filter((l) => isLeaseAlive(l, nowMs, this.isExited));
      const kept = rows.filter((l) => {
        if (leaseId && l.leaseId === leaseId) return false;
        if (!leaseId && jobId && l.jobId === jobId && (!threadId || l.threadId === threadId)) return false;
        if (!leaseId && !jobId && threadId && l.threadId === threadId && (!ownerPid || l.ownerPid === ownerPid)) return false;
        return true;
      });
      if (kept.length !== rows.length) await atomicJSON(this.file, kept);
      return rows.length - kept.length;
    });
  }
}
