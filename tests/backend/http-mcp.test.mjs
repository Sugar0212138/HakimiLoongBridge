import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { JobService, readWebDispatchReceipts } from "../../src/backend/job-service.mjs";
import { createAppService } from "../../src/backend/app-service.mjs";
import { prepareGeminiMessage, finishManualTurn } from "../../src/ui/gemini-turn.mjs";
import { ProjectRegistry } from "../../src/backend/project-registry.mjs";
import { WebAuthStore } from "../../src/backend/web-auth.mjs";
import { startHttpMcpServer } from "../../src/backend/http-mcp.mjs";

const fakeCodexPath = fileURLToPath(new URL("../fixtures/fake-codex.mjs", import.meta.url));

async function createHttpFixture(t, extraEnv = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "http-mcp-test-"));
  const projDir = path.join(dir, "bridge-smoke");
  await fs.mkdir(projDir, { recursive: true });
  await fs.writeFile(path.join(projDir, "SMOKE.md"), "HTTP_MCP_SMOKE_99\nRead-only synthetic note.\n", "utf8");
  const counterFile = path.join(dir, "counter.jsonl");

  const disposables = [];
  t.after(async () => {
    for (const fn of disposables.reverse()) await fn();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const env = {
    ...process.env,
    CODEX_BINARY_PATH: fakeCodexPath,
    CODEX_HOME: path.join(dir, "codex-home"),
    FAKE_CODEX_COUNTER_FILE: counterFile,
    FAKE_CODEX_READ_FILE: "SMOKE.md",
    FAKE_CODEX_THREAD_ID: "thr-http-01",
    ...extraEnv,
  };
  delete env.AGY_CODEX_HOP;
  delete env.AGY_CODEX_CALLER;

  const projects = new ProjectRegistry(dir);
  await projects.register({
    id: "bridge-smoke",
    rootDir: projDir,
    allowedSandboxes: ["read-only"],
    markerFile: "SMOKE.md",
    expectedMarkerText: "HTTP_MCP_SMOKE_99",
  });

  const authStore = new WebAuthStore(dir);
  const alice = await authStore.issueToken({
    callerId: "gemini-alice",
    label: "Alice web",
    allowedProjects: ["bridge-smoke"],
  });
  const bob = await authStore.issueToken({
    callerId: "gemini-bob",
    label: "Bob web",
    allowedProjects: ["bridge-smoke"],
  });

  const jobService = new JobService(dir, {
    env,
    projects,
    checkGitChanges: false,
    getSecrets: () => [alice.token, bob.token, extraEnv.FAKE_CODEX_LEAK_SECRET].filter(Boolean),
  });
  await jobService.store.updateSettings({ activeController: "gemini" });
  disposables.push(() => jobService.dispose({ abortActive: true }));

  const httpServer = await startHttpMcpServer({
    dataDir: dir,
    jobService,
    authStore,
    host: "127.0.0.1",
    port: 0,
  });
  disposables.push(() => httpServer.close({ abortActive: true }));

  const connectClient = async (token) => {
    const transport = new StreamableHTTPClientTransport(new URL(httpServer.url), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    });
    const client = new Client({ name: "gemini-web-test-client", version: "1.0.0" });
    await client.connect(transport);
    return {
      client,
      transport,
      close: async () => {
        await client.close().catch(() => {});
        await transport.close().catch(() => {});
      },
    };
  };

  return { dir, projDir, counterFile, authStore, jobService, httpServer, alice, bob, connectClient };
}

test("Bridge selects new then exact Codex thread via authenticated Web MCP, with no fallback or duplicate dispatch", async t => {
  const {dir, projDir, counterFile, jobService, alice, bob, connectClient} = await createHttpFixture(t);
  const app = createAppService({store:jobService.store, engine:{}, env:jobService.options.env});
  const relay = args => app.invokeAppTool("app_project_relay", {project_id:"bridge-smoke", ...args});
  const a = await connectClient(alice.token), b = await connectClient(bob.token);
  t.after(async () => { await a.close(); await b.close(); });
  const call = (name, args, conn = a) => conn.client.callTool({name, arguments:args});
  const rejected = async (args, pattern, conn) => {
    const res = await call("submit_task", args, conn);
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, pattern);
  };
  const values = new Map();
  const storage = {getItem:k=>values.get(k), setItem:(k,v)=>values.set(k,v), removeItem:k=>values.delete(k)};
  const chat = {profile:"chrome", url:"https://gemini.google.com/app/thread"};
  const send = target => prepareGeminiMessage(storage, "bridge-smoke", "@ACBridge Web Inspect SMOKE.md", chat, target,
    codex_target => relay({codex_target}),target.mode==="resume" ? {model:"fixture-model",reasoning_effort:"medium"} : undefined);
  const params = message => {
    assert.equal(message.optionalDispatch, false);
    assert.equal(message.text.match(/@ACBridge Web/g).length, 1);
    assert.match(message.text, /submit_task.*get_task_status.*get_task_result/);
    return {...JSON.parse(message.text.split("\n\nACBridge ")[1]), goal:"Inspect SMOKE.md"};
  };
  const execute = async args => {
    const start = (await call("submit_task", args)).structuredContent;
    assert.ok(start?.job_id);
    const job = {job_id:start.job_id};
    const retry = (await call("submit_task", args)).structuredContent;
    assert.equal(retry.job_id, job.job_id);
    assert.equal(retry.deduplicated, true);
    await jobService.waitForJob(job.job_id, 8000);
    const status = (await call("get_task_status", job)).structuredContent;
    const result = (await call("get_task_result", job)).structuredContent;
    assert.equal(status.status, "succeeded", result.error);
    assert.equal(status.codex_session_id, "thr-http-01");
    assert.equal(result.codex_session_id, status.codex_session_id);
    assert.match(result.summary, /HTTP_MCP_SMOKE_99/);
    return result;
  };
  assert.deepEqual((await relay({codex_sessions:true})).codexSessions, []);
  const first = await send({mode:"new"});
  const initial = params(first);
  assert.equal(initial.resume_session_id, undefined);
  await rejected({...initial,resume_session_id:"other"}, /resume_session_id/);
  const created = await execute(initial);
  finishManualTurn(storage, first.request_id, chat);
  const id = created.codex_session_id;
  const day = path.join(jobService.options.env.CODEX_HOME, "sessions", "2026", "12", "12");
  await fs.mkdir(day, {recursive:true});
  const rollout = path.join(day, id + ".jsonl");
  const write = cwd => fs.writeFile(rollout, JSON.stringify({type:"session_meta", payload:{id,cwd}}) + "\n");
  await write(projDir);
  assert.deepEqual((await relay({codex_sessions:true})).codexSessions.map(s => s.id), [id]);
  await assert.rejects(send({mode:"resume",resume_session_id:""}), /请选择/);
  await assert.rejects(send({mode:"resume",resume_session_id:"missing"}), /不存在/);
  assert.equal(values.size, 0);
  const second = await send({mode:"resume",resume_session_id:id});
  const follow = params(second);
  assert.doesNotMatch(second.text,/fixture-model|reasoning_effort/);
  await assert.rejects(relay({codex_target:{mode:"resume",request_id:second.request_id,dispatch_key:second.dispatchKey,
    resume_session_id:id,model:"other",reasoning_effort:"high"}}),/已绑定/);
  assert.equal(follow.resume_session_id, id);
  await assert.rejects(send({mode:"new"}), /核对网页/);
  await rejected({...follow, resume_session_id:undefined}, /resume_session_id/);
  const refusal = async () => (await readWebDispatchReceipts(dir,[second])).get(second.request_id);
  assert.equal((await refusal()).status,"rejected");
  assert.equal((await refusal()).job_id,undefined);
  assert.match((await refusal()).summary,/派单参数/);
  assert.equal((await send({mode:"resume",resume_session_id:id})).request_id,second.request_id);
  await rejected({...follow, dispatch_key:"changed"}, /resume_session_id/);
  await rejected({...follow, request_id:"changed"}, /resume_session_id/);
  await rejected({...follow, resume_session_id:"unrelated"}, /resume_session_id/);
  await rejected(follow, /authorized controller/i, b);
  assert.match((await refusal()).summary,/派单参数/);
  await fs.unlink(rollout);
  assert.deepEqual((await relay({codex_sessions:true})).codexSessions,[]);
  await rejected(follow, /找不到/);
  assert.match((await refusal()).summary,/找不到指定 Codex 对话/);
  await write(dir);
  await rejected(follow, /不属于/);
  assert.match((await refusal()).summary,/无权/);
  await write(projDir);
  const resumed = await execute(follow);
  assert.equal((await refusal()).status,"succeeded");
  assert.notEqual(resumed.job_id, created.job_id);
  const later = await call("submit_task", {...follow, request_id:"later-turn-retry"});
  assert.equal(later.structuredContent.job_id, resumed.job_id);
  assert.equal(later.structuredContent.deduplicated, true);
  const receipts = await readWebDispatchReceipts(dir, [first, second]);
  assert.equal(receipts.get(second.request_id).codex_session_id, id);
  assert.equal(receipts.get(second.request_id).summary, resumed.summary);
  assert.equal(receipts.get(second.request_id).reasoning_effort,"medium");
  assert.equal(receipts.get(second.request_id).model,"fixture-model");
  const calls = (await fs.readFile(counterFile, "utf8")).trim().split(/\r?\n/).map(line=>JSON.parse(line));
  assert.deepEqual(calls.map(c=>[c.isResume, c.resumeThreadId || null, c.sandbox]), [[false,null,"read-only"],[true,id,"read-only"]]);
  assert.equal(calls[1].model,"fixture-model");
  assert.ok(calls.every(c=>c.cd.toLowerCase() === projDir.toLowerCase()));
  // Even the same registered project name cannot be used to access a different root.
  const other = path.join(dir, "other");
  await fs.mkdir(other);
  await jobService.projects.register({id:"bridge-smoke",rootDir:other});
  assert.deepEqual((await relay({codex_sessions:true})).codexSessions, []);
  await rejected({...follow,request_id:"other-root",dispatch_key:"root-change"}, /does not belong/);
  assert.equal((await call("get_task_result", {job_id:resumed.job_id})).isError,true);
  assert.equal((await jobService.listJobs()).length, 2);
});

test("HTTP MCP refuses non-loopback bind by default and rejects unauthenticated or revoked requests", async (t) => {
  const { dir, httpServer, alice, authStore } = await createHttpFixture(t);

  // Non-loopback bind refused by default
  await assert.rejects(
    startHttpMcpServer({ dataDir: dir, host: "0.0.0.0", port: 0 }),
    /Refusing to bind Web MCP server on non-loopback host/
  );

  // Missing Authorization header -> 401 with RFC 9728 WWW-Authenticate
  const unauth = await fetch(httpServer.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
  });
  assert.equal(unauth.status, 401);
  assert.match(unauth.headers.get("www-authenticate") || "", /oauth-protected-resource/);

  // Bad Host header -> 403 DNS rebinding guard
  const badToken = await fetch(httpServer.url, {
    method: "POST",
    headers: {
      Authorization: "Bearer brg_invalid_token_1234567890",
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  assert.equal(badToken.status, 401);

  // Revoke Alice's token -> immediately 401
  const revokedCount = await authStore.revokeToken(alice.record.id);
  assert.equal(revokedCount, 1);
  const afterRevoke = await fetch(httpServer.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${alice.token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  assert.equal(afterRevoke.status, 401);

  // Audit log must NEVER store the raw bearer token
  const auditRaw = await fs.readFile(path.join(dir, "remote-audit.jsonl"), "utf8");
  assert.ok(!auditRaw.includes(alice.token), "Audit log must never contain plaintext bearer token");
  assert.ok(!auditRaw.includes("brg_invalid_token_1234567890"), "Audit log must never contain submitted token");
});

test("Streamable HTTP MCP exposes exact 3 read-only tools, rejects paths/flags/unregistered projects, isolates callers, and redacts secrets", async (t) => {
  const testSecret = "TEST_SECRET_KEY_9876543210ABCDEF";
  const { dir, counterFile, jobService, alice, bob, connectClient } = await createHttpFixture(t, {
    FAKE_CODEX_DELAY_MS: "250",
    FAKE_CODEX_LEAK_SECRET: testSecret,
    FAKE_CODEX_RUN_TEST_CMD: "npm test",
  });

  const connA = await connectClient(alice.token);
  const connB = await connectClient(bob.token);
  t.after(async () => {
    await connA.close();
    await connB.close();
  });

  // 1) Tool discovery exposes ONLY the 3 read-only tools (no codex_ask, no codex_dispatch, no app_*)
  const listed = await connA.client.listTools();
  assert.deepEqual(
    listed.tools.map((tool) => tool.name).sort(),
    ["get_task_result", "get_task_status", "submit_task"]
  );

  // 2) Reject unknown / dangerous arguments (cwd, executable, shell, env, args, sandbox)
  for (const extra of [
    { cwd: "C:\\Windows" },
    { executable: "cmd.exe" },
    { shell: true },
    { env: { PATH: "x" } },
    { args: ["--danger"] },
    { sandbox: "workspace-write" },
  ]) {
    const res = await connA.client.callTool({
      name: "submit_task",
      arguments: {
        project_id: "bridge-smoke",
        request_id: "bad-extra",
        goal: "Should fail",
        ...extra,
      },
    });
    assert.equal(res.isError, true, `Expected rejection for extra args ${JSON.stringify(extra)}`);
    assert.match(res.content?.[0]?.text || "", /Invalid arguments|Unrecognized key/i);
  }
  assert.equal((await jobService.listJobs()).length, 0, "Rejected calls must not persist any jobs");

  // 3) Reject unregistered project and path-like project_id
  const unreg = await connA.client.callTool({
    name: "submit_task",
    arguments: { project_id: "RaySimGPU", request_id: "unreg-1", goal: "No access" },
  });
  assert.equal(unreg.isError, true);

  const pathProj = await connA.client.callTool({
    name: "submit_task",
    arguments: { project_id: "../escape", request_id: "path-1", goal: "No path" },
  });
  assert.equal(pathProj.isError, true);
  assert.match(pathProj.content?.[0]?.text || "", /Invalid arguments|project_id/i);
  assert.equal((await jobService.listJobs()).length, 0, "Unregistered/path project calls must not persist any jobs");

  // 4) Submit valid read-only task + disconnect client immediately; background job finishes
  const sub1 = await connA.client.callTool({
    name: "submit_task",
    arguments: {
      project_id: "bridge-smoke",
      request_id: "smoke-req-01",
      dispatch_key: "stable-smoke-exec",
      goal: "Read SMOKE.md and confirm marker",
      constraints: ["Do not modify any files"],
      acceptance_criteria: ["Return HTTP_MCP_SMOKE_99"],
    },
  });
  assert.ok(!sub1.isError, sub1.content?.[0]?.text);
  const jobId = sub1.structuredContent.job_id;
  assert.ok(jobId);

  // Duplicate submission returns SAME job_id
  const subDup = await connA.client.callTool({
    name: "submit_task",
    arguments: {
      project_id: "bridge-smoke",
      request_id: "different-web-turn",
      dispatch_key: "stable-smoke-exec",
      goal: "Read SMOKE.md and confirm marker",
      constraints: ["Do not modify any files"],
      acceptance_criteria: ["Return HTTP_MCP_SMOKE_99"],
    },
  });
  assert.equal(subDup.structuredContent.job_id, jobId);
  assert.equal(subDup.structuredContent.deduplicated, true);
  const conflict = await connA.client.callTool({
    name: "submit_task", arguments: { project_id: "bridge-smoke", request_id: "third-web-turn",
      dispatch_key: "stable-smoke-exec", goal: "different task" },
  });
  assert.equal(conflict.isError, true);
  assert.match(conflict.content[0].text, /different parameters/);

  // Close Alice's HTTP MCP client while job is running -> job must survive!
  await connA.close();

  // 5) Bob (another valid authenticated caller on same project!) MUST NOT see Alice's task!
  const bobStatus = await connB.client.callTool({
    name: "get_task_status",
    arguments: { job_id: jobId },
  });
  assert.equal(bobStatus.isError, true);
  assert.match(bobStatus.content[0].text, /not found or access denied/i);

  const bobResult = await connB.client.callTool({
    name: "get_task_result",
    arguments: { job_id: jobId },
  });
  assert.equal(bobResult.isError, true);

  // Wait for background job to finish while Alice is disconnected
  const finished = await jobService.waitForJob(jobId, 8000);
  assert.equal(finished.status, "succeeded");

  // Reconnect Alice and fetch final redacted result
  const connA2 = await connectClient(alice.token);
  t.after(() => connA2.close());

  const statusRes = await connA2.client.callTool({
    name: "get_task_status",
    arguments: { job_id: jobId },
  });
  assert.ok(!statusRes.isError);
  assert.equal(statusRes.structuredContent.status, "succeeded");
  assert.equal(statusRes.structuredContent.codex_session_id, "thr-http-01");
  assert.equal(statusRes.structuredContent.execution_count, 1);

  const finalRes = await connA2.client.callTool({
    name: "get_task_result",
    arguments: { job_id: jobId },
  });
  assert.ok(!finalRes.isError);
  const receipt = finalRes.structuredContent;
  assert.equal(receipt.completed, true);
  assert.equal(receipt.exit_code, 0);
  assert.match(receipt.summary, /HTTP_MCP_SMOKE_99/);
  assert.ok(receipt.executed_tests.includes("npm test"));
  assert.ok(!receipt.summary.includes(testSecret), "Test secret must be redacted from result");
  assert.ok(!receipt.summary.includes("topsecretpass"), "Credentialed URL password must be redacted");
  assert.ok(!receipt.summary.includes(dir), "Local private directory must not leak");

  // Confirm Codex spawned EXACTLY ONCE
  const invocations = (await fs.readFile(counterFile, "utf8")).trim().split(/\r?\n/);
  assert.equal(invocations.length, 1);
});

test("OAuth 2.1 PKCE (S256) + Dynamic Client Registration flow requires local consent code and issues working MCP token", async (t) => {
  const { httpServer, connectClient } = await createHttpFixture(t);

  // 1) Discovery endpoints
  const prm = await (await fetch(`${httpServer.baseUrl}/.well-known/oauth-protected-resource`)).json();
  assert.equal(prm.resource, `${httpServer.baseUrl}/mcp`);

  const asm = await (await fetch(`${httpServer.baseUrl}/.well-known/oauth-authorization-server`)).json();
  assert.equal(asm.registration_endpoint, `${httpServer.baseUrl}/oauth/register`);
  assert.ok(asm.code_challenge_methods_supported.includes("S256"));

  // 2) Dynamic client registration (RFC 7591)
  const regResp = await fetch(asm.registration_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Gemini Web Test",
      redirect_uris: ["https://gemini.google.com/oauth/callback"],
    }),
  });
  assert.equal(regResp.status, 201);
  const client = await regResp.json();
  assert.ok(client.client_id);

  // 3) Generate PKCE verifier + challenge
  const codeVerifier = crypto.randomBytes(40).toString("base64url");
  const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");

  // Wrong local consent code MUST be rejected
  const badAuth = await fetch(asm.authorization_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    redirect: "manual",
    body: JSON.stringify({
      client_id: client.client_id,
      redirect_uri: "https://gemini.google.com/oauth/callback",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      projects: "bridge-smoke",
      consent_code: "wrong-code",
      state: "xyz",
    }),
  });
  assert.equal(badAuth.status, 403);

  // Valid local consent code issues single-use authorization code via 302 redirect
  const okAuth = await fetch(asm.authorization_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    redirect: "manual",
    body: JSON.stringify({
      client_id: client.client_id,
      redirect_uri: "https://gemini.google.com/oauth/callback",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      projects: "bridge-smoke",
      consent_code: httpServer.oauthConsentCode,
      state: "xyz",
    }),
  });
  assert.equal(okAuth.status, 302);
  const redirectUrl = new URL(okAuth.headers.get("location"));
  const code = redirectUrl.searchParams.get("code");
  assert.equal(redirectUrl.searchParams.get("state"), "xyz");
  assert.ok(code);

  // 4) Exchange code + PKCE verifier for Bearer token
  const tokResp = await fetch(asm.token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_type: "authorization_code",
      code,
      client_id: client.client_id,
      redirect_uri: "https://gemini.google.com/oauth/callback",
      code_verifier: codeVerifier,
    }),
  });
  assert.equal(tokResp.status, 200);
  const tok = await tokResp.json();
  assert.equal(tok.token_type, "Bearer");
  assert.ok(tok.access_token);

  // 5) Use OAuth-issued Bearer token to connect MCP client and discover tools
  const conn = await connectClient(tok.access_token);
  t.after(() => conn.close());
  const tools = await conn.client.listTools();
  assert.deepEqual(
    tools.tools.map((x) => x.name).sort(),
    ["get_task_result", "get_task_status", "submit_task"]
  );
});

test("OAuth /oauth/register accepts 6 valid HTTPS redirect_uris (limit 10), enforces per-URI validation and exact authorize match", async (t) => {
  const { httpServer } = await createHttpFixture(t);
  const sixUris = Array.from({ length: 6 }, (_, i) => `https://client.example.com/oauth/callback/${i + 1}`);

  // 1) 6 valid HTTPS redirect URIs register cleanly
  const okReg = await fetch(`${httpServer.baseUrl}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Multi-Callback Client",
      redirect_uris: sixUris,
    }),
  });
  assert.equal(okReg.status, 201);
  const client = await okReg.json();
  assert.ok(client.client_id);
  assert.deepEqual(client.redirect_uris, sixUris);

  // 2) >10 redirect URIs still rejected
  const elevenUris = Array.from({ length: 11 }, (_, i) => `https://client.example.com/oauth/callback/${i + 1}`);
  const tooManyReg = await fetch(`${httpServer.baseUrl}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Too Many Callbacks",
      redirect_uris: elevenUris,
    }),
  });
  assert.equal(tooManyReg.status, 400);
  const tooManyBody = await tooManyReg.json();
  assert.match(tooManyBody.error, /1\.\.10/);

  // 3) Per-URI validation remains enforced (non-localhost http:// rejected)
  const badUriReg = await fetch(`${httpServer.baseUrl}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Invalid Callback Client",
      redirect_uris: [...sixUris.slice(0, 5), "http://evil.example.com/oauth/callback"],
    }),
  });
  assert.equal(badUriReg.status, 400);

  // 4) Authorization enforces exact match against the registered redirect_uris
  const codeVerifier = crypto.randomBytes(40).toString("base64url");
  const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");

  const getUnregistered = await fetch(
    `${httpServer.baseUrl}/oauth/authorize?client_id=${encodeURIComponent(client.client_id)}&redirect_uri=${encodeURIComponent("https://client.example.com/oauth/callback/6?extra=1")}&code_challenge=${encodeURIComponent(codeChallenge)}&code_challenge_method=S256`
  );
  assert.equal(getUnregistered.status, 400);

  const postUnregistered = await fetch(`${httpServer.baseUrl}/oauth/authorize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    redirect: "manual",
    body: JSON.stringify({
      client_id: client.client_id,
      redirect_uri: "https://client.example.com/oauth/callback/7",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      projects: "bridge-smoke",
      consent_code: httpServer.oauthConsentCode,
    }),
  });
  assert.equal(postUnregistered.status, 400);

  const postRegisteredSixth = await fetch(`${httpServer.baseUrl}/oauth/authorize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    redirect: "manual",
    body: JSON.stringify({
      client_id: client.client_id,
      redirect_uri: sixUris[5],
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      projects: "bridge-smoke",
      consent_code: httpServer.oauthConsentCode,
      state: "ok-6",
    }),
  });
  assert.equal(postRegisteredSixth.status, 302);
  const loc = new URL(postRegisteredSixth.headers.get("location"));
  assert.equal(`${loc.origin}${loc.pathname}`, sixUris[5]);
  assert.equal(loc.searchParams.get("state"), "ok-6");
  assert.ok(loc.searchParams.get("code"));
});
