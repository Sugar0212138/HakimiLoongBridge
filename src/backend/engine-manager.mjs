import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { enforceSandbox, HOP_ENV_VAR, BRIDGE_CALLER_ENV_VAR, LIMITS, JobDetailSchema } from "../shared/schemas.mjs";
import { probe, childEnvironment } from "./capabilities.mjs";
import { now, findJob, assertThreadFree } from "./storage.mjs";
import { resolveSession } from "./board-store.mjs";
import { createWorktree } from "./worktree.mjs";
import { AppServer } from "./engine-appserver.mjs";
import { runExec } from "./engine-exec.mjs";
import { FrictionStore } from "./friction-store.mjs";

const boardScript = fileURLToPath(new URL("./board-mcp.mjs", import.meta.url));
const reverseScript = fileURLToPath(new URL("./agy-server.mjs", import.meta.url));
export function critiqueExcerpt(text) {
  return /^##[ \t]+(?:Plan Critique & Risks|Critique)[ \t]*\r?\n([\s\S]*?)(?=\r?\n#{1,2}[ \t]+|(?![\s\S]))/im.exec(text)?.[1].trim() || undefined;
}
export class EngineManager {
  constructor(store, options = {}) {
    this.store = store; this.options = options;
    this.friction = options.friction || new FrictionStore(store.dir);
    this.app = options.app || new AppServer(options);
    this.live = new Map(); this.state = "idle"; this.driver = "none";
    this.app.on?.("lost", e => {
      if (this.driver === "app-server") { this.state = "error"; this.lastError = e.message; }
    });
  }
  cap(refresh = false) { return (this.options.probe || probe)("codex", { env: this.options.env, refresh }); }
  info(mode, runningJobs = this.live.size) {
    return { configuredMode: mode, activeDriver: this.driver, state: this.state, runningJobs, pid: this.app.child?.pid,
      fallbackReason: this.fallbackReason, lastError: this.lastError };
  }
  async control(action) {
    if (action === "stop") {
      const entries = [...this.live.values()];
      for (const entry of entries) entry.controller.abort(new Error("Engine stopped by overseer"));
      await Promise.all(entries.map(entry => entry.done));
    } else if (this.live.size && action !== "connect") throw new Error("Wait for or abort active turns before switching engines");
    if (action === "stop" || action === "reconnect" || action === "switch_exec") this.app.stop();
    this.fallbackReason = undefined; this.lastError = undefined;
    if (action === "stop") { this.driver = "none"; this.state = "idle"; return; }
    if (action.startsWith("switch_")) await this.store.updateSettings({ engineMode: action === "switch_exec" ? "exec" : "app-server" });
    const { engineMode } = await this.store.settings();
    const cap = await this.cap(action === "reconnect");
    this.state = "starting";
    try {
      if (engineMode !== "exec") {
        try { await this.app.connect(cap); this.driver = "app-server"; this.state = "ready"; return; }
        catch (e) { if (engineMode === "app-server") throw e; this.fallbackReason = e.message; }
      }
      if (!cap.flags.exec) throw new Error("Codex exec unavailable");
      this.driver = "exec"; this.state = this.fallbackReason ? "degraded" : "ready";
    } catch (e) { this.driver = "none"; this.state = "error"; this.lastError = e.message; throw e; }
  }
  async dispatch(args) {
    childEnvironment("antigravity", this.options.env);
    const settings = await this.store.settings();
    const mode = args.engine || settings.engineMode;
    const grant = enforceSandbox(args.sandbox, settings.sandbox);
    const stamp = now(), threadId = args.resume_local_thread_id;
    const job = { jobId: randomUUID(), ...(args.work_order_id && { workOrderId: args.work_order_id }), sessionId: args.session_id && resolveSession(args.session_id), agentName: args.agent_name || "codex",
      title: args.title || args.prompt.slice(0, 100), cwd: path.resolve(args.cwd || process.cwd()), mode,
      driver: mode === "exec" ? "exec" : "app-server", model: args.model ?? settings.model,
      sandbox: grant.sandbox, sandboxDowngraded: grant.downgraded, reasoningEffort: args.reasoning_effort || settings.reasoningEffort,
      threadId, resumedFromLocalThreadId: threadId, updatedAt: stamp, startedAt: stamp,
      events: [], prompts: [], whipCount: 0, eventCount: 0, status: "running", ownerPid: process.pid,
      preferWorktree: args.worktree ?? true, requireCritique: args.require_critique ?? true,
      developerInstructions: args.developer_instructions };
    if (job.sessionId && args.enable_board !== false) job.boardConfig = { command: process.execPath,
      args: [boardScript, "--data-dir", this.store.dir, "--session", job.sessionId, "--agent", job.agentName] };
    this.addPrompt(job, args.prompt);
    await this.store.mutateJobs(jobs => {
      assertThreadFree(jobs, threadId);
      jobs.unshift(job);
      // Retain any managed worktree until explicitly cleaned up.
      for (let i = jobs.length - 1; i >= LIMITS.maxHistoryJobs; i--)
        if (jobs[i].status !== "running" && !jobs[i].worktreePath) jobs.splice(i, 1);
    });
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
    return this.schedule(job, args.prompt, args.wait_seconds, settings);
  }
  async whip(args) {
    childEnvironment("antigravity", this.options.env);
    const id = resolveSession(args.session_id);
    const settings = await this.store.settings();
    const job = await this.store.mutateJobs(async jobs => {
      const j = findJob(jobs, args.job_id, id);
      if (j.status === "running") throw new Error("Job already has a running turn");
      if (!j.threadId) throw new Error("No resumable thread");
      assertThreadFree(jobs, j.threadId, j.jobId);
      // A previous process may have exited between terminal commit and
      // signal publication. Restore that round before advancing whipCount.
      await this.store.ensureSignal(j);
      const grant = enforceSandbox(args.sandbox ?? j.sandbox, settings.sandbox);
      Object.assign(j, { whipCount: j.whipCount + 1, sandbox: grant.sandbox, sandboxDowngraded: grant.downgraded,
        model: args.model ?? j.model, reasoningEffort: args.reasoning_effort || j.reasoningEffort,
        ownerPid: process.pid, status: "running", updatedAt: now() });
      for (const key of ["finishedAt","error","indeterminateMutation","critiqueExcerpt","lastResponse"]) delete j[key];
      this.addPrompt(j, args.prompt); return j;
    });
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
    return this.schedule(job, args.prompt, args.wait_seconds, settings);
  }
  addPrompt(job, prompt) {
    job.prompts.push({ ts: now(), whipCount: job.whipCount, text: prompt.slice(0, LIMITS.maxStoredPromptChars) });
    job.prompts = job.prompts.slice(-LIMITS.maxPromptsPerJob);
  }
  async schedule(job, prompt, wait, settings) {
    const controller = new AbortController();
    const entry = { controller };
    this.live.set(job.jobId, entry);
    entry.done = this.execute(job, prompt, controller.signal).finally(() => this.live.delete(job.jobId));
    entry.done.catch(e => { this.lastError = e.message; });
    if (settings.autoOpenTerminal && this.options.openTerminal) {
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
    const ms = Math.min(wait ?? settings.maxWaitSeconds, settings.maxWaitSeconds) * 1000;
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
  async abort(id, sessionId, reason = "Aborted by overseer") {
    const job = findJob(await this.store.jobs(), id, sessionId);
    if (job.status === "running") {
      const entry = this.live.get(id);
      if (!entry) throw new Error("This turn belongs to another bridge process");
      entry.controller.abort(new Error(reason)); await entry.done;
    }
    return JobDetailSchema.parse(findJob(await this.store.jobs(), id));
  }
  async execute(job, prompt, signal) {
    const originalThread = job.threadId;
    let submitted = false, changes, unloadWarning;
    const buffer = [];
    let count = 0, flushing = Promise.resolve(), timer;
    const flush = () => {
      if (!count) return;
      const batch = buffer.splice(0), n = count;
      count = 0;
      flushing = flushing.then(() => this.store.updateTurn(job, j => {
        j.events = [...j.events, ...batch].slice(-LIMITS.maxEventsPerJob); j.eventCount += n;
        j.lastEventText = batch.at(-1).text; j.updatedAt = now();
      }));
      flushing.catch(() => {});
    };
    const onEvent = (type, value) => {
      const text = String(value).slice(0, 4000);
      if (type === "system" && /did not confirm thread unload/i.test(text)) unloadWarning = text;
      buffer.push({ type, text, ts: now() }); count++;
      if (buffer.length > LIMITS.maxEventsPerJob) buffer.shift();
      timer ??= setTimeout(() => { timer = undefined; flush(); }, 150);
    };
    const save = async data => {
      await this.store.updateTurn(job, (j, jobs) => {
        assertThreadFree(jobs, data.threadId, job.jobId); Object.assign(j, data);
      });
      Object.assign(job, data);
    };
    try {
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
      const inherited = childEnvironment("antigravity", this.options.env);
      // Codex stdio MCP servers filter their inherited environment. Pin these
      // two values on the reverse server itself so the hop survives that filter.
      const mcpServers = { antigravity: { command: process.execPath, args: [reverseScript, "--data-dir", this.store.dir],
        env: { [HOP_ENV_VAR]: inherited[HOP_ENV_VAR], [BRIDGE_CALLER_ENV_VAR]: inherited[BRIDGE_CALLER_ENV_VAR] } } };
      if (job.boardConfig) mcpServers.bridge_board = job.boardConfig;
      const ctx = { ...this.options, cap, signal, dir: this.store.dir, mcpServers, onEvent, onSubmitted: v => { submitted = v; },
        onThread: async id => {
          if (typeof id !== "string" || !id || (originalThread && id !== originalThread)) throw new Error("Unexpected thread id");
          await save({ threadId: id });
          if (job.driver === "app-server") this.state = "ready";
        } };
      signal.throwIfAborted();
      if (job.requireCritique) prompt += "\n\nInclude a final section headed ## Plan Critique & Risks with concrete risks or disagreements.";
      if (job.boardConfig) prompt += "\nSession board session_id: " + job.sessionId;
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
    await this.store.finish(job, changes);
    if (job.workOrderId) {
      try { await this.options.workOrders?.syncFromJob({ ...job, ...changes }); } catch { /* non-fatal */ }
    }
  }
}

