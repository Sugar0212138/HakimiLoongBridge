import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { LongTaskPolicySchema, ProjectEntrySchema, SANDBOX_ENUM } from "../shared/schemas.mjs";
import { atomicJSON, now, readJSON, withLock } from "./storage.mjs";

const PROJECT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export function normalizeComparePath(p) {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function isPathInside(parentDir, candidatePath) {
  const parent = normalizeComparePath(parentDir);
  const target = normalizeComparePath(candidatePath);
  if (target === parent) return true;
  const rel = path.relative(parent, target);
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function assertValidProjectId(projectId) {
  if (typeof projectId !== "string" || !PROJECT_ID_RE.test(projectId)) {
    throw new Error("Invalid project_id: only alphanumeric, '.', '_', '-' allowed (no paths or traversal)");
  }
  if (projectId.includes("..")) {
    throw new Error("Invalid project_id: path traversal sequences are forbidden");
  }
  return projectId;
}

export class ProjectRegistry {
  constructor(dataDir) {
    this.dir = path.resolve(dataDir);
    this.file = path.join(this.dir, "projects.json");
  }

  async readRaw() {
    const data = await readJSON(this.file, { projects: [] });
    const rows = Array.isArray(data?.projects) ? data.projects : Array.isArray(data) ? data : [];
    const valid = [];
    for (const row of rows) {
      const parsed = ProjectEntrySchema.safeParse(row);
      if (parsed.success) valid.push(parsed.data);
    }
    return valid;
  }

  async list() {
    return this.readRaw();
  }

  async get(projectId) {
    assertValidProjectId(projectId);
    const projects = await this.readRaw();
    return projects.find((p) => p.id === projectId) || null;
  }

  async register({
    id,
    rootDir,
    description,
    allowedSandboxes,
    allowedCallers,
    markerFile,
    expectedMarkerText,
    allowCrossEntryRead,
  }, {createOnly=false}={}) {
    assertValidProjectId(id);
    if (!rootDir || typeof rootDir !== "string") {
      throw new Error("rootDir is required to register a project");
    }
    const resolvedRoot = path.resolve(rootDir);
    const stat = await fs.stat(resolvedRoot);
    if (!stat.isDirectory()) {
      throw new Error(`Project root is not a directory: ${resolvedRoot}`);
    }
    const realRootDir = await fs.realpath(resolvedRoot);

    return withLock(this.file, async () => {
      const rows = await this.readRaw();
      const existing = rows.find((p) => p.id === id);
      if (createOnly) {
        if (existing) throw Error("项目标识已存在，请选择已登记的项目或更换标识。");
        if (rows.some(p=>normalizeComparePath(p.realRootDir)===normalizeComparePath(realRootDir)))
          throw Error("此目录已登记，请刷新后选择已有项目。");
      }
      // Adding workspace-write must not silently remove checks made at the
      // initial registration. A different root gets a new, disabled policy.
      const same = existing && normalizeComparePath(existing.realRootDir) === normalizeComparePath(realRootDir)
        ? existing : null;
      const marker = markerFile ?? same?.markerFile;
      const expected = expectedMarkerText ?? same?.expectedMarkerText;
      if (expected && !marker) throw new Error("An identity check requires a marker file");
      if (marker) {
        const candidate = path.resolve(realRootDir, marker);
        if (!isPathInside(realRootDir, candidate)) {
          throw new Error("markerFile must stay inside the registered project root");
        }
        const markerReal = await fs.realpath(candidate);
        if (!isPathInside(realRootDir, markerReal)) {
          throw new Error("markerFile symlink escapes the registered project root");
        }
        if (expected && !(await fs.readFile(markerReal, "utf8")).includes(expected)) {
          throw new Error(`Marker file ${marker} does not contain expected project identity text`);
        }
      }
      const sandboxes = (allowedSandboxes ?? same?.allowedSandboxes ?? ["read-only"]).map(s=>SANDBOX_ENUM.parse(s));
      const callers = [...new Set(allowedCallers ?? existing?.allowedCallers ?? ["*"])];
      const label = description ?? same?.description;
      const stamp = now();
      const entry = ProjectEntrySchema.parse({
        id,
        registrationId: same ? same.registrationId : randomUUID(),
        rootDir: resolvedRoot,
        realRootDir,
        ...(label ? { description: String(label).slice(0, 400) } : {}),
        allowedSandboxes: sandboxes,
        allowedCallers: callers,
        ...(marker ? { markerFile:marker } : {}),
        ...(expected ? { expectedMarkerText:expected } : {}),
        allowCrossEntryRead: allowCrossEntryRead ?? existing?.allowCrossEntryRead ?? true,
        ...(same?.longTask && {longTask:same.longTask}),
        ...(same?.nextAgyLongTask && {nextAgyLongTask:same.nextAgyLongTask}),
        createdAt: same?.createdAt || stamp,
        updatedAt: stamp,
      });
      const next = rows.filter((p) => p.id !== id);
      next.push(entry);
      await atomicJSON(this.file, { projects: next });
      return entry;
    });
  }

  setNextAgyTask(projectId,policy) { return this.setLongTask(projectId,policy,true); }

  async takeNextAgyTask(project,validate = () => {}) {
    if (!project?.nextAgyLongTask) return project?.longTask;
    return withLock(this.file, async () => {
      const rows=await this.readRaw();
      const current=rows.find(p=>p.id===project.id && p.createdAt===project.createdAt && p.registrationId===project.registrationId && p.realRootDir===project.realRootDir);
      if (!current) throw Error("项目已变化，请重新核对时限");
      const next=current.nextAgyLongTask;
      if (!next) return current.longTask;
      validate(next);
      delete current.nextAgyLongTask;
      current.updatedAt=now();
      await atomicJSON(this.file,{projects:rows});
      return next;
    });
  }

  async setLongTask(projectId, policy, once=false) {
    assertValidProjectId(projectId);
    const next = LongTaskPolicySchema.nullable().parse(policy);
    return withLock(this.file, async () => {
      const rows = await this.readRaw();
      const entry = rows.find(p => p.id === projectId);
      if (!entry) throw new Error("请先选择已注册的项目");
      const field = once ? "nextAgyLongTask" : "longTask";
      if (next) entry[field] = next;
      else delete entry[field];
      entry.updatedAt = now();
      await atomicJSON(this.file, { projects: rows });
      return next;
    });
  }

  async remove(projectId) {
    assertValidProjectId(projectId);
    return withLock(this.file, async () => {
      const rows = await this.readRaw();
      const next = rows.filter((p) => p.id !== projectId);
      if (next.length === rows.length) return false;
      await atomicJSON(this.file, { projects: next });
      return true;
    });
  }

  /**
   * Resolve and verify a whitelisted project by ID for a caller.
   * Re-checks canonical realpath & optional identity marker on every request.
   */
  async resolve(projectId, { callerId, requiredSandbox = "read-only" } = {}) {
    assertValidProjectId(projectId);
    const project = await this.get(projectId);
    if (!project) {
      throw new Error(`Unregistered project_id: ${projectId}`);
    }
    if (callerId && !project.allowedCallers.includes("*") && !project.allowedCallers.includes(callerId)) {
      throw new Error(`Caller is not authorized for project ${projectId}`);
    }
    if (!project.allowedSandboxes.includes(requiredSandbox)) {
      throw new Error(`Sandbox "${requiredSandbox}" is not permitted for project ${projectId}`);
    }

    let currentReal;
    try {
      const stat = await fs.stat(project.rootDir);
      if (!stat.isDirectory()) throw new Error("not a directory");
      currentReal = await fs.realpath(project.rootDir);
    } catch {
      throw new Error(`Registered project directory is unavailable for ${projectId}`);
    }

    if (normalizeComparePath(currentReal) !== normalizeComparePath(project.realRootDir)) {
      throw new Error(`Project directory identity mismatch for ${projectId} (realpath changed)`);
    }

    if (project.markerFile) {
      const candidate = path.resolve(currentReal, project.markerFile);
      if (!isPathInside(currentReal, candidate)) {
        throw new Error(`Project marker path escaped root for ${projectId}`);
      }
      let markerReal;
      try {
        markerReal = await fs.realpath(candidate);
      } catch {
        throw new Error(`Project identity marker missing for ${projectId}`);
      }
      if (!isPathInside(currentReal, markerReal)) {
        throw new Error(`Project identity marker symlink escaped root for ${projectId}`);
      }
      if (project.expectedMarkerText) {
        const text = await fs.readFile(markerReal, "utf8");
        if (!text.includes(project.expectedMarkerText)) {
          throw new Error(`Project identity marker mismatch for ${projectId}`);
        }
      }
    }

    return { project, cwd: currentReal };
  }

  /**
   * Match an existing local working directory (e.g. from AGY) to a registered project.
   * Prefers the deepest matching project root if nested.
   */
  async findByCwd(cwd) {
    if (!cwd) return null;
    let target;
    try {
      target = await fs.realpath(path.resolve(cwd));
    } catch {
      target = path.resolve(cwd);
    }
    const projects = await this.readRaw();
    let best = null;
    for (const p of projects) {
      if (isPathInside(p.realRootDir, target)) {
        if (!best || p.realRootDir.length > best.realRootDir.length) {
          best = p;
        }
      }
    }
    return best;
  }
}
