import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { APP_URI, APP_MIME_TYPE, APP_ONLY_META, SANDBOX_ENUM, SANDBOX_RANK, ENGINE_MODE_ENUM, SCOPE_ENUM, TAB_ENUM,
  WORK_ORDER_STATUS_ENUM, TERMINAL_MODE_ENUM, TERMINAL_THREAD_ID, FRICTION_CATEGORY_ENUM, FRICTION_SEVERITY_ENUM,
  FRICTION_STATUS_ENUM, FRICTION_PHASE_ENUM, FRICTION_SOURCE_ENUM, enforceSandbox,
  SettingsSchema, JobEventSchema, JobDetailSchema, JobSummarySchema, SnapshotSchema, LIMITS, EFFORT_SCHEMA, AGENT_NAME_SCHEMA,
  REQUIRED_SESSION_ID, OPTIONAL_SESSION_ID, BOARD_PIN_FIELDS, BOARD_POST_FIELDS } from "../shared/schemas.mjs";
import { Storage, isMain, findJob } from "./storage.mjs";
import { register, registerBoard } from "./board-mcp.mjs";
import { BoardStore, resolveSession } from "./board-store.mjs";
import { EngineManager } from "./engine-manager.mjs";
import { cleanupWorktree, worktreeDiff } from "./worktree.mjs";
import { listLocalSessions, readLocalSession } from "./local-sessions.mjs";
import { collect, healthReport } from "./capabilities.mjs";
import { WorkOrderStore, composeDispatchedPrompt, formatWorkOrdersMarkdown } from "./work-orders.mjs";
import { FrictionStore, summarizeFriction, formatFrictionMarkdown } from "./friction-store.mjs";
import { launchJobTerminal } from "./terminal-launcher.mjs";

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
function waitCommand(store, job, cursor) {
  const argv = [process.execPath, fileURLToPath(new URL("../../scripts/wait-job.mjs", import.meta.url)),
    "--data-dir", store.dir, "--job", job.jobId, "--whip-count", String(job.whipCount)];
  if (job.sessionId) argv.push("--session-id", job.sessionId, "--board-since", String(cursor));
  const windows = process.platform === "win32";
  const quote = s => "'" + s.replaceAll("'", windows ? "''" : "'\\''") + "'";
  return (windows ? "& " : "") + argv.map(quote).join(" ");
}

export function createCodexServer(options = {}) {
  const store = options.store || new Storage(), boards = new BoardStore(store.dir);
  const workOrders = options.workOrders || new WorkOrderStore(store.dir);
  const friction = options.friction || new FrictionStore(store.dir);
  const openTerminal = options.openTerminal || ((opts) => launchJobTerminal({ ...opts, env: options.env, probeImpl: options.probe }));
  const engine = options.engine || new EngineManager(store, { ...options, workOrders, openTerminal, friction });
  const server = new McpServer({ name: "codex-bridge", version: "0.2.2" });
  const add = (name, fields, desc, fn, meta) => register(server, name, fields, desc, fn, meta);
  const app = (name, fields, desc, fn) => add(name, fields, desc, fn, APP_ONLY_META);
  const health = async (refresh = false) => {
    const settings = await store.settings();
    return healthReport(store, engine.info(settings.engineMode), { ...options, refresh });
  };
  const listScopedFriction = async (a = {}) => {
    const view = a.scope || (a.session_id ? "session" : "all");
    const sid = view === "session" ? resolveSession(a.session_id) : (a.session_id ? resolveSession(a.session_id) : undefined);
    const all = await friction.list({ scope: "all", status: a.status, category: a.category });
    const records = view === "all" ? all : all.filter(r => !r.sessionId || r.sessionId === sid);
    return typeof a.limit === "number" ? records.slice(0, a.limit) : records;
  };
  const exportFrictionReport = async (a = {}) => {
    let records = await listScopedFriction(a);
    if (a.friction_ids?.length) {
      const wanted = new Set(a.friction_ids);
      records = records.filter(r => wanted.has(r.id));
    }
    return {
      markdown: formatFrictionMarkdown(records),
      count: records.length,
      openCount: records.filter(r => r.status === "open").length,
      frictionIds: records.map(r => r.id),
    };
  };
  async function snapshot(args = {}) {
    const [all, settings, allBoards, allOrders, allFrictions, report] = await Promise.all([
      store.jobs(), store.settings(), boards.sessions(), workOrders.list({ scope: "all" }), friction.list({ scope: "all" }), health(),
    ]);
    const id = args.session_id ? resolveSession(args.session_id) : all.find(j => j.jobId === args.selected_job_id)?.sessionId;
    const view = args.scope || (id ? "session" : "all");
    const jobs = scoped(all, id, view);
    const scopedOrders = view === "all" ? allOrders : allOrders.filter(o => o.sessionId === id);
    const scopedFrictions = view === "all" ? allFrictions : allFrictions.filter(f => !f.sessionId || f.sessionId === id);
    const selected = args.selected_job_id ? jobs.find(j => j.jobId === args.selected_job_id) : jobs[0];
    let selectedJob = selected && { ...selected };
    if (args.include_diff && selected?.worktreePath) {
      try { Object.assign(selectedJob, await worktreeDiff(selected)); }
      catch (e) { selectedJob.diffStat = "Diff unavailable: " + e.message; }
    }
    const ids = new Set([id, ...all.map(j => j.sessionId), ...allBoards.map(b => b.sessionId), ...allOrders.map(o => o.sessionId)].filter(Boolean));
    const sessions = [...ids].map(sessionId => {
      const b = allBoards.find(item => item.sessionId === sessionId);
      return { sessionId, label: sessionId, jobCount: all.filter(j => j.sessionId === sessionId).length,
        pinCount: b?.pins.length || 0, messageCount: b?.messages.length || 0 };
    });
    const board = id ? await boards.read(id) : null;
    const names = new Set(["overseer", ...all.filter(j => j.sessionId === id).map(j => j.agentName)]);
    for (const m of board?.messages || []) { names.add(m.from); names.add(m.to); }
    return SnapshotSchema.parse({ settings, scope: view, activeSessionId: id, requestedTab: args.tab, models: engine.app.models,
      engine: engine.info(settings.engineMode, all.filter(j => j.status === "running").length),
      counts: {
        session: all.filter(j => j.sessionId === id).length,
        all: all.length,
        reverseCalls: report.reverseBridge.logEntries,
        workOrders: scopedOrders.length,
        draftWorkOrders: allOrders.filter(o => o.status === "draft").length,
        openFrictions: scopedFrictions.filter(f => f.status === "open").length,
        totalFrictions: allFrictions.length,
      },
      jobs, workOrders: scopedOrders, frictions: scopedFrictions, selectedJob: selectedJob || null, sessions, board, boardAgentNames: [...names],
      healthSummary: { status: report.status, codexVersion: report.codex.version, agyVersion: report.agy.version,
        warningCount: report.codex.warnings.length + report.agy.warnings.length + Number(!!report.localSessions.warning) } });
  }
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
    const job = await engine[method](a);
    return job.status === "running" ? { ...job, waitCommand: waitCommand(store, job, cursor) } : job;
  };
  add("codex_dispatch", { ...turn, ...session, title: optional, agent_name: AGENT_NAME_SCHEMA.optional(), cwd: optional,
    worktree: z.boolean().optional(), enable_board: z.boolean().optional(), engine: ENGINE_MODE_ENUM.optional(),
    developer_instructions: optional, resume_local_thread_id: optional, require_critique: z.boolean().optional(),
    goal: optional, scope_files: z.array(z.string()).optional(), constraints: z.array(z.string()).optional(),
    verification: z.array(z.string()).optional(), draft_only: z.boolean().optional() },
    "Start a tracked Codex turn (or create a draft Work Order awaiting user approval for writable tasks)",
    async a => {
      const settings = await store.settings();
      const requestedSandbox = a.sandbox || settings.sandbox;
      const isWritable = requestedSandbox !== "read-only";
      const needsApproval = Boolean(a.draft_only) ||
        settings.workOrderMode === "always-confirm" ||
        (settings.workOrderMode === "write-confirm" && isWritable);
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
        return await runTurn({
          ...a,
          sandbox: effectiveGrant.sandbox,
          prompt: composeDispatchedPrompt(wo),
          work_order_id: wo.id,
        }, "dispatch");
      } catch (err) {
        const jobs = await store.jobs();
        if (!jobs.some(j => j.workOrderId === wo.id)) {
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
    const settings = await store.settings();
    if (settings.workOrderMode !== "auto" && a.sandbox && a.sandbox !== "read-only") {
      const existing = findJob(await store.jobs(), a.job_id, resolveSession(a.session_id));
      if (existing.sandbox === "read-only") {
        throw new Error("Escalating a read-only job to writable requires user Work Order approval; create a writable codex_dispatch instead");
      }
    }
    return runTurn(a, "whip");
  });
  add("codex_status", { ...scope, job_id: optional }, "Read job status and final response", async a => {
    const jobs = await store.jobs();
    if (a.job_id) return JobDetailSchema.parse(findJob(jobs, a.job_id, a.session_id));
    return { jobs: scoped(jobs, a.session_id, a.scope || (a.session_id ? "session" : "all")).map(j => JobSummarySchema.parse(j)) };
  });
  add("codex_trace", { ...target, types: z.array(JobEventSchema.shape.type).optional(), offset: integer(0, 1e9), limit: integer(1, 250) },
    "Read filtered job events", async a => {
      const j = findJob(await store.jobs(), a.job_id, a.session_id);
      const events = j.events.filter(e => !a.types || a.types.includes(e.type)), start = a.offset || 0;
      return { events: events.slice(start, start + (a.limit || 50)), total: events.length };
    });
  add("codex_abort", { ...target, reason: optional }, "Interrupt an active job", a => engine.abort(a.job_id, a.session_id, a.reason));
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
  app("app_get_snapshot", { ...scope, selected_job_id: optional, include_diff: z.boolean().optional() }, "Read monitor state", snapshot);
  const s = SettingsSchema.partial().shape;
  app("app_update_settings", { ...scope, selected_job_id: optional, model: s.model, reasoningEffort: s.reasoningEffort,
    engineMode: s.engineMode, sandbox: s.sandbox, workOrderMode: s.workOrderMode,
    autoOpenTerminal: s.autoOpenTerminal, terminalMode: s.terminalMode, maxWaitSeconds: s.maxWaitSeconds },
    "Save sidebar settings", async a => {
      const { session_id, scope: view, selected_job_id, ...changes } = a;
      await store.updateSettings(changes);
      return snapshot({ session_id, scope: view, selected_job_id });
    });
  app("app_control_engine", { ...scope, selected_job_id: optional, action: z.enum(["connect","reconnect","stop","switch_exec","switch_app_server"]) },
    "Control the active engine", async a => { await engine.control(a.action); return snapshot(a); });
  app("app_abort_job", target, "Interrupt a job", async a => { await engine.abort(a.job_id, a.session_id); return snapshot({ ...a, selected_job_id: a.job_id }); });
  app("app_delete_job", target, "Delete a finished job", async a => {
    await store.mutateJobs(jobs => {
      const j = findJob(jobs, a.job_id, a.session_id);
      if (j.status === "running" || j.worktreePath) throw new Error("Finish the job and clean its worktree before deleting");
      jobs.splice(jobs.indexOf(j), 1);
    });
    return snapshot(a);
  });
  app("app_clear_history", scope, "Remove finished history entries", async a => {
    const view = a.scope || (a.session_id ? "session" : "all");
    if (view === "session") resolveSession(a.session_id);
    await store.mutateJobs(jobs => {
      for (let i = jobs.length - 1; i >= 0; i--) {
        const j = jobs[i];
        if ((view === "all" || j.sessionId === a.session_id) && j.status !== "running" && !j.worktreePath) jobs.splice(i, 1);
      }
    });
    return snapshot(a);
  });
  const boardApp = (name, fields, action) => app(name, { ...bound, ...fields }, "Update the current session board", async a => {
    await action(resolveSession(a.session_id), a); return snapshot(a);
  });
  const { from, ...appPost } = BOARD_POST_FIELDS;
  boardApp("app_board_post", appPost, (id, a) => boards.post(id, a));
  boardApp("app_board_pin", BOARD_PIN_FIELDS, (id, a) => boards.pin(id, a));
  boardApp("app_board_unpin", { key: BOARD_PIN_FIELDS.key }, (id, a) => boards.unpin(id, a.key));
  boardApp("app_board_clear", {}, id => boards.clear(id));
  app("app_list_local_sessions", localList, "Search local sessions", a => listLocalSessions(a, options.home));
  app("app_read_local_session", localDetail, "Inspect a local session", a => readLocalSession(a, options.home));
  app("app_list_reverse_logs", { limit: integer(1, LIMITS.maxReverseLogs) }, "Read reverse consultation history", a => store.reverseLogs(a.limit));
  app("app_run_health_check", { refresh: z.boolean().optional() }, "Inspect CLI capability details", async a => ({ health: await health(a.refresh) }));
  app("app_open_terminal", { ...scope, job_id: optional, thread_id: TERMINAL_THREAD_ID.optional(), cwd: optional, mode: TERMINAL_MODE_ENUM.optional() },
    "Open a standalone terminal for a tracked job or local Codex thread", async a => {
      if (Boolean(a.job_id) === Boolean(a.thread_id)) throw new Error("Provide exactly one of job_id or thread_id");
      const view = a.scope || (a.session_id ? "session" : "all");
      const runOpen = async (opts) => {
        try {
          const res = await openTerminal(opts);
          if (res?.terminalKind === "powershell") {
            await friction.recordSafe({
              source: "auto",
              category: "terminal_launch",
              severity: "low",
              phase: "terminal",
              summary: "Windows Terminal (wt.exe) 未命中或路径含分号，回退至 PowerShell 控制台",
              suggestion: "建议安装/修复 Windows Terminal 或避免在数据/工作路径中使用分号 ;。",
              jobId: opts.job?.jobId,
              sessionId: opts.job?.sessionId || a.session_id,
              cwd: opts.job?.cwd || opts.cwd,
            });
          }
          return res;
        } catch (err) {
          await friction.recordSafe({
            source: "auto",
            category: "terminal_launch",
            severity: "medium",
            phase: "terminal",
            summary: `独立终端拉起失败: ${err.message.slice(0, 120)}`,
            detail: err.message,
            suggestion: "检查健康页 codex resume 探测与系统终端路径（wt.exe / PowerShell）。",
            jobId: opts.job?.jobId || a.job_id,
            sessionId: opts.job?.sessionId || a.session_id,
            cwd: opts.job?.cwd || opts.cwd,
          });
          throw err;
        }
      };
      if (a.thread_id) {
        if (a.mode && a.mode !== "tui-only") throw new Error("A local thread requires tui-only mode");
        const running = (await store.jobs()).find(j => j.threadId === a.thread_id && j.status === "running");
        if (running) return runOpen({ dataDir: store.dir, mode: "tui-only", job: running });
        return runOpen({ dataDir: store.dir, mode: "tui-only", job: null, threadId: a.thread_id, cwd: a.cwd });
      }
      const sid = view === "session" ? resolveSession(a.session_id) : undefined;
      const [jobs, settings] = await Promise.all([store.jobs(), store.settings()]);
      const job = findJob(jobs, a.job_id, sid);
      const mode = a.mode ?? settings.terminalMode;
      if (mode === "tui-only" && job.status !== "running" && !job.threadId) throw new Error("This job has no resumable thread");
      return runOpen({ dataDir: store.dir, mode, job });
    });
  const woEditFields = {
    work_order_id: str,
    title: optional,
    goal: z.string().optional(),
    scopeFiles: z.array(z.string()).optional(),
    constraints: z.array(z.string()).optional(),
    verification: z.array(z.string()).optional(),
    prompt: z.string().optional(),
    sandbox: SANDBOX_ENUM.optional(),
    worktree: z.boolean().optional(),
    engine: ENGINE_MODE_ENUM.optional(),
    model: z.string().optional(),
    reasoningEffort: EFFORT_SCHEMA.optional(),
    requireCritique: z.boolean().optional(),
  };
  app("app_update_work_order", { ...scope, selected_job_id: optional, ...woEditFields, status: WORK_ORDER_STATUS_ENUM.optional(), decisionNote: z.string().optional() },
    "Edit a draft work order or record a review decision from the sidebar", async a => {
      const { session_id, scope: view, selected_job_id, work_order_id, ...changes } = a;
      const sid = view === "session" ? resolveSession(session_id) : (session_id ? resolveSession(session_id) : undefined);
      const updated = await workOrders.update(work_order_id, changes, { sessionId: sid });
      if (changes.status === "cancelled") {
        await friction.recordSafe({
          source: "user",
          category: "work_order_gate",
          severity: "medium",
          phase: "work_order",
          summary: `工单 ${updated.id} 在侧边栏被取消${updated.decisionNote ? `: ${updated.decisionNote.slice(0, 80)}` : ""}`,
          detail: updated.decisionNote,
          suggestion: "复盘工单取消原因，减少无效派单或范围错误。",
          workOrderId: updated.id,
          sessionId: updated.sessionId || sid,
          sandbox: updated.sandbox,
          cwd: updated.cwd,
        });
      }
      return snapshot({ session_id, scope: view, selected_job_id });
    });
  app("app_approve_work_order", { ...scope, selected_job_id: optional, ...woEditFields, raiseCeilingIfNeeded: z.boolean().optional() },
    "Approve, optionally edit, and dispatch a draft work order from the sidebar", async a => {
      const { session_id, scope: view, selected_job_id, work_order_id, raiseCeilingIfNeeded, ...edits } = a;
      const sid = view === "session" ? resolveSession(session_id) : (session_id ? resolveSession(session_id) : undefined);
      const approved = await workOrders.claimDraft(work_order_id, edits, { sessionId: sid });
      const settings = await store.settings();
      if (raiseCeilingIfNeeded && SANDBOX_RANK[approved.sandbox] > SANDBOX_RANK[settings.sandbox]) {
        await store.updateSettings({ sandbox: approved.sandbox });
        const gateWaitMs = Number.isFinite(Date.parse(approved.createdAt))
          ? Math.max(0, Date.now() - Date.parse(approved.createdAt))
          : undefined;
        await friction.recordSafe({
          source: "auto",
          category: "work_order_gate",
          severity: "low",
          phase: "work_order",
          durationMs: gateWaitMs,
          summary: `批准可写工单 ${approved.id} 时需同步放行全局沙箱上限 (${settings.sandbox} -> ${approved.sandbox})`,
          suggestion: "若当前工作区长期允许修改，可在侧边栏设置中预设沙箱上限减少阻塞次数。",
          workOrderId: approved.id,
          sessionId: approved.sessionId || session_id,
          sandbox: approved.sandbox,
          cwd: approved.cwd,
        });
      }
      try {
        const job = await engine.dispatch({
          work_order_id: approved.id,
          session_id: approved.sessionId || session_id,
          title: approved.title,
          agent_name: approved.agentName,
          cwd: approved.cwd,
          prompt: composeDispatchedPrompt(approved),
          sandbox: approved.sandbox,
          worktree: approved.worktree,
          enable_board: approved.enableBoard,
          engine: approved.engine,
          model: approved.model || undefined,
          reasoning_effort: approved.reasoningEffort || undefined,
          require_critique: approved.requireCritique,
          resume_local_thread_id: approved.resumeLocalThreadId,
          developer_instructions: approved.developerInstructions,
          wait_seconds: 0,
        });
        return snapshot({ session_id: approved.sessionId || session_id, scope: view, selected_job_id: job.jobId || selected_job_id });
      } catch (err) {
        const jobs = await store.jobs();
        if (!jobs.some(j => j.workOrderId === approved.id)) {
          await workOrders.revertUnlinkedDispatch(approved.id, "draft", `Dispatch failed: ${err.message}`);
        }
        throw err;
      }
    });
  app("app_export_work_orders", { ...scope, work_order_ids: z.array(str).optional() },
    "Export selected work orders as Markdown", async a => {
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
  app("app_log_friction", {
    ...scope,
    selected_job_id: optional,
    summary: str,
    category: FRICTION_CATEGORY_ENUM.optional(),
    severity: FRICTION_SEVERITY_ENUM.optional(),
    phase: FRICTION_PHASE_ENUM.optional(),
    detail: z.string().optional(),
    suggestion: z.string().optional(),
  }, "Record a manual friction log entry from the sidebar", async a => {
    await friction.record({
      source: "user",
      category: a.category || "manual_note",
      severity: a.severity || "medium",
      phase: a.phase || "other",
      summary: a.summary,
      detail: a.detail,
      suggestion: a.suggestion,
      jobId: a.selected_job_id,
      sessionId: a.session_id ? resolveSession(a.session_id) : undefined,
    });
    return snapshot({ session_id: a.session_id, scope: a.scope, selected_job_id: a.selected_job_id });
  });
  app("app_update_friction", {
    ...scope,
    selected_job_id: optional,
    friction_id: str,
    status: FRICTION_STATUS_ENUM.optional(),
    severity: FRICTION_SEVERITY_ENUM.optional(),
    resolutionNote: z.string().optional(),
    suggestion: z.string().optional(),
  }, "Update friction item status or resolution note from the sidebar", async a => {
    const view = a.scope || (a.session_id ? "session" : "all");
    const sid = view === "session" ? resolveSession(a.session_id) : undefined;
    await friction.update(a.friction_id, {
      status: a.status,
      severity: a.severity,
      resolutionNote: a.resolutionNote,
      suggestion: a.suggestion,
    }, { sessionId: sid });
    return snapshot({ session_id: a.session_id, scope: view, selected_job_id: a.selected_job_id });
  });
  app("app_clear_friction", {
    ...scope,
    selected_job_id: optional,
    mode: z.enum(["resolved", "all"]).optional(),
  }, "Clear resolved/dismissed or all friction logs", async a => {
    const view = a.scope || (a.session_id ? "session" : "all");
    const sid = view === "session" ? resolveSession(a.session_id) : undefined;
    await friction.clear({ mode: a.mode || "resolved", scope: view, sessionId: sid });
    return snapshot({ session_id: a.session_id, scope: view, selected_job_id: a.selected_job_id });
  });
  app("app_export_friction", { ...scope, status: FRICTION_STATUS_ENUM.optional(), friction_ids: z.array(str).optional() },
    "Export friction logs as a Markdown optimization report from the sidebar", a => exportFrictionReport(a));
  return server;
}
if (isMain(import.meta.url)) {
  const store = new Storage();
  await store.recoverInterrupted();
  const workOrders = new WorkOrderStore(store.dir);
  const friction = new FrictionStore(store.dir);
  const openTerminal = launchJobTerminal;
  const engine = new EngineManager(store, { workOrders, openTerminal, friction });
  const server = createCodexServer({ store, engine, workOrders, openTerminal, friction });
  const shutdown = async () => {
    const entries = [...engine.live.values()];
    for (const entry of entries) entry.controller.abort(new Error("Bridge transport closed"));
    await Promise.allSettled(entries.map(entry => entry.done));
    engine.app.stop();
    await server.close();
  };
  process.stdin.once("end", () => shutdown().catch(e => console.error(e.message)));
  await server.connect(new StdioServerTransport());
}

