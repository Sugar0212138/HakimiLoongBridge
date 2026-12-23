import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createCodexServer } from "../../src/backend/codex-server.mjs";
import { createAgyServer } from "../../src/backend/agy-server.mjs";
import { DaemonClient } from "../../src/backend/job-daemon.mjs";
import { ProjectRegistry } from "../../src/backend/project-registry.mjs";
import { Storage, atomicJSON } from "../../src/backend/storage.mjs";
import { WebAuthStore } from "../../src/backend/web-auth.mjs";
import { WorkOrderStore } from "../../src/backend/work-orders.mjs";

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

async function spawnDaemon({ dataDir, env }) {
  const child = spawn(
    process.execPath,
    [daemonScript, "--data-dir", dataDir, "--control-port", "0", "--web-mcp", "--web-host", "127.0.0.1", "--web-port", "0"],
    { cwd: rootDir, env, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }
  );

  let stdout = "";
  let stderr = "";
  const started = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Daemon start timed out: ${stderr}`)), 10_000);
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk;
      for (const line of stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const obj = JSON.parse(line);
          if (obj.event === "job_daemon_started") {
            clearTimeout(timer);
            resolve(obj);
          }
        } catch {}
      }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Daemon exited ${code}: ${stderr}`)); });
  });

  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      const client = await DaemonClient.connect(dataDir);
      if (client) await client.shutdown({ abortActive: false }).catch(() => {});
    } catch {}
    await Promise.race([
      new Promise((resolve) => child.once("close", resolve)),
      delay(3000).then(() => { try { child.kill(); } catch {} }),
    ]);
  };

  return { child, started, stop };
}

async function connectWeb(url, token) {
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "switch-test-web", version: "1.0.0" });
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
  const client = new Client({ name: "switch-test-agy", version: "1.0.0" });
  await client.connect(transport);
  return {
    client,
    close: async () => {
      await client.close().catch(() => {});
      await transport.close().catch(() => {});
    },
  };
}

async function readCounter(file) {
  try {
    const raw = (await fs.readFile(file, "utf8")).trim();
    return raw ? raw.split(/\r?\n/).map((l) => JSON.parse(l)) : [];
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
}

test("round-trip activeController switching enforces exclusive dispatch across live processes, preserves in-flight jobs, keeps Path C & queries working, and persists across restarts", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ctrl-switch-e2e-"));
  const projDir = path.join(dir, "bridge-smoke");
  await fs.mkdir(projDir, { recursive: true });
  await fs.writeFile(path.join(projDir, "SMOKE.md"), "SWITCH_SMOKE_OK_77\n", "utf8");
  const counterFile = path.join(dir, "counter.jsonl");

  const cleanups = [];
  t.after(async () => {
    for (const fn of cleanups.reverse()) await fn();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
  });

  // 0) Legacy settings.json without activeController defaults to "agy"
  await atomicJSON(path.join(dir, "settings.json"), {
    model: "",
    reasoningEffort: "high",
    sandbox: "read-only",
    engineMode: "auto",
    approvalPolicy: "never",
    maxWaitSeconds: 25,
    revision: 1,
  });
  const store = new Storage(dir);
  assert.equal((await store.settings()).activeController, "agy", "Legacy installs must default to agy");

  const projects = new ProjectRegistry(dir);
  await projects.register({
    id: "bridge-smoke",
    rootDir: projDir,
    allowedSandboxes: ["read-only"],
    markerFile: "SMOKE.md",
    expectedMarkerText: "SWITCH_SMOKE_OK_77",
  });

  const authStore = new WebAuthStore(dir);
  const webCred = await authStore.issueToken({
    callerId: "gemini-switch-user",
    allowedProjects: ["bridge-smoke"],
  });

  const env = cleanEnv({
    CODEX_BINARY_PATH: fakeCodexPath,
    FAKE_CODEX_COUNTER_FILE: counterFile,
    FAKE_CODEX_READ_FILE: "SMOKE.md",
    FAKE_CODEX_DELAY_MS: "500",
    FAKE_CODEX_THREAD_ID: "thr-switch-01",
  });

  const daemon1 = await spawnDaemon({ dataDir: dir, env });
  cleanups.push(() => daemon1.stop());
  const agy1 = await connectAgyStdio({ dataDir: dir, env });
  cleanups.push(() => agy1.close());
  const web1 = await connectWeb(daemon1.started.webMcpUrl, webCred.token);
  cleanups.push(() => web1.close());

  // Public HTTP MCP must NOT expose any controller mutation tool or endpoint
  const webTools = (await web1.client.listTools()).tools.map((x) => x.name).sort();
  assert.deepEqual(webTools, ["get_task_result", "get_task_status", "submit_task"]);
  const publicCtrlPost = await fetch(daemon1.started.webMcpUrl.replace(/\/mcp$/, "/local/controller"), {
    method: "POST",
    headers: { Authorization: `Bearer ${webCred.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ activeController: "gemini" }),
  });
  assert.equal(publicCtrlPost.status, 404, "Public HTTP MCP must not expose controller switch endpoint");

  // =========================================================================
  // 1) activeController === "agy": Entry A rejected (no job created), Entry B succeeds
  // =========================================================================
  const blockedWeb = await web1.client.callTool({
    name: "submit_task",
    arguments: {
      project_id: "bridge-smoke",
      request_id: "blocked-when-agy-1",
      goal: "Should be rejected because activeController is agy",
    },
  });
  assert.equal(blockedWeb.isError, true);
  assert.match(blockedWeb.content?.[0]?.text || "", /activeController=agy/);
  assert.equal((await readCounter(counterFile)).length, 0);

  // Start an IN-FLIGHT read-only task via AGY (wait_seconds=0), then switch to Gemini while it is still running!
  const agyInFlight = await agy1.client.callTool({
    name: "codex_dispatch",
    arguments: {
      prompt: "In-flight read-only check before switching to gemini",
      cwd: projDir,
      sandbox: "read-only",
      session_id: "overseer-switch-1",
      wait_seconds: 0,
    },
  });
  assert.ok(!agyInFlight.isError, agyInFlight.content?.[0]?.text);
  const inFlightAgyJobId = agyInFlight.structuredContent.jobId;
  assert.ok(inFlightAgyJobId);

  // =========================================================================
  // 2) Switch activeController -> "gemini" via local control (NO restart!)
  // =========================================================================
  const switchToGemini = await agy1.client.callTool({
    name: "app_update_settings",
    arguments: { activeController: "gemini" },
  });
  assert.ok(!switchToGemini.isError, switchToGemini.content?.[0]?.text);
  assert.equal(switchToGemini.structuredContent.settings.activeController, "gemini");

  // Local daemon loopback control immediately sees "gemini" without restart
  const localClient = await DaemonClient.connect(dir);
  assert.equal((await localClient.getController()).activeController, "gemini");

  // Entry B (daemon path) is IMMEDIATELY rejected without creating a Work Order or job!
  const ordersBeforeBlock = (await new WorkOrderStore(dir).list({ scope: "all" })).length;
  const blockedAgyDaemon = await agy1.client.callTool({
    name: "codex_dispatch",
    arguments: {
      prompt: "Should be blocked on daemon path when gemini is active",
      cwd: projDir,
      sandbox: "read-only",
      session_id: "overseer-switch-1",
    },
  });
  assert.equal(blockedAgyDaemon.isError, true);
  assert.match(blockedAgyDaemon.content?.[0]?.text || "", /activeController=gemini/);
  assert.equal((await new WorkOrderStore(dir).list({ scope: "all" })).length, ordersBeforeBlock, "Rejected codex_dispatch must NOT create a WorkOrder");

  // Entry B (in-process EngineManager path, daemon bypassed) is ALSO IMMEDIATELY rejected!
  let inProcessExecCalls = 0;
  const inProcServer = createCodexServer({
    store,
    home: dir,
    pluginRoot: dir,
    env,
    useDaemon: false,
    probe: async () => ({ found: true, flags: { exec: true }, warnings: [], probedAt: "now" }),
    exec: async () => { inProcessExecCalls++; return "should never run"; },
  });
  const inProcClient = new Client({ name: "inproc-agy", version: "1.0.0" });
  const [tA, tB] = InMemoryTransport.createLinkedPair();
  await inProcServer.connect(tA);
  await inProcClient.connect(tB);
  cleanups.push(async () => { await inProcClient.close(); await inProcServer.close(); });

  const blockedAgyInProc = await inProcClient.callTool({
    name: "codex_dispatch",
    arguments: {
      prompt: "Should be blocked on in-process EngineManager path when gemini is active",
      cwd: projDir,
      sandbox: "read-only",
      engine: "exec",
      session_id: "overseer-switch-1",
    },
  });
  assert.equal(blockedAgyInProc.isError, true);
  assert.match(blockedAgyInProc.content?.[0]?.text || "", /activeController=gemini/);
  assert.equal(inProcessExecCalls, 0, "In-process EngineManager must NOT execute when activeController=gemini");
  assert.equal((await new WorkOrderStore(dir).list({ scope: "all" })).length, ordersBeforeBlock);

  // HUD Overseer send is blocked when activeController=gemini
  const blockedOvSend = await inProcClient.callTool({
    name: "app_overseer_send",
    arguments: { prompt: "Do not send to AGY", cwd: projDir },
  });
  assert.equal(blockedOvSend.isError, true);
  assert.match(blockedOvSend.content?.[0]?.text || "", /Gemini 网页/);

  // Path C manual dispatch (`app_dispatch_task`) MUST STILL WORK while activeController=gemini!
  const manualDispatch = await inProcClient.callTool({
    name: "app_dispatch_task",
    arguments: {
      title: "Manual Path C check",
      prompt: "Manual HUD task",
      cwd: projDir,
      sandbox: "read-only",
      engine: "exec",
      worktree: false,
    },
  });
  assert.ok(!manualDispatch.isError, manualDispatch.content?.[0]?.text);
  assert.ok(manualDispatch.structuredContent.selectedJob?.jobId);

  // Path C reverse read-only consultation (`agy_consult`) MUST remain unchanged!
  const revServer = createAgyServer({
    store,
    home: dir,
    env: {},
    probe: async () => ({ found: true, flags: { "--print": true, "--mode": true, "--disable-slash-commands": true, "--output-format": true, plan: true }, warnings: [], probedAt: "now" }),
    run: async () => ({ stdout: JSON.stringify({ response: "reverse ok", session_id: "rev-1" }), stderr: "" }),
  });
  const revClient = new Client({ name: "rev-check", version: "1.0.0" });
  const [rA, rB] = InMemoryTransport.createLinkedPair();
  await revServer.connect(rA);
  await revClient.connect(rB);
  cleanups.push(async () => { await revClient.close(); await revServer.close(); });
  const revOut = await revClient.callTool({ name: "agy_consult", arguments: { prompt: "read-only check" } });
  assert.ok(!revOut.isError);
  assert.equal(revOut.structuredContent.status, "ok");

  // Confirm the pre-switch IN-FLIGHT AGY task finished cleanly and BOTH entries read the exact same job_id without rerun!
  let agyDoneResult = null;
  for (let i = 0; i < 60; i++) {
    const res = await web1.client.callTool({ name: "get_task_result", arguments: { job_id: inFlightAgyJobId } });
    assert.ok(!res.isError, res.content?.[0]?.text);
    if (res.structuredContent.completed) {
      agyDoneResult = res.structuredContent;
      break;
    }
    await delay(100);
  }
  assert.ok(agyDoneResult, "In-flight AGY job must finish after switching controller to gemini");
  assert.equal(agyDoneResult.status, "succeeded");
  assert.equal(agyDoneResult.execution_count, 1);

  const agySelfCheck = await agy1.client.callTool({
    name: "codex_status",
    arguments: { job_id: inFlightAgyJobId, session_id: "overseer-switch-1" },
  });
  assert.ok(!agySelfCheck.isError);
  assert.equal(agySelfCheck.structuredContent.executionCount, 1);
  assert.equal(agySelfCheck.structuredContent.serviceStatus, "succeeded");

  // =========================================================================
  // 3) Entry A (`submit_task`) now SUCCEEDS immediately; switch BACK to "agy" mid-flight!
  // =========================================================================
  const webSub = await web1.client.callTool({
    name: "submit_task",
    arguments: {
      project_id: "bridge-smoke",
      request_id: "allowed-when-gemini-1",
      goal: "Read SMOKE.md while gemini is active",
      constraints: ["Read-only"],
      acceptance_criteria: ["Return SWITCH_SMOKE_OK_77"],
    },
  });
  assert.ok(!webSub.isError, webSub.content?.[0]?.text);
  const webJobId = webSub.structuredContent.job_id;
  assert.ok(webJobId);

  // Switch back to "agy" via local daemon control while webJobId is still running!
  const switchedBack = await localClient.setController("agy");
  assert.equal(switchedBack.activeController, "agy");

  // Wait for in-flight Gemini job to complete, confirm BOTH AGY & Web can query same job_id and executionCount === 1
  let webDone = null;
  for (let i = 0; i < 60; i++) {
    const res = await web1.client.callTool({ name: "get_task_result", arguments: { job_id: webJobId } });
    assert.ok(!res.isError, res.content?.[0]?.text);
    if (res.structuredContent.completed) {
      webDone = res.structuredContent;
      break;
    }
    await delay(100);
  }
  assert.ok(webDone, "In-flight Gemini job must finish after switching back to agy");
  assert.equal(webDone.status, "succeeded");
  assert.equal(webDone.execution_count, 1);
  assert.match(webDone.summary, /SWITCH_SMOKE_OK_77/);

  const agySeesWeb = await agy1.client.callTool({
    name: "codex_status",
    arguments: { job_id: webJobId, session_id: "overseer-switch-1" },
  });
  assert.ok(!agySeesWeb.isError);
  assert.equal(agySeesWeb.structuredContent.jobId, webJobId);
  assert.equal(agySeesWeb.structuredContent.executionCount, 1);
  assert.equal(agySeesWeb.structuredContent.serviceStatus, "succeeded");

  // Verify counter shows EXACTLY 2 daemon Codex runs (1 AGY + 1 Gemini, ZERO reruns!)
  assert.equal((await readCounter(counterFile)).length, 2);

  // After switching back to "agy": Entry A is blocked again, Entry B works again!
  const blockedWebAgain = await web1.client.callTool({
    name: "submit_task",
    arguments: {
      project_id: "bridge-smoke",
      request_id: "blocked-after-switch-back",
      goal: "Should fail again under agy",
    },
  });
  assert.equal(blockedWebAgain.isError, true);
  assert.match(blockedWebAgain.content?.[0]?.text || "", /activeController=agy/);

  const agyWorksAgain = await agy1.client.callTool({
    name: "codex_dispatch",
    arguments: {
      prompt: "Allowed again under agy",
      cwd: projDir,
      sandbox: "read-only",
      session_id: "overseer-switch-1",
      wait_seconds: 10,
    },
  });
  assert.ok(!agyWorksAgain.isError, agyWorksAgain.content?.[0]?.text);
  assert.equal(agyWorksAgain.structuredContent.serviceStatus, "succeeded");

  // =========================================================================
  // 4) Persistence across full process restart
  // =========================================================================
  await localClient.setController("gemini");
  await web1.close();
  await agy1.close();
  await daemon1.stop();

  const daemon2 = await spawnDaemon({ dataDir: dir, env });
  cleanups.push(() => daemon2.stop());
  const agy2 = await connectAgyStdio({ dataDir: dir, env });
  cleanups.push(() => agy2.close());
  const web2 = await connectWeb(daemon2.started.webMcpUrl, webCred.token);
  cleanups.push(() => web2.close());

  const localClient2 = await DaemonClient.connect(dir);
  assert.equal((await localClient2.getController()).activeController, "gemini", "activeController must survive full restart");

  const agyStillBlocked = await agy2.client.callTool({
    name: "codex_dispatch",
    arguments: { prompt: "Blocked after restart", cwd: projDir, sandbox: "read-only", session_id: "overseer-switch-2" },
  });
  assert.equal(agyStillBlocked.isError, true);

  const webStillAllowed = await web2.client.callTool({
    name: "submit_task",
    arguments: { project_id: "bridge-smoke", request_id: "after-restart-1", goal: "Allowed after restart" },
  });
  assert.ok(!webStillAllowed.isError, webStillAllowed.content?.[0]?.text);
  // Wait briefly for cleanup cleanliness
  for (let i = 0; i < 60; i++) {
    const st = await web2.client.callTool({ name: "get_task_status", arguments: { job_id: webStillAllowed.structuredContent.job_id } });
    if (st.structuredContent?.status === "succeeded") break;
    await delay(100);
  }
});
