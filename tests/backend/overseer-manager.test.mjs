import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { HOP_ENV_VAR, BRIDGE_CALLER_ENV_VAR, normalizeTokenUsage } from "../../src/shared/schemas.mjs";
import { OverseerManager, parseAgyConversationsOutput, parseAgyModelsOutput, parseAgyUsageOutput } from "../../src/backend/overseer-manager.mjs";
import { parseCodexRateLimits, readCachedCodexModels, readCodexQuota } from "../../src/backend/local-sessions.mjs";
import { createAppService } from "../../src/backend/app-service.mjs";
import { BoardStore } from "../../src/backend/board-store.mjs";
import { EngineManager } from "../../src/backend/engine-manager.mjs";
import { FrictionStore } from "../../src/backend/friction-store.mjs";
import { Storage } from "../../src/backend/storage.mjs";
import { WorkOrderStore } from "../../src/backend/work-orders.mjs";

function makeFakeChild() {
  return Object.assign(new EventEmitter(), {
    pid: 999999,
    exitCode: null,
    signalCode: null,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill() {
      this.signalCode = "SIGTERM";
      this.stdout.end();
      this.stderr.end();
      this.emit("close", null, "SIGTERM");
    },
  });
}

test("normalizeTokenUsage captures agy cache_read_tokens and thinking_tokens", () => {
  const usage = normalizeTokenUsage(
    { input_tokens: 10538, output_tokens: 23, thinking_tokens: 21, cache_read_tokens: 4200, total_tokens: 10561 },
    { source: "agy" }
  );
  assert.equal(usage.inputTokens, 10538);
  assert.equal(usage.cachedInputTokens, 4200);
  assert.equal(usage.outputTokens, 23);
  assert.equal(usage.reasoningOutputTokens, 21);
  assert.equal(usage.totalTokens, 10561);
  assert.equal(usage.source, "agy");
});

test("OverseerManager enforces hop=0, streams agy NDJSON, resumes with -r, and accumulates tokens", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "overseer-mgr-"));
  const spawns = [];
  const cap = { found: true, path: "agy.exe", binaryKind: "exe", flags: { "--print": true, "--output-format": true, "-r": true } };

  const blocked = new OverseerManager(dir, { env: { [HOP_ENV_VAR]: "1" }, probe: async () => cap });
  await assert.rejects(blocked.send({ cwd: dir, prompt: "hello" }), /hop=0/);

  const mgr = new OverseerManager(dir, {
    env: {},
    probe: async () => cap,
    spawnAgy: async (_binary, argv, opts) => {
      spawns.push({ argv, opts });
      const child = makeFakeChild();
      const round = spawns.length;
      child.stdin.resume();
      child.stdin.once("finish", () => {
        if (round === 1) {
          child.stdout.write("warning: harmless banner\n");
          child.stdout.write(JSON.stringify({ event: "init", conversation_id: "agy-conv-123" }) + "\n");
          child.stdout.write(
            JSON.stringify({
              event: "step_update",
              step_update: { conversation_id: "agy-conv-123", step_type: "tool_call", tool_name: "codex_dispatch", state: "ACTIVE" },
            }) + "\n"
          );
          child.stdout.write(
            JSON.stringify({
              event: "step_update",
              step_update: { conversation_id: "agy-conv-123", step_type: "agent_response", text_delta: "已派发 WO-001" },
            }) + "\n"
          );
          child.stdout.write(
            JSON.stringify({
              event: "result",
              result: {
                conversation_id: "agy-conv-123",
                status: "SUCCESS",
                response: "已派发 WO-001 并核查完成。",
                usage: { input_tokens: 1000, cache_read_tokens: 300, output_tokens: 80, thinking_tokens: 20, total_tokens: 1080 },
              },
            }) + "\n"
          );
        } else {
          child.stdout.write(
            JSON.stringify({
              event: "result",
              result: {
                conversation_id: "agy-conv-123",
                status: "SUCCESS",
                response: "第二轮复核通过。",
                usage: { input_tokens: 500, cache_read_tokens: 200, output_tokens: 40, thinking_tokens: 10, total_tokens: 540 },
              },
            }) + "\n"
          );
        }
        child.exitCode = 0;
        child.stdout.end();
        child.stderr.end();
        child.emit("close", 0, null);
      });
      return child;
    },
  });
  t.after(async () => {
    await mgr.dispose();
    await fs.rm(dir, { recursive: true, force: true });
  });

  // Round 0: new Overseer conversation with proxy_url injection
  const started = await mgr.send({ cwd: dir, prompt: "重构并让 Codex 跑测试", mode: "auto", proxy_url: "http://127.0.0.1:7890" });
  assert.equal(started.id, "OV-001");
  await mgr.live.get(started.id)?.done;

  assert.equal(spawns.length, 1);
  assert.equal(spawns[0].opts.env[HOP_ENV_VAR], "0");
  assert.equal(spawns[0].opts.env[BRIDGE_CALLER_ENV_VAR], undefined);
  assert.equal(spawns[0].opts.env.HTTP_PROXY, "http://127.0.0.1:7890");
  assert.equal(spawns[0].opts.env.HTTPS_PROXY, "http://127.0.0.1:7890");
  assert.equal(spawns[0].opts.env.http_proxy, "http://127.0.0.1:7890");
  assert.equal(spawns[0].opts.env.https_proxy, "http://127.0.0.1:7890");
  assert.ok(spawns[0].argv.includes("--output-format"));
  assert.ok(spawns[0].argv.includes("stream-json"));
  assert.match(spawns[0].argv.at(-1), new RegExp(started.sessionId));

  const afterR1 = await mgr.get("OV-001");
  assert.equal(afterR1.status, "completed");
  assert.equal(afterR1.conversationId, "agy-conv-123");
  assert.equal(afterR1.turns.length, 1);
  assert.equal(afterR1.turns[0].response, "已派发 WO-001 并核查完成。");
  assert.ok(afterR1.turns[0].steps.some((s) => s.includes("codex_dispatch")));
  assert.equal(afterR1.tokenUsage.totalTokens, 1080);
  assert.equal(afterR1.tokenUsage.cachedInputTokens, 300);
  assert.equal(afterR1.tokenUsage.reasoningOutputTokens, 20);
  assert.equal(afterR1.turns[0].adapterVersion,"1.0.0");
  const {createDesktopPlugins}=await import("../../src/desktop/desktop-plugins.mjs");
  const plugins=createDesktopPlugins(dir);
  const disabled=await plugins.manage({op:"set",id:"bridge.agy",enabled:false,expected:0});
  await assert.rejects(mgr.send({thread_id:"OV-001",prompt:"blocked"}),{code:"PLUGIN_OFF"});
  assert.equal((await mgr.get("OV-001")).turns.length,1);
  assert.equal(spawns.length,1);
  await plugins.manage({op:"set",id:"bridge.agy",enabled:true,expected:disabled.revision});
  await plugins.close();

  // Round 1: follow-up resumes with -r agy-conv-123 without repeating preamble
  await mgr.send({ thread_id: "OV-001", prompt: "再核查一下边界测试" });
  await mgr.live.get("OV-001")?.done;

  assert.equal(spawns.length, 2);
  const rIdx = spawns[1].argv.indexOf("-r");
  assert.ok(rIdx >= 0 && spawns[1].argv[rIdx + 1] === "agy-conv-123");
  assert.equal(spawns[1].argv.at(-1), "再核查一下边界测试");

  const afterR2 = await mgr.get("OV-001");
  assert.equal(afterR2.turns.length, 2);
  assert.equal(afterR2.turns[1].response, "第二轮复核通过。");
  assert.equal(afterR2.tokenUsage.totalTokens, 1620);
});

test("app_overseer_send, app_overseer_abort, and app_overseer_delete work end-to-end through app-service", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "overseer-app-"));
  const store = new Storage(dir);
  const boards = new BoardStore(dir);
  const workOrders = new WorkOrderStore(dir);
  const friction = new FrictionStore(dir);
  const engine = new EngineManager(store, { env: {}, workOrders, home: dir, probe: async () => ({ flags: { exec: true } }) });
  let releaseChild;
  const overseer = new OverseerManager(dir, {
    env: {},
    probe: async () => ({ found: true, path: "agy.exe", binaryKind: "exe", flags: { "--print": true, "--output-format": true, "-r": true } }),
    spawnAgy: async () => {
      const child = makeFakeChild();
      child.stdin.resume();
      releaseChild = () => {
        child.exitCode = 0;
        child.stdout.end();
        child.stderr.end();
        child.emit("close", 0, null);
      };
      return child;
    },
  });
  t.after(async () => {
    releaseChild?.();
    await Promise.allSettled([engine.dispose(), overseer.dispose()]);
    await fs.rm(dir, { recursive: true, force: true });
  });

  const service = createAppService({
    store,
    boards,
    workOrders,
    friction,
    engine,
    overseer,
    home: dir,
    openTerminal: async () => ({ launched: true }),
    health: async () => ({ status: "ok", codex: { warnings: [] }, agy: { warnings: [] }, localSessions: {}, reverseBridge: { logEntries: 0 } }),
  });

  const startedSnap = await service.invokeAppTool("app_overseer_send", {
    cwd: dir,
    prompt: "长任务分析",
    proxy_url: "http://127.0.0.1:7890",
  });
  assert.equal(startedSnap.settings.proxyUrl, "http://127.0.0.1:7890");
  assert.equal(startedSnap.overseerThreads.length, 1);
  assert.equal(startedSnap.overseerThreads[0].status, "running");
  assert.equal(startedSnap.counts.overseerRunning, 1);
  await assert.rejects(
    service.invokeAppTool("app_update_settings", { proxyUrl: "not a valid url" }),
    /Invalid proxy URL/
  );

  await assert.rejects(
    service.invokeAppTool("app_overseer_delete", { thread_id: startedSnap.overseerThreads[0].id }),
    /中断/
  );

  const abortedSnap = await service.invokeAppTool("app_overseer_abort", { thread_id: startedSnap.overseerThreads[0].id });
  assert.equal(abortedSnap.overseerThreads[0].status, "aborted");
  assert.equal(abortedSnap.counts.overseerRunning, 0);

  const deletedSnap = await service.invokeAppTool("app_overseer_delete", { thread_id: startedSnap.overseerThreads[0].id });
  assert.equal(deletedSnap.overseerThreads.length, 0);
});

test("model discovery parses agy models output, reads cached Codex models, and persists overseer defaults", async (t) => {
  const parsed = parseAgyModelsOutput(
    "Fetching available models...\ngemini-4-neon-xhigh\tGemini 4 Neon (XHigh)\nclaude-opus-5-5-high\tClaude Opus 5.5 (High)\n"
  );
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].id, "gemini-4-neon-xhigh");
  assert.equal(parsed[0].displayName, "Gemini 4 Neon (XHigh)");
  assert.ok(parsed[0].efforts.includes("xhigh"));

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-models-"));
  await fs.writeFile(
    path.join(dir, "models_cache.json"),
    JSON.stringify({
      models: [
        { slug: "gpt-6.2-astra", display_name: "GPT-6.2-Astra", visibility: "list", supported_reasoning_levels: [{ effort: "high" }, { effort: "max" }, { effort: "ultra" }] },
        { slug: "hidden-internal", display_name: "Hidden", visibility: "hide", supported_reasoning_levels: [{ effort: "low" }] },
      ],
    })
  );
  const codexModels = await readCachedCodexModels(dir);
  assert.equal(codexModels.length, 1);
  assert.equal(codexModels[0].id, "gpt-6.2-astra");
  assert.deepEqual(codexModels[0].efforts, ["high", "max", "ultra"]);

  const store = new Storage(dir);
  const boards = new BoardStore(dir);
  const workOrders = new WorkOrderStore(dir);
  const friction = new FrictionStore(dir);
  const engine = new EngineManager(store, { workOrders, friction });
  let capturedArgv = [];
  const overseer = new OverseerManager(dir, {
    store,
    env: {},
    probe: async () => ({ found: true, path: "agy.exe", binaryKind: "exe", flags: { "--print": true, "--output-format": true, "-r": true } }),
    spawnAgy: async (_cap, argv) => {
      capturedArgv = [...argv];
      const child = makeFakeChild();
      child.stdin.once("finish", () => {
        if (argv[0]==="models") {
          child.stdout.end("Fetching available models...\ngemini-4-neon-xhigh\tGemini Neon (XHigh)\ngemini-helium-high\tGemini Helium (High)\n");
          child.emit("close",0,null);
          return;
        }
        child.stdout.end(`${JSON.stringify({ event: "result", result: { conversation_id: "c-1", status: "SUCCESS", response: "ok" } })}\n`);
        child.emit("close", 0, null);
      });
      return child;
    },
  });
  t.after(async () => {
    await Promise.allSettled([engine.dispose(), overseer.dispose()]);
    await fs.rm(dir, { recursive: true, force: true });
  });

  const service = createAppService({
    store,
    boards,
    workOrders,
    friction,
    engine,
    overseer,
    home: dir,
    openTerminal: async () => ({ launched: true }),
    health: async () => ({ status: "ok", codex: { warnings: [] }, agy: { found: true, warnings: [] }, localSessions: {}, reverseBridge: { logEntries: 0 } }),
  });

  await overseer.refreshModels({});
  assert.deepEqual(capturedArgv,["models"]);
  const helium = overseer.getCachedModels().find(m=>m.displayName==="Gemini Helium (High)");
  assert.equal(helium.id,"gemini-helium-high");
  const updated = await service.invokeAppTool("app_update_settings", {
    model: "gpt-6.2-astra",
    reasoningEffort: "max",
    overseerModel: helium.id,
    overseerEffort: "xhigh",
  });
  assert.equal(updated.settings.model, "gpt-6.2-astra");
  assert.equal(updated.settings.reasoningEffort, "max");
  assert.equal(updated.settings.overseerModel, helium.id);
  assert.equal(updated.settings.overseerEffort, "xhigh");
  assert.equal(updated.models[0].id, "gpt-6.2-astra");
  assert.equal(updated.overseerModels[0].id, "gemini-4-neon-xhigh");

  const snapAfter = await service.invokeAppTool("app_overseer_send", { cwd: dir, prompt: "test default model" });
  await overseer.live.get(snapAfter.overseerThreads[0].id)?.done;
  assert.equal(snapAfter.overseerThreads[0].model, helium.id);
  assert.equal(snapAfter.overseerThreads[0].effort, "xhigh");
  assert.equal(capturedArgv[capturedArgv.indexOf("--model")+1], "gemini-helium-high");
  assert.ok(capturedArgv.includes("--effort") && capturedArgv.includes("xhigh"));
});

test("quota telemetry parses agy usage, tail-reads Codex rollout rate_limits, and populates snapshot.quotaSummary", async (t) => {
  const sampleUsage = [
    "Fetching usage...",
    "Gemini Models\tWeekly Limit Remaining\t71%\t2026-12-13T06:07:33Z",
    "Gemini Models\tFive Hour Limit Remaining\t53%\t2026-12-06T16:07:33Z",
    "Claude and GPT models\tWeekly Limit Remaining\t100%\t1970-01-01T00:00:00Z",
    "Claude and GPT models\tFive Hour Limit Remaining\t100%\t1970-01-01T00:00:00Z",
  ].join("\n");
  const agyWindows = parseAgyUsageOutput(sampleUsage);
  assert.equal(agyWindows.length, 4);
  assert.equal(agyWindows[0].label, "Gemini · 5小时限额");
  assert.equal(agyWindows[0].remainingPercent, 53);
  assert.equal(agyWindows[0].resetAt, "2026-12-06T16:07:33.000Z");
  assert.equal(agyWindows[1].label, "Gemini · 周限额");
  assert.equal(agyWindows[1].remainingPercent, 71);
  assert.equal(agyWindows[2].label, "Claude / GPT · 5小时限额");
  assert.equal(agyWindows[2].remainingPercent, 100);
  assert.equal(agyWindows[2].resetAt, undefined);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-quota-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const dayDir = path.join(dir, "sessions", "2026", "12", "06");
  await fs.mkdir(dayDir, { recursive: true });
  const padLine = JSON.stringify({ type: "event_msg", payload: { pad: "x".repeat(4000) } }) + "\n";
  const rateLimitLine =
    JSON.stringify({
      type: "event_msg",
      payload: {
        type: "token_count",
        rate_limits: {
          primary: { used_percent: 87, window_minutes: 10080, resets_at: 1796889292 },
          secondary: { used_percent: 25, window_minutes: 300, resets_at: 1796600000 },
        },
      },
    }) + "\n";
  // >160 KB file proves tail reading works without reading whole file from start
  await fs.writeFile(path.join(dayDir, "rollout-large.jsonl"), padLine.repeat(42) + rateLimitLine);

  const codexWindows = await readCodexQuota(dir);
  assert.equal(codexWindows.length, 2);
  assert.equal(codexWindows[0].label, "Codex · 周限额");
  assert.equal(codexWindows[0].remainingPercent, 13);
  assert.equal(codexWindows[0].resetAt, new Date(1796889292 * 1000).toISOString());
  assert.equal(codexWindows[1].label, "Codex · 5小时限额");
  assert.equal(codexWindows[1].remainingPercent, 75);

  const store = new Storage(dir);
  const boards = new BoardStore(dir);
  const workOrders = new WorkOrderStore(dir);
  const friction = new FrictionStore(dir);
  const engine = new EngineManager(store, { workOrders, friction });
  const overseer = new OverseerManager(dir, {
    store,
    env: {},
    fetchUsage: async () => sampleUsage,
  });
  t.after(() => Promise.allSettled([engine.dispose(), overseer.dispose()]));

  const service = createAppService({
    store,
    boards,
    workOrders,
    friction,
    engine,
    overseer,
    home: dir,
    openTerminal: async () => ({ launched: true }),
    health: async () => ({ status: "ok", codex: { warnings: [] }, agy: { found: true, warnings: [] }, localSessions: {}, reverseBridge: { logEntries: 0 } }),
  });

  await overseer.refreshQuota({});
  const snap = await service.invokeAppTool("app_get_snapshot", {});
  assert.ok(snap.quotaSummary);
  assert.equal(snap.quotaSummary.agy.length, 4);
  assert.equal(snap.quotaSummary.agy[0].remainingPercent, 53);
  assert.equal(snap.quotaSummary.codex.length, 2);
  assert.equal(snap.quotaSummary.codex[0].remainingPercent, 13);
  assert.ok(snap.quotaSummary.updatedAt);
});

test("live Codex app-server rateLimits overrides stale rollout files and resumed older-day rollouts are scanned", async (t) => {
  // 1. parseCodexRateLimits handles app-server RPC payload with windowDurationMins + rateLimits envelope
  const futureEpoch = Math.floor(Date.now() / 1000) + 86400;
  const parsedLive = parseCodexRateLimits({
    rateLimits: {
      limitId: "codex",
      primary: { usedPercent: 93, windowDurationMins: 10080, resetsAt: futureEpoch },
      secondary: null,
    },
  });
  assert.equal(parsedLive.length, 1);
  assert.equal(parsedLive[0].label, "Codex · 周限额");
  assert.equal(parsedLive[0].remainingPercent, 7);
  assert.ok(parsedLive[0].resetAt);

  // 2. readCodexQuota finds a recently modified resumed thread in an older day dir even when latest day has > 6 files
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-live-quota-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const newerDay = path.join(dir, "sessions", "2026", "12", "07");
  const olderDay = path.join(dir, "sessions", "2026", "12", "05");
  await fs.mkdir(newerDay, { recursive: true });
  await fs.mkdir(olderDay, { recursive: true });
  const oldTime = new Date("2026-12-07T10:00:00Z");
  for (let i = 0; i < 7; i++) {
    const p = path.join(newerDay, `rollout-old-${i}.jsonl`);
    await fs.writeFile(
      p,
      `${JSON.stringify({ payload: { rate_limits: { primary: { used_percent: 89, window_minutes: 10080, resets_at: futureEpoch } } } })}\n`,
      "utf8"
    );
    await fs.utimes(p, oldTime, oldTime);
  }
  const resumedPath = path.join(olderDay, "rollout-resumed.jsonl");
  await fs.writeFile(
    resumedPath,
    `${JSON.stringify({ payload: { rate_limits: { primary: { used_percent: 91, window_minutes: 10080, resets_at: futureEpoch } } } })}\n`,
    "utf8"
  );
  const newestTime = new Date("2026-12-08T12:00:00Z");
  await fs.utimes(resumedPath, newestTime, newestTime);
  const fromRollout = await readCodexQuota(dir);
  assert.equal(fromRollout[0].remainingPercent, 9);

  // 3. app_get_snapshot({ refresh_quota: true }) queries live app-server RPC & adopts live push notifications
  const store = new Storage(dir);
  const boards = new BoardStore(dir);
  const workOrders = new WorkOrderStore(dir);
  const friction = new FrictionStore(dir);
  const engine = new EngineManager(store, { workOrders, friction });
  let rpcCalls = 0;
  engine.readCodexQuota = async () => {
    rpcCalls += 1;
    return { windows: parsedLive, updatedAt: Date.now() };
  };
  const overseer = new OverseerManager(dir, { store, env: {}, fetchQuota: async () => "" });
  t.after(() => Promise.allSettled([engine.dispose(), overseer.dispose()]));

  const service = createAppService({
    store,
    boards,
    workOrders,
    friction,
    engine,
    overseer,
    home: dir,
    openTerminal: async () => ({ launched: true }),
    health: async () => ({
      status: "ok",
      codex: { found: true, warnings: [] },
      codexProtocol: { rateLimits: true, goal: true, forkBtw: true, steer: true, compact: true, review: true },
      agy: { found: false, warnings: [] },
      localSessions: {},
      reverseBridge: { logEntries: 0 },
    }),
  });

  const snap1 = await service.invokeAppTool("app_get_snapshot", { refresh_quota: true });
  assert.equal(rpcCalls, 1);
  assert.equal(snap1.quotaSummary.codex[0].remainingPercent, 7);

  // 4. Live app-server account/rateLimits/updated push updates snapshot immediately without waiting for TTL
  const pushedWindows = [{ label: "Codex · 周限额", remainingPercent: 5, resetAt: parsedLive[0].resetAt }];
  engine.app.rateLimits = { windows: pushedWindows, updatedAt: Date.now() + 5000 };
  engine.app.emit("rateLimits", engine.app.rateLimits);
  const snap2 = await service.invokeAppTool("app_get_snapshot", {});
  assert.equal(snap2.quotaSummary.codex[0].remainingPercent, 5);
});

test("OverseerManager.askBtw runs read-only plan side query without -r and never mutates overseer threads", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-btw-ov-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  let capturedArgv = [];
  const mgr = new OverseerManager(dir, {
    env: {},
    probe: async () => ({ found: true, path: "agy.exe", binaryKind: "exe", flags: { "--print": true, "--output-format": true, "-r": true } }),
    spawnAgy: async (_cap, argv) => {
      capturedArgv = [...argv];
      const child = makeFakeChild();
      setImmediate(() => {
        child.stdout.end(
          `${JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "alpha is the damping factor.", usage: { input_tokens: 120, output_tokens: 18, total_tokens: 138 } } })}\n`
        );
        child.emit("close", 0, null);
      });
      return child;
    },
  });
  t.after(() => mgr.dispose());

  const res = await mgr.askBtw({
    prompt: "what is alpha?",
    cwd: dir,
    contextHint: "主对话「公式校对」",
    model: "claude-opus-5-5-high",
  });
  assert.equal(res.mode, "overseer-plan-ephemeral");
  assert.equal(res.answer, "alpha is the damping factor.");
  assert.equal(res.tokenUsage.totalTokens, 138);
  assert.ok(capturedArgv.includes("--mode") && capturedArgv.includes("plan"));
  assert.ok(!capturedArgv.includes("-r"));
  assert.equal((await mgr.list()).length, 0);
});

test("parseAgyConversationsOutput sorts newest-first and app_get_snapshot exposes agyConversations", async (t) => {
  const sample = [
    "Saved conversations: 3 (total 87.6 MB)",
    "",
    "ID                                    SIZE      MODIFIED          STATUS  TITLE",
    "aaaaaaaa-1111-4111-8111-111111111111  86.1 MB   2026-11-14 03:50  idle    旧版设计方案总结",
    "bbbbbbbb-2222-4222-8222-222222222222  928.0 KB  2026-12-07 19:46  idle    示例项目架构评审与全栈优化",
    "cccccccc-3333-4333-8333-333333333333  384.0 KB  2026-11-20 03:49  idle    (untitled)",
  ].join("\n");
  const parsed = parseAgyConversationsOutput(sample);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].id, "bbbbbbbb-2222-4222-8222-222222222222");
  assert.equal(parsed[0].title, "示例项目架构评审与全栈优化");
  assert.equal(parsed[0].size, "928.0 KB");
  assert.equal(parsed[1].id, "cccccccc-3333-4333-8333-333333333333");
  assert.equal(parsed[2].id, "aaaaaaaa-1111-4111-8111-111111111111");

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-agy-convs-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new Storage(dir);
  const boards = new BoardStore(dir);
  const workOrders = new WorkOrderStore(dir);
  const friction = new FrictionStore(dir);
  const engine = new EngineManager(store, { workOrders, friction });
  const overseer = new OverseerManager(dir, {
    store,
    env: {},
    listConversations: async () => sample,
  });
  t.after(() => Promise.allSettled([engine.dispose(), overseer.dispose()]));

  const service = createAppService({
    store,
    boards,
    workOrders,
    friction,
    engine,
    overseer,
    home: dir,
    openTerminal: async () => ({ launched: true }),
    health: async () => ({ status: "ok", codex: { warnings: [] }, agy: { found: true, warnings: [] }, localSessions: {}, reverseBridge: { logEntries: 0 } }),
  });

  await overseer.refreshConversations();
  const snap = await service.invokeAppTool("app_get_snapshot", {});
  assert.equal(snap.agyConversations?.length, 3);
  assert.equal(snap.agyConversations[0].id, "bbbbbbbb-2222-4222-8222-222222222222");
  assert.equal(snap.agyConversations[0].title, "示例项目架构评审与全栈优化");
});
