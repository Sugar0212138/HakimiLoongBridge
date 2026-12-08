import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  APP_TOOL_NAMES,
  buildUsageSummary,
  DEFAULT_SETTINGS,
  enforceSandbox,
  normalizeTokenUsage,
  parseHopDepth,
} from "../../src/shared/schemas.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..", "..");

test("shared security defaults enforce read-only ceiling and fail-closed hop parsing", () => {
  assert.equal(DEFAULT_SETTINGS.sandbox, "read-only");
  assert.equal(DEFAULT_SETTINGS.engineMode, "auto");

  const down = enforceSandbox("workspace-write", "read-only");
  assert.equal(down.sandbox, "read-only");
  assert.equal(down.downgraded, true);

  const ok = enforceSandbox("read-only", "workspace-write");
  assert.equal(ok.sandbox, "read-only");
  assert.equal(ok.downgraded, false);

  assert.deepEqual(parseHopDepth(undefined), { ok: true, depth: 0 });
  assert.deepEqual(parseHopDepth(""), { ok: true, depth: 0 });
  assert.deepEqual(parseHopDepth("0"), { ok: true, depth: 0 });
  assert.deepEqual(parseHopDepth("1"), { ok: true, depth: 1 });
  assert.equal(parseHopDepth("bad").ok, false);
  assert.equal(parseHopDepth("-1").ok, false);
  assert.equal(parseHopDepth("1.5").ok, false);
});

test("token usage normalization and aggregation handle camelCase, snake_case, and model breakdown", () => {
  const fromRollout = normalizeTokenUsage({
    total_token_usage: {
      input_tokens: 704545,
      cached_input_tokens: 614400,
      cache_write_input_tokens: 0,
      output_tokens: 9312,
      reasoning_output_tokens: 2274,
      total_tokens: 713857,
    },
    last_token_usage: {
      input_tokens: 98439,
      output_tokens: 5928,
      total_tokens: 104367,
    },
    model_context_window: 475000,
  }, { model: "gpt-6.2-sol", source: "rollout" });

  assert.equal(fromRollout.totalTokens, 713857);
  assert.equal(fromRollout.cachedInputTokens, 614400);
  assert.equal(fromRollout.lastTotalTokens, 104367);
  assert.equal(fromRollout.contextWindow, 475000);
  assert.equal(fromRollout.model, "gpt-6.2-sol");

  const fromExec = normalizeTokenUsage({ input_tokens: 1000, cached_input_tokens: 400, output_tokens: 250 }, { source: "exec" });
  assert.equal(fromExec.totalTokens, 1250);
  assert.equal(normalizeTokenUsage({}), null);

  const nowDate = new Date("2026-12-05T15:00:00.000Z");
  const workOrders = [
    {
      id: "WO-001",
      jobId: "j1",
      title: "Today work order",
      status: "approved",
      model: "gpt-6.2-sol",
      createdAt: "2026-12-05T14:00:00.000Z",
      updatedAt: "2026-12-05T14:10:00.000Z",
    },
    {
      id: "WO-000",
      jobId: "j_deleted",
      title: "Cleared-history work order",
      status: "approved",
      model: "gpt-6.2-sol",
      tokenUsage: fromExec,
      createdAt: "2026-12-02T10:00:00.000Z",
      updatedAt: "2026-12-02T10:05:00.000Z",
    },
  ];
  const summary = buildUsageSummary(
    [
      { jobId: "j1", workOrderId: "WO-001", title: "Today job", model: "gpt-6.2-sol", startedAt: "2026-12-05T14:00:00.000Z", updatedAt: "2026-12-05T14:10:00.000Z", tokenUsage: fromRollout },
      { jobId: "j2", title: "Old job", model: "codex-mini", startedAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:05:00.000Z", tokenUsage: fromExec },
    ],
    [
      { jobId: "j1", workOrderId: "WO-001", title: "Today job", model: "gpt-6.2-sol", startedAt: "2026-12-05T14:00:00.000Z", updatedAt: "2026-12-05T14:10:00.000Z", tokenUsage: fromRollout },
    ],
    { nowDate, workOrders, allWorkOrders: workOrders }
  );
  assert.equal(summary.allTotal.totalTokens, 713857 + 1250 + 1250);
  assert.equal(summary.todayTotal.totalTokens, 713857);
  assert.equal(summary.scopeTotal.jobsWithUsage, 2);
  assert.equal(summary.byModel[0].model, "gpt-6.2-sol");
  assert.equal(summary.byWorkOrder.length, 2);
  assert.equal(summary.byWorkOrder[0].workOrderId, "WO-001");
  assert.equal(summary.byWorkOrder[0].totalTokens, 713857);
  assert.equal(summary.byWorkOrder[1].workOrderId, "WO-000");
  assert.equal(summary.byWorkOrder[1].totalTokens, 1250);
  assert.equal(summary.latestContext.workOrderId, "WO-001");
  assert.equal(summary.latestContext.percent, 22);
});

test("every app_* tool called by src/ui/*.ts is registered in backend and APP_TOOL_NAMES", () => {
  const uiDir = path.join(root, "src", "ui");
  const uiCode = fs
    .readdirSync(uiDir)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => fs.readFileSync(path.join(uiDir, f), "utf8"))
    .join("\n");
  const serverPath = path.join(root, "src", "backend", "codex-server.mjs");
  const appServicePath = path.join(root, "src", "backend", "app-service.mjs");
  assert.ok(fs.existsSync(serverPath), "src/backend/codex-server.mjs must exist");
  const backendCode =
    fs.readFileSync(serverPath, "utf8") +
    (fs.existsSync(appServicePath) ? "\n" + fs.readFileSync(appServicePath, "utf8") : "");

  const uiCalls = new Set();
  for (const m of uiCode.matchAll(/callServer(?:<[^>]*>)?\(\s*["'](app_[a-z0-9_]+)["']/g)) {
    uiCalls.add(m[1]);
  }
  assert.ok(uiCalls.size >= 10, `Expected >= 10 app_* UI calls, found ${uiCalls.size}`);

  for (const toolName of uiCalls) {
    assert.ok(APP_TOOL_NAMES.includes(toolName), `APP_TOOL_NAMES is missing UI tool: ${toolName}`);
    assert.ok(
      backendCode.includes(`"${toolName}"`) || backendCode.includes(`'${toolName}'`),
      `Backend is missing UI tool: ${toolName}`
    );
  }
});

test("built dist/monitor.html exists and embeds module bundle cleanly", () => {
  const htmlPath = path.join(root, "dist", "monitor.html");
  assert.ok(fs.existsSync(htmlPath), "Run `npm run build:ui` before contract tests");
  const html = fs.readFileSync(htmlPath, "utf8");
  assert.ok(html.includes("<style>"), "Expected inlined shadcn/ui CSS");
  assert.ok(html.includes('<script type="module">'), "Expected inlined ES module bundle");
  assert.ok(!html.includes("<!--__APP_SCRIPT__-->"), "Unreplaced script placeholder");
  assert.ok(!html.includes("<!--__APP_STYLES__-->"), "Unreplaced styles placeholder");
});
