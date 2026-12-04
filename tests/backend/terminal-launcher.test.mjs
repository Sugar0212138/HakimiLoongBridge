import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createCodexServer } from "../../src/backend/codex-server.mjs";
import { EngineManager } from "../../src/backend/engine-manager.mjs";
import { Storage } from "../../src/backend/storage.mjs";
import {
  buildResumeArgs,
  buildTerminalSpawnSpec,
  cleanTerminalEnv,
  discoverTerminal,
  launchJobTerminal,
  resolveCodexExecutable,
} from "../../src/backend/terminal-launcher.mjs";
import { DEFAULT_SETTINGS, SnapshotSchema } from "../../src/shared/schemas.mjs";
import { watchTerminal } from "../../scripts/watch-terminal.mjs";

test("cleanTerminalEnv strips TERM=dumb while keeping normal env and valid TERM values", () => {
  assert.deepEqual(cleanTerminalEnv({ TERM: "dumb", FOO: "bar" }), { FOO: "bar" });
  assert.deepEqual(cleanTerminalEnv({ TERM: " DUMB ", FOO: "1" }), { FOO: "1" });
  assert.deepEqual(cleanTerminalEnv({ TERM: "xterm-256color", FOO: "1" }), {
    TERM: "xterm-256color",
    FOO: "1",
  });
});

test("discoverTerminal detects wt.exe, Windows PowerShell fallback, and POSIX terminals", () => {
  const localAppData = "C:\\Users\\Test\\AppData\\Local";
  const expectedWt = path.win32.join(localAppData, "Microsoft", "WindowsApps", "wt.exe");
  const fallback = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
  assert.deepEqual(
    discoverTerminal({
      platform: "win32",
      env: { LOCALAPPDATA: localAppData, ComSpec: "C:\\Windows\\System32\\cmd.exe" },
      exists: (p) => p === expectedWt,
    }),
    { kind: "wt", command: expectedWt, fallback }
  );

  assert.deepEqual(
    discoverTerminal({
      platform: "win32",
      env: { LOCALAPPDATA: localAppData, ComSpec: "C:\\Windows\\System32\\cmd.exe" },
      exists: () => false,
    }),
    { kind: "powershell", command: fallback }
  );

  assert.deepEqual(discoverTerminal({ platform: "darwin", env: {} }), {
    kind: "osascript",
    command: "/usr/bin/osascript",
  });

  assert.deepEqual(
    discoverTerminal({
      platform: "linux",
      env: { PATH: "/usr/local/bin:/usr/bin" },
      exists: (p) => p === "/usr/bin/gnome-terminal",
    }),
    { kind: "gnome-terminal", command: "/usr/bin/gnome-terminal" }
  );

  assert.equal(
    discoverTerminal({ platform: "linux", env: { PATH: "/usr/bin" }, exists: () => false }),
    null
  );
});

test("buildResumeArgs respects capability flags and rejects unsafe threadId values", () => {
  const cwd = path.resolve("D:\\proj");
  assert.deepEqual(
    buildResumeArgs(
      { threadId: "thr_abc-123", cwd, sandbox: "workspace-write" },
      { includeNonInteractive: true, cd: true, sandbox: true }
    ),
    ["resume", "--include-non-interactive", "--cd", cwd, "--sandbox", "workspace-write", "thr_abc-123"]
  );

  assert.deepEqual(
    buildResumeArgs(
      { threadId: "thr_abc", cwd },
      { includeNonInteractive: false, cd: false, sandbox: false }
    ),
    ["resume", "thr_abc"]
  );
  assert.throws(() => buildResumeArgs({ threadId: "id", sandbox: "read-only" }, {}), /cannot apply the job sandbox/);

  for (const bad of ["", "-flag", "id;whoami", "bad space"]) {
    assert.throws(() => buildResumeArgs({ threadId: bad }), /Invalid threadId/);
  }
});

test("resolveCodexExecutable unwraps npm .cmd shims and leaves native binaries intact", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "term-shim-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const cmdPath = path.join(dir, "codex.cmd");
  await fs.writeFile(
    cmdPath,
    '@IF EXIST "%~dp0\\node.exe" ("%~dp0\\node.exe" "%~dp0\\node_modules\\@openai\\codex\\bin\\codex.js" %*)\n',
    "utf8"
  );

  const fromCmd = await resolveCodexExecutable({ found: true, path: cmdPath, binaryKind: "cmd" });
  assert.equal(fromCmd.command, process.execPath);
  assert.deepEqual(fromCmd.prefixArgs, [
    path.resolve(dir, "node_modules", "@openai", "codex", "bin", "codex.js"),
  ]);

  const fromExe = await resolveCodexExecutable({
    found: true,
    path: "C:\\tools\\codex.exe",
    binaryKind: "exe",
  });
  assert.deepEqual(fromExe, { command: "C:\\tools\\codex.exe", prefixArgs: [] });
  await fs.writeFile(cmdPath, "@echo off");
  await assert.rejects(resolveCodexExecutable({ found: true, path: cmdPath, binaryKind: "cmd" }), /Unsupported batch shim/);
});

test("buildTerminalSpawnSpec formats wt arguments and guards against semicolons", () => {
  const cleanSpec = buildTerminalSpawnSpec(
    { kind: "wt", command: "C:\\Users\\Test\\wt.exe", fallback: "powershell.exe" },
    "C:\\Program Files\\nodejs\\node.exe",
    "D:\\agy-codex-bridge\\scripts\\watch-terminal.mjs",
    "D:\\data\\tmp\\term-1.json"
  );
  assert.equal(cleanSpec.terminalKind, "wt");
  assert.equal(cleanSpec.command, "C:\\Users\\Test\\wt.exe");
  assert.deepEqual(cleanSpec.args.slice(0, 5), ["-w", "new", "new-tab", "--title", "Codex Bridge"]);

  const semiFallback = buildTerminalSpawnSpec(
    { kind: "wt", command: "C:\\Users\\Test\\wt.exe", fallback: "powershell.exe" },
    "node.exe",
    "D:\\semi; & ! %PATH% 'path\\watch-terminal.mjs",
    "D:\\data files\\tmp\\term-2.json"
  );
  assert.equal(semiFallback.terminalKind, "powershell");
  assert.equal(semiFallback.command, "powershell.exe");
  assert.deepEqual(semiFallback.args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-EncodedCommand"]);
  const script = Buffer.from(semiFallback.args[3], "base64").toString("utf16le");
  assert.ok(script.includes(`-ArgumentList '"D:\\semi; & ! %PATH% ''path\\watch-terminal.mjs" --spec "D:\\data files\\tmp\\term-2.json"'`));
});

test("launchJobTerminal writes spec file and spawns detached with cleaned env without opening a real window", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "term-launch-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const worktreeDir = path.join(dir, "wt-branch");
  await fs.mkdir(worktreeDir, { recursive: true });

  await assert.rejects(() => launchJobTerminal({ dataDir: dir, spawnImpl: assert.fail }), /Provide a job or threadId/);

  let spawnCall = null;
  let unrefCalled = false;
  const res = await launchJobTerminal({
    dataDir: dir,
    mode: "watch-then-tui",
    job: {
      jobId: "job_123",
      whipCount: 0,
      threadId: "thr_456",
      cwd: dir,
      executionCwd: worktreeDir,
      sandbox: "workspace-write",
      title: "Fix terminal test",
    },
    env: { TERM: "dumb", CUSTOM: "keep" },
    platform: "win32",
    terminalInfo: { kind: "wt", command: "C:\\wt.exe" },
    probeImpl: async () => ({
      found: true,
      path: "C:\\tools\\codex.exe",
      binaryKind: "exe",
      flags: {
        "resume --include-non-interactive": true,
        "resume --cd": true,
        "resume --sandbox": false,
      },
    }),
    spawnImpl: (command, args, opts) => {
      spawnCall = { command, args, opts };
      const child = Object.assign(new EventEmitter(), {
        pid: 43210,
        unref() {
          unrefCalled = true;
        },
      });
      queueMicrotask(() => child.emit("spawn"));
      return child;
    },
  });

  assert.equal(res.launched, true);
  assert.equal(res.terminalKind, "wt");
  assert.equal(res.pid, 43210);
  assert.equal(unrefCalled, true);
  assert.ok(spawnCall);
  assert.equal(spawnCall.command, "C:\\wt.exe");
  assert.equal(spawnCall.opts.detached, true);
  assert.equal(spawnCall.opts.stdio, "ignore");
  assert.equal(spawnCall.opts.windowsHide, false);
  assert.equal(spawnCall.opts.shell, false);
  assert.equal(spawnCall.opts.env.TERM, undefined);
  assert.equal(spawnCall.opts.env.CUSTOM, "keep");

  const spec = JSON.parse(await fs.readFile(spawnCall.args.at(-1), "utf8"));
  assert.equal(spec.jobId, "job_123");
  assert.equal(spec.threadId, "thr_456");
  assert.equal(spec.cwd, path.resolve(worktreeDir));
  assert.equal(spec.sandbox, "workspace-write");
  assert.equal(spec.mode, "watch-then-tui");
  assert.deepEqual(spec.codex.flags, {
    includeNonInteractive: true,
    cd: true,
    sandbox: false,
  });
});

test("log-only skips the Codex probe and an asynchronous terminal spawn error removes its spec", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "term-error-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await assert.rejects(launchJobTerminal({
    dataDir: dir, mode: "log-only", job: { jobId: "j", whipCount: 0 },
    terminalInfo: { kind: "gnome-terminal", command: "missing" },
    probeImpl: assert.fail,
    spawnImpl: () => {
      const child = new EventEmitter();
      queueMicrotask(() => child.emit("error", new Error("ENOENT: missing terminal")));
      return child;
    },
  }), /missing terminal/);
  assert.deepEqual(await fs.readdir(path.join(dir, "tmp")), []);
});

function capturedOutput(isTTY = false) {
  return { isTTY, text: "", write(chunk) { this.text += chunk; } };
}

test("watcher prints plain retained logs without a TTY, and refuses non-TTY resume", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "term-watch-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new Storage(dir);
  const ts = new Date().toISOString();
  await store.mutateJobs(jobs => jobs.push({
    jobId: "j", whipCount: 0, threadId: "thread", status: "completed", startedAt: ts, finishedAt: ts,
    events: [{ ts, type: "cmd", text: "\x1b]0;fake title\x07" }], eventCount: 1, lastResponse: "response",
  }));
  const output = capturedOutput(), error = capturedOutput();
  const options = { input: { isTTY: false }, output, error, spawnImpl: assert.fail };
  const spec = { dataDir: dir, cwd: dir, jobId: "j", whipCount: 0, mode: "log-only" };
  assert.equal(await watchTerminal(spec, options), 0);
  assert.match(output.text, /cmd\s+.*fake title/);
  assert.match(output.text, /Codex Reply\nresponse/);
  assert.doesNotMatch(output.text, /[\x07\x1b]|Enter/);
  assert.equal(await watchTerminal({ ...spec, mode: "tui-only" }, options), 1);
  assert.match(error.text, /requires terminal input and output/);
  assert.equal(await watchTerminal({ ...spec, whipCount: 1 }, options), 1);
  assert.match(error.text, /moved to another round/);
  assert.equal(await watchTerminal({ ...spec, jobId: "missing" }, options), 1);
  assert.match(error.text, /no longer available/);
});

test("tui-only waits for the same job round and reports Codex spawn errors", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "term-handoff-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new Storage(dir);
  const ts = new Date().toISOString();
  const job = { jobId: "j", whipCount: 0, status: "running", startedAt: ts,
    sandbox: "read-only", events: [{ ts, type: "cmd", text: "hidden log" }] };
  await store.mutateJobs(jobs => jobs.push(job));
  const input = Object.assign(new PassThrough(), { isTTY: true });
  const output = capturedOutput(true), error = capturedOutput();
  let launchCount = 0;
  const done = watchTerminal({
    dataDir: dir, cwd: dir, jobId: "j", whipCount: 0, mode: "tui-only",
    codex: { command: "fake-codex", prefixArgs: ["entry.js"], flags: { sandbox: true } },
  }, {
    input, output, error, pollMs: 5, env: { TERM: "dumb" },
    spawnImpl: (command, args, options) => {
      launchCount++;
      assert.equal(command, "fake-codex");
      assert.deepEqual(args, ["entry.js", "resume", "--sandbox", "read-only", "final-thread"]);
      assert.equal(options.cwd, dir);
      assert.equal(options.env.TERM, undefined);
      assert.equal(options.stdio, "inherit");
      setImmediate(() => input.end("\n"));
      return { error: new Error("ENOENT: fake-codex") };
    },
  });
  assert.equal(launchCount, 0);
  await store.mutateJobs(([current]) => Object.assign(current, { status: "completed", threadId: "final-thread", finishedAt: ts }));
  assert.equal(await done, 1);
  assert.equal(launchCount, 1);
  assert.match(error.text, /ENOENT/);
  assert.doesNotMatch(output.text, /hidden log/);
});

test("EngineManager only auto-opens standalone terminal when autoOpenTerminal is enabled and tolerates errors", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "term-engine-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new Storage(dir);
  const calls = [];
  let shouldThrow = false;
  const engine = new EngineManager(store, {
    env: {},
    probe: async () => ({ flags: {} }),
    exec: async (_job, _prompt, ctx) => {
      await ctx.onThread("thr_auto");
      return "done";
    },
    openTerminal: async (opts) => {
      calls.push(opts);
      if (shouldThrow) throw new Error("boom");
    },
  });

  assert.equal(DEFAULT_SETTINGS.autoOpenTerminal, false);
  await engine.dispatch({ prompt: "first", session_id: "s" });
  assert.equal(calls.length, 0);

  await store.updateSettings({ autoOpenTerminal: true, terminalMode: "log-only" });
  shouldThrow = true;
  const job = await engine.dispatch({ prompt: "second", session_id: "s" });
  assert.equal(job.status, "completed");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].mode, "log-only");
  assert.equal(calls[0].job.jobId, job.jobId);
  assert.equal(calls[0].dataDir, store.dir);
});

test("app_update_settings persists terminal preferences and app_open_terminal routes job or local thread requests", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "term-mcp-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new Storage(dir);
  const terminalCalls = [];
  const server = createCodexServer({
    store,
    home: dir,
    pluginRoot: dir,
    env: {},
    probe: async () => ({
      found: true,
      flags: { exec: true, "--mode": true, "--disable-slash-commands": true },
      warnings: [],
      probedAt: "now",
    }),
    exec: async (_j, _p, ctx) => {
      await ctx.onThread("thr_mcp");
      return "ok";
    },
    openTerminal: async (opts) => {
      terminalCalls.push(opts);
      return {
        launched: true,
        terminalKind: "wt",
        mode: opts.mode || "watch-then-tui",
        jobId: opts.job?.jobId || null,
        threadId: opts.job?.threadId || opts.threadId || null,
        pid: 999,
      };
    },
  });

  const client = new Client({ name: "term-test", version: "1" });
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

  const snap = await call("app_update_settings", {
    autoOpenTerminal: true,
    terminalMode: "tui-only",
  });
  assert.deepEqual(SnapshotSchema.parse(snap), snap);
  assert.equal(snap.settings.autoOpenTerminal, true);
  assert.equal(snap.settings.terminalMode, "tui-only");

  const job = await call("codex_dispatch", {
    prompt: "hello",
    session_id: "sess1",
    engine: "exec",
    worktree: false,
  });
  assert.equal(terminalCalls.length, 1);
  assert.equal(terminalCalls[0].job.jobId, job.jobId);
  assert.equal(terminalCalls[0].mode, "tui-only");

  const manualJobRes = await call("app_open_terminal", {
    job_id: job.jobId,
    session_id: "sess1",
    mode: "log-only",
  });
  assert.equal(manualJobRes.launched, true);
  assert.equal(manualJobRes.mode, "log-only");
  assert.equal(terminalCalls.length, 2);
  assert.equal(terminalCalls[1].job.jobId, job.jobId);

  const localRes = await call("app_open_terminal", {
    thread_id: "local_thr_1",
    cwd: dir,
  });
  assert.equal(localRes.launched, true);
  assert.equal(localRes.threadId, "local_thr_1");
  assert.equal(terminalCalls.length, 3);
  assert.equal(terminalCalls[2].job, null);
  assert.equal(terminalCalls[2].threadId, "local_thr_1");
  assert.equal(terminalCalls[2].cwd, dir);
  assert.equal(terminalCalls[2].mode, "tui-only");

  const invalidTargets = [
    {},
    { job_id: job.jobId, thread_id: "local_thr_1" },
    { job_id: job.jobId, session_id: "another-session", scope: "session" },
    { thread_id: "local_thr_1", mode: "log-only" },
    { thread_id: "--help" },
  ];
  for (const args of invalidTargets) {
    const invalid = await client.callTool({ name: "app_open_terminal", arguments: args });
    assert.equal(invalid.isError, true);
  }
  assert.equal(terminalCalls.length, 3);
  await call("app_open_terminal", { job_id: job.jobId, session_id: "another-session", scope: "all" });
  assert.equal(terminalCalls[3].job.jobId, job.jobId);
});
