import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { APP_URI, APP_MIME_TYPE, SANDBOX_ENUM, ENGINE_MODE_ENUM, SCOPE_ENUM, TAB_ENUM,
  WORK_ORDER_STATUS_ENUM, FRICTION_CATEGORY_ENUM, FRICTION_SEVERITY_ENUM,
  FRICTION_STATUS_ENUM, FRICTION_PHASE_ENUM, FRICTION_SOURCE_ENUM, enforceSandbox,
  JobEventSchema, JobDetailSchema, JobSummarySchema, EFFORT_SCHEMA, AGENT_NAME_SCHEMA,
  REQUIRED_SESSION_ID, OPTIONAL_SESSION_ID } from "../shared/schemas.mjs";
import { Storage, isMain, findJob } from "./storage.mjs";
import { register, registerBoard } from "./board-mcp.mjs";
import { BoardStore, resolveSession } from "./board-store.mjs";
import { EngineManager } from "./engine-manager.mjs";
import { adapter } from "./adapter-access.mjs";
import { createAppService } from "./app-service.mjs";
import { cleanupWorktree } from "./worktree.mjs";
import { listLocalSessions, readLocalSession } from "./local-sessions.mjs";
import { collect } from "./capabilities.mjs";
import { WorkOrderStore, composeDispatchedPrompt, formatWorkOrdersMarkdown } from "./work-orders.mjs";
import { FrictionStore, summarizeFriction } from "./friction-store.mjs";
import { launchJobTerminal } from "./terminal-launcher.mjs";
import { JobService } from "./job-service.mjs";
import { DaemonClient } from "./job-daemon.mjs";
import { longWaitSeconds } from "../shared/long-task.mjs";
import { assertActiveController } from "./controller-gate.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const monitorMeta = { ui: { resourceUri: APP_URI }, "com.google.antigravity/ui": { entrypoints: [
  { type: "aux_pane", title: "Codex Bridge" }, { type: "global", title: "Codex Bridge" },
] } };
const borderMeta = { ui: { prefersBorder: false } };
const str = z.string().min(1), optional = str.optional();
const integer = (low, high) => z.number().int().min(low).max(high).optional();
const session = { session_id: OPTIONAL_SESSION_ID }, bound = { session_id: REQUIRED_SESSION_ID };
const target = { job_id: str, ...session };
const scope = { ...session, scope: SCOPE_ENUM.optional() };
const turn = { prompt: str, sandbox: SANDBOX_ENUM.optional(), model: optional, reasoning_effort: EFFORT_SCHEMA.optional(), wait_seconds: integer(0, 50) };
const localList = { query: z.string().optional(), cwd_contains: z.string().optional(), limit: integer(1, 200) };
const localDetail = { thread_id: str, tail_turns: integer(1, 500), include_tools: z.boolean().optional() };
function scoped(jobs, id, view) { return view === "all" ? jobs : jobs.filter(j => j.sessionId === id); }
export function waitCommand(store, job, cursor) {
  const argv = [process.execPath, fileURLToPath(new URL("../../scripts/wait-job.mjs", import.meta.url)),
    "--data-dir", store.dir, "--job", job.jobId, "--whip-count", String(job.whipCount)];
  if (job.sessionId) argv.push("--session-id", job.sessionId, "--board-since", String(cursor));
  if (job.longTask) argv.push("--timeout-seconds", String(longWaitSeconds(job.longTask.policy)));
  const windows = process.platform === "win32";
  const quote = s => "'" + s.replaceAll("'", windows ? "''" : "'\\''") + "'";
  return (windows ? "& " : "") + argv.map(quote).join(" ");
}

export function createCodexServer(options = {}) {
  const store = options.store || new Storage(), boards = new BoardStore(store.dir);
  const workOrders = options.workOrders || new WorkOrderStore(store.dir);
  const friction = options.friction || new FrictionStore(store.dir);
  const jobService = options.jobService || new JobService(store.dir, { autoStart: false, store });
  const resolveDaemon = async () => {
    if (options.daemonClient) return options.daemonClient;
    if (options.useDaemon) return DaemonClient.connect(store.dir);
    return null;
  };
  const openTerminal = options.openTerminal || ((opts) => launchJobTerminal({ ...opts, env: options.env, probeImpl: options.probe }));
  const engine = options.engine || new EngineManager(store, { ...options, workOrders, openTerminal, friction });
  const server = new McpServer({ name: "codex-bridge", version: "0.5.0" });
  const add = (name, fields, desc, fn, meta) => register(server, name, fields, desc, fn, meta);
  const { snapshot, health, listScopedFriction, exportFrictionReport, registerAppTools } = createAppService({
    ...options, store, boards, workOrders, friction, engine, openTerminal,
  });
  server.registerResource("monitor", APP_URI, { mimeType: APP_MIME_TYPE, _meta: borderMeta }, async () => {
    let text;
    const candidates = options.pluginRoot ? [options.pluginRoot] : [root, process.env.PLUGIN_ROOT].filter(Boolean);
    for (const base of candidates) {
      try {
        text = await fs.readFile(path.join(base, "dist", "monitor.html"), "utf8");
        break;
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
    }
    if (text === undefined) {
      text = "<!doctype html><html><title>Codex Bridge</title><p>Monitor has not been built. Run npm run build:ui in the plugin directory.</p></html>";
    }
    return { contents: [{ uri: APP_URI, mimeType: APP_MIME_TYPE, text, _meta: borderMeta }] };
  });
  add("open_bridge_monitor", { ...session, job_id: optional, tab: TAB_ENUM.optional() }, "Open the Codex Bridge monitor",
    a => snapshot({ ...a, selected_job_id: a.job_id }), monitorMeta);
  const runTurn = async (a, method) => {
    const cursor = a.session_id ? (await boards.read(a.session_id)).seq : 0;
    const job = await engine[method]({...a,fromAgy:true});
    return job.status === "running" ? { ...job, waitCommand: waitCommand(store, job, cursor) } : job;
  };
  add("codex_dispatch", { ...turn, ...session, title: optional, agent_name: AGENT_NAME_SCHEMA.optional(), cwd: optional,
    worktree: z.boolean().optional(), enable_board: z.boolean().optional(), engine: ENGINE_MODE_ENUM.optional(),
    developer_instructions: optional, resume_local_thread_id: optional, require_critique: z.boolean().optional(),
    goal: optional, scope_files: z.array(z.string()).optional(), constraints: z.array(z.string()).optional(),
    verification: z.array(z.string()).optional(), draft_only: z.boolean().optional() },
    "Start a tracked Codex turn (or create a draft Work Order awaiting user approval for writable tasks)",
    async a => {
      // Entrypoint B gate: checked BEFORE WorkOrder creation and BEFORE daemon vs EngineManager branching.
      // Determined strictly by this AGY stdio entrypoint ("agy"), never trusting request payload.
      if ((options.env || process.env).AGY_BRIDGE_RELAY_QUERY === "1") throw Error("本轮为项目接手查询，请按原 job_id 使用 codex_status");
      await assertActiveController(store, "agy");
      if (a.resume_local_thread_id && (await store.jobs()).some(j=>j.changeRequest && j.threadId===a.resume_local_thread_id))
        throw Error("此会话属于已批准的网页修改申请，查得到，但不能接管");
      const settings = await store.settings();
      const requestedSandbox = a.sandbox || settings.sandbox;
      const isWritable = requestedSandbox !== "read-only";
      const needsApproval = Boolean(a.draft_only) ||
        settings.workOrderMode === "always-confirm" ||
        (settings.workOrderMode === "write-confirm" && isWritable);
      if(!needsApproval)await adapter(store.dir,"codex");
      const effectiveGrant = enforceSandbox(a.sandbox, settings.sandbox);
      const wo = await workOrders.create({
        sessionId: a.session_id ? resolveSession(a.session_id) : undefined,
        title: a.title || a.goal || a.prompt.slice(0, 100),
        goal: a.goal || a.title || a.prompt.slice(0, 400),
        scopeFiles: a.scope_files || [],
        constraints: a.constraints || [],
        verification: a.verification || [],
        prompt: a.prompt,
        cwd: a.cwd,
        agentName: a.agent_name || "codex",
        sandbox: needsApproval ? requestedSandbox : effectiveGrant.sandbox,
        worktree: a.worktree ?? isWritable,
        engine: a.engine || settings.engineMode,
        model: a.model ?? settings.model,
        reasoningEffort: a.reasoning_effort || settings.reasoningEffort,
        requireCritique: a.require_critique ?? true,
        enableBoard: a.enable_board ?? true,
        resumeLocalThreadId: a.resume_local_thread_id,
        developerInstructions: a.developer_instructions,
        status: needsApproval ? "draft" : "dispatched",
      });
      if (needsApproval) {
        return {
          status: "awaiting_user_approval",
          workOrder: wo,
          message: `Created draft Work Order ${wo.id} (sandbox=${wo.sandbox}, worktree=${wo.worktree}). Ask the user to review/edit options in the Codex Bridge sidebar (Work Orders tab) and click Approve & Dispatch.`,
        };
      }
      try {
        const daemon = await resolveDaemon();
        const shouldUseDaemon =
          Boolean(daemon) &&
          (a.engine !== "app-server") &&
          (effectiveGrant.sandbox === "read-only" || a.worktree === false);
        if (shouldUseDaemon) {
          const waitSeconds = Math.min(a.wait_seconds ?? settings.maxWaitSeconds, settings.maxWaitSeconds);
          const sessionKey = a.session_id ? resolveSession(a.session_id) : undefined;
          const cursor = sessionKey ? (await boards.read(sessionKey)).seq : 0;
          const submitted = await daemon.submitJob({
            source: "agy",
            callerId: sessionKey ? `agy:${sessionKey}` : "agy-local",
            cwd: a.cwd || process.cwd(),
            sandbox: effectiveGrant.sandbox,
            model: a.model ?? settings.model,
            reasoningEffort: a.reasoning_effort || settings.reasoningEffort,
            resumeSessionId: a.resume_local_thread_id,
            goal: wo.goal,
            constraints: wo.constraints,
            acceptanceCriteria: wo.verification,
            prompt: composeDispatchedPrompt(wo),
            title: wo.title,
            sessionId: sessionKey,
            workOrderId: wo.id,
            requireCritique: a.require_critique ?? true,
            defaultWait:a.wait_seconds===undefined,
            waitMs: waitSeconds * 1000,
          });
          const agyJob = JobDetailSchema.parse(submitted.agyJob);
          try { await workOrders.syncFromJob(agyJob); } catch { /* non-fatal */ }
          if (agyJob.status === "running") {
            return { ...agyJob, waitCommand: waitCommand(store, agyJob, cursor) };
          }
          return agyJob;
        }
        return await runTurn({
          ...a,
          sandbox: effectiveGrant.sandbox,
          prompt: composeDispatchedPrompt(wo),
          work_order_id: wo.id,
        }, "dispatch");
      } catch (err) {
        const jobs = await store.jobs();
        const svcJobs = await jobService.readJobs().catch(() => []);
        if (!jobs.some(j => j.workOrderId === wo.id) && !svcJobs.some(j => j.workOrderId === wo.id)) {
          await workOrders.revertUnlinkedDispatch(wo.id, "cancelled", `Dispatch failed: ${err.message}`);
        }
        throw err;
      }
    });
  add("codex_list_work_orders", { ...scope, status: WORK_ORDER_STATUS_ENUM.optional() }, "List structured work orders", async a => {
    const view = a.scope || (a.session_id ? "session" : "all");
    const sid = view === "session" ? resolveSession(a.session_id) : (a.session_id ? resolveSession(a.session_id) : undefined);
    const orders = await workOrders.list({ sessionId: sid, scope: view, status: a.status });
    return { workOrders: orders, count: orders.length };
  });
  add("codex_update_work_order", { work_order_id: str, ...session, status: WORK_ORDER_STATUS_ENUM.optional(), decision_note: optional },
    "Record overseer review decision or cancel/close a work order (cannot dispatch drafts)", async a => {
      const updated = await workOrders.update(a.work_order_id, {
        ...(a.status !== undefined && { status: a.status }),
        ...(a.decision_note !== undefined && { decisionNote: a.decision_note }),
      }, { sessionId: a.session_id ? resolveSession(a.session_id) : undefined });
      if (a.status === "cancelled") {
        await friction.recordSafe({
          source: "overseer",
          category: "work_order_gate",
          severity: "medium",
          phase: "work_order",
          summary: `工单 ${updated.id} 被取消${updated.decisionNote ? `: ${updated.decisionNote.slice(0, 80)}` : ""}`,
          detail: updated.decisionNote,
          suggestion: "复盘取消原因，优化初始派单提示、作用域或沙箱预估。",
          workOrderId: updated.id,
          sessionId: updated.sessionId,
          sandbox: updated.sandbox,
          cwd: updated.cwd,
        });
      }
      return { workOrder: updated };
    });
  add("codex_export_work_orders", { ...scope, work_order_ids: z.array(str).optional() }, "Export selected or scoped work orders as Markdown", async a => {
    const view = a.scope || (a.session_id ? "session" : "all");
    const sid = view === "session" ? resolveSession(a.session_id) : (a.session_id ? resolveSession(a.session_id) : undefined);
    let orders = await workOrders.list({ sessionId: sid, scope: view });
    if (a.work_order_ids?.length) {
      const wanted = new Set(a.work_order_ids);
      orders = orders.filter(o => wanted.has(o.id));
    }
    const jobsById = new Map((await store.jobs()).map(j => [j.jobId, j]));
    return { markdown: formatWorkOrdersMarkdown(orders, jobsById), count: orders.length, workOrderIds: orders.map(o => o.id) };
  });
  add("codex_whip", { ...turn, ...bound, job_id: str }, "Resume a tracked job for another turn", async a => {
    if ((options.env || process.env).AGY_BRIDGE_RELAY_QUERY === "1") throw Error("项目接手轮只查询原任务");
    const svcJob = await jobService.getJob(a.job_id).catch(() => null);
    if (svcJob) {
      if (svcJob.controller !== "agy") {
        throw new Error(
          `Job ${a.job_id} is controlled by ${svcJob.controller} (read-only from agy: 查得到，但不能接管). Explicit local handoff is required before modifying or resuming.`
        );
      }
      await assertActiveController(store,"agy");
      await adapter(store.dir,"codex");
      const daemon = await resolveDaemon();
      if (daemon) {
        const settings = await store.settings();
        if (settings.workOrderMode !== "auto" && a.sandbox && a.sandbox !== "read-only" && svcJob.sandbox === "read-only") {
          throw new Error("Escalating a read-only job to writable requires user Work Order approval; create a writable codex_dispatch instead");
        }
        if (!svcJob.codexSessionId) throw new Error("No resumable thread");
        const waitSeconds = Math.min(a.wait_seconds ?? settings.maxWaitSeconds, settings.maxWaitSeconds);
        const cursor = (await boards.read(a.session_id)).seq;
        const submitted = await daemon.submitJob({
          source: "agy",
          callerId: `agy:${resolveSession(a.session_id)}`,
          cwd: svcJob.cwd,
          sandbox: enforceSandbox(a.sandbox ?? svcJob.sandbox, settings.sandbox).sandbox,
          model: a.model ?? svcJob.model,
          reasoningEffort: a.reasoning_effort || svcJob.reasoningEffort,
          resumeSessionId: svcJob.codexSessionId,
          goal: a.prompt.slice(0, 400),
          prompt: a.prompt,
          title: svcJob.title,
          sessionId: resolveSession(a.session_id),
          workOrderId: svcJob.workOrderId,
          defaultWait:a.wait_seconds===undefined,
          waitMs: waitSeconds * 1000,
        });
        const job = JobDetailSchema.parse(submitted.agyJob);
        return job.status === "running" ? { ...job, waitCommand: waitCommand(store, job, cursor) } : job;
      }
    }
    const settings = await store.settings();
    if (settings.workOrderMode !== "auto" && a.sandbox && a.sandbox !== "read-only") {
      const existing = findJob(await store.jobs(), a.job_id, resolveSession(a.session_id));
      if (existing.sandbox === "read-only") {
        throw new Error("Escalating a read-only job to writable requires user Work Order approval; create a writable codex_dispatch instead");
      }
    }
    await assertActiveController(store,"agy");
    return runTurn(a, "whip");
  });
  add("codex_status", { ...scope, job_id: optional }, "Read job status and final response", async a => {
    const jobs = await store.jobs();
    const sid = a.session_id !== undefined ? resolveSession(a.session_id) : undefined;
    if (a.job_id) {
      const legacy = jobs.find(j => j.jobId === a.job_id && (sid === undefined || j.sessionId === sid));
      if (legacy) return JobDetailSchema.parse(legacy);
      const shared = await jobService.getJobForAgy(a.job_id, sid);
      if (shared) return shared;
      throw new Error("Job not found for this session");
    }
    const view = a.scope || (sid ? "session" : "all");
    const legacyList = scoped(jobs, sid, view).map(j => JobSummarySchema.parse(j));
    const seen = new Set(legacyList.map(j => j.jobId));
    const sharedList = (await jobService.listJobsForAgy({ sessionId: sid, scope: view }))
      .filter(j => !seen.has(j.jobId))
      .map(j => JobSummarySchema.parse(j));
    return { jobs: [...legacyList, ...sharedList] };
  });
  add("codex_trace", { ...target, types: z.array(JobEventSchema.shape.type).optional(), offset: integer(0, 1e9), limit: integer(1, 250) },
    "Read filtered job events", async a => {
      const sid = a.session_id !== undefined ? resolveSession(a.session_id) : undefined;
      const jobs = await store.jobs();
      let j = jobs.find(item => item.jobId === a.job_id && (sid === undefined || item.sessionId === sid));
      if (!j) j = await jobService.getJobForAgy(a.job_id, sid);
      if (!j) throw new Error("Job not found for this session");
      const events = j.events.filter(e => !a.types || a.types.includes(e.type)), start = a.offset || 0;
      return { events: events.slice(start, start + (a.limit || 50)), total: events.length };
    });
  add("codex_abort", { ...target, reason: optional }, "Interrupt an active job", async a => {
    if ((options.env || process.env).AGY_BRIDGE_RELAY_QUERY === "1") throw Error("项目接手轮只查询原任务");
    const svcJob = await jobService.getJob(a.job_id).catch(() => null);
    if (svcJob) {
      if (svcJob.controller !== "agy") {
        throw new Error(
          `Job ${a.job_id} is controlled by ${svcJob.controller} (read-only from agy: 查得到，但不能接管). Explicit local handoff is required before aborting.`
        );
      }
      const daemon = await resolveDaemon();
      if (daemon) {
        const res = await daemon.cancelJob({ jobId: a.job_id, actorController: "agy", reason: a.reason });
        return JobDetailSchema.parse(res.agyJob);
      }
      const res = await jobService.cancelJob(a.job_id, { actorController: "agy", reason: a.reason });
      return jobService.toAgyJobDetail(res.job);
    }
    if ((await store.jobs()).some(j=>j.jobId===a.job_id && j.changeRequest))
      throw Error("此任务由 Gemini 网页申请，查得到，但不能接管。请在本机核对并中止");
    return engine.abort(a.job_id, a.session_id, a.reason);
  });
  add("codex_worktree_cleanup", { ...target, force: z.boolean().optional() }, "Remove a finished job's managed Git worktree", a =>
    store.mutateJobs(async jobs => {
      const j = findJob(jobs, a.job_id, a.session_id);
      await cleanupWorktree(store.dir, j, a.force); delete j.worktreePath; delete j.executionCwd;
      return { jobId: j.jobId, cleaned: true };
    }));
  add("codex_list_local_sessions", localList, "Search local Codex session history", a => listLocalSessions(a, options.home));
  add("codex_read_local_session", { ...localDetail, max_chars_per_turn: integer(1, 120000), max_total_chars: integer(1, 240000) },
    "Read bounded local session turns", a => readLocalSession(a, options.home));
  add("codex_queue_message", { thread_id: str, message: str, resume: z.boolean().optional(), cwd: optional }, "Queue a message on a local Codex thread",
    async a => {
      const cap = await engine.cap();
      if (!cap.flags["queue --thread"] || !cap.flags["queue --message"] || (a.resume && !cap.flags["queue --resume"]))
        throw new Error("Requested queue options unavailable");
      const argv = ["queue", "--thread=" + a.thread_id, "--message=" + a.message];
      if (a.resume) argv.push("--resume");
      const out = await (options.run || collect)(cap, argv, { cwd: a.cwd, env: options.env });
      return { queued: true, output: out.stdout.trim(), warning: out.stderr.trim() || undefined };
    });
  add("bridge_health", { refresh: z.boolean().optional() }, "Probe installed CLIs and bridge health", a => health(a.refresh));
  add("codex_log_friction", {
    summary: str,
    category: FRICTION_CATEGORY_ENUM.optional(),
    severity: FRICTION_SEVERITY_ENUM.optional(),
    phase: FRICTION_PHASE_ENUM.optional(),
    detail: z.string().optional(),
    suggestion: z.string().optional(),
    duration_ms: integer(0, 86_400_000),
    job_id: optional,
    work_order_id: optional,
    session_id: OPTIONAL_SESSION_ID,
    source: FRICTION_SOURCE_ENUM.optional(),
  }, "Record a dispatch or execution friction point for later workflow optimization", async a => {
    const rec = await friction.record({
      source: a.source || "overseer",
      category: a.category || "manual_note",
      severity: a.severity || "medium",
      phase: a.phase || "other",
      summary: a.summary,
      detail: a.detail,
      suggestion: a.suggestion,
      durationMs: a.duration_ms,
      jobId: a.job_id,
      workOrderId: a.work_order_id,
      sessionId: a.session_id ? resolveSession(a.session_id) : undefined,
    });
    return { frictionRecord: rec };
  });
  add("codex_list_friction", {
    ...scope,
    status: FRICTION_STATUS_ENUM.optional(),
    category: FRICTION_CATEGORY_ENUM.optional(),
    limit: integer(1, 200),
  }, "List logged dispatch/execution friction points and frequency summary", async a => {
    const records = await listScopedFriction(a);
    return {
      records,
      summary: summarizeFriction(records),
      total: records.length,
      openCount: records.filter(r => r.status === "open").length,
    };
  });
  add("codex_export_friction", {
    ...scope,
    status: FRICTION_STATUS_ENUM.optional(),
    friction_ids: z.array(str).optional(),
  }, "Export dispatch/execution friction logs as a Markdown optimization report", a => exportFrictionReport(a));
  registerBoard(server, boards);
  registerAppTools(server);
  return server;
}
if (isMain(import.meta.url)) {
  const store = new Storage();
  await store.recoverInterrupted();
  const workOrders = new WorkOrderStore(store.dir);
  const friction = new FrictionStore(store.dir);
  const openTerminal = launchJobTerminal;
  const engine = new EngineManager(store, { workOrders, openTerminal, friction });
  const server = createCodexServer({ store, engine, workOrders, openTerminal, friction, useDaemon: true });
  const shutdown = async () => {
    await engine.dispose();
    await server.close();
  };
  process.stdin.once("end", () => shutdown().catch(e => console.error(e.message)));
  await server.connect(new StdioServerTransport());
}

