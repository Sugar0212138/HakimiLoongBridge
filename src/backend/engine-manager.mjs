import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { enforceSandbox, HOP_ENV_VAR, BRIDGE_CALLER_ENV_VAR, LIMITS, JobDetailSchema } from "../shared/schemas.mjs";
import { applyProxyEnv, probe, childEnvironment } from "./capabilities.mjs";
import { now, findJob, assertThreadFree } from "./storage.mjs";
import {adapter} from "./adapter-access.mjs";
import { resolveSession } from "./board-store.mjs";
import { createWorktree } from "./worktree.mjs";
import { AppServer } from "./engine-appserver.mjs";
import { runExec } from "./engine-exec.mjs";
import { FrictionStore } from "./friction-store.mjs";
import { readRolloutTokenUsage } from "./local-sessions.mjs";
import { TurnControl } from "./turn-control.mjs";
import { ThreadLeaseStore } from "./thread-leases.mjs";
import { WorkspaceLockStore } from "./workspace-lock.mjs";
import { removableHistory } from "./work-orders.mjs";
import { ProjectRegistry } from "./project-registry.mjs";
import { LongTaskPolicySchema } from "../shared/schemas.mjs";
import { startLongTask } from "../shared/long-task.mjs";

const boardScript = fileURLToPath(new URL("./board-mcp.mjs", import.meta.url));
const reverseScript = fileURLToPath(new URL("./agy-server.mjs", import.meta.url));
const usageCounters = ["inputTokens", "cachedInputTokens", "cacheWriteInputTokens", "outputTokens", "reasoningOutputTokens", "totalTokens"];
function subtractUsage(current, base) {
  if (!current) return undefined;
  if (!base) return current;
  return {
    ...current,
    inputTokens: Math.max(0, (current.inputTokens || 0) - (base.inputTokens || 0)),
    cachedInputTokens: Math.max(0, (current.cachedInputTokens || 0) - (base.cachedInputTokens || 0)),
    cacheWriteInputTokens: Math.max(0, (current.cacheWriteInputTokens || 0) - (base.cacheWriteInputTokens || 0)),
    outputTokens: Math.max(0, (current.outputTokens || 0) - (base.outputTokens || 0)),
    reasoningOutputTokens: Math.max(0, (current.reasoningOutputTokens || 0) - (base.reasoningOutputTokens || 0)),
    totalTokens: Math.max(0, (current.totalTokens || 0) - (base.totalTokens || 0)),
  };
}
function ensureLegacyTurns(job) {
  if (Array.isArray(job.turns) && job.turns.length) return job.turns;
  const legacy = [];
  const prompts = Array.isArray(job.prompts) ? job.prompts : [];
  for (let i = 0; i < prompts.length; i++) {
    const p = prompts[i];
    const isLast = i === prompts.length - 1;
    legacy.push({
      round: p.whipCount ?? i,
      prompt: p.text,
      startedAt: p.ts || job.startedAt,
      ...(isLast && job.finishedAt ? { finishedAt: job.finishedAt } : {}),
      status: isLast ? job.status : "completed",
      ...(isLast && job.lastResponse ? { response: job.lastResponse } : {}),
      ...(isLast && job.critiqueExcerpt ? { critiqueExcerpt: job.critiqueExcerpt } : {}),
      ...(isLast && job.error ? { error: job.error } : {}),
      eventCount: isLast ? (job.eventCount || 0) : 0,
      ...(isLast && job.tokenUsage ? { tokenUsage: job.tokenUsage } : {}),
    });
  }
  job.turns = legacy;
  return job.turns;
}
export function critiqueExcerpt(text) {
  return /^##[ \t]+(?:Plan Critique & Risks|Critique)[ \t]*\r?\n([\s\S]*?)(?=\r?\n#{1,2}[ \t]+|(?![\s\S]))/im.exec(text)?.[1].trim() || undefined;
}
export class EngineManager {
  constructor(store, options = {}) {
    this.store = store; this.options = options;
    this.friction = options.friction || new FrictionStore(store.dir);
    this.app = options.app || new AppServer(options);
    this.ownerInstanceId = options.ownerInstanceId || randomUUID();
    this.turnControl = options.turnControl ?? new TurnControl(store.dir, this.ownerInstanceId);
    this.threadLeases = options.threadLeases ?? new ThreadLeaseStore(store.dir);
    this.workspaceLocks = options.workspaceLocks ?? new WorkspaceLockStore(store.dir);
    this.projects = options.projects ?? new ProjectRegistry(store.dir);
    this.reservations = new Set();
    this.live = new Map(); this.state = "idle"; this.driver = "none";
    this.disposed = false;
    this.quotaProbe = null;
    this.app.on?.("lost", e => {
      if (this.driver === "app-server") { this.state = "error"; this.lastError = e.message; }
    });
  }
  cap(refresh = false) { return (this.options.probe || probe)("codex", { env: this.options.env, refresh }); }
  info(mode, runningJobs = this.live.size) {
    return { configuredMode: mode, activeDriver: this.driver, state: this.state, runningJobs, pid: this.app.child?.pid,
      fallbackReason: this.fallbackReason, lastError: this.lastError };
  }
  startTurnControl() {
    if (this.turnControlStarted) return;
    this.turnControl.start(req => this.handleAbortRequest(req));
    this.turnControlStarted = true;
  }
  async stopTurns(reason) {
    if (this.reservations.size) await Promise.allSettled([...this.reservations].map(reservation => reservation.ready));
    this.turnControl.stop();
    this.turnControlStarted = false;
    const entries = [...this.live.values()];
    for (const entry of entries) entry.controller.abort(new Error(reason));
    if (entries.length) await Promise.allSettled(entries.map(entry => entry.done));
    this.app.stop?.();
  }
  async dispose() {
    this.disposed = true;
    await this.stopTurns("Bridge transport closed");
  }
  async control(action) {
    if(action!=="stop")await adapter(this.store.dir,"codex");
    if (action === "stop") {
      await this.stopTurns("Engine stopped by overseer");
    } else if (this.live.size && action !== "connect") throw new Error("Wait for or abort active turns before switching engines");
    if (action === "reconnect" || action === "switch_exec") this.app.stop();
    this.fallbackReason = undefined; this.lastError = undefined;
    if (action === "stop") { this.driver = "none"; this.state = "idle"; return; }
    if (action.startsWith("switch_")) await this.store.updateSettings({ engineMode: action === "switch_exec" ? "exec" : "app-server" });
    const { engineMode, proxyUrl } = await this.store.settings();
    const cap = await this.cap(action === "reconnect");
    this.state = "starting";
    try {
      if (engineMode !== "exec") {
        try { await this.app.connect(cap, applyProxyEnv(this.options.env || process.env, proxyUrl)); this.driver = "app-server"; this.state = "ready"; return; }
        catch (e) { if (engineMode === "app-server") throw e; this.fallbackReason = e.message; }
      }
      if (!cap.flags.exec) throw new Error("Codex exec unavailable");
      this.driver = "exec"; this.state = this.fallbackReason ? "degraded" : "ready";
    } catch (e) { this.driver = "none"; this.state = "error"; this.lastError = e.message; throw e; }
  }
  async applyLongTask(job, requested, fromAgy) {
    const project = await this.projects.findByCwd(job.cwd);
    const policy = requested !== undefined ? LongTaskPolicySchema.nullable().parse(requested) :
      fromAgy ? await this.projects.takeNextAgyTask(project) : project?.longTask;
    if (project) {
      job.projectId = project.id;
      job.registrationId = project.registrationId;
    }
    if (policy) job.longTask = {policy};
    else delete job.longTask;
  }
  async dispatch(args) {
    childEnvironment("antigravity", this.options.env);
    const settings = await this.store.settings();
    const {plan,version:adapterVersion}=await adapter(this.store.dir,"codex",{mode:args.engine||settings.engineMode});
    const {mode}=plan;
    const grant = enforceSandbox(args.sandbox, settings.sandbox);
    const stamp = now(), threadId = args.resume_local_thread_id;
    const lifecycle = args.lifecycle;
    if (lifecycle && grant.downgraded) throw Error("本机授权已变化，不能派发修改任务");
    if (threadId && !lifecycle && (await this.store.jobs()).some(j=>j.changeRequest && j.threadId===threadId)) {
      throw Error("修改申请的会话需按原证据申请返工");
    }
    const job = { jobId: randomUUID(), ...(args.work_order_id && { workOrderId: args.work_order_id }), sessionId: args.session_id && resolveSession(args.session_id), agentName: args.agent_name || "codex",
      title: args.title || args.prompt.slice(0, 100), cwd: path.resolve(args.cwd || process.cwd()), mode,
      driver:plan.driver,adapterVersion,model: args.model ?? settings.model,
      sandbox: grant.sandbox, sandboxDowngraded: grant.downgraded, reasoningEffort: args.reasoning_effort || settings.reasoningEffort,
      threadId, resumedFromLocalThreadId: threadId, updatedAt: stamp, startedAt: stamp,
      events: [], prompts: [], turns: [], whipCount: 0, eventCount: 0, status: "running", ownerPid: process.pid, ownerInstanceId: this.ownerInstanceId,
      preferWorktree: args.worktree ?? true, requireCritique: args.require_critique ?? true,
      developerInstructions: args.developer_instructions };
    if (lifecycle) Object.assign(job,{source:"gemini-web",controller:"gemini-web",
      changeRequest:lifecycle.changeRequest,projectId:lifecycle.changeRequest.projectId});
    if (job.sessionId && args.enable_board !== false) job.boardConfig = { command: process.execPath,
      args: [boardScript, "--data-dir", this.store.dir, "--session", job.sessionId, "--agent", job.agentName] };
    this.addPrompt(job, args.prompt);
    job.turns.push({ round: 0, prompt: args.prompt.slice(0, LIMITS.maxStoredPromptChars), startedAt: stamp, status: "running", eventCount: 0 });
    return this.reserve(job.jobId, async () => {
      return this.store.mutateJobs(async jobs => {
        assertThreadFree(jobs, threadId);
        if (threadId && !lifecycle && jobs.some(j=>j.changeRequest && j.threadId===threadId))
          throw Error("修改申请的会话需按原证据申请返工");
        if (threadId) {
          await this.threadLeases.acquire({
            threadId,
            kind: "bridge_job",
            ownerPid: process.pid,
            ownerInstanceId: this.ownerInstanceId,
            jobId: job.jobId,
            cwd: job.cwd,
            label: job.title,
          });
        }
        if (job.sandbox !== "read-only") {
          try {
            await this.workspaceLocks.acquire({
              workspaceDir: job.cwd,
              jobId: job.jobId,
              ownerPid: process.pid,
              ownerInstanceId: this.ownerInstanceId,
              controller: job.controller || "agy",
              excludeJobId: job.jobId,
            });
          } catch (lockErr) {
            if (threadId) await this.threadLeases.release({ jobId: job.jobId }).catch(() => {});
            throw lockErr;
          }
        }
        // Do not consume a one-shot policy when the workspace or session is busy.
        try {
          await this.applyLongTask(job,args.long_task,args.fromAgy);
          if (lifecycle && job.projectId!==lifecycle.changeRequest.projectId) throw Error("项目已变化，请重新批准");
        } catch (err) {
          if (threadId) await this.threadLeases.release({jobId:job.jobId}).catch(()=>{});
          if (job.sandbox!=="read-only") await this.workspaceLocks.release({jobId:job.jobId}).catch(()=>{});
          throw err;
        }
        jobs.unshift(job);
        if (jobs.length>LIMITS.maxHistoryJobs) {
          const removable=await removableHistory(jobs.slice(LIMITS.maxHistoryJobs),this.options.workOrders);
          for (let i = jobs.length - 1; i >= LIMITS.maxHistoryJobs; i--)
            if (removable.has(jobs[i].jobId)) jobs.splice(i, 1);
        }
        return job;
      });
    }, args.prompt, args.wait_seconds, settings, async () => {
      if (job.workOrderId) {
        try { await this.options.workOrders?.syncFromJob(job); } catch { /* non-fatal; schedule must still run */ }
      }
      if (grant.downgraded) {
        await this.friction.recordSafe({
          source: "auto",
          category: "sandbox_downgrade",
          severity: "medium",
          phase: "dispatch",
          summary: `请求沙箱 ${grant.requested} 被上限 ${grant.ceiling} 自动降级为 ${grant.sandbox}`,
          suggestion: "如确需写入权限，请在侧边栏设置中调高沙箱上限，或在工单草稿中放行。",
          jobId: job.jobId,
          workOrderId: job.workOrderId,
          sessionId: job.sessionId,
          driver: job.driver,
          sandbox: job.sandbox,
          cwd: job.cwd,
        });
      }
      return lifecycle;
    });
  }
  async whip(args) {
    childEnvironment("antigravity", this.options.env);
    const id = args.session_id !== undefined ? resolveSession(args.session_id) : undefined;
    const settings = await this.store.settings();
    return this.reserve(args.job_id, () => this.store.mutateJobs(async jobs => {
      const j = findJob(jobs, args.job_id, id);
      if (j.changeRequest) throw Error("修改申请需按原任务证据提交返工");
      if (j.status === "running") throw new Error("Job already has a running turn");
      if (!j.threadId) throw new Error("No resumable thread");
      const prepared=await adapter(this.store.dir,"codex",{mode:j.mode||settings.engineMode});
      j.adapterVersion=prepared.version;
      j.mode=prepared.plan.mode;
      assertThreadFree(jobs, j.threadId, j.jobId);
      await this.threadLeases.acquire({
        threadId: j.threadId,
        kind: "bridge_job",
        ownerPid: process.pid,
        ownerInstanceId: this.ownerInstanceId,
        jobId: j.jobId,
        cwd: j.executionCwd || j.cwd,
        label: j.title,
        excludeJobId: j.jobId,
      });
      // A previous process may have exited between terminal commit and
      // signal publication. Restore that round before advancing whipCount.
      await this.store.ensureSignal(j);
      ensureLegacyTurns(j);
      const grant = enforceSandbox(args.sandbox ?? j.sandbox, settings.sandbox);
      if (grant.sandbox !== "read-only") {
        try {
          await this.workspaceLocks.acquire({
            workspaceDir: j.cwd,
            jobId: j.jobId,
            ownerPid: process.pid,
            ownerInstanceId: this.ownerInstanceId,
            controller: "agy",
            excludeJobId: j.jobId,
          });
        } catch (lockErr) {
          await this.threadLeases.release({ jobId: j.jobId }).catch(() => {});
          throw lockErr;
        }
      }
      try { await this.applyLongTask(j,args.long_task,args.fromAgy); }
      catch (err) {
        await this.threadLeases.release({jobId:j.jobId}).catch(()=>{});
        if (grant.sandbox!=="read-only") await this.workspaceLocks.release({jobId:j.jobId}).catch(()=>{});
        throw err;
      }
      const stamp = now();
      Object.assign(j, { whipCount: j.whipCount + 1, sandbox: grant.sandbox, sandboxDowngraded: grant.downgraded,
        model: args.model ?? j.model, reasoningEffort: args.reasoning_effort || j.reasoningEffort,
        ownerPid: process.pid, ownerInstanceId: this.ownerInstanceId, status: "running", updatedAt: stamp });
      for (const key of ["finishedAt","error","indeterminateMutation","critiqueExcerpt","lastResponse"]) delete j[key];
      this.addPrompt(j, args.prompt);
      j.turns.push({
        round: j.whipCount,
        prompt: args.prompt.slice(0, LIMITS.maxStoredPromptChars),
        startedAt: stamp,
        status: "running",
        eventCount: 0,
      });
      j.turns = j.turns.slice(-LIMITS.maxPromptsPerJob);
      return j;
    }), args.prompt, args.wait_seconds, settings, async job => {
      if (job.workOrderId) {
        try { await this.options.workOrders?.syncFromJob(job); } catch { /* non-fatal; schedule must still run */ }
      }
      await this.friction.recordSafe({
        source: "auto",
        category: "rework_whip",
        severity: job.whipCount >= 2 ? "high" : "low",
        phase: "review",
        summary: `任务触发第 ${job.whipCount + 1} 轮追问返工 (whipCount=${job.whipCount})`,
        detail: args.prompt.slice(0, 300),
        suggestion: job.whipCount >= 2
          ? "多次返工往往源于初次派单缺少验收边界或范围限制，建议把高频返工原因固化到工单约束或 SKILL 中。"
          : "若此类返工重复出现，可将明确验证要求前置到初始任务指令。",
        jobId: job.jobId,
        workOrderId: job.workOrderId,
        sessionId: job.sessionId,
        driver: job.driver,
        sandbox: job.sandbox,
        cwd: job.cwd,
      });
    });
  }
  addPrompt(job, prompt) {
    job.prompts.push({ ts: now(), whipCount: job.whipCount, text: prompt.slice(0, LIMITS.maxStoredPromptChars) });
    job.prompts = job.prompts.slice(-LIMITS.maxPromptsPerJob);
  }
  reserve(jobId, reserveJob, prompt, wait, settings, prepare) {
    const reservation = { jobId, aborts: new Map() };
    this.reservations.add(reservation);
    reservation.ready = Promise.resolve().then(reserveJob)
      .then(job => ({ result: this.schedule(job, prompt, wait, settings, prepare, reservation.aborts.get(job.whipCount)) }))
      .finally(() => this.reservations.delete(reservation));
    return reservation.ready.then(({ result }) => result);
  }
  async schedule(job, prompt, wait, settings, prepare, abortReason) {
    this.startTurnControl();
    const controller = new AbortController();
    if (abortReason !== undefined) controller.abort(new Error(abortReason));
    const entry = { controller, whipCount: job.whipCount };
    this.live.set(job.jobId, entry);
    const prepared = Promise.resolve().then(() => prepare?.(job));
    entry.done = prepared.then(lifecycle => this.execute(job, prompt, controller.signal, lifecycle))
      .finally(() => {
        if (this.live.get(job.jobId) === entry) this.live.delete(job.jobId);
      });
    entry.done.catch(e => { this.lastError = e.message; });
    await prepared;
    if (!controller.signal.aborted && settings.autoOpenTerminal && this.options.openTerminal) {
      Promise.resolve()
        .then(() => this.options.openTerminal({ dataDir: this.store.dir, mode: settings.terminalMode, job }))
        .catch((err) => this.friction.recordSafe({
          source: "auto",
          category: "terminal_launch",
          severity: "medium",
          phase: "terminal",
          summary: `自动弹出独立终端失败: ${err?.message?.slice(0, 120) || "未知错误"}`,
          detail: err?.message,
          suggestion: "检查健康页 codex resume 探测与本地终端（wt.exe / PowerShell）是否可用。",
          jobId: job.jobId,
          workOrderId: job.workOrderId,
          sessionId: job.sessionId,
          driver: job.driver,
          sandbox: job.sandbox,
          cwd: job.cwd,
        }));
    }
    const ms = Math.min(wait ?? (job.longTask ? 0 : settings.maxWaitSeconds), settings.maxWaitSeconds) * 1000;
    const waitStartedAt = Date.now();
    let timer;
    try {
      if (ms > 0) await Promise.race([entry.done, new Promise(resolve => { timer = setTimeout(resolve, ms); })]);
    } finally { clearTimeout(timer); }
    const latest = JobDetailSchema.parse(findJob(await this.store.jobs(), job.jobId));
    if (ms > 0 && latest.status === "running") {
      await this.friction.recordSafe({
        source: "auto",
        category: "sync_wait_timeout",
        severity: "low",
        phase: "wait",
        durationMs: Date.now() - waitStartedAt,
        summary: `同步等待 ${Math.round(ms / 1000)}s 未结束，切为 wait-job 后台阻塞等待`,
        suggestion: "对长耗时构建/实验可直接在 dispatch 传 wait_seconds=0，或酌情调大 maxWaitSeconds（最高 50s）。",
        jobId: job.jobId,
        workOrderId: job.workOrderId,
        sessionId: job.sessionId,
        driver: latest.driver,
        sandbox: latest.sandbox,
        cwd: job.cwd,
      });
    }
    return latest;
  }
  async entryFor(job, reason) {
    let entry = this.live.get(job.jobId);
    if (entry?.whipCount === job.whipCount) return entry;
    if (job.ownerInstanceId !== this.ownerInstanceId) return;
    const matching = [...this.reservations].filter(reservation => reservation.jobId === job.jobId);
    // The running job can be visible before its writer has returned from the commit.
    for (const reservation of matching) {
      if (!reservation.aborts.has(job.whipCount)) reservation.aborts.set(job.whipCount, reason);
    }
    await Promise.allSettled(matching.map(reservation => reservation.ready));
    entry = this.live.get(job.jobId);
    return entry?.whipCount === job.whipCount ? entry : undefined;
  }
  async handleAbortRequest(req) {
    const find = async () => (await this.store.jobs()).find(job => job.jobId === req.jobId);
    const classify = job => {
      if (!job) return { status: "already_finished" };
      if (job.whipCount !== req.whipCount) return { status: "stale_round", message: "The job has advanced to a different turn" };
      if (job.status !== "running") return { status: "already_finished" };
      if (job.ownerInstanceId !== this.ownerInstanceId) return { status: "rejected", message: "This bridge no longer owns the turn" };
    };
    const job = await find();
    const result = classify(job);
    if (result) return result;
    const entry = await this.entryFor(job, req.reason);
    if (!entry) return classify(await find()) ?? { status: "rejected", message: "Owning bridge has no active controller for this turn" };
    entry.controller.abort(new Error(req.reason));
    let timer;
    try {
      return await Promise.race([
        entry.done.then(result => ({ status: result?.cancelUnconfirmed ? "pending" : "aborted" })),
        new Promise(resolve => { timer = setTimeout(() => resolve({ status: "pending" }), 1000).unref(); }),
      ]);
    } finally { clearTimeout(timer); }
  }
  async abort(id, sessionId, reason = "Aborted by overseer",expectedRound) {
    const latest = async () => findJob(await this.store.jobs(), id, sessionId);
    const job = await latest();
    if (expectedRound!==undefined && job.whipCount!==expectedRound) throw Error("此任务已进入另一轮，请重新核对");
    if (job.status !== "running") return JobDetailSchema.parse(job);
    const entry = await this.entryFor(job, reason);
    if (entry) {
      entry.controller.abort(new Error(reason));
      await entry.done;
    } else if (!job.ownerInstanceId) {
      throw new Error("This turn belongs to a legacy bridge process without an owner instance ID");
    } else if (job.ownerInstanceId === this.ownerInstanceId) {
      const current = await latest();
      if (current.status === "running" && current.whipCount === job.whipCount) {
        throw new Error("Owning bridge has no active controller for this turn");
      }
      return JobDetailSchema.parse(current);
    } else {
      const ack = await this.turnControl.requestAbort({
        ownerInstanceId: job.ownerInstanceId, ownerPid: job.ownerPid, jobId: id, whipCount: job.whipCount, reason,
      });
      if (!["aborted", "already_finished", "pending"].includes(ack.status)) {
        throw new Error(`Unable to abort turn (${ack.status}): ${ack.message || "Owning bridge rejected the request"}`);
      }
    }
    return JobDetailSchema.parse(await latest());
  }
  async steer(jobId, prompt, sessionId) {
    const job = findJob(await this.store.jobs(), jobId, sessionId);
    if (job.changeRequest) return {steered:false,reason:"已批准的修改申请不能在执行中替换指令，请按新证据返工"};
    if (job.status !== "running") return { steered: false, reason: "Job is not running" };
    if (!this.live.has(jobId) || job.driver !== "app-server" || typeof this.app?.steer !== "function") {
      return { steered: false, reason: "Native turn/steer is only available on a local app-server turn" };
    }
    await adapter(this.store.dir,"codex");
    const res = await this.app.steer(jobId, prompt);
    if (res.steered) {
      const event = { ts: now(), type: "system", text: `已通过 Codex 原生 turn/steer 无中断注入引导：${String(prompt).trim().slice(0, 140)}` };
      await this.store.mutateJobs((jobs) => {
        const current = jobs.find((j) => j.jobId === jobId);
        if (!current) return;
        current.events.push(event);
        current.events = current.events.slice(-LIMITS.maxEventsPerJob);
        current.eventCount = (current.eventCount || 0) + 1;
        current.lastEventText = event.text;
        current.updatedAt = event.ts;
      }).catch(() => {});
    }
    return res;
  }
  async compactThread({ threadId, cwd, sandbox = "read-only", jobId } = {}) {
    await adapter(this.store.dir,"codex");
    if (!threadId) throw new Error("缺少可压缩的 Codex threadId");
    const jobs = await this.store.jobs();
    const busy = jobs.find((j) => j.threadId === threadId && j.status === "running");
    if (busy) throw new Error("该线程当前有正在运行的任务，请等待完成或停止后再压缩");
    const conflict = await this.threadLeases.findConflict(threadId);
    if (conflict) throw new Error(formatLeaseConflict(conflict));
    const cap = await this.cap();
    const liveSettings = await this.store.settings().catch(() => null);
    const baseEnv = applyProxyEnv(this.options.env || process.env, liveSettings?.proxyUrl);
    const res = await this.app.compactThread({
      threadId,
      cwd: cwd || process.cwd(),
      sandbox,
      cap,
      env: baseEnv,
      dir: this.store.dir,
      platform: this.options.platform,
    });
    if (jobId) {
      const event = { ts: now(), type: "system", text: "已完成 Codex 原生上下文压缩 (thread/compact/start)" };
      await this.store.mutateJobs((all) => {
        const current = all.find((j) => j.jobId === jobId);
        if (!current) return;
        current.events.push(event);
        current.events = current.events.slice(-LIMITS.maxEventsPerJob);
        current.eventCount = (current.eventCount || 0) + 1;
        current.lastEventText = event.text;
        current.updatedAt = event.ts;
      }).catch(() => {});
    }
    return res;
  }
  async askBtw({ threadId, prompt, cwd, model, effort, exploration } = {}) {
    await adapter(this.store.dir,"codex");
    const cap = await this.cap();
    const liveSettings = await this.store.settings().catch(() => null);
    const baseEnv = applyProxyEnv(this.options.env || process.env, liveSettings?.proxyUrl);
    return this.app.askBtw({
      exploration,
      threadId,
      prompt,
      cwd: cwd || process.cwd(),
      model: model !== undefined ? model : (liveSettings?.model || undefined),
      effort: effort || "medium",
      cap,
      env: baseEnv,
      dir: this.store.dir,
      platform: this.options.platform,
    });
  }
  async execute(job, prompt, signal, lifecycle) {
    const originalThread = job.threadId;
    const baseline = job.whipCount > 0 ? job.tokenUsage : undefined;
    let tokenUsage, pendingUsage, deadlineTimer, lastProgressAt, unconfirmed;
    let submitted = false, changes, unloadWarning;
    const buffer = [];
    let count = 0, roundEvents = 0, flushing = Promise.resolve(), timer;
    const flush = () => {
      if (!count && !pendingUsage) return;
      const batch = buffer.splice(0), n = count, usage = pendingUsage;
      count = 0;
      pendingUsage = undefined;
      flushing = flushing.then(() => this.store.updateTurn(job, j => {
        if (n) {
          j.events = [...j.events, ...batch].slice(-LIMITS.maxEventsPerJob); j.eventCount += n;
          j.lastEventText = batch.at(-1).text;
        }
        if (usage) j.tokenUsage = usage;
        if (j.longTask && lastProgressAt) j.longTask.lastProgressAt = lastProgressAt;
        if (Array.isArray(j.turns)) {
          const turn = j.turns.find(t => t.round === j.whipCount);
          if (turn) {
            if (n) turn.eventCount = (turn.eventCount || 0) + n;
            if (usage) turn.tokenUsage = subtractUsage(usage, baseline);
          }
        }
        j.updatedAt = now();
      }));
      flushing.catch(() => {});
    };
    const scheduleFlush = () => {
      timer ??= setTimeout(() => { timer = undefined; flush(); }, 150).unref();
    };
    const onEvent = (type, value, progress) => {
      if (progress === true) lastProgressAt = now();
      const text = String(value).slice(0, 4000);
      if (type === "system" && /did not confirm thread unload/i.test(text)) unloadWarning = text;
      buffer.push({ type, text, ts: now() }); count++; roundEvents++;
      if (buffer.length > LIMITS.maxEventsPerJob) buffer.shift();
      scheduleFlush();
    };
    const onUsage = usage => {
      tokenUsage = usage;
      if (job.driver === "exec" && baseline) {
        tokenUsage = { ...usage, lastInputTokens: usage.inputTokens, lastOutputTokens: usage.outputTokens, lastTotalTokens: usage.totalTokens };
        for (const key of usageCounters) tokenUsage[key] += baseline[key] ?? 0;
      }
      pendingUsage = tokenUsage;
      scheduleFlush();
    };
    const save = async data => {
      await this.store.updateTurn(job, (j, jobs) => {
        assertThreadFree(jobs, data.threadId, job.jobId); Object.assign(j, data);
      });
      Object.assign(job, data);
    };
    try {
      signal.throwIfAborted();
      if (job.sandbox === "workspace-write" && job.preferWorktree && !job.worktreePath) {
        const tree = await (this.options.createWorktree || createWorktree)(this.store.dir, job);
        if (tree) {
          await save(tree);
        } else {
          await this.friction.recordSafe({
            source: "auto",
            category: "worktree_issue",
            severity: "low",
            phase: "worktree",
            summary: "可写任务未能创建 detached Git worktree，已回退到原工作目录执行",
            suggestion: "检查目标目录是否已初始化 Git 且存在 HEAD 提交；非 Git 目录可忽略或显式传 worktree=false。",
            jobId: job.jobId,
            workOrderId: job.workOrderId,
            sessionId: job.sessionId,
            driver: job.driver,
            sandbox: job.sandbox,
            cwd: job.cwd,
          });
        }
      }
      const cap = await this.cap();
      const liveSettings = await this.store.settings().catch(() => null);
      const baseEnv = applyProxyEnv(this.options.env || process.env, liveSettings?.proxyUrl);
      const inherited = childEnvironment("antigravity", baseEnv);
      // Codex stdio MCP servers filter their inherited environment. Pin these
      // two values on the reverse server itself so the hop survives that filter.
      const mcpServers = job.changeRequest ? {} : { antigravity: { command: process.execPath, args: [reverseScript, "--data-dir", this.store.dir],
        env: { [HOP_ENV_VAR]: inherited[HOP_ENV_VAR], [BRIDGE_CALLER_ENV_VAR]: inherited[BRIDGE_CALLER_ENV_VAR] } } };
      if (job.boardConfig) mcpServers.bridge_board = job.boardConfig;
      const recordWorker=async pid=>{
        if (!pid) return;
        if (job.sandbox!=="read-only" && !await this.workspaceLocks.update(job.jobId,{childPid:pid}))
          throw Error("无法确认工作区占用，未提交任务");
        if (job.longTask || job.changeRequest) await save({childPid:pid});
      };
      const ctx = { ...this.options, env: baseEnv, cap, signal, dir: this.store.dir, mcpServers, onEvent, onUsage, onSubmitted: v => { submitted = v; },
        onAppWorker:recordWorker,
        onSpawn:async(pid,child)=>{await recordWorker(pid);await this.options.onSpawn?.(pid,child);},
        onThread: async id => {
          if (typeof id !== "string" || !id || (originalThread && id !== originalThread)) throw new Error("Unexpected thread id");
          await this.threadLeases.acquire({
            threadId: id,
            kind: "bridge_job",
            ownerPid: process.pid,
            ownerInstanceId: this.ownerInstanceId,
            jobId: job.jobId,
            cwd: job.executionCwd || job.cwd,
            label: job.title,
            excludeJobId: job.jobId,
          });
          await save({ threadId: id });
          if (job.driver === "app-server") this.state = "ready";
        } };
      signal.throwIfAborted();
      if (job.requireCritique) prompt += "\n\nInclude a final section headed ## Plan Critique & Risks with concrete risks or disagreements.";
      if (job.boardConfig) prompt += "\nSession board session_id: " + job.sessionId;
      await lifecycle?.before?.(job);
      signal.throwIfAborted();
      if (job.longTask) {
        const timing = startLongTask(job.longTask.policy, now());
        await save({ longTask:timing });
        const entry = this.live.get(job.jobId);
        if (timing.deadlineAt && entry?.whipCount === job.whipCount) {
          deadlineTimer = setTimeout(() => {
            if (this.live.get(job.jobId) === entry && entry.controller.signal === signal) {
              entry.controller.abort(new Error("已达到本次执行硬时限"));
            }
          }, Math.max(1, Date.parse(timing.deadlineAt)-Date.now()));
          deadlineTimer.unref?.();
        }
        signal.throwIfAborted();
      }
      let response;
      if (job.mode !== "exec") {
        this.driver = "app-server"; this.state = "starting"; this.fallbackReason = undefined;
        await save({ driver: "app-server" });
        try {
          response = await this.app.run(job, prompt, ctx);
          this.state = "ready";
        } catch (e) {
          if (submitted || signal.aborted || job.mode !== "auto") throw e;
          this.fallbackReason = e.message; onEvent("system", "Switching to exec: " + e.message);
          await this.friction.recordSafe({
            source: "auto",
            category: "engine_fallback",
            severity: "medium",
            phase: "execution",
            summary: `app-server 建链/派发前失败，自动降级为 exec: ${e.message.slice(0, 100)}`,
            detail: e.message,
            suggestion: "运行 bridge_health 检查 app-server 探测与开关兼容，如长期异常可考虑在设置中选择 exec 模式。",
            jobId: job.jobId,
            workOrderId: job.workOrderId,
            sessionId: job.sessionId,
            driver: "exec",
            sandbox: job.sandbox,
            cwd: job.cwd,
          });
        }
      }
      if (response === undefined) {
        if (submitted) throw new Error("Missing app-server turn result");
        signal.throwIfAborted();
        await save({ driver: "exec", threadId: originalThread });
        this.driver = "exec"; this.state = this.fallbackReason ? "degraded" : "ready";
        response = await (this.options.exec || runExec)(job, prompt, ctx);
      }
      signal.throwIfAborted();
      changes = { status: "completed", lastResponse: response.slice(0, LIMITS.maxStoredResponseChars),
        critiqueExcerpt: critiqueExcerpt(response)?.slice(0, LIMITS.maxModelResponseChars) };
    } catch (e) {
      if (e.cancelConfirmed === false) unconfirmed = e;
      const uncertain = submitted && job.sandbox !== "read-only" && (!signal.aborted || !/interrupted/i.test(e.message));
      const error = (signal.reason?.message || e.message) + (uncertain ? ". Workspace changes may have been applied. Inspect the diff before retrying." : "");
      changes = { status: signal.aborted && !uncertain ? "aborted" : "failed", error, ...(uncertain && { indeterminateMutation: true }) };
      onEvent("error", error); this.lastError = error;
      if (!signal.aborted) this.state = "error";
      const isWorktreeErr = !submitted && /worktree/i.test(error);
      await this.friction.recordSafe({
        source: "auto",
        category: isWorktreeErr ? "worktree_issue" : "turn_failure",
        severity: uncertain ? "high" : "medium",
        phase: isWorktreeErr ? "worktree" : "execution",
        durationMs: Math.max(0, Date.now() - Date.parse(job.startedAt)),
        summary: uncertain
          ? `可写任务在提交后失败/中断，变更状态不确定 (${error.slice(0, 90)})`
          : (changes.status === "aborted" ? `任务被中断: ${error.slice(0, 120)}` : `任务执行失败: ${error.slice(0, 120)}`),
        detail: error,
        suggestion: uncertain
          ? "切勿盲目自动重试；请先手动 inspect git diff，核实是否存在部分写入后再处理。"
          : "结合 codex_trace 与健康页排查失败原因（如沙箱 EPERM、缺失依赖或路径异常）。",
        jobId: job.jobId,
        workOrderId: job.workOrderId,
        sessionId: job.sessionId,
        driver: job.driver,
        sandbox: job.sandbox,
        cwd: job.cwd,
      });
    }
    clearTimeout(deadlineTimer);
    if (unconfirmed) {
      clearTimeout(timer); flush(); await flushing;
      await this.workspaceLocks.update(job.jobId,{ cancelUnconfirmed:true,
        ...(unconfirmed.childPid && {childPid:unconfirmed.childPid}) });
      await save({ needsHumanAction:true, cancelConfirmed:false, updatedAt:now(),
        humanActionReason:"无法确认执行已停止，已保留占用。请核对原任务和工作区。", error:changes.error });
      return { cancelUnconfirmed: true };
    }
    if (unloadWarning) {
      await this.friction.recordSafe({
        source: "auto",
        category: "thread_lock_unload",
        severity: "medium",
        phase: "terminal",
        summary: "app-server 未能在限时内确认线程卸载，可能暂时阻塞独立终端 resume",
        detail: unloadWarning,
        suggestion: "可在健康页点击「停止」释放当前引擎后再用独立终端打开该线程。",
        jobId: job.jobId,
        workOrderId: job.workOrderId,
        sessionId: job.sessionId,
        driver: job.driver,
        sandbox: job.sandbox,
        cwd: job.cwd,
      });
    }
    clearTimeout(timer); flush(); await flushing;
    if (!tokenUsage && job.threadId) {
      try {
        const rollout = await readRolloutTokenUsage(job.threadId, this.options.home);
        if (rollout) {
          const previousUpdate = Date.parse(baseline?.updatedAt);
          const rolloutUpdate = Date.parse(rollout.updatedAt);
          if (!Number.isFinite(previousUpdate) || !Number.isFinite(rolloutUpdate) || rolloutUpdate >= previousUpdate) tokenUsage = rollout;
        }
      } catch { /* Rollout telemetry is best-effort. */ }
    }
    if (tokenUsage) changes.tokenUsage = tokenUsage;
    changes.turnEventCount = roundEvents;
    if (tokenUsage) changes.turnTokenUsage = subtractUsage(tokenUsage, baseline);
    if (lifecycle?.after) {
      try { Object.assign(changes,await lifecycle.after(job,changes,signal)); }
      catch (error) {
        changes.verificationStatus="insufficient";
        changes.needsHumanAction=true;
        changes.humanActionReason="独立验收未完成，请在本机核对。"+String(error.message).slice(0,300);
      }
    }
    await this.store.finish(job, changes);
    await this.threadLeases.release({ jobId: job.jobId }).catch(() => {});
    await this.workspaceLocks.release({ jobId: job.jobId }).catch(() => {});
    if (job.workOrderId) {
      try { await this.options.workOrders?.syncFromJob({ ...job, ...changes }); } catch { /* non-fatal */ }
    }
  }

  async readCodexQuota({ force = false } = {}) {
    if (this.disposed) return null;
    if (!force && this.app?.rateLimits?.windows?.length && Date.now() - this.app.rateLimits.updatedAt < 25_000) {
      return this.app.rateLimits;
    }
    if (typeof this.app?.readRateLimits !== "function") return null;
    if (this.quotaProbe) return this.quotaProbe;
    const task = (async () => {
      try {
        const { engineMode, proxyUrl } = await this.store.settings();
        if (this.disposed || engineMode === "exec") return null;
        await adapter(this.store.dir,"codex");
        const cap = await this.cap(false);
        if (this.disposed || !cap?.found || !cap.flags?.["app-server"]) return null;
        const liveEnv = applyProxyEnv(this.options.env || process.env, proxyUrl);
        const res = await this.app.readRateLimits({ cap, env: liveEnv, dir: this.store.dir });
        if (this.disposed) {
          this.app.stop?.();
          return null;
        }
        if (this.driver === "none" && this.app.child) {
          this.driver = "app-server";
          if (this.state === "idle") this.state = "ready";
        }
        return res;
      } catch {
        return null;
      }
    })().finally(() => {
      if (this.quotaProbe === task) this.quotaProbe = null;
    });
    this.quotaProbe = task;
    return task;
  }

  async archiveThread(threadId) {
    if (!threadId) return { ok: false, reason: "missing_thread_id" };
    try {
      return await this.app.archiveThread(threadId);
    } catch (e) {
      return { ok: false, reason: e.message };
    }
  }
}

