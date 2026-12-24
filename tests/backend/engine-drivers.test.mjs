import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { AppServer, extractSlashGoal } from "../../src/backend/engine-appserver.mjs";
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

test("app-server wires native thread/goal/set for /goal prompts and falls back cleanly when unsupported", async () => {
  assert.equal(extractSlashGoal("ordinary review prompt"), null);
  assert.deepEqual(
    extractSlashGoal("/goal Fix all LaTeX table overflows\n\n## Approved Work Order (WO-009)\n- Goal: Fix tables"),
    { action: "set", objective: "Fix all LaTeX table overflows" }
  );
  assert.deepEqual(extractSlashGoal("/goal clear"), { action: "clear" });

  // 1) Native thread/goal/set succeeds + thread/goal/updated status change surfaces as system event
  {
    const p = child(), sent = [], events = [];
    const write = msg => p.stdout.write(JSON.stringify(msg) + "\n");
    const app = new AppServer({ launch: async () => p });
    createInterface({ input: p.stdin }).on("line", line => {
      const msg = JSON.parse(line); sent.push(msg);
      if (msg.id === undefined) return;
      if (msg.method === "thread/start") return write({ id: msg.id, result: { thread: { id: "t-goal" } } });
      if (msg.method === "thread/goal/set") {
        assert.deepEqual(msg.params, { threadId: "t-goal", objective: "Fix all tables", status: "active", origin: "user" });
        return write({ id: msg.id, result: { goal: { threadId: "t-goal", objective: "Fix all tables", status: "active" } } });
      }
      if (msg.method === "turn/start") {
        write({ id: msg.id, result: { turn: { id: "r-1" } } });
        write({ method: "thread/goal/updated", params: { threadId: "t-goal", goal: { status: "complete", objective: "Fix all tables" } } });
        write({ method: "item/completed", params: { threadId: "t-goal", turnId: "r-1", item: { type: "agentMessage", text: "all done" } } });
        write({ method: "turn/completed", params: { threadId: "t-goal", turn: { id: "r-1", status: "completed" } } });
        return;
      }
      if (msg.method === "thread/unsubscribe") return write({ id: msg.id, result: { status: "notLoaded" } });
      write({ id: msg.id, result: {} });
    });
    const out = await app.run(job, "/goal Fix all tables\n\n## Approved Work Order (WO-001)\n- Goal: Fix all tables", {
      cap: { flags: { "app-server": true } },
      signal: new AbortController().signal,
      onThread() {},
      onSubmitted() {},
      onEvent(...ev) { events.push(ev); },
    });
    assert.equal(out, "all done");
    const goalIdx = sent.findIndex(m => m.method === "thread/goal/set");
    const turnIdx = sent.findIndex(m => m.method === "turn/start");
    assert.ok(goalIdx > 0 && turnIdx > goalIdx);
    assert.ok(events.some(([k, txt]) => k === "system" && txt.includes("已启用 Codex 原生 Goal")));
    assert.ok(events.some(([k, txt]) => k === "system" && txt.includes("complete")));
    app.stop();
  }

  // 2) Older Codex rejects thread/goal/set -> falls back cleanly to turn/start
  {
    const p = child(), events = [];
    const write = msg => p.stdout.write(JSON.stringify(msg) + "\n");
    const app = new AppServer({ launch: async () => p });
    createInterface({ input: p.stdin }).on("line", line => {
      const msg = JSON.parse(line);
      if (msg.id === undefined) return;
      if (msg.method === "thread/start") return write({ id: msg.id, result: { thread: { id: "t-old" } } });
      if (msg.method === "thread/goal/set") {
        return write({ id: msg.id, error: { code: -32601, message: "Method not found" } });
      }
      if (msg.method === "turn/start") {
        write({ id: msg.id, result: { turn: { id: "r-2" } } });
        write({ method: "item/completed", params: { threadId: "t-old", turnId: "r-2", item: { type: "agentMessage", text: "fallback ok" } } });
        write({ method: "turn/completed", params: { threadId: "t-old", turn: { id: "r-2", status: "completed" } } });
        return;
      }
      if (msg.method === "thread/unsubscribe") return write({ id: msg.id, result: { status: "notLoaded" } });
      write({ id: msg.id, result: {} });
    });
    const out = await app.run(job, "/goal Keep polishing", {
      cap: { flags: { "app-server": true } },
      signal: new AbortController().signal,
      onThread() {},
      onSubmitted() {},
      onEvent(...ev) { events.push(ev); },
    });
    assert.equal(out, "fallback ok");
    assert.ok(events.some(([k, txt]) => k === "system" && txt.includes("不可用") && txt.includes("Method not found")));
    app.stop();
  }
});

test("app-server supports native turn/steer, thread/compact/start, and ephemeral thread/fork /btw with fallback", async () => {
  // 1) Live turn/steer without interrupting the running turn
  {
    const p = child(), steeredParams = [];
    const write = msg => p.stdout.write(JSON.stringify(msg) + "\n");
    let turnStarted;
    const ready = new Promise(r => { turnStarted = r; });
    const app = new AppServer({ launch: async () => p });
    createInterface({ input: p.stdin }).on("line", line => {
      const msg = JSON.parse(line);
      if (msg.id === undefined) return;
      if (msg.method === "thread/start") return write({ id: msg.id, result: { thread: { id: "t-steer" } } });
      if (msg.method === "turn/start") {
        write({ id: msg.id, result: { turn: { id: "r-live" } } });
        turnStarted();
        return;
      }
      if (msg.method === "turn/steer") {
        steeredParams.push(msg.params);
        write({ id: msg.id, result: { turnId: "r-live" } });
        write({ method: "item/completed", params: { threadId: "t-steer", turnId: "r-live", item: { type: "agentMessage", text: "steered result" } } });
        write({ method: "turn/completed", params: { threadId: "t-steer", turn: { id: "r-live", status: "completed" } } });
        return;
      }
      if (msg.method === "thread/unsubscribe") return write({ id: msg.id, result: { status: "notLoaded" } });
      write({ id: msg.id, result: {} });
    });
    const runPromise = app.run({ ...job, jobId: "job-steer" }, "initial prompt", {
      cap: { flags: { "app-server": true } },
      signal: new AbortController().signal,
      onThread() {},
      onSubmitted() {},
      onEvent() {},
    });
    await ready;
    await new Promise(r => setImmediate(r));
    const steerRes = await app.steer("job-steer", "focus on section 3");
    assert.deepEqual(steerRes, { steered: true, threadId: "t-steer", turnId: "r-live" });
    assert.deepEqual(steeredParams[0], { threadId: "t-steer", expectedTurnId: "r-live", input: [{ type: "text", text: "focus on section 3" }] });
    assert.equal(await runPromise, "steered result");
    // After completion, active turn is cleared cleanly
    assert.equal((await app.steer("job-steer", "too late")).steered, false);
    app.stop();
  }

  // 2) Native thread/compact/start resumes, compacts on notification, and unloads
  {
    const p = child(), methods = [];
    const write = msg => p.stdout.write(JSON.stringify(msg) + "\n");
    const app = new AppServer({ launch: async () => p });
    createInterface({ input: p.stdin }).on("line", line => {
      const msg = JSON.parse(line); methods.push(msg.method);
      if (msg.id === undefined) return;
      if (msg.method === "thread/resume") return write({ id: msg.id, result: { thread: { id: "t-cmp" } } });
      if (msg.method === "thread/compact/start") {
        assert.deepEqual(msg.params, { threadId: "t-cmp" });
        write({ id: msg.id, result: {} });
        write({ method: "thread/compacted", params: { threadId: "t-cmp" } });
        return;
      }
      if (msg.method === "thread/unsubscribe") return write({ id: msg.id, result: { status: "notLoaded" } });
      write({ id: msg.id, result: {} });
    });
    const cmp = await app.compactThread({ threadId: "t-cmp", cwd: process.cwd(), cap: { flags: { "app-server": true } }, env: {} });
    assert.deepEqual(cmp, { compacted: true, threadId: "t-cmp" });
    assert.ok(methods.includes("thread/compact/start") && methods.includes("thread/unsubscribe"));
    app.stop();
  }

  // 3) Native ephemeral thread/fork for /btw + fallback to thread/start when fork fails
  {
    const p = child();
    const write = msg => p.stdout.write(JSON.stringify(msg) + "\n");
    let forkFails = false;
    let forkCount=0, start, turn;
    const app = new AppServer({ launch: async () => p });
    createInterface({ input: p.stdin }).on("line", line => {
      const msg = JSON.parse(line);
      if (msg.id === undefined) return;
      if (msg.method === "thread/fork") {
        forkCount++;
        if (forkFails) return write({ id: msg.id, error: { code: -32601, message: "fork unavailable" } });
        assert.equal(msg.params.ephemeral, true);
        assert.equal(msg.params.sandbox, "read-only");
        assert.equal(msg.params.threadId, "t-main");
        return write({ id: msg.id, result: { thread: { id: "t-fork-1" }, model: "gpt-6.2-sol" } });
      }
      if (msg.method === "thread/start") {
        start=msg.params;
        return write({ id: msg.id, result: { thread: { id: "t-fresh-1" }, model: "gpt-6.2-sol" } });
      }
      if (msg.method === "turn/start") {
        turn=msg.params;
        const tid = msg.params.threadId;
        assert.equal(msg.params.sandboxPolicy.type, "readOnly");
        write({ id: msg.id, result: { turn: { id: "btw-r1" } } });
        write({ method: "item/completed", params: { threadId: tid, turnId: "btw-r1", item: { type: "agentMessage", text: `side answer from ${tid}` } } });
        write({ method: "turn/completed", params: { threadId: tid, turn: { id: "btw-r1", status: "completed" } } });
        return;
      }
      if (msg.method === "thread/unsubscribe") return write({ id: msg.id, result: { status: "notLoaded" } });
      write({ id: msg.id, result: {} });
    });
    const forked = await app.askBtw({ threadId: "t-main", prompt: "what is alpha?", cwd: process.cwd(), cap: { flags: { "app-server": true } }, env: {} });
    assert.equal(forked.mode, "codex-fork-ephemeral");
    assert.equal(forked.answer, "side answer from t-fork-1");

    forkFails = true;
    const fallback = await app.askBtw({ threadId: "t-main", prompt: "fallback q", cwd: process.cwd(), cap: { flags: { "app-server": true } }, env: {} });
    assert.equal(fallback.mode, "codex-ephemeral");
    assert.equal(fallback.answer, "side answer from t-fresh-1");
    const image="data:image/png;base64,iVBORw0KGgo=";
    const explored=await app.askBtw({threadId:"t-main",prompt:"compare",cwd:process.cwd(),exploration:{image},
      cap:{flags:{"app-server":true}},env:{}});
    assert.equal(explored.answer,"side answer from t-fresh-1");
    assert.equal(forkCount,2);
    assert.equal(start.ephemeral,true);
    assert.equal(start.sandbox,"read-only");
    assert.equal(start.approvalPolicy,"never");
    assert.equal(start.config.web_search,"disabled");
    assert.deepEqual(start.config.mcp_servers,{});
    assert.deepEqual(turn.input[1],{type:"image",url:image});
    app.stop();
  }
});

