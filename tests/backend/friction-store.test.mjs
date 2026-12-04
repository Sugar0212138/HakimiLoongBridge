import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createCodexServer } from "../../src/backend/codex-server.mjs";
import { consult } from "../../src/backend/agy-server.mjs";
import { EngineManager } from "../../src/backend/engine-manager.mjs";
import {
  FrictionStore,
  formatFrictionMarkdown,
  summarizeFriction,
} from "../../src/backend/friction-store.mjs";
import { Storage } from "../../src/backend/storage.mjs";
import { FrictionRecordSchema, LIMITS, SnapshotSchema } from "../../src/shared/schemas.mjs";

test("FrictionStore records, filters, updates session-less items safely, trims cleanly, and summarizes", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "friction-store-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new FrictionStore(dir);

  const r1 = await store.record({
    source: "auto",
    category: "engine_fallback",
    severity: "medium",
    phase: "execution",
    durationMs: 420,
    summary: "app-server fallback to exec",
    suggestion: "Check bridge_health",
    sessionId: "s1",
  });
  const r2 = await store.record({
    source: "auto",
    category: "reverse_bridge",
    severity: "high",
    phase: "reverse",
    durationMs: 1200,
    summary: "1-hop blocked reverse call",
  });
  const r3 = await store.record({
    source: "auto",
    category: "engine_fallback",
    severity: "low",
    phase: "execution",
    durationMs: 580,
    summary: "second fallback in other session",
    sessionId: "s2",
  });

  assert.equal(r1.id, "FR-001");
  assert.equal(r2.id, "FR-002");
  assert.equal(r3.id, "FR-003");
  assert.deepEqual(FrictionRecordSchema.parse(r1), r1);

  const s1List = await store.list({ scope: "session", sessionId: "s1" });
  assert.equal(s1List.length, 2); // s1 items + global (session-less) r2

  // Can resolve session-less item even when session scope is active
  const updated = await store.update("FR-002", {
    status: "resolved",
    resolutionNote: "Blocked recursion fixed in prompt",
  }, { sessionId: "s1" });
  assert.equal(updated.status, "resolved");

  const summary = summarizeFriction([r1, updated, r3]);
  assert.equal(summary[0].category, "engine_fallback");
  assert.equal(summary[0].count, 2);
  assert.equal(summary[0].openCount, 2);
  assert.equal(summary[0].avgDurationMs, 500);

  const md = formatFrictionMarkdown([r1, updated, r3]);
  assert.match(md, /高频卡顿排行/);
  assert.match(md, /FR-001/);
  assert.match(md, /Blocked recursion fixed in prompt/);

  const cleared = await store.clear({ mode: "resolved", scope: "session", sessionId: "s1" });
  assert.equal(cleared.removed, 1);
  assert.equal((await store.list({ scope: "all" })).map((r) => r.id).join(","), "FR-003,FR-001");

  // Verify bounded retention trims oldest closed records first
  for (let i = 0; i < LIMITS.maxFrictionRecords + 5; i++) {
    const rec = await store.record({ summary: `item-${i}`, status: "open" });
    if (i < 5) await store.update(rec.id, { status: "resolved" });
  }
  const capped = await store.list({ scope: "all" });
  assert.equal(capped.length, LIMITS.maxFrictionRecords);
});

test("EngineManager auto-records sandbox downgrade, engine fallback, sync timeout, whip, and failure friction", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "friction-engine-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new Storage(dir);
  const friction = new FrictionStore(dir);

  let mode = "slow-then-fail";
  const engine = new EngineManager(store, {
    env: {},
    friction,
    createWorktree: async () => null,
    probe: async () => ({ flags: { "app-server": true, exec: true } }),
    app: {
      run: async (_j, _p, ctx) => {
        if (mode === "fallback-ok") {
          throw new Error("app-server initialize failed");
        }
        await ctx.onThread("thr_1");
        ctx.onSubmitted(true);
        await new Promise((r) => setTimeout(r, 1200));
        throw new Error("lost connection");
      },
    },
    exec: async (_j, _p, ctx) => {
      await ctx.onThread("thr_fallback");
      return "done";
    },
  });

  // 1) Sync wait timeout + indeterminate turn failure + sandbox downgrade + worktree fallback
  await store.updateSettings({ sandbox: "workspace-write", maxWaitSeconds: 1 });
  const slowJob = await engine.dispatch({ prompt: "slow write", session_id: "s1", sandbox: "danger-full-access", wait_seconds: 1 });
  assert.equal(slowJob.status, "running"); // wait timed out at 1s -> logged sync_wait_timeout
  await engine.live.get(slowJob.jobId)?.done;

  // 2) wait_seconds=0 should NOT record sync_wait_timeout, but fallback & whip should record
  mode = "fallback-ok";
  const okJob = await engine.dispatch({ prompt: "fallback run", session_id: "s1", sandbox: "read-only", wait_seconds: 0 });
  assert.equal(okJob.status, "running");
  await engine.live.get(okJob.jobId)?.done;

  await engine.whip({ job_id: okJob.jobId, session_id: "s1", prompt: "whip 1", wait_seconds: 10 });

  const all = await friction.list({ scope: "all" });
  const cats = new Set(all.map((r) => r.category));
  assert.ok(cats.has("sandbox_downgrade"));
  assert.ok(cats.has("sync_wait_timeout"));
  assert.ok(cats.has("turn_failure"));
  assert.ok(cats.has("engine_fallback"));
  assert.ok(cats.has("rework_whip"));

  const timeouts = all.filter((r) => r.category === "sync_wait_timeout");
  assert.equal(timeouts.length, 1); // Only the synchronous 1s timeout, not wait_seconds=0
});

test("MCP friction tools, draft cancellation, reverse failures, and powershell terminal fallback emit friction logs", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "friction-mcp-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new Storage(dir);
  const server = createCodexServer({
    store,
    home: dir,
    pluginRoot: dir,
    env: {},
    createWorktree: async () => null,
    probe: async () => ({
      found: true,
      flags: { exec: true, "--mode": true, "--disable-slash-commands": true },
      warnings: [],
      probedAt: "now",
    }),
    exec: async (_j, _p, ctx) => {
      await ctx.onThread("thr_fr");
      return "ok";
    },
    openTerminal: async () => ({
      launched: true,
      terminalKind: "powershell",
      mode: "watch-then-tui",
      jobId: null,
      threadId: "thr_fr",
      pid: 1234,
    }),
  });

  const client = new Client({ name: "fr-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  t.after(async () => {
    await client.close();
    await server.close();
  });

  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args });
    assert.ok(!res.isError, `${name} failed: ${res.content?.map((c) => c.text).join(" ")}`);
    return res.structuredContent ?? JSON.parse(res.content[0].text);
  };

  // Manual agent friction report
  const logged = await call("codex_log_friction", {
    summary: "esbuild spawn EPERM inside restricted sandbox",
    category: "turn_failure",
    severity: "high",
    phase: "execution",
    suggestion: "Avoid nested child spawn in sandbox",
    session_id: "sess-a",
  });
  assert.equal(logged.frictionRecord.id, "FR-001");

  // Draft created & cancelled logs work_order_gate
  const draftRes = await call("codex_dispatch", {
    prompt: "edit readme",
    session_id: "sess-a",
    sandbox: "workspace-write",
  });
  assert.equal(draftRes.status, "awaiting_user_approval");
  await call("codex_update_work_order", {
    work_order_id: draftRes.workOrder.id,
    session_id: "sess-a",
    status: "cancelled",
    decision_note: "wrong scope",
  });

  // Reverse bridge failure logs reverse_bridge
  const rev = await consult({ prompt: "check" }, { store, env: { AGY_CODEX_HOP: "1" } });
  assert.equal(rev.status, "blocked_hop");

  // Local terminal powershell fallback logs terminal_launch
  await call("app_open_terminal", { thread_id: "thr_fr", cwd: dir });

  // App manual log + snapshot schema validation
  let snap = await call("app_log_friction", {
    session_id: "sess-a",
    scope: "session",
    summary: "UI checkbox lag",
  });
  assert.deepEqual(SnapshotSchema.parse(snap), snap);
  assert.ok(snap.counts.openFrictions >= 4);

  // Agent list & export
  const listed = await call("codex_list_friction", { session_id: "sess-a", scope: "session" });
  assert.ok(listed.summary.some((g) => g.category === "work_order_gate"));
  assert.ok(listed.summary.some((g) => g.category === "reverse_bridge"));
  assert.ok(listed.summary.some((g) => g.category === "terminal_launch"));

  const exp = await call("codex_export_friction", { session_id: "sess-a", scope: "session" });
  assert.match(exp.markdown, /Codex Bridge 执行卡顿与优化分析报告/);
  assert.match(exp.markdown, /esbuild spawn EPERM/);

  // Mark one resolved and clear resolved
  const resolvedId = snap.frictions[0].id;
  snap = await call("app_update_friction", {
    session_id: "sess-a",
    scope: "session",
    friction_id: resolvedId,
    status: "resolved",
    resolutionNote: "Fixed in commit",
  });
  assert.deepEqual(SnapshotSchema.parse(snap), snap);

  snap = await call("app_clear_friction", {
    session_id: "sess-a",
    scope: "session",
    mode: "resolved",
  });
  assert.ok(!snap.frictions.some((f) => f.id === resolvedId));
});
