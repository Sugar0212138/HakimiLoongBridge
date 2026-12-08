import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildProtocolIndexFromSchemas, detectProtocolDrift, loadOrProbeCodexProtocol } from "../../src/backend/codex-protocol.mjs";
import { AppServer } from "../../src/backend/engine-appserver.mjs";
import { createAppService } from "../../src/backend/app-service.mjs";
import { Storage } from "../../src/backend/storage.mjs";

function fields(names, required = []) {
  return { type: "object", properties: Object.fromEntries(names.map(name => [name, {}])), required };
}
function request(name, params) {
  return { properties: { method: { enum: [name] }, params } };
}
const requests = {
  definitions: { Fork: fields(["threadId", "ephemeral"], ["threadId"]) },
  oneOf: [
    request("thread/fork", { anyOf: [{ $ref: "#/definitions/Fork" }, { type: "null" }] }),
    request("thread/goal/set", fields(["threadId", "objective", "origin", "status"])),
    request("thread/goal/clear", fields(["threadId", "origin"])),
    request("turn/steer", fields(["threadId", "input", "expectedTurnId"])),
    request("thread/compact/start", fields(["threadId"])),
    request("account/rateLimits/read"),
    request("review/start", fields(["threadId", "target"])),
    request("thread/unsubscribe", fields(["threadId"])),
  ],
};
const notifications = {
  $defs: { started: { properties: { method: { const: "item/started" } } } },
  oneOf: [request("turn/completed"), { $ref: "#/$defs/started" }],
};
const flags = { goal: true, forkBtw: true, steer: true, compact: true, rateLimits: true, review: true };
const binary = { path: "/tools/codex", mtimeMs: 12.25 };

async function storeDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-protocol-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}
async function writeSchemas(dir) {
  await Promise.all([["ClientRequest", requests], ["ServerNotification", notifications]].map(([name, schema]) =>
    fs.writeFile(path.join(dir, name + ".json"), JSON.stringify(schema))));
}

test("indexes method params through local references and nullable envelopes", () => {
  const index = buildProtocolIndexFromSchemas(requests, notifications);
  assert.deepEqual(index.methods["thread/fork"], { required: ["threadId"], properties: ["ephemeral", "threadId"] });
  assert.deepEqual(index.methods["account/rateLimits/read"], { required: [], properties: [] });
  assert.deepEqual(index.notifications, ["item/started", "turn/completed"]);
  assert.deepEqual(index.capabilities, flags);
});

test("drift identifies missing core RPCs, renamed parameters and new mandatory inputs", () => {
  const changed = structuredClone(requests);
  changed.definitions.Fork = fields(["threadId", "temporary"]);
  changed.oneOf = changed.oneOf.filter(entry => entry.properties.method.enum[0] !== "thread/goal/clear");
  changed.oneOf.push(request("model/list", fields(["cursor"], ["cursor"])));
  const index = buildProtocolIndexFromSchemas(changed, notifications);
  const drift = detectProtocolDrift(index);
  assert.deepEqual(drift.missingRequired, ["initialize", "thread/start", "thread/resume", "turn/start", "turn/interrupt"]);
  assert.deepEqual(drift.driftedParams, ["model/list.cursor (required by server)", "thread/fork.ephemeral"]);
  assert.deepEqual(drift.availableOptional, ["thread/goal/set", "turn/steer", "thread/compact/start", "account/rateLimits/read", "review/start"]);
  assert.deepEqual(index.capabilities, { ...flags, goal: false, forkBtw: false });
  assert.ok(drift.warnings.some(line => line.includes("thread/fork.ephemeral")));
  const changedGoal = structuredClone(requests);
  changedGoal.oneOf[1] = request("thread/goal/set", fields(["threadId"]));
  assert.deepEqual(detectProtocolDrift(buildProtocolIndexFromSchemas(changedGoal, notifications)).driftedParams,
    ["thread/goal/set.objective", "thread/goal/set.status", "thread/goal/set.origin"]);
});

test("shares concurrent probes, restores the disk index, invalidates on path or mtime, and refreshes", async t => {
  const dir = await storeDir(t), cold = await storeDir(t), dirs = [];
  const options = { env: { TEST: "yes" }, caller: "codex", run: async (_binary, args, opts) => {
    dirs.push(args.at(-1));
    assert.deepEqual(args.slice(0, -1), ["app-server", "generate-json-schema", "--out"]);
    assert.equal(opts.env.TEST, "yes");
    assert.equal(opts.caller, "codex");
    assert.ok(opts.timeout > 0);
    await writeSchemas(args.at(-1));
  } };
  const load = (root = dir, bin = binary, opts = options) => loadOrProbeCodexProtocol(root, bin, opts);
  const [first, concurrent] = await Promise.all([load(), load()]);
  assert.deepEqual(first, concurrent);
  assert.deepEqual(first.index.capabilities, flags);
  assert.equal(dirs.length, 1);
  await fs.copyFile(path.join(dir, "codex-protocol-cache.json"), path.join(cold, "codex-protocol-cache.json"));
  assert.deepEqual(await load(cold), first);
  assert.equal(dirs.length, 1);
  const updated = { ...binary, mtimeMs: 12.75 };
  await load(cold, updated);
  await load(cold, updated);
  assert.equal(dirs.length, 2);
  const moved = { ...updated, path: "/other/codex" };
  await load(cold, moved);
  await load(cold, moved, { ...options, refresh: true });
  assert.equal(dirs.length, 4);
  for (const tmp of dirs) await assert.rejects(fs.access(tmp), { code: "ENOENT" });
});

test("unsupported, timed-out and malformed schema probes cache an unverified fallback", async t => {
  for (const failure of ["unknown subcommand", "CLI timed out", "malformed"]) {
    const dir = await storeDir(t);
    let calls = 0, tmp;
    const run = async (_binary, args) => {
      calls++;
      tmp = args.at(-1);
      if (failure !== "malformed") throw new Error(failure);
      await writeSchemas(tmp);
      await fs.writeFile(path.join(tmp, "ClientRequest.json"), "{}");
    };
    const result = await loadOrProbeCodexProtocol(dir, binary, { run });
    assert.equal(result.index, null);
    assert.equal(result.drift, null);
    assert.deepEqual(result.capabilities, { goal: false, forkBtw: false, steer: false, compact: false, rateLimits: false, review: false });
    await assert.rejects(fs.access(tmp), { code: "ENOENT" });
    const cold = await storeDir(t);
    await fs.copyFile(path.join(dir, "codex-protocol-cache.json"), path.join(cold, "codex-protocol-cache.json"));
    assert.deepEqual(await loadOrProbeCodexProtocol(cold, binary, { run }), result);
    assert.equal(calls, 1);
  }
});

test("optionalRpc skips known absence and survives RPC rejection and actual timeout", async () => {
  const app = new AppServer({ protocol: { methods: {} } });
  let sends = 0;
  app.send = () => { sends++; };
  const skipped = await app.optionalRpc("review/start", {});
  assert.equal(skipped.skipped, true);
  assert.match(skipped.reason, /review\/start/);
  assert.equal(sends, 0);
  app.protocol = undefined;
  app.child = {};
  const child = app.child;
  const reply = await app.optionalRpc("review/start", {}, { timeout: 5, stopOnTimeout: true });
  assert.equal(reply.ok, false);
  assert.match(reply.error.message, /timeout/);
  assert.equal(sends, 1);
  assert.equal(app.pending.size, 0);
  assert.equal(app.child, child);
  const error = new Error("Method not found");
  app.rpc = async () => { throw error; };
  assert.deepEqual(await app.optionalRpc("review/start", {}), { ok: false, error });
  app.rpc = async () => ({ accepted: true });
  assert.deepEqual(await app.optionalRpc("review/start", {}), { ok: true, result: { accepted: true } });
});

test("run gates /goal clear from disk and accepts a per-turn index override", async t => {
  const dir = await storeDir(t), cold = await storeDir(t);
  await loadOrProbeCodexProtocol(dir, binary, { run: async (_bin, args) => {
    await writeSchemas(args.at(-1));
    await fs.writeFile(path.join(args.at(-1), "ClientRequest.json"),
      JSON.stringify({ oneOf: [request("thread/start", fields(["cwd"]))] }));
  } });
  await fs.copyFile(path.join(dir, "codex-protocol-cache.json"), path.join(cold, "codex-protocol-cache.json"));
  const app = new AppServer(), sent = [], events = [];
  app.binary = binary;
  app.connect = async () => {};
  app.rpc = async (method, params, opts) => {
    sent.push(method);
    if (method === "thread/start") return { thread: { id: "t" } };
    if (method === "thread/goal/clear") {
      assert.deepEqual(params, { threadId: "t", origin: "user" });
      assert.equal(opts.stopOnTimeout, false);
      return {};
    }
    assert.equal(method, "turn/start");
    assert.equal(params.input[0].text, "/goal clear");
    app.emit("notification", { method: "constructor", params: { threadId: "t" } });
    app.emit("notification", { method: "thread/unknownFutureEvent", params: { threadId: "t" } });
    app.emit("notification", { method: "turn/completed", params: { threadId: "t", turn: { id: "r", status: "completed" } } });
    return { turn: { id: "r" } };
  };
  const ctx = { dir: cold, cap: binary, signal: new AbortController().signal, onThread() {}, onSubmitted() {},
    onEvent(kind, message) { events.push(message); } };
  await app.run({}, "/goal clear", ctx);
  assert.deepEqual(sent, ["thread/start", "turn/start"]);
  assert.match(events[0], /不可用/);
  sent.length = 0;
  await app.run({}, "/goal clear", { ...ctx, protocol: buildProtocolIndexFromSchemas(requests, notifications) });
  assert.deepEqual(sent, ["thread/start", "thread/goal/clear", "turn/start"]);
  assert.match(events[1], /已清除/);
});

test("a cold snapshot completes during generation, then shares drift and capability flags with health", async t => {
  const dir = await storeDir(t);
  let release, calls = 0, found = true, appServer = true;
  const gate = new Promise(resolve => { release = resolve; });
  const service = createAppService({
    store: new Storage(dir), home: dir, env: {},
    boards: { sessions: () => [] }, workOrders: { list: () => [] }, friction: { list: () => [] },
    overseer: { list: () => [] }, engine: { app: {}, info: () =>
      ({ configuredMode: "auto", activeDriver: "none", state: "idle", runningJobs: 0 }) },
    probe: async name => ({ ...binary, found: name === "agy" || found, probedAt: "", warnings: [],
      flags: { "app-server": appServer, "--mode": true, "--disable-slash-commands": true } }),
    run: async (_bin, args) => { calls++; await gate; await writeSchemas(args.at(-1)); },
  });
  found = false;
  assert.equal((await service.health()).codexProtocol, undefined);
  found = true;
  appServer = false;
  assert.equal((await service.health()).codexProtocol, undefined);
  assert.equal(calls, 0);
  appServer = true;
  try {
    assert.equal((await service.snapshot()).codexCapabilities, undefined);
    assert.equal((await service.health()).codexProtocol, undefined);
  } finally { release(); }
  await loadOrProbeCodexProtocol(dir, binary);
  const report = await service.health();
  assert.equal(report.status, "degraded");
  assert.ok(report.codexProtocol.driftWarnings.some(w => w.includes("initialize")));
  assert.equal(report.codexProtocol.goal, true);
  assert.deepEqual((await service.snapshot()).codexCapabilities, report.codexProtocol);
  assert.equal(calls, 1);
});
