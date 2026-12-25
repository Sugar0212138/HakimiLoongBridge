import { z } from "zod";
import { APP_ONLY_META, APP_TOOL_NAMES, BOARD_PIN_FIELDS, BOARD_POST_FIELDS, DesktopSummarySchema, EFFORT_SCHEMA,
  ENGINE_MODE_ENUM, FRICTION_CATEGORY_ENUM, FRICTION_PHASE_ENUM, FRICTION_SEVERITY_ENUM, FRICTION_STATUS_ENUM,
  LIMITS, OPTIONAL_EFFORT_SCHEMA, OPTIONAL_SESSION_ID, OVERSEER_MODE_ENUM, REQUIRED_SESSION_ID, SANDBOX_ENUM, SANDBOX_RANK, SCOPE_ENUM, SettingsSchema,
  SnapshotSchema, TERMINAL_MODE_ENUM, TERMINAL_THREAD_ID, WORK_ORDER_STATUS_ENUM, buildUsageSummary } from "../shared/schemas.mjs";
import { register } from "./board-mcp.mjs";
import { resolveSession } from "./board-store.mjs";
import { applyProxyEnv, healthReport } from "./capabilities.mjs";
import { adapter } from "./adapter-access.mjs";
import { formatFrictionMarkdown } from "./friction-store.mjs";
import { listLocalSessions, createModelReader, readCodexQuota, readLocalSession, readRolloutTokenUsage } from "./local-sessions.mjs";
import { findJob, now } from "./storage.mjs";
import { composeDispatchedPrompt, formatWorkOrdersMarkdown, removableHistory } from "./work-orders.mjs";
import { worktreeDiff } from "./worktree.mjs";
import { ThreadLeaseStore, formatLeaseConflict } from "./thread-leases.mjs";
import { OverseerManager } from "./overseer-manager.mjs";
import { ProjectRelay } from "./project-relay.mjs";
import { ProjectRegistry } from "./project-registry.mjs";
import { JobService } from "./job-service.mjs";
import { createLongTaskMonitor } from "./long-task-monitor.mjs";
import { LongTaskPolicySchema } from "../shared/schemas.mjs";
import { approveChange, reviewChange } from "./harness-changes.mjs";

const str = z.string().min(1), optional = str.optional();
const integer = (low, high) => z.number().int().min(low).max(high).optional();
const session = { session_id: OPTIONAL_SESSION_ID }, bound = { session_id: REQUIRED_SESSION_ID };
const target = { job_id: str, ...session };
const scope = { ...session, scope: SCOPE_ENUM.optional() };
const localList = { query: z.string().optional(), cwd_contains: z.string().optional(), limit: integer(1, 200) };
const localDetail = { thread_id: str, tail_turns: integer(1, 500), include_tools: z.boolean().optional() };
function scoped(jobs, id, view) { return view === "all" ? jobs : jobs.filter(j => j.sessionId === id); }

export function createAppService(options) {
  const { store, boards, workOrders, friction, engine, openTerminal, home } = options;
  const threadLeases = options.threadLeases || engine.threadLeases || new ThreadLeaseStore(store.dir);
  const overseer = options.overseer || new OverseerManager(store.dir, { ...options, store });
  const projects = options.projects || new ProjectRegistry(store.dir);
  const relay = new ProjectRelay(store, projects);
  const monitor = createLongTaskMonitor(store.dir, { onReminder: options.onLongTaskReminder });
  const localService = () => options.jobService || new JobService(store.dir,{store,projects,env:options.env,autoStart:false});
  const health = options.health ?? (async (refresh = false) => {
    const settings = await store.settings();
    return healthReport(store, engine.info(settings.engineMode), { ...options, refresh });
  });
  const listScopedFriction = options.listScopedFriction ?? (async (a = {}) => {
    const view = a.scope || (a.session_id ? "session" : "all");
    const sid = view === "session" ? resolveSession(a.session_id) : (a.session_id ? resolveSession(a.session_id) : undefined);
    const all = await friction.list({ scope: "all", status: a.status, category: a.category });
    const records = view === "all" ? all : all.filter(r => !r.sessionId || r.sessionId === sid);
    return typeof a.limit === "number" ? records.slice(0, a.limit) : records;
  });
  const exportFrictionReport = options.exportFrictionReport ?? (async (a = {}) => {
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
  });
  const rolloutProbeAttempted = new Set();
  const readModels = createModelReader(home);
  let backfillPromise = null;
  const CODEX_QUOTA_TTL_MS = 180_000;
  let codexQuotaCache = { windows: [], fetchedAt: 0, source: "none" };
  let codexQuotaInFlight = null;

  function syncAppServerRateLimits() {
    const live = engine?.app?.rateLimits;
    if (live?.windows?.length && live.updatedAt > codexQuotaCache.fetchedAt) {
      codexQuotaCache = { windows: live.windows, fetchedAt: live.updatedAt, source: "app-server" };
    }
  }
  engine?.app?.on?.("rateLimits", (live) => {
    if (live?.windows?.length && live.updatedAt >= codexQuotaCache.fetchedAt) {
      codexQuotaCache = { windows: live.windows, fetchedAt: live.updatedAt, source: "app-server" };
    }
  });

  let lastDiskCheck = 0;
  let codexDiskInFlight = null;
  async function getCachedCodexQuota({ allowLiveRpc, force } = {}) {
    syncAppServerRateLimits();
    if (force && allowLiveRpc && typeof engine?.readCodexQuota === "function") {
      codexQuotaInFlight ??= (async () => {
        try {
          const live = await engine.readCodexQuota({ force: true });
          if (live?.windows?.length && (!live.updatedAt || live.updatedAt >= codexQuotaCache.fetchedAt)) {
            codexQuotaCache = { windows: live.windows, fetchedAt: live.updatedAt || Date.now(), source: "app-server" };
          }
        } catch { /* Keep the last successful sample and its timestamp. */ }
      })().finally(() => { codexQuotaInFlight = null; });
      await codexQuotaInFlight;
    }
    if (codexQuotaCache.source !== "app-server" && (force || Date.now() - lastDiskCheck >= CODEX_QUOTA_TTL_MS || codexDiskInFlight)) {
      // A snapshot may read local telemetry. Log activity never schedules a live probe.
      codexDiskInFlight ??= (async () => {
        lastDiskCheck = Date.now();
        try {
          const windows = await readCodexQuota(home);
          if (windows.length && codexQuotaCache.source !== "app-server" &&
              (force || JSON.stringify(windows) !== JSON.stringify(codexQuotaCache.windows))) {
            codexQuotaCache = { windows, fetchedAt: Date.now(), source: "rollout" };
          }
        } catch { /* The rollout may be in the middle of an update. */ }
      })().finally(() => { codexDiskInFlight = null; });
      await codexDiskInFlight;
    }
    return codexQuotaCache;
  }

  async function ensureTokenUsagePaired(allJobs, allOrders) {
    if (backfillPromise) {
      await backfillPromise;
      const [freshJobs, freshOrders] = await Promise.all([store.jobs(), workOrders.list({ scope: "all" })]);
      return { allJobs: freshJobs, allOrders: freshOrders };
    }
    const candidates = allJobs.filter((j) => {
      if (j.status === "running" || !j.threadId || j.tokenUsage) return false;
      const key = `${j.jobId}:${j.finishedAt || j.updatedAt}`;
      return !rolloutProbeAttempted.has(key);
    });
    const jobsById = new Map(allJobs.map((j) => [j.jobId, j]));
    // Recover a missing managed order link even when Codex never reported
    // token usage, e.g. after the desktop worker exited during the turn.
    const needsLink=(wo,job)=>!!(wo.changeRequest && job?.changeRequest?.key===wo.changeRequest.key &&
      wo.status==="dispatched" && (!wo.jobId || job.status!=="running"));
    const jobsByOrderId = new Map();
    for (const j of allJobs) {
      if (j.workOrderId && !jobsByOrderId.has(j.workOrderId)) jobsByOrderId.set(j.workOrderId, j);
    }
    const needsOrderSync =
      typeof workOrders?.syncFromJob === "function" &&
      allOrders.some((wo) => {
        const linked = (wo.jobId ? jobsById.get(wo.jobId) : undefined) || jobsByOrderId.get(wo.id);
        if (needsLink(wo,linked)) return true;
        if (!linked?.tokenUsage) return false;
        if (!wo.tokenUsage) return true;
        return linked.status !== "running" && (linked.tokenUsage.totalTokens || 0) > (wo.tokenUsage.totalTokens || 0);
      });
    if (!candidates.length && !needsOrderSync) {
      return { allJobs, allOrders };
    }

    let nextJobs = allJobs;
    let nextOrders = allOrders;
    backfillPromise = (async () => {
      if (candidates.length) {
        const recovered = new Map();
        for (const j of candidates) {
          rolloutProbeAttempted.add(`${j.jobId}:${j.finishedAt || j.updatedAt}`);
        }
        const results = await Promise.all(
          candidates.map(async (j) => {
            try {
              const usage = await readRolloutTokenUsage(j.threadId, home);
              return usage ? [j.jobId, usage] : null;
            } catch {
              return null;
            }
          })
        );
        for (const item of results) {
          if (item) recovered.set(item[0], item[1]);
        }
        if (recovered.size) {
          await store.mutateJobs((jobs) => {
            for (const j of jobs) {
              const u = recovered.get(j.jobId);
              if (u && !j.tokenUsage) j.tokenUsage = u;
            }
          });
          nextJobs = await store.jobs();
        }
      }

      if (typeof workOrders?.syncFromJob === "function") {
        const freshById = new Map(nextJobs.map((j) => [j.jobId, j]));
        const freshByOrderId = new Map();
        for (const j of nextJobs) {
          if (j.workOrderId && !freshByOrderId.has(j.workOrderId)) freshByOrderId.set(j.workOrderId, j);
        }
        let syncedAny = false;
        for (const wo of nextOrders) {
          const linked = (wo.jobId ? freshById.get(wo.jobId) : undefined) || freshByOrderId.get(wo.id);
          const missingLink=needsLink(wo,linked);
          if (!linked?.tokenUsage && !missingLink) continue;
          const shouldSync =
            missingLink || !wo.tokenUsage ||
            (linked.status !== "running" &&
              ((linked.tokenUsage.totalTokens || 0) > (wo.tokenUsage.totalTokens || 0) ||
                (linked.tokenUsage.updatedAt &&
                  linked.tokenUsage.updatedAt !== wo.tokenUsage.updatedAt &&
                  (linked.tokenUsage.totalTokens || 0) >= (wo.tokenUsage.totalTokens || 0))));
          if (!shouldSync) continue;
          try {
            await workOrders.syncFromJob({ ...linked, workOrderId: linked.workOrderId || wo.id }, { preserveUpdatedAt: true });
            syncedAny = true;
          } catch {
            // non-fatal
          }
        }
        if (syncedAny) {
          nextOrders = await workOrders.list({ scope: "all" });
        }
      }
    })();
    try {
      await backfillPromise;
    } finally {
      backfillPromise = null;
    }
    return { allJobs: nextJobs, allOrders: nextOrders };
  }

  const jobsForDisplay=options.jobsForDisplay ?? (()=>store.jobs());
  async function snapshot(args = {}) {
    // Only an explicit request waits for discovery. Read the rest of the snapshot afterwards.
    if (args.refresh_models) {
      const settings = await store.settings();
      if (settings.activeController !== "agy") throw Error("请先切换到 AGY 主控，再刷新模型。");
      await overseer.refreshModels({proxyUrl:settings.proxyUrl});
    }
    const [rawJobs, settings, allBoards, rawOrders, allFrictions, report, rawLeases, overseerThreads, codexThreadOwners] = await Promise.all([
      jobsForDisplay(), store.settings(), boards.sessions(), workOrders.list({ scope: "all" }), friction.list({ scope: "all" }), health(),
      threadLeases.listActive(), overseer.list(), typeof workOrders.getThreadOwners === "function" ? workOrders.getThreadOwners() : {},
    ]);
    const { allJobs: all, allOrders } = await ensureTokenUsagePaired(rawJobs, rawOrders);
    const leaseThreads = new Set(rawLeases.map(l => l.threadId));
    const activeThreadLeases = [...rawLeases];
    for (const j of all) {
      if (j.status === "running" && j.threadId && !leaseThreads.has(j.threadId)) {
        activeThreadLeases.push({
          leaseId: `job-${j.jobId}`,
          threadId: j.threadId,
          kind: "bridge_job",
          ownerPid: j.ownerPid || process.pid,
          ...(j.ownerInstanceId && { ownerInstanceId: j.ownerInstanceId }),
          jobId: j.jobId,
          cwd: j.executionCwd || j.cwd,
          label: j.title,
          acquiredAt: j.startedAt,
        });
        leaseThreads.add(j.threadId);
      }
    }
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
    const boardById = new Map(allBoards.map(b=>[b.sessionId,b]));
    const jobCounts = new Map();
    for (const j of all) jobCounts.set(j.sessionId,(jobCounts.get(j.sessionId) || 0)+1);
    const sessions = [...ids].map(sessionId => {
      const b = boardById.get(sessionId);
      return { sessionId, label: sessionId, jobCount: jobCounts.get(sessionId) || 0,
        pinCount: b?.pins.length || 0, messageCount: b?.messages.length || 0 };
    });
    const board = id ? await boards.read(id) : null;
    const names = new Set(["overseer", ...all.filter(j => j.sessionId === id).map(j => j.agentName)]);
    for (const m of board?.messages || []) { names.add(m.from); names.add(m.to); }
    const codexModels = engine.app.models?.length ? engine.app.models : await readModels();
    const agyActive = settings.activeController!=="gemini" && Boolean(report.agy.found);
    const overseerModels = typeof overseer.getCachedModels === "function"
      ? overseer.getCachedModels({ proxyUrl: settings.proxyUrl, allowProbe: agyActive })
      : [];
    let agyQuota = typeof overseer.getCachedQuota === "function"
      ? overseer.getCachedQuota({ proxyUrl: settings.proxyUrl, allowProbe: false })
      : { windows: [], fetchedAt: 0 };
    const agyConversations = typeof overseer.getCachedConversations === "function"
      ? overseer.getCachedConversations({ allowProbe: agyActive })
      : [];
    const allowCodexLiveRpc = Boolean(
      report.codex?.found &&
      (!options.desktop || engine.app?.child || args.refresh_quota) &&
      report.codexProtocol?.rateLimits !== false &&
      settings.engineMode !== "exec"
    );
    if (args.refresh_quota && report.agy?.found && typeof overseer.refreshQuota === "function") {
      await Promise.race([
        overseer.refreshQuota({ proxyUrl: settings.proxyUrl }).catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 6000).unref?.()),
      ]);
      agyQuota = overseer.getCachedQuota({ proxyUrl: settings.proxyUrl, allowProbe: false });
    }
    const codexQuota = await getCachedCodexQuota({
      allowLiveRpc: allowCodexLiveRpc,
      force: Boolean(args.refresh_quota),
    });
    const hasQuota = agyQuota.windows.length > 0 || codexQuota.windows.length > 0;
    const quotaSummary = hasQuota
      ? {
          agy: agyQuota.windows,
          codex: codexQuota.windows,
          agyUpdatedAt: agyQuota.fetchedAt ? new Date(agyQuota.fetchedAt).toISOString() : undefined,
          codexUpdatedAt: codexQuota.fetchedAt ? new Date(codexQuota.fetchedAt).toISOString() : undefined,
          updatedAt: new Date(
            Math.max(
              agyQuota.windows.length ? agyQuota.fetchedAt : 0,
              codexQuota.windows.length ? codexQuota.fetchedAt : 0,
            ) || Date.now()
          ).toISOString(),
        }
      : undefined;
    const usageSummary = buildUsageSummary(all, jobs, { selectedJob, workOrders: scopedOrders, allWorkOrders: allOrders });
    const [registry, longTasks] = await Promise.all([projects.list().catch(() => []), monitor(all)]);
    const ticket=settings.projectRelay;
    const currentSettings=ticket && !registry.some(p=>p.id===ticket.projectId && p.registrationId===ticket.registrationId)
      ? {...settings,projectRelay:null} : settings;
    const result = SnapshotSchema.parse({ settings:currentSettings, scope: view, activeSessionId: id, requestedTab: args.tab, models: codexModels, overseerModels,
      codexCapabilities: report.codexProtocol,
      ...(quotaSummary ? { quotaSummary } : {}),
      ...(agyConversations.length ? { agyConversations } : {}),
      ...(codexThreadOwners && Object.keys(codexThreadOwners).length ? { codexThreadOwners } : {}),
      engine: engine.info(settings.engineMode, all.filter(j => j.status === "running").length +
        longTasks.filter(j => j.service && j.status === "running").length),
      counts: {
        session: all.filter(j => j.sessionId === id).length,
        all: all.length,
        reverseCalls: report.reverseBridge.logEntries,
        workOrders: scopedOrders.length,
        draftWorkOrders: allOrders.filter(o => o.status === "draft").length,
        openFrictions: scopedFrictions.filter(f => f.status === "open").length,
        totalFrictions: allFrictions.length,
        overseerRunning: overseerThreads.filter(t => t.status === "running").length,
      },
      usageSummary,
      activeThreadLeases,
      overseerThreads,
      registeredProjects: registry.map(p => p.id),
      projectLongTasks: registry.filter(p => p.longTask || p.nextAgyLongTask).map(p => ({ projectId:p.id, policy:p.longTask,nextAgy:p.nextAgyLongTask })),
      longTasks,
      jobs, workOrders: scopedOrders, frictions: scopedFrictions, selectedJob: selectedJob || null, sessions, board, boardAgentNames: [...names],
      healthSummary: { status: report.status, codexVersion: report.codex.version, agyVersion: report.agy.version,
        warningCount: report.codex.warnings.length + report.agy.warnings.length + Number(!!report.localSessions.warning) } });
    options.onDesktopSummary?.(buildDesktopSummary(all,allOrders,allFrictions,settings,usageSummary,longTasks));
    return result;
  }

  async function getDesktopSummary() {
    const [rawJobs, rawOrders, records, settings] = await Promise.all([
      jobsForDisplay(), workOrders.list({ scope: "all" }), friction.list({ scope: "all" }), store.settings(),
    ]);
    const { allJobs: all, allOrders: orders } = await ensureTokenUsagePaired(rawJobs, rawOrders);
    return buildDesktopSummary(all,orders,records,settings,buildUsageSummary(all, all, { workOrders: orders, allWorkOrders: orders }),await monitor(all));
  }
  function buildDesktopSummary(all,orders,records,settings,usage,longTasks) {
    const running = all.filter(job => job.status === "running");
    for (const j of longTasks) {
      if (j.service && j.status === "running") running.push({ title:[j.projectId,j.jobId].filter(Boolean).join(" · "), startedAt:j.longTask.startedAt });
    }
    const active = running[0];
    const info = engine.info(settings.engineMode, running.length);
    return DesktopSummarySchema.parse({
      ...(longTasks.length && { longTasks }),
      runningJobs: running.length,
      draftWorkOrders: orders.filter(order => order.status === "draft").length,
      openFrictions: records.filter(record => record.status === "open").length,
      totalJobs: all.length + longTasks.filter(j => j.service).length,
      todayTokens: usage.todayTotal.totalTokens,
      allTokens: usage.allTotal.totalTokens,
      activeJobTitle: active?.title,
      activeJobStartedAt: active?.startedAt,
      activeJobTokens: active?.tokenUsage?.totalTokens,
      engineState: info.state,
      activeDriver: info.activeDriver,
      sandbox: settings.sandbox,
      workOrderMode: settings.workOrderMode,
      updatedAt: now(),
    });
  }

  const appTools = [];
  let parallel;
  const app = (name, fields, description, handler) => appTools.push({ name, fields, description, handler });
  app("app_get_snapshot", { ...scope, selected_job_id: optional, include_diff: z.boolean().optional(),
    refresh_quota: z.boolean().optional(), refresh_models: z.boolean().optional() }, "Read monitor state", snapshot);
  const s = SettingsSchema.partial().shape;
  const relayNotes = z.object({revision: z.number().int().nonnegative(), goal: z.string().max(1200),
    decisions: z.string().max(2000), next: z.string().max(1200)});
  const webTarget = z.object({
    chat_key:z.string().regex(/^[a-f0-9]{64}$/).optional(),
    auto_review:z.boolean().optional(),
    long_task: LongTaskPolicySchema.nullable().optional(),
    request_id: z.string().regex(/^turn-[\da-f-]{36}$/i),
    dispatch_key: z.string().regex(/^exec-[\da-f-]{36}$/i),
    mode: z.enum(["new", "resume"]), resume_session_id: TERMINAL_THREAD_ID.optional(),
    model: z.string().max(80).optional(), reasoning_effort: EFFORT_SCHEMA.optional(),
  }).strict();
  app("app_project_relay", {project_id: str, notes: relayNotes.optional(), codex_sessions: z.boolean().optional(),
    ...(options.desktop && {parallel:z.record(z.unknown()).optional()}),
    context:z.record(z.unknown()).optional(),
    collaboration:z.record(z.unknown()).optional(),
    management:z.record(z.unknown()).optional(),
    long_task_default:LongTaskPolicySchema.nullable().optional(),
    codex_target: webTarget.optional()}, "Read project jobs and maintain the project handoff card", async a => {
    if (a.parallel) {
      if(!options.desktop || Object.keys(a).length!==2) throw Error("并行开发仅限独立的本机桌面请求");
      const {createParallel}=await import("./parallel.mjs");
      parallel??=createParallel(localService(),engine,options.parallelOptions);
      return parallel.invoke(a.project_id,a.parallel);
    }
    if (a.collaboration) {
      if (!options.desktop) throw Error("协作看板仅限本机桌面管理");
      const {collaborationAction}=await import("./collaboration.mjs");
      return collaborationAction(localService(),a.project_id,a.collaboration,workOrders);
    }
    if (a.context) {
      if (!options.desktop) throw Error("任务上下文仅限本机桌面管理");
      const {contextAction,claimContext,settleContext,agyContinuity}=await import("./task-context.mjs");
      const service=localService();
      if (a.context.op==="create_order") return claimContext(service,a.project_id,a.context.ticket,"order",undefined,undefined,workOrders);
      if (a.context.op!=="deliver") return contextAction(service,a.project_id,a.context,workOrders);
      const {intent,prompt,cwd,title}=await claimContext(service,a.project_id,a.context.ticket,"local",undefined,undefined,workOrders);
      if (intent.target==="agy") {
        const config=await store.settings();
        if (config.activeController!=="agy") throw Error("请先切回 AGY 并核对本轮");
        if (intent.session && (await overseer.get(intent.session)).cwd!==cwd) throw Error("原对话已变化，请核对");
        const thread=await overseer.send({thread_id:intent.session || undefined,cwd,title,prompt,relayReadOnly:true,
          proxy_url:config.proxyUrl,model:intent.session ? undefined : config.overseerModel || undefined,
          effort:intent.session ? undefined : config.overseerEffort || undefined});
        await settleContext(service,a.project_id,intent,{session:thread.id,continuity:agyContinuity(overseer,thread,prompt)});
        return {target:"agy",thread:thread.id};
      }
      const job=await dispatchTask({title,prompt,cwd,sandbox:"read-only",worktree:false},true);
      await settleContext(service,a.project_id,intent,{job:job.jobId,session:job.threadId});
      return {target:"codex",job:job.jobId};
    }
    if (a.management) {
      if (!options.desktop) throw Error("请在本机桌面管理项目");
      const {adminAction}=await import("./harness-admin.mjs");
      return adminAction(localService(),a.project_id,a.management);
    }
    if (a.long_task_default !== undefined) {
      if (!options.desktop) throw Error("请在本机桌面修改项目长任务设置");
      await projects.setLongTask(a.project_id, a.long_task_default);
    }
    if (a.notes) await relay.save(a.project_id, a.notes);
    const settings = await store.settings();
    const pending = settings.projectRelay;
    const card = await relay.read(a.project_id, settings.activeController, pending?.projectId === a.project_id ? pending.jobIds : []);
    card.longTask = (await projects.get(a.project_id))?.longTask ?? null;
    if (pending?.projectId === a.project_id && pending.registrationId===card.registrationId) {
      const handoff = await relay.prepare(settings, a.project_id, settings.activeController);
      if (handoff) {
        card.handoffText = handoff.text;
        card.handoffHasJobs = handoff.hasJobs;
      }
    }
    if (a.codex_sessions || a.codex_target) {
      if (settings.activeController !== "gemini") throw Error("请切换到 Gemini 网页主控");
      const jobs = options.jobService || new JobService(store.dir, {store, projects, env:options.env});
      if (a.codex_sessions) card.codexSessions = await jobs.listWebSessions(a.project_id);
      if (a.codex_target) {
        if (!options.desktop && (a.codex_target.chat_key || a.codex_target.auto_review || a.codex_target.long_task!==undefined))
          throw Error("请在本机桌面设置本轮对话、时限和自动复核");
        if (card.handoffHasJobs) throw Error("请先接手并查询原任务，再发起新的 Codex 派单");
        await jobs.reserveWebTarget(a.project_id, a.codex_target);
      }
    }
    return card;
  });
  app("app_update_settings", { ...scope, relay_project: optional, selected_job_id: optional, model: s.model, reasoningEffort: s.reasoningEffort,
    overseerModel: s.overseerModel, overseerEffort: s.overseerEffort, activeController: s.activeController,
    engineMode: s.engineMode, sandbox: s.sandbox, workOrderMode: s.workOrderMode,
    autoOpenTerminal: s.autoOpenTerminal, terminalMode: s.terminalMode, proxyUrl: s.proxyUrl, maxWaitSeconds: s.maxWaitSeconds },
    "Save sidebar settings", async a => {
      const { session_id, scope: view, selected_job_id, relay_project, ...changes } = a;
      if (relay_project && changes.activeController) {
        const before = await store.settings();
        if (before.activeController !== changes.activeController) {
          changes.projectRelay = await relay.capture(relay_project, changes.activeController, before.projectRelay);
        }
      }
      await store.updateSettings(changes);
      return snapshot({ session_id, scope: view, selected_job_id });
    });
  app("app_control_engine", { ...scope, selected_job_id: optional, action: z.enum(["connect","reconnect","stop","switch_exec","switch_app_server"]) },
    "Control the active engine", async a => { await engine.control(a.action); return snapshot(a); });
  app("app_abort_job", {...target,expected_round:integer(0,1e9)}, "Interrupt a job", async a => {
    if (!options.desktop && (await store.jobs()).some(j=>j.jobId===a.job_id && j.changeRequest))
      throw Error("网页修改申请只能在本机核对并中止");
    await engine.abort(a.job_id,a.session_id,undefined,a.expected_round);
    return snapshot({ ...a, selected_job_id:a.job_id });
  });
  app("app_delete_job", target, "Delete a finished job", async a => {
    let removed = null;
    await store.mutateJobs(async jobs => {
      const j = findJob(jobs, a.job_id, a.session_id);
      if (j.changeRequest && !options.desktop) throw Error("请在本机核对修改申请");
      if (j.status === "running" || j.worktreePath) throw new Error("Finish the job and clean its worktree before deleting");
      if (!(await removableHistory([j],workOrders)).has(j.jobId)) throw Error("请先验收或关闭对应修改申请，再删除执行记录");
      removed = j;
      jobs.splice(jobs.indexOf(j), 1);
    });
    if (removed?.tokenUsage && typeof workOrders?.syncFromJob === "function") {
      await workOrders.syncFromJob(removed, { preserveUpdatedAt: true }).catch(() => {});
    }
    return snapshot(a);
  });
  app("app_clear_history", scope, "Remove finished history entries", async a => {
    const view = a.scope || (a.session_id ? "session" : "all");
    if (view === "session") resolveSession(a.session_id);
    const removed = [];
    await store.mutateJobs(async jobs => {
      const removable=await removableHistory(jobs,workOrders,{includeChanges:!!options.desktop});
      for (let i = jobs.length - 1; i >= 0; i--) {
        const j = jobs[i];
        if ((view === "all" || j.sessionId === a.session_id) && removable.has(j.jobId)) {
          removed.push(j);
          jobs.splice(i, 1);
        }
      }
    });
    if (typeof workOrders?.syncFromJob === "function") {
      for (const j of removed) {
        if (j.tokenUsage) await workOrders.syncFromJob(j, { preserveUpdatedAt: true }).catch(() => {});
      }
    }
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
  app("app_list_local_sessions", localList, "Search local sessions", a => listLocalSessions(a, home));
  app("app_read_local_session", localDetail, "Inspect a local session", a => readLocalSession(a, home, options.detailCache));
  app("app_list_reverse_logs", { limit: integer(1, LIMITS.maxReverseLogs) }, "Read reverse consultation history", a => store.reverseLogs(a.limit));
  app("app_run_health_check", { refresh: z.boolean().optional() }, "Inspect CLI capability details", async a => ({ health: await health(a.refresh) }));
  app("app_open_terminal", { ...scope, job_id: optional, thread_id: TERMINAL_THREAD_ID.optional(), new_session: z.boolean().optional(), cwd: optional, sandbox: SANDBOX_ENUM.optional(), mode: TERMINAL_MODE_ENUM.optional() },
    "Open a standalone terminal for a tracked job, local Codex thread, or new folder session", async a => {
      const targets = Number(Boolean(a.job_id)) + Number(Boolean(a.thread_id)) + Number(Boolean(a.new_session));
      if (targets !== 1) throw new Error("Provide exactly one of job_id, thread_id, or new_session");
      const view = a.scope || (a.session_id ? "session" : "all");
      const runOpen = async (opts) => {
        try {
          const liveSettings = await store.settings().catch(() => null);
          const terminalEnv = liveSettings?.proxyUrl ? applyProxyEnv(options.env || process.env, liveSettings.proxyUrl) : undefined;
          const res = await openTerminal({ ...opts, threadLeases, ...(terminalEnv && { env: terminalEnv }) });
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
      if (a.new_session) {
        if (a.mode && a.mode !== "tui-only") throw new Error("A new interactive session requires tui-only mode");
        if (!a.cwd) throw new Error("Provide cwd when starting a new Codex terminal session");
        return runOpen({ dataDir: store.dir, mode: "tui-only", job: null, newSession: true, cwd: a.cwd, sandbox: a.sandbox });
      }
      if (a.thread_id) {
        if (a.mode && a.mode !== "tui-only") throw new Error("A local thread requires tui-only mode");
        const running = (await store.jobs()).find(j => j.threadId === a.thread_id && j.status === "running");
        if (running) return runOpen({ dataDir: store.dir, mode: "tui-only", job: running });
        const conflict = await threadLeases.findConflict(a.thread_id);
        if (conflict) throw new Error(formatLeaseConflict(conflict));
        return runOpen({ dataDir: store.dir, mode: "tui-only", job: null, threadId: a.thread_id, cwd: a.cwd, sandbox: a.sandbox });
      }
      const sid = view === "session" ? resolveSession(a.session_id) : undefined;
      const [jobs, settings] = await Promise.all([store.jobs(), store.settings()]);
      const job = findJob(jobs, a.job_id, sid);
      const mode = a.mode ?? settings.terminalMode;
      if (mode === "tui-only" && job.status !== "running" && !job.threadId) throw new Error("This job has no resumable thread");
      return runOpen({ dataDir: store.dir, mode, job });
    });
  app("app_dispatch_task", {
    long_task:LongTaskPolicySchema.nullable().optional(),
    ...scope,
    selected_job_id: optional,
    title: optional,
    prompt: str,
    cwd: str,
    sandbox: SANDBOX_ENUM.optional(),
    worktree: z.boolean().optional(),
    engine: ENGINE_MODE_ENUM.optional(),
    model: z.string().optional(),
    reasoning_effort: EFFORT_SCHEMA.optional(),
    require_critique: z.boolean().optional(),
    resume_local_thread_id: TERMINAL_THREAD_ID.optional(),
    create_draft_only: z.boolean().optional(),
    raiseCeilingIfNeeded: z.boolean().optional(),
    claim_thread_owner: z.boolean().optional(),
  }, "Dispatch a new or resumed Codex task directly from the HUD/sidebar", a=>dispatchTask(a));
  async function dispatchTask(a,returnJob=false) {
    if(!a.create_draft_only)await adapter(store.dir,"codex");
    const view = a.scope || (a.session_id ? "session" : "all");
    const sid = a.session_id ? resolveSession(a.session_id) : undefined;
    const settings = await store.settings();
    const requestedSandbox = a.sandbox || settings.sandbox;
    const isWritable = requestedSandbox !== "read-only";
    if (a.resume_local_thread_id && !a.create_draft_only) {
      const [allJobs, allOrders] = await Promise.all([store.jobs(), workOrders.list({ scope: "all" })]);
      const running = allJobs.find(j => j.threadId === a.resume_local_thread_id && j.status === "running");
      if (running) throw new Error(`Codex 对话 ${a.resume_local_thread_id} 已有正在运行的后台任务 (${running.jobId.slice(0, 8)})`);
      const conflict = await threadLeases.findConflict(a.resume_local_thread_id);
      if (conflict) throw new Error(formatLeaseConflict(conflict));
      const jobsById = new Map(allJobs.map(j => [j.jobId, j]));
      const jobsByWo = new Map();
      for (const j of allJobs) if (j.workOrderId && !jobsByWo.has(j.workOrderId)) jobsByWo.set(j.workOrderId, j);
      const sharingOrders = allOrders.filter(o => {
        if (o.status === "cancelled") return false;
        const tid = (o.jobId ? jobsById.get(o.jobId)?.threadId : undefined) || jobsByWo.get(o.id)?.threadId || o.resumeLocalThreadId;
        return tid === a.resume_local_thread_id;
      });
      if (sharingOrders.length > 0 && !a.claim_thread_owner) {
        throw new Error(`被控对话 ${a.resume_local_thread_id.slice(0, 8)} 已被工单 ${sharingOrders.map(o => o.id).join("、")} 使用；请先选择由新工单接管该对话，或改为新开被控对话。`);
      }
    }
    if (!a.create_draft_only && a.raiseCeilingIfNeeded && SANDBOX_RANK[requestedSandbox] > SANDBOX_RANK[settings.sandbox]) {
      await store.updateSettings({ sandbox: requestedSandbox });
    }
    const wo = await workOrders.create({
      sessionId: sid,
      title: a.title || a.prompt.slice(0, 100),
      goal: a.title || a.prompt.slice(0, 400),
      scopeFiles: [],
      constraints: [],
      verification: [],
      prompt: a.prompt,
      cwd: a.cwd,
      agentName: "codex",
      sandbox: requestedSandbox,
      worktree: a.worktree ?? isWritable,
      engine: a.engine || settings.engineMode,
      model: a.model ?? settings.model,
      reasoningEffort: a.reasoning_effort || settings.reasoningEffort,
      requireCritique: a.require_critique ?? true,
      enableBoard: Boolean(sid),
      resumeLocalThreadId: a.resume_local_thread_id,
      status: a.create_draft_only ? "draft" : "dispatched",
    });
    if (a.resume_local_thread_id && a.claim_thread_owner && typeof workOrders.setThreadOwner === "function") {
      await workOrders.setThreadOwner(a.resume_local_thread_id, wo.id);
    }
    if (a.create_draft_only) {
      return snapshot({ session_id: sid, scope: view, selected_job_id: a.selected_job_id });
    }
    try {
      const job = await engine.dispatch({
        long_task:a.long_task,
        work_order_id: wo.id,
        session_id: sid,
        title: wo.title,
        agent_name: wo.agentName,
        cwd: wo.cwd,
        prompt: composeDispatchedPrompt(wo),
        sandbox: wo.sandbox,
        worktree: wo.worktree,
        enable_board: wo.enableBoard,
        engine: wo.engine,
        model: wo.model || undefined,
        reasoning_effort: wo.reasoningEffort || undefined,
        require_critique: wo.requireCritique,
        resume_local_thread_id: wo.resumeLocalThreadId,
        wait_seconds: 0,
      });
      if (returnJob) return job;
      return snapshot({ session_id: sid, scope: view, selected_job_id: job.jobId || a.selected_job_id });
    } catch (err) {
      const jobs = await store.jobs();
      if (!jobs.some(j => j.workOrderId === wo.id)) {
        await workOrders.revertUnlinkedDispatch(wo.id, "cancelled", `Dispatch failed: ${err.message}`);
      }
      throw err;
    }
  }
  app("app_reply_work_order", {
    long_task:LongTaskPolicySchema.nullable().optional(),
    ...scope,
    selected_job_id: optional,
    work_order_id: str,
    prompt: str,
    sandbox: SANDBOX_ENUM.optional(),
    model: z.string().optional(),
    reasoning_effort: EFFORT_SCHEMA.optional(),
    raiseCeilingIfNeeded: z.boolean().optional(),
    claim_thread_owner: z.boolean().optional(),
  }, "Send a conversational follow-up / rework turn directly inside an existing Work Order", async a => {
    const view = a.scope || (a.session_id ? "session" : "all");
    const sid = view === "session" ? resolveSession(a.session_id) : (a.session_id ? resolveSession(a.session_id) : undefined);
    const wo = await workOrders.get(a.work_order_id, sid);
    if (wo.changeRequest) throw Error("请按原任务的失败证据提交返工申请");
    if (wo.status === "draft") throw new Error("草稿工单请先确认派发后再继续追问");
    if (wo.status === "cancelled") throw new Error("已取消工单不可继续追问");

    const [allJobs, allOrders, settings, threadOwners] = await Promise.all([
      store.jobs(),
      workOrders.list({ scope: "all" }),
      store.settings(),
      typeof workOrders.getThreadOwners === "function" ? workOrders.getThreadOwners() : {},
    ]);
    const linked = (wo.jobId ? allJobs.find(j => j.jobId === wo.jobId) : undefined) || allJobs.find(j => j.workOrderId === wo.id);
    const targetThreadId = linked?.threadId || wo.resumeLocalThreadId;
    if (targetThreadId) {
      const jobsById = new Map(allJobs.map(j => [j.jobId, j]));
      const jobsByWo = new Map();
      for (const j of allJobs) if (j.workOrderId && !jobsByWo.has(j.workOrderId)) jobsByWo.set(j.workOrderId, j);
      const sharingOrders = allOrders.filter(o => {
        if (o.status === "cancelled") return false;
        const tid = (o.jobId ? jobsById.get(o.jobId)?.threadId : undefined) || jobsByWo.get(o.id)?.threadId || o.resumeLocalThreadId;
        return tid === targetThreadId;
      });
      if (sharingOrders.length > 1) {
        const runningOther = allJobs.find(j => j.threadId === targetThreadId && j.status === "running" && j.workOrderId !== wo.id);
        if (runningOther) {
          throw new Error(`共用被控对话 ${targetThreadId.slice(0, 8)} 正由工单 ${runningOther.workOrderId || runningOther.jobId.slice(0, 8)} 执行中，请先等待完成或停止。`);
        }
        const ownerId = threadOwners[targetThreadId];
        const validOwner = ownerId && sharingOrders.some(o => o.id === ownerId) ? ownerId : null;
        if (a.claim_thread_owner) {
          if (typeof workOrders.setThreadOwner === "function") {
            await workOrders.setThreadOwner(targetThreadId, wo.id);
          }
        } else if (!validOwner) {
          throw new Error(`被控对话 ${targetThreadId.slice(0, 8)} 同时关联了多份工单（${sharingOrders.map(o => o.id).join("、")}），请先选择指定由哪个工单使用该对话。`);
        } else if (validOwner !== wo.id) {
          throw new Error(`被控对话 ${targetThreadId.slice(0, 8)} 当前指定由工单 ${validOwner} 使用；请先切回由 ${wo.id} 使用，或前往 ${validOwner} 继续。`);
        }
      }
    }
    const requestedSandbox = a.sandbox || linked?.sandbox || wo.sandbox;
    if (a.raiseCeilingIfNeeded && SANDBOX_RANK[requestedSandbox] > SANDBOX_RANK[settings.sandbox]) {
      await store.updateSettings({ sandbox: requestedSandbox });
    }

    if (linked) {
      if (linked.status === "running") {
        throw new Error("当前工单已有正在执行的轮次，请先等待完成或点击中断");
      }
      if (!linked.threadId) {
        throw new Error("该工单尚未生成可续接的 Codex 线程 ID，请新建对话派发");
      }
      const conflict = await threadLeases.findConflict(linked.threadId, { excludeJobId: linked.jobId });
      if (conflict) throw new Error(formatLeaseConflict(conflict));
      const updatedJob = await engine.whip({
        long_task:a.long_task,
        job_id: linked.jobId,
        session_id: linked.sessionId,
        prompt: a.prompt,
        sandbox: requestedSandbox,
        model: a.model || undefined,
        reasoning_effort: a.reasoning_effort || undefined,
        wait_seconds: 0,
      });
      return snapshot({ session_id: a.session_id || wo.sessionId, scope: view, selected_job_id: updatedJob.jobId });
    }

    if (wo.resumeLocalThreadId) {
      const conflict = await threadLeases.findConflict(wo.resumeLocalThreadId);
      if (conflict) throw new Error(formatLeaseConflict(conflict));
      const resumedJob = await engine.dispatch({
        long_task:a.long_task,
        work_order_id: wo.id,
        session_id: wo.sessionId,
        title: wo.title,
        agent_name: wo.agentName,
        cwd: wo.cwd,
        prompt: a.prompt,
        sandbox: requestedSandbox,
        worktree: wo.worktree,
        enable_board: wo.enableBoard,
        engine: wo.engine,
        model: a.model || wo.model || undefined,
        reasoning_effort: a.reasoning_effort || wo.reasoningEffort || undefined,
        require_critique: wo.requireCritique,
        resume_local_thread_id: wo.resumeLocalThreadId,
        wait_seconds: 0,
      });
      return snapshot({ session_id: a.session_id || wo.sessionId, scope: view, selected_job_id: resumedJob.jobId });
    }

    throw new Error("该工单关联的任务记录已被清理，无法在原线程继续追问；请新建工单或从历史页 Resume。");
  });
  app("app_overseer_send", {
    ...scope, relay_project: optional, relay_ticket: optional,
    selected_job_id: optional,
    thread_id: optional,
    title: optional,
    prompt: str,
    cwd: optional,
    mode: OVERSEER_MODE_ENUM.optional(),
    model: z.string().optional(),
    effort: OPTIONAL_EFFORT_SCHEMA.optional(),
    conversation_id: optional,
    proxy_url: s.proxyUrl,
  }, "Send a command to Antigravity Overseer directly from Bridge so Overseer can plan, orchestrate Codex, and review results", async a => {
    const send = async () => {
      const liveSettings = await store.settings();
      if (liveSettings.activeController === "gemini") {
        throw new Error("当前主控为 Gemini 网页（activeController=gemini），悬浮窗不会将输入发送给 AGY；请在 Bridge 的 Gemini 对话中发送，或先切回 AGY。");
      }
      await adapter(store.dir,"agy");
      const proxyUrl = a.proxy_url !== undefined ? a.proxy_url : liveSettings.proxyUrl;
      if (a.proxy_url !== undefined && a.proxy_url !== liveSettings.proxyUrl) {
        await store.updateSettings({ proxyUrl: a.proxy_url });
      }
      const transfer = await relay.prepare(liveSettings, a.relay_project, "agy");
      if (a.relay_ticket && transfer?.ticket !== a.relay_ticket) throw Error("这张接力卡已经处理，请刷新项目");
      if (transfer) {
        if (a.thread_id || a.conversation_id) {
          const origin = a.thread_id ? (await overseer.list()).find(t => t.id === a.thread_id)?.cwd : a.cwd;
          if ((await projects.findByCwd(origin))?.id !== a.relay_project) throw Error("原 AGY 对话属于其他项目，请在接力卡点「在项目目录接手」");
        } else a.cwd = (await projects.resolve(a.relay_project)).cwd;
      }
      const defaultOvModel = !a.thread_id && a.model === undefined ? (liveSettings.overseerModel || undefined) : a.model;
      const defaultOvEffort = !a.thread_id && a.effort === undefined ? (liveSettings.overseerEffort || undefined) : a.effort;
      await overseer.send({
        thread_id: a.thread_id,
        title: a.title,
        ...(transfer?.hasJobs && {relayReadOnly: true}),
        prompt: transfer ? transfer.text + "\n\n" + a.prompt : a.prompt,
        cwd: a.cwd,
        mode: a.mode,
        model: defaultOvModel,
        effort: defaultOvEffort,
        conversation_id: a.conversation_id,
        proxy_url: proxyUrl,
      });
      if (transfer) await relay.consume(transfer.ticket);
    };
    if (a.relay_project) await relay.deliver(a.relay_project, send);
    else await send();
    return snapshot({ session_id: a.session_id, scope: a.scope, selected_job_id: a.selected_job_id });
  });
  app("app_overseer_abort", {
    ...scope,
    selected_job_id: optional,
    thread_id: str,
    reason: z.string().max(400).optional(),
  }, "Interrupt a running Antigravity Overseer turn", async a => {
    await overseer.abort(a.thread_id, a.reason);
    return snapshot({ session_id: a.session_id, scope: a.scope, selected_job_id: a.selected_job_id });
  });
  app("app_overseer_delete", {
    ...scope,
    selected_job_id: optional,
    thread_id: str,
    keep_work_orders: z.boolean().optional(),
    keep_worker_sessions: z.boolean().optional(),
    purge_local_sessions: z.boolean().optional(),
  }, "Delete an idle Antigravity Overseer conversation from Bridge history with explicit retention choices", async a => {
    const keepOrders = a.keep_work_orders !== false;
    const keepWorker = a.keep_worker_sessions !== false;
    const purgeLocal = Boolean(a.purge_local_sessions);

    const thread = await overseer.get(a.thread_id);
    if (thread.status === "running") {
      throw new Error("请先中断正在运行的主控对话再删除");
    }
    const [allOrders, allJobs] = await Promise.all([workOrders.list({ scope: "all" }), store.jobs()]);
    const linkedOrders = allOrders.filter(o => o.sessionId === thread.sessionId);
    const linkedOrderIds = new Set(linkedOrders.map(o => o.id));
    const linkedJobIdRefs = new Set(linkedOrders.map(o => o.jobId).filter(Boolean));
    const linkedJobs = allJobs.filter(
      j => j.sessionId === thread.sessionId || linkedJobIdRefs.has(j.jobId) || (j.workOrderId && linkedOrderIds.has(j.workOrderId))
    );
    if ((!keepOrders || !keepWorker) && linkedJobs.some(j => j.status === "running")) {
      throw new Error("该主控对话下有正在运行的 Codex 任务，请先停止，或选择保留关联工单与被控会话");
    }
    if (!keepWorker && linkedJobs.some(j => j.worktreePath)) {
      throw new Error("关联的被控会话仍有未清理的 worktree，请先清理，或选择保留被控会话");
    }

    await overseer.delete(thread.id);
    if (purgeLocal && thread.conversationId && typeof overseer.cleanLocalConversation === "function") {
      await overseer.cleanLocalConversation(thread.conversationId).catch(() => {});
    }
    if (!keepOrders) {
      for (const o of linkedOrders) {
        await workOrders.delete(o.id).catch(() => {});
      }
    }
    const removedJobIds = new Set();
    if (!keepWorker && linkedJobs.length) {
      const targetIds = new Set(linkedJobs.map(j => j.jobId));
      await store.mutateJobs(jobs => {
        for (let i = jobs.length - 1; i >= 0; i--) {
          const j = jobs[i];
          if (targetIds.has(j.jobId) && j.status !== "running" && !j.worktreePath) {
            removedJobIds.add(j.jobId);
            jobs.splice(i, 1);
          }
        }
      });
    }
    if (!keepWorker && purgeLocal && typeof engine.archiveThread === "function") {
      const threadIds = new Set([
        ...linkedOrders.map(o => o.resumeLocalThreadId),
        ...linkedJobs.map(j => j.threadId),
      ].filter(Boolean));
      for (const tid of threadIds) {
        await engine.archiveThread(tid).catch(() => {});
      }
    }

    const nextSelectedJobId = a.selected_job_id && !removedJobIds.has(a.selected_job_id) ? a.selected_job_id : undefined;
    return snapshot({ session_id: a.session_id, scope: a.scope, selected_job_id: nextSelectedJobId });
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
  app("app_update_work_order", { ...scope, selected_job_id: optional, ...woEditFields, status: WORK_ORDER_STATUS_ENUM.optional(), decisionNote: z.string().optional(),
    evidence_id:optional, manual_reviews:z.array(str.max(1000)).max(68).optional() },
    "Edit a draft work order or record a review decision from the sidebar", async a => {
      const { session_id, scope: view, selected_job_id, work_order_id, evidence_id, manual_reviews, ...changes } = a;
      const sid = view === "session" ? resolveSession(session_id) : (session_id ? resolveSession(session_id) : undefined);
      const order = await workOrders.get(work_order_id,sid);
      if (order.changeRequest) {
        if (!options.desktop) throw Error("请在本机桌面审核修改申请");
        await reviewChange({service:localService(),workOrders,order,decision:a.status,id:evidence_id,note:a.decisionNote,manual:manual_reviews});
        return snapshot({ session_id, scope:view, selected_job_id });
      }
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
  app("app_approve_work_order", {
    confirm_change:optional,
    long_task:LongTaskPolicySchema.nullable().optional(),
    ...scope,
    selected_job_id: optional,
    ...woEditFields,
    resumeLocalThreadId: z.string().optional(),
    raiseCeilingIfNeeded: z.boolean().optional(),
    claim_thread_owner: z.boolean().optional(),
    detach_shared_thread: z.boolean().optional(),
  },
    "Approve, optionally edit, and dispatch a draft work order from the sidebar", async a => {
      const { session_id, scope: view, selected_job_id, work_order_id, raiseCeilingIfNeeded, claim_thread_owner, detach_shared_thread, ...edits } = a;
      const sid = view === "session" ? resolveSession(session_id) : (session_id ? resolveSession(session_id) : undefined);
      const previewDraft = await workOrders.get(work_order_id, sid);
      if(!previewDraft.jobId)await adapter(store.dir,"codex");
      if (previewDraft.changeRequest) {
        if (!options.desktop) throw Error("修改申请必须由用户在本机桌面批准");
        const job = await approveChange({service:localService(),workOrders,engine,order:previewDraft,
          confirmation:a.confirm_change,longTask:a.long_task,model:a.model,effort:a.reasoningEffort});
        return snapshot({session_id,scope:view,selected_job_id:job.jobId});
      }
      let effectiveThreadId = edits.resumeLocalThreadId !== undefined ? edits.resumeLocalThreadId : previewDraft.resumeLocalThreadId;
      if (detach_shared_thread) {
        edits.resumeLocalThreadId = "";
        effectiveThreadId = undefined;
      }
      if (effectiveThreadId) {
        const [allJobs, allOrders, threadOwners] = await Promise.all([
          store.jobs(),
          workOrders.list({ scope: "all" }),
          typeof workOrders.getThreadOwners === "function" ? workOrders.getThreadOwners() : {},
        ]);
        const running = allJobs.find(j => j.threadId === effectiveThreadId && j.status === "running");
        if (running) {
          throw new Error(`被控对话 ${effectiveThreadId.slice(0, 8)} 正在由 ${running.workOrderId || running.jobId.slice(0, 8)} 运行中，请先等待完成或停止。`);
        }
        const jobsById = new Map(allJobs.map(j => [j.jobId, j]));
        const jobsByWo = new Map();
        for (const j of allJobs) if (j.workOrderId && !jobsByWo.has(j.workOrderId)) jobsByWo.set(j.workOrderId, j);
        const others = allOrders.filter(o => {
          if (o.id === work_order_id || o.status === "cancelled") return false;
          const tid = (o.jobId ? jobsById.get(o.jobId)?.threadId : undefined) || jobsByWo.get(o.id)?.threadId || o.resumeLocalThreadId;
          return tid === effectiveThreadId;
        });
        if (others.length > 0 && !claim_thread_owner && threadOwners[effectiveThreadId] !== work_order_id) {
          throw new Error(`被控对话 ${effectiveThreadId.slice(0, 8)} 同时关联了工单 ${others.map(o => o.id).join("、")}；请先选择由哪个工单使用该对话，或为本工单改开全新对话。`);
        }
      }
      const approved = await workOrders.claimDraft(work_order_id, edits, { sessionId: sid,
        validateTask:async(order,updates)=>{
          if (!options.desktop) throw Error("任务工单仅限本机桌面批准");
          const {validateTaskOrder}=await import("./task-context.mjs");
          await validateTaskOrder(localService(),order,updates);
        },
      });
      if (approved.resumeLocalThreadId && claim_thread_owner && typeof workOrders.setThreadOwner === "function") {
        await workOrders.setThreadOwner(approved.resumeLocalThreadId, approved.id);
      }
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
          long_task:a.long_task,
          fromAgy:true,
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
  app("app_delete_work_order", {
    ...scope,
    selected_job_id: optional,
    work_order_id: str,
    keep_overseer_session: z.boolean().optional(),
    keep_worker_session: z.boolean().optional(),
    purge_local_sessions: z.boolean().optional(),
  }, "Delete a work order with explicit retention choices for its linked overseer and worker sessions", async a => {
    const view = a.scope || (a.session_id ? "session" : "all");
    const sid = view === "session" ? resolveSession(a.session_id) : (a.session_id ? resolveSession(a.session_id) : undefined);
    const keepOverseer = a.keep_overseer_session !== false;
    const keepWorker = a.keep_worker_session !== false;
    const purgeLocal = Boolean(a.purge_local_sessions);

    const wo = await workOrders.get(a.work_order_id, sid);
    if (wo.changeRequest && !options.desktop) throw Error("请在本机核对修改申请");
    if (wo.changeRequest && ["dispatched","reviewing","rework"].includes(wo.status))
      throw Error("请先验收或关闭对应修改申请，再删除工单");
    const [allJobs, allOverseers] = await Promise.all([store.jobs(), overseer.list()]);
    const linkedJobs = allJobs.filter(j => (wo.jobId && j.jobId === wo.jobId) || j.workOrderId === wo.id);
    if (linkedJobs.some(j => j.status === "running")) {
      throw new Error("该工单关联的 Codex 任务正在运行，请先停止后再删除工单");
    }
    if (!keepWorker && linkedJobs.some(j => j.worktreePath)) {
      throw new Error("该工单关联的被控会话仍有未清理的 worktree，请先清理 worktree，或勾选「保留被控会话」");
    }
    const linkedOverseer = wo.sessionId ? allOverseers.find(t => t.sessionId === wo.sessionId) : undefined;
    if (!keepOverseer && linkedOverseer && linkedOverseer.status === "running") {
      throw new Error("关联的主控会话正在运行，请先中断后再一并删除，或勾选「保留主控会话」");
    }

    await workOrders.delete(wo.id, { sessionId: sid });

    const removedJobIds = new Set();
    if (!keepWorker && linkedJobs.length) {
      const targetIds = new Set(linkedJobs.map(j => j.jobId));
      await store.mutateJobs(jobs => {
        for (let i = jobs.length - 1; i >= 0; i--) {
          const j = jobs[i];
          if (targetIds.has(j.jobId) && j.status !== "running" && !j.worktreePath) {
            removedJobIds.add(j.jobId);
            jobs.splice(i, 1);
          }
        }
      });
    }
    if (!keepWorker && purgeLocal && typeof engine.archiveThread === "function") {
      const remainingOrders = await workOrders.list({ scope: "all" });
      const remainingJobs = await store.jobs();
      const stillUsedThreads = new Set();
      const remJobsById = new Map(remainingJobs.map(j => [j.jobId, j]));
      for (const ro of remainingOrders) {
        if (ro.status === "cancelled") continue;
        if (ro.resumeLocalThreadId) stillUsedThreads.add(ro.resumeLocalThreadId);
        const rj = ro.jobId ? remJobsById.get(ro.jobId) : undefined;
        if (rj?.threadId) stillUsedThreads.add(rj.threadId);
      }
      const threadIds = new Set([wo.resumeLocalThreadId, ...linkedJobs.map(j => j.threadId)].filter(Boolean));
      for (const tid of threadIds) {
        if (!stillUsedThreads.has(tid)) {
          await engine.archiveThread(tid).catch(() => {});
        }
      }
    }
    if (!keepOverseer && linkedOverseer) {
      await overseer.delete(linkedOverseer.id);
      if (purgeLocal && linkedOverseer.conversationId && typeof overseer.cleanLocalConversation === "function") {
        await overseer.cleanLocalConversation(linkedOverseer.conversationId).catch(() => {});
      }
    }

    const nextSelectedJobId = a.selected_job_id && !removedJobIds.has(a.selected_job_id) ? a.selected_job_id : undefined;
    return snapshot({ session_id: a.session_id, scope: view, selected_job_id: nextSelectedJobId });
  });
  app("app_assign_work_order_thread", {
    ...scope,
    selected_job_id: optional,
    thread_id: TERMINAL_THREAD_ID,
    work_order_id: str,
  }, "Designate which Work Order owns and may use a shared Codex thread", async a => {
    const view = a.scope || (a.session_id ? "session" : "all");
    const sid = view === "session" ? resolveSession(a.session_id) : (a.session_id ? resolveSession(a.session_id) : undefined);
    const wo = await workOrders.get(a.work_order_id, sid);
    if (wo.status === "cancelled") throw new Error(`已取消工单 ${wo.id} 不能占用被控对话`);
    const allJobs = await store.jobs();
    const linked = (wo.jobId ? allJobs.find(j => j.jobId === wo.jobId) : undefined) || allJobs.find(j => j.workOrderId === wo.id);
    const effectiveThreadId = linked?.threadId || wo.resumeLocalThreadId;
    if (effectiveThreadId !== a.thread_id) {
      throw new Error(`工单 ${wo.id} 未绑定被控对话 ${a.thread_id.slice(0, 8)}`);
    }
    const runningOther = allJobs.find(j => j.threadId === a.thread_id && j.status === "running" && j.workOrderId !== wo.id);
    if (runningOther) {
      throw new Error(`被控对话 ${a.thread_id.slice(0, 8)} 正由工单 ${runningOther.workOrderId || runningOther.jobId.slice(0, 8)} 执行中，请先等待完成或中断后再切换使用权`);
    }
    await workOrders.setThreadOwner(a.thread_id, wo.id);
    return snapshot({ session_id: a.session_id, scope: view, selected_job_id: a.selected_job_id });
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
  app("app_steer_job", {
    ...scope,
    selected_job_id: optional,
    work_order_id: optional,
    job_id: optional,
    prompt: str,
  }, "Steer a live Codex app-server turn without interrupting it (native turn/steer)", async a => {
    const view = a.scope || (a.session_id ? "session" : "all");
    const sid = view === "session" ? resolveSession(a.session_id) : undefined;
    let jobId = a.job_id;
    if (!jobId && a.work_order_id) {
      const wo = await workOrders.get(a.work_order_id);
      jobId = wo.jobId;
      if (!jobId) {
        const jobs = await store.jobs();
        jobId = jobs.find(j => j.workOrderId === wo.id && j.status === "running")?.jobId;
      }
    }
    if (!jobId) {
      return { steered: false, reason: "No running Codex job found for this work order" };
    }
    const res = typeof engine.steer === "function"
      ? await engine.steer(jobId, a.prompt, sid)
      : { steered: false, reason: "Engine does not support native turn/steer" };
    const snap = await snapshot({ session_id: a.session_id, scope: view, selected_job_id: jobId || a.selected_job_id });
    return { ...res, snapshot: snap };
  });
  app("app_compact_thread", {
    ...scope,
    selected_job_id: optional,
    work_order_id: optional,
    thread_id: TERMINAL_THREAD_ID.optional(),
    cwd: optional,
  }, "Compact a Codex thread context natively via thread/compact/start", async a => {
    const view = a.scope || (a.session_id ? "session" : "all");
    let threadId = a.thread_id;
    let cwd = a.cwd;
    let sandbox = "read-only";
    let jobId;
    if (a.work_order_id) {
      const wo = await workOrders.get(a.work_order_id);
      const jobs = await store.jobs();
      const linked = (wo.jobId ? jobs.find(j => j.jobId === wo.jobId) : undefined) || jobs.find(j => j.workOrderId === wo.id);
      threadId = threadId || linked?.threadId || wo.resumeLocalThreadId;
      cwd = cwd || linked?.executionCwd || wo.cwd;
      sandbox = linked?.sandbox || wo.sandbox || "read-only";
      jobId = linked?.jobId;
    }
    if (!threadId) throw new Error("该工单尚无 Codex 线程 ID，无法执行上下文压缩");
    const res = await engine.compactThread({ threadId, cwd, sandbox, jobId });
    const snap = await snapshot({ session_id: a.session_id, scope: view, selected_job_id: jobId || a.selected_job_id });
    return { ...res, snapshot: snap };
  });
  app("app_btw_ask", {
    ...scope,
    target: z.enum(["codex", "overseer"]),
    prompt: str,
    work_order_id: optional,
    thread_id: TERMINAL_THREAD_ID.optional(),
    overseer_thread_id: optional,
    cwd: optional,
    model: z.string().optional(),
    effort: OPTIONAL_EFFORT_SCHEMA.optional(),
    include_context: z.boolean().optional(),
    board_ticket: z.string().uuid().optional(),
    exploration:z.object({project_id:str,registration:str,image:z.string().max(2800000).optional()}).strict().optional(),
  }, "Ask an ephemeral read-only /btw side question without polluting main thread history", async a => {
    if (a.exploration) {
      if (!options.desktop) throw Error("需求探索仅限本机桌面");
      const {askExploration}=await import("./requirement-exploration.mjs");
      return {...await askExploration(localService(),engine,a),askedAt:now()};
    }
    if (a.board_ticket) {
      if (!options.desktop) throw Error("协作看板仅限本机桌面提问");
      const {claimBoardQuestion}=await import("./collaboration.mjs");
      const packet=await claimBoardQuestion(localService(),a.board_ticket,a.target,a.prompt);
      a={...packet,target:a.target,include_context:false};
    }
    const settings = await store.settings();
    if (a.target === "codex") {
      let threadId = a.thread_id;
      let cwd = a.cwd;
      let model = a.model !== undefined ? a.model : (settings.model || undefined);
      if (a.work_order_id) {
        const wo = await workOrders.get(a.work_order_id);
        const jobs = await store.jobs();
        const linked = (wo.jobId ? jobs.find(j => j.jobId === wo.jobId) : undefined) || jobs.find(j => j.workOrderId === wo.id);
        threadId = threadId || linked?.threadId || wo.resumeLocalThreadId;
        cwd = cwd || linked?.executionCwd || wo.cwd;
        if (a.model === undefined && (linked?.model || wo.model)) model = linked?.model || wo.model;
      }
      const res = await engine.askBtw({
        threadId,
        prompt: a.prompt,
        cwd: cwd || process.cwd(),
        model: model || undefined,
        effort: a.effort || "medium",
      });
      return { ...res, askedAt: now() };
    }
    let cwd = a.cwd;
    let model = a.model !== undefined ? a.model : (settings.overseerModel || undefined);
    let effort = a.effort !== undefined ? a.effort : (settings.overseerEffort || undefined);
    let contextHint;
    if (a.overseer_thread_id) {
      try {
        const th = await overseer.get(a.overseer_thread_id);
        cwd = cwd || th.cwd;
        if (a.model === undefined && th.model) model = th.model;
        if (a.effort === undefined && th.effort) effort = th.effort;
        if (a.include_context !== false) {
          const lastTurn = th.turns?.[th.turns.length - 1];
          const snippet = lastTurn?.prompt ? String(lastTurn.prompt).replace(/\s+/g, " ").slice(0, 220) : "";
          contextHint = `主对话「${th.title}」(${th.cwd})${snippet ? `；最近提问：${snippet}` : ""}`;
        }
      } catch { /* non-fatal if thread was deleted */ }
    }
    const res = await overseer.askBtw({
      prompt: a.prompt,
      cwd: cwd || process.cwd(),
      contextHint,
      model: model || undefined,
      effort: effort || undefined,
      proxyUrl: settings.proxyUrl,
    });
    return { ...res, askedAt: now() };
  });

  const toolsByName = new Map(appTools.map(tool => [tool.name, tool]));
  async function invokeAppTool(name, rawArgs = {}) {
    if (!APP_TOOL_NAMES.includes(name)) throw new Error("Unknown app tool: " + name);
    const tool = toolsByName.get(name);
    if(name==="app_project_relay" && rawArgs?.parallel && !options.desktop) throw Error("并行开发仅限本机桌面");
    return tool.handler(z.object(tool.fields).parse(rawArgs));
  }

  function registerAppTools(server) {
    for (const { name, fields, description, handler } of appTools) {
      register(server, name, fields, description, handler, APP_ONLY_META);
    }
  }

  return { appTools, invokeAppTool, registerAppTools, snapshot, getDesktopSummary, health, listScopedFriction, exportFrictionReport, overseer,
    parallelIds:()=>parallel?.ids() || [],closeParallel:abort=>parallel?.close(abort) };
}
