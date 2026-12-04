import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_SETTINGS,
  enforceSandbox,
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

test("every app_* tool called by src/ui/app.ts is registered in src/backend/codex-server.mjs", () => {
  const uiCode = fs.readFileSync(path.join(root, "src", "ui", "app.ts"), "utf8");
  const serverPath = path.join(root, "src", "backend", "codex-server.mjs");
  assert.ok(fs.existsSync(serverPath), "src/backend/codex-server.mjs must exist");
  const serverCode = fs.readFileSync(serverPath, "utf8");

  const uiCalls = new Set();
  for (const m of uiCode.matchAll(/callServer(?:<[^>]*>)?\(\s*["'](app_[a-z0-9_]+)["']/g)) {
    uiCalls.add(m[1]);
  }
  assert.ok(uiCalls.size >= 10, `Expected >= 10 app_* UI calls, found ${uiCalls.size}`);

  for (const toolName of uiCalls) {
    assert.ok(
      serverCode.includes(`"${toolName}"`) || serverCode.includes(`'${toolName}'`),
      `Backend codex-server.mjs is missing UI tool: ${toolName}`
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
