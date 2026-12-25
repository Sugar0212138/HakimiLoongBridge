import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  CONTROLLER_KIND_ENUM,
  JobDetailSchema,
  JobSignalSchema,
  LIMITS,
  LiteratureQuerySchema,
  LongTaskPolicySchema,
  RemoteAuditRecordSchema,
  SANDBOX_ENUM,
  ServiceJobSchema,
} from "../shared/schemas.mjs";
import { executionTimeoutMs, startLongTask } from "../shared/long-task.mjs";
import { applyProxyEnv, collect, probe } from "./capabilities.mjs";
import {
  resolveModelAlias,
  runCodexExec,
  validateResumeSessionId,
} from "./codex-runner.mjs";
import { critiqueExcerpt } from "./engine-manager.mjs";
import { ProjectRelay } from "./project-relay.mjs";
import { ProjectRegistry, normalizeComparePath } from "./project-registry.mjs";
import { localSessionCwd, localSessionCwds } from "./local-sessions.mjs";
import { WebAuthStore } from "./web-auth.mjs";
import { prepareReviewGrant, resultDelivery, resultHistory } from "./web-results.mjs";
import { accessProject, projectFolder, projectScope, readPolicy } from "./harness-profile.mjs";
import { reserveOperation, settleOperation, startOperation } from "./harness-budget.mjs";
import { recordedVerification } from "./harness-evidence.mjs";
import { redactError, redactTestCommands, redactText } from "./redactor.mjs";
import { Storage, atomicJSON, now, ownerExited, readJSON, safeId, signalFile, withLock } from "./storage.mjs";
import { ThreadLeaseStore } from "./thread-leases.mjs";
import { WorkspaceLockStore } from "./workspace-lock.mjs";
import { evidenceAdmission, prepareEvidence, parseEvidencePacket, readEvidencePage } from "./literature-evidence.mjs";
import {adapter} from "./adapter-access.mjs";

const MAX_SERVICE_JOBS = 200;
const TERMINAL_STATUSES = new Set(["succeeded", "failed", "cancelled", "interrupted"]);
const ACTIVE_STATUSES = new Set(["queued", "running", "awaiting_approval"]);

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}

function sha256Hex(text) {
  return crypto.createHash("sha256").update(String(text)).digest("hex");
}

const serviceJobsFile = dir => path.join(dir, "service-jobs.json");
const dispatchDedupKey = (project, key) => "dispatch:" + sha256Hex(canonicalJson([project, key]));
const webTurnKey = (caller, project, request) => sha256Hex(canonicalJson([caller, project, request]));
const sameRoot = (a, b) => Boolean(a && b && normalizeComparePath(a) === normalizeComparePath(b));
const rejectionReasons = new Map([
  ["TARGET_MISMATCH", "Gemini 提交的派单参数与所选项目或 Codex 对话不一致，请核对原消息。"],
  ["INVALID_RESUME", "找不到指定 Codex 对话或无法核实本机记录，请刷新对话。"],
  ["FORBIDDEN", "当前调用方无权使用该项目或对话，请核对 ACBridge Web 授权和对话归属。"],
  ["CONTROLLER_INACTIVE", "当前主控已切换，Gemini 暂停派单。"],
  ["SESSION_BUSY", "上一项任务仍在执行或该对话正在使用，请先查询原任务。"],
  ["DISPATCH_KEY_CONFLICT", "本轮派单键或任务参数与先前提交不一致。"],
]);

async function verifyRollout(id, cwd, env) {
  const actual = await localSessionCwd(id, env?.CODEX_HOME || undefined).catch(() => undefined);
  if (!actual) throw Object.assign(new Error("找不到指定的本机 Codex 对话或无法核实其记录，已拒绝续接"), {code:"INVALID_RESUME"});
  if (!sameRoot(actual, cwd)) throw Object.assign(new Error("指定 Codex 对话不属于当前授权项目"), {code:"FORBIDDEN"});
}

function webSessionOwner(matching, projectId, cwd, callerId,registrationId) {
  const latest = matching[0];
  if (!latest) throw Object.assign(new Error("Codex resume session not found，找不到指定对话"), {code:"INVALID_RESUME"});
  if (matching.some(j => j.projectId !== projectId || j.registrationId!==registrationId || !sameRoot(j.cwd, cwd))) {
    throw Object.assign(new Error("Codex session does not belong to project " + projectId + "，无法续接其他项目的对话"), {code:"FORBIDDEN"});
  }
  if (latest.controller !== "gemini-web" || matching.some(j => j.source !== "gemini-web" ||
      j.sandbox !== "read-only" || j.callerId !== callerId)) {
    throw Object.assign(new Error("Caller is not the authorized controller for this Codex session"), {code:"FORBIDDEN"});
  }
  if (matching.some(j => ACTIVE_STATUSES.has(j.status))) {
    throw Object.assign(new Error("Codex session currently has an active task"), {code:"SESSION_BUSY"});
  }
  return latest;
}

export async function readWebDispatchReceipts(dir, turns, {expandedJob,reviewCandidates} = {}) {
  const result = new Map();
  const dispatched = turns.filter(t => t.project && t.dispatchKey && t.request_id);
  if (!dispatched.length) return result;
  const data = await readJSON(serviceJobsFile(dir), {jobs: []});
  const jobs = Array.isArray(data) ? data : data.jobs || [];
  let history, orders, local;
  async function delivery(turn,target,job,round) {
    if (turn.status!=="completed" || !job.finishedAt || !TERMINAL_STATUSES.has(job.status)) return {};
    const ref={projectId:turn.project,requestId:turn.request_id,callerId:job.callerId,jobId:job.jobId,round};
    const summary=resultDelivery(history ??= await resultHistory(dir),ref);
    if (reviewCandidates && summary.pending_review && !summary.review_note && target?.autoReview &&
        !job.needsHumanAction && target.projectId===turn.project && target.dispatchKey===turn.dispatchKey &&
        target.requestId===turn.request_id && job.requestId===turn.request_id && target.autoReview.callerId===job.callerId)
      reviewCandidates.push({...ref,grant:target.autoReview});
    return summary;
  }
  for (const turn of dispatched) {
    const dispatchHash = sha256Hex(dispatchDedupKey(turn.project, turn.dispatchKey));
    const matches = j => j.source === "gemini-web" && j.projectId === turn.project && j.dispatchKey === turn.dispatchKey;
    const job = jobs.find(matches) || data.receipts?.[dispatchHash];
    const target = data.webTargets?.[turn.request_id];
    if (!job) {
      if (target?.projectId !== turn.project || target.dispatchKey !== turn.dispatchKey) continue;
      if (target.changeKey) {
        orders ??= (await readJSON(path.join(dir,"work-orders.json"),{})).orders || [];
        const order=orders.find(o=>o.changeRequest?.key===target.changeKey);
        const req=order?.changeRequest;
        if (!req || req.requestId!==turn.request_id || req.dispatchKey!==turn.dispatchKey || req.projectId!==turn.project) continue;
        const receipt={work_order_id:order.id,status:order.status==="draft" ? "awaiting_approval" : order.status};
        if (order.jobId) {
          local ??= await readJSON(path.join(dir,"jobs.json"),[]);
          const item=local.find(j=>j.jobId===order.jobId && j.workOrderId===order.id && j.changeRequest?.key===target.changeKey);
          if (item) {
            const status=mapLegacyStatusToService(item.status);
            Object.assign(receipt,{job_id:item.jobId,status,finished_at:item.finishedAt,codex_session_id:item.threadId},
              await delivery(turn,target,{...item,status,callerId:req.callerId,requestId:req.requestId},item.whipCount));
          }
        }
        result.set(turn.request_id,receipt);
      } else if (target.rejection) {
        result.set(turn.request_id, {status:"rejected", summary:rejectionReasons.get(target.rejection) || "派单被拒绝，请核对 Gemini 的工具调用。"});
      }
      continue;
    }
    if (!matches(job) || !job.callerId) continue;
    const binding = data.webTurns?.[webTurnKey(job.callerId, turn.project, turn.request_id)];
    // Older stores have only the original request on the job or archived receipt.
    if (binding === undefined ? job.requestId === turn.request_id : binding === dispatchHash) {
      let summary=job.sanitizedSummary;
      // Never expose rawResponse to the renderer. An older job may only have
      // its short, worker-redacted result available.
      if (expandedJob && job.jobId===expandedJob && job.desktopResponse) summary=job.desktopResponse;
      result.set(turn.request_id, {job_id: job.jobId, status: job.status,
        ...await delivery(turn,target,job,0),
        ...(job.finishedAt && {finished_at:job.finishedAt}),
        ...(job.codexSessionId && {codex_session_id: job.codexSessionId}),
        ...(job.model && {model:job.model}),
        ...(job.reasoningEffort && (job.model || job.reasoningEffort!=="high") && {reasoning_effort:job.reasoningEffort}),
        ...(summary && {summary})});
    }
  }
  return result;
}

function cleanStringList(items, maxItems = 30, maxLen = 600) {
  if (!Array.isArray(items)) return [];
  return items
    .map((s) => String(s ?? "").trim().slice(0, maxLen))
    .filter(Boolean)
    .slice(0, maxItems);
}

export function composeServicePrompt({
  goal,
  constraints = [],
  acceptanceCriteria = [],
  prompt,
  sandbox = "read-only",
  requireCritique = false,
  projectId,
}) {
  if (prompt && prompt.trim()) {
    let out = prompt.trim();
    if (requireCritique && !/##\s*(?:Plan Critique & Risks|Critique)/i.test(out)) {
      out += "\n\nInclude a final section headed ## Plan Critique & Risks with concrete risks or disagreements.";
    }
    return out.slice(0, LIMITS.maxStoredPromptChars);
  }
  const parts = [];
  if (projectId) parts.push(`Project ID: ${projectId}`);
  parts.push(`Goal:\n${String(goal || "").trim()}`);
  if (constraints.length) {
    parts.push(`Constraints:\n${constraints.map((c) => `- ${c}`).join("\n")}`);
  }
  if (acceptanceCriteria.length) {
    parts.push(`Acceptance Criteria:\n${acceptanceCriteria.map((a) => `- ${a}`).join("\n")}`);
  }
  if (sandbox === "read-only") {
    parts.push(
      "Execution Policy:\n- Strictly read-only inspection. Do not modify files, do not run destructive commands, and return a concise verifiable summary."
    );
  }
  if (requireCritique) {
    parts.push("Include a final section headed ## Plan Critique & Risks with concrete risks or disagreements.");
  }
  return parts.join("\n\n").slice(0, LIMITS.maxStoredPromptChars);
}

function mapServiceStatusToLegacy(status) {
  if (status === "succeeded") return "completed";
  if (status === "cancelled") return "aborted";
  if (status === "failed" || status === "interrupted") return "failed";
  return "running";
}

function mapLegacyStatusToService(status) {
  if (status === "completed") return "succeeded";
  if (status === "aborted") return "cancelled";
  if (status === "failed") return "failed";
  return "running";
}

async function detectGitChanges(cwd, env) {
  try {
    const out = await collect(
      { path: "git", binaryKind: "exe" },
      ["-C", cwd, "status", "--porcelain=v1", "--untracked-files=normal"],
      { env, timeout: 8000 }
    );
    const lines = out.stdout
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter(Boolean);
    const files = lines.slice(0, 50).map((l) => l.slice(3).trim() || l);
    return {
      checked: true,
      hasChanges: lines.length > 0,
      summary: lines.length === 0 ? "clean (0 changed files)" : `${lines.length} path(s) modified/untracked`,
      files,
    };
  } catch {
    return { checked: false };
  }
}

export class JobService {
  constructor(dataDir, options = {}) {
    this.dir = path.resolve(dataDir);
    this.file = serviceJobsFile(this.dir);
    this.auditFile = path.join(this.dir, "remote-audit.jsonl");
    this.logsDir = path.join(this.dir, "logs");
    this.options = options;
    this.store = options.store || new Storage(this.dir);
    this.projects = options.projects || new ProjectRegistry(this.dir);
    this.workspaceLocks = options.workspaceLocks || new WorkspaceLockStore(this.dir, { isExited: options.isExited });
    this.threadLeases = options.threadLeases || new ThreadLeaseStore(this.dir, { isExited: options.isExited });
    this.workerInstanceId = options.workerInstanceId || crypto.randomUUID();
    this.isExited = options.isExited || ownerExited;
    this.getSecrets = options.getSecrets || (() => []);
    this.active = new Map(); // jobId -> { controller, done, lockId, childPid, cancelPromise }
    this.waiters = new Map(); // jobId -> Set<() => void>
    this.pumping = false;
    this.pumpScheduled = false;
    this.pumpImmediate = null;
    this.pumpPromise = null;
    this.stopped = false;
  }

  async readJobs(data) {
    data ??= await readJSON(this.file, { jobs: [] });
    const rows = Array.isArray(data?.jobs) ? data.jobs : Array.isArray(data) ? data : [];
    const valid = [];
    for (const row of rows) {
      const parsed = ServiceJobSchema.safeParse(row);
      if (parsed.success) valid.push(parsed.data);
    }
    return valid;
  }

  async mutateJobs(fn) {
    return withLock(this.file, async () => {
      const data = await readJSON(this.file, { jobs: [] });
      const jobs = await this.readJobs(data);
      const receipts = data.receipts || {};
      const webTurns = data.webTurns || {};
      const webTargets = data.webTargets || {};
      const activeBudget=new Set(jobs.filter(j=>j.harnessBudget && ACTIVE_STATUSES.has(j.status)).map(j=>j.jobId));
      const result = await fn(jobs, receipts, webTurns, webTargets);
      const finished=jobs.filter(j=>activeBudget.has(j.jobId) && TERMINAL_STATUSES.has(j.status));
      // Trim only oldest terminal jobs beyond retention limit
      for (let i = jobs.length - 1; i >= MAX_SERVICE_JOBS; i--) {
        if (TERMINAL_STATUSES.has(jobs[i].status) && (!jobs[i].cancelRequested || jobs[i].cancelConfirmed)) {
          const j = jobs[i];
          if (j.dedupKey) {
            receipts[sha256Hex(j.dedupKey)] = {
              jobId: j.jobId, projectId: j.projectId, requestId: j.requestId, dispatchKey: j.dispatchKey,
              requestFingerprint: j.requestFingerprint, callerId: j.callerId, source: j.source,
              controller: j.controller, status: j.status, createdAt: j.createdAt, executionCount: j.executionCount,
              codexSessionId: j.codexSessionId, cwd: j.cwd, registrationId:j.registrationId,
            };
          }
          jobs.splice(i, 1);
        }
      }
      await atomicJSON(this.file, { jobs, receipts, webTurns, webTargets });
      // Also settle queued cancellations, failed claims and preflight errors.
      // Persist the job first. An unconfirmed stop must retain its reservation.
      for (const job of finished) await this.settleBudget(job).catch(()=>{});
      return result;
    });
  }

  async settleBudget(job) {
    if (!job.harnessBudget || !job.finishedAt || !TERMINAL_STATUSES.has(job.status)) return;
    if (job.cancelConfirmed===false && (!job.childPid || !this.isExited(job.childPid))) return;
    if (job.status==="interrupted" && job.childPid && !this.isExited(job.childPid)) return;
    const folder=job.budgetRegistration ? path.join(this.dir,"harness",job.budgetRegistration) :
      projectFolder(this.dir,(await this.projects.resolve(job.projectId)).project);
    await settleOperation({folder},"job",job.jobId,{finishedAt:job.finishedAt,
      uncertainEnd:job.status==="interrupted" || job.cancelConfirmed===false,tokens:job.tokenUsage?.totalTokens});
  }

  // Local picker only. Never offer arbitrary CLI/AGY rollouts to a remote controller.
  async listWebSessions(projectId) {
    const { project, cwd } = await this.projects.resolve(projectId);
    const {callers} = await new WebAuthStore(this.dir).projectAccess(project);
    const groups = new Map();
    for (const job of await this.readJobs()) {
      if (!job.codexSessionId) continue;
      if (!groups.has(job.codexSessionId)) groups.set(job.codexSessionId, []);
      groups.get(job.codexSessionId).push(job);
    }
    const sessions = [];
    for (const [id, jobs] of groups) {
      const caller = jobs[0].callerId;
      if (!callers.has(caller)) continue;
      try {
        const latest = webSessionOwner(jobs, projectId, cwd, caller,project.registrationId);
        sessions.push({id, title: latest.title || latest.goal.slice(0,100), updatedAt: latest.updatedAt});
      } catch { /* A busy or unauthorized thread is not a choice. */ }
    }
    const local = await localSessionCwds(sessions.map(s=>s.id),this.options.env?.CODEX_HOME || undefined);
    return sessions.filter(s=>local.has(s.id) && sameRoot(local.get(s.id),cwd));
  }

  // Persist the operator's selection before sending/copying. Either identifier binds
  // the entire tuple even if the model omits resume_session_id or changes the other key.
  async reserveWebTarget(projectId, {request_id, dispatch_key, mode, resume_session_id, model, reasoning_effort, long_task, auto_review,chat_key}) {
    const { project, cwd } = await this.projects.resolve(projectId);
    const autoReview = auto_review === true ? await prepareReviewGrant(this,projectId) : undefined;
    const policy = long_task === undefined ? project.longTask : LongTaskPolicySchema.nullable().parse(long_task);
    if (chat_key!==undefined && !/^[a-f0-9]{64}$/.test(chat_key)) throw Error("请核对当前对话");
    const chosen = resolveModelAlias(model);
    if (reasoning_effort !== undefined && !/^[a-z0-9_-]{1,32}$/.test(reasoning_effort)) throw Error("无效的 Codex 推理强度");
    const id = validateResumeSessionId(resume_session_id);
    if (!(mode === "resume" && id) && !(mode === "new" && resume_session_id === undefined)) {
      throw Error("请明确选择要续接的 Codex 对话");
    }
    if (id) {
      const choices = await this.listWebSessions(projectId);
      if (!choices.some(s => s.id === id)) throw Error("指定 Codex 对话不存在、不属于当前授权项目或正在使用，无法续接");
      await verifyRollout(id, cwd, this.options.env);
    }
    await this.mutateJobs((jobs, receipts, turns, targets) => {
      const target = {projectId, registrationId:project.registrationId,cwd, requestId:request_id, dispatchKey:dispatch_key, resumeSessionId:id || null,
        model:chosen || undefined,reasoningEffort:reasoning_effort, longTask:policy ?? null,autoReview,chatKey:chat_key};
      const matches = t => t.requestId === request_id || t.dispatchKey === dispatch_key;
      const prior = Object.values(targets).find(matches);
      if (prior && Object.keys(target).every(key => key === "longTask"
        ? long_task === undefined || canonicalJson(prior.longTask ?? null) === canonicalJson(target.longTask)
        : key === "autoReview" ? canonicalJson(prior[key])===canonicalJson(target[key]) : prior[key] === target[key])) return;
      if (prior || jobs.some(matches) || Object.values(receipts).some(matches)) throw Error("本轮已绑定其他 Codex 派单");
      targets[request_id] = target;
    });
  }

  // A desktop dispatch and a change request must not both claim the same
  // execution key. Serialize the claim with submitTask, including retries.
  async bindChangeTarget(ctx,req) {
    if (!req.requestId) return;
    return this.mutateJobs((jobs,receipts,turns,targets)=>{
      const matches=t=>t.requestId===req.requestId || t.dispatchKey===req.dispatchKey;
      const current=Object.values(targets).find(matches);
      if (jobs.some(matches) || Object.values(receipts).some(matches) ||
          (current && (current.requestId!==req.requestId || current.dispatchKey!==req.dispatchKey ||
            current.projectId!==req.projectId || current.registrationId!==ctx.project.registrationId ||
            !sameRoot(current.cwd,ctx.root) || current.resumeSessionId ||
            current.autoReview && current.autoReview.callerId!==req.callerId ||
            current.changeKey && (current.changeKey!==req.key || current.changeFingerprint!==req.fingerprint))))
        throw Error("网页轮次、派单键或已选只读对话已绑定其他任务");
      targets[req.requestId]={...current,projectId:req.projectId,registrationId:ctx.project.registrationId,cwd:ctx.root,requestId:req.requestId,
        dispatchKey:req.dispatchKey,changeKey:req.key,changeFingerprint:req.fingerprint};
      return current && {model:current.model,reasoningEffort:current.reasoningEffort,longTask:current.longTask};
    });
  }

  // A rejected submission has no job_id. Keep only a reason code on the exact
  // local reservation; never persist a remote error string as a task result.
  async recordWebRejection(args, principal, code) {
    const {project_id, request_id, dispatch_key} = args;
    if (!dispatch_key || !/^turn-[\da-f-]{36}$/i.test(request_id)) return;
    if (!principal.allowedProjects?.some(id => id === "*" || id === project_id)) return;
    await withLock(this.file, async () => {
      const data = await readJSON(this.file, null);
      const target = data?.webTargets?.[request_id];
      if (!target || target.projectId !== project_id || target.dispatchKey !== dispatch_key) return;
      if (data.jobs.some(j => j.projectId === project_id && j.dispatchKey === dispatch_key) ||
          data.receipts?.[sha256Hex(dispatchDedupKey(project_id, dispatch_key))]) return;
      if (target.resumeSessionId && data.jobs.some(j => j.codexSessionId === target.resumeSessionId &&
          j.callerId !== principal.id)) return;
      const reason = code === "INVALID_RESUME" && (args.resume_session_id ?? null) !== target.resumeSessionId
        ? "TARGET_MISMATCH" : rejectionReasons.has(code) ? code : "OTHER";
      if (target.rejection === reason) return;
      target.rejection = reason;
      await atomicJSON(this.file, data);
    });
  }

  #notifyWaiters(jobId) {
    const set = this.waiters.get(jobId);
    if (!set) return;
    for (const resolve of set) resolve();
    this.waiters.delete(jobId);
  }

  async waitForJob(jobId, timeoutMs = 0) {
    const existing = await this.getJob(jobId);
    if (!existing || TERMINAL_STATUSES.has(existing.status) || timeoutMs <= 0) {
      return existing;
    }
    const live = this.active.get(jobId);
    if (live) {
      let timer;
      try {
        await Promise.race([
          live.done,
          new Promise((resolve) => {
            timer = setTimeout(resolve, timeoutMs);
            timer.unref?.();
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      return this.getJob(jobId);
    }
    await new Promise((resolve) => {
      const set = this.waiters.get(jobId) || new Set();
      let timer;
      const done = () => {
        clearTimeout(timer);
        set.delete(done);
        if (set.size === 0) this.waiters.delete(jobId);
        resolve();
      };
      set.add(done);
      this.waiters.set(jobId, set);
      timer = setTimeout(done, timeoutMs);
      timer.unref?.();
    });
    return this.getJob(jobId);
  }

  async getJob(jobId) {
    safeId(jobId);
    const jobs = await this.readJobs();
    return jobs.find((j) => j.jobId === jobId) || null;
  }

  async listJobs({ limit = 100 } = {}) {
    const jobs = await this.readJobs();
    return jobs.slice(0, limit);
  }

  /**
   * Startup recovery:
   * - Any previously in-flight (`running` or `queued`) job whose worker is dead or from a prior
   *   instance is marked `interrupted` with `needsHumanAction: true` and is NEVER auto-replayed.
   * - If a writable job's childPid is still alive, keep the workspace lock marked cancelUnconfirmed.
   */
  async recoverOnStartup() {
    const recovered = [];
    await this.mutateJobs(async (jobs) => {
      const stamp = now();
      for (const job of jobs) {
        if (job.status !== "running" && job.status !== "queued") continue;
        const fromThisWorker = job.workerInstanceId === this.workerInstanceId && job.workerPid === process.pid;
        if (fromThisWorker && this.active.has(job.jobId)) continue;
        const priorWorkerAlive =
          job.workerPid && job.workerPid !== process.pid && !this.isExited(job.workerPid);
        if (priorWorkerAlive) continue;

        const childStillAlive = Boolean(job.childPid && !this.isExited(job.childPid));
        const reason =
          job.status === "running"
            ? childStillAlive
              ? `Background job service restarted while task was running (child PID ${job.childPid} still alive); marked interrupted without auto-replay.`
              : "Background job service restarted while task was in progress; status could not be verified and task was not auto-replayed."
            : "Background job service restarted before queued task execution could be verified; marked interrupted without auto-replay.";

        job.status = "interrupted";
        job.finishedAt = stamp;
        job.updatedAt = stamp;
        job.needsHumanAction = true;
        job.humanActionReason = reason;
        job.error = reason;
        if (job.sandbox !== "read-only") job.indeterminateMutation = true;
        if (childStillAlive && job.sandbox !== "read-only") {
          await this.workspaceLocks.update(job.jobId, {
            cancelUnconfirmed: true,
            childPid: job.childPid,
          }).catch(() => {});
        }
        recovered.push(job.jobId);
      }
    });
    return recovered;
  }

  /**
   * Submit a new background task.
   * Atomically persists `queued` state BEFORE returning, enforces idempotency by
   * a stable dispatch key (or the legacy request identifier), and starts
   * execution asynchronously in the background worker.
   */
  async submitTask(input) {
    if (this.stopped) throw new Error("JobService is stopped");
    const source = CONTROLLER_KIND_ENUM.parse(input.source || "gemini-web");
    const callerId = String(input.callerId || (source === "agy" ? "agy-local" : "")).trim();
    if (!callerId) throw new Error("callerId is required");

    const requestedSandbox = SANDBOX_ENUM.parse(input.sandbox || "read-only");
    if (source === "gemini-web" && requestedSandbox !== "read-only") {
      throw new Error("Remote web MCP tasks are strictly read-only in v1");
    }

    const goal = String(input.goal || input.title || input.prompt || "").trim();
    if (!goal) throw new Error("Task goal is required");

    const constraints = cleanStringList(input.constraints);
    const acceptanceCriteria = cleanStringList(input.acceptanceCriteria ?? input.acceptance_criteria);
    const resumeSessionId = validateResumeSessionId(input.resumeSessionId ?? input.resume_session_id);
    if (source === "gemini-web" && !resumeSessionId &&
        (input.resumeSessionId !== undefined || input.resume_session_id !== undefined)) {
      throw Error("续接需要明确的 Codex 对话 ID");
    }
    const resolvedModel = resolveModelAlias(input.model || "");
    const reasoningEffort = String(input.reasoningEffort || input.reasoning_effort || "high").trim();
    if (!/^[a-z0-9_-]{1,32}$/.test(reasoningEffort)) {
      throw new Error(`Invalid reasoningEffort: ${reasoningEffort}`);
    }

    // Resolve project and workspace directory
    let projectId = input.projectId ?? input.project_id;
    let resolvedCwd, registered;
    if (source === "gemini-web") {
      if (!projectId) throw new Error("project_id is required for remote tasks");
      if (input.principal) {
        const allowed = input.principal.allowedProjects || [];
        if (!allowed.includes("*") && !allowed.includes(projectId)) {
          const err = new Error(`Caller is not authorized for project ${projectId}`);
          err.code = "FORBIDDEN";
          throw err;
        }
      }
      const resolved = await this.projects.resolve(projectId, {
        callerId,
        requiredSandbox: requestedSandbox,
      });
      registered = resolved.project;
      projectId = resolved.project.id;
      resolvedCwd = resolved.cwd;
    } else if (projectId) {
      const resolved = await this.projects.resolve(projectId, {
        callerId: "*",
        requiredSandbox: requestedSandbox,
      });
      registered = resolved.project;
      projectId = resolved.project.id;
      resolvedCwd = resolved.cwd;
    } else {
      resolvedCwd = path.resolve(input.cwd || process.cwd());
      registered = await this.projects.findByCwd(resolvedCwd);
      if (registered) projectId = registered.id;
    }

    const requestId = input.requestId ?? input.request_id;
    if (source === "gemini-web") {
      if (typeof requestId !== "string" || !requestId.trim() || requestId.trim().length > 160) {
        throw new Error("request_id is required for remote task submission");
      }
    }
    const cleanRequestId = typeof requestId === "string" && requestId.trim() ? requestId.trim() : undefined;
    const dispatchKey = input.dispatch_key;
    if (dispatchKey !== undefined && (typeof dispatchKey !== "string" || !/^[A-Za-z0-9_-]{1,160}$/.test(dispatchKey))) {
      throw new Error("Invalid dispatch_key");
    }
    const legacyKey = cleanRequestId ? `${projectId || resolvedCwd}::${callerId}::${cleanRequestId}` : undefined;
    const dedupKey = dispatchKey ? dispatchDedupKey(projectId || resolvedCwd, dispatchKey) : legacyKey;
    const literature = input.literature ? LiteratureQuerySchema.parse(input.literature) : undefined;
    const bridgeTurn = source === "gemini-web" && /^turn-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(cleanRequestId);
    if ((literature || bridgeTurn) && !dispatchKey) {
      throw new Error("dispatch_key is required for Bridge web turns and evidence tasks");
    }
    if (literature && (!projectId || requestedSandbox !== "read-only" || resumeSessionId || input.prompt)) {
      throw new Error("Evidence tasks require a registered project and a fresh read-only execution");
    }

    const composedPrompt = composeServicePrompt({
      goal,
      constraints,
      acceptanceCriteria,
      prompt: input.prompt,
      sandbox: requestedSandbox,
      requireCritique: Boolean(input.requireCritique),
      projectId,
    });

    const outcome = await this.mutateJobs(async (jobs, receipts, webTurns, webTargets) => {
      // Web MCP cannot change the operator's model. Apply the reservation
      // under the same lock as the retry fingerprint and job creation.
      const target = source === "gemini-web" ? (Object.hasOwn(webTargets, cleanRequestId)
        ? webTargets[cleanRequestId] : Object.values(webTargets).find(t => t.dispatchKey === dispatchKey)) : undefined;
      if (target?.changeKey || (target?.autoReview && target.autoReview.callerId!==callerId))
        throw Object.assign(new Error("本轮已绑定其他调用方或修改申请"),{code:"TARGET_MISMATCH"});
      const model = target?.model ?? resolvedModel;
      const effort = target?.reasoningEffort ?? reasoningEffort;
      const fingerprint = sha256Hex(canonicalJson({
        projectId: projectId || null,
        cwd: source === "gemini-web" ? null : resolvedCwd,
        goal,
        ...(literature && { literature }),
        constraints,
        acceptanceCriteria,
        resumeSessionId: resumeSessionId || null,
        sandbox: requestedSandbox,
        model,
        reasoningEffort: effort,
        prompt: input.prompt ? input.prompt.trim() : null,
      }));

      // 1) Deduplication check
      if (dedupKey) {
        const existing = jobs.find((j) => j.dedupKey === dedupKey) || receipts[sha256Hex(dedupKey)];
        if (source === "gemini-web") {
          // A later request may look up an identical prior execution, never start one for a different turn.
          if (target && ((!existing && target.requestId !== cleanRequestId) || target.dispatchKey !== dispatchKey ||
              target.projectId !== projectId || target.registrationId!==registered.registrationId ||
              !sameRoot(target.cwd, resolvedCwd) || target.resumeSessionId !== (resumeSessionId || null))) {
            throw Object.assign(new Error("派单参数与 Bridge 指定的项目或 Codex 对话不一致，请核对 resume_session_id，禁止改为新建重试"), {code:"INVALID_RESUME"});
          }
          const turnKey = webTurnKey(callerId, projectId, cleanRequestId);
          const dispatchHash = sha256Hex(dedupKey);
          const previous = webTurns[turnKey];
          // Older stores only recorded a job's first request_id.
          const differentKeyForTurn = j => j.source === source && j.callerId === callerId &&
            j.projectId === projectId && j.requestId === cleanRequestId && j.dispatchKey !== dispatchKey;
          if (previous ? previous !== dispatchHash : jobs.some(differentKeyForTurn) || Object.values(receipts).some(differentKeyForTurn)) {
            throw Object.assign(new Error("Web turn already bound to another dispatch_key"), { code: "DISPATCH_KEY_CONFLICT" });
          }
          webTurns[turnKey] = dispatchHash;
        }
        if (existing) {
          if (existing.callerId !== callerId || existing.source !== source ||
              (source === "gemini-web" && (existing.registrationId!==registered.registrationId ||
                existing.cwd && !sameRoot(existing.cwd, resolvedCwd)))) {
            throw Object.assign(new Error("Dispatch key unavailable for this caller"), { code: "FORBIDDEN" });
          }
          if (existing.requestFingerprint !== fingerprint) {
            const err = new Error(
              `Conflict: ${dispatchKey ? "dispatch_key" : "request_id"} was already submitted with different parameters`
            );
            err.code = dispatchKey ? "DISPATCH_KEY_CONFLICT" : "REQUEST_ID_CONFLICT";
            throw err;
          }
          return { job: existing, deduplicated: true };
        }
      }

      // Identical retries above must still find their receipt after disable.
      const {version:adapterVersion}=await adapter(this.dir,"codex",{mode:"exec"});
      const evidenceProviders=literature&&await evidenceAdmission(this.dir,registered?.registrationId);
      if (source === "gemini-web") await ProjectRelay.allowNewWebJob(this.dir, projectId, cleanRequestId,dispatchKey);
      // Only independent, desktop-bound read-only chats can run in parallel.
      // The web client never supplies the local conversation key. Keep older
      // unbound requests, literature runs and the same chat serialized.
      if ((bridgeTurn || literature) && jobs.some(j => {
        if (j.callerId !== callerId || j.source !== source || !ACTIVE_STATUSES.has(j.status)) return false;
        const previous=webTargets[j.requestId];
        return literature || j.literature || requestedSandbox!=="read-only" || j.sandbox!=="read-only" ||
          !target?.chatKey || !previous?.chatKey || previous.dispatchKey!==j.dispatchKey || previous.chatKey===target.chatKey;
      })) {
        throw Object.assign(new Error("Finish the current web task before starting another turn"), { code: "SESSION_BUSY" });
      }

      // 2) Explicit resume validation (project, session, caller/controller, non-running state)
      if (resumeSessionId) {
        if (source!=="gemini-web" && (await this.store.jobs()).some(j=>j.changeRequest && j.threadId===resumeSessionId))
          throw Object.assign(new Error("此会话属于已批准的网页修改申请，查得到，但不能接管"),{code:"FORBIDDEN"});
        const matching = jobs.filter((j) => j.codexSessionId === resumeSessionId);
        if (source === "gemini-web") {
          webSessionOwner(matching, projectId, resolvedCwd, callerId,registered.registrationId);
          await verifyRollout(resumeSessionId, resolvedCwd, this.options.env);
        } else {
          if (matching.some((j) => ACTIVE_STATUSES.has(j.status))) {
            const err = new Error(`Resume session "${resumeSessionId}" currently has an active task`);
            err.code = "SESSION_BUSY";
            throw err;
          }
          const controlledByOther = matching.find((j) => j.controller !== source && j.controller !== "local-cli");
          if (controlledByOther) {
            const err = new Error(
              `Session "${resumeSessionId}" is controlled by ${controlledByOther.controller}; explicit local handoff is required before resuming`
            );
            err.code = "FORBIDDEN";
            throw err;
          }
        }
        const leaseConflict = await this.threadLeases.findConflict(resumeSessionId);
        if (leaseConflict) {
          const err = new Error(`Session "${resumeSessionId}" is currently occupied by another active process`);
          err.code = "SESSION_BUSY";
          throw err;
        }
      }

      // 3) Create and atomically persist queued job BEFORE returning
      // Remote arguments never set the execution window. A local reservation
      // may explicitly opt out (null). Retries above always keep the first job.
      const policy = target?.longTask !== undefined ? target.longTask :
        source !== "gemini-web" && input.long_task !== undefined ? LongTaskPolicySchema.nullable().parse(input.long_task) :
        source === "agy" && registered?.nextAgyLongTask ? await this.projects.takeNextAgyTask(registered,p=>executionTimeoutMs(p,this.options.jobTimeoutMs)) :
        registered?.longTask;
      executionTimeoutMs(policy, this.options.jobTimeoutMs);
      const stamp = now();
      const jobId = input.jobId ? safeId(input.jobId) : `job_${crypto.randomUUID().replaceAll("-", "")}`;
      const job = ServiceJobSchema.parse({
        jobId,
        adapterVersion,
        ...(policy && { longTask: {policy} }),
        status: input.awaitingApproval ? "awaiting_approval" : "queued",
        source,
        controller: source,
        callerId,
        ...(projectId ? { projectId } : {}),
        ...(registered?.registrationId && {registrationId:registered.registrationId}),
        ...(cleanRequestId ? { requestId: cleanRequestId } : {}),
        ...(dispatchKey && { dispatchKey }),
        ...(literature && { literature,evidenceProviders }),
        ...(dedupKey ? { dedupKey } : {}),
        requestFingerprint: fingerprint,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.workOrderId ? { workOrderId: input.workOrderId } : {}),
        ...(resumeSessionId ? { resumeSessionId, codexSessionId: resumeSessionId } : {}),
        sandbox: requestedSandbox,
        cwd: resolvedCwd,
        model,
        reasoningEffort:effort,
        goal: goal.slice(0, 4000),
        constraints,
        acceptanceCriteria,
        prompt: composedPrompt,
        title: String(input.title || goal).split(/\r?\n/)[0].slice(0, 100),
        createdAt: stamp,
        updatedAt: stamp,
        executionCount: 0,
        workerPid: process.pid,
        workerInstanceId: this.workerInstanceId,
        needsHumanAction: Boolean(input.awaitingApproval),
        ...(input.awaitingApproval ? { humanActionReason: "Awaiting explicit local user approval." } : {}),
        logStatus: { available: false, eventCount: 0 },
        executedTests: [],
        handoffHistory: [],
        events: [],
      });

      if (source === "gemini-web") {
        const limits = await readPolicy(this.dir,registered);
        if (limits.enabled && limits.callers.includes(callerId)) {
          const ctx = {...await projectScope(this,registered,limits),policy:limits};
          if (!await reserveOperation(ctx,"job",jobId,{requestedAt:job.createdAt})) throw Error("任务预算记录已存在，请核对原任务");
          job.harnessBudget = true;
          job.budgetRegistration=path.basename(ctx.folder);
          job.budgetRevision=ctx.revision;
        }
      }
      jobs.unshift(job);
      return { job, deduplicated: false };
    });

    if (!outcome.deduplicated && outcome.job.status === "queued" && this.options.autoStart !== false) {
      this.#schedulePump();
    }
    return outcome;
  }

  #schedulePump() {
    if (this.stopped || this.pumpScheduled) return;
    this.pumpScheduled = true;
    this.pumpImmediate = setImmediate(() => {
      this.pumpImmediate = null;
      this.pumpScheduled = false;
      if (this.stopped) return;
      this.pumpPromise = this.pumpQueue().catch(() => {}).finally(() => {
        this.pumpPromise = null;
      });
    });
  }

  async pumpQueue() {
    if (this.stopped || this.pumping) return;
    this.pumping = true;
    try {
      const maxConcurrent = Math.max(1, Number(this.options.maxConcurrentJobs || 4));
      while (!this.stopped && this.active.size < maxConcurrent) {
        const claimed = await this.#claimNextQueuedJob();
        if (!claimed) break;
        if (this.stopped) break;
        const { job, lockId } = claimed;
        const controller = new AbortController();
        const entry = {
          controller,
          lockId,
          childPid: undefined,
          done: null,
        };
        entry.done = this.#runClaimedJob(job, entry).finally(() => {
          if (this.active.get(job.jobId) === entry) this.active.delete(job.jobId);
          this.#notifyWaiters(job.jobId);
          if (!this.stopped) this.#schedulePump();
        });
        this.active.set(job.jobId, entry);
      }
    } finally {
      this.pumping = false;
    }
  }

  async #claimNextQueuedJob() {
    let lockToHold = null;
    let deferredQueued = false;
    const claimed = await this.mutateJobs(async (jobs) => {
      // Pick oldest queued job (FIFO)
      const queuedList = jobs.filter((j) => j.status === "queued").reverse();
      for (const job of queuedList) {
        if (this.active.has(job.jobId)) continue;
        if (job.adapterVersion) {
          const {hasAdapterVersion}=await import("./adapter-plugins.mjs");
          if (!hasAdapterVersion("codex",job.adapterVersion)) {
            job.status="interrupted";
            job.updatedAt=job.finishedAt=now();
            job.needsHumanAction=true;
            job.sanitizedSummary=job.humanActionReason=job.error="原 Codex 适配器版本不可用，未启动执行。请核对原工单。";
            continue;
          }
        }

        if (job.sandbox !== "read-only") {
          const conflict = await this.workspaceLocks.findConflict(job.executionCwd || job.cwd, {
            excludeJobId: job.jobId,
          });
          if (conflict) {
            // If held by an active job in this same worker, serialize by leaving queued until that job finishes.
            if (this.active.has(conflict.jobId) && !conflict.cancelUnconfirmed) {
              deferredQueued = true;
              continue;
            }
            // External or unconfirmed lock: fail cleanly so we never concurrently write the same workspace.
            const stamp = now();
            job.status = "failed";
            job.finishedAt = stamp;
            job.updatedAt = stamp;
            job.needsHumanAction = true;
            job.error = `Workspace write lock conflict: held by job ${conflict.jobId} (controller=${conflict.controller})`;
            job.humanActionReason = job.error;
            job.sanitizedSummary = redactError(job.error, {
              projectRoot: job.cwd,
              extraSecrets: this.getSecrets(),
            });
            continue;
          }
          try {
            const acquired = await this.workspaceLocks.acquire({
              workspaceDir: job.executionCwd || job.cwd,
              jobId: job.jobId,
              ownerPid: process.pid,
              ownerInstanceId: this.workerInstanceId,
              controller: job.controller,
            });
            lockToHold = acquired.lockId;
          } catch (err) {
            if (err.code === "WORKSPACE_LOCKED") {
              if (err.conflict && this.active.has(err.conflict.jobId) && !err.conflict.cancelUnconfirmed) {
                deferredQueued = true;
                continue;
              }
              const stamp = now();
              job.status = "failed";
              job.finishedAt = stamp;
              job.updatedAt = stamp;
              job.needsHumanAction = true;
              job.error = err.message;
              job.humanActionReason = err.message;
              job.sanitizedSummary = redactError(err.message, {
                projectRoot: job.cwd,
                extraSecrets: this.getSecrets(),
              });
              continue;
            }
            throw err;
          }
        }

        if (job.resumeSessionId) {
          try {
            await this.threadLeases.acquire({
              threadId: job.resumeSessionId,
              kind: "bridge_job",
              ownerPid: process.pid,
              ownerInstanceId: this.workerInstanceId,
              jobId: job.jobId,
              cwd: job.executionCwd || job.cwd,
              label: job.title || job.goal,
              excludeJobId: job.jobId,
            });
          } catch (err) {
            if (lockToHold) {
              await this.workspaceLocks.release({ lockId: lockToHold }).catch(() => {});
              lockToHold = null;
            }
            const stamp = now();
            job.status = "failed";
            job.finishedAt = stamp;
            job.updatedAt = stamp;
            job.error = err.message;
            job.sanitizedSummary = redactError(err.message, {
              projectRoot: job.cwd,
              extraSecrets: this.getSecrets(),
            });
            continue;
          }
        }

        const stamp = now();
        job.status = "running";
        job.startedAt = stamp;
        job.updatedAt = stamp;
        job.executionCount = (job.executionCount || 0) + 1;
        job.workerPid = process.pid;
        job.workerInstanceId = this.workerInstanceId;
        return { job: structuredClone(job), lockId: lockToHold };
      }
      return null;
    });

    if (!claimed && deferredQueued) {
      // Another active local write job will trigger #schedulePump() on completion.
    }
    return claimed;
  }

  async #runClaimedJob(job, entry) {
    const logFile = path.join(this.logsDir, `${safeId(job.jobId)}.w0.ndjson`);
    const eventBuffer = [];
    let eventFlushTimer = null;
    let flushing = Promise.resolve();
    let totalEvents = 0;
    let lastEventAt;
    let lastEventType, lastProgressAt;

    const flushEvents = () => {
      if (eventBuffer.length === 0) return;
      const batch = eventBuffer.splice(0);
      flushing = flushing.then(() =>
        this.mutateJobs((jobs) => {
          const cur = jobs.find((j) => j.jobId === job.jobId);
          if (!cur || TERMINAL_STATUSES.has(cur.status)) return;
          cur.events = [...cur.events, ...batch].slice(-LIMITS.maxEventsPerJob);
          if (cur.longTask && lastProgressAt) cur.longTask.lastProgressAt = lastProgressAt;
          cur.logStatus = {
            available: true,
            eventCount: totalEvents,
            truncated: totalEvents > LIMITS.maxEventsPerJob,
            logFile,
            ...(lastEventAt ? { lastEventAt } : {}),
            ...(lastEventType ? { lastEventType } : {}),
          };
          cur.updatedAt = now();
        })
      );
      flushing.catch(() => {});
    };

    const scheduleEventFlush = () => {
      eventFlushTimer ??= setTimeout(() => {
        eventFlushTimer = null;
        flushEvents();
      }, 120);
      eventFlushTimer.unref?.();
    };

    const settings = await this.store.settings().catch(() => null);
    const rawEnv = applyProxyEnv(this.options.env || process.env, settings?.proxyUrl);
    const runner = this.options.runner || runCodexExec;

    let terminalUpdate = null, budget;
    let keepLockUnconfirmed = false;
    try {
      const expected = job.source === "gemini-web" && job.resumeSessionId;
      if (job.source === "gemini-web") {
        const {cwd,project} = await this.projects.resolve(job.projectId, {callerId:job.callerId});
        if (job.registrationId!==project.registrationId) throw Error("任务等待期间项目已重新登记");
        if (job.harnessBudget) {
          budget=await accessProject(this,{id:job.callerId,allowedProjects:[job.projectId]},job.projectId);
          if (job.budgetRevision && job.budgetRevision!==budget.revision) throw Error("任务等待期间授权或预算已变化，请在本机核对");
        }
        if (!sameRoot(cwd, job.executionCwd || job.cwd) || job.sandbox !== "read-only") throw Error("派单项目目录或只读授权已变化");
        if (expected) await verifyRollout(expected, cwd, rawEnv);
      }
      const cap = await (this.options.probe || probe)("codex", { env: rawEnv });
      const evidence = job.literature && await prepareEvidence(this.dir, job, rawEnv,{
        signal:entry.controller.signal,
        recheck:async()=>{
          const {cwd,project}=await this.projects.resolve(job.projectId,{callerId:job.source==="gemini-web"?job.callerId:"*",requiredSandbox:"read-only"});
          if(project.registrationId!==job.registrationId||!sameRoot(cwd,job.cwd))throw Error("文献任务的项目登记已变化");
          await budget?.recheck();
        },
      });
      if (budget) await budget.recheck();
      const timeoutMs = executionTimeoutMs(job.longTask?.policy, this.options.jobTimeoutMs);
      if (job.longTask) {
        await this.mutateJobs(jobs => {
          const current = jobs.find(j => j.jobId === job.jobId);
          if (current?.status !== "running" || current.workerInstanceId !== this.workerInstanceId) {
            throw Error("长任务执行归属已变化");
          }
          current.startedAt = current.updatedAt = now();
          job.longTask = current.longTask = startLongTask(job.longTask.policy, current.startedAt);
        });
      }
      if (budget) await startOperation(budget,"job",job.jobId);
      const result = await runner(
        {
          jobId: job.jobId,
          source: job.source,
          whipCount: 0,
          cwd: job.cwd,
          executionCwd: job.executionCwd,
          sandbox: job.sandbox,
          model: job.model,
          reasoningEffort: job.reasoningEffort,
          resumeSessionId: job.resumeSessionId,
          threadId: job.codexSessionId,
          images: evidence?.images,
        },
        evidence?.prompt ?? job.prompt,
        {
          ...this.options,
          dir: this.dir,
          env: rawEnv,
          cap,
          logFile,
          signal: entry.controller.signal,
          timeoutMs,
          deadlineAt: job.longTask?.deadlineAt,
          cancelVerifyTimeoutMs: this.options.cancelVerifyTimeoutMs ?? 4000,
          onSpawn: (pid) => {
            entry.childPid = pid;
            if (pid) {
              const registered=flushing.then(async()=>{
                if (entry.lockId && !await this.workspaceLocks.update(entry.lockId,{childPid:pid}))
                  throw Error("无法确认工作区占用，未提交任务");
                await this.mutateJobs(jobs=>{
                  const cur=jobs.find(j=>j.jobId===job.jobId);
                  if (cur?.status!=="running" || cur.workerInstanceId!==this.workerInstanceId)
                    throw Error("执行实例已改变，未提交任务");
                  cur.childPid=pid;
                  cur.updatedAt=now();
                });
              });
              flushing=registered.catch(()=>{});
              return registered;
            }
          },
          onThread: async (threadId) => {
            if (expected && threadId !== expected) throw Error("Codex 返回的对话 ID 与指定对话不一致");
            await this.threadLeases.acquire({
              threadId,
              kind: "bridge_job",
              ownerPid: process.pid,
              ownerInstanceId: this.workerInstanceId,
              jobId: job.jobId,
              cwd: job.executionCwd || job.cwd,
              label: job.title || job.goal,
              excludeJobId: job.jobId,
            });
            await this.mutateJobs((jobs) => {
              const cur = jobs.find((j) => j.jobId === job.jobId);
              if (cur && !TERMINAL_STATUSES.has(cur.status)) {
                cur.codexSessionId = threadId;
                cur.updatedAt = now();
              }
            });
          },
          onEvent: (type, text, progress) => {
            const stamp = now();
            if (progress === true) lastProgressAt = stamp;
            totalEvents++;
            lastEventAt = stamp;
            lastEventType = type;
            eventBuffer.push({ ts: stamp, type, text: String(text).slice(0, 4000) });
            if (eventBuffer.length > LIMITS.maxEventsPerJob) eventBuffer.shift();
            scheduleEventFlush();
          },
        }
      );

      if (expected && result.threadId !== expected) throw Error("Codex 未确认续接指定对话");
      const detectedChanges =
        this.options.checkGitChanges !== false
          ? await detectGitChanges(job.executionCwd || job.cwd, rawEnv)
          : { checked: false };

      const secrets = this.getSecrets();
      const sanitizedSummary = redactText(result.response || "", {
        projectRoot: job.cwd,
        extraSecrets: secrets,
        maxChars: 4000,
      });
      const executedTests = redactTestCommands(result.executedTests || [], {
        projectRoot: job.cwd,
        extraSecrets: secrets,
      });

      terminalUpdate = {
        status: "succeeded",
        ...(evidence && {
          evidencePacket: parseEvidencePacket(result.response, evidence),
          paperVersion: evidence.version, evidencePages: evidence.pages,
          codexInputTokens: result.codexInputTokens,
        }),
        exitCode: result.exitCode ?? 0,
        codexSessionId: result.threadId || job.codexSessionId,
        rawResponse: (result.response || "").slice(0, LIMITS.maxStoredResponseChars),
        ...(job.source==="gemini-web" && result.response?.length>4000 && {
          desktopResponse:redactText(result.response,{projectRoot:job.cwd,extraSecrets:secrets,maxChars:LIMITS.maxStoredResponseChars})
        }),
        sanitizedSummary,
        critiqueExcerpt: critiqueExcerpt(result.response || "")?.slice(0, LIMITS.maxModelResponseChars),
        executedTests,
        detectedChanges,
        ...(result.tokenUsage ? { tokenUsage: result.tokenUsage } : {}),
        needsHumanAction: false,
        humanActionReason: undefined,
        error: undefined,
      };
    } catch (err) {
      const secrets = this.getSecrets();
      const message = err?.message || String(err);
      const isCancelled = Boolean(err?.cancelled);
      const cancelConfirmed = err?.cancelConfirmed !== false;

      if (!cancelConfirmed) {
        keepLockUnconfirmed = true;
        const reason = `Cancellation/timeout was triggered, but child process tree exit could not be confirmed (${message}); workspace lock retained.`;
        if (entry.lockId) {
          await this.workspaceLocks
            .update(entry.lockId, {
              cancelUnconfirmed: true,
              ...(entry.childPid ? { childPid: entry.childPid } : {}),
            })
            .catch(() => {});
        }
        terminalUpdate = {
          keepRunningUnconfirmed: true,
          cancelRequested: true,
          cancelConfirmed: false,
          needsHumanAction: true,
          humanActionReason: reason,
          error: reason,
          sanitizedSummary: redactError(reason, { projectRoot: job.cwd, extraSecrets: secrets }),
        };
      } else if (isCancelled) {
        terminalUpdate = {
          status: "cancelled",
          cancelRequested: true,
          cancelConfirmed: true,
          exitCode: err?.exitCode ?? null,
          ...(err?.threadId && job.source !== "gemini-web" ? { codexSessionId: err.threadId } : {}),
          needsHumanAction: false,
          humanActionReason: undefined,
          error: message,
          sanitizedSummary: redactError(message, { projectRoot: job.cwd, extraSecrets: secrets }),
        };
      } else {
        const uncertain = job.sandbox !== "read-only";
        terminalUpdate = {
          status: "failed",
          exitCode: err?.exitCode ?? null,
          ...(err?.threadId && job.source !== "gemini-web" ? { codexSessionId: err.threadId } : {}),
          ...(uncertain ? { indeterminateMutation: true } : {}),
          needsHumanAction: uncertain,
          ...(uncertain
            ? { humanActionReason: "Writable task failed after start; inspect workspace diff before retrying." }
            : {}),
          error: message,
          sanitizedSummary: redactError(message, { projectRoot: job.cwd, extraSecrets: secrets }),
          executedTests: redactTestCommands(err?.executedTests || [], {
            projectRoot: job.cwd,
            extraSecrets: secrets,
          }),
        };
      }
    } finally {
      clearTimeout(eventFlushTimer);
      flushEvents();
      await flushing.catch(() => {});

      const stamp = now();
      let finalizedRecord = null;
      await this.mutateJobs((jobs) => {
        const cur = jobs.find((j) => j.jobId === job.jobId);
        if (!cur) return;
        cur.logStatus = {
          available: totalEvents > 0 || Boolean(cur.logStatus?.available),
          eventCount: Math.max(totalEvents, cur.logStatus?.eventCount || 0),
          truncated: totalEvents > LIMITS.maxEventsPerJob,
          logFile,
          ...(lastEventAt ? { lastEventAt } : {}),
          ...(lastEventType ? { lastEventType } : {}),
        };
        if (terminalUpdate?.keepRunningUnconfirmed) {
          cur.status = "running";
          cur.cancelRequested = true;
          cur.cancelConfirmed = false;
          cur.needsHumanAction = true;
          cur.humanActionReason = terminalUpdate.humanActionReason;
          cur.error = terminalUpdate.error;
          cur.sanitizedSummary = terminalUpdate.sanitizedSummary;
          cur.updatedAt = stamp;
          return;
        }
        if (terminalUpdate) {
          Object.assign(cur, terminalUpdate, { finishedAt: stamp, updatedAt: stamp });
          if (cur.humanActionReason === undefined) delete cur.humanActionReason;
          if (cur.error === undefined) delete cur.error;
          if (TERMINAL_STATUSES.has(cur.status)) finalizedRecord = structuredClone(cur);
        }
      });

      if (finalizedRecord) {
        const sig = JobSignalSchema.parse({
          jobId: finalizedRecord.jobId,
          ...(finalizedRecord.sessionId ? { sessionId: finalizedRecord.sessionId } : {}),
          whipCount: 0,
          status: mapServiceStatusToLegacy(finalizedRecord.status),
          driver: "exec",
          ...(finalizedRecord.indeterminateMutation ? { indeterminateMutation: true } : {}),
          finishedAt: finalizedRecord.finishedAt || stamp,
          error: finalizedRecord.error ?? null,
        });
        await atomicJSON(signalFile(this.dir, sig.jobId, 0), sig).catch(() => {});
      }

      if (!keepLockUnconfirmed) {
        await this.threadLeases.release({ jobId: job.jobId }).catch(() => {});
        if (entry.lockId) {
          await this.workspaceLocks.release({ lockId: entry.lockId }).catch(() => {});
        }
      }
    }
  }

  /**
   * Cancel a job controlled by the requesting actor (or local admin).
   * Verifies child process tree termination on Windows before reporting cancelled.
   */
  async cancelJob(jobId, { actorController, actorCallerId, reason = "Cancelled by controller", isLocalAdmin = false } = {}) {
    safeId(jobId);
    const job = await this.getJob(jobId);
    if (!job) throw new Error(`Job not found: ${jobId}`);

    if (!isLocalAdmin) {
      if (actorController && job.controller !== actorController) {
        const err = new Error(
          `Job ${jobId} is controlled by ${job.controller} (read-only from ${actorController}: 查得到，但不能接管). Explicit local handoff is required.`
        );
        err.code = "FORBIDDEN";
        throw err;
      }
      if (actorCallerId && job.source === "gemini-web" && job.callerId !== actorCallerId) {
        const err = new Error("Not authorized to cancel this task");
        err.code = "FORBIDDEN";
        throw err;
      }
    }

    if (TERMINAL_STATUSES.has(job.status)) {
      return { job, cancelConfirmed: true, alreadyFinished: true };
    }

    if (job.status === "queued" || job.status === "awaiting_approval") {
      const updated = await this.mutateJobs((jobs) => {
        const cur = jobs.find((j) => j.jobId === jobId);
        if (!cur) throw new Error(`Job not found: ${jobId}`);
        if (cur.status !== "queued" && cur.status !== "awaiting_approval") return null;
        const stamp = now();
        cur.status = "cancelled";
        cur.cancelRequested = true;
        cur.cancelConfirmed = true;
        cur.needsHumanAction = false;
        delete cur.humanActionReason;
        cur.error = reason;
        cur.finishedAt = stamp;
        cur.updatedAt = stamp;
        return cur;
      });
      if (updated) {
        this.#notifyWaiters(jobId);
        return { job: updated, cancelConfirmed: true };
      }
    }

    // Running job
    await this.mutateJobs((jobs) => {
      const cur = jobs.find((j) => j.jobId === jobId);
      if (cur && !TERMINAL_STATUSES.has(cur.status)) {
        cur.cancelRequested = true;
        cur.updatedAt = now();
      }
    });

    const entry = this.active.get(jobId);
    if (!entry) {
      const latest = await this.getJob(jobId);
      if (latest && TERMINAL_STATUSES.has(latest.status)) {
        return { job: latest, cancelConfirmed: true, alreadyFinished: true };
      }
      return {
        job: latest,
        cancelConfirmed: false,
        warning: "Running job belongs to another process or unconfirmed owner; occupation retained.",
      };
    }

    entry.controller.abort(new Error(reason));
    await entry.done;
    const latest = await this.getJob(jobId);
    const confirmed = latest?.status === "cancelled" && latest?.cancelConfirmed !== false;
    return {
      job: latest,
      cancelConfirmed: confirmed,
      ...(confirmed ? {} : { warning: latest?.humanActionReason || "Cancellation was not confirmed stopped." }),
    };
  }

  /**
   * Explicit local controller handoff:
   * Atomically transfers control to another controller with local user confirmation.
   * NEVER spawns any Codex subprocess.
   */
  async handoffController({ jobId, toController, confirmedBy, reason }) {
    safeId(jobId);
    const target = CONTROLLER_KIND_ENUM.parse(toController);
    const confirmer = String(confirmedBy || "").trim();
    if (!confirmer) {
      throw new Error("Explicit local user confirmation (confirmedBy) is required to hand off task control");
    }
    return this.mutateJobs((jobs) => {
      const cur = jobs.find((j) => j.jobId === jobId);
      if (!cur) throw new Error(`Job not found: ${jobId}`);
      if (cur.status === "running") {
        throw new Error("Cannot hand off control while task is actively running; wait for completion or cancel first");
      }
      const prev = cur.controller;
      if (prev === target) {
        return { job: cur, changed: false };
      }
      const stamp = now();
      cur.controller = target;
      cur.updatedAt = stamp;
      cur.handoffHistory.push({
        from: prev,
        to: target,
        confirmedBy: confirmer.slice(0, 120),
        ...(reason ? { reason: String(reason).slice(0, 400) } : {}),
        ts: stamp,
      });
      return { job: cur, changed: true };
    });
  }

  async #resolveRemoteAuthorizedRecord(jobId, principal) {
    safeId(jobId);
    if (!principal?.id) {
      const err = new Error("Unauthorized");
      err.code = "UNAUTHORIZED";
      throw err;
    }

    const deny = () => {
      const err = new Error("Task not found or access denied");
      err.code = "FORBIDDEN";
      return err;
    };

    const allowedProjects = principal.allowedProjects || [];
    const crossEntryProjects = principal.canReadCrossEntryProjects ?? allowedProjects;
    const canAccessProject = (pid) => Boolean(pid && (allowedProjects.includes("*") || allowedProjects.includes(pid)));
    const canReadCrossEntry = (pid) =>
      Boolean(pid && canAccessProject(pid) && (crossEntryProjects.includes("*") || crossEntryProjects.includes(pid)));

    const serviceJob = await this.getJob(jobId);
    if (serviceJob) {
      if (!canAccessProject(serviceJob.projectId)) throw deny();
      if (serviceJob.source === "gemini-web") {
        // Strict caller isolation: another remote caller CANNOT view someone else's task.
        if (serviceJob.callerId !== principal.id) throw deny();
        const current = await this.projects.resolve(serviceJob.projectId, {callerId: principal.id}).catch(() => null);
        if (!current || serviceJob.registrationId!==current.project.registrationId || !sameRoot(serviceJob.cwd,current.cwd)) throw deny();
      } else {
        // Cross-entry read (e.g. AGY job queried from Gemini web)
        if (!canReadCrossEntry(serviceJob.projectId)) throw deny();
        const current = await this.projects.resolve(serviceJob.projectId,{callerId:principal.id}).catch(()=>null);
        if (!current?.project.allowCrossEntryRead || serviceJob.registrationId!==current.project.registrationId ||
            (await this.projects.findByCwd(serviceJob.cwd))?.id!==current.project.id) throw deny();
      }
      return { kind: "service", job: serviceJob };
    }

    // Fallback: check legacy AGY jobs.json ONLY if it maps cleanly to an authorized registered project
    const legacyJobs = await this.store.jobs().catch(() => []);
    const legacy = legacyJobs.find((j) => j.jobId === jobId);
    if (!legacy) throw deny();
    if (legacy.changeRequest) {
      const {callerId,projectId} = legacy.changeRequest;
      if (callerId !== principal.id || legacy.projectId!==projectId) throw deny();
      const ctx = await accessProject(this,principal,projectId,{writable:true}).catch(()=>null);
      if (!ctx || !sameRoot(ctx.root,legacy.cwd) || ctx.revision!==legacy.changeRequest.revision) throw deny();
      return {kind:"legacy",job:legacy,projectId,ctx};
    }
    const matchedProj = await this.projects.findByCwd(legacy.cwd);
    if (!matchedProj || matchedProj.allowCrossEntryRead === false ||
        legacy.registrationId && legacy.registrationId!==matchedProj.registrationId) throw deny();
    if (!canReadCrossEntry(matchedProj.id)) throw deny();
    const current=await this.projects.resolve(matchedProj.id,{callerId:principal.id}).catch(()=>null);
    if (!current || current.project.registrationId!==matchedProj.registrationId) throw deny();
    return { kind: "legacy", job: legacy, projectId: matchedProj.id };
  }

  async getTaskStatusForRemote(jobId, principal) {
    const rec = await this.#resolveRemoteAuthorizedRecord(jobId, principal);
    const secrets = this.getSecrets();
    if (rec.kind === "service") {
      const j = rec.job;
      const isController = j.controller === "gemini-web" && j.callerId === principal.id;
      return {
        job_id: j.jobId,
        project_id: j.projectId,
        ...(j.longTask && { long_task:j.longTask }),
        status: j.status,
        stage: j.status,
        source: j.source,
        controller: j.controller,
        read_only_view: !isController,
        can_take_over: false,
        takeover_note: isController
          ? "Controlled by this web caller (read-only sandbox in v1)."
          : `查得到，但不能接管（当前控制方为 ${j.controller}，需本地用户显式确认移交）。`,
        codex_session_id: j.codexSessionId || null,
        created_at: j.createdAt,
        started_at: j.startedAt || null,
        updated_at: j.updatedAt,
        finished_at: j.finishedAt || null,
        needs_human_action: Boolean(j.needsHumanAction),
        human_action_reason: j.humanActionReason
          ? redactError(j.humanActionReason, { projectRoot: j.cwd, extraSecrets: secrets })
          : null,
        execution_count: j.executionCount,
        log_status: {
          available: Boolean(j.logStatus?.available),
          event_count: j.logStatus?.eventCount || 0,
          ...(j.logStatus?.lastEventAt ? { last_event_at: j.logStatus.lastEventAt } : {}),
          ...(j.logStatus?.lastEventType ? { last_event_type: j.logStatus.lastEventType } : {}),
        },
      };
    }

    const lj = rec.job;
    const status = mapLegacyStatusToService(lj.status);
    return {
      job_id: lj.jobId,
      project_id: rec.projectId,
      status,
      stage: status,
      source: lj.source || "agy",
      controller: lj.controller || "agy",
      ...(lj.changeRequest && await recordedVerification(rec.ctx,lj)),
      ...(lj.longTask && { long_task:lj.longTask }),
      read_only_view: true,
      can_take_over: false,
      takeover_note: lj.changeRequest ? "可查看原任务。修改或返工需要再次申请本机批准。" : "查得到，但不能接管（当前控制方为 agy，需本地用户显式确认移交）。",
      codex_session_id: lj.threadId || null,
      created_at: lj.startedAt,
      started_at: lj.startedAt,
      updated_at: lj.updatedAt,
      finished_at: lj.finishedAt || null,
      needs_human_action: Boolean(lj.indeterminateMutation || lj.needsHumanAction),
      human_action_reason: lj.indeterminateMutation
        ? "Legacy writable task ended with indeterminate state; inspect locally."
        : null,
      execution_count: 1,
      log_status: {
        available: (lj.eventCount || 0) > 0,
        event_count: lj.eventCount || 0,
      },
    };
  }

  async readPaperForRemote(jobId, principal, read) {
    const rec = await this.#resolveRemoteAuthorizedRecord(jobId, principal);
    const j = rec.job;
    if (rec.kind !== "service" || j.callerId !== principal.id || !j.evidencePacket || !j.paperVersion) {
      throw new Error("No completed evidence packet accessible for this job");
    }
    const recheck=async()=>{
      const {project}=await this.projects.resolve(j.projectId,{callerId:principal.id});
      if(j.registrationId&&project.registrationId!==j.registrationId)throw Error("原文献项目登记已变化");
    };
    await recheck();
    const page = await readEvidencePage(this.dir, j.paperVersion, read, this.options.env || process.env,
      {registration:j.registrationId,recheck});
    if (page.content.type === "text") {
      page.content.text = redactText(page.content.text, { projectRoot: j.cwd, extraSecrets: this.getSecrets(), maxChars: 24000 });
    }
    return page;
  }

  async getTaskResultForRemote(jobId, principal) {
    const rec = await this.#resolveRemoteAuthorizedRecord(jobId, principal);
    const secrets = this.getSecrets();
    if (rec.kind === "service") {
      const j = rec.job;
      const isController = j.controller === "gemini-web" && j.callerId === principal.id;
      const base = {
        job_id: j.jobId,
        project_id: j.projectId,
        status: j.status,
        completed: TERMINAL_STATUSES.has(j.status),
        source: j.source,
        controller: j.controller,
        read_only_view: !isController,
        can_take_over: false,
        takeover_note: isController
          ? "Controlled by this web caller (read-only sandbox in v1)."
          : `查得到，但不能接管（当前控制方为 ${j.controller}，需本地用户显式确认移交）。`,
        codex_session_id: j.codexSessionId || null,
        started_at: j.startedAt || null,
        finished_at: j.finishedAt || null,
        needs_human_action: Boolean(j.needsHumanAction),
        human_action_reason: j.humanActionReason
          ? redactError(j.humanActionReason, { projectRoot: j.cwd, extraSecrets: secrets })
          : null,
        execution_count: j.executionCount,
      };
      if (!TERMINAL_STATUSES.has(j.status)) {
        return {
          ...base,
          summary: null,
          executed_tests: [],
          exit_code: null,
          error: null,
          message: "Task is not finished yet; final result is not available.",
        };
      }
      if (j.evidencePacket && j.paperVersion) {
        await this.projects.resolve(j.projectId, { callerId: principal.id });
        const clean = text => redactText(text, { projectRoot: j.cwd, extraSecrets: secrets });
        const packet = j.evidencePacket;
        return { ...base, evidence: {
          version: j.paperVersion, inspected_pages: j.evidencePages, codex_input_tokens: j.codexInputTokens ?? null,
          conclusion: clean(packet.conclusion), cannot_support: clean(packet.cannot_support),
          citations: packet.citations.map(c => ({ page: c.page, locator: clean(c.locator), excerpt: clean(c.excerpt) })),
        } };
      }
      const summary =
        j.sanitizedSummary !== undefined
          ? redactText(j.sanitizedSummary, { projectRoot: j.cwd, extraSecrets: secrets, maxChars: 4000 })
          : redactText(j.rawResponse || j.error || "", { projectRoot: j.cwd, extraSecrets: secrets, maxChars: 4000 });
      return {
        ...base,
        summary,
        executed_tests: redactTestCommands(j.executedTests || [], { projectRoot: j.cwd, extraSecrets: secrets }),
        exit_code: j.exitCode ?? null,
        error: j.error ? redactError(j.error, { projectRoot: j.cwd, extraSecrets: secrets }) : null,
        detected_changes: j.detectedChanges
          ? {
              checked: j.detectedChanges.checked,
              has_changes: j.detectedChanges.hasChanges ?? null,
              summary: j.detectedChanges.summary || null,
              files: (j.detectedChanges.files || []).map((f) =>
                redactText(f, { projectRoot: j.cwd, extraSecrets: secrets, maxChars: 200 })
              ),
            }
          : null,
      };
    }

    const lj = rec.job;
    const status = mapLegacyStatusToService(lj.status);
    const done = TERMINAL_STATUSES.has(status);
    const base = {
      job_id: lj.jobId,
      project_id: rec.projectId,
      status,
      completed: done,
      source: lj.source || "agy",
      controller: lj.controller || "agy",
      ...(lj.changeRequest && await recordedVerification(rec.ctx,lj)),
      read_only_view: true,
      can_take_over: false,
      takeover_note: lj.changeRequest ? "可查看原任务。修改或返工需要再次申请本机批准。" : "查得到，但不能接管（当前控制方为 agy，需本地用户显式确认移交）。",
      codex_session_id: lj.threadId || null,
      started_at: lj.startedAt || null,
      finished_at: lj.finishedAt || null,
      needs_human_action: Boolean(lj.indeterminateMutation || lj.needsHumanAction),
      human_action_reason: lj.indeterminateMutation ? "Inspect workspace diff locally." : null,
      execution_count: 1,
    };
    if (!done) {
      return {
        ...base,
        summary: null,
        executed_tests: [],
        exit_code: null,
        error: null,
        message: "Task is not finished yet; final result is not available.",
      };
    }
    return {
      ...base,
      summary: redactText(lj.lastResponse || lj.error || "", {
        projectRoot: lj.cwd,
        extraSecrets: secrets,
        maxChars: 4000,
      }),
      executed_tests: [],
      exit_code: lj.changeRequest ? lj.exitCode ?? null : status === "succeeded" ? 0 : null,
      error: lj.error ? redactError(lj.error, { projectRoot: lj.cwd, extraSecrets: secrets }) : null,
      detected_changes: null,
    };
  }

  /**
   * Project a ServiceJob into AGY's JobDetailSchema shape for `codex_status` / `codex_trace`.
   */
  toAgyJobDetail(job) {
    const legacyStatus = mapServiceStatusToLegacy(job.status);
    const canTakeOver = job.controller === "agy";
    const takeoverNote = canTakeOver
      ? "Controlled by agy."
      : `查得到，但不能接管（当前控制方为 ${job.controller}，需本地用户显式确认移交）。`;
    const responseText = job.rawResponse ?? job.sanitizedSummary;
    return JobDetailSchema.parse({
      jobId: job.jobId,
      ...(job.longTask && { longTask: job.longTask }),
      ...(job.workOrderId ? { workOrderId: job.workOrderId } : {}),
      ...(job.sessionId ? { sessionId: job.sessionId } : {}),
      ...(job.workerInstanceId ? { ownerInstanceId: job.workerInstanceId } : {}),
      agentName: job.source === "gemini-web" ? "codex-remote" : "codex",
      driver: "exec",
      ...(job.codexSessionId ? { threadId: job.codexSessionId } : {}),
      ...(job.resumeSessionId ? { resumedFromLocalThreadId: job.resumeSessionId } : {}),
      title: job.title || job.goal.slice(0, 100),
      cwd: job.cwd,
      status: legacyStatus,
      whipCount: 0,
      model: job.model || "",
      reasoningEffort: job.reasoningEffort || "high",
      sandbox: job.sandbox,
      ...(job.indeterminateMutation ? { indeterminateMutation: true } : {}),
      startedAt: job.startedAt || job.createdAt,
      updatedAt: job.updatedAt,
      ...(job.finishedAt ? { finishedAt: job.finishedAt } : {}),
      ...(job.error ? { error: job.error } : {}),
      eventCount: job.logStatus?.eventCount ?? job.events.length,
      ...(job.events.length ? { lastEventText: job.events.at(-1).text } : {}),
      ...(job.tokenUsage ? { tokenUsage: job.tokenUsage } : {}),
      ...(job.projectId ? { projectId: job.projectId } : {}),
      source: job.source,
      controller: job.controller,
      serviceStatus: job.status,
      ...(job.requestId ? { requestId: job.requestId } : {}),
      ...(job.exitCode !== undefined ? { exitCode: job.exitCode } : {}),
      executionCount: job.executionCount,
      canTakeOver,
      takeoverNote,
      needsHumanAction: job.needsHumanAction,
      ...(job.humanActionReason ? { humanActionReason: job.humanActionReason } : {}),
      logStatus: job.logStatus,
      events: job.events,
      prompts: [{ whipCount: 0, text: job.prompt, ts: job.createdAt }],
      turns: [
        {
          round: 0,
          prompt: job.prompt,
          startedAt: job.startedAt || job.createdAt,
          ...(job.finishedAt ? { finishedAt: job.finishedAt } : {}),
          status: legacyStatus,
          ...(responseText !== undefined ? { response: responseText } : {}),
          ...(job.critiqueExcerpt ? { critiqueExcerpt: job.critiqueExcerpt } : {}),
          ...(job.error ? { error: job.error } : {}),
          eventCount: job.logStatus?.eventCount ?? job.events.length,
          ...(job.tokenUsage ? { tokenUsage: job.tokenUsage } : {}),
        },
      ],
      ...(responseText !== undefined ? { lastResponse: responseText } : {}),
      ...(job.critiqueExcerpt ? { critiqueExcerpt: job.critiqueExcerpt } : {}),
    });
  }

  async getJobForAgy(jobId, sessionId) {
    const job = await this.getJob(jobId);
    if (!job) return null;
    // Preserve AGY-to-AGY session isolation, while allowing AGY to inspect cross-entry web/local jobs by ID
    if (sessionId !== undefined && job.sessionId && job.sessionId !== sessionId) {
      return null;
    }
    return this.toAgyJobDetail(job);
  }

  async listJobsForAgy({ sessionId, scope = "all" } = {}) {
    const jobs = await this.readJobs();
    const filtered =
      scope === "all"
        ? jobs
        : jobs.filter((j) => (sessionId ? j.sessionId === sessionId : false));
    return filtered.map((j) => this.toAgyJobDetail(j));
  }

  async auditRemote({ callerId, method, tool, projectId, jobId, status, statusCode, detail, payloadBytes }) {
    const secrets = this.getSecrets();
    const record = RemoteAuditRecordSchema.parse({
      payloadBytes,
      id: crypto.randomUUID(),
      ts: now(),
      ...(callerId ? { callerId: String(callerId).slice(0, 120) } : {}),
      method: String(method || "POST").slice(0, 32),
      ...(tool ? { tool: String(tool).slice(0, 80) } : {}),
      ...(projectId ? { projectId: String(projectId).slice(0, 80) } : {}),
      ...(jobId ? { jobId: String(jobId).slice(0, 160) } : {}),
      status,
      ...(typeof statusCode === "number" ? { statusCode } : {}),
      ...(detail ? { detail: redactText(detail, { extraSecrets: secrets, maxChars: 400 }) } : {}),
    });
    await fs.mkdir(this.dir, { recursive: true });
    await withLock(this.auditFile, () =>
      fs.appendFile(this.auditFile, JSON.stringify(record) + "\n", { mode: 0o600 })
    );
    return record;
  }

  async readAuditLogs(limit = 100) {
    const out = [];
    try {
      const raw = await fs.readFile(this.auditFile, "utf8");
      for (const line of raw.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          out.push(RemoteAuditRecordSchema.parse(JSON.parse(line)));
        } catch {}
      }
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    return out.slice(-limit).reverse();
  }

  async dispose({ abortActive = false } = {}) {
    this.stopped = true;
    if (this.pumpImmediate) {
      clearImmediate(this.pumpImmediate);
      this.pumpImmediate = null;
      this.pumpScheduled = false;
    }
    if (this.pumpPromise) {
      await this.pumpPromise.catch(() => {});
    }
    const entries = [...this.active.values()];
    if (abortActive) {
      for (const entry of entries) {
        entry.controller.abort(new Error("JobService shutting down"));
      }
    }
    if (entries.length) {
      await Promise.allSettled(entries.map((e) => e.done));
    }
    if (this.pumpImmediate) {
      clearImmediate(this.pumpImmediate);
      this.pumpImmediate = null;
      this.pumpScheduled = false;
    }
    if (this.pumpPromise) {
      await this.pumpPromise.catch(() => {});
    }
  }
}
