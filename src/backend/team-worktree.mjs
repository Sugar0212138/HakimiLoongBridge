import path from "node:path";
import fs from "node:fs/promises";
import { z } from "zod";
import { TeamRole, keySchema, pathSchema, relativePath, within, denied, digest } from "./harness-profile.mjs";
import { isPathInside,normalizeComparePath } from "./project-registry.mjs";
import { inspectPath, readText } from "./project-reader.mjs";

const resources=z.number().int().positive();
const task=z.object({
  id:keySchema,role:TeamRole,owner:keySchema,goal:z.string().trim().min(1).max(1200),
  tree:keySchema.optional(),files:z.array(pathSchema).max(24),write:z.array(pathSchema).max(12).default([]),
  after:z.array(keySchema).max(32).default([]),cpu:resources,memoryMiB:resources,gpu:keySchema.optional()
}).strict();
export const TeamRequest=z.discriminatedUnion("action",[
  z.object({action:z.literal("run"),id:keySchema,tasks:z.array(task).min(1).max(48)}).strict(),
  ...["cancel","status","recover"].map(action=>z.object({action:z.literal(action),id:keySchema}).strict()),
]);
const output=z.object({
  verdict:z.enum(["pass","fail","decision"]).optional(),deferSeconds:z.number().int().positive().max(86400).optional(),
  summary:z.string().trim().min(1).max(3000),tokens:z.number().int().nonnegative().safe().optional(),
  edits:z.array(z.object({path:pathSchema,text:z.string().max(64000)}).strict()).max(12).default([]),
  measurement:z.object({conditions:keySchema,unit:keySchema,samples:z.array(z.number().finite().positive()).min(3).max(256),
    mode:z.enum(["simulated","cpu","gpu"])}).strict().optional()
}).strict();

export async function prepareTeam(ctx,tasks) {
  const ids=new Map(tasks.map(t=>[t.id,t])),seen=new Set(),ancestors=new Map();
  if(ids.size!==tasks.length) throw Error("重复的角色任务");
  function visit(id) {
    if(ancestors.has(id)) return ancestors.get(id);
    const t=ids.get(id);
    if(!t || seen.has(id)) throw Error("角色任务依赖缺失或存在循环");
    seen.add(id);
    const deps=new Set(t.after);
    for (const name of t.after) for (const s of visit(name)) deps.add(s);
    ancestors.set(id,deps);
    return deps;
  }
  const files=new Map();
  for(const t of tasks) {
    visit(t.id);
    if (t.write.length) {
      if(t.role!=="development" || !t.tree) throw Error("只读角色不能创建改动，开发角色需独立工作树");
      if ((await ctx.service.store.settings()).sandbox==="read-only" ||
          !ctx.project.allowedSandboxes.includes("workspace-write")) throw denied();
      if (t.write.some(f=>!t.files.includes(f) || !within(ctx.policy.write,f))) throw denied();
    }
    for(const p of t.files) {
      if (relativePath(p)!==p) throw denied();
      if(!files.has(p)) files.set(p,await inspectPath(ctx,p));
    }
  }
  for(const a of tasks) for(const b of tasks) {
    if(a===b || !a.tree || a.tree!==b.tree || !(a.write.length || b.write.length)) continue;
    if(!ancestors.get(a.id).has(b.id) && !ancestors.get(b.id).has(a.id)) throw Error("同一工作树存在未排序的读写冲突");
  }
  const rows=[...files.values()].sort((a,b)=>a.rel.localeCompare(b.rel));
  if(rows.reduce((n,f)=>n+f.bytes,0)>4*1024*1024) throw Error("请收窄已授权输入");
  const snapshots=[];
  for (const f of rows) snapshots.push({path:f.rel,version:f.version,text:await readText(ctx,f)});
  return snapshots;
}

// An isolated tree contains only authorized UTF-8 inputs. A full checkout
// would also copy paths excluded by the registration's read policy.
export async function materialize(ctx,run,inputs) {
  const root=path.join(ctx.folder,"candidates",run.key);
  await fs.mkdir(path.dirname(root),{recursive:true});
  await fs.mkdir(root);
  for (const tree of new Set(run.tasks.map(t=>t.tree))) {
    const dir=treeDir(ctx,run,tree);
    await fs.mkdir(dir);
    for(const f of inputs) {
      if(!run.tasks.some(t=>t.tree===tree && t.files.includes(f.path))) continue;
      const file=path.join(dir,f.path);
      await fs.mkdir(path.dirname(file),{recursive:true});
      await fs.writeFile(file,f.text,{flag:"wx"});
    }
  }
}
export const treeDir=(ctx,run,tree)=>path.join(ctx.folder,"candidates",run.key,tree?"tree-"+digest(tree).slice(0,24):"baseline");

async function location(ctx,run,task,p) {
  const file=path.join(treeDir(ctx,run,task.tree),relativePath(p));
  const stat=await fs.lstat(file);
  if (!stat.isFile() || stat.nlink!==1 || (run.desktop && stat.size>192000) ||
      normalizeComparePath(await fs.realpath(file))!==normalizeComparePath(file)) throw denied();
  return file;
}

export async function roleInput(ctx,run,t) {
  const files=[];
  for(const p of t.files) {
    const info=await inspectPath(ctx,p);
    if(info.version!==run.versions[p]) throw Error("source changed");
    const text=await fs.readFile(await location(ctx,run,t,p),"utf8");
    if(digest(text)!==run.hashes[p] && !run.tasks.some(other=>other.status==="completed" && other.tree===t.tree &&
      other.result.edits.some(e=>e.path===p && e.version===digest(text)))) throw Error("candidate changed");
    files.push({path:p,text});
  }
  return {role:t.role,model:t.model,goal:t.goal,owner:t.owner,files,write:t.write,baseline:run.baseline,
    previous:run.tasks.filter(p=>t.after.includes(p.id)).map(p=>({id:p.id,summary:p.result?.summary || "任务未完成"}))};
}

export async function adapterCheck(ctx,t) {
  const m=ctx.policy.team.models.find(m=>m.id===t.model);
  const file=await fs.realpath(m.adapter);
  if(isPathInside(ctx.root,file) || !file.endsWith(".mjs") || digest(await fs.readFile(file))!==m.sha256)
    throw denied("本机适配器未获批准");
  return {id:t.id,label:m.id,format:"marker",marker:"ROLE_DONE",executable:process.execPath,
    args:["--permission","--allow-fs-read="+file,file],timeoutSeconds:m.timeoutSeconds};
}

export async function applyRole(ctx,run,t,reply) {
  const data=output.parse(JSON.parse(reply));
  if(data.deferSeconds && (data.edits.length || data.verdict || data.measurement)) throw denied();
  if ((data.measurement && t.role!=="experiment") || (t.role==="experiment" && !data.measurement) ||
      new Set(data.edits.map(e=>e.path)).size!==data.edits.length || data.edits.some(e=>!t.write.includes(e.path)))
    throw denied();
  const edits=[];
  for (const edit of data.edits) {
    const file=await location(ctx,run,t,edit.path);
    await fs.writeFile(file,edit.text);
    edits.push({path:edit.path,version:digest(edit.text)});
  }
  return {...data,edits};
}

export function integration(run) {
  const writes=new Map(),comparisons=[];
  const measured=run.tasks.filter(t=>t.status==="completed" && t.result.measurement);
  for(const t of run.tasks.filter(t=>t.status==="completed")) for(const edit of t.result.edits) {
    if(!writes.has(edit.path)) writes.set(edit.path,[]);
    writes.get(edit.path).push({task:t.id,owner:t.owner,tree:t.tree,version:edit.version});
  }
  const conflicts=[...writes].filter(([,rows])=>new Set(rows.map(r=>r.tree)).size>1)
    .map(([path,edits])=>({path,edits,owners:edits.map(e=>e.owner)}));
  for(const [i,a] of measured.entries()) for(const b of measured.slice(i+1)) {
    const left=a.result.measurement,right=b.result.measurement;
    const differences=["conditions","unit","mode"].filter(k=>left[k]!==right[k]);
    if(left.samples.length!==right.samples.length) differences.push("repeats");
    if(digest([...a.files].sort())!==digest([...b.files].sort())) differences.push("files");
    comparisons.push({tasks:[a.id,b.id],baseline:run.baseline,comparable:!differences.length,differences});
  }
  return {conflicts,comparisons};
}
