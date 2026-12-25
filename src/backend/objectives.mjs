import fs from "node:fs/promises";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {z} from "zod";
import {atomicJSON,readJSON,withLock} from "./storage.mjs";
import {digest,relativePath,workspaceLedger} from "./harness-profile.mjs";
import {localContext} from "./harness-admin.mjs";
import {workspacePermission} from "./workspace.mjs";
import {inspectPath} from "./project-reader.mjs";
import {digestBlocks} from "./file-digest.mjs";
import {inspectGit} from "./board-git.mjs";
import {roomId,checkSharedFields} from "./collaboration-room.mjs";
import {evidenceAction,evidenceOps,matrix} from "./objective-evidence.mjs";
import {planOps,planAction,inProgress} from "./objective-plans.mjs";
import {workflowOps,workflowAction} from "./objective-workflows.mjs";

const title=z.string().trim().min(1).max(200);
const options={goal:title,requirements:z.array(title).min(1).max(32),
  purpose:z.enum(["career","research","other"])};
const project=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/);
const ref=z.object({binding:roomId,card:roomId}).strict();
const source={project,alias:z.string().trim().min(1).max(60),input:z.enum(["files","git"]),
  paths:z.array(z.string().max(400)).max(40),board:ref.optional(),location:z.enum(["local","server"])};
const stamp=z.string().regex(/^[0-9a-f]{64}$/);
const op=(kind,fields={})=>z.object({kind:z.literal(kind),id:roomId,revision:roomId,...fields}).strict();
const schema=z.discriminatedUnion("kind",[
  z.object({kind:z.literal("list")}).strict(),
  z.object({kind:z.literal("new"),id:roomId,...options}).strict(),
  op("view"),op("revise",options),op("preview",source),op("bind",{...source,confirm:stamp}),
  op("unbind",{source:roomId}),op("matrix"),
  ...evidenceOps(op),
  ...planOps(op),
  ...workflowOps(op),
]);

const current=g=>g.history.at(-1);
export async function permitted(service,id) {
  const ctx=await localContext(service,id);
  const grant=await workspacePermission(ctx);
  ctx.recheck=async()=>{
    if(await workspacePermission(await localContext(service,id))!==grant) throw Error("项目登记或授权已变化");
  };
  return {ctx,grant};
}
async function fileDigest(ctx,info) {
  if(info.bytes>64*1024*1024) throw Error("单份资料限 64 MiB");
  const fd=await fs.open(info.file,"r");
  try {
    const stat=await fd.stat({bigint:true});
    if(["dev","ino","ctimeNs","mtimeNs","size","nlink"].some(k=>stat[k]!==info.stat[k])) throw Error("资料已变化");
    const hash=await digestBlocks(fd,info.bytes);
    if((await inspectPath(ctx,info.rel)).version!==info.version) throw Error("读取期间资料已变化");
    return hash;
  } finally {await fd.close();}
}

async function lookup(env,p,prior) {
  const {service,access}=env;
  const {ctx,grant}=await permitted(service,p.project);
  const registration=path.basename(ctx.folder);
  if(prior && (prior.registration!==registration || prior.grant!==grant)) throw Error("登记或共享授权已变化");
  const files=[];
  if(!p.paths.length && p.input==="files") throw Error("需要选择至少一份资料");
  if(p.board && p.input!=="git" || p.location==="server" && !p.board) throw Error("服务器需绑定已关联的看板 Git 任务");
  let git,repository,device,environment;
  if(p.input==="git") {
    git=await inspectGit(ctx.root);
    if(git.dirty) throw Error("Git 版本有未提交内容，请先核对版本或只选授权资料");
  }
  if(p.board) {
    const v=await access(p.project,p.board,{op:"inspect"});
    if(!v.linked || !v.git.available || v.git.head!==git.head) throw Error("请先确认看板关联和指定基线");
    repository=v.code.repository;
    device=v.device;
    if(p.location==="server") {
      if(![v.code.baseline,...v.code.deliveries.map(d=>d.commit)].includes(git.head)) throw Error("请先交付指定服务器输入");
    }
  }
  let bytes=0;
  for(const raw of p.paths) {
    const rel=relativePath(raw);
    if(files.some(f=>f.path===rel)) throw Error("文件重复");
    const info=await inspectPath(ctx,rel);
    const match=prior?.files.find(f=>f.path===rel && f.stat===info.version);
    if(!match) bytes+=info.bytes;
    if(bytes>128*1024*1024) throw Error("本次所选资料限 128 MiB");
    files.push({path:rel,stat:info.version,hash:match?.hash??await fileDigest(ctx,info)});
  }
  await ctx.recheck();
  const version=digest([git?.head,files.map(f=>[f.path,f.hash])]);
  const data={registration,grant,files,version,repository,device,node:undefined,commit:git?.head,identity:git?.identity};
  if(prior && ["version","identity","device","repository"].some(k=>data[k]!==prior[k])) throw Error("输入版本或执行设备已变化");
  if(p.location==="server") {
    let server;
    try {server=await access(p.project,p.board,{op:"node",expected:prior?.node,action:{kind:"status"}});}
    finally {await ctx.recheck();}
    if(prior && prior.node!==server.node) throw Error("输入版本或执行设备已变化");
    data.node=server.node;
    const {os,architecture,runtime,actions,tools,free,gpu}=server;
    environment={os,architecture,runtime,actions,tools,free,gpu,checked:Date.now()};
  }
  return {data,ctx,bytes,environment};
}

const lastVerified=(environment,node)=>({checked:environment.checked,os:environment.os,node});
function publicSource(s) {
  return {id:s.id,alias:s.alias,version:s.version,commit:s.commit,repository:s.repository,location:s.location,
    node:s.node,paths:s.paths,input:s.input,project:s.project};
}
async function describe(env) {
  const {g}=env;
  const sources=[];
  let changed=false;
  for(const s of g.sources.filter(s=>!s.unbound)) {
    try {
      const {environment}=await env.resolve(s.id);
      const view={...publicSource(s),available:true};
      if(environment) {
        view.environment=environment;
        s.lastKnown=lastVerified(environment,s.node);
        changed=true;
      }
      sources.push(view);
    } catch(e) {
      const view={id:s.id,alias:s.alias,available:false};
      if(s.lastKnown && e.code==="NODE_OFFLINE" && s.lastKnown.node===s.node) view.lastKnown=s.lastKnown;
      else if(s.lastKnown) {delete s.lastKnown;changed=true;}
      sources.push(view);
    }
  }
  if(changed) await env.save();
  return {id:g.id,...current(g),history:g.history,sources,controller:(await env.service.store.settings()).activeController||"agy",
    pending:g.references.filter(r=>!r.revoked).map(r=>({id:r.reference,source:r.source,requirement:r.requirement,
      outdated:r.revision!==current(g).revision || !sources.some(s=>s.id===r.source && s.available)}))};
}

export async function objectiveAction(scope,input,access) {
  const a=schema.parse(input);
  const {service}=scope;
  const {ctx:owner,grant}=await permitted(service,scope.id);
  if(path.basename(owner.folder)!==scope.registration) throw Error("发起项目登记已变化");
  const dir=path.join(owner.folder,"objectives-v1");
  const file=path.join(dir,"index.json");
  return withLock(file,async()=>{
    await owner.recheck();
    const goals=await readJSON(file,[]);
    const save=async()=>{await owner.recheck();await atomicJSON(file,goals);};
    if(a.kind==="list") {
      return goals.map(g=>({id:g.id,...current(g)}));
    }
    let g=goals.find(g=>g.id===a.id);
    if(a.kind==="new") {
      if(g) {
        if(g.created!==digest(a)) throw Error("工作空间编号冲突");
        return {id:g.id,...g.history[0],recheck:[]};
      }
      g={id:a.id,created:digest(a),history:[],sources:[],references:[]};
      goals.push(g);
    } else if(!g || current(g).revision!==a.revision) throw Error("目标或修订已变化，请刷新");
    if(a.kind==="new" || a.kind==="revise") {
      if(inProgress(g)) throw Error("请先核对在途任务，结束或取消原计划后再修改目标");
      if(new Set(a.requirements).size!==a.requirements.length) throw Error("验收要求重复");
      const next={revision:randomUUID(),goal:a.goal,purpose:a.purpose,requirements:a.requirements,at:Date.now()};
      g.history.push(next);
      await save();
      return {id:g.id,...next,recheck:g.references.filter(r=>!r.revoked).map(r=>r.reference)};
    }
    const resolved=new Map();
    const env={service,owner,access,g,grant,save,dir,goal:current(g),
      recheck:async id=>{resolved.delete(id);return env.resolve(id);},
      resolve:async id=>{
        const s=g.sources.find(s=>s.id===id && !s.unbound);
        if(!s) throw Error("来源已移除");
        if(!resolved.has(id)) resolved.set(id,lookup(env,s,s).then(result=>({...result,s})));
        return resolved.get(id);
      }};
    if(a.kind==="view") return describe(env);
    if(["propose","arm","progress","tick","cancel","pause","resume","decide"].includes(a.kind)) return planAction(env,a);
    if(a.kind==="unbind") {
      if(inProgress(g) && g.plan.tasks.some(t=>t.source===a.source)) throw Error("计划仍在使用该项目，请先核对原作业");
      const s=g.sources.find(s=>s.id===a.source);
      if(!s) throw Error("来源不存在");
      s.unbound??=Date.now();
      await save();
      return {recheck:g.references.filter(r=>r.source===a.source).map(r=>r.reference)};
    }
    if(a.kind==="preview" || a.kind==="bind") {
      const {project,alias,input,paths,location,board}=a;
      checkSharedFields({text:alias},{projectRoot:owner.root,extraSecrets:service.getSecrets?.()||[]});
      const {data,bytes,environment}=await lookup(env,a);
      const source={project,alias,input,paths,location,board,...data};
      const confirm=digest([grant,a.id,a.revision,source]);
      if(a.kind==="preview") return {...publicSource(source),bytes,confirm};
      if(a.confirm!==confirm) throw Error("来源预览已变化");
      const existing=g.sources.find(s=>s.confirm===confirm && !s.unbound);
      if(existing) return publicSource(existing);
      if(g.sources.some(s=>!s.unbound && s.alias===alias)) throw Error("请为不同来源设置不同别名");
      const item={...source,id:randomUUID(),confirm};
      if(environment) item.lastKnown=lastVerified(environment,item.node);
      g.sources.push(item);
      await save();
      return publicSource(item);
    }
    return withLock(workspaceLedger(service.dir),()=>{
      if(a.kind==="matrix") return matrix(env);
      if(["career","compare","paper","adopt","outputs","linkDelivery"].includes(a.kind)) return workflowAction(env,a);
      return evidenceAction(env,a);
    });
  });
}
