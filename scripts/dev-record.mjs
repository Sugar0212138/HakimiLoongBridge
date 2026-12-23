#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { withLock } from "../src/backend/storage.mjs";

const repo=fileURLToPath(new URL("..",import.meta.url));
const index="docs/development/README.md";
const locations={change:"docs/development/records",adr:"docs/adr"};
const templateFile=kind=>"docs/development/templates/"+kind+".md";
const read=(root,file)=>fs.readFile(path.join(root,file),"utf8");
const headings=body=>[...body.matchAll(/^## (.+)$/gm)].map(m=>m[1].trim());
const feature=/^(?:src\/|chrome\/|native\/|scripts\/|skills\/|rules\/|tests\/|AGENTS\.md$|package(?:-lock)?\.json$|plugin\.json$|mcp_config\.json$|CONTRACT\.md$)/;
const slugPattern=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
function revision(root) {
  try {
    return execFileSync("git",["rev-parse","--verify","HEAD"],{cwd:root,windowsHide:true,
      encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();
  } catch { return ""; }
}

// A record cannot name the hash of its own future commit. Resolve its Git
// history on demand and keep it separate from the revisions cited in §8.
export async function traceRecord(root,slug) {
  const id=slug?.replace(/\.md$/,"");
  if (!slugPattern.test(id || "")) throw Error("请提供记录短名或带日期的完整文件名");
  const available=(await fs.readdir(path.join(root,locations.change))).filter(name=>name.endsWith(".md"));
  const matching=available.includes(id+".md") ? [id+".md"] :
    available.filter(name=>/^\d{4}-\d{2}-\d{2}-/.test(name) && name.slice(11)===id+".md");
  if (!matching.length) throw Error("找不到对应的开发记录");
  if (matching.length>1) throw Error("存在多个同名记录，请指定日期。"+matching.join("、"));
  const file=locations.change+"/"+matching[0];
  const body=await read(root,file);
  const recorded=body.split(/^## 8\..*$/m)[1]?.trim() ?? "";
  const git=(...args)=>{
    try { return execFileSync("git",["--no-optional-locks","--no-replace-objects",...args],{
      cwd:root,windowsHide:true,encoding:"utf8",stdio:["ignore","pipe","pipe"],
    }).trim(); }
    catch { return null; }
  };
  const log=git("log","--follow","--format=%H","--",file);
  const hashes=log?.split(/\r?\n/).filter(Boolean) || [];
  const status=git("status","--porcelain","--untracked-files=all","--",file);
  const cited=[...new Set(recorded.match(/\b[a-f0-9]{7,40}\b/g) ?? [])];
  return {
    file,title:body.split(/\r?\n/)[0].replace(/^# /,""),
    pending:status===null?null:!!status,
    introducedBy:hashes.at(-1) ?? null,latestRecordCommit:hashes[0] ?? null,
    shallow:git("rev-parse","--is-shallow-repository")==="true",
    references:cited.map(ref=>({ref,commit:git("rev-parse","--verify","--end-of-options",ref+"^{commit}")})),
    recorded,
  };
}

// Serialize cooperating writers, then check for unrelated edits before rename.
export async function indexRecord(root,file,title) {
  return withLock(path.join(root,index),()=>insertIndexEntry(root,file,title));
}

async function insertIndexEntry(root,file,title) {
  const label=path.posix.relative(path.posix.dirname(index),file);
  const before=await read(root,index);
  if (before.includes("]("+label+")")) return false;
  const header=file.startsWith(locations.adr+"/")?"## 架构决策":"## 功能与修复";
  const eol=before.includes("\r\n")?"\r\n":"\n";
  const anchor=header+eol;
  const at=before.indexOf(anchor);
  if (at<0) throw Error("请在开发记录索引中手动登记 "+file);
  const date=path.posix.basename(file).slice(0,10);
  const safe=title.trim().replace(/[\\[\]]/g,c=>"\\"+c);
  const bullet="- "+date+"　["+safe+"]("+label+")"+eol;
  const rest=before.slice(at+anchor.length);
  const content=before.slice(0,at)+anchor+eol+bullet+(rest.startsWith(eol)?rest.slice(eol.length):rest);
  const target=path.join(root,index);
  const tmp=target+"."+randomUUID()+".tmp";
  try {
    await fs.writeFile(tmp,content,{flag:"wx"});
    if (before!==await read(root,index)) throw Error("索引已变化，请在最新版本中登记 "+file);
    await fs.rename(tmp,target);
  } finally { await fs.rm(tmp,{force:true}); }
  return true;
}

export async function createRecord(root,kind,slug,title,day) {
  if (!Object.hasOwn(locations,kind) || !slugPattern.test(slug || "") || slug.length>90 ||
      !title?.trim() || /[\r\n]/.test(title)) throw Error("请提供小写英文短名和单行标题");
  const date=day || new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Shanghai"}).format(new Date());
  if (!/^\d{4}-\d\d-\d\d$/.test(date)) throw Error("无效日期");
  const name=date+"-"+slug+".md";
  const file=locations[kind]+"/"+name;
  let template=await read(root,templateFile(kind));
  if (kind==="change") {
    const base=revision(root);
    const status=base?"未提交，创建记录时的 Git 基线为 "+base+"。":"未提交，创建记录时的 Git 基线无法确认。";
    template=template.replace(/^(## 8\..*)$/m,heading=>heading+"\n\n"+status);
  }
  await fs.mkdir(path.join(root,locations[kind]),{recursive:true});
  await fs.writeFile(path.join(root,file),template.replace("{{title}}",()=>title.trim()),{flag:"wx"});
  return file;
}

export function changedFiles(root,{base,staged}={}) {
  if (!base && !staged) return null;
  const git=(...args)=>execFileSync("git",args,{cwd:root,windowsHide:true,encoding:"utf8",
    stdio:["ignore","pipe","pipe"],maxBuffer:16*1024*1024});
  const diffArgs=staged ? ["--cached"] : [git("rev-parse","--verify","--end-of-options",base+"^{commit}").trim()];
  const files=git("diff","--name-only","-z","--no-renames",...diffArgs,"--");
  const extra=staged ? "" : git("ls-files","--others","--exclude-standard","-z");
  return [...new Set((files+extra).split("\0").filter(Boolean))];
}

// An already dirty tree can keep exactly the same git status across multiple
// tasks. Hash current file contents separately, without staging or saving them.
export async function worktreeBaseline(root) {
  const list=execFileSync("git",["--no-optional-locks","ls-files","-z","--cached","--others","--exclude-standard"],
    {cwd:root,windowsHide:true,encoding:"utf8",maxBuffer:16*1024*1024});
  const source=createHash("sha256"),records=createHash("sha256");
  const base=await fs.realpath(root);
  for (const file of [...new Set(list.split("\0"))].sort()) {
    const isRecord=path.posix.dirname(file)===locations.change && file.endsWith(".md") && !file.endsWith("/README.md");
    if (!isRecord && !feature.test(file)) continue;
    const name=path.join(root,file);
    const stat=await fs.lstat(name).catch(e=>{if (e.code!=="ENOENT") throw e;});
    if (!stat || !(stat.isFile() || stat.isSymbolicLink())) continue;
    const rel=path.relative(base,await fs.realpath(path.dirname(name)));
    if (path.isAbsolute(rel) || rel===".." || rel.startsWith(".."+path.sep)) throw Error("基线文件不在仓库内 "+file);
    const contents=stat.isSymbolicLink() ? await fs.readlink(name) : await fs.readFile(name);
    const marker=stat.isSymbolicLink() ? "link" : "file";
    (isRecord ? records : source).update(file+"\0"+marker+"\0").update(createHash("sha256").update(contents).digest());
  }
  return "v1."+source.digest("hex")+"."+records.digest("hex");
}

export async function checkRecords(root,changed=null,{staged=false,since}={}) {
  const problems=[];
  if (since!==undefined) {
    if (staged || changed || !/^v1\.[a-f0-9]{64}\.[a-f0-9]{64}$/.test(since)) throw Error("请提供本轮开始前的工作区基线");
    const [,oldCode,oldNotes]=since.split(".");
    const [,code,notes]=(await worktreeBaseline(root)).split(".");
    if (code!==oldCode && notes===oldNotes) problems.push("本轮改动了实现或测试，开发记录仍与本轮开始时相同");
  }
  const git=(...args)=>execFileSync("git",args,{cwd:root,windowsHide:true,encoding:"utf8"});
  const stagedFiles=staged && new Set(git("ls-files","-z","--cached").split("\0").filter(Boolean));
  const load=file=>staged ? git("show",":"+file) : read(root,file);
  const catalog=await load(index);
  const files=[];
  const templates={};
  for (const [kind,folder] of Object.entries(locations)) {
    const expected=headings(await load(templateFile(kind)));
    if (kind==="change" && expected.length!==8) problems.push("变更模板需要包含八项记录");
    if (kind==="adr" && expected.length!==5) problems.push("ADR 模板需要包含五项决策内容");
    templates[kind]=expected;
    const names=staged ? [...stagedFiles].filter(f=>path.posix.dirname(f)===folder).map(f=>path.posix.basename(f))
      : await fs.readdir(path.join(root,folder));
    for (const file of names) {
      if (!file.endsWith(".md") || file==="README.md") continue;
      files.push({kind,file:folder+"/"+file});
    }
  }
  const names=new Set(files.map(r=>r.file));
  async function markdownRefs(file,body) {
    const refs=[];
    for (const m of body.matchAll(/\]\(([^)#]+\.(?:md|json))(?:#[^)]+)?\)/g)) {
      if (/^([a-z]+:|\/)/i.test(m[1])) continue;
      const ref=path.posix.normalize(path.posix.join(path.posix.dirname(file),m[1].replaceAll("\\","/")));
      if (ref.startsWith("../") || ref.includes(":")) {
        problems.push(file+" · 文档链接超出仓库 "+m[1]);
        continue;
      }
      refs.push(ref);
      const present=staged ? stagedFiles.has(ref) : (await fs.stat(path.join(root,ref)).catch(()=>null))?.isFile();
      if (!present) problems.push(file+" · 文档链接不存在 "+ref);
      else if (ref.startsWith("docs/development/evidence/") && ref.endsWith(".json")) {
        try { JSON.parse((await load(ref)).replace(/^\uFEFF/,"")); }
        catch { problems.push(file+" · 无法读取有效的实验 JSON "+ref); }
      }
    }
    return refs;
  }
  await markdownRefs(index,catalog);
  const links=new Map();
  const occurrences=new Set();
  for (const m of catalog.matchAll(/\]\(((?:records|\.\.\/adr)\/[^)#]+\.md)\)/g)) {
    const ref=path.posix.normalize(path.posix.join(path.posix.dirname(index),m[1]));
    if (!names.has(ref)) problems.push(index+" · 索引指向不存在的记录 "+ref);
    if (occurrences.has(ref)) problems.push(index+" · 重复登记 "+ref);
    occurrences.add(ref);
  }
  for (const {file,kind} of files) {
    const body=(await load(file)).replace(/\r\n/g,"\n");
    const warn=msg=>problems.push(file+" · "+msg);
    if (!/^# \S/.test(body)) warn("缺少标题");
    if (kind==="adr" && !/^状态[ \t　]+\S/m.test(body)) warn("缺少 ADR 状态");
    if (/\{\{[^{}]+\}\}/.test(body)) warn("存在未填写的模板提示");
    if (JSON.stringify(headings(body))!==JSON.stringify(templates[kind])) warn("章节缺失、重复或顺序不符");
    for (const block of body.split(/^## /m).slice(1)) {
      const [heading,...rest]=block.split("\n");
      if (!rest.join("").trim()) warn(heading+" 为空");
    }
    if (kind==="change" && !/(?:\b[a-f0-9]{7,40}\b|未提交|无法确认)/.test(body.split(/^## 8\./m).at(-1)))
      warn("请说明提交或未提交状态");
    const label=path.posix.relative(path.posix.dirname(index),file);
    if (!catalog.includes("]("+label+")")) warn("未在开发记录索引中登记");
    const refs=await markdownRefs(file,body);
    links.set(file,refs);
    if (kind==="adr" && !refs.some(ref=>ref.startsWith(locations.change+"/") && names.has(ref)))
      warn("请关联至少一份变更记录");
  }
  for (const {file,kind} of files) {
    const other=kind==="adr" ? locations.change : locations.adr;
    for (const ref of links.get(file).filter(r=>r.startsWith(other+"/") && names.has(r)))
      if (!links.get(ref).includes(file)) problems.push(ref+" · 缺少反向链接 "+file);
  }
  if (changed?.some(f=>feature.test(f)) && !changed.some(f=>names.has(f) && f.startsWith(locations.change+"/")))
    problems.push("本次包含实现或测试变更，未找到同步新增或更新的开发记录");
  return {records:files.filter(f=>f.kind==="change").length,decisions:files.filter(f=>f.kind==="adr").length,problems};
}

async function main([op,...args]) {
  if (op==="begin") {
    if (args.length) throw Error("begin 无需参数");
    console.log(await worktreeBaseline(repo));
  } else if (op==="new" || op==="adr") {
    const file=await createRecord(repo,op==="adr"?"adr":"change",args[0],args.slice(1).join(" "));
    await indexRecord(repo,file,args.slice(1).join(" "));
    console.log("已创建并登记 "+file+"，请填写内容、核对提交状态和关联文档后运行 records:check");
  } else if (op==="trace") {
    if (args.length!==1) throw Error("请指定一份变更记录");
    const data=await traceRecord(repo,args[0]);
    console.log(data.title+"  "+data.file);
    console.log("记录本身的首次可见提交  "+(data.introducedBy ?? "未提交或无法确认"));
    console.log("记录本身的最近提交  "+(data.latestRecordCommit ?? "未提交或无法确认"));
    if (data.shallow) console.log("本地 Git 历史不完整，以上范围可能受限。");
    if (data.pending!==false) console.log(data.pending?"记录包含未提交的更改。":"记录的工作区状态无法确认。");
    console.log("\n原记录中的版本说明和复现实验\n"+data.recorded);
    for (const {ref,commit} of data.references) console.log("文中引用 "+ref+"  "+(commit ?? "本地无法确认"));
  } else if (op==="check") {
    if (args.length && !(args.length===1 && args[0]==="--staged") &&
        !(args.length===2 && ["--base","--since"].includes(args[0]) && args[1])) throw Error("请指定 --since <本轮基线>、--base <Git 版本> 或 --staged");
    const changed=changedFiles(repo,{base:args[0]==="--base"?args[1]:undefined,staged:args[0]==="--staged"});
    if (args[0]==="--staged" && !changed.length) {console.log("当前没有暂存的变更");return;}
    const report=await checkRecords(repo,changed,{staged:args[0]==="--staged",since:args[0]==="--since"?args[1]:undefined});
    console.log("开发记录 "+report.records+" 篇，ADR "+report.decisions+" 篇，问题 "+report.problems.length+" 项");
    for (const issue of report.problems) console.error(issue);
    if (report.problems.length) process.exitCode=1;
  } else {
    console.log("npm.cmd run --silent records -- begin\nnpm.cmd run records -- new <slug> <标题>\nnpm.cmd run records -- adr <slug> <标题>\nnpm.cmd run records -- trace <slug>\nnpm.cmd run records:check -- [--since <基线> | --base <ref> | --staged]");
    if (op && !["help","--help"].includes(op)) process.exitCode=1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url))
  main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;});
