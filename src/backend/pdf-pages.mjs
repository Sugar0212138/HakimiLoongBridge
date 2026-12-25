import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { isPathInside } from "./project-registry.mjs";
import { atomicJSON, readJSON, withLock } from "./storage.mjs";
import { pdfRuntime } from "./pdf-runtime.mjs";
import {paperDigest} from "./literature-evidence.mjs";
import {sectionPages} from "./pdf-sections.mjs";

const execute = promisify(execFile);
const reader = fileURLToPath(new URL("./pdf-reader.py", import.meta.url));
const cacheDir = (store, version) => path.join(store, "literature-cache", "v1", version);

async function runReader(args, env, ctx) {
  const {python, source} = await pdfRuntime(env);
  await ctx.check();
  try {
    const { stdout } = await execute(python, [...(source === "managed" ? ["-I"] : []), "-X", "utf8", reader, ...args], {
      env, signal:ctx.signal, windowsHide: true, timeout: 60000, maxBuffer: 20 * 1024 * 1024,
    });
    await ctx.check();
    return stdout;
  } catch (err) {
    if(err.code?.startsWith("PLUGIN_"))throw err;
    if (err.code === "ENOENT" || err.stderr?.includes("ModuleNotFoundError")) {
      throw new Error("PDF reader needs Python with pypdfium2 and Pillow. 请运行 npm run setup:pdf 或检查 BRIDGE_PDF_PYTHON");
    }
    throw new Error("Could not extract or render this PDF");
  }
}

async function indexPaper(store, projectRoot, relative, env, ctx) {
  if (!relative || relative.split(/[\\/]/).includes("..") || /[:\x00-\x1f]/.test(relative) ||
      path.isAbsolute(relative) || path.extname(relative).toLowerCase() !== ".pdf") {
    throw new Error("Expected a project-relative PDF");
  }
  const root = await fs.realpath(projectRoot);
  const source = await fs.realpath(path.resolve(root, relative));
  if (!isPathInside(root, source)) throw new Error("PDF outside registered project");
  const {version,stat}=await paperDigest(source);
  const dir = cacheDir(store, version);
  const file = path.join(dir, "index.json");
  const cached = await readJSON(file, null);
  if (cached) return { ...cached, version };
  return withLock(file, async () => {
    let index = await readJSON(file, null);
    if (!index) {
      // Keep the exact bytes that produced the index for later page requests.
      const copy = path.join(dir, "source.pdf");
      const pending=copy+"."+crypto.randomUUID()+".tmp";
      const output=await fs.open(pending,"wx",0o600);
      try {
        try {
          const written=await paperDigest(source,{expected:stat,copy:output});
          if(written.version!==version) throw Error("PDF changed while copying");
        } finally {await output.close();}
        await fs.rename(pending,copy);
      } finally {await fs.rm(pending,{force:true});}
      index = JSON.parse(await runReader(["index", copy], env, ctx));
      await atomicJSON(file, index);
    }
    return { ...index, version };
  });
}

async function pageImage(store, version, page, env, ctx) {
  const dir = cacheDir(store, version);
  const file = path.join(dir, `page-${page}.png`);
  return withLock(file, async () => {
    try { await fs.access(file); } catch {
      const tmp = file + "." + crypto.randomUUID();
      try {
        await runReader(["image", path.join(dir, "source.pdf"), String(page), tmp], env, ctx);
        await fs.rename(tmp, file);
      } finally { await fs.rm(tmp, { force: true }); }
    }
    return file;
  });
}

async function readIndexedPage(store, index, read, env, ctx) {
  const {version} = index;
  const candidates = read.section ? sectionPages(index, read.section) : [read.page];
  const page = read.page ?? candidates[0];
  if (!Number.isInteger(page) || !candidates.includes(page) || page < 1 || page > index.pages.length) throw new Error("Page outside requested PDF or section");
  const meta = { version, page, total_pages: index.pages.length, ...(read.section && { section_pages: candidates }) };
  if (read.format === "image") {
    const image = await fs.readFile(await pageImage(store, version, page, env, ctx));
    return { meta, content: { type: "image", mimeType: "image/png", data: image.toString("base64") } };
  }
  return { meta, content: { type: "text", text: index.pages[page - 1] } };
}

// The core binds one authorized source or pinned version per operation.
// An evidence provider may select a page, never a filesystem location.
export function openDocument({dir,root,relative,index,version,env=process.env}) {
  return {async handle(_,input,ctx) {
    if(!index) {
      if(version) {
        if(!/^[a-f0-9]{64}$/.test(version))throw Error("Paper version unavailable");
        const data=await readJSON(path.join(cacheDir(dir,version),"index.json"),null);
        if(!data)throw Error("Paper version unavailable");
        index={...data,version};
      } else index=await indexPaper(dir,root,relative,env,ctx);
    }
    if(!/^[a-f0-9]{64}$/.test(index.version))throw Error("Paper version unavailable");
    if(input.op==="index")return index;
    if(input.op==="image") {
      if(input.page>index.pages.length)throw Error("Page outside PDF");
      return pageImage(dir,index.version,input.page,env,ctx);
    }
    return readIndexedPage(dir,index,input,env,ctx);
  }};
}
