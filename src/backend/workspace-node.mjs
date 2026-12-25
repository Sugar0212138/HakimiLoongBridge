import fs from "node:fs/promises";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {z} from "zod";
import {roomId,credential} from "./collaboration-room.mjs";
import {branch,oid} from "./board-code-protocol.mjs";
import {git,value,inspectGit,hasCommit} from "./board-git.mjs";
import {atomicJSON,readJSON,withLock} from "./storage.mjs";
import {digest} from "./harness-profile.mjs";
import {jobOperation,runningJob,jobView} from "./workspace-jobs.mjs";
import {observeRequest} from "./workspace-observation.mjs";
import {capacity,needs} from "./placement.mjs";

const hash=z.string().regex(/^[0-9a-f]{64}$/);
const serial=z.number().int().nonnegative().safe();
const absolute=z.string().min(1).refine(v=>path.isAbsolute(v));
const scope={room:roomId,member:roomId,card:roomId,repository:roomId,baseline:oid};
const right=z.enum(["view","create","run","deliver","archive","models","metrics","logs","control"]);
const grant=z.object({device:roomId,keyHash:hash,rights:z.array(right),expires:serial,directory:z.boolean().optional()}).strict();
const directory=z.object({host:roomId,registration:roomId,project:z.string().regex(/^[\p{L}\p{N} _.-]{1,64}$/u)}).strict();
const adapter=z.object({entry:absolute,sha256:hash,commits:z.array(oid).max(100)}).strict().optional();
const config=z.object({...scope,node:roomId,alias:z.string().regex(/^[\p{L}\p{N} _.-]{1,48}$/u),
  handoff:z.object({decision:z.string().max(300),next:z.string().max(300)}).strict().optional(),
  mirror:absolute,maxSpaces:serial.min(1).max(32),maxBytes:serial.min(1),
  grants:z.array(grant).max(100),allowedTests:z.array(oid).default([]),maxSeconds:serial.min(1).max(86400),
  maxRuns:serial.max(1000),tools:z.array(z.string().max(60)).max(16).default([]),
  adapters:z.object({build:adapter,codex:adapter,agy:adapter}).strict().default({}),
  gpu:z.string().regex(/^[a-zA-Z0-9_.-]{1,60}$/).optional(),directory:directory.optional()}).strict();
const op=(kind,fields={})=>z.object({kind:z.literal(kind),...fields}).strict();
const target={space:roomId};
const generation={job:roomId,epoch:serial};
export const nodeAction=z.discriminatedUnion("kind",[
  op("status"),op("create",{request:roomId,branch,commit:oid}),op("inspect",target),
  op("archive",{...target,confirm:hash}),op("deliver",{...target,confirm:hash,branch}),
  op("run",{...target,commit:oid,request:roomId,check:z.enum(["diff","test","build","codex","agy"]),seconds:serial.min(1),
    task:z.string().trim().min(1).max(600).optional(),maxTokens:serial.max(10000000).optional(),instance:roomId.optional(),needs:needs.optional()}),
  op("cancelPending",{...target,request:roomId,inputHash:hash,instance:roomId}),
  op("watch",{request:roomId,instance:roomId}),
  op("read",{job:roomId,offset:serial,instance:roomId.optional()}),op("take",generation),op("cancel",generation),
]);
const wire=z.object({...scope,node:roomId,device:roomId,pin:hash.optional(),action:nodeAction}).strict();
const discovery=z.object({node:roomId,device:roomId,action:op("directory",{expected:hash.optional(),
  withdraw:z.literal(true).optional(),summary:z.literal(true).optional(),observe:observeRequest.optional(),
  control:z.union([op("take",generation),op("cancel",generation)]).optional(),handoff:z.literal(true).optional()})}).strict();
const deny=()=>{throw Error("设备、任务或操作未获授权");};
const needed={create:"create",archive:"archive",deliver:"deliver",run:"run",cancel:"run",cancelPending:"run",take:"run"};
const idShape=Object.keys(scope);
export const settings=async dir=>config.parse(await readJSON(path.join(dir,"node.json"),null));
function authorize(c,a,keyHash,permission) {
  const g=c.grants.find(item=>item.device===a.device && item.keyHash===keyHash);
  if(!g || g.expires<=Date.now() || !g.rights.includes("view") || permission && !g.rights.includes(permission) ||
    c.node!==a.node || idShape.some(k=>c[k]!==a[k])) deny();
  return g;
}
export const stateFile=dir=>path.join(dir,"state-v1.json");
export const folder=(dir,id)=>path.join(dir,"trees",roomId.parse(id));
export const workspaceOwner=c=>digest([c.node,c.mirror,...idShape.map(k=>c[k])]);
const statIfPresent=file=>fs.lstat(file).catch(err=>{
  if(err.code!=="ENOENT") throw err;
  return null;
});
async function checkParent(dir) {
  const stat=await statIfPresent(dir);
  if(stat && (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(dir)!==dir)) deny();
}

// Offline administration only. Never accept a path, delete files or reconstruct
// an interrupted checkout through the node protocol.
export async function recoverCreation(root,space,confirm) {
  const dir=await fs.realpath(root),file=stateFile(dir);
  roomId.parse(space);
  return withLock(file,async()=>{
    const c=await settings(dir),state=await readJSON(file,null);
    if(state?.owner!==workspaceOwner(c)) deny();
    const s=state.spaces.find(item=>item.id===space);
    if(s?.status!=="creating" || s.identity || s.delivered) throw Error("仅可关闭创建中断的登记");
    if(state.jobs.some(j=>j.space===space || runningJob(j))) throw Error("存在关联作业或在途作业，请先核对");
    for(const parent of ["trees","archive"]) {
      const base=path.join(dir,parent);
      await checkParent(base);
      if(await statIfPresent(path.join(base,space))) throw Error("副本目录仍存在，请先核对并备份到节点目录之外");
    }
    const stamp=digest(["recover-creation",dir,c,state.owner,state.instance,s]);
    const preview={node:c.node,card:c.card,member:c.member,space,branch:s.branch,commit:s.commit,at:s.at};
    if(confirm===undefined) return {...preview,status:"preview",confirm:stamp};
    if(confirm!==stamp) throw Error("预览已变化，请重新核对");
    s.status="archived";
    s.interrupted=true;
    s.at=Date.now();
    state.audit.push({kind:"recover-creation",actor:"local-admin",at:s.at,member:c.member,card:c.card,space,result:"ok"});
    state.audit=state.audit.slice(-2000);
    await atomicJSON(file,state);
    return {...preview,status:"closed"};
  });
}
async function sizeOf(dir) {
  const todo=[dir];
  let size=0,count=0;
  while(todo.length) {
    const parent=todo.pop();
    for(const name of await fs.readdir(parent,{withFileTypes:true})) {
      if(++count>200000) throw Error("文件数量超限，请在节点核对");
      const file=path.join(parent,name.name);
      const stat=await fs.lstat(file);
      if(stat.isDirectory()) todo.push(file);
      else size+=stat.size;
    }
  }
  return size;
}
export async function workspaceView(dir,c,s) {
  const root=folder(dir,s.id);
  const stat=await fs.lstat(root);
  if(!stat.isDirectory() || await fs.realpath(root)!==root) deny();
  const info=await inspectGit(root,c.baseline);
  if(!info.available || info.identity!==s.identity) deny();
  const files=await value(root,["diff","--no-ext-diff","--no-textconv","--stat",c.baseline,"--"]);
  const edits=await value(root,["status","--porcelain","--untracked-files=all","--ignored","--ignore-submodules=none"]);
  const bytes=await sizeOf(root);
  const merged=await git(root,["merge-base","--is-ancestor",c.baseline,info.head],{codes:[0,1]});
  const pinned=info.head===s.commit || info.head===s.delivered;
  const view={space:s.id,head:info.head,files:files.slice(0,4000),edits:edits.slice(0,4000),
    dirty:!!edits || info.dirty,bytes,over:bytes>c.maxBytes,unpublished:!pinned,related:merged.code===0};
  return {...view,confirm:digest([s.id,info.identity,info.head,info.changes,edits,files,s.delivered])};
}
async function createWorkspace(ctx,p) {
  const {dir,c,state,save,check}=ctx;
  const prior=state.spaces.find(s=>s.id===p.request);
  if(prior) {
    if(prior.hash!==digest(p)) throw Error("同一编号的内容已变化");
    if(prior.status==="archived") throw Error("原副本登记已关闭，请核对记录");
    if(prior.status!=="ready") throw Error("创建未确认，请在节点核对保留目录和原登记");
    return prior.id;
  }
  if(state.spaces.filter(s=>s.status!=="archived").length>=c.maxSpaces)
    throw Error("活动工作区已达上限，请先核对改动和回收记录");
  const head=await value(c.mirror,["rev-parse","--verify","refs/heads/"+p.branch+"^{commit}"]);
  if(head!==p.commit || !await hasCommit(c.mirror,c.baseline)) throw Error("节点分支与指定提交不一致");
  await git(c.mirror,["merge-base","--is-ancestor",c.baseline,p.commit]);
  const s={id:p.request,hash:digest(p),branch:p.branch,commit:p.commit,status:"creating",at:Date.now()};
  state.spaces.push(s);
  await save();
  const root=folder(dir,s.id);
  await fs.mkdir(path.dirname(root),{recursive:true,mode:0o700});
  await checkParent(path.dirname(root));
  await fs.mkdir(root,{mode:0o700});
  await git(root,["init","--quiet",...(head.length===64?["--object-format=sha256"]:[])]);
  await git(root,["fetch","--no-tags","--no-recurse-submodules","--",c.mirror,"refs/heads/"+s.branch],
    {network:true,env:{GIT_ALLOW_PROTOCOL:"file"}});
  if(await value(root,["rev-parse","FETCH_HEAD"])!==p.commit) throw Error("创建期间分支已移动");
  await check();
  await git(root,["switch","--detach",p.commit]);
  const info=await inspectGit(root,c.baseline);
  if(info.head!==p.commit || !info.available) throw Error("创建未确认，请在节点核对目录");
  s.identity=info.identity;
  s.status="ready";
  s.bytes=await sizeOf(root);
  await save();
  return s.id;
}
async function act(ctx,p) {
  const {state,c,dir,check,save}=ctx;
  if(p.kind==="create") return {space:await createWorkspace(ctx,p)};
  if(p.kind==="cancelPending") return jobOperation(ctx,p);
  const s=state.spaces.find(w=>w.id===p.space && w.status==="ready");
  if(p.space && !s) throw Error("目录尚未就绪或已回收，请在节点核对");
  if(["run","read","watch","take","cancel"].includes(p.kind)) return jobOperation(ctx,p,s);
  if(p.kind==="status") return {};
  const v=await workspaceView(dir,c,s);
  if(p.kind==="inspect") return {detail:v};
  if(p.confirm!==v.confirm || v.dirty || !v.related || state.jobs.some(j=>j.space===s.id && runningJob(j)))
    throw Error("目录有修改、作业未结束或预览已变化，请重新核对");
  const root=folder(dir,s.id);
  await check();
  if(p.kind==="archive") {
    if(v.unpublished) throw Error("请先交付未推送提交");
    const archive=path.join(dir,"archive");
    await fs.mkdir(archive,{recursive:true,mode:0o700});
    await checkParent(archive);
    if(await statIfPresent(path.join(archive,s.id))) throw Error("保留目录已存在，请在节点核对");
    await fs.rename(root,path.join(archive,s.id));
    s.status="archived";
  } else {
    if(v.over || !p.branch.startsWith("bridge/")) throw Error("请核对配额并使用 bridge/ 分支");
    const ref="refs/heads/"+p.branch;
    const prior=await value(c.mirror,["rev-parse","--verify","--quiet",ref],{codes:[0,1]});
    if(prior && prior!==v.head) throw Error("分支已存在，请新建交付分支");
    if(!prior) {
      await git(c.mirror,["fetch","--no-tags","--no-write-fetch-head","--",root,v.head],
        {network:true,env:{GIT_ALLOW_PROTOCOL:"file"}});
      await check();
      await git(c.mirror,["update-ref",ref,v.head,"0".repeat(v.head.length)]);
    }
    if(await value(c.mirror,["rev-parse",ref])!==v.head) throw Error("请核对远端回执");
    s.delivered=v.head;
    s.deliveryBranch=p.branch;
  }
  s.at=Date.now();
  await save();
  return {space:s.id};
}

export async function nodeOperation(root,key,input) {
  const dir=await fs.realpath(root);
  const catalog=input?.action?.kind==="directory";
  const request=(catalog?discovery:wire).parse(input), p=request.action;
  const keyHash=digest(credential.parse(key));
  const file=stateFile(dir);
  return withLock(file,async()=>{
    const c=await settings(dir);
    // Directory lookup discloses just this preconfigured scope and only
    // with a per-device opt-in. Legacy grants do not acquire discovery.
    const a=catalog?{...request,...Object.fromEntries(idShape.map(k=>[k,c[k]]))}:request;
    const permission=Object.hasOwn(needed,p.kind)?needed[p.kind]:null;
    const permissionSet=authorize(c,a,keyHash,permission),rights=permissionSet.rights;
    if(catalog&&(!c.directory||!permissionSet.directory))deny();
    const state=await readJSON(file,{owner:workspaceOwner(c),spaces:[],jobs:[],audit:[]});
    if(state.owner!==workspaceOwner(c)) deny();
    state.instance??=randomUUID();
    if(a.pin&&(!permissionSet.directory||!c.directory||state.withdrawn?.[a.pin]||
      a.pin!==digest([state.instance,state.owner,c.directory,permissionSet])))deny();
    if(p.instance && p.instance!==state.instance) throw Error("节点登记已变化，请核对原作业");
    const save=()=>atomicJSON(file,state);
    const check=async()=>{
      const fresh=await settings(dir);
      authorize(fresh,a,keyHash,permission);
      if(digest(c)!==digest(fresh)) deny();
    };
    if(catalog) {
      const pin=digest([state.instance,state.owner,c.directory,permissionSet]);
      if(p.expected&&p.expected!==pin)deny();
      const requests=[p.summary,p.withdraw,p.observe,p.control,p.handoff].filter(Boolean).length;
      if(requests>1||requests&&!p.expected)deny();
      await check();
      if(p.withdraw) {
        if(!p.expected)deny();
        state.withdrawn??={};
        if(!state.withdrawn[pin]) {
          if(Object.keys(state.withdrawn).length>=4096)throw Error("撤销记录已满，请核对节点登记");
          state.withdrawn[pin]=Date.now();
          await save();
        }
        return {withdrawn:pin};
      }
      if(state.withdrawn?.[pin])deny();
      if(p.control) {
        const action=p.control;
        const job=state.jobs.find(j=>j.id===action.job);
        if(!job||!rights.includes("run")||!rights.includes("control")||
          action.kind==="take"&&job.device===a.device||action.kind==="cancel"&&job.keyHash!==keyHash)deny();
        const event={at:Date.now(),device:a.device,member:a.member,card:a.card,kind:action.kind,
          job:job.id,space:job.space,epoch:action.epoch,result:"pending"};
        state.audit.push(event);
        state.audit=state.audit.slice(-2000);
        try {
          await check();
          await jobOperation({dir,c,state,a,keyHash,save,check,event},action);
          event.result="ok";
          return {pin,job:job.id,epoch:job.epoch,here:job.device===a.device,cancelling:!!job.cancel};
        } finally {
          if(event.result==="pending")event.result="failed";
          await save();
        }
      }
      if(p.handoff) {
        const j=state.jobs.at(-1);
        return {pin,baseline:c.baseline,decision:c.handoff?.decision||"",next:c.handoff?.next||"",
          job:j&&{id:j.id,epoch:j.epoch,commit:j.commit,status:jobView(j,a.device).status}};
      }
      if(p.observe) {
        if(!p.expected||p.summary||!rights.includes(p.observe.kind))deny();
        const job=p.observe.kind==="logs"&&state.jobs.find(j=>j.id===p.observe.job);
        if(p.observe.kind==="logs"&&!job)deny();
        const {query}=await import("./query-plugins.mjs");
        const report=await query(dir,"nodes.observe",p.observe,{dir,job,gpu:c.gpu,recheck:check});
        await check();
        return {pin,report};
      }
      if(!state.catalogued) {
        state.catalogued=true;
        await save();
      }
      const identity={node:c.node,instance:state.instance,host:c.directory.host,registration:c.directory.registration,
        project:c.directory.project,os:process.platform,architecture:process.arch,pin,rights,expires:permissionSet.expires};
      if(!p.summary)return identity;
      // One configured card per node. Do not copy task text, paths, logs,
      // other principals or remote credentials into an inventory response.
      const details={
        source:digest([c.room,c.card,c.repository]),owner:digest([c.room,c.member]),repository:c.repository,baseline:c.baseline,
        at:Date.now(),runs:state.jobs.length,spaces:state.spaces.filter(s=>s.status==="ready").slice(-32)
          .map(s=>({id:s.id,branch:s.branch,commit:s.commit})),
        jobs:state.jobs.slice(-20).map(job=>{
          const j=jobView(job,a.device);
          return {id:j.id,request:j.request,epoch:j.epoch,space:j.space,status:j.status,here:j.here,check:j.check,cancelling:!!j.cancel,
            at:j.at,heartbeat:j.heartbeat,ended:j.ended,commit:j.commit};
        })
      };
      return {...identity,details};
    }
    const event={at:Date.now(),device:a.device,member:a.member,card:a.card,kind:p.kind,
      request:p.request,
      space:p.space||state.jobs.find(j=>j.id===p.job)?.space||p.request,job:p.job,result:"pending"};
    state.audit.push(event);
    state.audit=state.audit.slice(-2000);
    try {
      const result=await act({a,c,dir,state,save,check,keyHash,event,ownership:state.owner},p);
      await check();
      event.result="ok";
      const identity={node:c.node,instance:state.instance,features:["cancelPending","jobWatch"],baseline:c.baseline};
      if(p.kind==="watch" || p.kind==="read" && p.instance) return {...identity,...result};
      const busy=state.jobs.some(runningJob);
      const actions=rights.includes("run")?["diff",...(c.allowedTests.length?["test"]:[]),
        ...Object.keys(c.adapters).filter(k=>k==="build" || rights.includes("models"))]:[];
      return {...identity,alias:c.alias,os:process.platform,tools:c.tools,
        ...(rights.includes("metrics")&&rights.includes("run")&&["inspect","status"].includes(p.kind)&&{
          capacity:{...capacity(),actions:actions.filter(k=>k==="diff"||(k==="test"?c.allowedTests:c.adapters[k]?.commits)?.includes(result.detail?.head))}
        }),
        architecture:process.arch,runtime:process.version,free:busy?0:1,actions,project:c.repository,
        gpu:c.gpu?{id:c.gpu,reserved:busy,utilization:null}:null,
        at:Date.now(),rights,maxBytes:c.maxBytes,maxSeconds:c.maxSeconds,runsLeft:Math.max(0,c.maxRuns-state.jobs.length),
        spaces:state.spaces.map(({identity,hash,...s})=>s),jobs:state.jobs.map(j=>jobView(j,a.device)),...result};
    } finally {
      if(event.result==="pending") event.result="failed";
      await save();
    }
  });
}
