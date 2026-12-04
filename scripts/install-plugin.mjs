import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry-run");
const skipBuild = args.has("--skip-build");
const skipCodexMcp = args.has("--skip-codex-mcp");
const uninstall = args.has("--uninstall");

const pluginName = "agy-codex-bridge";
const pluginDir = path.join(os.homedir(), ".gemini", "config", "plugins", pluginName);
const dataDir = path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", pluginName);

function run(cmd, cmdArgs, cwd = repoRoot, ignoreError = false) {
  if (dryRun) {
    console.log(`[dry-run] ${cmd} ${cmdArgs.join(" ")}`);
    return;
  }
  try {
    execFileSync(cmd, cmdArgs, {
      cwd,
      stdio: "inherit",
      shell: process.platform === "win32" && (cmd.endsWith(".cmd") || cmd === "npm" || cmd === "codex"),
    });
  } catch (err) {
    if (!ignoreError) throw err;
  }
}

function copyEntry(relPath) {
  const src = path.join(repoRoot, relPath);
  const dst = path.join(pluginDir, relPath);
  if (!fs.existsSync(src)) {
    throw new Error(`Required runtime path missing: ${relPath}`);
  }
  if (dryRun) {
    console.log(`[dry-run] copy ${relPath} -> ${dst}`);
    return;
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true, force: true });
}

if (uninstall) {
  console.log(`Uninstalling ${pluginName}...`);
  if (!skipCodexMcp) {
    run("codex", ["mcp", "remove", "antigravity"], repoRoot, true);
  }
  if (!dryRun && fs.existsSync(pluginDir)) {
    fs.rmSync(pluginDir, { recursive: true, force: true });
  }
  console.log(`Removed ${pluginDir} (preserved plugin data in ${dataDir}).`);
  process.exit(0);
}

if (!skipBuild) {
  console.log("Building sidebar UI (dist/monitor.html)...");
  run(process.execPath, [path.join(repoRoot, "scripts", "build-ui.mjs")]);
}

const runtimePaths = [
  "plugin.json",
  "mcp_config.json",
  "package.json",
  "package-lock.json",
  "assets",
  "rules",
  "skills",
  "dist/monitor.html",
  "src/shared",
  "src/backend",
  "scripts/wait-job.mjs",
];

console.log(`Installing plugin to ${pluginDir}...`);
if (!dryRun) {
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
}

for (const rel of runtimePaths) {
  copyEntry(rel);
}

console.log("Installing production dependencies in plugin directory...");
const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
run(npmCmd, ["ci", "--omit=dev", "--no-audit", "--no-fund"], pluginDir);

if (!skipCodexMcp) {
  const agyServerPath = path.join(pluginDir, "src", "backend", "agy-server.mjs");
  console.log("Registering reverse MCP server 'antigravity' into Codex...");
  run("codex", ["mcp", "remove", "antigravity"], repoRoot, true);
  run("codex", [
    "mcp",
    "add",
    "antigravity",
    "--",
    process.execPath,
    agyServerPath,
    "--data-dir",
    dataDir,
  ]);
}

console.log("\nDone!");
console.log(`  Plugin dir : ${pluginDir}`);
console.log(`  Data dir   : ${dataDir}`);
console.log("  Next step  : Reload/open Antigravity Plugins to see 'Codex Bridge', or verify with `codex mcp list`.");
