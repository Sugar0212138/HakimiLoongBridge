// Only local desktop callers can select a connection. Accept a slot, never an
// address, credential or file path from the renderer. One host can aggregate
// independent, pre-provisioned workspace instances without joining grants.
import fs from "node:fs/promises";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {z} from "zod";
import {atomicJSON,readJSON,withLock} from "./storage.mjs";
import {digest} from "./harness-profile.mjs";
import {roomId,credential} from "./collaboration-room.mjs";
import {discoverWorkspace} from "./workspace-service.mjs";
import {createLocations,locationDetails} from "./center-locations.mjs";
import {observeRequest} from "./workspace-observation.mjs";
import {redactText} from "./redactor.mjs";
import {oid} from "./board-code-protocol.mjs";
const stamp=z.string().regex(/^[a-f0-9]{64}$/);
const slot=z.string().regex(/^(board|link)-[a-f0-9-]{36}$/);
const label=z.string().trim().regex(/^[\p{L}\p{N} _.-]{1,64}$/u);
const address=z.object({key:credential,node:roomId,port:z.number().int().min(1).max(65535)}).strict();
const system=z.string().regex(/^[a-z0-9_-]{1,30}$/i);
const deviceInfo=z.object({node:roomId,host:roomId,instance:roomId,registration:roomId,
  project:label,pin:stamp,os:system,architecture:system,expires:z.number().int().safe(),
  rights:z.array(z.enum(["view","create","run","deliver","archive","models","metrics","logs","control"])).max(12)}).strict();
const kind=z.enum(["computer","server"]);
const action=(op,fields={})=>z.object({op:z.literal(op),...fields}).strict();
const actions=z.discriminatedUnion("op",[
  action("devices"),action("previewDevice",{slot}),action("pairDevice",{ticket:roomId,name:label,kind}),
  action("observe",{link:roomId,request:observeRequest}),
  action("control",{link:roomId,kind:z.enum(["take","cancel"]),job:roomId,epoch:z.number().int().positive(),confirmed:z.literal(true)}),
  action("handoff",{link:roomId}),
  action("verifyDevice",{id:roomId}),action("forgetDevice",{host:roomId,revision:stamp}),
  action("forgetLocation",{id:roomId,revision:stamp}),
  action("withdrawDevice",{id:roomId,revision:stamp,confirmed:z.literal(true)}),
]);
const expired=()=>{throw Error("设备登记或授权已变化，请重新核对");};
const directories={board:"workspace-nodes",link:"device-links"};
const imported=address.extend({device:roomId});
export async function importDeviceLink(dir,file) {
  const folder=path.join(dir,directories.link);
  try {
    const stat=await fs.lstat(file);
    if(!stat.isFile()||stat.size>4096)throw Error();
    const info=imported.parse(await readJSON(file,null));
    await fs.mkdir(folder,{recursive:true,mode:0o700});
    if((await fs.lstat(folder)).isSymbolicLink())throw Error();
    const id=randomUUID();
    await fs.writeFile(path.join(folder,id+".json"),JSON.stringify(info),{flag:"wx",mode:0o600});
    return {slot:"link-"+id};
  } catch {throw Error("无法导入，请选择本机受信的工作区连接 JSON 文件");}
}
async function slots(dir) {
  const rows=[];
  for(const [type,folder] of Object.entries(directories)) {
    const names=await fs.readdir(path.join(dir,folder),{withFileTypes:true}).catch(e=>{if(e.code==="ENOENT")return [];throw e;});
    for(const f of names) if(f.isFile()&&f.name.endsWith(".json")&&roomId.safeParse(f.name.slice(0,-5)).success)
      rows.push(type+"-"+f.name.slice(0,-5));
  }
  return rows.sort();
}
async function connection(dir,id) {
  const type=id.slice(0,id.indexOf("-"));
  const name=roomId.parse(id.slice(type.length+1));
  const folder=path.join(dir,directories[type]),file=path.join(folder,name+".json");
  try {
    const info=await fs.lstat(file);
    if(!info.isFile()||info.size>4096||(await fs.lstat(folder)).isSymbolicLink())expired();
    const raw=await readJSON(file,null);
    const {device,...target}=type==="board"?{...address.parse(raw),device:name}:imported.parse(raw);
    // A port can legitimately move when the user reconnects their SSH tunnel.
    return {target,device,fingerprint:digest([device,target.node,target.key])};
  } catch {throw Error("连接文件不可用，请核对本机的节点配置");}
}

// Additional W04 routes must use the caller's board device. A catalog entry
// cannot lend someone else's board identity or override the default channel.
export async function resolveDevicePosition(dir,device,id) {
  const state=await readJSON(path.join(dir,"center-devices-v1.json"),null);
  const link=state?.links.find(l=>l.id===roomId.parse(id));
  if(!link||link.status==="denied"||link.expires<=Date.now())expired();
  const conn=await connection(dir,link.slot);
  if(conn.device!==device||conn.fingerprint!==link.fingerprint)expired();
  return {...conn.target,pin:link.pin};
}
export function createDevices(dir,notify) {
  const file=path.join(dir,"center-devices-v1.json");
  const tickets=new Map();
  const read=()=>readJSON(file,null);
  const update=fn=>withLock(file,async()=>{
    const saved=await read();
    const state=saved||{local:randomUUID(),hosts:[],links:[]};
    const before=digest(state);
    const result=fn(state);
    if(state.alerts)for(const id of Object.keys(state.alerts.open)) {
      if(!state.links.some(l=>l.id===id&&l.status!=="denied"&&l.expires>Date.now()))delete state.alerts.open[id];
    }
    if(!saved||before!==digest(state))await atomicJSON(file,state);
    return result;
  });
  const hostRevision=(state,h)=>digest([h,state.links.filter(l=>l.host===h.id)]);
  const find=async id=>{
    const live=(await read())?.links.find(l=>l.id===id);
    if(!live)expired();
    return live;
  };
  const locations=createLocations(dir,{read,update,probe,notify});
  async function probe(slot,prior,summary=false) {
    if(prior?.status==="denied")expired();
    const target=await connection(dir,slot);
    if(prior&&target.fingerprint!==prior.fingerprint)expired();
    const response=await discoverWorkspace(target.target,target.device,prior?.pin,undefined,summary||undefined).catch(e=>{
      if(e.code==="NODE_OFFLINE")throw e;
      throw Error("节点未授权目录读取或版本不兼容，请核对原工作区");
    });
    const parsed=(summary?deviceInfo.extend({details:locationDetails}):deviceInfo).safeParse(response);
    if(!parsed.success) expired();
    const info=parsed.data;
    if(info.node!==target.target.node||!info.rights.includes("view")||info.expires<=Date.now()||
      prior&&(prior.pin!==info.pin||prior.host!==info.host||prior.instance!==info.instance||prior.registration!==info.registration)) expired();
    if((await connection(dir,slot)).fingerprint!==target.fingerprint)expired();
    return {...info,fingerprint:target.fingerprint};
  }
  async function verify(id) {
    const old=await find(id);
    let info,status="verified";
    try {info=await probe(old.slot,old);}
    catch(e) {status=e.code==="NODE_OFFLINE"?"offline":"denied";}
    return update(state=>{
      const link=state.links.find(l=>l.id===id);
      if(!link||digest(link)!==digest(old))expired();
      link.status=status;
      if(info) {
        link.checked=Date.now();
        link.expires=info.expires;
        link.rights=info.rights;
      } else if(status==="denied") {
        // A later re-grant must be paired explicitly, even with the same ID.
        tickets.clear();
        state.links=state.links.filter(l=>l.id!==id);
        state.hosts=state.hosts.filter(h=>state.links.some(l=>l.host===h.id));
      }
      return {status};
    });
  }
  async function run(input) {
    if(["locations","groupLocation","refreshLocations","alerts"].includes(input?.op))return locations.run(input);
    const a=actions.parse(input);
    if(["observe","control","handoff"].includes(a.op)) {
      const link=await find(a.link);
      if(link.status==="denied"||link.expires<=Date.now()||!link.rights.includes(
        a.op==="observe"?a.request.kind:a.op==="control"?"control":"view"))expired();
      const conn=await connection(dir,link.slot);
      if(conn.fingerprint!==link.fingerprint)expired();
      const query=a.op==="observe"?{observe:a.request}:a.op==="control"?{control:{kind:a.kind,job:a.job,epoch:a.epoch}}:{handoff:true};
      const recheck=async()=>{
        if(link.expires<=Date.now()||digest(await find(a.link))!==digest(link)||
          (await connection(dir,link.slot)).fingerprint!==link.fingerprint)expired();
      };
      const fetchReport=async()=>{
        const result=await discoverWorkspace(conn.target,conn.device,link.pin,undefined,undefined,query);
        if(result.pin!==link.pin)expired();
        await recheck();
        return result;
      };
      if(a.op==="observe") {
        const {query:runQuery}=await import("./query-plugins.mjs");
        const report=await runQuery(dir,"nodes.observe",a.request,{remote:async()=>(await fetchReport()).report,recheck});
        if(report.kind!==a.request.kind||report.job!==a.request.job)expired();
        return report;
      }
      const result=await fetchReport();
      if(a.op==="control") {
        if(result.job!==a.job||!result.here||result.epoch!==a.epoch+Number(a.kind==="take")||
          result.cancelling!==(a.kind==="cancel"))expired();
        locations.reset();
        return {job:result.job,epoch:result.epoch,cancelling:result.cancelling};
      }
      if(a.op==="handoff") {
        const h=z.object({pin:stamp,decision:z.string().max(300),next:z.string().max(300),baseline:oid,
          job:z.object({id:roomId,status:z.string().max(24),epoch:z.number().int(),commit:oid}).strict().optional()}).strict().parse(result);
        const clean=s=>redactText(s.replace(/\s+/g," "),{extraSecrets:[conn.target.key],maxChars:300});
        const draft=["跨设备交接 · 先核对原作业，不重复派单。","节点 "+link.node+" · 基线 "+h.baseline,
          h.job?"原作业 "+h.job.id+" · "+clean(h.job.status)+" · 控制代次 "+h.job.epoch+" · 提交 "+h.job.commit:"未记录原作业。",
          "已确认决定　"+(clean(h.decision)||"未提供"),"下一步　"+(clean(h.next)||"核对原任务和交付版本。")].join("\n");
        return {draft,revision:digest(draft),native:false};
      }
    }
    if(a.op==="devices") {
      const candidates=await slots(dir);
      const state=await update(s=>s);
      return {local:{id:state.local,os:process.platform,architecture:process.arch},slots:candidates.filter(s=>!state.links.some(l=>l.slot===s)),
        hosts:state.hosts.map(h=>({...h,revision:hostRevision(state,h),locations:state.links.filter(l=>l.host===h.id).map(l=>({
          id:l.id,node:l.node,instance:l.instance,checked:l.checked,expires:l.expires,revision:digest(l),
          status:l.expires<=Date.now()?"expired":l.status,rights:l.expires<=Date.now()||l.status==="denied"?[]:l.rights
        }))}))};
    }
    if(a.op==="previewDevice") {
      const info=await probe(a.slot);
      const ticket=randomUUID();
      if(tickets.size>=10)tickets.delete(tickets.keys().next().value);
      tickets.set(ticket,{slot:a.slot,info,until:Date.now()+120000});
      return {ticket,host:info.host,node:info.node,instance:info.instance,os:info.os,architecture:info.architecture,
        project:info.project,expires:info.expires,rights:info.rights};
    }
    if(a.op==="pairDevice") {
      const preview=tickets.get(a.ticket);
      tickets.delete(a.ticket);
      if(!preview||preview.until<=Date.now())expired();
      const info=await probe(preview.slot,preview.info);
      return update(state=>{
        if(state.local===info.host)throw Error("本机已自动登记");
        if(state.links.some(l=>l.node===info.node||l.instance===info.instance||l.slot===preview.slot))
          throw Error("该节点或连接已登记，请核对已有设备");
        if(state.links.length>=128)throw Error("已达本机连接上限，请先移除不再使用的登记");
        const host=state.hosts.find(h=>h.id===info.host);
        if(host&&(host.os!==info.os||host.architecture!==info.architecture||host.name!==a.name||host.kind!==a.kind))
          throw Error("同一主机的设备信息不一致，请使用原名称与类型并核对身份");
        if(!host)state.hosts.push({id:info.host,os:info.os,architecture:info.architecture,kind:a.kind,name:a.name});
        const id=randomUUID();
        const {project,os,architecture,...scope}=info;
        state.links.push({...scope,id,slot:preview.slot,checked:Date.now(),status:"verified"});
        return {id,host:info.host};
      });
    }
    if(a.op==="verifyDevice")return verify(a.id);
    if(a.op==="withdrawDevice") {
      const old=await find(a.id);
      if(digest(old)!==a.revision)expired();
      const link=await connection(dir,old.slot);
      if(link.fingerprint!==old.fingerprint)expired();
      const answer=await discoverWorkspace(link.target,link.device,old.pin,true);
      if(answer?.withdrawn!==old.pin)expired();
    }
    return update(state=>{
      if(a.op==="forgetLocation"||a.op==="withdrawDevice") {
        const link=state.links.find(l=>l.id===a.id);
        if(!link||digest(link)!==a.revision)expired();
        state.links=state.links.filter(l=>l.id!==a.id);
      } else {
        const host=state.hosts.find(h=>h.id===a.host);
        if(!host||hostRevision(state,host)!==a.revision)expired();
        state.links=state.links.filter(l=>l.host!==a.host);
      }
      state.hosts=state.hosts.filter(h=>state.links.some(l=>l.host===h.id));
      tickets.clear();
      locations.reset();
      return {removed:true};
    });
  }
  return {run,locations,release(){locations.reset();tickets.clear();}};
}
