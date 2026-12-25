// Desktop-only view over the existing ledgers. No model, repository discovery
// or job ownership changes. The cache never holds a raw job or conversation.
import fs from "node:fs/promises";
import {stat} from "node:fs";
import path from "node:path";
import {z} from "zod";
import {readJSON} from "./storage.mjs";
import {ProjectRegistry} from "./project-registry.mjs";
import {projectFolder,digest} from "./harness-profile.mjs";
import {redactText} from "./redactor.mjs";

const key=z.string().min(1).max(160);
const offset=z.number().int().min(0).max(10000000).default(0);
const filters={query:z.string().max(120).default(""),device:key.optional(),owner:key.optional(),status:z.enum(["all","attention","running","today","completed","waiting"]).default("all")};
const request=z.discriminatedUnion("op",[
  z.object({op:z.literal("overview"),...filters,offset,todoOffset:offset}).strict(),
  z.object({op:z.literal("tasks"),reg:key,...filters,offset,focus:key.optional()}).strict(),
  z.object({op:z.literal("check"),reg:key,task:key.optional(),revision:key.optional()}).strict(),
  z.object({op:z.literal("code"),reg:key}).strict(),
  z.object({op:z.literal("result"),reg:key,task:key,revision:key,job:key}).strict(),
  z.object({op:z.literal("release")}).strict()
]);
const page=(rows,start)=>({rows:rows.slice(start,start+20),total:rows.length});
const time=v=>Date.parse(v)||0;
const clean=v=>redactText(String(v||"").replace(/\s+/g," ").trim(),{maxChars:110});
const statusTime=j=>time(j.finishedAt)||time(j.updatedAt)||time(j.startedAt)||time(j.createdAt);
const active=s=>s==="running"||s==="queued"||s==="awaiting_approval";
const good=s=>s==="completed"||s==="succeeded";
const stale=()=>{throw Error("项目或任务已变化，请刷新项目中心后重试");};
const none="unassigned";

function summarize(group) {
  const {task,orders,jobs,reg}=group;
  // An order may have multiple execution attempts. Keep the order's current
  // attempt for status, and all attempts in the on-demand detail.
  const current=new Map(orders.map(o=>[o.id,o.jobId]));
  const runs=jobs.filter(j=>!j.order||!current.has(j.order)||current.get(j.order)===j.id||active(j.status));
  const running=runs.some(j=>j.status==="running"&&!j.uncertain);
  const reasons=new Set();
  if(task?.pending) reasons.add("发送待核对");
  if(task?.jobs?.some(id=>!jobs.some(j=>j.id===id))) reasons.add("缺少原作业");
  const pending=orders.filter(o=>!["approved","cancelled"].includes(o.status));
  for(const o of pending) {
    if(o.status==="draft") reasons.add("待审批");
    else if(o.status==="reviewing") reasons.add("待验收");
    else if(!runs.some(j=>j.id===o.jobId&&active(j.status))) reasons.add("工单待核对");
  }
  for(const j of runs) {
    if(j.order&&!current.has(j.order)) reasons.add("原工单待核对");
    if(j.status==="awaiting_approval") reasons.add("待审批");
    else if(j.status==="failed") reasons.add("执行失败");
    else if(j.uncertain||!active(j.status)&&!good(j.status)&&!["aborted","cancelled"].includes(j.status)) reasons.add("执行待核对");
  }
  let done=0;
  const accepted=task?.purpose==="writing" ? time(task.writingAccepted) : undefined;
  const latestOrder=orders.reduce((t,o)=>Math.max(t,time(o.closedAt)),0);
  const latestJob=runs.reduce((t,j)=>Math.max(t,j.at),0);
  const latestDecision=task?.events?.findLast(e=>e.kind==="decision");
  const completion=accepted??Math.max(latestOrder,runs.reduce((t,j)=>Math.max(t,j.finished),0));
  if(!pending.length&&!reasons.size&&!runs.some(j=>active(j.status))&&
      runs.every(j=>good(j.status))&&orders.every(o=>o.status==="approved")&&
      time(latestDecision?.at)<=completion) done=completion;
  if(accepted===0&&!running&&runs.length&&runs.every(j=>good(j.status))) reasons.add("写作待验收");
  const action=pending.find(o=>o.status==="draft"||o.status==="reviewing")||pending[0]||orders[0];
  const updated=Math.max(time(task?.updated),latestJob,...orders.map(o=>time(o.updatedAt)));
  const title=clean(task?.goal||action?.title||jobs[0]?.title)||"未命名任务";
  const result={reg,id:group.id,title,updated,done,running,reasons:[...reasons],context:task?.id,
    order:action?.id,attempts:jobs.length,queued:runs.some(j=>j.status==="queued"),
    cancelled:!running&&!done&&!reasons.size&&(orders.some(o=>o.status==="cancelled")||runs.some(j=>["aborted","cancelled"].includes(j.status)))};
  result.revision=digest([result,task?.revision,orders.map(o=>[o.id,o.status,o.jobId]),jobs]);
  return {...result,jobs};
}

export function groupLocalWork(projects,contexts,orders,legacy,service) {
  const all=new Map(projects.map(p=>[p.reg,{reg:p.reg,name:p.id,tasks:[]}]));
  all.set(none,{reg:none,name:"未归属",tasks:[]});
  const byProject=new Map(projects.map(p=>[p.id,p]));
  const groups=new Map(),origins=new Map(),linked=new Map(),byOrder=new Map();
  const make=(id,reg,task)=>{
    const g={id,reg,task,jobs:[],orders:[]};
    groups.set(reg+"/"+id,g);
    return g;
  };
  for(const [reg,tasks] of contexts) for(const task of tasks) {
    const g=make("task/"+task.id,reg,task);
    origins.set(digest([reg,task.id]),g);
    for(const id of task.jobs||[]) linked.set(reg+"/"+id,g);
  }
  const jobRegs=new Map();
  for(const j of [...legacy,...service]) {
    const p=byProject.get(j.projectId);
    jobRegs.set(j.jobId,!jobRegs.has(j.jobId)&&p?.registrationId&&j.registrationId===p.registrationId?p.reg:none);
  }
  for(const o of orders) {
    const change=o.changeRequest,p=byProject.get(change?.projectId);
    const authorized=p&&change.registration===p.changeKey;
    const task=origins.get(o.taskOrigin);
    const owner=task&&byProject.get(o.taskProject)?.reg===task.reg?task:undefined;
    const jobReg=jobRegs.get(o.jobId);
    const reg=o.taskOrigin?owner?.reg:change?.registration?(authorized?p.reg:undefined):jobReg;
    const confirmed=reg&&(!jobReg||reg===jobReg)?reg:none;
    const g=(confirmed!==none&&(owner||linked.get(confirmed+"/"+o.jobId)))||make("order/"+o.id,confirmed);
    g.orders.push(o);
    byOrder.set(o.id,g);
    if(o.jobId) linked.set(confirmed+"/"+o.jobId,g);
  }
  for(const [source,records] of [["local",legacy],["service",service]]) for(const j of records) {
    const reg=jobRegs.get(j.jobId);
    const order=byOrder.get(j.workOrderId);
    const group=(order?.reg===reg&&order)||linked.get(reg+"/"+j.jobId)||make(source+"/"+j.jobId,reg);
    group.jobs.push({id:j.jobId,source,order:j.workOrderId,title:clean(j.title)||j.jobId,
      controller:j.controller||j.source||"local",finished:time(j.finishedAt),
      status:j.serviceStatus||j.status,at:statusTime(j),uncertain:!!(j.needsHumanAction||j.indeterminateMutation)});
  }
  for(const g of groups.values()) all.get(g.reg).tasks.push(summarize(g));
  return all;
}

function taskCard({jobs,...card}) { return card; }
function overview(all,a,now) {
  const date=new Date(now);
  date.setHours(0,0,0,0);
  const start=date.getTime(),end=date.setDate(date.getDate()+1);
  const today=t=>t.done>=start&&t.done<end;
  const matches={
    all:()=>true,attention:t=>t.reasons.length,running:t=>t.running,today,completed:t=>t.done,
    waiting:t=>!t.done&&!t.running&&!t.reasons.length&&!t.cancelled,
  }[a.status];
  const query=a.query.trim().toLowerCase();
  const stats={running:0,attention:0,today:0,tasks:0};
  const list=[],todo=[];
  const sortTasks=(a,b)=>Number(!!b.reasons.length)-Number(!!a.reasons.length)||Number(b.running)-Number(a.running)||b.updated-a.updated||a.id.localeCompare(b.id);
  let missing=0;
  for(const p of all.values()) {
    if(a.reg&&a.reg!==p.reg) continue;
    const entire=p.name.toLowerCase().includes(query)||p.positions?.some(pos=>[pos.name,pos.title].some(s=>s.toLowerCase().includes(query)));
    const rows=p.tasks.filter(t=>matches(t)&&(entire||t.title.toLowerCase().includes(query)||t.order?.toLowerCase().includes(query)||t.jobs.some(j=>j.id.toLowerCase().includes(query))));
    if(a.reg) {
      rows.sort(sortTasks);
      const index=a.focus?rows.findIndex(t=>t.id===a.focus):-1;
      const offset=index<0?a.offset:Math.floor(index/20)*20;
      return {...page(rows,offset),offset,name:p.name,positions:p.positions,remoteOnly:p.remoteOnly};
    }
    if(p.reg===none) {missing=rows.length;continue;}
    if(!rows.length&&(!entire||a.status!=="all")) continue;
    const item={reg:p.reg,name:p.name,running:0,attention:0,today:0,tasks:rows.length,updated:0};
    if(p.positions) {
      item.remoteOnly=p.remoteOnly;
      item.places=[...new Set(p.positions.map(pos=>pos.name))];
    }
    for(const t of rows) {
      item.updated=Math.max(item.updated,t.updated);
      if(t.running)item.running++;
      if(t.reasons.length) {item.attention++;todo.push(t);}
      if(today(t))item.today++;
    }
    for(const key of Object.keys(stats))stats[key]+=item[key];
    list.push(item);
  }
  if(a.reg) stale();
  list.sort((a,b)=>b.attention-a.attention||b.running-a.running||b.updated-a.updated||a.name.localeCompare(b.name));
  const attention=page(todo.sort(sortTasks),a.todoOffset);
  attention.rows=attention.rows.map(t=>({...taskCard(t),name:all.get(t.reg).name}));
  return {projects:page(list,a.offset),attention,stats,missing,at:now};
}

async function stamp(file) {
  try {
    const s=await fs.stat(file,{bigint:true});
    return [s.ino,s.mtimeNs,s.size].join(".");
  } catch(e) {if(e.code==="ENOENT")return "";throw e;}
}
// Keep the paths and versions until a registration, ledger or individual
// context changes. Do not allocate a Promise and a new path per folder on
// every idle poll. The parent stamp also detects a project's first context.
async function unchanged(manifest) {
  if(await stamp(manifest.parent)!==manifest.parentVersion)return false;
  const {files,versions}=manifest;
  return new Promise((resolve,reject)=>{
    let next=0,remaining=files.length,finished=false;
    function schedule() {
      if(next===files.length||finished)return;
      const i=next++;
      stat(files[i],{bigint:true},(error,s)=>{
        if(finished)return;
        if(error&&error.code!=="ENOENT"){finished=true;reject(error);return;}
        const current=error?"":s.ino+"."+s.mtimeNs+"."+s.size;
        if(versions[i]!==current){finished=true;resolve(false);return;}
        if(--remaining===0)resolve(true);
        else schedule();
      });
    }
    for(let i=0;i<Math.min(24,files.length);i++)schedule();
  });
}
async function sourceFiles(dir,projects) {
  const files=["projects.json","jobs.json","service-jobs.json","work-orders.json"].map(f=>path.join(dir,f));
  const harness=path.join(dir,"harness");
  const parentVersion=await stamp(harness);
  const folders=new Set(await fs.readdir(harness).catch(e=>{if(e.code==="ENOENT")return [];throw e;}));
  for(const p of projects) if(folders.has(p.reg))files.push(path.join(harness,p.reg,"task-context.json"));
  const versions=[];
  for(let i=0;i<files.length;i+=32) versions.push(...await Promise.all(files.slice(i,i+32).map(stamp)));
  return {files,versions,parent:harness,parentVersion,key:digest([parentVersion,files,versions])};
}

export function createProjectCenter(dir,{clock=Date.now,notify}={}) {
  const registry=new ProjectRegistry(dir);
  let cache,loading,devices,epoch=0;
  async function load() {
    const version=epoch;
    const existing=cache;
    if(existing&&await unchanged(existing.manifest)&&cache===existing)return existing.all;
    for(let attempt=0;attempt<3;attempt++) {
      const before=await stamp(registry.file);
      const projects=cache?.version===before?cache.projects:(await registry.list()).map(p=>{
        const folder=projectFolder(dir,p);
        return {id:p.id,registrationId:p.registrationId,reg:path.basename(folder),changeKey:digest(folder)};
      });
      const manifest=await sourceFiles(dir,projects);
      if(before!==manifest.versions[0]) continue;
      if(cache?.key===manifest.key)return cache.all;
      const [local,service,orders]=await Promise.all(manifest.files.slice(1,4).map(file=>readJSON(file,[])));
      const contexts=[];
      for(let i=4;i<manifest.files.length;i+=32) {
        const chunk=manifest.files.slice(i,i+32);
        contexts.push(...await Promise.all(chunk.map(async file=>[path.basename(path.dirname(file)),(await readJSON(file,{tasks:[]})).tasks])));
      }
      const all=groupLocalWork(projects,contexts,orders.orders||orders,local,service.jobs||service);
      if((await sourceFiles(dir,projects)).key!==manifest.key) continue;
      if(version===epoch)cache={version:before,key:manifest.key,manifest,projects,all};
      return all;
    }
    stale();
  }
  return async input=>{
    if(["boards","team"].includes(input?.op)) {
      const {centerTeam}=await import("./center-team.mjs");
      return centerTeam(dir,input);
    }
    if(["devices","previewDevice","pairDevice","verifyDevice","forgetDevice","forgetLocation","withdrawDevice","locations","groupLocation","refreshLocations","observe","alerts","control","handoff"].includes(input?.op)) {
      const {createDevices}=await import("./center-devices.mjs");
      devices??=createDevices(dir,notify);
      return devices.run(input);
    }
    const a=request.parse(input);
    if(a.op==="release") {cache=undefined;epoch++;devices?.release();return {released:true};}
    const all=await (loading??=load().finally(()=>{loading=undefined;}));
    if(a.op==="overview"||a.op==="tasks") {
      if(!devices&&await stamp(path.join(dir,"center-devices-v1.json"))) {
        const {createDevices}=await import("./center-devices.mjs");
        devices??=createDevices(dir,notify);
      }
      if(!devices) {
        const now=clock();
        if(a.device&&a.device!=="local"||a.owner&&a.owner!=="local")return overview(new Map(),a,now);
        if(a.op!=="overview"||cache?.all!==all)return overview(all,a,now);
        // Only the current 20-row local page is retained. Authorization,
        // remote receipts, work order actions and detail views stay live.
        const pageKey=JSON.stringify([a,new Date(now).toDateString()]);
        if(cache.pageKey!==pageKey) {
          cache.page=overview(all,a,now);
          cache.pageKey=pageKey;
        }
        return {...cache.page,at:now};
      }
      const catalog=await devices.locations.valid();
      const {entries,unavailable}=catalog;
      const hosts=new Map(entries.map(({host})=>[host.id,host.name]));
      const hidden=unavailable.filter(x=>!a.device||a.device===x.id);
      const joined=devices.locations.combine(all,catalog,a.device,a.owner);
      if(a.reg&&!joined.all.has(a.reg))return {lost:true};
      return {...overview(joined.all,a,clock()),alerts:catalog.alerts,hasLocations:!!(entries.length+unavailable.length),
        owners:[...new Set(entries.map(e=>e.info.details.owner))],hosts:Array.from(hosts,([id,name])=>({id,name})),unavailable:hidden};
    }
    const p=all.get(a.reg);
    if(!p) stale();
    if(a.op==="code") {
      if(a.reg===none)stale();
      const verify=async()=>{
        const {project,cwd}=await registry.resolve(p.name);
        if(path.basename(projectFolder(dir,project))!==a.reg)stale();
        return cwd;
      };
      const {inspectGit}=await import("./board-git.mjs");
      const {head,branch,dirty}=await inspectGit(await verify());
      await verify();
      return {head,branch,dirty,at:clock()};
    }
    const t=a.task?p.tasks.find(t=>t.id===a.task):undefined;
    if(a.task&&(!t||t.revision!==a.revision))stale();
    if(a.op==="check")return {name:p.name,reg:p.reg,...(t&&{task:taskCard(t)})};
    const job=t.jobs.find(j=>j.id===a.job);
    if(!job) stale();
    const data=await readJSON(path.join(dir,job.source==="local"?"jobs.json":"service-jobs.json"),[]);
    const record=(data.jobs||data).find(j=>j.jobId===job.id);
    if(!record||cache?.all!==all||cache.key!==(await sourceFiles(dir,cache.projects)).key) stale();
    const body=record.lastResponse||record.desktopResponse||record.sanitizedSummary||record.error||record.lastEventText;
    return {body:redactText(String(body||"暂无可显示的回执"),{projectRoot:record.cwd,maxChars:16000})};
  };
}
