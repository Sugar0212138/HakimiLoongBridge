import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { AbortAckSchema } from "../../src/shared/schemas.mjs";
import { EngineManager } from "../../src/backend/engine-manager.mjs";
import { now, ownerExited, readJSON, signalFile, Storage } from "../../src/backend/storage.mjs";
import { TurnControl } from "../../src/backend/turn-control.mjs";

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "turn-control-test-"));
  const engines = [];
  t.after(async () => {
    await Promise.all(engines.map(engine => engine.dispose()));
    await fs.rm(dir, { recursive: true, force: true });
  });
  function manager(ownerInstanceId, options = {}) {
    const engine = new EngineManager(new Storage(dir), { ownerInstanceId,
      turnControl: new TurnControl(dir, ownerInstanceId, { pollIntervalMs: 15 }),
      home: dir, env: {}, probe: async () => ({ flags: {} }), ...options,
    });
    engines.push(engine);
    return engine;
  }
  return { dir, manager };
}

function waitForAbort(_job, _prompt, { signal }) {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

test("separate managers and inboxes sharing a data directory fence stale rounds and abort the owning turn", async t => {
  const { dir, manager } = await fixture(t);
  const owner = manager("engine-a", { exec: waitForAbort });
  const remote = manager("engine-b");
  const job = await owner.dispatch({ engine: "exec", prompt: "Run", session_id: "s", wait_seconds: 0 });
  assert.equal(job.ownerInstanceId, owner.ownerInstanceId);
  assert.equal((await remote.store.jobs())[0].ownerPid, process.pid);
  assert.notEqual(owner.ownerInstanceId, remote.ownerInstanceId);
  assert.notEqual(owner.turnControl, remote.turnControl);
  const stale = await remote.turnControl.requestAbort({
    jobId: job.jobId, whipCount: job.whipCount + 1, ownerInstanceId: owner.ownerInstanceId, ownerPid: process.pid, reason: "wrong round",
  });
  assert.equal(AbortAckSchema.parse(stale).status, "stale_round");
  assert.equal((await owner.store.jobs())[0].status, "running");
  await assert.rejects(remote.abort(job.jobId, "other-session"), /not found/);
  const aborted = await remote.abort(job.jobId, "s", "Stop from another manager");
  assert.equal(aborted.status, "aborted");
  assert.equal(aborted.error, "Stop from another manager");
  assert.equal((await readJSON(signalFile(dir, job.jobId, 0))).status, "aborted");
  await Promise.allSettled([...owner.turnControl.inFlight.values()]);
  assert.deepEqual(await fs.readdir(remote.turnControl.dir), []);
});

test("two Node processes exchange an abort through the shared inbox", { timeout: 12000 }, async t => {
  const { dir } = await fixture(t);
  const store = new Storage(dir);
  const engineUrl = new URL("../../src/backend/engine-manager.mjs", import.meta.url).href;
  const storageUrl = new URL("../../src/backend/storage.mjs", import.meta.url).href;
  const start = script => spawn(process.execPath, ["--input-type=module", "-e", script, dir, engineUrl, storageUrl], {
    stdio: ["ignore", "ignore", "inherit"], windowsHide: true,
  });
  const setup = `
    const [dir, engineUrl, storageUrl] = process.argv.slice(1);
    const { EngineManager } = await import(engineUrl);
    const { Storage } = await import(storageUrl);
    const store = new Storage(dir);
  `;
  const owner = start(setup + `
    const engine = new EngineManager(store, { env: {}, home: dir, probe: async () => ({ flags: {} }),
      exec: ${waitForAbort.toString()},
    });
    const job = await engine.dispatch({ engine: "exec", prompt: "Run", wait_seconds: 8 });
    if (job.status !== "aborted") process.exitCode = 1;
    await engine.dispose();
  `);
  const ownerExit = once(owner, "exit");
  ownerExit.catch(() => {});
  try {
    let job;
    for (let i = 0; i < 200 && !job && owner.exitCode === null; i++) {
      [job] = await store.jobs();
      if (!job) await delay(25);
    }
    assert.ok(job, "Owner did not persist its running turn");
    assert.equal(job.ownerPid, owner.pid);
    const requester = start(setup + `
      const [job] = await store.jobs();
      const engine = new EngineManager(store, { env: {}, home: dir });
      try {
        const result = await engine.abort(job.jobId, undefined, "Stop from child process");
        if (!["aborted", "running"].includes(result.status)) process.exitCode = 1;
      } finally { await engine.dispose(); }
    `);
    assert.deepEqual(await once(requester, "exit"), [0, null]);
    assert.deepEqual(await ownerExit, [0, null]);
    const [aborted] = await store.jobs();
    assert.equal(aborted.status, "aborted");
    assert.equal(aborted.error, "Stop from child process");
  } finally {
    if (owner.exitCode === null && owner.signalCode === null) owner.kill();
    await ownerExit.catch(() => {});
  }
});

test("inbox checks dead owners, reads BOM-prefixed signals, and cleans up an unreachable request", async t => {
  const { dir, manager } = await fixture(t);
  const remote = manager("remote");
  const args = { ownerInstanceId: "absent", jobId: "job", whipCount: 1, reason: "Stop", timeoutMs: 30 };
  const deadPid = 2_147_483_647;
  assert.equal(ownerExited(deadPid), true);
  const dead = await remote.turnControl.requestAbort({ ...args, ownerPid: deadPid });
  assert.equal(dead.status, "owner_dead");
  assert.equal(dead.message, "Owning bridge process is no longer running");
  assert.deepEqual(await fs.readdir(dir), []);
  await remote.store.mutateJobs(jobs => jobs.push({ ...args, status: "running", ownerPid: deadPid }));
  await assert.rejects(remote.abort("job"), /owner_dead.*no longer running/);
  const timedOut = await remote.turnControl.requestAbort(args);
  assert.equal(timedOut.status, "owner_unreachable");
  assert.deepEqual(await fs.readdir(remote.turnControl.dir), []);
  const signal = { jobId: "job", whipCount: 1, status: "completed", driver: "exec", finishedAt: now(), error: null };
  await fs.writeFile(signalFile(dir, "job", 1), "\uFEFF" + JSON.stringify(signal), "utf8");
  assert.equal((await remote.turnControl.requestAbort(args)).status, "already_finished");
  assert.deepEqual(await readJSON(signalFile(dir, "job", 1)), signal);
});

test("an abort received after the commit and before scheduling prevents driver execution", { timeout: 5000 }, async t => {
  const { manager } = await fixture(t);
  let release, committed, received;
  const gate = new Promise(resolve => { release = resolve; });
  const persisted = new Promise(resolve => { committed = resolve; });
  const handled = new Promise(resolve => { received = resolve; });
  let execCalls = 0;
  const owner = manager("owner", { exec: async () => { execCalls++; return "unexpected"; } });
  const remote = manager("remote");
  const mutate = owner.store.mutateJobs.bind(owner.store);
  owner.store.mutateJobs = async update => {
    const result = await mutate(update);
    if (result?.status === "running") { committed(result); await gate; }
    return result;
  };
  const entryFor = owner.entryFor.bind(owner);
  owner.entryFor = (job, reason) => {
    const waiting = entryFor(job, reason);
    received(owner.live.has(job.jobId));
    return waiting;
  };
  owner.startTurnControl();
  const dispatch = owner.dispatch({ engine: "exec", prompt: "Run" });
  try {
    const job = await persisted;
    const abort = remote.abort(job.jobId);
    assert.equal(await Promise.race([handled, abort.then(() => assert.fail("Abort returned before the owner received it"))]), false);
    release();
    assert.equal((await abort).status, "aborted");
    assert.equal((await dispatch).status, "aborted");
    assert.equal(execCalls, 0);
  } finally { release(); }
});

test("a request returns pending while the owning turn is still preparing", async t => {
  const { manager } = await fixture(t);
  let release, observed;
  const gate = new Promise(resolve => { release = resolve; });
  const prepared = new Promise(resolve => { observed = resolve; });
  t.after(release);
  let execCalls = 0;
  const owner = manager("owner", {
    workOrders: { async syncFromJob(job) { if (job.status === "running") { observed(job); await gate; } } },
    exec: async () => { execCalls++; return "unexpected"; },
  });
  const remote = manager("remote");
  const dispatch = owner.dispatch({ engine: "exec", prompt: "Run", work_order_id: "WO-001", wait_seconds: 0 });
  try {
    const reserved = await prepared;
    const update = await remote.abort(reserved.jobId);
    assert.equal(update.status, "running");
    assert.ok(owner.live.get(reserved.jobId).controller.signal.aborted);
    const done = owner.live.get(reserved.jobId).done;
    release();
    await dispatch;
    await done;
    assert.equal((await owner.store.jobs())[0].status, "aborted");
    assert.equal(execCalls, 0);
  } finally { release(); }
});

test("a previous round finishing its finalizer cannot remove the current live round", async t => {
  const { manager } = await fixture(t);
  let notifyOldFinished, releaseOld;
  const oldFinished = new Promise(resolve => { notifyOldFinished = resolve; });
  const oldGate = new Promise(resolve => { releaseOld = resolve; });
  t.after(releaseOld);
  const owner = manager("owner", {
    workOrders: { async syncFromJob(job) {
      if (job.status === "completed" && job.whipCount === 0) { notifyOldFinished(); await oldGate; }
    } },
    exec: async (job, prompt, ctx) => {
      if (job.whipCount) return waitForAbort(job, prompt, ctx);
      await ctx.onThread("resumable");
      return "first";
    },
  });
  const args = { engine: "exec", prompt: "Run", work_order_id: "WO-001", session_id: "s", wait_seconds: 0 };
  try {
    const job = await owner.dispatch(args);
    await oldFinished;
    const oldEntry = owner.live.get(job.jobId);
    const second = await owner.whip({ ...args, job_id: job.jobId });
    const nextEntry = owner.live.get(job.jobId);
    assert.equal(second.ownerInstanceId, owner.ownerInstanceId);
    assert.equal(nextEntry.whipCount, 1);
    releaseOld();
    await oldEntry.done;
    assert.equal(owner.live.get(job.jobId), nextEntry);
    assert.equal((await owner.abort(job.jobId, "s")).status, "aborted");
  } finally { releaseOld(); }
});

test("dispose and engine stop release the watcher and polling timer", async t => {
  const { manager } = await fixture(t);
  let appStops = 0;
  const owner = manager("owner", { app: { stop() { appStops++; } } });
  const remote = manager("remote");
  owner.startTurnControl();
  const listener = owner.turnControl.listener;
  assert.equal(listener.timer.hasRef(), false);
  const ack = await remote.turnControl.requestAbort({ jobId: "absent", whipCount: 0, ownerInstanceId: "owner" });
  assert.equal(ack.status, "already_finished");
  const closed = listener.watcher && new Promise(resolve => listener.watcher.once("close", resolve));
  await owner.dispose();
  await closed;
  assert.equal(owner.turnControl.listener, undefined);
  assert.equal(appStops, 1);
  owner.startTurnControl();
  await owner.control("stop");
  assert.equal(owner.turnControl.listener, undefined);
  assert.equal(appStops, 2);
});
