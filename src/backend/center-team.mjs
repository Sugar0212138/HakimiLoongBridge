// The optional hub stores short, explicitly published progress reports.
// Device grants are scoped to a single report and confer no workspace access.
import path from "node:path";
import {z} from "zod";
import {digest,projectFolder} from "./harness-profile.mjs";
import {atomicJSON,readJSON,withLock} from "./storage.mjs";
import {ProjectRegistry} from "./project-registry.mjs";
import {roomId,credential,requireRoom,parseRoom,checkSharedFields} from "./collaboration-room.mjs";

const role=z.enum(["observer","executor","reviewer","admin"]);
const serial=z.number().int().safe().nonnegative();
const title=z.string().trim().min(1).max(80);
const text=z.string().trim().min(1).max(600);
const grant=z.object({member:roomId,device:roomId,role}).strict();
const stage=z.enum(["waiting","working","review","blocked","done"]);
const mutate={id:roomId,revision:serial,request:roomId};
export const teamWire=z.discriminatedUnion("op",[
  z.object({op:z.literal("list")}).strict(),
  z.object({op:z.literal("publish"),id:roomId,title,text,request:roomId}).strict(),
  z.object({op:z.literal("grant"),...mutate,member:roomId,device:roomId,role:role.nullable()}).strict(),
  z.object({op:z.literal("progress"),...mutate,stage,text}).strict(),
  z.object({op:z.literal("withdraw"),...mutate}).strict()
]);
const item=z.object({id:roomId,revision:serial,at:serial,title,text,stage,role,grants:z.array(grant).optional()}).strict();
export const teamPacket=z.object({room:roomId,device:roomId,admin:z.boolean(),rows:z.array(item).max(128),
  choices:z.array(z.object({member:roomId,device:roomId,name:z.string().max(100)}).strict()).max(100)}).strict();

export async function teamAction(dir,room,key,input) {
  const file=path.join(dir,"collaboration",parseRoom(roomId,room)+".json");
  const a=parseRoom(teamWire,input);
  checkSharedFields(a);
  const hash=digest(parseRoom(credential,key));
  function authenticate(s) {
    const d=s?.devices.find(d=>d.keyHash===hash);
    requireRoom(s?.room===room&&d&&s.members.some(m=>m.id===d.member&&!m.removed),"denied");
    return d;
  }
  const snapshot=await readJSON(file,null);
  authenticate(snapshot);
  return withLock(file,async()=>{
    const state=await readJSON(file,null);
    const me=authenticate(state),admin=me.id===state.hostDevice&&me.member===state.owner;
    const team=state.team??={rows:[],receipts:[]};
    const active=g=>state.devices.some(d=>d.id===g.device&&d.member===g.member)&&state.members.some(m=>m.id===g.member&&!m.removed);
    const access=row=>admin?"admin":row.grants.find(g=>g.member===me.member&&g.device===me.id)?.role;
    const view=()=>{
      const choices=admin?state.devices.filter(d=>d.id!==me.id).map(d=>({device:d.id,member:d.member,
        name:state.members.find(m=>m.id===d.member).name+" · "+d.name})):[];
      const rows=team.rows.filter(access).map(({submitter,...r})=>({...r,role:access(r),grants:admin?r.grants.filter(active):undefined}));
      return parseRoom(teamPacket,{room,device:me.id,admin,rows,choices});
    };
    if(a.op==="list")return view();
    const prior=team.receipts.find(r=>r.id===a.request);
    if(prior) {
      requireRoom(prior.by===me.id&&prior.hash===digest(a),"conflict");
      return view();
    }
    const row=team.rows.find(p=>p.id===a.id);
    if(a.op==="publish") {
      requireRoom(admin,"forbidden");
      requireRoom(!row&&team.rows.length<128,"conflict");
      team.rows.push({id:a.id,title:a.title,text:a.text,stage:"waiting",revision:1,at:Date.now(),grants:[]});
    } else {
      requireRoom(row&&access(row),"forbidden");
      requireRoom(a.revision===row.revision,"conflict");
      if(a.op==="grant") {
        requireRoom(admin&&active(a)&&a.device!==me.id,"forbidden");
        row.grants=row.grants.filter(g=>active(g)&&g.device!==a.device);
        if(a.role)row.grants.push({device:a.device,member:a.member,role:a.role});
      } else if(a.op==="withdraw") {
        requireRoom(admin,"forbidden");
        team.rows=team.rows.filter(p=>p!==row);
      } else {
        const review=row.stage==="review"&&["done","blocked"].includes(a.stage);
        const work=["waiting","working","blocked"].includes(row.stage)&&["working","review","blocked"].includes(a.stage);
        const can=access(row);
        requireRoom(can==="admin"||can==="executor"&&work||can==="reviewer"&&review,"forbidden");
        if(a.stage==="done")requireRoom(row.stage==="review"&&me.member!==row.submitter,"forbidden");
        if(a.stage==="review")row.submitter=me.member;
        row.stage=a.stage;row.text=a.text;
      }
      row.revision++;row.at=Date.now();
    }
    team.receipts.push({id:a.request,by:me.id,hash:digest(a)});
    team.receipts=team.receipts.slice(-1024);
    await atomicJSON(file,state);
    return view();
  });
}

const operation=z.discriminatedUnion("op",[
  z.object({op:z.literal("boards")}).strict(),
  z.object({op:z.literal("team"),reg:z.string().regex(/^[0-9a-f]{64}$/),binding:roomId,action:teamWire}).strict()
]);
export async function centerTeam(dir,input) {
  const a=operation.parse(input);
  const registry=new ProjectRegistry(dir);
  const projects=await registry.list();
  const entries=[];
  for(const p of projects) {
    const folder=projectFolder(dir,p),reg=path.basename(folder);
    if(a.op==="team"&&reg!==a.reg)continue;
    const data=await readJSON(path.join(folder,"collaboration.json"),null);
    for(const l of data?.links||[])entries.push({reg,name:p.id,binding:l.id,goal:l.goal});
  }
  if(a.op==="boards")return entries;
  const row=entries.find(e=>e.binding===a.binding&&e.reg===a.reg);
  requireRoom(row,"denied");
  async function connection(){
    const {project}=await registry.resolve(row.name);
    const folder=projectFolder(dir,project);
    requireRoom(path.basename(folder)===a.reg,"denied");
    const data=await readJSON(path.join(folder,"collaboration.json"),null);
    const link=data?.links.find(l=>l.id===a.binding);
    requireRoom(link,"denied");
    return link;
  }
  const link=await connection();
  const result=link.origin?await (await import("./collaboration-hub.mjs")).contactTeam(link,a.action):
    await teamAction(dir,link.room,link.key,a.action);
  requireRoom(result.device===link.device&&digest(link)===digest(await connection()),"denied");
  return result;
}
