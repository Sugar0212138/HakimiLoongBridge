import {randomUUID} from "node:crypto";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import path from "node:path";
import fs from "node:fs/promises";
import {once} from "node:events";
import {digest} from "./harness-profile.mjs";
import {atomicJSON,readJSON,withLock} from "./storage.mjs";
import {settings,stateFile,workspaceView,workspaceOwner,folder} from "./workspace-node.mjs";
import {launch} from "./capabilities.mjs";
import {killProcessTreeVerified} from "./codex-runner.mjs";
import {isPathInside} from "./project-registry.mjs";
import {capacity,fits} from "./placement.mjs";

export const runningJob=j=>["reserved","running","unknown"].includes(j.status);
export function jobView(j,device) {
  const {keyHash,device:owner,hash,pid,worker,task,ownership,...view}=j;
  if(runningJob(j) && Date.now()-j.heartbeat>20000) view.status="unknown";
  return {...view,inputHash:hash,here:owner===device};
}
const logFile=(dir,id)=>path.join(dir,id+".log");
const maxLog=1024*1024;
function requireInput(v,p,c) {
  if(v.dirty || v.over || !v.related || v.head!==p.commit) throw Error("请核对固定提交、未交付修改及配额");
  if(p.check==="test" && !c.allowedTests.includes(v.head)) throw Error("该提交未获节点管理员测试许可");
}
async function registered(c,p,dir) {
  if(["test","diff"].includes(p.check)) return;
  const adapter=c.adapters[p.check];
  if(!adapter?.commits.includes(p.commit)) throw Error("节点缺少该版本的适配器许可，请使用本机 Agent 或另行授权");
  const entry=await fs.realpath(adapter.entry);
  if(!entry.endsWith(".mjs") || isPathInside(dir,entry) || isPathInside(c.mirror,entry) ||
     digest(await fs.readFile(entry))!==adapter.sha256) throw Error("节点适配器来源或版本待复核");
  if(p.check!=="build" && (!p.maxTokens || !p.task)) throw Error("模型需要任务内容和额度上限");
  return {entry,stamp:digest(adapter)};
}
export async function jobOperation(ctx,p,s) {
  const {dir,c,a,state,save,check,event}=ctx;
  const device=a.device;
  let job=state.jobs.find(j=>p.request?j.request===p.request:j.id===p.job);
  if(p.kind==="watch") {
    if(job) {event.job=job.id;event.space=job.space;}
    return {job:job?jobView(job,device):null};
  }
  // Serialized with job registration under the node's state lock. A missing
  // entry alone cannot release a hold: the original request can still arrive.
  if(p.kind==="cancelPending") {
    if(job) {
      if(job.hash!==p.inputHash || job.space!==p.space) throw Error("同一派单键内容发生变化");
      event.job=job.id;
      return {job:jobView(job,device)};
    }
    if(!state.spaces.some(s=>s.id===p.space)) throw Error("找不到原工作区");
    const closed=state.closedRequests??={};
    const receipt={request:p.request,space:p.space,inputHash:p.inputHash,instance:state.instance,device};
    if(Object.hasOwn(closed,p.request)) {
      if(digest(closed[p.request])!==digest(receipt)) throw Error("取消记录与请求不符");
    } else {
      if(Object.keys(closed).length>=4096) throw Error("已关闭的请求达到节点容量上限");
      await check();
      closed[p.request]=receipt;
      await save();
    }
    return {closed:receipt};
  }
  if(p.kind==="run") {
    if(Object.hasOwn(state.closedRequests||{},p.request)) throw Error("原请求已取消，禁止启动");
    const hash=digest(p);
    if(job && job.hash!==hash) throw Error("同一派单键内容发生变化");
    if(!job) {
      if(c.maxRuns<=state.jobs.length || c.maxSeconds<p.seconds) throw Error("节点作业次数或时间超预算");
      if(state.jobs.some(runningJob)) throw Error("节点有在途或待核对作业");
      if(["codex","agy"].includes(p.check) && !c.grants.some(g=>g.keyHash===ctx.keyHash && g.device===device &&
        g.rights.includes("models"))) throw Error("设备缺少模型许可");
      if(["codex","agy"].includes(p.check)) {
        const {adapter:admit}=await import("./adapter-access.mjs");
        await admit(dir,p.check);
      }
      requireInput(await workspaceView(dir,c,s),p,c);
      const adapter=await registered(c,p,dir);
      await check();
      if(p.needs&&(!p.instance||!c.grants.some(g=>g.keyHash===ctx.keyHash&&g.device===device&&g.rights.includes("metrics"))||
        !fits(capacity(),p.needs,c.gpu,c.tools)))throw Error("节点容量或调度授权已变化");
      job={...p,hash,device,keyHash:ctx.keyHash,node:c.node,os:process.platform,runtime:process.version,
        ownership:ctx.ownership,adapter:adapter?.stamp,tools:c.tools,tokens:["codex","agy"].includes(p.check)?null:0,
        id:randomUUID(),epoch:1,status:"reserved",at:Date.now(),heartbeat:Date.now(),bytes:0};
      state.jobs.push(job);
      event.job=job.id;
      await save(); // The reservation survives a lost response or a failed spawn.
      const script=fileURLToPath(new URL("./workspace-worker.mjs",import.meta.url));
      const worker=spawn(process.execPath,[script,dir,job.id],{stdio:"ignore",cwd:dir,detached:true,windowsHide:true});
      try {
        await once(worker,"spawn");
        job.worker=worker.pid;
        worker.unref();
      } catch {
        job.status="failed";
        job.reason="worker";
      }
    }
  } else {
    if(!job) throw Error("未找到原作业");
    if(p.kind==="read") {
      const file=await fs.open(logFile(dir,job.id),"r").catch(e=>{if(e.code!=="ENOENT") throw e;});
      try {
        const length=file?(await file.stat()).size:0;
        if(p.offset>length || length>maxLog) throw Error("日志位置已变化，请从头核对");
        const buf=Buffer.alloc(Math.min(16384,length-p.offset));
        const n=file?(await file.read(buf,0,buf.length,p.offset)).bytesRead:0;
        const incomplete=!!job.writeError || !runningJob(job) && length!==job.bytes;
        return {job:jobView(job,device),log:buf.subarray(0,n).toString("base64"),next:p.offset+n,length,incomplete};
      } finally {await file?.close();}
    }
    if(job.epoch!==p.epoch || !runningJob(job) || job.cancel) throw Error("控制权或作业状态已变化");
    if(p.kind==="take") {
      if(["codex","agy"].includes(job.check) && !c.grants.some(g=>g.keyHash===ctx.keyHash && g.device===device &&
        g.rights.includes("models"))) throw Error("设备缺少模型许可");
      job.device=device;
      job.keyHash=ctx.keyHash;
      job.epoch++;
    } else {
      if(job.device!==device) throw Error("请先接管原作业");
      job.cancel=Date.now();
    }
  }
  event.job=job.id;
  return {job:jobView(job,device)};
}

// The daemon never signals a restored PID. Only this supervisor owns the child.
export async function supervise(dir,id) {
  const file=stateFile(dir);
  async function update(fn) {
    return withLock(file,async()=>{
      const state=await readJSON(file);
      const job=state.jobs.find(j=>j.id===id && j.worker===process.pid);
      if(!job || !["reserved","running"].includes(job.status)) throw Error("作业归属待核对");
      const result=await fn(job,state.spaces.find(s=>s.id===job.space));
      job.heartbeat=Date.now();
      await atomicJSON(file,state);
      return result;
    });
  }
  async function allowed(j) {
    const c=await settings(dir).catch(()=>null);
    if(!c || workspaceOwner(c)!==j.ownership ||
      c.node!==j.node || !c.grants.some(g=>g.device===j.device && g.keyHash===j.keyHash &&
      g.rights.includes("view") && g.rights.includes("run") && (!["codex","agy"].includes(j.check) || g.rights.includes("models")) &&
      g.expires>Date.now()) ||
      j.check==="test" && !c.allowedTests.includes(j.commit) ||
      j.adapter && (!c.adapters[j.check] || digest(c.adapters[j.check])!==j.adapter)) return "revoked";
    if(j.cancel) return "cancelled";
    if(Date.now()-j.at>=Math.min(c.maxSeconds,j.seconds)*1000) return "timeout";
  }
  const output=await fs.open(logFile(dir,id),"wx",0o600);
  let child,closed,reason,bytes=0,totalBytes=0,tail="",write=Promise.resolve(),writeError=false;
  const stats=()=>({bytes,totalBytes,truncated:totalBytes>maxLog,writeError});
  const capture=data=>{
    // Keep only a bounded suffix to recognize the adapter's final ASCII
    // receipt. A truncated log must never turn an earlier line into usage.
    tail=(tail+data.subarray(-128).toString("latin1")).slice(-128);
    const chunk=data.subarray(0,Math.max(0,maxLog-totalBytes));
    totalBytes+=data.length;
    if(chunk.length) write=write.then(async()=>{
      if(writeError) return;
      await output.writeFile(chunk);
      bytes+=chunk.length;
    }).catch(()=>{writeError=true;});
  };
  try {
    await update(async(j,s)=>{
      if(j.status!=="reserved") throw Error("已有作业");
      reason=await allowed(j);
      if(reason) return;
      const c=await settings(dir);
      requireInput(await workspaceView(dir,c,s),j,c);
      const test=j.check==="test",adapter=await registered(c,j,dir);
      if(adapter?.stamp!==j.adapter) throw Error("适配器授权变化");
      const args=adapter?[adapter.entry]:test?["--test"]:["-c","core.fsmonitor=false","diff","--check","--no-ext-diff","--no-textconv",c.baseline,j.commit,"--"];
      const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(PATH|PATHEXT|TEMP|TMP|TMPDIR|SystemRoot|windir|LANG)$/i.test(k)));
      Object.assign(env,{GIT_ALLOW_PROTOCOL:"",GIT_NO_LAZY_FETCH:"1",GIT_CONFIG_NOSYSTEM:"1",GIT_TERMINAL_PROMPT:"0"});
      child=await launch({path:test||adapter?process.execPath:"git"},args,{cwd:folder(dir,j.space),env,ownGroup:true,
        stdio:[adapter?"pipe":"ignore","pipe","pipe"]});
      closed=new Promise(resolve=>{
        child.once("error",()=>resolve({exit:null,error:true}));
        child.once("close",(exit,signal)=>resolve({exit,signal}));
      });
      child.stdout.on("data",capture);
      child.stderr.on("data",capture);
      if(adapter) child.stdin.end(JSON.stringify({job_id:j.id,action:j.check,input:j.commit,task:j.task,maxTokens:j.maxTokens}));
      j.pid=child.pid;
      j.status="running";
      j.started=Date.now();
    });
    let result,confirmed=true;
    while(!reason && !result) {
      let timer;
      result=await Promise.race([closed,new Promise(resolve=>{timer=setTimeout(resolve,1000);})]);
      clearTimeout(timer);
      reason=await update(async j=>{Object.assign(j,stats());return allowed(j);});
    }
    if(reason && child && !result) {
      confirmed=(await killProcessTreeVerified(child)).confirmedStopped;
      if(confirmed) result=await closed;
    }
    await write;
    await update(async(j,s)=>{
      let unchanged=false;
      try {
        const v=await workspaceView(dir,await settings(dir),s);
        unchanged=v.head===j.commit && !v.dirty;
      } catch {}
      if(j.tokens===null && confirmed && !writeError) {
        const finalLine=(totalBytes>tail.length?"…"+tail:tail).replace(/[\r\n\t ]+$/,"").split("\n").at(-1);
        const tokens=/^BRIDGE_USAGE ([0-9]+)$/.exec(finalLine);
        if(tokens && Number.isSafeInteger(Number(tokens[1]))) j.tokens=Number(tokens[1]);
      }
      Object.assign(j,{...stats(),ended:Date.now(),reason,exit:result?.exit??null,unchanged,
        status:!confirmed?"unknown":reason||(!unchanged?"changed":result?.exit===0?"passed":"failed")});
      s.at=j.ended;
    });
  } catch {
    const stopped=!child || (await killProcessTreeVerified(child)).confirmedStopped;
    await update(j=>{j.status=stopped?"failed":"unknown";j.reason="supervision";j.ended=Date.now();}).catch(()=>{});
  } finally {await write;await output.close();}
}
