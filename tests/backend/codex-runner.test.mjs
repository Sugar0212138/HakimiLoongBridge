import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import {spawn} from "node:child_process";
import {once} from "node:events";
import { probe } from "../../src/backend/capabilities.mjs";
import { ownerExited } from "../../src/backend/storage.mjs";
import {
  buildCodexExecArgs,
  resolveModelAlias,
  runCodexExec,
  validateResumeSessionId,
} from "../../src/backend/codex-runner.mjs";

const fakeCodexPath = fileURLToPath(new URL("../fixtures/fake-codex.mjs", import.meta.url));

test("early thread.started survives the asynchronous ownership write before stdin",async t=>{
  const dir=await makeTempDir(t);
  const flags=Object.fromEntries(["--sandbox","--json","--config","--cd","-o"].map(f=>["exec "+f,true]));
  const result=await runCodexExec({jobId:"early",cwd:dir,sandbox:"read-only"},"test",{
    dir,cap:{found:true,flags},timeoutMs:10000,
    launch:()=>spawn(process.execPath,["-e",`
      console.log(JSON.stringify({type:"thread.started",thread_id:"early-thread"}));
      process.stdin.on("data",()=>{}).on("end",()=>console.log(JSON.stringify({type:"turn.completed"})));
    `],{cwd:dir,windowsHide:true}),
    onSpawn:async(_pid,child)=>{await once(child.stdout,"data");await delay(10);},
  });
  assert.equal(result.threadId,"early-thread");
});

async function makeTempDir(t, prefix = "runner-test-") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test("model alias resolution and resume session validation reject flag injection and --last", () => {
  assert.equal(resolveModelAlias(""), "");
  assert.equal(resolveModelAlias("default"), "");
  assert.equal(resolveModelAlias("mini"), "gpt-5.1-codex-mini");
  assert.equal(resolveModelAlias("gpt-5.4"), "gpt-5.4");
  assert.throws(() => resolveModelAlias("--evil"), /leading dash/);
  assert.throws(() => resolveModelAlias("bad model name"), /Invalid model/);

  assert.equal(validateResumeSessionId(undefined), undefined);
  assert.equal(validateResumeSessionId("thr_abc-123.4"), "thr_abc-123.4");
  assert.throws(() => validateResumeSessionId("--last"), /forbidden/);
  assert.throws(() => validateResumeSessionId("last"), /forbidden/);
  assert.throws(() => validateResumeSessionId("-r"), /forbidden/);
  assert.throws(() => validateResumeSessionId("../escape"), /Invalid Codex resume/);
});

test("Codex resume keeps read-only scope on exec when the installed resume command lacks --cd and --sandbox", () => {
  const flags = Object.fromEntries(["exec --sandbox","exec --cd","exec resume --json","exec resume -o","exec resume --config"].map(x => [x,true]));
  const job = {resumeSessionId:"thread-123",cwd:"project with spaces",sandbox:"read-only"};
  const args = buildCodexExecArgs(job, {found:true, flags}, "out");
  assert.deepEqual(args.slice(0,6), ["exec","--sandbox","read-only","--cd",job.cwd,"resume"]);
  assert.deepEqual(args.slice(-3), ["--","thread-123","-"]);
  assert.ok(args.includes('approval_policy="never"'));
  for (const flag of Object.keys(flags)) {
    assert.throws(() => buildCodexExecArgs(job, {found:true, flags:{...flags,[flag]:false}}, "out"), /cannot enforce/);
  }
});

test("web resume rejects a missing or different thread.started even on a successful CLI exit", async t => {
  const dir = await makeTempDir(t);
  const cap = await probe("codex", {env:{...process.env,CODEX_BINARY_PATH:fakeCodexPath}});
  for (const unexpected of ["", "wrong-thread"]) {
    let seen = false;
    const lines = [...(unexpected ? [{type:"thread.started",thread_id:unexpected}] : []), {type:"turn.completed"}]
      .map(row=>JSON.stringify(row)).join("\n");
    await assert.rejects(runCodexExec({
      source:"gemini-web", jobId:"test-resume", cwd:dir, sandbox:"read-only", resumeSessionId:"original-thread"
    }, "test", {dir, cap, onThread:()=>{seen=true;}, launch:()=>spawn(process.execPath,
      ["-e", "process.stdin.resume();console.log(" + JSON.stringify(lines) + ")"], {windowsHide:true})}), /对话 ID/);
    assert.equal(seen, false);
  }
});

test("runner spawns fake Codex via argv array, streams stdin + segmented logs, supports Chinese & resume", async (t) => {
  const dir = await makeTempDir(t);
  const workDir = path.join(dir, "proj");
  await fs.mkdir(workDir, { recursive: true });
  const counterFile = path.join(dir, "invocations.jsonl");

  const baseEnv = {
    ...process.env,
    CODEX_BINARY_PATH: fakeCodexPath,
    FAKE_CODEX_THREAD_ID: "sess-alpha-01",
    FAKE_CODEX_CHUNKS: "3",
    FAKE_CODEX_RUN_TEST_CMD: "npm test",
    FAKE_CODEX_COUNTER_FILE: counterFile,
    FAKE_CODEX_RESPONSE: "中文回执：已完成检查 model={{MODEL}} prompt={{PROMPT}}",
  };
  delete baseEnv.AGY_CODEX_HOP;
  delete baseEnv.AGY_CODEX_CALLER;

  const cap = await probe("codex", { env: baseEnv, refresh: true });
  assert.equal(cap.found, true);
  assert.equal(cap.flags["exec --json"], true);
  assert.equal(cap.flags["exec resume --json"], true);

  const events = [];
  const logFile = path.join(dir, "logs", "job1.w0.ndjson");
  const prompt = '检查项目状态 " & echo %PATH% | !shell! 中文指令';
  const result = await runCodexExec(
    {
      jobId: "job1",
      whipCount: 0,
      cwd: workDir,
      sandbox: "read-only",
      model: "mini",
      reasoningEffort: "medium",
    },
    prompt,
    {
      dir,
      cap,
      env: baseEnv,
      logFile,
      signal: new AbortController().signal,
      onEvent: (kind, text) => events.push({ kind, text }),
    }
  );

  assert.equal(result.exitCode, 0);
  assert.equal(result.codexInputTokens, 120);
  assert.equal(result.threadId, "sess-alpha-01");
  assert.match(result.response, /中文回执：已完成检查/);
  assert.match(result.response, /model=gpt-5\.1-codex-mini/);
  assert.match(result.response, /!shell!/);
  assert.ok(result.executedTests.includes("npm test"));
  assert.ok(events.length >= 3);
  const logLines = (await fs.readFile(logFile, "utf8")).trim().split(/\r?\n/);
  assert.ok(logLines.length >= 5);

  // Resume with explicit session ID
  const resumed = await runCodexExec(
    {
      jobId: "job1",
      whipCount: 1,
      cwd: workDir,
      sandbox: "read-only",
      model: "",
      reasoningEffort: "high",
      resumeSessionId: "sess-alpha-01",
    },
    "继续核对",
    {
      dir,
      cap,
      env: { ...baseEnv, FAKE_CODEX_RESPONSE: "续接成功 thread={{THREAD_ID}}" },
      signal: new AbortController().signal,
    }
  );
  assert.equal(resumed.threadId, "sess-alpha-01");
  assert.equal(resumed.response, "续接成功 thread=sess-alpha-01");

  const invocations = (await fs.readFile(counterFile, "utf8")).trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.equal(invocations.length, 2);
  assert.equal(invocations[0].isResume, false);
  assert.equal(invocations[0].model, "gpt-5.1-codex-mini");
  assert.equal(invocations[1].isResume, true);
  assert.equal(invocations[1].resumeThreadId, "sess-alpha-01");

  // Confirm argv structure never puts prompt in argv
  const args = buildCodexExecArgs(
    { jobId: "j", cwd: workDir, sandbox: "read-only", model: "mini", reasoningEffort: "high" },
    cap,
    path.join(dir, "out.txt"),
    { env: baseEnv }
  );
  assert.equal(args.at(-1), "-");
  assert.ok(!args.includes(prompt));
});

test("runner reports non-zero exit code, enforces timeout, and stops descendants on cancel", async (t) => {
  const dir = await makeTempDir(t);
  const envBase = { ...process.env, CODEX_BINARY_PATH: fakeCodexPath };
  delete envBase.AGY_CODEX_HOP;
  delete envBase.AGY_CODEX_CALLER;

  const cap = await probe("codex", { env: envBase, refresh: true });

  // 1) Non-zero exit code
  await assert.rejects(
    runCodexExec(
      { jobId: "fail1", cwd: dir, sandbox: "read-only", model: "", reasoningEffort: "high" },
      "trigger fail",
      {
        dir,
        cap,
        env: { ...envBase, FAKE_CODEX_EXIT_CODE: "7" },
        signal: new AbortController().signal,
      }
    ),
    (err) => err.exitCode === 7 && /forced failure/i.test(err.message)
  );

  // 2) Timeout kills hanging fake process
  await assert.rejects(
    runCodexExec(
      { jobId: "to1", cwd: dir, sandbox: "read-only", model: "", reasoningEffort: "high" },
      "hang",
      {
        dir,
        cap,
        timeoutMs: 350,
        env: { ...envBase, FAKE_CODEX_HANG_MS: "20000" },
        signal: new AbortController().signal,
      }
    ),
    (err) => err.timedOut === true && err.cancelConfirmed === true
  );

  // 3) Cancel kills parent + spawned descendant child process tree
  const childPidFile = path.join(dir, "child.pid");
  const controller = new AbortController();
  const runPromise = runCodexExec(
    { jobId: "cancel1", cwd: dir, sandbox: "read-only", model: "", reasoningEffort: "high" },
    "hang with child",
    {
      dir,
      cap,
      env: {
        ...envBase,
        FAKE_CODEX_HANG_MS: "30000",
        FAKE_CODEX_SPAWN_CHILD: "1",
        FAKE_CODEX_CHILD_PID_FILE: childPidFile,
      },
      signal: controller.signal,
    }
  );

  // Wait until descendant PID file is written
  let descendantPid = null;
  for (let i = 0; i < 60; i++) {
    try {
      const txt = (await fs.readFile(childPidFile, "utf8")).trim();
      if (/^\d+$/.test(txt)) {
        descendantPid = Number(txt);
        break;
      }
    } catch {}
    await delay(50);
  }
  assert.ok(descendantPid > 0, "Expected fake codex to spawn a descendant child process");

  controller.abort(new Error("User cancelled"));
  await assert.rejects(runPromise, (err) => err.cancelled === true && err.cancelConfirmed === true);

  // Give OS a tiny moment and verify descendant process is also dead
  await delay(150);
  assert.equal(ownerExited(descendantPid), true, `Descendant PID ${descendantPid} must be terminated with tree`);
});
