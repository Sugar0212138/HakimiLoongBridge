import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { atomicJSON, readJSON, withLock } from "./storage.mjs";
import { digest, denied } from "./harness-profile.mjs";
import { isPathInside, normalizeComparePath } from "./project-registry.mjs";
import { inspectPath, readText, walk } from "./project-reader.mjs";
import { parseSource, impactGraph } from "./project-symbols.mjs";
import { loadEvidence } from "./harness-evidence.mjs";

export const impactFields={target:z.string().trim().min(1).max(540),depth:z.number().int().min(1).max(8).optional()};

async function gitLinks(ctx,docs) {
  const git=ctx.policy.codeIndex.git;
  if (!git || !docs.length) return [];
  try {
    const exe=await fs.realpath(git);
    if(isPathInside(ctx.root,exe) || !/^git(\.exe)?$/i.test(path.basename(exe))) throw denied();
    const run=async args=>(await promisify(execFile)(exe,["--no-optional-locks","-c","core.fsmonitor=false",...args],{
      cwd:ctx.root,timeout:3000,maxBuffer:8388608,windowsHide:true,
      env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,GIT_TERMINAL_PROMPT:"0",GIT_NO_LAZY_FETCH:"1"}
    })).stdout;
    const root=(await run(["rev-parse","--show-toplevel"])).trim();
    if(normalizeComparePath(root)!==normalizeComparePath(ctx.root)) return [];
    const listing=await run(["ls-files","--stage","-z"]);
    const staged=new Set((await run(["diff","--cached","--no-ext-diff","--no-textconv","--name-only","-z"])).split("\0"));
    const blobs=new Map(listing.split("\0").map(l=>[l.slice(l.indexOf("\t")+1),l.split(" ")[1]]));
    return docs.map(d=>{
      const index=blobs.get(d.path);
      return {path:d.path,line:1,version:d.version,confidence:"observed",staged:staged.has(d.path),
        index_blob:index || null,working_blob:d.blob,comparison:!index?"untracked":index.length!==40?"unknown":index===d.blob?"equal":"different_bytes"};
    });
  } catch { return []; }
}

async function linkedEvidence(ctx,docs) {
  const result=[];
  const jobs=(await ctx.service.store.jobs()).filter(j=>j.projectId===ctx.project.id && j.cwd===ctx.root &&
    j.changeRequest?.revision===ctx.revision && (ctx.local || j.changeRequest.callerId===ctx.principal.id));
  for(const job of jobs.slice(-40)) {
    const row=await loadEvidence(ctx,job);
    if (!row?.version) continue;
    for (const doc of docs) {
      if (!row.changed_files?.includes(doc.path) && !job.changeRequest.requirements?.some(r=>r.entries.some(e=>e.path===doc.path))) continue;
      result.push({path:doc.path,line:1,version:row.version,confidence:"historical",evidence_id:row.evidence_id,
        work_order_id:row.work_order_id,job_id:row.job_id,round:row.round});
      if(result.length>=24) return result;
    }
  }
  return result;
}

async function refresh(ctx,file,rebuild) {
  const key=digest([1,ctx.revision,ctx.service.getSecrets?.()||[]]);
  const old=rebuild ? null:await readJSON(file,null);
  const prior=new Map((old?.key===key?old.docs:[]).map(d=>[d.path,d]));
  const state={entries:0,exhausted:false},docs=[];
  let parsed=0,bytes=0,truncated=false,symbols=0;
  for await (const info of walk(ctx,".","*",state)) {
    if (/\.pdf$/i.test(info.rel)) continue;
    if(info.bytes>2097152) {truncated=true;continue;}
    if ((bytes+=info.bytes)>67108864 || docs.length>=5000 || symbols>=180000) {truncated=true;break;}
    let doc=prior.get(info.rel);
    if(doc?.version!==info.version) {
      let blob;
      try {
        const text=await readText(ctx,info,{onBytes:bytes=>{
          if (ctx.policy.codeIndex.git) blob=createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex");
        }});
        doc={...parseSource(info,text),blob};
      } catch {truncated=true;continue;}
      parsed++;
    }
    docs.push(doc);
    symbols+=doc.defs.length+doc.refs.length;
    prior.delete(info.rel);
    if(doc.truncated) truncated=true;
  }
  await ctx.recheck();
  const data={key,docs};
  if (!old || old.key!==key || parsed || prior.size) await atomicJSON(file,data);
  return {docs,parsed,truncated:truncated||state.exhausted};
}

export async function projectImpact(ctx,{target,depth,rebuild=false}) {
  await ctx.recheck();
  if (!ctx.policy.codeIndex || !ctx.policy.enabled) throw denied("项目代码索引未启用");
  const file=path.join(ctx.folder,"code-index.json");
  const start=performance.now(),rss=process.memoryUsage().rss;
  const {docs,parsed,truncated}=await withLock(file,()=>refresh(ctx,file,rebuild));
  const split=performance.now();
  const {affected,tests,...graph}=impactGraph(docs,target,depth);
  const checked=docs.filter(d=>affected.includes(d.path) || graph.decisions.some(r=>r.path===d.path));
  const git=await gitLinks(ctx,checked);
  const evidence=await linkedEvidence(ctx,checked);
  const check_ids=ctx.policy.checks.filter(c=>affected.includes(c.entry?.path) || c.inputs.some(p=>affected.includes(p))).map(c=>c.id);
  for (const doc of checked) if((await inspectPath(ctx,doc.path)).version!==doc.version) throw denied("来源已变化，请重新查询");
  await ctx.recheck();
  const usage=process.memoryUsage();
  return {project_id:ctx.project.id,version:digest(docs.map(d=>[d.path,d.version])),...graph,
    truncated:truncated||graph.truncated,git,evidence,retest:{files:tests,check_ids},
    metrics:{documents:docs.length,parsed,refresh_ms:+(split-start).toFixed(2),query_ms:+(performance.now()-split).toFixed(2),
      bytes:(await fs.stat(file)).size,rss_delta:usage.rss-rss,rss:usage.rss}};
}
