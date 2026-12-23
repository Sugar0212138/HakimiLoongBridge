import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createWebMcpLauncher } from "../../src/desktop/web-mcp-launcher.mjs";
import { ProjectRegistry } from "../../src/backend/project-registry.mjs";
import { WebAuthStore } from "../../src/backend/web-auth.mjs";

const base = "https://test.example";
async function fixture(t) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "web-mcp-launch-"));
  t.after(() => rm(dataDir, {recursive: true, force: true}));
  const repoRoot = path.resolve("test repo");
  const flags = {busy: false, meta: base, daemon: null};
  const calls = [];
  const startup = createWebMcpLauncher({
    repoRoot, dataDir, nodePath: () => "node", getDaemon: async () => flags.daemon,
    checkPort: async () => flags.busy, pause: async () => {},
    get: async url => {
      assert.match(url, /^http:\/\/127\.0\.0\.1:8787\//);
      return {ok: true, json: async () => url.endsWith("/healthz")
        ? {ok: true, transport: "streamable-http", mode: "read-only", loopbackOnly: true}
        : {resource: flags.meta + "/mcp"}};
    },
    launch: (...args) => {
      calls.push(args);
      flags.daemon = {pid: 123, health: async () => ({ok: true, webMcpUrl: "http://127.0.0.1:8787/mcp"})};
      const child = new EventEmitter();
      child.pid = 123;
      child.unref = () => {};
      return child;
    },
  });
  await writeFile(path.join(dataDir, "web-mcp-launch.json"), JSON.stringify({publicBaseUrl: base}));
  return {startup, flags, calls, dataDir, repoRoot};
}

test("checking Web MCP reports the project's grant and matched daemon without starting services or exposing credentials", async t => {
  const {startup, dataDir, calls, flags} = await fixture(t);
  const projectId = "bridge-smoke";
  await new ProjectRegistry(dataDir).register({id:projectId,rootDir:dataDir,allowedCallers:["web"]});
  const auth = new WebAuthStore(dataDir);
  const tunnel = {status:async origin=>{assert.equal(origin,base); return "matched";}};
  const check = () => startup.check(projectId,tunnel);
  await auth.issueToken({callerId:"other",allowedProjects:[projectId]});
  await auth.issueToken({callerId:"web",allowedProjects:["different"]});
  assert.deepEqual(await check(), {webMcp:"offline",tunnel:"matched",grant:"missing"});
  const {record} = await auth.issueToken({callerId:"web",allowedProjects:[projectId]});
  flags.daemon = {health:async()=>({ok:true,webMcpUrl:"http://127.0.0.1:8787/mcp"})};
  assert.deepEqual(await check(), {webMcp:"verified",tunnel:"matched",grant:"valid"});
  flags.meta = "https://other.example";
  assert.equal((await check()).webMcp,"mismatch");
  const state = await auth.readState();
  const grant = state.tokens.find(t=>t.id===record.id);
  grant.expiresAt = "2000-01-01T00:00:00.000Z";
  await writeFile(auth.file, JSON.stringify(state));
  assert.equal((await check()).grant,"expired");
  grant.revoked = true;
  await writeFile(auth.file, JSON.stringify(state));
  assert.equal((await check()).grant,"revoked");
  await assert.rejects(startup.check("unknown",tunnel),/Unregistered/);
  assert.equal(calls.length,0);
});

test("only starts a local read-only Web MCP service; coalesces clicks and reuses verified daemon", async t => {
  const {startup, calls, dataDir, repoRoot} = await fixture(t);
  const one = startup.start();
  assert.equal(one, startup.start());
  assert.deepEqual(await one, {reused: false});
  assert.deepEqual(await startup.start(), {reused: true});
  assert.equal(calls.length, 1);
  const [bin, args, opts] = calls[0];
  assert.equal(bin, "node");
  assert.deepEqual(args, [path.join(repoRoot, "scripts", "bridge-service.mjs"), "start",
    "--web-mcp", "--web-host", "127.0.0.1", "--web-port", "8787",
    "--public-base-url", base, "--data-dir", dataDir]);
  assert.equal(opts.shell, false);
  assert.equal(opts.detached, true);
});

test("does not overwrite an existing daemon or launch on an occupied port", async t => {
  const {startup, flags, calls} = await fixture(t);
  flags.daemon = {health: async () => ({ok: true, webMcpEnabled: false})};
  await assert.rejects(startup.start(), /Web MCP/);
  flags.daemon = null;
  flags.busy = true;
  await assert.rejects(startup.start(), /8787/);
  assert.equal(calls.length, 0);
});
