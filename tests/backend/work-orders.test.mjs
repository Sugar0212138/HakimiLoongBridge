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
