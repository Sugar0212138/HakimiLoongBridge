import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Only an explicit setup may create this environment. A partial install
// must never shadow a working interpreter during an ordinary page request.
export const pdfPackages = ["pypdfium2==5.16.0", "Pillow==13.0.0"];
export function managedPdf(home = os.homedir(), windows = process.platform === "win32") {
  const version = pdfPackages.map(p => p.split("==")[1]).join("-");
  const dir = path.join(home, ".local", "share", "agy-codex-bridge", "pdf-reader", version);
  return {dir, ready: path.join(dir, ".ready"),
    python: path.join(dir, windows ? "Scripts/python.exe" : "bin/python3")};
}

async function exists(file) {
  return fs.access(file).then(() => true, () => false);
}

export async function pdfRuntime(env, home = os.homedir(), windows = process.platform === "win32") {
  if (env.BRIDGE_PDF_PYTHON) return {python: env.BRIDGE_PDF_PYTHON, source: "BRIDGE_PDF_PYTHON"};
  const managed = managedPdf(home, windows);
  if (await exists(managed.ready) && await exists(managed.python)) {
    return {python: managed.python, source: "managed"};
  }
  const bundled = path.join(home, ".cache", "codex-runtimes", "codex-primary-runtime", "dependencies",
    "python", windows ? "python.exe" : "bin/python3");
  if (await exists(bundled)) return {python: bundled, source: "codex"};
  return {python: windows ? "python" : "python3", source: "system"};
}
