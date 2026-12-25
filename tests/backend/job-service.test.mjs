import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { JobService } from "../../src/backend/job-service.mjs";
import { startJobDaemon, DaemonClient } from "../../src/backend/job-daemon.mjs";
import { ProjectRegistry } from "../../src/backend/project-registry.mjs";
import { WorkspaceLockStore } from "../../src/backend/workspace-lock.mjs";
import { redactText } from "../../src/backend/redactor.mjs";

const fakeCodexPath = fileURLToPath(new URL("../fixtures/fake-codex.mjs", import.meta.url));

async function setupEnv(t, extraEnv = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "job-service-test-"));
  const projDir = path.join(dir, "bridge-smoke");
  await fs.mkdir(projDir, { recursive: true });
  await fs.writeFile(path.join(projDir, "SMOKE.md"), "BRIDGE_SMOKE_MARKER_42\nSynthetic read-only file.\n", "utf8");
  const counterFile = path.join(dir, "codex-invocations.jsonl");

  const disposables = [];
  t.after(async () => {
    for (const fn of disposables.reverse()) {
      await fn();
    }
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const env = {
    ...process.env,
    CODEX_BINARY_PATH: fakeCodexPath,
    FAKE_CODEX_COUNTER_FILE: counterFile,
    FAKE_CODEX_READ_FILE: "SMOKE.md",
    ...extraEnv,
  };
  delete env.AGY_CODEX_HOP;
  delete env.AGY_CODEX_CALLER;

  const projects = new ProjectRegistry(dir);
  await projects.register({
    id: "bridge-smoke",
    rootDir: projDir,
    description: "Synthetic smoke project",
    allowedSandboxes: ["read-only"],
    allowedCallers: ["*"],
    markerFile: "SMOKE.md",
    expectedMarkerText: "BRIDGE_SMOKE_MARKER_42",
  });

  return { dir, projDir, counterFile, env, projects, onCleanup: (fn) => disposables.push(fn) };
}

test("non-blocking submit, idempotent dedup, parameter conflict rejection, and single execution count", async (t) => {
  const { dir, counterFile, env, onCleanup } = await setupEnv(t, {
    FAKE_CODEX_DELAY_MS: "400",
    FAKE_CODEX_THREAD_ID: "thr-dedup-01",
    FAKE_CODEX_RUN_TEST_CMD: "node --test",
  });

  const svc = new JobService(dir, { env, checkGitChanges: false });
  onCleanup(() => svc.dispose({ abortActive: true }));

  const t0 = Date.now();
  const sub1 = await svc.submitTask({
    source: "gemini-web",
    callerId: "web-alice",
    principal: { id: "web-alice", allowedProjects: ["bridge-smoke"] },
    project_id: "bridge-smoke",
    request_id: "req-001",
    goal: "Read SMOKE.md and return the marker",
    constraints: ["Read-only"],
    acceptance_criteria: ["Return BRIDGE_SMOKE_MARKER_42"],
  });
  const submitElapsed = Date.now() - t0;

  assert.equal(sub1.deduplicated, false);
  assert.equal(sub1.job.status, "queued");
  assert.ok(submitElapsed < 350, `Expected non-blocking submit, took ${submitElapsed}ms`);

  // Immediate duplicate request with identical parameters returns SAME jobId without spawning again
  const sub2 = await svc.submitTask({
    source: "gemini-web",
    callerId: "web-alice",
    principal: { id: "web-alice", allowedProjects: ["bridge-smoke"] },
    project_id: "bridge-smoke",
    request_id: "req-001",
    goal: "Read SMOKE.md and return the marker",
    constraints: ["Read-only"],
    acceptance_criteria: ["Return BRIDGE_SMOKE_MARKER_42"],
  });
  assert.equal(sub2.deduplicated, true);
  assert.equal(sub2.job.jobId, sub1.job.jobId);

  // Same request_id with DIFFERENT parameters MUST be rejected
  await assert.rejects(
    svc.submitTask({
      source: "gemini-web",
      callerId: "web-alice",
      principal: { id: "web-alice", allowedProjects: ["bridge-smoke"] },
      project_id: "bridge-smoke",
      request_id: "req-001",
      goal: "Modified goal with same request_id",
      constraints: ["Read-only"],
      acceptance_criteria: ["Return something else"],
    }),
    (err) => err.code === "REQUEST_ID_CONFLICT"
  );

  // Unfinished task result must NOT fabricate a final result
  const interim = await svc.getTaskResultForRemote(sub1.job.jobId, {
    id: "web-alice",
    allowedProjects: ["bridge-smoke"],
  });
  assert.equal(interim.completed, false);
  assert.equal(interim.summary, null);

  // Wait for background completion
  const done = await svc.waitForJob(sub1.job.jobId, 8000);
  assert.equal(done.status, "succeeded");
  assert.equal(done.exitCode, 0);
  assert.equal(done.executionCount, 1);
  assert.equal(done.codexSessionId, "thr-dedup-01");
  assert.match(done.sanitizedSummary, /BRIDGE_SMOKE_MARKER_42/);

  const invocations = (await fs.readFile(counterFile, "utf8")).trim().split(/\r?\n/);
  assert.equal(invocations.length, 1, "Codex must have spawned exactly once");
});

test("startup recovery marks unverified in-flight jobs interrupted without auto-replay and keeps historical receipts", async (t) => {
  const { dir, env, counterFile, onCleanup } = await setupEnv(t, { FAKE_CODEX_THREAD_ID: "thr-hist-01" });

  // 1) Complete one historical job
  const svc1 = new JobService(dir, { env, checkGitChanges: false });
  const completedSub = await svc1.submitTask({
    source: "gemini-web",
    callerId: "web-alice",
    principal: { id: "web-alice", allowedProjects: ["bridge-smoke"] },
    project_id: "bridge-smoke",
    request_id: "req-hist",
    goal: "Historical check",
  });
  const histDone = await svc1.waitForJob(completedSub.job.jobId, 5000);
  assert.equal(histDone.status, "succeeded");

  await svc1.dispose({ abortActive: false });

  // 2) Seed an in-flight running job owned by a dead process + a queued job from dead process
  const dead = spawnSync(process.execPath, ["-e", ""], { stdio: "ignore", windowsHide: true });
  await svc1.mutateJobs((jobs) => {
    jobs.unshift(
      {
        ...histDone,
        jobId: "job_inflight_dead",
        requestId: "req-inflight",
        dedupKey: "bridge-smoke::web-alice::req-inflight",
        status: "running",
        workerPid: dead.pid,
        workerInstanceId: "dead-instance",
        finishedAt: undefined,
        exitCode: undefined,
        executionCount: 1,
      },
      {
        ...histDone,
        jobId: "job_queued_dead",
        requestId: "req-queued",
        dedupKey: "bridge-smoke::web-alice::req-queued",
        status: "queued",
        workerPid: dead.pid,
        workerInstanceId: "dead-instance",
        startedAt: undefined,
        finishedAt: undefined,
        exitCode: undefined,
        executionCount: 0,
      }
    );
  });

  // 3) Restart fresh JobService and run startup recovery
  const svc2 = new JobService(dir, { env, checkGitChanges: false });
  onCleanup(() => svc2.dispose({ abortActive: true }));
  const recovered = await svc2.recoverOnStartup();
  assert.deepEqual(recovered.sort(), ["job_inflight_dead", "job_queued_dead"]);

  const inflight = await svc2.getJob("job_inflight_dead");
  const queued = await svc2.getJob("job_queued_dead");
  const historical = await svc2.getJob(completedSub.job.jobId);
  assert.equal(inflight.status, "interrupted");
  assert.equal(inflight.needsHumanAction, true);
  assert.equal(inflight.executionCount, 1);
  assert.equal(queued.status, "interrupted");
  assert.equal(queued.executionCount, 0);
  assert.equal(historical.status, "succeeded");

  // Pump queue to prove neither interrupted job is auto-replayed
  await svc2.pumpQueue();
  await delay(150);
  const invocations = (await fs.readFile(counterFile, "utf8")).trim().split(/\r?\n/);
  assert.equal(invocations.length, 1, "Interrupted jobs must NEVER auto-replay on restart");
});

test("resume validates project, caller/controller, forbids --last, and supports explicit local handoff without spawning Codex", async (t) => {
  const { dir, env, counterFile, projects, onCleanup, projDir } = await setupEnv(t, { FAKE_CODEX_THREAD_ID: "thr-resume-99" });
  env.CODEX_HOME = path.join(dir, "codex-home");
  const day = path.join(env.CODEX_HOME, "sessions", "2026", "12", "12");
  await fs.mkdir(day, {recursive:true});
  await fs.writeFile(path.join(day, "thr-resume-99.jsonl"), JSON.stringify({
    type:"session_meta", payload:{id:"thr-resume-99", cwd:projDir}
  }) + "\n");

  // Register a second project
  const proj2 = path.join(dir, "other-proj");
  await fs.mkdir(proj2, { recursive: true });
  await projects.register({ id: "other-proj", rootDir: proj2, allowedSandboxes: ["read-only"] });

  const svc = new JobService(dir, { env, checkGitChanges: false });
  onCleanup(() => svc.dispose({ abortActive: true }));

  const first = await svc.submitTask({
    source: "gemini-web",
    callerId: "web-alice",
    principal: { id: "web-alice", allowedProjects: ["bridge-smoke", "other-proj"] },
    project_id: "bridge-smoke",
    request_id: "r1",
    goal: "Initial inspection",
  });
  await svc.waitForJob(first.job.jobId, 5000);

  // 1) --last forbidden
  await assert.rejects(
    svc.submitTask({
      source: "gemini-web",
      callerId: "web-alice",
      principal: { id: "web-alice", allowedProjects: ["bridge-smoke"] },
      project_id: "bridge-smoke",
      request_id: "r-last",
      goal: "Try --last",
      resume_session_id: "--last",
    }),
    /forbidden/i
  );

  // 2) Wrong project rejected
  await assert.rejects(
    svc.submitTask({
      source: "gemini-web",
      callerId: "web-alice",
      principal: { id: "web-alice", allowedProjects: ["bridge-smoke", "other-proj"] },
      project_id: "other-proj",
      request_id: "r-wrong-proj",
      goal: "Cross-project resume attempt",
      resume_session_id: "thr-resume-99",
    }),
    /does not belong to project/i
  );

  // 3) Another caller rejected (even on same project)
  await assert.rejects(
    svc.submitTask({
      source: "gemini-web",
      callerId: "web-bob",
      principal: { id: "web-bob", allowedProjects: ["bridge-smoke"] },
      project_id: "bridge-smoke",
      request_id: "r-bob",
      goal: "Hijack alice thread",
      resume_session_id: "thr-resume-99",
    }),
    /not the authorized controller/i
  );

  // 4) Authorized caller on same project resumes cleanly
  const resumed = await svc.submitTask({
    source: "gemini-web",
    callerId: "web-alice",
    principal: { id: "web-alice", allowedProjects: ["bridge-smoke"] },
    project_id: "bridge-smoke",
    request_id: "r2",
    goal: "Follow-up inspection",
    resume_session_id: "thr-resume-99",
  });
  const done2 = await svc.waitForJob(resumed.job.jobId, 5000);
  assert.equal(done2.status, "succeeded");
  assert.equal(done2.codexSessionId, "thr-resume-99");

  // 5) AGY can read the job, sees canTakeOver=false, cannot cancel/modify, until explicit local handoff
  const agyViewBefore = await svc.getJobForAgy(done2.jobId);
  assert.equal(agyViewBefore.controller, "gemini-web");
  assert.equal(agyViewBefore.canTakeOver, false);
  assert.match(agyViewBefore.takeoverNote, /查得到，但不能接管/);

  await assert.rejects(
    svc.cancelJob(done2.jobId, { actorController: "agy" }),
    /查得到，但不能接管/
  );

  const countBeforeHandoff = (await fs.readFile(counterFile, "utf8")).trim().split(/\r?\n/).length;
  assert.equal(countBeforeHandoff, 2);

  // Explicit local handoff requires confirmedBy and spawns ZERO Codex processes
  await assert.rejects(
    svc.handoffController({ jobId: done2.jobId, toController: "agy", confirmedBy: "" }),
    /confirmedBy/
  );
  const handoff = await svc.handoffController({
    jobId: done2.jobId,
    toController: "agy",
    confirmedBy: "local-user",
    reason: "Taking over in AGY",
  });
  assert.equal(handoff.changed, true);
  assert.equal(handoff.job.controller, "agy");
  assert.equal(handoff.job.handoffHistory.length, 1);

  const agyViewAfter = await svc.getJobForAgy(done2.jobId);
  assert.equal(agyViewAfter.canTakeOver, true);
  const countAfterHandoff = (await fs.readFile(counterFile, "utf8")).trim().split(/\r?\n/).length;
  assert.equal(countAfterHandoff, 2, "Handoff must not spawn Codex");
});

test("a disabled Codex adapter drains accepted work, preserves retries and refuses new dispatches", async t=>{
  const {dir,env,onCleanup}=await setupEnv(t);
  const {createDesktopPlugins}=await import("../../src/desktop/desktop-plugins.mjs");
  const plugins=createDesktopPlugins(dir);
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  let calls=0;
  const svc=new JobService(dir,{env,checkGitChanges:false,runner:async()=>{
    calls++;started.resolve();await release.promise;
    return {response:"finished",threadId:"one"};
  }});
  onCleanup(async()=>{release.resolve();await svc.dispose({abortActive:true});await plugins.close();});
  const input={source:"gemini-web",callerId:"web-alice",principal:{id:"web-alice",allowedProjects:["bridge-smoke"]},
    project_id:"bridge-smoke",request_id:"request-a",goal:"Read marker"};
  const {job}=await svc.submitTask(input);
  assert.equal(job.adapterVersion,"1.0.0");
  await started.promise;
  const view=await plugins.manage({op:"set",id:"bridge.codex",enabled:false,expected:0,details:true});
  assert.equal(view.items.find(i=>i.id==="bridge.codex").serviceJobs,1);
  assert.ok(!JSON.stringify(view).includes(job.jobId));
  assert.equal((await svc.submitTask(input)).job.jobId,job.jobId);
  await assert.rejects(svc.submitTask({...input,goal:"different"}),{code:"REQUEST_ID_CONFLICT"});
  await assert.rejects(svc.submitTask({...input,request_id:"request-b"}),{code:"PLUGIN_OFF"});
  release.resolve();
  assert.equal((await svc.waitForJob(job.jobId,5000)).status,"succeeded");
  assert.equal((await svc.submitTask(input)).job.jobId,job.jobId);
  assert.equal(calls,1);
});

test("a missing version holds the original receipt before claiming a queued job", async t=>{
  const {dir,env,onCleanup}=await setupEnv(t);
  let calls=0;
  const svc=new JobService(dir,{env,checkGitChanges:false,autoStart:false,runner:async()=>{calls++;return {};}});
  onCleanup(()=>svc.dispose({abortActive:true}));
  const input={source:"gemini-web",callerId:"web-alice",principal:{id:"web-alice",allowedProjects:["bridge-smoke"]},
    project_id:"bridge-smoke",request_id:"request-v",goal:"Read marker"};
  const {job}=await svc.submitTask(input);
  await svc.mutateJobs(jobs=>{jobs[0].adapterVersion="0.1.0";});
  await svc.pumpQueue();
  const receipt=await svc.getJob(job.jobId);
  assert.equal(receipt.status,"interrupted");
  assert.equal(receipt.needsHumanAction,true);
  assert.match(receipt.humanActionReason,/版本不可用/);
  assert.equal((await svc.submitTask(input)).job.jobId,job.jobId);
  assert.equal(calls,0);
});

test("unconfirmed cancel retains workspace write lock and refuses false cancelled status", async (t) => {
  const { dir, projDir, env, onCleanup } = await setupEnv(t);
  const locks = new WorkspaceLockStore(dir);
  let releaseRunner;
  const svc = new JobService(dir, {
    env,
    workspaceLocks: locks,
    checkGitChanges: false,
    runner: async (_job, _prompt, ctx) => {
      ctx.onSpawn?.(process.pid);
      await new Promise((resolve) => {
        releaseRunner = resolve;
        ctx.signal.addEventListener("abort", resolve, { once: true });
      });
      const err = new Error("Process refused termination");
      err.cancelled = true;
      err.cancelConfirmed = false;
      err.childPid = process.pid;
      throw err;
    },
  });
  onCleanup(async () => {
    releaseRunner?.();
    await svc.dispose({ abortActive: true });
    await locks.release({ force: true });
  });

  const sub = await svc.submitTask({
    source: "agy",
    callerId: "agy-local",
    cwd: projDir,
    sandbox: "workspace-write",
    goal: "Writable task with unconfirmed cancel",
  });

  // Wait until job starts running and acquires lock
  for (let i = 0; i < 40; i++) {
    const cur = await svc.getJob(sub.job.jobId);
    if (cur?.status === "running") break;
    await delay(25);
  }
  assert.ok(await locks.findConflict(projDir), "Expected workspace write lock to be held");

  const cancelRes = await svc.cancelJob(sub.job.jobId, { actorController: "agy", reason: "stop now" });
  assert.equal(cancelRes.cancelConfirmed, false);
  assert.equal(cancelRes.job.status, "running", "Must NOT falsely report cancelled");
  assert.equal(cancelRes.job.needsHumanAction, true);

  // Lock MUST still be held after unconfirmed cancel!
  const remainingLock = await locks.findConflict(projDir);
  assert.ok(remainingLock, "Workspace write lock must remain held after unconfirmed cancellation");
  assert.equal(remainingLock.cancelUnconfirmed, true);

  // Concurrent write attempt from another entry must be blocked!
  await assert.rejects(
    locks.acquire({ workspaceDir: projDir, jobId: "second-writer", controller: "agy" }),
    (err) => err.code === "WORKSPACE_LOCKED"
  );
});

test("standalone job daemon serves local loopback IPC, persists secrets safely, and redacts sensitive output", async (t) => {
  const secretToken = "brg_super_secret_token_1234567890";
  const { dir, env, onCleanup } = await setupEnv(t, {
    FAKE_CODEX_LEAK_SECRET: secretToken,
    FAKE_CODEX_THREAD_ID: "thr-daemon-01",
  });

  const daemon = await startJobDaemon({
    dataDir: dir,
    env,
    checkGitChanges: false,
    getSecrets: () => [secretToken],
  });
  onCleanup(() => daemon.close({ abortActive: true }));

  const client = await DaemonClient.connect(dir);
  assert.ok(client, "DaemonClient should connect to running local daemon");
  const health = await client.health();
  assert.equal(health.ok, true);
  assert.equal(health.pid, process.pid);

  const submitted = await client.submitJob({
    source: "agy",
    callerId: "agy-local",
    project_id: "bridge-smoke",
    request_id: "daemon-req-1",
    goal: "Check smoke file via daemon",
    waitMs: 5000,
  });
  assert.equal(submitted.job.status, "succeeded");
  assert.equal(submitted.agyJob.executionCount, 1);

  const webResult = await daemon.jobService.getTaskResultForRemote(submitted.job.jobId, {
    id: "web-alice",
    allowedProjects: ["bridge-smoke"],
  });
  assert.equal(webResult.completed, true);
  assert.equal(webResult.controller, "agy");
  assert.equal(webResult.can_take_over, false);
  assert.ok(!webResult.summary.includes(secretToken), "Secret token must be redacted from remote summary");
  assert.ok(!webResult.summary.includes("topsecretpass"), "Credentialed URL password must be redacted");
  assert.ok(!webResult.summary.includes(dir), "Local temp/private directory path must not leak raw");

  // Direct redactor sanity check
  const clean = redactText("Bearer sk-proj-1234567890abcdefghij https://u:p@host/x C:\\Users\\Alice\\secret.txt");
  assert.ok(!clean.includes("sk-proj-"));
  assert.ok(!clean.includes("u:p@"));
  assert.ok(!clean.includes("Alice"));
});
