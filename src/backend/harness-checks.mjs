import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import path from "node:path";
import { killProcessTreeVerified } from "./codex-runner.mjs";
import { digest, denied } from "./harness-profile.mjs";
import { normalizeComparePath, isPathInside } from "./project-registry.mjs";
import { inspectPath, readText } from "./project-reader.mjs";
import { redactText } from "./redactor.mjs";
import { observeEntry } from "./harness-requirements.mjs";
import { now } from "./storage.mjs";

const excludes = new Set([".git","node_modules",".venv","__pycache__",".pytest_cache"]);
const metadataOnly = /^(?:\.env|\.ssh|\.aws|credentials|secrets?|private|id_rsa)|\.(?:key|p12|pfx|pem)$/i;
const eq = (a,b) => ["mtimeNs","ctimeNs","size","dev","ino"].every(k=>a[k]===b[k]);
async function hashFile(file, stat) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (!eq(stat,await fs.lstat(file,{bigint:true}))) throw Error("采集期间输入已变化，请重新核对");
  return hash.digest("hex");
}

// Include untracked and uncommitted inputs. A manifest contains hashes, not a
// second copy of the project. Only approved source paths enter the excerpt.
export async function workspaceVersion(ctx) {
  const root = ctx.root;
  if (isPathInside(root,ctx.service.dir)) throw Error("Bridge 数据目录必须位于本次验证工作区外");
  const rows = [];
  const nested = (await ctx.service.projects.list()).filter(p=>p.id!==ctx.project.id && isPathInside(root,p.realRootDir));
  async function collect(dir, prefix) {
    const before = await fs.lstat(dir,{bigint:true});
    if (!before.isDirectory() || normalizeComparePath(await fs.realpath(dir))!==normalizeComparePath(dir)) throw denied();
    for (const entry of await fs.readdir(dir,{withFileTypes:true})) {
      const file = path.join(dir,entry.name);
      const rel = prefix+entry.name;
      if (entry.name === ".git") continue;
      const stat = await fs.lstat(file,{bigint:true});
      const opaque = metadataOnly.test(entry.name) || nested.some(p=>normalizeComparePath(p.realRootDir)===normalizeComparePath(file));
      if (stat.isSymbolicLink()) rows.push([rel,"link:"+digest(await fs.readlink(file))]);
      else if (stat.isDirectory() && !opaque && !excludes.has(entry.name)) await collect(file,rel+"/");
      else if (stat.isFile() && !opaque && stat.nlink===1n) rows.push([rel, String(stat.mode)+":"+await hashFile(file,stat)]);
      else rows.push([rel,"meta:"+digest([stat.size,stat.mode,stat.mtimeNs,stat.ctimeNs].map(String))]);
    }
    if (!eq(before,await fs.lstat(dir,{bigint:true}))) throw Error("采集期间目录已变化，请重新核对");
  }
  await collect(root,"");
  rows.sort(([a],[b])=>a<b?-1:a>b?1:0);
  return {version:digest(rows),rows};
}
export async function snapshotScope(ctx,paths) {
  const excerpts = [];
  for (const p of paths) {
    const info = await inspectPath(ctx,p,{create:true});
    if (info.missing) excerpts.push({path:p,text:"",missing:true});
    else if (info.bytes <= (ctx.policy.quality ? 2097152 : 200000) && !p.toLowerCase().endsWith(".pdf")) {
      excerpts.push({path:p,text:await readText(ctx,info)});
    } else excerpts.push({path:p,truncated:true});
  }
  return excerpts;
}
export function changedPaths(before,after) {
  const a = new Map(before.rows), b = new Map(after.rows);
  return [...new Set([...a.keys(),...b.keys()])].filter(p=>a.get(p)!==b.get(p));
}
// Produce a bounded, contiguous hunk. Report omitted middle lines explicitly.
export function diffExcerpt(before,after,changed) {
  const result = [];
  let left = 8000, truncated = false;
  for (const row of before) {
    if (!changed.includes(row.path)) continue;
    const next = after.find(s=>s.path===row.path);
    const entry = {path:row.path,kind:row.missing?"added":next?.missing?"deleted":"modified"};
    if (row.text === undefined || next?.text === undefined || left <= 0) {
      truncated = true;
      result.push({...entry,truncated:true}); continue;
    }
    const a = row.text.split(/\r?\n/), b = next.text.split(/\r?\n/);
    let i=0, j=0;
    while (i<a.length && i<b.length && a[i]===b[i]) i++;
    while (j < a.length-i && j < b.length-i && a[a.length-j-1]===b[b.length-j-1]) j++;
    const oldLines = a.slice(i,a.length-j), newLines = b.slice(i,b.length-j);
    const portion = Math.min(1800,Math.floor(left/2));
    const cut = lines => lines.map(s=>s.slice(0,portion)).join("\n").slice(0,portion);
    const minus = cut(oldLines), plus = cut(newLines);
    entry.start_line = i+1;
    entry.removed = minus; entry.added = plus;
    entry.truncated = minus.length !== oldLines.join("\n").length || plus.length !== newLines.join("\n").length;
    if (entry.truncated) truncated=true;
    left -= minus.length + plus.length;
    result.push(entry);
  }
  return {files:result,truncated};
}

export function classifyFailure(message, flags={}) {
  if (flags.scope || /permission denied|EACCES|EPERM|权限|授权|access is denied/i.test(message)) return "permission";
  if (flags.timedOut || /ENOENT|not found|not recognized|cannot find module|缺失依赖|超时|out of memory|disk full/i.test(message)) return "environment";
  if (flags.unknown || /not confirmed|未确认|无法确认/.test(message)) return "unknown";
  if (flags.failedTests || /assertion|编译错误|syntaxerror|typeerror|error TS\d+/i.test(message)) return "code";
  return "plan";
}
export const recoveryAdvice = {
  environment:"先核对依赖、资源与运行环境，再决定是否复验",
  permission:"等待用户核对授权和变更范围",
  code:"定位失败用例，说明新假设后再申请返工",
  plan:"回到目标与验收条件，重新分解问题",
  unknown:"证据不足，核对原任务，禁止自动重派",
};

function blocker(check,output,code) {
  if (/\b(?:EACCES|EPERM|permission denied|access is denied)\b|权限不足|拒绝访问/i.test(output)) return "permission";
  if (check.toolchain==="cuda" && (code===77 || /no CUDA-capable device|driver version is insufficient|device unavailable|no gpu/i.test(output))) return "device";
  if (/ENOENT|command not found|not recognized|could not find (?:compiler|program)|no .*compiler could be found|no module named|cannot find module/i.test(output)) return "toolchain";
}

function testSummary(check,output) {
  if(check.format==="ctest") {
    const rows=[...output.matchAll(/^(\d+)% tests passed, (\d+) tests failed out of (\d+)\s*$/gm)];
    if (rows.length!==1) return;
    const [,percent,fail,total]=rows[0].map(Number);
    const skip=/not run|skipped|disabled|no tests were found/i.test(output);
    return {tests:total,passed:skip || percent!==100?0:total,failed:fail,skipped:skip?1:0,cancelled:0,todo:0};
  }
  if(check.format==="python-unittest") {
    const rows=[...output.matchAll(/^Ran (\d+) tests? in [0-9.]+s\s*$/gm)];
    if(rows.length!==1) return;
    const total=Number(rows[0][1]),ok=/\nOK\s*$/.test(output);
    return {tests:total,passed:ok?total:0,failed:/^FAILED/m.test(output)?1:0,skipped:Number(output.match(/skipped=(\d+)/)?.[1]||0),cancelled:0,todo:0};
  }
}

export function evaluateCheck(check, result) {
  const {code,output,started,timedOut,truncated,signal,error,unconfirmed} = result;
  const summary = {id:check.id,label:check.label,source:"bridge",exit_code:code,signal:signal||null,
    started_at:result.startedAt,finished_at:now(),status:"insufficient",timed_out:!!timedOut,
    truncated:!!truncated,log:output.slice(-2600),...(unconfirmed && {unconfirmed:true})};
  summary.format=check.format;
  summary.toolchain=check.toolchain || (check.format==="node-test"?"node":"custom");
  let counts=testSummary(check,output);
  if (counts) summary.cases=counts;
  const blocked=blocker(check,error || output,code);
  if (check.format === "node-test") {
    const counter = kind => {
      const hits = [...output.matchAll(new RegExp("^(?:#|ℹ) +"+kind+" +([0-9]+)\\s*$","gm"))];
      return hits.length===1 ? Number(hits[0][1]) : null;
    };
    counts = {tests:counter("tests"),passed:counter("pass"),failed:counter("fail"),skipped:counter("skipped"),
      cancelled:counter("cancelled"),todo:counter("todo")};
    summary.cases = counts;
    // Keep a bounded list alongside totals. A skipped/todo case must never
    // be counted as a passing target, even when TAP prefixes it with "ok".
    const cases=[];
    for (const m of output.matchAll(/^\s*(?:(not ok|ok) \d+ - |([✖✔])) *([^\r\n]+)/gm)) {
      const name=m[3].replace(/ \([\d.]+ms\)$/,"");
      const status=/ # (?:SKIP|TODO)\b/i.test(name) ? "skipped" :
        m[1]==="not ok" || m[2]==="✖" ? "failed" : "passed";
      cases.push({name:name.slice(0,180),status});
    }
    summary.failures=cases.filter(item=>item.status==="failed").slice(0,12).map(item=>item.name);
    summary.case_results=cases.slice(0,24);
    if (cases.length>24) summary.omitted_cases=cases.length-24;
  }
  if (!started) summary.status="not_run";
  else if (unconfirmed || timedOut || error || signal || code===null || truncated) summary.status="insufficient";
  else if (blocked && (code!==0 || check.toolchain==="cuda")) summary.status="insufficient";
  else if (code!==0 || counts?.failed>0) summary.status="failed";
  else if (check.format==="build") summary.status="passed";
  else if (check.format==="marker") {
    if (check.marker && output.split(/\r?\n/).some(line=>line.trim()===check.marker)) summary.status="passed";
  } else if (counts?.tests>0 && counts.passed===counts.tests &&
      [counts.failed,counts.skipped,counts.cancelled,counts.todo].every(n=>n===0)) summary.status="passed";
  if (summary.status !== "passed") {
    summary.category = classifyFailure(error || output,{timedOut,unknown:summary.status==="insufficient",failedTests:counts?.failed>0});
    summary.next = recoveryAdvice[summary.category];
  }
  if (blocked && summary.status!=="passed") {
    summary.blocker=blocked;
    summary.category=blocked==="permission"?"permission":"environment";
    summary.next={device:"缺少可用设备或驱动",permission:"检查程序或输入权限不足",toolchain:"检查工具链或依赖缺失"}[blocked];
  }
  observeEntry(summary,check,output);
  return summary;
}

export async function checkDefinition(ctx,check) {
  const exe = await fs.realpath(check.executable).catch(err=>{
    throw Error(check.id+(["EPERM","EACCES"].includes(err.code)?" 检查程序权限不足":" 缺少已配置工具链或程序"));
  });
  if (isPathInside(ctx.root,exe)) throw denied();
  const stat = await fs.stat(exe,{bigint:true});
  if (!stat.isFile()) throw denied();
  if (check.entry) await inspectPath(ctx,check.entry.path);
  const inputs = [];
  for (const p of check.inputs) {
    const info = await inspectPath(ctx,p);
    inputs.push([p,await hashFile(info.file,info.stat)]);
  }
  return digest([check,exe,String(stat.size),String(stat.mtimeNs),String(stat.ctimeNs),String(stat.ino),inputs]);
}

// Programs and every argument originate in the operator's local profile.
// No shell, interpolated strings, inherited model settings or remote stdin.
export async function runCheck(ctx, check, {signal,onSpawn,measurement,roleInput}={}) {
  const startedAt = now();
  let output="",truncated=false,timedOut=false,started=false,unconfirmed=false;
  const log = chunk => {
    output += chunk;
    if (output.length>131072) {truncated=true;output=output.slice(-131072);}
  };
  const env = Object.fromEntries(["SystemRoot","WINDIR","PATH","TEMP","TMP","TMPDIR","LANG","LC_ALL"]
    .flatMap(k=>process.env[k] ? [[k,process.env[k]]] : []));
  env.NO_COLOR="1";
  const result = await new Promise(resolve=>{
    let timer, settled=false,stopping=false,child,ownership;
    const stop=async reason=>{
      if (settled || stopping) return;
      stopping=true;
      timedOut=reason==="timeout";
      const verify=await killProcessTreeVerified(child).catch(()=>({confirmedStopped:false}));
      unconfirmed=!verify.confirmedStopped;
      finish({code:null,signal:reason,childPid:child?.pid});
    };
    const abort=()=>void stop("cancelled");
    const finish = data => {
      if (settled) return;
      settled=true;
      clearTimeout(timer);
      signal?.removeEventListener("abort",abort);
      resolve(data);
    };
    try {
      signal?.throwIfAborted();
      const exe=check.executable;
      const args=[...check.args];
      if (check.format === "node-test") {
        if (!/^node(?:\.exe)?$/i.test(path.basename(exe)) || args[0]!=="--test" || args.length<2 ||
            args.slice(1).some(p=>p.startsWith("-") || !check.inputs.includes(p))) throw Error("Node 检查只接受已登记的测试文件");
        // Node 22 accepts only the experimental spelling. The check executable
        // can differ from the desktop runtime, so use the shared spelling.
        args.splice(0,1,"--permission","--allow-fs-read="+ctx.root,"--test","--experimental-test-isolation=none","--test-reporter=tap");
      }
      if (measurement && (!ctx.local || check!==ctx.policy.research?.runner)) throw Error("实验程序未授权");
      if(roleInput && (!ctx.local || !ctx.policy.team || exe!==process.execPath)) throw Error("角色执行器未授权");
      child=spawn(exe,args,{cwd:ctx.root,env,shell:false,windowsHide:true,stdio:[measurement || roleInput?"pipe":"ignore","pipe","pipe"]});
      if(measurement || roleInput) {
        child.stdin.on("error",()=>{truncated=true;});
        child.stdin.end(JSON.stringify(measurement || roleInput));
      }
      child.once("spawn",()=>{
        started=true;
        // A short-lived process can close before the lock update reaches disk.
        // Never report success or release the lock ahead of that update.
        if (onSpawn) ownership=Promise.resolve().then(()=>onSpawn(child.pid)).catch(()=>stop("ownership"));
      });
      child.stdout.setEncoding("utf8").on("data",log);
      child.stderr.setEncoding("utf8").on("data",log);
      child.once("error",e=>{log(e.message);if (!stopping) finish({code:null,error:e.message});});
      child.once("close",async(code,exitSignal)=>{
        await ownership;
        if (!stopping) finish({code,signal:exitSignal});
      });
      signal?.addEventListener("abort",abort,{once:true});
      timer=setTimeout(()=>void stop("timeout"),check.timeoutSeconds*1000);
    } catch (e) { log(e.message);finish({code:null,error:e.message}); }
  });
  output = redactText(output,{projectRoot:ctx.root,extraSecrets:ctx.service.getSecrets?.() || [],maxChars:131072});
  const replies=roleInput ? output.split(/\r?\n/).filter(line=>line.startsWith("BRIDGE_ROLE ")) : [];
  const samples=measurement ? output.split(/\r?\n/).filter(line=>line.startsWith("BRIDGE_SAMPLE ")) : [];
  return {...evaluateCheck(check,{...result,output,startedAt,started,timedOut,truncated,unconfirmed}),
    ...(replies.length===1 && {reply:replies[0].slice("BRIDGE_ROLE ".length)}),
    ...(samples.length===1 && {sample:samples[0].slice("BRIDGE_SAMPLE ".length)}),
    ...(unconfirmed && {childPid:result.childPid})};
}
