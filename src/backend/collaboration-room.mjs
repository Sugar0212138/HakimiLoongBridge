import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { atomicJSON, readJSON, withLock } from "./storage.mjs";
import { digest } from "./harness-profile.mjs";
import { redactText } from "./redactor.mjs";

export const roomId=z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
export const credential=z.string().regex(/^brg_[\w-]{43}$/);
export const issueKey=()=>"brg_"+randomBytes(32).toString("base64url");
const fingerprint=z.string().regex(/^[a-f0-9]{64}$/);
const serial=z.number().int().nonnegative().safe();
const timestamp=z.string().datetime();
const invitationKind=z.enum(["member","device"]);
export const agentSource=z.enum(["human","codex","agy","other"]);
export const postKind=z.enum(["understanding","suggestion","question","blocker","progress","result","decision"]);
const outcome=z.enum(["accepted","declined","resolved"]);
const status=z.enum(["todo","working","review","done"]);
const text=(max,single=false)=>z.string().trim().min(1).max(max)
  .refine(s=>!(/[\0-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s) ||
    single && /[\r\n\u2028\u2029]/.test(s)), "invalid text");
export const displayName=text(32,true);
export const roomGoal=text(220,true);
const body=text(2000);
const label=text(100,true);
const member=z.object({id:roomId,name:displayName,removed:z.boolean()}).strict();
const device=z.object({id:roomId,member:roomId,name:displayName}).strict();
const invite=z.object({id:roomId,by:roomId,kind:invitationKind,until:serial}).strict();
const card=z.object({id:roomId,title:label,criteria:body.optional(),creator:roomId,assignee:roomId.nullable(),
  contributors:z.array(z.object({member:roomId,scope:text(180,true)}).strict()).max(32).default([]),
  version:serial,status,at:timestamp}).strict();
const post=z.object({id:roomId,card:roomId,author:roomId,kind:postKind,source:agentSource,
  text:body,at:timestamp,reply:roomId.optional(),outcome:outcome.optional(),
  stage:z.enum(["review","return","accept","reopen","participate","withdraw"]).optional()}).strict();

// This is the entire wire view. No project paths, session data, access keys or hashes.
export const roomView=z.object({
  room:roomId,goal:roomGoal,revision:serial,owner:roomId,me:roomId,device:roomId,hostDevice:roomId,
  members:z.array(member).max(100),devices:z.array(device).max(100),invites:z.array(invite).max(32),
  cards:z.array(card).max(200),posts:z.array(post).max(2000),
}).strict();
export const pollReply=z.object({room:roomId,revision:serial,unchanged:z.literal(true)}).strict();
const write={request:roomId};
export const wireAction=z.discriminatedUnion("op",[
  z.object({op:z.literal("sync"),since:serial.optional()}).strict(),
  z.object({op:z.literal("join"),kind:invitationKind,name:displayName.optional(),device:displayName,keyHash:fingerprint}).strict(),
  z.object({op:z.literal("invite"),...write,kind:invitationKind,keyHash:fingerprint}).strict(),
  z.object({op:z.literal("cancel"),...write,invite:roomId}).strict(),
  z.object({op:z.literal("revoke"),...write,device:roomId}).strict(),
  z.object({op:z.literal("remove"),...write,member:roomId}).strict(),
  z.object({op:z.literal("card"),...write,title:label,criteria:body.optional()}).strict(),
  z.object({op:z.literal("move"),...write,card:roomId,version:serial,
    action:z.enum(["claim","release","review","accept","return","reopen","participate","withdraw"]),text:body.optional()}).strict(),
  z.object({op:z.literal("post"),...write,card:roomId,kind:postKind,text:body,source:agentSource,reply:roomId.optional()}).strict(),
  z.object({op:z.literal("resolve"),...write,card:roomId,post:roomId,outcome,text:body}).strict(),
]);
export const errors={
  expired:"私件已过期、撤回或未授权此设备。",
  unsupported:"该看板服务不支持代码关联，可继续使用原看板。",
  denied:"成员、设备或邀请码无效，可能已过期或已撤销。",
  forbidden:"当前身份没有这项权限。",
  invalid:"请检查输入格式、名称和内容长度。",
  private:"包含疑似凭据或私有路径，请移除后再共享。",
  conflict:"任务状态或意见已变化，请刷新后核对。",
  duplicate:"该名称已使用，请换一个名字。",
  limit:"本看板已达到容量上限，请整理设备和邀请或新建看板。",
  review:"请写明交付物和验证结果，或补充决定的理由。",
  offline:"连接失败，请核对协作服务、地址和证书。只读刷新后再确认操作结果。",
};
export class RoomError extends Error {
  constructor(code) {super(errors[code]);this.code=code;}
}
export function requireRoom(condition,code="invalid") {
  if (!condition) throw new RoomError(code);
}
export function parseRoom(schema,input) {
  const result=schema.safeParse(input);
  requireRoom(result.success);
  return result.data;
}
export function checkSharedFields(a,options={}) {
  for(const field of ["name","device","goal","title","criteria","text"]) {
    const value=a[field];
    if (value) requireRoom(value===redactText(value,{...options,maxChars:0}),"private");
  }
}

function roomPath(dir,id) {
  return path.join(dir,"collaboration",parseRoom(roomId,id)+".json");
}
function view(state,auth,now) {
  const {room,goal,revision,owner,hostDevice,members,cards,posts}=state;
  const me=auth.member;
  const devices=state.devices.filter(d=>owner===me || d.member===me)
    .map(({id,member,name})=>({id,member,name}));
  const invites=state.invites.filter(i=>i.until>now && (me===owner || me===i.by))
    .map(({id,by,kind,until})=>({id,by,kind,until}));
  return {room,goal,revision,me,device:auth.id,hostDevice,owner,members,devices,invites,cards,posts};
}

export async function createRoom(dir,input) {
  const a=parseRoom(z.object({name:displayName,device:displayName,goal:roomGoal}).strict(),input);
  checkSharedFields(a);
  const room=randomUUID(),owner=randomUUID(),key=issueKey();
  const auth={id:randomUUID(),member:owner,name:a.device,keyHash:digest(key)};
  const state={room,goal:a.goal,revision:1,owner,hostDevice:auth.id,
    members:[{id:owner,name:a.name,removed:false}],devices:[auth],invites:[],cards:[],posts:[],receipts:[]};
  await atomicJSON(roomPath(dir,room),state);
  return {key,board:view(state,auth,Date.now())};
}

const canonical=name=>name.normalize("NFKC").toLowerCase();
function join(state,keyHash,a,now) {
  requireRoom(a.keyHash!==keyHash && !state.devices.some(d=>d.keyHash===a.keyHash),"denied");
  const grant=state.invites.find(i=>i.keyHash===keyHash && i.kind===a.kind && i.until>now);
  requireRoom(grant && state.devices.some(d=>d.id===grant.origin),"denied");
  requireRoom(state.devices.length<100,"limit");
  let member=grant.by;
  if(a.kind==="member") {
    requireRoom(grant.by===state.owner && a.name,"denied");
    requireRoom(state.members.length<100,"limit");
    requireRoom(!state.members.some(m=>canonical(m.name)===canonical(a.name)),"duplicate");
    member=randomUUID();
    state.members.push({id:member,name:a.name,removed:false});
  } else {
    requireRoom(!a.name);
    requireRoom(!state.devices.some(d=>d.member===member && canonical(d.name)===canonical(a.device)),"duplicate");
  }
  const auth={id:randomUUID(),member,name:a.device,keyHash:a.keyHash};
  state.invites=state.invites.filter(i=>i!==grant);
  state.devices.push(auth);
  return auth;
}

function removeMember(state,id,time) {
  const target=state.members.find(m=>m.id===id && !m.removed);
  requireRoom(target && id!==state.owner,"forbidden");
  target.removed=true;
  state.devices=state.devices.filter(d=>d.member!==id);
  state.invites=state.invites.filter(i=>i.by!==id);
  for(const c of state.cards) {
    if(c.status==="done") continue;
    if(c.assignee===id) {
      c.assignee=null;
      c.status="todo";
      c.contributors=[];
    } else if(c.contributors?.some(h=>h.member===id)) {
      c.contributors=c.contributors.filter(h=>h.member!==id);
    } else continue;
    c.at=time;
    c.version++;
  }
}

function apply(state,auth,a,now) {
  const me=auth.member,owner=me===state.owner,time=new Date(now).toISOString();
  state.invites=state.invites.filter(i=>i.until>now);
  if(a.op==="invite") {
    requireRoom(owner || a.kind==="device","forbidden");
    requireRoom(state.invites.length<32,"limit");
    requireRoom(!state.invites.some(i=>i.keyHash===a.keyHash) &&
      !state.devices.some(d=>d.keyHash===a.keyHash),"conflict");
    state.invites.push({id:a.request,by:me,origin:auth.id,kind:a.kind,until:now+30*60_000,keyHash:a.keyHash});
    return;
  }
  if(a.op==="cancel") {
    const invite=state.invites.find(i=>i.id===a.invite);
    requireRoom(invite && (owner || invite.by===me),"forbidden");
    state.invites=state.invites.filter(i=>i!==invite);
    return;
  }
  if(a.op==="remove") {
    requireRoom(owner,"forbidden");
    return removeMember(state,a.member,time);
  }
  if(a.op==="revoke") {
    const target=state.devices.find(d=>d.id===a.device);
    requireRoom(target && (owner || target.member===me) && target!==auth && target.id!==state.hostDevice,"forbidden");
    state.devices=state.devices.filter(d=>d!==target);
    state.invites=state.invites.filter(i=>i.origin!==target.id);
    if(!state.devices.some(d=>d.member===target.member)) removeMember(state,target.member,time);
    return;
  }
  if(a.op==="card") {
    requireRoom(state.cards.length<200,"limit");
    state.cards.push({id:randomUUID(),creator:me,title:a.title,criteria:a.criteria,assignee:null,
      version:1,contributors:[],status:"todo",at:time});
    return;
  }
  const c=state.cards.find(item=>item.id===a.card);
  requireRoom(c,"conflict");
  function publish(kind,content,{source="human",reply,outcome}={}) {
    requireRoom(state.posts.length<2000,"limit");
    requireRoom(content,"review");
    state.posts.push({id:randomUUID(),author:me,card:c.id,kind,source,text:content,reply,outcome,
      stage:a.op==="move"?a.action:undefined,at:time});
    c.at=time;
  }
  const original=id=>state.posts.find(p=>p.id===id && p.card===c.id);
  if(a.op==="post") {
    requireRoom(a.kind!=="decision" || owner,"forbidden");
    if(a.reply) requireRoom(original(a.reply),"conflict");
    return publish(a.kind,a.text,{source:a.source,reply:a.reply});
  }
  if(a.op==="resolve") {
    requireRoom(owner,"forbidden");
    const p=original(a.post);
    requireRoom(p && ["suggestion","question","blocker"].includes(p.kind) &&
      !state.posts.some(r=>r.reply===p.id && r.outcome),"conflict");
    requireRoom(p.kind==="suggestion" ? a.outcome!=="resolved" : a.outcome==="resolved");
    return publish("decision",a.text,{reply:p.id,outcome:a.outcome});
  }
  requireRoom(a.op==="move" && a.version===c.version,"conflict");
  const mine=c.assignee===me;
  c.contributors??=[];
  switch(a.action) {
    case "participate": {
      requireRoom(c.status==="working" && !mine,"forbidden");
      const scope=parseRoom(text(180,true),a.text);
      const prior=c.contributors.find(h=>h.member===me);
      if(prior) prior.scope=scope;
      else {
        requireRoom(c.contributors.length<32,"limit");
        c.contributors.push({member:me,scope});
      }
      publish("progress",scope);break;
    }
    case "withdraw":
      requireRoom(c.status==="working" && c.contributors.some(h=>h.member===me),"forbidden");
      c.contributors=c.contributors.filter(h=>h.member!==me);
      publish("progress","退出本项协作");break;
    case "claim":
      requireRoom(c.status==="todo","conflict");
      c.assignee=me;c.status="working";break;
    case "release":
      requireRoom((mine || owner) && c.status==="working","forbidden");
      c.assignee=null;c.contributors=[];c.status="todo";break;
    case "review":
      requireRoom(mine && c.status==="working","forbidden");
      publish("result",a.text);c.status="review";break;
    case "return":
    case "accept":
      requireRoom(owner && c.status==="review","forbidden");
      publish("decision",a.text);
      c.status=a.action==="return"?"working":"done";break;
    case "reopen":
      requireRoom(owner && c.status==="done","forbidden");
      publish("decision",a.text);c.status="todo";c.assignee=null;c.contributors=[];break;
  }
  c.version++;
  c.at=time;
}

export async function roomAction(dir,room,key,input,{clock=Date.now}={}) {
  const file=roomPath(dir,room);
  const a=parseRoom(wireAction,input);
  const keyHash=digest(parseRoom(credential,key));
  checkSharedFields(a);
  const authenticate=state=>{
    requireRoom(state && state.room===room,"denied");
    if(a.op==="join") {
      requireRoom(state.invites.some(i=>i.keyHash===keyHash),"denied");
      return;
    }
    const auth=state.devices.find(d=>d.keyHash===keyHash);
    requireRoom(auth,"denied");
    return auth;
  };

  // Reads never create files. Authenticate again inside the lock so that a
  // queued write cannot outlive a revocation. The CLI and desktop share it.
  const snapshot=await readJSON(file,null);
  const active=authenticate(snapshot);
  if(a.op==="sync") {
    if(a.since===snapshot.revision) return {unchanged:true,room,revision:snapshot.revision};
    return view(snapshot,active,clock());
  }
  return withLock(file,async()=>{
    const state=await readJSON(file,null);
    let auth=authenticate(state);
    const now=clock();
    if(a.op==="join") {
      auth=join(state,keyHash,a,now);
    } else {
      const hash=digest(a);
      const previous=state.receipts.find(r=>r.id===a.request);
      if(previous) {
        requireRoom(previous.device===auth.id && previous.hash===hash,"conflict");
        return view(state,auth,now);
      }
      apply(state,auth,a,now);
      state.receipts.push({id:a.request,device:auth.id,hash});
      state.receipts=state.receipts.slice(-1024);
    }
    state.revision++;
    await atomicJSON(file,state);
    return view(state,auth,now);
  });
}
