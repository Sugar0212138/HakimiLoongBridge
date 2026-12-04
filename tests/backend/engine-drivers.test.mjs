import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { AppServer } from "../../src/backend/engine-appserver.mjs";
import { execArgs, runExec } from "../../src/backend/engine-exec.mjs";

function child() {
  return Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
}
const job = { jobId: "unit", cwd: process.cwd(), whipCount: 2, model: "", reasoningEffort: "high", sandbox: "read-only" };
const cap = { found: true, flags: Object.fromEntries(["--sandbox","--cd","--config","-o","--json"].map(f => ["exec " + f, true])) };
test("exec sends opaque prompt via stdin, closes it, reads round-specific output, and tracks thread id", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "exec-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const prompt = 'line 1\n" & echo %PATH% | !value!';
  let thread, argv, input;
  const launch = async (_cap, args) => {
    argv = args;
    const p = child();
    p.stdin.on("data", chunk => { input = (input || "") + chunk; });
    p.stdin.on("finish", async () => {
      const file = args[args.indexOf("-o") + 1];
      await fs.writeFile(file, "verified output");
      p.stdout.end('{"type":"thread.started","thread_id":"t1"}\n{"type":"turn.completed"}\n');
      p.stderr.end("unrelated diagnostics"); p.emit("close", 0);
    }); return p;
  };
  const response = await runExec(job, prompt, { cap, dir, platform: "win32", env: {}, launch,
    signal: new AbortController().signal, onThread: async id => { thread = id; }, onEvent() {} });
  assert.equal(response, "verified output"); assert.equal(thread, "t1"); assert.equal(input, prompt);
  assert.equal(argv.at(-1), "-"); assert.ok(!argv.includes(prompt)); assert.ok(!argv.includes("--model"));
  assert.ok(argv.includes('windows.sandbox="unelevated"')); assert.match(argv[argv.indexOf("-o")+1], /unit\.w2\.last\.txt$/);
  assert.throws(() => execArgs({ ...job, threadId: "t1" }, cap, "out"), /cannot enforce/);
  const resumeCap = { found: true, flags: Object.fromEntries(Object.keys(cap.flags).map(f => [f.replace("exec ", "exec resume "), true])) };
  const resume = execArgs({ ...job, threadId: "t1" }, resumeCap, "other", { platform: "win32", env: { CODEX_WINDOWS_SANDBOX: "elevated" } });
  assert.deepEqual(resume.slice(0,2), ["exec","resume"]); assert.deepEqual(resume.slice(-2), ["t1","-"]);
  assert.ok(resume.includes('windows.sandbox="elevated"'));
});
for (const [code, lines] of [[1, '{"type":"turn.completed"}'],[0, '{"type":"thread.started","thread_id":"t"}']]) {
  test("exec rejects exit " + code + " with " + lines, async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "exec-fail-")); t.after(() => fs.rm(dir, { recursive: true, force: true }));
    await assert.rejects(runExec(job, "p", { dir, cap, signal: new AbortController().signal, onThread() {}, onEvent() {},
      launch: async () => { const p = child(); p.stdin.on("finish", () => { p.stdout.end(lines); p.emit("close", code); }); return p; } }), /Incomplete/);
  });
}
test("app-server routes early events and waits for the matching thread to unload", async () => {
  const calls = [], sent = [], submitted = [], events = [], p = child();
  let unsubscribed;
  const releaseRequested = new Promise(resolve => { unsubscribed = resolve; });
  const write = msg => p.stdout.write(JSON.stringify(msg) + "\n");
  const app = new AppServer({ launch: async (_cap, args) => {
    assert.deepEqual(args, ["app-server", "-c", "thread_unload_delay_secs=0", "--listen","stdio://"]);
    createInterface({ input: p.stdin }).on("line", line => {
      const msg = JSON.parse(line); calls.push(msg.method); sent.push(msg);
      p.stderr.write("not protocol JSON");
      if (msg.method === "initialized") return;
      let result = {};
      if (msg.method === "model/list") result.data = [{ id: "m", supportedReasoningEfforts: [{ reasoningEffort: "low" }] }];
      if (msg.method === "thread/resume") result.thread = { id: "local" };
      if (msg.method === "turn/start") {
        for (const threadId of ["other", "local"])
          write({ method: "item/started", params: { threadId, turnId: "a", item: { type: "commandExecution", command: "sample" } } });
        for (const [threadId, turnId, text] of [["other","a","wrong"],["local","b","wrong"],["local","a","correct"]])
          write({ method: "item/completed", params: { threadId, turnId, item: { type: "agentMessage", text } } });
        write({ method: "turn/completed", params: { threadId: "local", turn: { id: "a", status: "completed" } } });
        result.turn = { id: "a" };
      }
      if (msg.method === "thread/unsubscribe") {
        result.status = "unsubscribed";
        write({ method: "thread/closed", params: { threadId: "other" } });
        unsubscribed();
      }
      write({ id: msg.id, result });
    });
    return p;
  } });
  let returned = false;
  const result = app.run({ ...job, threadId: "local" }, "prompt", { cap: { flags: { "--config": true, "app-server": true,"app-server --listen": true,
    "app-server stdio://": true } }, platform: "win32", env: {}, signal: new AbortController().signal,
    onThread(id) { assert.equal(id,"local"); }, onEvent(...event) { events.push(event); }, onSubmitted(v) { submitted.push(v); } });
  result.then(() => { returned = true; });
  await releaseRequested;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(returned, false);
  write({ method: "thread/closed", params: { threadId: "local" } });
  assert.equal(await result, "correct"); assert.deepEqual(submitted, [true]);
  assert.deepEqual(calls, ["initialize","initialized","model/list","thread/resume","turn/start","thread/unsubscribe"]);
  assert.deepEqual(events.filter(([kind]) => kind === "cmd"), [["cmd", "Running: $ sample"]]);
  assert.deepEqual(app.models, [{ id: "m", displayName: "m", efforts: ["low"] }]);
  assert.equal(sent[3].params.config.windows.sandbox, "unelevated"); assert.equal(sent[3].params.approvalPolicy, "never");
  assert.equal(sent[3].params.sandbox, "read-only"); assert.equal("model" in sent[4].params, false);
  assert.equal(p.stdin.writableEnded, false); app.stop();
});
test("app-server sends turn/interrupt to the accepted turn on abort", async () => {
  const p = child(), controller = new AbortController(), methods = [];
  const app = new AppServer({ launch: async () => p });
  createInterface({ input: p.stdin }).on("line", line => {
    const msg = JSON.parse(line); methods.push(msg.method);
    if (msg.id === undefined) return;
    const results = { "thread/start": { thread: { id: "t" } }, "turn/start": { turn: { id: "r" } },
      "thread/unsubscribe": { status: "notLoaded" } };
    p.stdout.write(JSON.stringify({ id: msg.id, result: results[msg.method] || {} }) + "\n");
    if (msg.method === "turn/start") setImmediate(() => controller.abort());
    if (msg.method === "turn/interrupt") {
      assert.deepEqual(msg.params, { threadId: "t", turnId: "r" });
      p.stdout.write(JSON.stringify({ method: "turn/completed", params: { threadId: "t", turn: { id: "r", status: "interrupted" } } }) + "\n");
    }
  });
  await assert.rejects(app.run(job, "p", { cap: { flags: { "app-server": true } }, signal: controller.signal, onThread(){}, onSubmitted(){}, onEvent(){} }), /interrupted/);
  assert.ok(methods.includes("turn/interrupt")); app.stop();
});

