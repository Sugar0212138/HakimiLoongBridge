import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { AppServer } from "../../src/backend/engine-appserver.mjs";
import { EngineManager } from "../../src/backend/engine-manager.mjs";
import { createAppService } from "../../src/backend/app-service.mjs";
import { BoardStore } from "../../src/backend/board-store.mjs";
import { FrictionStore } from "../../src/backend/friction-store.mjs";
import { readLocalSession, readRolloutTokenUsage } from "../../src/backend/local-sessions.mjs";
import { consult } from "../../src/backend/agy-server.mjs";
import { Storage } from "../../src/backend/storage.mjs";
import { WorkOrderStore, formatWorkOrdersMarkdown } from "../../src/backend/work-orders.mjs";

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "token-usage-test-"));
  const store = new Storage(dir);
  let engine;
  t.after(async () => {
    await engine?.dispose();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { dir, store, makeEngine(options) {
    engine = new EngineManager(store, { home: dir, env: {}, ...options });
    return engine;
  } };
}

test("app-server captures early, thread-only and completion usage and rejects mismatched turns and threads", async () => {
  const app = new AppServer(), observed = [];
  const notify = (method, params) => app.emit("notification", { method, params });
  app.connect = async () => {};
  app.rpc = async method => {
    if (method === "thread/start") return { thread: { id: "thread" } };
    assert.equal(method, "turn/start");
    notify("thread/tokenUsage/updated", { threadId: "other", turnId: "turn", tokenUsage: { totalTokens: 9 } });
    notify("thread/tokenUsage/updated", { threadId: "thread", turnId: "other", tokenUsage: { totalTokens: 10 } });
    notify("thread/tokenUsage/updated", { threadId: "thread", turnId: "turn", model: "reported",
      tokenUsage: { total: { inputTokens: 20, outputTokens: 5 }, last: { totalTokens: 18 }, modelContextWindow: 500 } });
    setImmediate(() => {
      notify("thread/tokenUsage/updated", { threadId: "thread", info: { total_tokens: 32 } });
      notify("turn/completed", { threadId: "thread", turn: { id: "other", status: "completed", usage: { totalTokens: 40 } } });
      notify("turn/completed", { threadId: "thread", turn: { id: "turn", status: "completed", usage: { total_tokens: 35 } } });
    });
    return { turn: { id: "turn" } };
  };
  await app.run({ cwd: process.cwd(), sandbox: "read-only", model: "configured" }, "prompt", {
    signal: new AbortController().signal, onThread: async () => {}, onEvent() {}, onSubmitted() {},
    onUsage: usage => observed.push(usage),
  });
  assert.deepEqual(observed.map(usage => usage.totalTokens), [25, 32, 35]);
  assert.equal(observed[0].lastTotalTokens, 18);
  assert.equal(observed[0].contextWindow, 500);
  assert.equal(observed[0].model, "reported");
  assert.equal(observed[1].model, "configured");
  assert.ok(observed.every(usage => usage.source === "app-server" && Number.isFinite(Date.parse(usage.updatedAt))));
});

test("exec persists debounced running usage and accumulates each whip from its fixed pre-turn baseline", async t => {
  const { store, makeEngine } = await fixture(t);
  let launched = 0, releaseRound;
  const gate = new Promise(resolve => { releaseRound = resolve; });
  const cap = { found: true, flags: Object.fromEntries(
    ["exec", "exec resume"].flatMap(command => ["--sandbox", "--cd", "--config", "-o", "--json"].map(flag => [command + " " + flag, true])),
  ) };
  const usage = (input, cached, writes, output, reasoning, total) => ({
    input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: writes,
    output_tokens: output, reasoning_output_tokens: reasoning, total_tokens: total,
  });
  const engine = makeEngine({ probe: async () => cap, launch: async () => {
    const round = launched++;
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
    const event = row => child.stdout.write(JSON.stringify(row) + "\n");
    child.stdin.resume();
    child.stdin.once("finish", async () => {
      event({ type: "thread.started", thread_id: "thread" });
      if (round === 1) {
        event({ type: "turn.completed", usage: usage(4, 1, 0, 3, 1, 7) });
        await gate;
        event({ type: "turn.completed", token_usage: usage(15, 3, 2, 8, 3, 23) });
      } else {
        event({ type: "turn.completed", usage: round === 0 ? usage(20, 2, 1, 10, 4, 30) : usage(3, 1, 2, 2, 1, 5) });
      }
      child.stdout.end();
      child.stderr.end();
      child.emit("close", 0);
    });
    return child;
  } });
  const first = await engine.dispatch({ engine: "exec", session_id: "s", prompt: "one", model: "model" });
  assert.equal(first.tokenUsage.totalTokens, 30);
  assert.equal(first.tokenUsage.source, "exec");
  const next = { job_id: first.jobId, session_id: "s", prompt: "again" };
  try {
    await engine.whip({ ...next, wait_seconds: 0 });
    const done = engine.live.get(first.jobId).done;
    let running;
    for (let i = 0; i < 100; i++) {
      [running] = await store.jobs();
      if (running.tokenUsage.totalTokens === 37) break;
      await delay(25);
    }
    assert.equal(running.status, "running");
    assert.equal(running.tokenUsage.totalTokens, 37);
    assert.equal(running.tokenUsage.lastTotalTokens, 7);
    releaseRound();
    await done;
    const [second] = await store.jobs();
    assert.equal(second.status, "completed");
    assert.deepEqual(second.tokenUsage, {
      inputTokens: 35, cachedInputTokens: 5, cacheWriteInputTokens: 3, outputTokens: 18, reasoningOutputTokens: 7,
      totalTokens: 53, lastInputTokens: 15, lastOutputTokens: 8, lastTotalTokens: 23, source: "exec", model: "model",
      updatedAt: second.tokenUsage.updatedAt,
    });
    const third = await engine.whip(next);
    assert.equal(third.tokenUsage.totalTokens, 58);
    assert.equal(third.tokenUsage.lastTotalTokens, 5);
    assert.equal(third.tokenUsage.cacheWriteInputTokens, 5);
  } finally { releaseRound(); }
});

test("rollout readers pick the latest valid usage across both row types and backfill a silent driver", async t => {
  const { dir, makeEngine } = await fixture(t);
  const day = path.join(dir, "sessions", "2026", "12", "05");
  const file = path.join(day, "rollout-2026-12-05T00-00-00-rollout-thread.jsonl");
  const thread = { thread_id: "rollout-thread" };
  await fs.mkdir(day, { recursive: true });
  const count = { type: "event_msg", timestamp: "2026-12-05T00:00:01Z", payload: { type: "token_count", info: {
    total_token_usage: { input_tokens: 80, output_tokens: 20 }, last_token_usage: { total_tokens: 50 }, model_context_window: 200,
  } } };
  await fs.writeFile(file, JSON.stringify(count) + "\n");
  assert.equal((await readLocalSession(thread, dir)).tokenUsage.lastTotalTokens, 50);
  assert.equal((await readRolloutTokenUsage(thread.thread_id, dir)).contextWindow, 200);

  const record = { type: "token_usage_record", timestamp: "2026-12-05T00:00:02Z", payload: { inputTokens: 100, outputTokens: 25 } };
  await fs.appendFile(file, JSON.stringify(record) + '\n{"type":"token_usage_record","payload":null}\n');
  const latest = await readRolloutTokenUsage(thread.thread_id, dir);
  assert.equal(latest.totalTokens, 125);
  assert.equal(latest.source, "rollout");
  assert.equal(latest.updatedAt, record.timestamp);
  assert.deepEqual((await readLocalSession(thread, dir)).tokenUsage, latest);
  assert.equal(await readRolloutTokenUsage("missing", dir), null);
  const engine = makeEngine({ probe: async () => ({ flags: {} }), exec: async () => "no inline usage" });
  const tracked = await engine.dispatch({ engine: "exec", prompt: "resume", resume_local_thread_id: thread.thread_id });
  assert.deepEqual(tracked.tokenUsage, latest);
});

test("AGY persists optional usage and work order Markdown includes the linked job's counters", async t => {
  const { dir, store } = await fixture(t);
  const options = { store, env: {}, probe: async () => ({ found: true, flags: {
    "--mode": true, plan: true, "--disable-slash-commands": true, "--output-format": true, "--print": true,
  } }) };
  const reverse = data => consult({ prompt: "Review", model: "agy-model" }, { ...options,
    run: async () => ({ stdout: JSON.stringify({ result: "reply", ...data }) }),
  });
  const withUsage = await reverse({ token_usage: {
    prompt_tokens: 30, cached_input_tokens: 4, completion_tokens: 12, reasoning_tokens: 2,
  } });
  assert.equal(withUsage.status, "ok");
  assert.equal(withUsage.tokenUsage.totalTokens, 42);
  assert.equal(withUsage.tokenUsage.source, "agy");
  assert.equal(withUsage.tokenUsage.model, "agy-model");
  const noUsage = await reverse({});
  assert.equal(noUsage.status, "ok");
  assert.equal(noUsage.tokenUsage, undefined);
  assert.deepEqual((await store.reverseLogs()).entries[1].tokenUsage, withUsage.tokenUsage);

  const workOrders = new WorkOrderStore(dir);
  const order = await workOrders.create({ title: "Review", goal: "Test", prompt: "Review", status: "dispatched", jobId: "job" });
  assert.ok(!formatWorkOrdersMarkdown([order]).includes("Token Usage"));
  const job = { jobId: "job", workOrderId: order.id, status: "completed", driver: "exec", whipCount: 0, tokenUsage: withUsage.tokenUsage };
  const markdown = formatWorkOrdersMarkdown([order], new Map([["job", job]]));
  assert.ok(markdown.includes("- **Token Usage**: total=42 (input=30, cached=4, output=12, reasoning=2)"));

  const reviewed = await workOrders.update(order.id, { status: "approved" });
  const synced = await workOrders.syncFromJob(job, { preserveUpdatedAt: true });
  assert.equal(synced.tokenUsage.totalTokens, 42);
  assert.equal(synced.updatedAt, reviewed.updatedAt);
  const markdownWithoutJob = formatWorkOrdersMarkdown([synced], new Map());
  assert.ok(markdownWithoutJob.includes("- **Token Usage**: total=42 (input=30, cached=4, output=12, reasoning=2)"));
});

test("app-service lazily backfills rollout tokens onto historical jobs and pairs them onto work orders", async t => {
  const { dir, store, makeEngine } = await fixture(t);
  const day = path.join(dir, "sessions", "2026", "12", "05");
  const threadId = "01a24691-historical-thread";
  const file = path.join(day, `rollout-2026-12-05T00-00-00-${threadId}.jsonl`);
  await fs.mkdir(day, { recursive: true });
  await fs.writeFile(
    file,
    JSON.stringify({
      type: "event_msg",
      timestamp: "2026-12-05T12:00:00Z",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: 700, cached_input_tokens: 500, output_tokens: 50, reasoning_output_tokens: 10, total_tokens: 750 },
          last_token_usage: { input_tokens: 300, output_tokens: 20, total_tokens: 320 },
          model_context_window: 1000,
        },
      },
    }) + "\n"
  );

  const workOrders = new WorkOrderStore(dir);
  const boards = new BoardStore(dir);
  const friction = new FrictionStore(dir);
  const engine = makeEngine({ workOrders, probe: async () => ({ flags: {} }) });
  const wo = await workOrders.create({
    sessionId: "sess-1",
    title: "Historical review order",
    goal: "Audit architecture",
    prompt: "Audit architecture",
    status: "dispatched",
  });
  const oldStamp = "2026-12-05T12:00:00.000Z";
  await store.mutateJobs((jobs) => {
    jobs.push({
      jobId: "hist-job-1",
      workOrderId: wo.id,
      sessionId: "sess-1",
      agentName: "codex",
      driver: "app-server",
      threadId,
      title: wo.title,
      cwd: dir,
      status: "completed",
      whipCount: 0,
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      sandbox: "read-only",
      startedAt: oldStamp,
      updatedAt: oldStamp,
      finishedAt: oldStamp,
      eventCount: 1,
      events: [],
      prompts: [],
    });
  });
  await workOrders.update(wo.id, { jobId: "hist-job-1", status: "approved" }, { sessionId: "sess-1" });
  const beforeOrder = await workOrders.get(wo.id);

  const service = createAppService({
    store,
    boards,
    workOrders,
    friction,
    engine,
    home: dir,
    openTerminal: async () => ({ launched: true }),
    health: async () => ({
      status: "ok",
      codex: { warnings: [] },
      agy: { warnings: [] },
      localSessions: {},
      reverseBridge: { logEntries: 0 },
    }),
  });

  const snap = await service.snapshot({ session_id: "sess-1" });
  assert.equal(snap.jobs[0].tokenUsage.totalTokens, 750);
  assert.equal(snap.jobs[0].updatedAt, oldStamp);
  assert.equal(snap.workOrders[0].tokenUsage.totalTokens, 750);
  assert.equal(snap.workOrders[0].updatedAt, beforeOrder.updatedAt);
  assert.equal(snap.usageSummary.byWorkOrder.length, 1);
  assert.equal(snap.usageSummary.byWorkOrder[0].workOrderId, wo.id);
  assert.equal(snap.usageSummary.byWorkOrder[0].totalTokens, 750);
  assert.equal(snap.usageSummary.latestContext.workOrderId, wo.id);

  // Deleting the finished job still preserves paired token usage on the Work Order and usageSummary.
  const afterDelete = await service.invokeAppTool("app_delete_job", { session_id: "sess-1", job_id: "hist-job-1" });
  assert.equal(afterDelete.jobs.length, 0);
  assert.equal(afterDelete.workOrders[0].tokenUsage.totalTokens, 750);
  assert.equal(afterDelete.usageSummary.byWorkOrder[0].totalTokens, 750);
  assert.equal(afterDelete.usageSummary.allTotal.totalTokens, 750);
});
