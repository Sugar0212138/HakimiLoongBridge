import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildTrayIconPng } from "../src/desktop/tray-icon.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const electronExe = path.join(repoRoot, "node_modules", "electron", "dist", "electron.exe");
const iconPath = path.join(repoRoot, "dist", "bridge.ico");
const args = new Set(process.argv.slice(2));

function buildIcoFromPngs(entries) {
  const headerSize = 6 + entries.length * 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // ICO
  header.writeUInt16LE(entries.length, 4);

  let offset = headerSize;
  const chunks = [header];
  entries.forEach(({ size, png }, index) => {
    const pos = 6 + index * 16;
    header[pos] = size >= 256 ? 0 : size;
    header[pos + 1] = size >= 256 ? 0 : size;
    header[pos + 2] = 0;
    header[pos + 3] = 0;
    header.writeUInt16LE(1, pos + 4);
    header.writeUInt16LE(32, pos + 6);
    header.writeUInt32LE(png.length, pos + 8);
    header.writeUInt32LE(offset, pos + 12);
    offset += png.length;
    chunks.push(png);
  });
  return Buffer.concat(chunks);
}

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function runPowerShell(script) {
  return execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], {
    encoding: "utf8",
  }).trim();
}

async function main() {
  if (process.platform !== "win32") {
    throw new Error("Windows shortcut installation is only supported on win32.");
  }

  const removeOnly = args.has("--uninstall");
  const includeStartup = args.has("--startup");
  const skipDesktop = args.has("--no-desktop");

  const dirsRaw = runPowerShell(
    [
      "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
      "$d = [Environment]::GetFolderPath('Desktop')",
      "$p = [Environment]::GetFolderPath('Programs')",
      "$s = [Environment]::GetFolderPath('Startup')",
      "Write-Output ($d + '|' + $p + '|' + $s)",
    ].join("; ")
  );
  const [desktopDir, programsDir, startupDir] = dirsRaw.split("|");

  const targets = [];
  if (!skipDesktop && desktopDir) targets.push(path.join(desktopDir, "Bridge.lnk"));
  if (programsDir) targets.push(path.join(programsDir, "Bridge.lnk"));
  if (includeStartup && startupDir) targets.push(path.join(startupDir, "Bridge.lnk"));

  if (removeOnly) {
    const allTargets = [
      desktopDir && path.join(desktopDir, "Bridge.lnk"),
      programsDir && path.join(programsDir, "Bridge.lnk"),
      startupDir && path.join(startupDir, "Bridge.lnk"),
    ].filter(Boolean);
    for (const file of allTargets) {
      await fs.rm(file, { force: true });
      console.log(`Removed (if present): ${file}`);
    }
    return;
  }

  await fs.access(electronExe).catch(() => {
    throw new Error(`Electron binary not found: ${electronExe} (run npm install first)`);
  });

  await fs.mkdir(path.dirname(iconPath), { recursive: true });
  const icoBuffer = buildIcoFromPngs([
    { size: 32, png: buildTrayIconPng("idle", 32) },
    { size: 64, png: buildTrayIconPng("idle", 64) },
    { size: 128, png: buildTrayIconPng("idle", 128) },
  ]);
  await fs.writeFile(iconPath, icoBuffer);

  const lines = [
    "$ws = New-Object -ComObject WScript.Shell",
  ];
  for (const lnkPath of targets) {
    lines.push(
      `$sc = $ws.CreateShortcut(${psQuote(lnkPath)})`,
      `$sc.TargetPath = ${psQuote(electronExe)}`,
      `$sc.Arguments = ${psQuote(`"${repoRoot}"`)}`,
      `$sc.WorkingDirectory = ${psQuote(repoRoot)}`,
      `$sc.IconLocation = ${psQuote(`${iconPath},0`)}`,
      `$sc.Description = 'Antigravity <-> Codex Bridge HUD'`,
      "$sc.Save()"
    );
  }
  runPowerShell(lines.join("; "));

  console.log(`Icon generated: ${iconPath}`);
  for (const lnkPath of targets) {
    console.log(`Shortcut created: ${lnkPath}`);
  }
}

main().catch((err) => {
  console.error(err?.message || String(err));
  process.exit(1);
});
