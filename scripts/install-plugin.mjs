import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const argv = process.argv.slice(2);
const flags = new Set(argv);
const dryRun = flags.has("--dry-run");
const skipBuild = flags.has("--skip-build");
const skipCodexMcp = flags.has("--skip-codex-mcp");
const copyMode = flags.has("--copy");
const uninstall = flags.has("--uninstall");

function argValue(flag) {
  const idx = argv.indexOf(flag);
  if (idx >= 0 && argv[idx + 1]) return argv[idx + 1];
  const prefix = `${flag}=`;
  const hit = argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

const pluginName = "agy-codex-bridge";
const pluginDir = path.join(os.homedir(), ".gemini", "config", "plugins", pluginName);
const defaultDataDir = path.join(path.dirname(repoRoot), `${pluginName}-data`);
const dataDir = path.resolve(argValue("--data-dir") || defaultDataDir);
const dataDirPosix = dataDir.replaceAll("\\", "/");

function run(cmd, cmdArgs, cwd = repoRoot, ignoreError = false) {
  if (dryRun) {
    console.log(`[dry-run] ${cmd} ${cmdArgs.join(" ")}`);
    return;
  }
  try {
    if (process.platform === "win32" && cmd.endsWith(".cmd")) {
      execFileSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", cmd, ...cmdArgs], {
        cwd,
        stdio: "inherit",
      });
    } else {
      execFileSync(cmd, cmdArgs, { cwd, stdio: "inherit" });
    }
  } catch (err) {
    if (!ignoreError) throw err;
  }
}

function removeExistingPluginDir() {
  let stat;
  try {
    stat = fs.lstatSync(pluginDir);
  } catch (e) {
    if (e.code === "ENOENT") return;
    throw e;
  }
  if (dryRun) {
    console.log(`[dry-run] remove existing ${pluginDir}`);
    return;
  }
  if (stat.isSymbolicLink()) {
    fs.unlinkSync(pluginDir);
  } else {
    fs.rmSync(pluginDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

if (uninstall) {
  console.log(`Uninstalling ${pluginName}...`);
  if (!skipCodexMcp) {
    run("codex", ["mcp", "remove", "antigravity"], repoRoot, true);
  }
  removeExistingPluginDir();
  console.log(`Removed ${pluginDir} (preserved data directory ${dataDir}).`);
  process.exit(0);
}

if (!skipBuild) {
  console.log("Building sidebar UI (dist/monitor.html)...");
  run(process.execPath, [path.join(repoRoot, "scripts", "build-ui.mjs")]);
}

// Keep mcp_config.json pointed at the unified dataDir
const mcpConfigPath = path.join(repoRoot, "mcp_config.json");
const mcpConfig = {
  mcpServers: {
    "codex-bridge": {
      command: "node",
      args: ["${PLUGIN_ROOT}/src/backend/codex-server.mjs", "--data-dir", dataDirPosix],
    },
  },
};
if (!dryRun) {
  fs.writeFileSync(mcpConfigPath, `${JSON.stringify(mcpConfig, null, 2)}\n`, "utf8");
  fs.mkdirSync(path.dirname(pluginDir), { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
} else {
  console.log(`[dry-run] update ${mcpConfigPath} with --data-dir ${dataDirPosix}`);
}

let agyServerPath;
if (copyMode) {
  console.log(`Installing standalone copy to ${pluginDir}...`);
  removeExistingPluginDir();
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
    "scripts/watch-terminal.mjs",
  ];
  if (!dryRun) fs.mkdirSync(pluginDir, { recursive: true });
  for (const rel of runtimePaths) {
    const src = path.join(repoRoot, rel);
    const dst = path.join(pluginDir, rel);
    if (!fs.existsSync(src)) throw new Error(`Required runtime path missing: ${rel}`);
    if (dryRun) {
      console.log(`[dry-run] copy ${rel} -> ${dst}`);
    } else {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.cpSync(src, dst, { recursive: true, force: true });
    }
  }
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  run(npmCmd, ["ci", "--omit=dev", "--no-audit", "--no-fund"], pluginDir);
  agyServerPath = path.join(pluginDir, "src", "backend", "agy-server.mjs");
} else {
  console.log(`Linking ${pluginDir} -> ${repoRoot} (zero C-drive copy)...`);
  let linked = false;
  try {
    removeExistingPluginDir();
    if (!dryRun) {
      fs.symlinkSync(repoRoot, pluginDir, process.platform === "win32" ? "junction" : "dir");
    } else {
      console.log(`[dry-run] junction ${pluginDir} -> ${repoRoot}`);
    }
    linked = true;
  } catch (err) {
    if (err?.code !== "EPERM" && err?.code !== "EBUSY") throw err;
    console.log("Plugin directory handle is held by active Antigravity session; syncing lightweight 5 KB manifest stub pointing directly to repo on D:...");
    const stubFiles = ["plugin.json", "assets/logo.svg", "rules/AGENTS.md", ...fs.readdirSync(path.join(repoRoot,"skills"),{withFileTypes:true})
      .filter(entry=>entry.isDirectory() && fs.existsSync(path.join(repoRoot,"skills",entry.name,"SKILL.md")))
      .map(entry=>"skills/"+entry.name+"/SKILL.md")];
    if (!dryRun) {
      fs.mkdirSync(pluginDir, { recursive: true });
      for (const rel of stubFiles) {
        const dst = path.join(pluginDir, rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.cpSync(path.join(repoRoot, rel), dst, { force: true });
      }
      const stubMcp = {
        mcpServers: {
          "codex-bridge": {
            command: "node",
            args: [
              path.join(repoRoot, "src", "backend", "codex-server.mjs").replaceAll("\\", "/"),
              "--data-dir",
              dataDirPosix,
            ],
          },
        },
      };
      fs.writeFileSync(path.join(pluginDir, "mcp_config.json"), `${JSON.stringify(stubMcp, null, 2)}\n`, "utf8");
    }
  }
  agyServerPath = path.join(repoRoot, "src", "backend", "agy-server.mjs");
  if (!linked) {
    console.log("Tip: After restarting Antigravity, re-run `npm run install:plugin` to swap the 5 KB stub for a 0-byte NTFS junction.");
  }
}

if (!skipCodexMcp) {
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
console.log(`  Repo / Root : ${repoRoot}`);
console.log(`  Plugin Link : ${pluginDir}${copyMode ? " (copy)" : ` -> ${repoRoot}`}`);
console.log(`  Data Dir    : ${dataDir}`);
console.log("  Verify with : `agy plugin list` and `codex mcp list`");
