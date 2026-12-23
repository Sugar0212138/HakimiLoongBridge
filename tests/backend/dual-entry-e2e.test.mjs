import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ProjectRegistry } from "../../src/backend/project-registry.mjs";
import { WebAuthStore } from "../../src/backend/web-auth.mjs";
import { WorkspaceLockStore } from "../../src/backend/workspace-lock.mjs";
import { EngineManager } from "../../src/backend/engine-manager.mjs";
import { Storage } from "../../src/backend/storage.mjs";

const rootDir = fileURLToPath(new URL("../../", import.meta.url));
const fakeCodexPath = fileURLToPath(new URL("../fixtures/fake-codex.mjs", import.meta.url));
const daemonScript = fileURLToPath(new URL("../../src/backend/job-daemon.mjs", import.meta.url));
const codexServerScript = fileURLToPath(new URL("../../src/backend/codex-server.mjs", import.meta.url));

function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.AGY_CODEX_HOP;
  delete env.AGY_CODEX_CALLER;
  return env;
}

async function spawnDaemonWithWebMcp({ dataDir, env }) {
  const child = spawn(
    process.execPath,
    [daemonScript, "--data-dir", dataDir, "--control-port", "0", "--web-mcp", "--web-host", "127.0.0.1", "--web-port", "0"],
    {
      cwd: rootDir,
      env,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  let stdout = "";
  let stderr = "";
  const started = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Daemon startup timed out. stderr=${stderr}`)), 10_000);
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk;
      for (const line of stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line);
          if (parsed.event === "job_daemon_started") {
            clearTimeout(timer);
            resolve(parsed);
          }
        } catch {}
      }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr += chunk;
    });
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Daemon exited early with code ${code}: ${stderr}`));
    });
  });

  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    // Ask daemon gracefully via local shutdown API if available, else kill
    try {
      const info = JSON.parse(await fs.readFile(path.join(dataDir, "daemon.json"), "utf8"));
      await fetch(`${info.url}/local/shutdown`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${info.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ abortActive: false }),
      }).catch(() => {});
    } catch {}
    await Promise.race([
      new Promise((resolve) => child.once("close", resolve)),
      delay(3000).then(() => {
        try { child.kill(); } catch {}
      }),
    ]);
  };

  return { child, started, stop };
}

async function connectWebMcp(url, token) {
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: {
      headers: { Authorization: `Bearer ${token}` },
    },
  });
  const client = new Client({ name: "gemini-web-e2e", version: "1.0.0" });
  await client.connect(transport);
  return {
    client,
    close: async () => {
      await client.close().catch(() => {});
      await transport.close().catch(() => {});
    },
  };
}

async function connectAgyStdio({ dataDir, env }) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [codexServerScript, "--data-dir", dataDir],
    cwd: rootDir,
    env,
    stderr: "pipe",
  });
  const client = new Client({ name: "agy-e2e-client", version: "1.0.0" });
  await client.connect(transport);
  return {
    client,
    transport,
    close: async () => {
      await client.close().catch(() => {});
      await transport.close().catch(() => {});
    },
  };
}

async function countInvocations(counterFile) {
  try {
    const raw = (await fs.readFile(counterFile, "utf8")).trim();
    return raw ? raw.split(/\r?\n/).map((l) => JSON.parse(l)) : [];
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
}

test("Windows multi-process dual-entry E2E: Web->AGY key acceptance, AGY->Web reverse acceptance, and rollback", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "dual-e2e-"));
  const projDir = path.join(dir, "bridge-smoke");
  await fs.mkdir(projDir, { recursive: true });
  await fs.writeFile(path.join(projDir, "SMOKE.md"), "BRIDGE_SMOKE_E2E_TOKEN\nSynthetic smoke spec.\n", "utf8");
  const counterFile = path.join(dir, "codex-counter.jsonl");

  const cleanups = [];
  t.after(async () => {
    for (const fn of cleanups.reverse()) await fn();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
  });

  // Register synthetic project `bridge-smoke` and issue Web token
  const projects = new ProjectRegistry(dir);
  await projects.register({
    id: "bridge-smoke",
    rootDir: projDir,
    description: "Synthetic Windows dual-entry smoke project",
    allowedSandboxes: ["read-only"],
    markerFile: "SMOKE.md",
    expectedMarkerText: "BRIDGE_SMOKE_E2E_TOKEN",
  });

  const authStore = new WebAuthStore(dir);
  const webCred = await authStore.issueToken({
    callerId: "gemini-web-e2e-user",
    label: "E2E Web",
    allowedProjects: ["bridge-smoke"],
  });
  const sharedStore = new Storage(dir);
  await sharedStore.updateSettings({ activeController: "gemini" });

  const env = cleanEnv({
    CODEX_BINARY_PATH: fakeCodexPath,
    FAKE_CODEX_COUNTER_FILE: counterFile,
    FAKE_CODEX_READ_FILE: "SMOKE.md",
    FAKE_CODEX_DELAY_MS: "450",
    FAKE_CODEX_THREAD_ID: "thr-e2e-shared",
    FAKE_CODEX_RUN_TEST_CMD: "node --test",
  });

  // =========================================================================
  // 1) KEY ACCEPTANCE: AGY is NOT running; Web submits, disconnects; AGY opens & checks same job_id
  // =========================================================================
  const daemon = await spawnDaemonWithWebMcp({ dataDir: dir, env });
  cleanups.push(() => daemon.stop());
  assert.ok(daemon.started.webMcpUrl, "Daemon should expose loopback Web MCP URL");

  const web1 = await connectWebMcp(daemon.started.webMcpUrl, webCred.token);
  const webSubmit = await web1.client.callTool({
    name: "submit_task",
    arguments: {
      project_id: "bridge-smoke",
      request_id: "key-acceptance-001",
      goal: "Read SMOKE.md and return marker without editing files",
      constraints: ["Read-only", "No build"],
      acceptance_criteria: ["Echo BRIDGE_SMOKE_E2E_TOKEN"],
    },
  });
  assert.ok(!webSubmit.isError, webSubmit.content?.[0]?.text);
  const webJobId = webSubmit.structuredContent.job_id;
  assert.ok(webJobId);

  // Disconnect Web client BEFORE Codex finishes!
  await web1.close();

  // Wait for background daemon to finish task while BOTH AGY and Web are closed
  const webPoll = await connectWebMcp(daemon.started.webMcpUrl, webCred.token);
  let webFinal = null;
  for (let i = 0; i < 60; i++) {
    const st = await webPoll.client.callTool({ name: "get_task_status", arguments: { job_id: webJobId } });
    if (st.structuredContent?.status === "succeeded") {
      webFinal = st.structuredContent;
      break;
    }
    await delay(100);
  }
  await webPoll.close();
  assert.ok(webFinal, "Background task should complete after Web client disconnected");
  assert.equal(webFinal.codex_session_id, "thr-e2e-shared");

  // Reopen AGY (real stdio MCP child process) and query the SAME job_id
  const agy1 = await connectAgyStdio({ dataDir: dir, env });
  const agyStatus = await agy1.client.callTool({
    name: "codex_status",
    arguments: { job_id: webJobId, session_id: "overseer-e2e-1" },
  });
  assert.ok(!agyStatus.isError, agyStatus.content?.[0]?.text);
  const agyReceipt = agyStatus.structuredContent;
  assert.equal(agyReceipt.jobId, webJobId);
  assert.equal(agyReceipt.projectId, "bridge-smoke");
  assert.equal(agyReceipt.source, "gemini-web");
  assert.equal(agyReceipt.controller, "gemini-web");
  assert.equal(agyReceipt.serviceStatus, "succeeded");
  assert.equal(agyReceipt.status, "completed");
  assert.equal(agyReceipt.exitCode, 0);
  assert.equal(agyReceipt.executionCount, 1);
  assert.equal(agyReceipt.threadId, "thr-e2e-shared");
  assert.equal(agyReceipt.canTakeOver, false);
  assert.match(agyReceipt.takeoverNote, /查得到，但不能接管/);
  assert.match(agyReceipt.lastResponse, /BRIDGE_SMOKE_E2E_TOKEN/);

  // AGY trace also works for the shared job
  const agyTrace = await agy1.client.callTool({
    name: "codex_trace",
    arguments: { job_id: webJobId, session_id: "overseer-e2e-1" },
  });
  assert.ok(!agyTrace.isError);
  assert.ok(agyTrace.structuredContent.total >= 2);

  // AGY CANNOT whip or abort Gemini Web's job without explicit local handoff!
  const blockedWhip = await agy1.client.callTool({
    name: "codex_whip",
    arguments: { job_id: webJobId, session_id: "overseer-e2e-1", prompt: "try takeover" },
  });
  assert.equal(blockedWhip.isError, true);
  assert.match(blockedWhip.content?.[0]?.text || "", /查得到，但不能接管/);

  const blockedAbort = await agy1.client.callTool({
    name: "codex_abort",
    arguments: { job_id: webJobId, session_id: "overseer-e2e-1" },
  });
  assert.equal(blockedAbort.isError, true);
  assert.match(blockedAbort.content?.[0]?.text || "", /查得到，但不能接管/);

  // Prove Codex ran EXACTLY ONCE!
  assert.equal((await countInvocations(counterFile)).length, 1, "Codex must execute exactly once for Web task");

  // =========================================================================
  // 2) REVERSE ACCEPTANCE: Switch activeController -> agy, AGY submits -> AGY EXITS -> Web queries same ID
  // =========================================================================
  await sharedStore.updateSettings({ activeController: "agy" });
  const agyDispatch = await agy1.client.callTool({
    name: "codex_dispatch",
    arguments: {
      prompt: "Reverse check SMOKE.md",
      cwd: projDir,
      sandbox: "read-only",
      session_id: "overseer-e2e-1",
      wait_seconds: 0,
    },
  });
  assert.ok(!agyDispatch.isError, agyDispatch.content?.[0]?.text);
  const agyJobId = agyDispatch.structuredContent.jobId;
  assert.ok(agyJobId);
  assert.equal(agyDispatch.structuredContent.source, "agy");
  assert.equal(agyDispatch.structuredContent.controller, "agy");

  // EXIT AGY IMMEDIATELY while the background daemon is still running the job!
  await agy1.close();

  // Query the EXACT SAME job_id from Gemini Web MCP!
  const web2 = await connectWebMcp(daemon.started.webMcpUrl, webCred.token);
  let revResult = null;
  for (let i = 0; i < 60; i++) {
    const res = await web2.client.callTool({ name: "get_task_result", arguments: { job_id: agyJobId } });
    assert.ok(!res.isError, res.content?.[0]?.text);
    if (res.structuredContent.completed) {
      revResult = res.structuredContent;
      break;
    }
    await delay(100);
  }
  await web2.close();
  assert.ok(revResult, "AGY background job must finish even after AGY exited");
  assert.equal(revResult.job_id, agyJobId);
  assert.equal(revResult.project_id, "bridge-smoke");
  assert.equal(revResult.status, "succeeded");
  assert.equal(revResult.source, "agy");
  assert.equal(revResult.controller, "agy");
  assert.equal(revResult.read_only_view, true);
  assert.equal(revResult.can_take_over, false);
  assert.equal(revResult.exit_code, 0);
  assert.equal(revResult.execution_count, 1);
  assert.match(revResult.summary, /BRIDGE_SMOKE_E2E_TOKEN/);
  assert.ok(!revResult.summary.includes(dir), "Local path must be redacted from web result");

  // Exactly 2 total Codex runs (1 for Web job + 1 for AGY job)
  assert.equal((await countInvocations(counterFile)).length, 2);

  // =========================================================================
  // 3) ROLLBACK: Revoke Web token, stop daemon & Web MCP, verify history & legacy AGY still work
  // =========================================================================
  assert.equal(await authStore.revokeToken(webCred.record.id), 1);
  await daemon.stop();

  const agyAfterRollback = await connectAgyStdio({ dataDir: dir, env });
  cleanups.push(() => agyAfterRollback.close());

  // Historical Gemini Web job receipt is STILL readable after stopping Web MCP & daemon
  const histCheck = await agyAfterRollback.client.callTool({
    name: "codex_status",
    arguments: { job_id: webJobId },
  });
  assert.ok(!histCheck.isError);
  assert.equal(histCheck.structuredContent.jobId, webJobId);
  assert.equal(histCheck.structuredContent.serviceStatus, "succeeded");

  // Legacy AGY dispatch still works without daemon/Web MCP!
  const legacyRes = await agyAfterRollback.client.callTool({
    name: "codex_dispatch",
    arguments: {
      prompt: "Post-rollback legacy check",
      cwd: projDir,
      sandbox: "read-only",
      engine: "exec",
      session_id: "overseer-rollback",
      wait_seconds: 10,
    },
  });
  assert.ok(!legacyRes.isError, legacyRes.content?.[0]?.text);
  assert.equal(legacyRes.structuredContent.status, "completed");
  assert.match(legacyRes.structuredContent.lastResponse, /BRIDGE_SMOKE_E2E_TOKEN/);
});

test("legacy AGY EngineManager cannot bypass shared workspace write lock", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ws-lock-e2e-"));
  const projDir = path.join(dir, "repo");
  await fs.mkdir(projDir, { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  const locks = new WorkspaceLockStore(dir);
  const held = await locks.acquire({
    workspaceDir: projDir,
    jobId: "remote-or-daemon-writer",
    ownerPid: process.pid,
    controller: "local-cli",
  });

  const store = new Storage(dir);
  await store.updateSettings({ sandbox: "workspace-write", engineMode: "exec" });
  const engine = new EngineManager(store, {
    env: {},
    workspaceLocks: locks,
    probe: async () => ({ found: true, flags: { exec: true } }),
    exec: async () => "should not run while locked",
  });
  t.after(() => engine.dispose());

  // Legacy AGY writable dispatch MUST fail cleanly while workspace write lock is held
  await assert.rejects(
    engine.dispatch({ prompt: "write attempt", cwd: projDir, sandbox: "workspace-write", worktree: false, engine: "exec" }),
    /工作区写入锁|WORKSPACE_LOCKED/
  );

  // Release lock -> legacy AGY writable dispatch succeeds and releases lock cleanly afterward
  await locks.release({ lockId: held.lockId });
  const ok = await engine.dispatch({
    prompt: "write after unlock",
    cwd: projDir,
    sandbox: "workspace-write",
    worktree: false,
    engine: "exec",
  });
  assert.equal(ok.status, "completed");
  assert.equal(await locks.findConflict(projDir), null, "Lock must be released after completion");
});
