// Views never authorize actions. Only the opaque location ID and approved
// grouping survive a restart. All node receipts are re-read after a grant change.
import {z} from "zod";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {roomId} from "./collaboration-room.mjs";
import {oid,branch} from "./board-code-protocol.mjs";
import {digest,projectFolder} from "./harness-profile.mjs";
import {ProjectRegistry} from "./project-registry.mjs";

const number=z.number().int().nonnegative().safe();
const id=z.string().regex(/^[0-9a-f]{64}$/);
const job=z.object({id:roomId,request:roomId,space:roomId,epoch:number,status:z.string().max(24),here:z.boolean(),cancelling:z.boolean(),
  check:z.enum(["diff","test","build","codex","agy"]),at:number,heartbeat:number,ended:number.optional(),commit:oid}).strict();
export const locationDetails=z.object({source:id,owner:id,repository:roomId,baseline:oid,at:number,runs:number,
  spaces:z.array(z.object({id:roomId,branch,commit:oid}).strict()).max(32),jobs:z.array(job).max(20)}).strict();
const change=()=>{throw Error("项目位置或授权发生变化，请重新核对");};
const localKey=(dir,p)=>path.basename(projectFolder(dir,p));
const command=z.discriminatedUnion("op",[
  z.object({op:z.literal("refreshLocations"),force:z.boolean().optional()}).strict(),
  z.object({op:z.literal("locations")}).strict(),
  z.object({op:z.literal("alerts"),enabled:z.boolean()}).strict(),
  z.object({op:z.literal("groupLocation"),link:roomId,revision:id,target:z.union([roomId,id,z.literal("")]),confirmed:z.literal(true)}).strict(),
]);
export function createLocations(dir,{read,update,probe,notify}) {
  const registry=new ProjectRegistry(dir);
  let epoch=0,inflight;
  const views=new Map();
  const reset=()=>{epoch++;views.clear();inflight=undefined;};
  async function refresh(force=false) {
    const current=epoch;
    const state=await read();
    if(!state?.links.length)return {changed:false};
    const pending=state.links.filter(l=>l.status!=="denied"&&l.expires>Date.now());
    let changed=false;
    async function worker() {
      while(current===epoch&&pending.length) {
        const link=pending.shift(),old=views.get(link.id);
        if(!force&&old?.retry>Date.now()&&old.revision===digest(link)&&link.expires>Date.now())continue;
        const result={revision:digest(link),until:0,failures:0};
        try {
          const source=await probe(link.slot,link,true);
          if(source.expires<=Date.now())change();
          result.info=source;
          result.until=Math.min(source.expires,Date.now()+30000);
          result.retry=Date.now()+(source.details.jobs.some(j=>["running","reserved"].includes(j.status))?1500:10000);
        } catch(e) {
          result.status=e.code==="NODE_OFFLINE"?"offline":"unavailable";
          result.failures=(old?.failures||0)+1;
          result.retry=Date.now()+Math.min(60000,1000*2**Math.min(6,result.failures));
        }
        if(current!==epoch)return;
        if(result.status==="unavailable") {
          await update(s=>{
            const live=s.links.find(l=>l.id===link.id);
            if(live&&digest(live)===result.revision)live.status="denied";
          });
          if(current!==epoch)return;
        }
        if(result.status!==old?.status||result.info)changed=true;
        views.set(link.id,result);
      }
    }
    await Promise.all(Array.from({length:Math.min(4,pending.length)},worker));
    if(current===epoch&&state.alerts?.enabled) {
      const fresh=await update(s=>{
        if(!s.alerts?.enabled||current!==epoch)return 0;
        let count=0;
        const open={};
        for(const l of s.links) {
          const v=views.get(l.id);
          if(l.expires<=Date.now()||l.status==="denied"||v?.revision!==digest(l))continue;
          // Hold the prior fault while offline. A missed heartbeat is not
          // proof that an earlier failure was resolved.
          const prev=s.alerts.open[l.id]||{};
          const latest=v.info?.details.jobs.at(-1);
          const issue=!v.info?prev.issue:latest&&!["reserved","running","passed","cancelled"].includes(latest.status)?
            digest([l.instance,latest.id]):undefined;
          const offline=v.status==="offline";
          if(offline&&!prev.offline||issue&&issue!==prev.issue)count++;
          if(issue||offline)open[l.id]={issue,offline};
        }
        s.alerts.open=open;
        return count;
      });
      if(fresh&&current===epoch)notify?.(fresh);
    }
    return {changed:changed&&current===epoch};
  }
  async function valid() {
    const state=await read();
    const entries=[],unavailable=[];
    if(!state){views.clear();return {entries,unavailable,alerts:false};}
    const ids=new Set(state.links.map(l=>l.id));
    for(const id of views.keys())if(!ids.has(id))views.delete(id);
    const hosts=new Map(state.hosts.map(h=>[h.id,h]));
    for(const link of state.links) {
      const view=views.get(link.id);
      const host=hosts.get(link.host);
      if(!host||!view?.info||view.revision!==digest(link)||view.until<=Date.now()) {
        if(view?.info)views.delete(link.id);
        if(host)unavailable.push({id:host.id,host:host.name,status:link.expires<=Date.now()?"expired":link.status==="denied"?"denied":view?.status||"pending"});
        continue;
      }
      entries.push({link,host,info:view.info});
    }
    return {entries,unavailable,alerts:!!state.alerts?.enabled};
  }
  async function run(input) {
    const a=command.parse(input);
    if(a.op==="alerts")return update(s=>{
      if(!a.enabled)delete s.alerts;
      else s.alerts??={enabled:true,open:{}};
      return {enabled:!!s.alerts};
    });
    if(a.op==="refreshLocations") {
      if(inflight)return inflight;
      const v=epoch;
      inflight=refresh(a.force).finally(()=>{if(v===epoch)inflight=undefined;});
      return inflight;
    }
    const {entries,unavailable}=await valid();
    const projects=(await registry.list()).map(p=>({name:p.id,reg:localKey(dir,p)}));
    if(a.op==="locations")return {projects,unavailable,locations:entries.map(({link,host,info})=>({
      id:link.id,host:host.name,name:info.project,node:link.node,revision:digest(link),group:link.group,
      repository:info.details.repository,baseline:info.details.baseline
    }))};
    const source=entries.find(e=>e.link.id===a.link);
    if(!source||digest(source.link)!==a.revision)change();
    const other=entries.find(e=>e.link.id===a.target);
    const project=projects.find(p=>p.reg===a.target);
    if(a.target&&(!other&&!project||a.link===a.target))change();
    const check=async e=>{
      const reply=await probe(e.link.slot,e.link,true);
      if(reply.pin!==e.info.pin||reply.details.repository!==e.info.details.repository)change();
    };
    await check(source);
    if(other)await check(other);
    if(project&&localKey(dir,(await registry.resolve(project.name)).project)!==project.reg)change();
    return update(state=>{
      const live=state.links.find(l=>l.id===a.link);
      if(!live||digest(live)!==a.revision)change();
      if(other) {
        const peer=state.links.find(l=>l.id===a.target);
        if(!peer||digest(peer)!==digest(other.link))change();
        peer.group??="remote/"+randomUUID();
        live.group=peer.group;
      } else if(project)live.group=project.reg;
      else delete live.group;
      reset();
      return {updated:true};
    });
  }
  return {run,valid,reset,combine:withLocations};
}

// Summaries are one task per explicit card, with each node's own current
// attempt. A successful node check is not evidence of board acceptance.
export function withLocations(local,{entries,unavailable},device,owner) {
  const all=new Map(local),groups=new Map();
  for(const {host,link,info} of entries) {
    if(device&&host.id!==device||owner&&info.details.owner!==owner)continue;
    const {details}=info;
    const reg=link.group||"remote/"+link.id,base=all.get(reg);
    const project=base?.positions?base:{reg,name:base?.name||info.project,remoteOnly:!base,positions:[],tasks:device||owner?[]:[...(base?.tasks||[])]};
    all.set(reg,project);
    const position={id:link.id,host:host.id,name:host.name,os:info.os,at:details.at,title:info.project,owner:details.owner,
      spaces:details.spaces,baseline:details.baseline,instance:info.instance,rights:info.rights};
    project.positions.push(position);
    const id="node/"+details.source,k=reg+"/"+id;
    let task=groups.get(k);
    if(!task) {
      task={id,reg,title:info.project+" · 工作区任务",remote:true,updated:0,done:0,reasons:[],
        running:false,queued:false,attempts:0,jobs:[],locations:[],sources:[]};
      groups.set(k,task);project.tasks.push(task);
    }
    task.locations.push(link.id);
    task.attempts+=details.runs;
    const latest=details.jobs.at(-1);
    if(latest) {
      task.sources.push(latest.status);
      task.updated=Math.max(task.updated,latest.ended||latest.heartbeat||latest.at);
      if(latest.status==="running")task.running=true;
      if(latest.status==="reserved")task.queued=true;
      for(const job of details.jobs)task.jobs.push({id:job.id,source:"node",link:link.id,check:job.check,controller:host.name+
        (job.here?" · 当前设备":" · 其他设备"),at:job.ended||job.heartbeat||job.at,status:job.status,epoch:job.epoch,
        here:job.here,cancelling:job.cancelling,commit:job.commit});
    }
  }
  for(const t of groups.values()) {
    if(t.sources.some(s=>!["passed","running","reserved","cancelled"].includes(s)))t.reasons.push("远程作业待核对");
    if(t.sources.includes("passed")&&!t.running&&!t.queued)t.reasons.push("检查通过，待核对交付");
    t.cancelled=t.sources.length>0&&t.sources.every(s=>s==="cancelled");
    t.revision=digest([t.id,t.jobs,t.locations]);
    delete t.sources;
  }
  if(device&&device!=="local"||owner&&owner!=="local")for(const [reg,p] of all)if(!p.positions)all.delete(reg);
  return {all,unavailable};
}
