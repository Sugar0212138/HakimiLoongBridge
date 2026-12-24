import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { APP_TOOL_NAMES } from "../../src/shared/schemas.mjs";
import {
  clampBoundsToDisplays,
  clampPointToDisplays,
  collapsePillFromExpanded,
  defaultWindowState,
  expandBoundsFromPill,
  PILL_SIZE,
  resolveDesktopDataDir,
  WindowStateStore,
} from "../../src/desktop/window-state.mjs";
import {
  assertAllowedExternalUrl,
  assertValidDesktopToolCall,
  computeMonitorCsp,
  DESKTOP_ENTRY_URL,
  DESKTOP_ORIGIN,
  formatCompactTokens,
  formatTrayTooltip,
  getDesktopToolTimeoutMs,
  isAuthorizedDesktopSender,
  pickTrayVariant,
  requiresDangerConfirmation,
  resolveNodeExecutable,
} from "../../src/desktop/desktop-security.mjs";
import { buildTrayIconPng } from "../../src/desktop/tray-icon.mjs";
import { createWorkerRuntime } from "../../src/desktop/backend-worker.mjs";
import { Storage } from "../../src/backend/storage.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..", "..");

test("window-state clamps multi-monitor negative coordinates, missing displays, and pill transitions", () => {
  const displays = [
    { workArea: { x: -1920, y: 0, width: 1920, height: 1040 } },
    { workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
  ];

  // Preserves valid negative X on secondary left monitor
  const left = clampBoundsToDisplays({ x: -1600, y: 80, width: 460, height: 740 }, displays);
  assert.equal(left.x, -1600);
  assert.equal(left.y, 80);

  // Pulls completely off-screen window onto nearest available display
  const offscreen = clampBoundsToDisplays({ x: 5000, y: 3000, width: 460, height: 740 }, displays);
  assert.ok(offscreen.x >= 0 && offscreen.x + offscreen.width <= 1920);
  assert.ok(offscreen.y >= 0 && offscreen.y + offscreen.height <= 1040);

  // Expanding from moved pill preserves expanded size and lands on the pill's display
  const state = {
    ...defaultWindowState(displays),
    expandedBounds: { x: 100, y: 100, width: 520, height: 700 },
    pillPosition: { x: -420, y: 40 },
  };
  const expanded = expandBoundsFromPill(state, displays, PILL_SIZE);
  assert.equal(expanded.width, 520);
  assert.equal(expanded.height, 700);
  assert.ok(expanded.x < 0, `Expected expansion on left monitor, got x=${expanded.x}`);

  const collapsedPt = collapsePillFromExpanded(state, displays, PILL_SIZE);
  assert.ok(collapsedPt.x >= 0 && collapsedPt.y >= 0);

  const clampedPt = clampPointToDisplays({ x: -9999, y: -500 }, PILL_SIZE, displays);
  assert.equal(clampedPt.x, -1920);
  assert.equal(clampedPt.y, 0);
});

test("WindowStateStore persists atomically and recovers cleanly from corrupt files", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-winstate-"));
  const displays = [{ workArea: { x: 0, y: 0, width: 1440, height: 900 } }];
  try {
    const store = new WindowStateStore(dir, { debounceMs: 10 });
    const initial = await store.load(displays);
    assert.equal(initial.alwaysOnTop, true);
    assert.equal(initial.collapsed, false);

    store.update({ alwaysOnTop: false, collapsed: true, pillPosition: { x: 200, y: 60 } });
    await store.flush();

    const store2 = new WindowStateStore(dir, { debounceMs: 10 });
    const reloaded = await store2.load(displays);
    assert.equal(reloaded.alwaysOnTop, false);
    assert.equal(reloaded.collapsed, true);
    assert.equal(reloaded.pillPosition.x, 200);

    // Corrupt file recovers to safe defaults
    fs.writeFileSync(path.join(dir, "desktop-window.json"), "{not-valid-json", "utf8");
    const store3 = new WindowStateStore(dir);
    const recovered = await store3.load(displays);
    assert.equal(recovered.version, 1);
    assert.equal(recovered.alwaysOnTop, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveDesktopDataDir honors --data-dir, PLUGIN_DATA, and repo mcp_config.json", () => {
  const explicit = resolveDesktopDataDir({ argv: ["--data-dir", "D:\\custom-data"], env: {}, repoRoot: root });
  assert.equal(explicit, path.resolve("D:\\custom-data"));

  const fromEnv = resolveDesktopDataDir({ argv: [], env: { PLUGIN_DATA: "D:\\env-data" }, repoRoot: root });
  assert.equal(fromEnv, path.resolve("D:\\env-data"));

  const fromRepo = resolveDesktopDataDir({ argv: [], env: {}, repoRoot: root });
  assert.ok(fromRepo.endsWith("agy-codex-bridge-data"), `Unexpected repo data dir: ${fromRepo}`);
});

test("desktop security validates sender origin/frame, 22-tool allowlist, CSP hash, and Node binary resolution", () => {
  const mainFrame = { url: DESKTOP_ENTRY_URL };
  const subFrame = { url: DESKTOP_ENTRY_URL };
  const webContents = { mainFrame };
  const fakeWin = { webContents, isDestroyed: () => false };

  assert.equal(isAuthorizedDesktopSender({ sender: webContents, senderFrame: mainFrame }, fakeWin, DESKTOP_ORIGIN), true);
  assert.equal(isAuthorizedDesktopSender({ sender: webContents, senderFrame: subFrame }, fakeWin, DESKTOP_ORIGIN), false);
  assert.equal(
    isAuthorizedDesktopSender({ sender: webContents, senderFrame: { url: "https://evil.example/index.html" } }, { webContents: {}, isDestroyed: () => false }, DESKTOP_ORIGIN),
    false
  );
  assert.equal(
    isAuthorizedDesktopSender({ sender: webContents, senderFrame: mainFrame }, { webContents, isDestroyed: () => true }, DESKTOP_ORIGIN),
    false
  );

  for (const name of APP_TOOL_NAMES) {
    assert.deepEqual(assertValidDesktopToolCall({ name, args: {} }), { name, args: {} });
  }
  assert.throws(() => assertValidDesktopToolCall({ name: "codex_dispatch", args: {} }), /Disallowed/);
  assert.throws(() => assertValidDesktopToolCall({ name: "app_get_snapshot", args: [] }), /plain object/);

  assert.equal(assertAllowedExternalUrl("https://gemini.google.com/app"), "https://gemini.google.com/app");
  assert.throws(() => assertAllowedExternalUrl("http://gemini.google.com/app"), /https/);
  assert.throws(() => assertAllowedExternalUrl("https://evil.example/"), /Disallowed/);
  assert.throws(() => assertAllowedExternalUrl("javascript:alert(1)"), /https/);

  assert.ok(requiresDangerConfirmation("app_update_settings", { sandbox: "danger-full-access" }));
  assert.ok(requiresDangerConfirmation("app_reply_work_order", { work_order_id: "WO-001", sandbox: "danger-full-access" }));
  assert.equal(requiresDangerConfirmation("app_update_settings", { sandbox: "workspace-write" }), null);

  const nodeBin = resolveNodeExecutable({
    env: { CODEX_BRIDGE_NODE: "C:\\fake\\electron.exe", npm_node_execpath: "D:\\nodejs\\node.exe" },
    execPath: "C:\\fake\\electron.exe",
    existsSync: (p) => p === "D:\\nodejs\\node.exe" || p === "C:\\fake\\electron.exe",
  });
  assert.equal(nodeBin, "D:\\nodejs\\node.exe");

  assert.ok(getDesktopToolTimeoutMs("app_btw_ask") >= 150_000);
  assert.ok(getDesktopToolTimeoutMs("app_compact_thread") >= 90_000);
  assert.equal(getDesktopToolTimeoutMs("app_get_snapshot"), 45_000);

  const html = fs.readFileSync(path.join(root, "dist", "monitor.html"), "utf8");
  const csp = computeMonitorCsp(html);
  assert.match(csp, /script-src 'sha256-[A-Za-z0-9+/=]+'/);
  assert.match(csp, /connect-src 'none'/);
});

test("tray icons generate valid PNG headers and tray summary formatting works cleanly", () => {
  const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  for (const variant of ["idle", "running", "attention"]) {
    const buf = buildTrayIconPng(variant, 24);
    assert.ok(buf.length > 60);
    assert.equal(buf.subarray(0, 8).equals(pngSig), true);
  }

  assert.equal(formatCompactTokens(713857), "714k");
  assert.equal(formatCompactTokens(1_450_000), "1.45M");
  assert.equal(pickTrayVariant({ runningJobs: 1, draftWorkOrders: 0, engineState: "ready" }), "running");
  assert.equal(pickTrayVariant({ runningJobs: 1, draftWorkOrders: 2, engineState: "ready" }), "attention");
  assert.match(formatTrayTooltip({ runningJobs: 1, draftWorkOrders: 2, todayTokens: 713857 }), /运行中 1.*待审 2.*714k tok/);
});

test("packaging keeps electron in devDependencies so install-plugin --copy stays headless", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.ok(pkg.devDependencies?.electron, "electron must be listed in devDependencies");
  assert.equal(pkg.dependencies?.electron, undefined, "electron must not be in production dependencies");
  assert.equal(pkg.optionalDependencies?.electron, undefined, "electron must not be in optionalDependencies");

  const installer = fs.readFileSync(path.join(root, "scripts", "install-plugin.mjs"), "utf8");
  assert.ok(!installer.includes('"src/desktop"'), "install-plugin --copy manifest must exclude src/desktop");
});

test("desktop backend-worker serves snapshot with usageSummary, desktop_summary, rejects agent tools, and shuts down cleanly", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-worker-"));
  const runtime = createWorkerRuntime({ store: new Storage(dir) });
  try {
    const snap = await runtime.handleMessage({ kind: "invoke_tool", name: "app_get_snapshot", args: { scope: "all" } });
    assert.equal(snap.scope, "all");
    assert.equal(snap.usageSummary.allTotal.totalTokens, 0);

    const summary = await runtime.handleMessage({ kind: "desktop_summary" });
    assert.equal(summary.runningJobs, 0);
    assert.equal(summary.todayTokens, 0);
    assert.equal(summary.sandbox, "read-only");

    await assert.rejects(
      () => runtime.handleMessage({ kind: "invoke_tool", name: "codex_dispatch", args: { prompt: "nope" } }),
      /Disallowed desktop tool/
    );
  } finally {
    await runtime.handleMessage({ kind: "shutdown", abortLocal: true });
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
