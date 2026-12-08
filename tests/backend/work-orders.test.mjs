import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createCodexServer } from "../../src/backend/codex-server.mjs";
import { Storage } from "../../src/backend/storage.mjs";
import { WorkOrderStore } from "../../src/backend/work-orders.mjs";
import { BoardStore } from "../../src/backend/board-store.mjs";
import { EngineManager } from "../../src/backend/engine-manager.mjs";
import { FrictionStore } from "../../src/backend/friction-store.mjs";
import { OverseerManager } from "../../src/backend/overseer-manager.mjs";
import { createAppService } from "../../src/backend/app-service.mjs";
import { SnapshotSchema, WorkOrderSchema } from "../../src/shared/schemas.mjs";

async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wo-test-"));
  const store = new Storage(dir);
  const workOrders = new WorkOrderStore(dir);
  let execCalls = 0;
  const server = createCodexServer({
    store,
    workOrders,
    home: dir,
    pluginRoot: dir,
    env: {},
    createWorktree: async () => null, // Worktree integration is covered in worktree.test.mjs.
    openTerminal: assert.fail,
    probe: async () => ({
      found: true,
      flags: { exec: true, "--mode": true, "--disable-slash-commands": true },
      warnings: [],
      probedAt: "now",
    }),
    exec: async (_, _prompt, ctx) => {
      execCalls++;
      await ctx.onThread(`t_${execCalls}`);
      ctx.onEvent("cmd", "npm test");
      return "Implemented cleanly.\n## Plan Critique & Risks\nWatch edge case X.";
    },
  });
  const client = new Client({ name: "wo-client", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  t.after(async () => {
    await client.close();
    await server.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  });
  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args });
    assert.ok(!res.isError, res.content[0]?.text);
    return res.structuredContent;
  };
  return { client, call, dir, getExecCalls: () => execCalls };
}

test("Option 3 (write-confirm): read-only auto-creates work order and dispatches; write task pauses as draft", async (t) => {
  const { client, call, getExecCalls } = await setup(t);
  await call("app_update_settings", { engineMode: "exec" });

  // 1. Read-only task auto-creates WO-001 and runs immediately
  const roJob = await call("codex_dispatch", {
    session_id: "s1",
    title: "Audit contract",
    goal: "Check schemas",
    scope_files: ["CONTRACT.md"],
    constraints: ["Read-only only"],
    verification: ["Report findings"],
    prompt: "Audit CONTRACT.md",
    sandbox: "read-only",
  });
  assert.equal(roJob.status, "completed");
  assert.equal(roJob.workOrderId, "WO-001");
  assert.equal(getExecCalls(), 1);

  const list1 = await call("codex_list_work_orders", { session_id: "s1" });
  assert.equal(list1.count, 1);
  assert.equal(list1.workOrders[0].id, "WO-001");
  assert.equal(list1.workOrders[0].status, "reviewing");

  // 2. Write task under default write-confirm pauses as draft WO-002 (does NOT execute Codex)
  const writeDraft = await call("codex_dispatch", {
    session_id: "s1",
    title: "Add unit tests",
    goal: "Add tests for work orders",
    scope_files: ["tests/backend/work-orders.test.mjs"],
    constraints: ["Do not touch UI"],
    verification: ["npm test"],
    prompt: "Write tests",
    sandbox: "workspace-write",
    worktree: true,
  });
  assert.equal(writeDraft.status, "awaiting_user_approval");
  assert.equal(WorkOrderSchema.parse(writeDraft.workOrder).id, "WO-002");
  assert.equal(writeDraft.workOrder.status, "draft");
  assert.equal(getExecCalls(), 1);

  // 3. LLM tool cannot bypass user approval to dispatch a draft
  const forbidden = await client.callTool({
    name: "codex_update_work_order",
    arguments: { work_order_id: "WO-002", session_id: "s1", status: "dispatched" },
  });
  assert.ok(forbidden.isError);
  assert.equal(getExecCalls(), 1);

  // 4. Human sidebar approval edits & dispatches WO-002 (and raises ceiling when checked)
  const approvedSnap = await call("app_approve_work_order", {
    work_order_id: "WO-002",
    session_id: "s1",
    title: "Add unit tests (user-edited)",
    worktree: true,
    sandbox: "workspace-write",
    raiseCeilingIfNeeded: true,
  });
  assert.deepEqual(SnapshotSchema.parse(approvedSnap), approvedSnap);
  assert.equal(approvedSnap.settings.sandbox, "workspace-write");
  assert.equal(approvedSnap.counts.draftWorkOrders, 0);

  // Wait for the approved async turn to finish committing terminal job & work-order state
  const approvedJobId = approvedSnap.selectedJob?.jobId;
  assert.ok(approvedJobId);
  for (let i = 0; i < 60; i++) {
    const st = await call("codex_status", { job_id: approvedJobId, session_id: "s1" });
    if (st.status !== "running") break;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(getExecCalls(), 2);

  // 5. Export selected work orders as Markdown
  const exp = await call("app_export_work_orders", { session_id: "s1", work_order_ids: ["WO-001", "WO-002"] });
  assert.equal(exp.count, 2);
  assert.match(exp.markdown, /## WO-001/);
  assert.match(exp.markdown, /## WO-002 · Add unit tests \(user-edited\)/);
  assert.match(exp.markdown, /Watch edge case X/);
});

test("always-confirm and auto workOrderMode policies behave as configured", async (t) => {
  const { call, getExecCalls } = await setup(t);
  await call("app_update_settings", { engineMode: "exec", workOrderMode: "always-confirm" });

  const draft = await call("codex_dispatch", {
    session_id: "s2",
    prompt: "Read-only under always-confirm",
    sandbox: "read-only",
  });
  assert.equal(draft.status, "awaiting_user_approval");
  assert.equal(getExecCalls(), 0);

  await call("app_update_settings", { workOrderMode: "auto", sandbox: "workspace-write" });
  const direct = await call("codex_dispatch", {
    session_id: "s2",
    prompt: "Write under auto mode",
    sandbox: "workspace-write",
  });
  assert.equal(direct.status, "completed");
  assert.equal(direct.workOrderId, "WO-002");
  assert.equal(getExecCalls(), 1);
});

test("security & concurrency regressions: atomic claimDraft, illegal transitions, session scope, writable whip block, constraints in prompt", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wo-sec-"));
  const store = new Storage(dir);
  const workOrders = new WorkOrderStore(dir);
  const seenPrompts = [];
  const server = createCodexServer({
    store,
    workOrders,
    home: dir,
    pluginRoot: dir,
    env: {},
    createWorktree: async () => null,
    openTerminal: assert.fail,
    probe: async () => ({ found: true, flags: { exec: true }, warnings: [], probedAt: "now" }),
    exec: async (_, prompt, ctx) => {
      seenPrompts.push(prompt);
      await ctx.onThread(`t_${seenPrompts.length}`);
      return "done";
    },
  });
  const client = new Client({ name: "wo-sec-client", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  t.after(async () => {
    await client.close();
    await server.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  });
  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args });
    assert.ok(!res.isError, res.content[0]?.text);
    return res.structuredContent;
  };

  await call("app_update_settings", { engineMode: "exec" });

  // 1. Session scope without session_id fails closed
  const badList = await client.callTool({ name: "codex_list_work_orders", arguments: { scope: "session" } });
  assert.ok(badList.isError);

  // 2. Concurrent double-approval only dispatches ONCE & embeds edited constraints in dispatched prompt
  const d = await call("codex_dispatch", {
    session_id: "owner-sess",
    title: "Editable draft",
    prompt: "Base prompt",
    sandbox: "workspace-write",
  });
  const [r1, r2] = await Promise.all([
    client.callTool({
      name: "app_approve_work_order",
      arguments: {
        work_order_id: d.workOrder.id,
        session_id: "owner-sess",
        scope: "session",
        constraints: ["DO NOT EDIT CONTRACT.md"],
        scopeFiles: ["src/only-this.mjs"],
        raiseCeilingIfNeeded: true,
      },
    }),
    client.callTool({
      name: "app_approve_work_order",
      arguments: {
        work_order_id: d.workOrder.id,
        session_id: "owner-sess",
        scope: "session",
        constraints: ["DO NOT EDIT CONTRACT.md"],
        scopeFiles: ["src/only-this.mjs"],
        raiseCeilingIfNeeded: true,
      },
    }),
  ]);
  assert.equal(Number(!r1.isError) + Number(!r2.isError), 1, "Only one concurrent approval may succeed");

  // Wait for single exec turn
  for (let i = 0; i < 40 && seenPrompts.length < 1; i++) {
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(seenPrompts.length, 1);
  assert.match(seenPrompts[0], /DO NOT EDIT CONTRACT\.md/);
  assert.match(seenPrompts[0], /src\/only-this\.mjs/);

  // 3. Cannot reset closed/reviewing order back to draft, and wrong session cannot touch it
  const wrongSess = await client.callTool({
    name: "app_update_work_order",
    arguments: { work_order_id: d.workOrder.id, session_id: "other-sess", scope: "session", status: "approved" },
  });
  assert.ok(wrongSess.isError);
  const badReset = await client.callTool({
    name: "codex_update_work_order",
    arguments: { work_order_id: d.workOrder.id, session_id: "owner-sess", status: "draft" },
  });
  assert.ok(badReset.isError);

  // 4. Escalating a read-only job via codex_whip under write-confirm is blocked
  const roJob = await call("codex_dispatch", {
    session_id: "owner-sess",
    prompt: "Read-only check",
    sandbox: "read-only",
  });
  const escWhip = await client.callTool({
    name: "codex_whip",
    arguments: { job_id: roJob.jobId, session_id: "owner-sess", prompt: "Now edit files", sandbox: "workspace-write" },
  });
  assert.ok(escWhip.isError);
});

test("app_delete_work_order honors keep_overseer_session, keep_worker_session, purge_local_sessions, and safety guards", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wo-delete-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new Storage(dir);
  const boards = new BoardStore(dir);
  const workOrders = new WorkOrderStore(dir);
  const friction = new FrictionStore(dir);
  const engine = new EngineManager(store, { workOrders, friction });
  const archivedThreads = [];
  engine.archiveThread = async (tid) => {
    archivedThreads.push(tid);
    return { ok: true };
  };
  const cleanedConvs = [];
  const overseer = new OverseerManager(dir, {
    store,
    env: {},
    cleanConversation: async (cid) => {
      cleanedConvs.push(cid);
    },
  });
  t.after(() => Promise.allSettled([engine.dispose(), overseer.dispose()]));

  const service = createAppService({
    store,
    boards,
    workOrders,
    friction,
    engine,
    overseer,
    home: dir,
    openTerminal: async () => ({ launched: true }),
    health: async () => ({ status: "ok", codex: { warnings: [] }, agy: { found: true, warnings: [] }, localSessions: {}, reverseBridge: { logEntries: 0 } }),
  });

  const stamp = new Date().toISOString();
  const seedOverseer = async (id, sessionId, status = "completed", conversationId = undefined) => {
    await overseer.mutate((st) => {
      st.threads.push({
        id,
        sessionId,
        ...(conversationId ? { conversationId } : {}),
        title: `Thread ${id}`,
        cwd: dir,
        mode: "auto",
        status,
        createdAt: stamp,
        updatedAt: stamp,
        turns: [{ round: 0, prompt: "hi", startedAt: stamp, status, steps: [] }],
      });
    });
  };
  const seedJobAndOrder = async ({ jobId, sessionId, threadId, status = "completed", worktreePath = undefined }) => {
    const wo = await workOrders.create({
      sessionId,
      title: `Order ${jobId}`,
      goal: `Goal ${jobId}`,
      prompt: `Prompt ${jobId}`,
      cwd: dir,
      sandbox: "read-only",
      status: status === "running" ? "dispatched" : "reviewing",
      jobId,
    });
    await store.mutateJobs((jobs) => {
      jobs.push({
        jobId,
        workOrderId: wo.id,
        sessionId,
        agentName: "codex",
        title: `Order ${jobId}`,
        cwd: dir,
        executionCwd: worktreePath || dir,
        ...(worktreePath ? { worktreePath } : {}),
        sandbox: "read-only",
        driver: "exec",
        model: "gpt-6.2-sol",
        reasoningEffort: "high",
        status,
        whipCount: 0,
        threadId,
        startedAt: stamp,
        updatedAt: stamp,
        ...(status !== "running" ? { finishedAt: stamp } : {}),
        prompts: [{ whipCount: 0, text: `Prompt ${jobId}`, ts: stamp }],
        events: [],
        eventCount: 0,
      });
    });
    return wo;
  };

  await seedOverseer("OV-001", "sess-1", "completed");
  await seedOverseer("OV-002", "sess-2", "completed", "bbbbbbbb-2222-4222-8222-222222222222");
  await seedOverseer("OV-003", "sess-3", "running");

  const wo1 = await seedJobAndOrder({ jobId: "job-1", sessionId: "sess-1", threadId: "thr-1" });
  const wo2 = await seedJobAndOrder({ jobId: "job-2", sessionId: "sess-1", threadId: "thr-2" });
  const wo3 = await seedJobAndOrder({ jobId: "job-3", sessionId: "sess-1", threadId: "thr-3" });
  const wo4 = await seedJobAndOrder({ jobId: "job-4", sessionId: "sess-2", threadId: "thr-4" });
  const woRun = await seedJobAndOrder({ jobId: "job-run", sessionId: "sess-3", threadId: "thr-run", status: "running" });
  const woWt = await seedJobAndOrder({ jobId: "job-wt", sessionId: "sess-3", threadId: "thr-wt", worktreePath: path.join(dir, "worktrees", "job-wt") });

  // 1. Keep both overseer & worker sessions (defaults)
  let snap = await service.invokeAppTool("app_delete_work_order", {
    scope: "all",
    work_order_id: wo1.id,
    keep_overseer_session: true,
    keep_worker_session: true,
  });
  assert.ok(!snap.workOrders.some((o) => o.id === wo1.id));
  assert.ok(snap.jobs.some((j) => j.jobId === "job-1"));
  assert.ok(snap.overseerThreads.some((ov) => ov.id === "OV-001"));

  // 2. Delete worker job, keep overseer
  snap = await service.invokeAppTool("app_delete_work_order", {
    scope: "all",
    work_order_id: wo2.id,
    keep_overseer_session: true,
    keep_worker_session: false,
  });
  assert.ok(!snap.workOrders.some((o) => o.id === wo2.id));
  assert.ok(!snap.jobs.some((j) => j.jobId === "job-2"));
  assert.ok(snap.overseerThreads.some((ov) => ov.id === "OV-001"));

  // 3. Delete overseer, keep worker job
  snap = await service.invokeAppTool("app_delete_work_order", {
    scope: "all",
    work_order_id: wo3.id,
    keep_overseer_session: false,
    keep_worker_session: true,
  });
  assert.ok(!snap.workOrders.some((o) => o.id === wo3.id));
  assert.ok(snap.jobs.some((j) => j.jobId === "job-3"));
  assert.ok(!snap.overseerThreads.some((ov) => ov.id === "OV-001"));

  // 4. Delete both + purge local CLI sessions
  snap = await service.invokeAppTool("app_delete_work_order", {
    scope: "all",
    work_order_id: wo4.id,
    keep_overseer_session: false,
    keep_worker_session: false,
    purge_local_sessions: true,
  });
  assert.ok(!snap.workOrders.some((o) => o.id === wo4.id));
  assert.ok(!snap.jobs.some((j) => j.jobId === "job-4"));
  assert.ok(!snap.overseerThreads.some((ov) => ov.id === "OV-002"));
  assert.deepEqual(archivedThreads, ["thr-4"]);
  assert.deepEqual(cleanedConvs, ["bbbbbbbb-2222-4222-8222-222222222222"]);

  // 5. Safety guards: running job, uncleaned worktree, running overseer
  await assert.rejects(
    service.invokeAppTool("app_delete_work_order", { scope: "all", work_order_id: woRun.id }),
    /正在运行/
  );
  await assert.rejects(
    service.invokeAppTool("app_delete_work_order", { scope: "all", work_order_id: woWt.id, keep_worker_session: false }),
    /worktree/
  );
  await assert.rejects(
    service.invokeAppTool("app_delete_work_order", { scope: "all", work_order_id: woWt.id, keep_overseer_session: false, keep_worker_session: true }),
    /主控会话正在运行/
  );
  // Deleting woWt while keeping both sessions succeeds cleanly
  snap = await service.invokeAppTool("app_delete_work_order", {
    scope: "all",
    work_order_id: woWt.id,
    keep_overseer_session: true,
    keep_worker_session: true,
  });
  assert.ok(!snap.workOrders.some((o) => o.id === woWt.id));
  assert.ok(snap.jobs.some((j) => j.jobId === "job-wt"));

  // 6. app_overseer_delete retention options: keep vs delete linked work orders & worker jobs
  await seedOverseer("OV-004", "sess-4", "completed", "e16c79eb-59fd-43aa-91fd-7784996a0d56");
  const wo5 = await seedJobAndOrder({ jobId: "job-5", sessionId: "sess-4", threadId: "thr-5" });
  snap = await service.invokeAppTool("app_overseer_delete", {
    scope: "all",
    thread_id: "OV-004",
    keep_work_orders: false,
    keep_worker_sessions: false,
    purge_local_sessions: true,
  });
  assert.ok(!snap.overseerThreads.some((ov) => ov.id === "OV-004"));
  assert.ok(!snap.workOrders.some((o) => o.id === wo5.id));
  assert.ok(!snap.jobs.some((j) => j.jobId === "job-5"));
  assert.ok(archivedThreads.includes("thr-5"));
  assert.ok(cleanedConvs.includes("e16c79eb-59fd-43aa-91fd-7784996a0d56"));
});

test("shared Codex thread ownership requires explicit work-order selection and guards reply/dispatch/approve/delete", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wo-shared-thread-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new Storage(dir);
  const boards = new BoardStore(dir);
  const workOrders = new WorkOrderStore(dir);
  const friction = new FrictionStore(dir);
  const whipCalls = [];
  const engine = new EngineManager(store, {
    workOrders,
    friction,
    probe: async () => ({ found: true, flags: { exec: true }, warnings: [], probedAt: "now" }),
    exec: async (_job, prompt, ctx) => {
      whipCalls.push(prompt);
      await ctx.onThread("thr-shared-001");
      return "ok";
    },
  });
  const archivedThreads = [];
  engine.archiveThread = async (tid) => {
    archivedThreads.push(tid);
    return { ok: true };
  };
  const overseer = new OverseerManager(dir, { store, env: {} });
  t.after(() => Promise.allSettled([engine.dispose(), overseer.dispose()]));

  const service = createAppService({
    store,
    boards,
    workOrders,
    friction,
    engine,
    overseer,
    home: dir,
    openTerminal: async () => ({ launched: true }),
    health: async () => ({ status: "ok", codex: { warnings: [] }, agy: { found: true, warnings: [] }, localSessions: {}, reverseBridge: { logEntries: 0 } }),
  });

  await store.updateSettings({ engineMode: "exec" });
  const stamp = new Date().toISOString();
  const seedSharedOrder = async (jobId, title) => {
    const wo = await workOrders.create({
      sessionId: "sess-shared",
      title,
      goal: title,
      prompt: title,
      cwd: dir,
      sandbox: "read-only",
      status: "reviewing",
      jobId,
      resumeLocalThreadId: "thr-shared-001",
    });
    await store.mutateJobs((jobs) => {
      jobs.push({
        jobId,
        workOrderId: wo.id,
        sessionId: "sess-shared",
        agentName: "codex",
        title,
        cwd: dir,
        executionCwd: dir,
        sandbox: "read-only",
        driver: "exec",
        model: "gpt-6.2-sol",
        reasoningEffort: "high",
        status: "completed",
        whipCount: 0,
        threadId: "thr-shared-001",
        startedAt: stamp,
        updatedAt: stamp,
        finishedAt: stamp,
        prompts: [{ whipCount: 0, text: title, ts: stamp }],
        events: [],
        eventCount: 0,
      });
    });
    return wo;
  };

  const woA = await seedSharedOrder("job-a", "Order A");
  const woB = await seedSharedOrder("job-b", "Order B");

  // 1. Neither has been designated yet -> reply on either is blocked until user chooses
  await assert.rejects(
    service.invokeAppTool("app_reply_work_order", { scope: "all", work_order_id: woA.id, prompt: "ping A" }),
    /同时关联了多份工单/
  );

  // 2. Designate woB as owner -> snapshot reports codexThreadOwners, woA is blocked, woB can reply
  let snap = await service.invokeAppTool("app_assign_work_order_thread", {
    scope: "all",
    thread_id: "thr-shared-001",
    work_order_id: woB.id,
  });
  assert.equal(snap.codexThreadOwners?.["thr-shared-001"], woB.id);

  await assert.rejects(
    service.invokeAppTool("app_reply_work_order", { scope: "all", work_order_id: woA.id, prompt: "ping A" }),
    new RegExp(`当前指定由工单 ${woB.id} 使用`)
  );

  // 3. New dispatch trying to reuse thr-shared-001 without claim_thread_owner is blocked
  await assert.rejects(
    service.invokeAppTool("app_dispatch_task", {
      scope: "all",
      cwd: dir,
      prompt: "Try stealing thread",
      sandbox: "read-only",
      resume_local_thread_id: "thr-shared-001",
    }),
    /已被工单/
  );

  // 4. Draft sharing thr-shared-001 can either detach onto a fresh thread OR claim ownership
  const draftSnap = await service.invokeAppTool("app_dispatch_task", {
    scope: "all",
    cwd: dir,
    prompt: "Draft on shared thread",
    sandbox: "read-only",
    resume_local_thread_id: "thr-shared-001",
    create_draft_only: true,
  });
  const woC = draftSnap.workOrders.find((o) => o.title.includes("Draft on shared thread"));
  assert.ok(woC);
  await assert.rejects(
    service.invokeAppTool("app_approve_work_order", { scope: "all", work_order_id: woC.id }),
    /同时关联了工单/
  );

  // 5. Deleting woB with purge_local_sessions does NOT archive thr-shared-001 while woA still uses it,
  //    and clears woB from codexThreadOwners.
  snap = await service.invokeAppTool("app_delete_work_order", {
    scope: "all",
    work_order_id: woB.id,
    keep_worker_session: false,
    purge_local_sessions: true,
  });
  assert.equal(archivedThreads.length, 0);
  assert.equal(snap.codexThreadOwners?.["thr-shared-001"], undefined);
});
