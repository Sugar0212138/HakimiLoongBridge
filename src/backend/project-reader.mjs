import path from "node:path";
import fs from "node:fs/promises";
import { z } from "zod";
import { indexPaper, readIndexedPage } from "./literature-evidence.mjs";
import { redactText } from "./redactor.mjs";
import { isPathInside, normalizeComparePath } from "./project-registry.mjs";
import { denied, digest, pathSchema, relativePath, within } from "./harness-profile.mjs";

const textLimit = 2 * 1024 * 1024, maxChars = 16000;
const supported = /^(?:.*\.(?:c|cc|cxx|cpp|h|hh|hpp|cuh|cu|glsl|wgsl|m|mm|java|go|kt|swift|rs|php|py|ipynb|r|jl|js|mjs|cjs|ts|tsx|jsx|vue|svelte|html?|css|scss|json|ya?ml|toml|mdx?|rst|tex|bib|txt|csv|tsv|cmake|sh|ps1|sql|cs|fs|vb|rb|lua|scala|pdf)|Makefile|LICENSE|NOTICE|README|Dockerfile)$/i;
export function supportedFile(relative) {
  return supported.test(path.posix.basename(relative));
}
const locator = {
  directory:pathSchema.default("."), pattern:z.string().trim().min(1).max(100).regex(/^[^/\\:\x00-\x1f]+$/).default("*"),
  offset:z.number().int().min(0).max(50000).default(0), limit:z.number().int().min(1).max(100).default(25),
};
export const readSchemas = {
  find_files:locator,
  search_code:{...locator, query:z.string().trim().min(1).max(160), case_sensitive:z.boolean().default(false),
    context:z.number().int().min(0).max(3).default(1),
    start_line:z.number().int().min(1).max(textLimit+1).optional(),
    version:z.string().regex(/^[a-f0-9]{64}$/).optional()},
  read_file:{
    path:pathSchema, version:z.string().regex(/^[a-f0-9]{64}$/).optional(),
    start_line:z.number().int().positive().optional(), end_line:z.number().int().positive().optional(),
    page:z.number().int().positive().optional(), section:z.string().trim().min(1).max(120).optional(),
    format:z.enum(["text","image"]).default("text"),
  },
};
function match(pattern, name) {
  // Literal segments and '*' only. Never interpret model input as a regular expression.
  const segments = pattern.toLowerCase().split("*");
  const value = name.toLowerCase();
  if (segments.length === 1) return value === segments[0];
  if (!value.startsWith(segments[0]) || !value.endsWith(segments.at(-1))) return false;
  let offset = segments[0].length;
  for (const s of segments.slice(1,-1)) {
    const next = value.indexOf(s,offset);
    if (next === -1) return false;
    offset = next + s.length;
  }
  return offset + segments.at(-1).length <= value.length;
}

async function roots(ctx) {
  ctx.excluded ??= (async () => {
    const nested = [...ctx.nested];
    const store = await fs.realpath(ctx.service.dir).catch(() => ctx.service.dir);
    if (isPathInside(ctx.root,store)) nested.push(store);
    return nested;
  })();
  return ctx.excluded;
}
function canDescend(ctx, rel) {
  return rel === "." || within(ctx.policy.read,rel) || ctx.policy.read.some(p => p.startsWith(rel+"/"));
}
export async function inspectPath(ctx, value, {directory = false, create = false} = {}) {
  const rel = relativePath(value, {root:directory});
  if (directory ? !canDescend(ctx,rel) : !within(ctx.policy.read,rel) || !supportedFile(rel)) throw denied();
  const file = path.join(ctx.root,rel);
  if (!isPathInside(ctx.root,file) || (await roots(ctx)).some(p => isPathInside(p,file))) throw denied();
  let here = ctx.root, stat;
  for (const part of rel === "." ? [""] : rel.split("/")) {
    here = path.join(here,part);
    try { stat = await fs.lstat(here,{bigint:true}); }
    catch (e) {
      if (e.code === "ENOENT" && create) return {rel,file,missing:true};
      throw denied("目标不可用或文件已变化");
    }
    if (stat.isSymbolicLink() || (here !== file && !stat.isDirectory())) throw denied();
  }
  if (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n) throw denied();
  const actual = await fs.realpath(file);
  if (normalizeComparePath(actual) !== normalizeComparePath(file) || !isPathInside(ctx.root,actual)) throw denied();
  const version = digest([rel,ctx.revision,...["dev","ino","ctimeNs","mtimeNs","size"].map(k => String(stat[k]))]);
  return {rel,file,version,bytes:Number(stat.size),stat};
}
function sanitize(ctx, text, limit = maxChars) {
  const cleaned = text.replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]*PRIVATE KEY-----|$)/g,
    s => s.split("\n").map(() => "[REDACTED]").join("\n"));
  return redactText(cleaned,{projectRoot:ctx.root,extraSecrets:ctx.service.getSecrets?.() || [],maxChars:limit});
}
export async function readText(ctx, info, {onBytes}={}) {
  if (info.bytes > textLimit || /\.pdf$/i.test(info.rel)) throw Error("仅支持不超过 2 MiB 的 UTF-8 文本片段");
  const fd = await fs.open(info.file,"r");
  try {
    const actual = await fd.stat({bigint:true});
    if (["dev","ino","ctimeNs","mtimeNs","size","nlink"].some(k => actual[k] !== info.stat[k])) throw denied("文件版本已变化");
    const bytes = Buffer.alloc(info.bytes);
    let count = 0;
    while (count < bytes.length) {
      const {bytesRead} = await fd.read(bytes,count,bytes.length-count,count);
      if (!bytesRead) throw denied("文件版本已变化");
      count += bytesRead;
    }
    if (info.version !== (await inspectPath(ctx,info.rel)).version || bytes.includes(0)) throw denied("版本已变化或文件为二进制");
    const text = new TextDecoder("utf-8",{fatal:true}).decode(bytes);
    onBytes?.(bytes);
    return sanitize(ctx,text,textLimit * 2);
  } finally { await fd.close(); }
}

export async function* walk(ctx, directory, pattern, state) {
  if (state.exhausted) return;
  const {file} = await inspectPath(ctx,directory,{directory:true});
  const entries = await fs.readdir(file,{withFileTypes:true});
  entries.sort((a,b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1);
  for (const entry of entries) {
    if (state.exhausted || ++state.entries > 50000) {state.exhausted = true;return;}
    let rel;
    try { rel = relativePath(directory === "." ? entry.name : directory+"/"+entry.name); }
    catch { continue; }
    if (entry.isSymbolicLink() || !canDescend(ctx,rel)) continue;
    try {
      if (entry.isDirectory()) yield* walk(ctx,rel,pattern,state);
      if (entry.isFile() && supportedFile(rel) && match(pattern,entry.name)) yield await inspectPath(ctx,rel);
    } catch { /* do not disclose names of inaccessible files */ }
  }
}
function source(ctx,info) {
  return {project_id:ctx.project.id, path:info.rel, bytes:info.bytes,version:info.version};
}

export async function readProjectFile(ctx,a) {
  const info = await inspectPath(ctx,a.path);
  if (a.version && info.version !== a.version) throw Error("文件版本已变化，请重新定位");
  const src = source(ctx,info);
  let result;
  if (/\.pdf$/i.test(info.rel)) {
    if (!(a.page || a.section) || a.start_line || a.end_line) throw Error("请按物理页码或章节读取 PDF");
    const env = ctx.service.options?.env || process.env;
    const access={registration:ctx.project.registrationId,recheck:ctx.recheck};
    const index = await indexPaper(ctx.service.dir,ctx.root,info.rel,env,access);
    const page = await readIndexedPage(ctx.service.dir,index,a,env,access);
    const raw = page.content.text;
    const meta = {...page.meta, paper_version:index.version, ...src, truncated:!!raw && raw.length>maxChars};
    result = raw === undefined ? {meta, image:page.content} : {...meta,text:sanitize(ctx,raw)};
  } else {
    if (a.page || a.section || a.format === "image") throw Error("文本文件需要使用行号");
    const start = a.start_line || 1, end = a.end_line ?? (start + 119);
    const lines = (await readText(ctx,info)).split(/\r\n?|\n/);
    if (start > lines.length || end < start) throw Error("请核对文本起止行号");
    const selected = lines.slice(start-1,Math.min(start+199,end));
    const raw = selected.join("\n");
    const text = raw.slice(0,maxChars);
    const last = start + text.split("\n").length - 1;
    result = {...src,start_line:start,end_line:last,total_lines:lines.length,text,
      truncated:raw.length>maxChars || last<Math.min(end,lines.length)};
  }
  if ((await inspectPath(ctx,info.rel)).version !== info.version) throw Error("文件版本已变化，请重新定位");
  await ctx.recheck();
  return result;
}

export async function listProjectFiles(ctx,a) {
  const state = {entries:0,exhausted:false};
  const rows = [];
  const dir = relativePath(a.directory,{root:true});
  const needle = a.query && (a.case_sensitive ? a.query : a.query.toLowerCase());
  if (!!a.start_line !== !!a.version) throw Error("续查同一文件需要同时提供 start_line 和 version");
  let resume, matchedCursor = !a.version;
  let scanned = 0, next = a.offset, offset = 0, chars = 0, more = false;
  for await (const info of walk(ctx,dir,a.pattern,state)) {
    if (offset++ < a.offset) continue;
    const continuing = offset===a.offset+1 && a.version;
    if (continuing && info.version!==a.version) throw Error("文件版本或位置已变化，请重新搜索");
    matchedCursor=true;
    if (rows.length >= a.limit || (needle && (scanned >= 8*1024*1024 || offset-a.offset>300))) {more=true;break;}
    next = offset;
    if (!needle) { rows.push(source(ctx,info)); continue; }
    if (/\.pdf$/i.test(info.rel) || info.bytes > textLimit) continue;
    scanned += info.bytes;
    let lines;
    try {lines = (await readText(ctx,info)).split(/\r\n?|\n/);}
    catch {if (continuing) throw Error("无法继续读取原文件，请重新搜索");continue;}
    for (let i=continuing ? a.start_line-1 : 0;i<lines.length;i++) {
      const index = (a.case_sensitive ? lines[i] : lines[i].toLowerCase()).indexOf(needle);
      if (index < 0) continue;
      const start = Math.max(i-a.context,0), end = Math.min(i+1+a.context,lines.length);
      const excerpt = lines.slice(start,end).map((l,n) => {
        const pos = n+start === i ? Math.max(0,index-120) : 0;
        return l.slice(pos,pos+320);
      }).join("\n");
      // Resume at this hit, not the next file. Never discard matches from
      // a long source or split the excerpt before the actual matching line.
      if (rows.length >= a.limit || chars + excerpt.length > maxChars) {
        next=offset-1;
        resume={offset:next,start_line:i+1,version:info.version};
        more=true;
        break;
      }
      rows.push({...source(ctx,info),line:i+1,start_line:start+1,end_line:end,text:excerpt});
      chars += excerpt.length;
    }
    if (more) break;
  }
  if (!matchedCursor) throw Error("原文件已移动或版本变化，请重新搜索");
  await ctx.recheck();
  return {project_id:ctx.project.id,[needle ? "matches" : "files"]:rows,truncated:more || state.exhausted,
    ...(more && {next_offset:next,next:resume || {offset:next}}),...(state.exhausted && {hint:"请缩小搜索目录"})};
}
