import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ZodError } from "zod";
import { APP_ONLY_META, APP_TOOL_NAMES, APP_URI, DesktopSummarySchema } from "../../src/shared/schemas.mjs";
import { createAppService } from "../../src/backend/app-service.mjs";
import { BoardStore } from "../../src/backend/board-store.mjs";
import { createCodexServer } from "../../src/backend/codex-server.mjs";
import { EngineManager } from "../../src/backend/engine-manager.mjs";
import { FrictionStore } from "../../src/backend/friction-store.mjs";
import { Storage, now } from "../../src/backend/storage.mjs";
import { WorkOrderStore } from "../../src/backend/work-orders.mjs";

async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "app-service-test-"));
  const store = new Storage(dir);
  const boards = new BoardStore(dir), workOrders = new WorkOrderStore(dir), friction = new FrictionStore(dir);
  const engine = new EngineManager(store, { env: {}, workOrders, home: dir,
    probe: async () => ({ flags: { exec: true } }), exec: async () => "done" });
  t.after(async () => {
    await engine.dispose();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const health = async refresh => ({
    status: "ok", codex: { warnings: [] }, agy: { warnings: [] }, localSessions: {},
    reverseBridge: { logEntries: 0 }, refresh,
  });
  const openTerminal = async ({ threadId }) => ({ terminalKind: "wt", threadId });
  const options = { store, boards, workOrders, friction, engine, home: dir, openTerminal, health };
  return { ...options, service: createAppService(options) };
}

test("explicit AGY model refresh bypasses the TTL, shares in-flight discovery and retains the last good list", async t=>{
  const {OverseerManager,parseAgyModelsOutput} = await import("../../src/backend/overseer-manager.mjs");
  const opts = await setup(t);
  let reads = 0, release, notify;
  const pending = new Promise(resolve=>{ release=resolve; });
  const entered = new Promise(resolve=>{ notify=resolve; });
  const overseer = new OverseerManager(opts.store.dir, {env:{}, listModels:async()=>{
    reads++;
    if (reads===1) return parseAgyModelsOutput("gemini-4-neon-high\tGemini Neon (High)");
    if (reads===2) { notify(); return pending; }
    return [];
  }});
  t.after(()=>overseer.dispose());
  overseer.getCachedConversations=()=>[];
  const health=async()=>({...await opts.health(),agy:{found:true,warnings:[]}});
  const app=createAppService({...opts,overseer,desktop:true,health});
  const refresh=()=>app.invokeAppTool("app_get_snapshot",{refresh_models:true});
  await overseer.refreshModels();
  assert.equal((await app.snapshot()).overseerModels[0].id,"gemini-4-neon-high");
  assert.equal(reads,1);
  const first=refresh();
  await Promise.race([entered, first.then(()=>assert.fail("Refresh returned before discovery"))]);
  const second=overseer.refreshModels();
  release(parseAgyModelsOutput("gemini-helium-high\tGemini Helium (High)"));
  assert.deepEqual((await first).overseerModels.map(m=>m.id),["gemini-helium-high"]);
  assert.equal((await second)[0].id,"gemini-helium-high");
  assert.equal(reads,2);
  await assert.rejects(refresh(),/agy models/);
  assert.equal((await app.snapshot()).overseerModels[0].id,"gemini-helium-high");
  await opts.store.updateSettings({activeController:"gemini"});
  await assert.rejects(refresh(),/AGY/);
  assert.equal(reads,3);
});

test("desktop idle polling uses cached quota without spawning Codex and explicit refresh can wake it", async t=>{
  const opts=await setup(t);
  const health=async()=>({...await opts.health(),codex:{found:true,flags:{"app-server":true},warnings:[]}});
  let requests=0;
  opts.engine.readCodexQuota=async()=>{
    requests++;
    return {windows:[{label:"Codex",remainingPercent:70,windowMinutes:300}],updatedAt:Date.now()};
  };
  const desktop=createAppService({...opts,desktop:true,health});
  await desktop.snapshot();
  await desktop.snapshot();
  assert.equal(requests,0);
  const result=await desktop.snapshot({refresh_quota:true});
  assert.equal(result.quotaSummary.codex[0].remainingPercent,70);
  assert.equal(requests,1);
  await desktop.snapshot();
  assert.equal(requests,1);
});

test("switching master captures only the registered project's in-flight IDs and rechecks them at actual takeover", async t => {
  const { service, store, ...options } = await setup(t);
  const { ProjectRegistry } = await import("../../src/backend/project-registry.mjs");
  const { atomicJSON, readJSON } = await import("../../src/backend/storage.mjs");
  const registry = new ProjectRegistry(store.dir);
  await registry.register({id:"ray",rootDir:store.dir});
  const file = path.join(store.dir, "service-jobs.json");
  const jobs = [{jobId:"cuda",projectId:"ray",goal:"initial",status:"running", source:"gemini-web"},
    {jobId:"unrelated",projectId:"other",status:"running",source:"gemini-web"}];
  await atomicJSON(file,{jobs}); await store.updateSettings({activeController:"gemini"});
  const notes = {revision:0,goal:"验证误差上界",decisions:"同批已枚举路径做非相干求和",next:"核对 CUDA 结果"};
  await service.invokeAppTool("app_project_relay",{project_id:"ray",notes});
  await assert.rejects(service.invokeAppTool("app_project_relay",{project_id:"ray",notes}),/已更新/);
  const next = await service.invokeAppTool("app_update_settings",{activeController:"agy",relay_project:"ray"});
  assert.deepEqual(next.settings.projectRelay.jobIds, ["cuda"]);
  jobs[0].status = "succeeded"; await atomicJSON(file,{jobs});
  const received = [];
  const inbox = createAppService({...options,store,overseer:{list:async()=>[],send:async args=>{received.push(args);}}});
  const args = {relay_project:"ray",relay_ticket:next.settings.projectRelay.ticket,prompt:"接手"};
  const attempts = await Promise.allSettled([1, 2].map(() => inbox.invokeAppTool("app_overseer_send", args)));
  assert.equal(attempts.filter(r => r.status === "fulfilled").length, 1);
  assert.match(String(attempts.find(r => r.status === "rejected").reason), /已经处理/);
  assert.equal(received.length, 1);
  const [accepted] = received;
  assert.equal(accepted.cwd, store.dir); assert.equal(accepted.relayReadOnly,true);
  assert.match(accepted.prompt,/cuda \(succeeded\)/); assert.match(accepted.prompt,/同批已枚举/);
  assert.doesNotMatch(accepted.prompt,/unrelated/);
  assert.deepEqual((await readJSON(file)).jobs,jobs);
  await assert.rejects(inbox.invokeAppTool("app_overseer_send",args),/已经处理/);
});

test("all app tools are ordered by the registry and callable directly with Zod validation", async t => {
  const { service, engine, workOrders } = await setup(t);
  const invoke = service.invokeAppTool;
  assert.deepEqual(service.appTools.map(tool => tool.name), APP_TOOL_NAMES);
  await assert.rejects(invoke("codex_dispatch", { prompt: "x" }), /Unknown app tool/);
  await assert.rejects(invoke("app_get_snapshot", { scope: "invalid" }), ZodError);
  await assert.rejects(invoke("app_board_pin", { session_id: "session" }), ZodError);
  await assert.rejects(invoke("app_update_settings", null), ZodError);

  const scoped = { session_id: "session" };
  const draft = await workOrders.create({ title: "Draft", goal: "Review", prompt: "Review", engine: "exec", sessionId: scoped.session_id });
  const job = await engine.dispatch({ ...scoped, prompt: "Done", engine: "exec" });
  assert.equal((await invoke("app_get_snapshot")).counts.all, 1);
  assert.equal((await invoke("app_update_settings", { engineMode: "exec" })).settings.engineMode, "exec");
  assert.equal((await invoke("app_control_engine", { action: "stop" })).engine.state, "idle");
  assert.equal((await invoke("app_abort_job", { ...scoped, job_id: job.jobId })).selectedJob.status, "completed");
  assert.equal((await invoke("app_delete_job", { ...scoped, job_id: job.jobId })).counts.all, 0);
  assert.equal((await invoke("app_clear_history")).counts.all, 0);
  assert.equal((await invoke("app_board_post", { ...scoped, body: "Hello" })).board.messages[0].body, "Hello");
  assert.equal((await invoke("app_board_pin", { ...scoped, key: "plan", title: "Plan", content: "Review" })).board.pins.length, 1);
  assert.equal((await invoke("app_board_unpin", { ...scoped, key: "plan" })).board.pins.length, 0);
  assert.equal((await invoke("app_board_clear", scoped)).board.messages.length, 0);
  assert.deepEqual((await invoke("app_list_local_sessions")).sessions, []);
  assert.equal((await invoke("app_read_local_session", { thread_id: "missing" })).lookupStatus, "missing_file");
  assert.equal((await invoke("app_list_reverse_logs")).total, 0);
  assert.equal((await invoke("app_run_health_check", { refresh: true })).health.refresh, true);
  assert.equal((await invoke("app_open_terminal", { thread_id: "local" })).threadId, "local");
  const order = { ...scoped, work_order_id: draft.id };
  assert.equal((await invoke("app_update_work_order", { ...order, title: "Edited" })).workOrders[0].title, "Edited");
  assert.equal((await invoke("app_approve_work_order", order)).selectedJob.workOrderId, draft.id);
  assert.equal((await invoke("app_export_work_orders", scoped)).count, 1);
  const log = (await invoke("app_log_friction", { ...scoped, summary: "Review note" })).frictions
    .find(record => record.summary === "Review note");
  assert.equal((await invoke("app_update_friction", {
    ...scoped, friction_id: log.id, status: "resolved",
  })).frictions.find(record => record.id === log.id).status, "resolved");
  assert.equal((await invoke("app_export_friction", { ...scoped, friction_ids: [log.id] })).count, 1);
  assert.ok(!(await invoke("app_clear_friction", scoped)).frictions.some(record => record.id === log.id));
});

test("snapshot computes scoped usage and desktop summary only reads the lightweight sources", async t => {
  const { store, service, workOrders, friction, ...options } = await setup(t);
  const stamp = now(), old = "2000-01-01T00:00:00.000Z";
  const job = { jobId: "active", title: "Active", sessionId: "s", agentName: "codex", cwd: store.dir, driver: "exec",
    status: "running", whipCount: 0, model: "test", sandbox: "read-only", reasoningEffort: "medium",
    startedAt: stamp, updatedAt: stamp, eventCount: 0, events: [], prompts: [],
    tokenUsage: { totalTokens: 100, contextWindow: 200, lastTotalTokens: 50 },
  };
  await store.mutateJobs(jobs => jobs.push(job, { ...job, jobId: "old", sessionId: "other", status: "completed",
    startedAt: old, updatedAt: old, tokenUsage: { totalTokens: 60 } }));
  await workOrders.create({ title: "Draft", goal: "Review", prompt: "Review" });
  await friction.record({ summary: "Open" });
  const snapshot = await service.snapshot({ session_id: "s", selected_job_id: job.jobId });
  assert.equal(snapshot.usageSummary.scopeTotal.totalTokens, 100);
  assert.equal(snapshot.usageSummary.allTotal.totalTokens, 160);
  assert.equal(snapshot.usageSummary.latestContext.percent, 25);

  const desktop = createAppService({ ...options, store, workOrders, friction,
    boards: { sessions() { assert.fail("Desktop summary read boards"); } },
    health() { assert.fail("Desktop summary ran health probes"); },
  });
  const { updatedAt, ...summary } = DesktopSummarySchema.parse(await desktop.getDesktopSummary());
  assert.ok(Date.parse(updatedAt) >= Date.parse(stamp));
  assert.deepEqual(summary, { runningJobs: 1, draftWorkOrders: 1, openFrictions: 1, totalJobs: 2,
    todayTokens: 100, allTokens: 160, activeJobTitle: "Active", activeJobStartedAt: stamp, activeJobTokens: 100,
    engineState: "idle", activeDriver: "none", sandbox: "read-only", workOrderMode: "write-confirm",
  });
});

test("MCP preserves the existing agent tools and marks only the app registry as app-visible", async t => {
  const options = await setup(t);
  const server = createCodexServer(options);
  const client = new Client({ name: "app-service-test", version: "1" });
  t.after(async () => { await client.close(); await server.close(); });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.filter(tool => tool.name.startsWith("app_")).map(tool => tool.name), APP_TOOL_NAMES);
  assert.deepEqual(tools.filter(tool => !tool.name.startsWith("app_")).map(tool => tool.name), [
    "open_bridge_monitor", "codex_dispatch", "codex_list_work_orders", "codex_update_work_order", "codex_export_work_orders",
    "codex_whip", "codex_status", "codex_trace", "codex_abort", "codex_worktree_cleanup", "codex_list_local_sessions",
    "codex_read_local_session", "codex_queue_message", "bridge_health", "codex_log_friction", "codex_list_friction",
    "codex_export_friction", "board_read", "board_post", "board_pin", "board_clear",
  ]);
  for (const tool of tools) {
    if (APP_TOOL_NAMES.includes(tool.name)) assert.deepEqual(tool._meta, APP_ONLY_META);
    else assert.equal(tool._meta?.ui?.visibility, undefined);
  }
  assert.equal((await client.listResources()).resources[0].uri, APP_URI);
});

test("app_reply_work_order runs multi-turn follow-ups, preserves per-round turns & token deltas, and honors thread leases", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "app-reply-test-"));
  const store = new Storage(dir);
  const boards = new BoardStore(dir), workOrders = new WorkOrderStore(dir), friction = new FrictionStore(dir);
  let callIdx = 0;
  const engine = new EngineManager(store, {
    env: {},
    workOrders,
    home: dir,
    probe: async () => ({ flags: { exec: true } }),
    exec: async (job, prompt, ctx) => {
      callIdx++;
      await ctx.onThread("conv-thread-1");
      ctx.onEvent("cmd", `step-${callIdx}`);
      ctx.onUsage({
        inputTokens: callIdx === 1 ? 100 : 40,
        cachedInputTokens: callIdx === 1 ? 60 : 20,
        cacheWriteInputTokens: 0,
        outputTokens: callIdx === 1 ? 25 : 15,
        reasoningOutputTokens: 0,
        totalTokens: callIdx === 1 ? 125 : 55,
        source: "exec",
      });
      return `Reply round ${callIdx}: ${prompt.slice(0, 24)}`;
    },
  });
  t.after(async () => {
    await engine.dispose();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const service = createAppService({
    store,
    boards,
    workOrders,
    friction,
    engine,
    home: dir,
    openTerminal: async () => ({ launched: true }),
    health: async () => ({ status: "ok", codex: { warnings: [] }, agy: { warnings: [] }, localSessions: {}, reverseBridge: { logEntries: 0 } }),
  });

  // Draft cannot be replied to
  const draft = await workOrders.create({ title: "Draft order", goal: "g", prompt: "p", cwd: dir, status: "draft" });
  await assert.rejects(service.invokeAppTool("app_reply_work_order", { work_order_id: draft.id, prompt: "hi" }), /草稿/);

  // Dispatch real task in global HUD mode (no session_id)
  const dispatched = await service.invokeAppTool("app_dispatch_task", {
    title: "Multi-step refactor",
    prompt: "Step 1: inspect module",
    cwd: dir,
    sandbox: "read-only",
    engine: "exec",
    worktree: false,
  });
  const woId = dispatched.workOrders[0].id;
  const jobId = dispatched.selectedJob.jobId;
  // Wait for round 0 async turn to complete
  await engine.live.get(jobId)?.done;

  // Send follow-up turn inside the same Work Order (elevating to workspace-write with raiseCeilingIfNeeded)
  await service.invokeAppTool("app_reply_work_order", {
    work_order_id: woId,
    prompt: "Step 2: add edge-case guard",
    sandbox: "workspace-write",
    raiseCeilingIfNeeded: true,
  });
  await engine.live.get(jobId)?.done;

  const snap = await service.snapshot({ scope: "all", selected_job_id: jobId });
  assert.equal(snap.settings.sandbox, "workspace-write");
  assert.equal(snap.selectedJob.whipCount, 1);
  assert.equal(snap.selectedJob.turns.length, 2);
  assert.equal(snap.selectedJob.turns[0].round, 0);
  assert.match(snap.selectedJob.turns[0].response, /Reply round 1/);
  assert.equal(snap.selectedJob.turns[0].tokenUsage.totalTokens, 125);
  assert.equal(snap.selectedJob.turns[1].round, 1);
  assert.match(snap.selectedJob.turns[1].response, /Reply round 2/);
  assert.equal(snap.selectedJob.turns[1].tokenUsage.totalTokens, 55);
  assert.equal(snap.selectedJob.tokenUsage.totalTokens, 180);
  const wo = snap.workOrders.find((o) => o.id === woId);
  assert.equal(wo.status, "reviewing");
  assert.equal(wo.tokenUsage.totalTokens, 180);

  // External terminal holding the same thread blocks conversational reply
  const lease = await engine.threadLeases.acquire({
    threadId: "conv-thread-1",
    kind: "terminal_tui",
    ownerPid: process.pid,
    cwd: dir,
  });
  try {
    await assert.rejects(
      service.invokeAppTool("app_reply_work_order", { work_order_id: woId, prompt: "Step 3 blocked" }),
      /独立终端/
    );
  } finally {
    await engine.threadLeases.release({ leaseId: lease.leaseId });
  }
});

test("parallel passive views do not wake AGY in Gemini mode and failed quota requests preserve the sample time",async t=>{
  const {OverseerManager}=await import("../../src/backend/overseer-manager.mjs");
  const options=await setup(t);
  await options.store.updateSettings({activeController:"gemini"});
  const {setTimeout:delay}=await import("node:timers/promises");
  const counters={agy:0,codex:0,lookups:0};
  const overseer=new OverseerManager(options.store.dir,{env:{},store:options.store,fetchUsage:async()=>{
    counters.agy++;
    if (counters.agy>1) throw Error("offline");
    await delay(100);
    return [{label:"AGY",remainingPercent:24,windowMinutes:300}];
  }});
  t.after(()=>overseer.dispose());
  for (const method of ["getCachedModels","getCachedConversations"]) overseer[method]=({allowProbe})=>{
    if (allowProbe) counters.lookups++;
    return [];
  };
  options.engine.readCodexQuota=async()=>{
    counters.codex++;
    if (counters.codex>1) return null;
    await delay(100);
    return {windows:[{label:"Codex",remainingPercent:68,windowMinutes:300}],updatedAt:Date.now()};
  };
  const health=async()=>({...await options.health(),codex:{found:true,warnings:[]},agy:{found:true,warnings:[]}});
  const app=createAppService({...options,overseer,desktop:true,health});
  await Promise.all(Array.from({length:8},()=>Promise.all([app.snapshot(),app.getDesktopSummary()])));
  assert.deepEqual(counters,{agy:0,codex:0,lookups:0});
  const [first,second]=await Promise.all([app.snapshot({refresh_quota:true}),app.snapshot({refresh_quota:true})]);
  assert.deepEqual(counters,{agy:1,codex:1,lookups:0});
  assert.ok(first.quotaSummary.agyUpdatedAt && first.quotaSummary.codexUpdatedAt);
  assert.deepEqual(first.quotaSummary,second.quotaSummary);
  const failed=await app.snapshot({refresh_quota:true});
  assert.deepEqual(failed.quotaSummary,first.quotaSummary);
  assert.deepEqual(counters,{agy:2,codex:2,lookups:0});
});
