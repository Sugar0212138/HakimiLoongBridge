import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { APP_URI, APP_MIME_TYPE, APP_ONLY_META, SANDBOX_ENUM, ENGINE_MODE_ENUM, SCOPE_ENUM, TAB_ENUM,
  SettingsSchema, JobEventSchema, JobDetailSchema, JobSummarySchema, SnapshotSchema, LIMITS, EFFORT_SCHEMA, AGENT_NAME_SCHEMA,
  REQUIRED_SESSION_ID, OPTIONAL_SESSION_ID, BOARD_PIN_FIELDS, BOARD_POST_FIELDS } from "../shared/schemas.mjs";
import { Storage, isMain, findJob } from "./storage.mjs";
import { register, registerBoard } from "./board-mcp.mjs";
import { BoardStore, resolveSession } from "./board-store.mjs";
import { EngineManager } from "./engine-manager.mjs";
import { cleanupWorktree, worktreeDiff } from "./worktree.mjs";
import { listLocalSessions, readLocalSession } from "./local-sessions.mjs";
import { collect, healthReport } from "./capabilities.mjs";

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
  const engine = options.engine || new EngineManager(store, options);
  const server = new McpServer({ name: "codex-bridge", version: "0.1.1" });
  const add = (name, fields, desc, fn, meta) => register(server, name, fields, desc, fn, meta);
  const app = (name, fields, desc, fn) => add(name, fields, desc, fn, APP_ONLY_META);
  const health = async (refresh = false) => {
    const settings = await store.settings();
    return healthReport(store, engine.info(settings.engineMode), { ...options, refresh });
  };
  async function snapshot(args = {}) {
    const [all, settings, allBoards, report] = await Promise.all([store.jobs(), store.settings(), boards.sessions(), health()]);
    const id = args.session_id ? resolveSession(args.session_id) : all.find(j => j.jobId === args.selected_job_id)?.sessionId;
    const view = args.scope || (id ? "session" : "all");
    const jobs = scoped(all, id, view);
    const selected = args.selected_job_id ? jobs.find(j => j.jobId === args.selected_job_id) : jobs[0];
    let selectedJob = selected && { ...selected };
    if (args.include_diff && selected?.worktreePath) {
      try { Object.assign(selectedJob, await worktreeDiff(selected)); }
      catch (e) { selectedJob.diffStat = "Diff unavailable: " + e.message; }
    }
    const ids = new Set([id, ...all.map(j => j.sessionId), ...allBoards.map(b => b.sessionId)].filter(Boolean));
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
      counts: { session: all.filter(j => j.sessionId === id).length, all: all.length, reverseCalls: report.reverseBridge.logEntries },
      jobs, selectedJob: selectedJob || null, sessions, board, boardAgentNames: [...names],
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
    developer_instructions: optional, resume_local_thread_id: optional, require_critique: z.boolean().optional() },
    "Start a tracked Codex turn or resume a local thread", a => runTurn(a, "dispatch"));
  add("codex_whip", { ...turn, ...bound, job_id: str }, "Resume a tracked job for another turn", a => runTurn(a, "whip"));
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
  registerBoard(server, boards);
  app("app_get_snapshot", { ...scope, selected_job_id: optional, include_diff: z.boolean().optional() }, "Read monitor state", snapshot);
  const s = SettingsSchema.partial().shape;
  app("app_update_settings", { ...scope, selected_job_id: optional, model: s.model, reasoningEffort: s.reasoningEffort,
    engineMode: s.engineMode, sandbox: s.sandbox, maxWaitSeconds: s.maxWaitSeconds }, "Save sidebar settings", async a => {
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
  return server;
}
if (isMain(import.meta.url)) {
  const store = new Storage();
  await store.recoverInterrupted();
  const engine = new EngineManager(store);
  const server = createCodexServer({ store, engine });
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

