// User-initiated only. Never run from startup, postinstall or a document request.
import {execFileSync} from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {managedPdf, pdfPackages, pdfRuntime} from "../src/backend/pdf-runtime.mjs";

const reader = fileURLToPath(new URL("../src/backend/pdf-reader.py", import.meta.url));
const options = {windowsHide:true, stdio:"inherit"};

function check({python, source}, quiet = false) {
  const versions = execFileSync(python, [...(source === "managed" ? ["-I"] : []), "-X", "utf8", reader, "check"],
    {windowsHide:true, timeout:30000, encoding:"utf8", stdio:["ignore","pipe",quiet ? "ignore" : "inherit"]});
  console.log(versions.trim());
  console.log("PDF 阅读器已就绪 · " + source);
}

async function main(args) {
  if (args.length && (args.length !== 1 || args[0] !== "--check")) throw Error("用法：node scripts/setup-pdf.mjs [--check]");
  const selected = await pdfRuntime(process.env);
  if (args.length || selected.source === "BRIDGE_PDF_PYTHON" || selected.source === "managed") {
    return check(selected);
  }
  // Prefer an existing working system or Codex runtime over a duplicate download.
  try { return check(selected, true); }
  catch { /* No working reader yet. Install only into our own new environment. */ }

  const {dir, ready, python} = managedPdf();
  await fs.mkdir(path.dirname(dir), {recursive:true, mode:0o700});
  // Exclusive creation avoids mutating a pre-existing Python environment.
  await fs.mkdir(dir, {mode:0o700});
  try {
    const base = process.platform === "win32" ? "python" : "python3";
    execFileSync(base, ["-I", "-m", "venv", dir], options);
    execFileSync(python, ["-I", "-m", "pip", "--isolated", "install", "--disable-pip-version-check",
      "--no-cache-dir", "--only-binary=:all:", "--index-url", "https://pypi.org/simple", ...pdfPackages], options);
    check({python, source:"managed"});
    await fs.writeFile(ready, pdfPackages.join("\n"), {flag:"wx", mode:0o600});
  } catch (err) {
    await fs.rm(dir, {recursive:true, force:true});
    throw err;
  }
}

main(process.argv.slice(2)).catch(err => {
  console.error(err.message);
  console.error("请检查 Python 3 和 venv。Ubuntu 可安装 python3-venv。显式设置的 BRIDGE_PDF_PYTHON 优先使用。");
  process.exitCode = 1;
});
