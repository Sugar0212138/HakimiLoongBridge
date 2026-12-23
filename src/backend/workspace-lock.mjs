import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { WorkspaceLockSchema } from "../shared/schemas.mjs";
import { atomicJSON, now, ownerExited, readJSON, withLock } from "./storage.mjs";
import { isPathInside, normalizeComparePath } from "./project-registry.mjs";

export async function canonicalWorkspaceKey(workspaceDir) {
  const resolved = path.resolve(workspaceDir || process.cwd());
  try {
    return normalizeComparePath(await fs.realpath(resolved));
  } catch {
    return normalizeComparePath(resolved);
  }
}

function isLockHeld(lock, isExited = ownerExited) {
  if (!lock) return false;
  if (lock.cancelUnconfirmed) {
    // Keep holding lock if cancellation was never confirmed stopped,
    // until a known childPid is verified dead.
    if (lock.childPid) return !isExited(lock.childPid);
    return true;
  }
  if (!isExited(lock.ownerPid)) return true;
  if (lock.childPid && !isExited(lock.childPid)) return true;
  return false;
}

function workspacesOverlap(aKey, bKey) {
  return aKey === bKey || isPathInside(aKey, bKey) || isPathInside(bKey, aKey);
}

export function formatWorkspaceLockConflict(existing) {
  const unconfirmed = existing.cancelUnconfirmed ? "（上次取消尚未确认子进程树停止，占用保留）" : "";
  return `工作区写入锁正被任务 ${existing.jobId} (controller=${existing.controller}, PID=${existing.ownerPid}${existing.childPid ? `, childPID=${existing.childPid}` : ""}) 占用${unconfirmed}；同一工作区禁止并发写入。`;
}

/**
 * Shared cross-process workspace write lock (${DATA_DIR}/workspace-locks.json).
 * Enforced by BOTH the background JobService AND legacy EngineManager so no entry
 * can bypass mutual exclusion on a writable workspace.
 */
export class WorkspaceLockStore {
  constructor(dataDir, { isExited = ownerExited } = {}) {
    this.dir = path.resolve(dataDir);
    this.file = path.join(this.dir, "workspace-locks.json");
    this.isExited = isExited;
  }

  async readRaw() {
    const data = await readJSON(this.file, []);
    if (!Array.isArray(data)) return [];
    const valid = [];
    for (const row of data) {
      const parsed = WorkspaceLockSchema.safeParse(row);
      if (parsed.success) valid.push(parsed.data);
    }
    return valid;
  }

  async listActive({ prune = false } = {}) {
    if (!prune) {
      const rows = await this.readRaw();
      return rows.filter((l) => isLockHeld(l, this.isExited));
    }
    return withLock(this.file, async () => {
      const rows = await this.readRaw();
      const alive = rows.filter((l) => isLockHeld(l, this.isExited));
      if (alive.length !== rows.length) await atomicJSON(this.file, alive);
      return alive;
    });
  }

  async findConflict(workspaceDir, { excludeJobId, excludeLockId } = {}) {
    const key = await canonicalWorkspaceKey(workspaceDir);
    const active = await this.listActive();
    return (
      active.find(
        (l) =>
          workspacesOverlap(l.workspaceKey, key) &&
          (!excludeJobId || l.jobId !== excludeJobId) &&
          (!excludeLockId || l.lockId !== excludeLockId)
      ) || null
    );
  }

  async acquire({
    workspaceDir,
    jobId,
    ownerPid = process.pid,
    ownerInstanceId,
    childPid,
    controller = "agy",
    lockId = randomUUID(),
    excludeJobId,
  }) {
    if (!workspaceDir) throw new Error("workspaceDir is required to acquire a workspace write lock");
    if (!jobId) throw new Error("jobId is required to acquire a workspace write lock");
    const resolvedDir = path.resolve(workspaceDir);
    const workspaceKey = await canonicalWorkspaceKey(resolvedDir);
    return withLock(this.file, async () => {
      const rows = (await this.readRaw()).filter((l) => isLockHeld(l, this.isExited));
      const conflict = rows.find(
        (l) =>
          workspacesOverlap(l.workspaceKey, workspaceKey) &&
          l.lockId !== lockId &&
          (!excludeJobId || l.jobId !== excludeJobId)
      );
      if (conflict) {
        const err = new Error(formatWorkspaceLockConflict(conflict));
        err.code = "WORKSPACE_LOCKED";
        err.conflict = conflict;
        throw err;
      }
      const stamp = now();
      const filtered = rows.filter((l) => l.lockId !== lockId && !(excludeJobId && l.jobId === excludeJobId));
      const next = WorkspaceLockSchema.parse({
        lockId,
        workspaceKey,
        workspaceDir: resolvedDir,
        jobId,
        ownerPid,
        ...(ownerInstanceId ? { ownerInstanceId } : {}),
        ...(childPid ? { childPid } : {}),
        controller,
        acquiredAt: stamp,
        updatedAt: stamp,
      });
      filtered.push(next);
      await atomicJSON(this.file, filtered);
      return next;
    });
  }

  async update(lockIdOrJobId, changes) {
    return withLock(this.file, async () => {
      const rows = await this.readRaw();
      const idx = rows.findIndex((l) => l.lockId === lockIdOrJobId || l.jobId === lockIdOrJobId);
      if (idx < 0) return null;
      const next = WorkspaceLockSchema.parse({
        ...rows[idx],
        ...changes,
        updatedAt: now(),
      });
      rows[idx] = next;
      await atomicJSON(this.file, rows);
      return next;
    });
  }

  async release({ lockId, jobId, force = false } = {}) {
    return withLock(this.file, async () => {
      const rows = await this.readRaw();
      const kept = [];
      let released = 0;
      for (const l of rows) {
        const matches = (lockId && l.lockId === lockId) || (!lockId && jobId && l.jobId === jobId);
        if (matches) {
          if (!force && l.cancelUnconfirmed && (!l.childPid || !this.isExited(l.childPid))) {
            kept.push(l);
            continue;
          }
          released++;
          continue;
        }
        if (isLockHeld(l, this.isExited)) kept.push(l);
      }
      if (kept.length !== rows.length) await atomicJSON(this.file, kept);
      return released;
    });
  }
}
