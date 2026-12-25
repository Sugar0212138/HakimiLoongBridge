import {z} from "zod";
import {randomUUID} from "node:crypto";
import path from "node:path";
import {atomicJSON,readJSON,withLock} from "./storage.mjs";
import {digest} from "./harness-profile.mjs";
import {roomId,credential,parseRoom,requireRoom,checkSharedFields} from "./collaboration-room.mjs";

// Kept out of the strict v1 room view. The hub accepts references only.
export const oid=z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
export const branch=z.string().max(160).regex(/^[A-Za-z0-9_][A-Za-z0-9._/-]*$/)
  .refine(v=>!v.includes("..") && !v.endsWith(".") && v!=="HEAD" &&
    v.split("/").every(p=>p && !p.startsWith(".") && !p.endsWith(".lock")));
const revision=z.number().int().nonnegative().safe();
const base={protocol:z.literal(1),card:roomId};
const write={...base,version:revision,revision,request:roomId};
const ref={repository:roomId,baseline:oid,target:branch};
const note=z.string().trim().min(1).max(800).regex(/^[^\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]+$/);
export const deliveryFields={commit:oid,branch,summary:note,tests:note,
  review:z.string().max(360).url().refine(v=>{
    try {const u=new URL(v);return u.protocol==="https:" && !u.username && !u.password && !u.search && !u.hash;}
    catch{return false;}
  }).optional()};
const delivery=z.object({...deliveryFields,id:roomId,by:roomId,at:revision,files:revision,observed:z.boolean()}).strict();
export const handoffFields={delivery:roomId,decisions:note,blocked:note,next:note,execution:z.enum(["settled","running","unknown"])};
const handoff=z.object({...handoffFields,id:roomId,by:roomId,at:revision,version:revision,
  claimed:z.object({by:roomId,here:z.boolean(),at:revision}).strict().optional()}).strict();
const code=z.object({...ref,revision,by:roomId,deliveries:z.array(delivery).max(100).default([]),
  handoffs:z.array(handoff).max(100).default([])}).strict();
export const codePacket=z.object({...base,room:roomId,device:roomId,me:roomId,version:revision,
  title:z.string().max(100),criteria:z.string().max(2000).optional(),audience:z.array(z.string().max(32)).max(100),
  canSet:z.boolean(),canDeliver:z.boolean(),code:code.nullable()}).strict();
export const codeWire=z.discriminatedUnion("op",[
  z.object({...base,op:z.literal("read")}).strict(),
  z.object({...write,op:z.literal("associate"),baseline:oid,target:branch}).strict(),
  z.object({...write,op:z.literal("deliver"),...deliveryFields,files:revision,observed:z.boolean()}).strict(),
  z.object({...write,op:z.literal("handoff"),...handoffFields}).strict(),
  z.object({...write,op:z.literal("take"),id:roomId}).strict(),
]);

export async function boardCodeAction(dir,room,key,input) {
  const file=path.join(dir,"collaboration",parseRoom(roomId,room)+".json");
  const a=parseRoom(codeWire,input);
  const keyHash=digest(parseRoom(credential,key));
  const run=async()=>{
    const state=await readJSON(file,null);
    const auth=state?.devices.find(d=>d.keyHash===keyHash);
    requireRoom(auth && state.room===room,"denied");
    const card=state.cards.find(c=>c.id===a.card);
    requireRoom(card,"conflict");
    const me=auth.member,canSet=me===state.owner || me===card.assignee;
    const canDeliver=card.status==="working" && (me===card.assignee || card.contributors?.some(c=>c.member===me)===true);
    const current=state.codeV1?.[a.card] || null;
    const view=value=>parseRoom(codePacket,{protocol:1,room,card:a.card,device:auth.id,me,version:card.version,canSet,canDeliver,
      title:card.title,criteria:card.criteria,audience:state.members.filter(m=>!m.removed).map(m=>m.name),
      code:value && {...value,handoffs:value.handoffs?.map(h=>({...h,claimed:h.claimed && {
        by:h.claimed.by,here:h.claimed.device===auth.id,at:h.claimed.at}}))}});
    if(a.op==="read") return view(current);
    const hash=digest(a);
    const prior=state.receipts.find(r=>r.id===a.request);
    if(prior) {
      requireRoom(prior.device===auth.id && prior.hash===hash,"conflict");
      return view(current);
    }
    requireRoom(a.version===card.version && a.revision===(current?.revision||0),"conflict");
    if(a.op==="associate") {
      requireRoom(canSet,"forbidden");
      requireRoom(!current,"conflict");
      checkSharedFields({text:a.target});
      // A board connection maps to one local project. Different cards may
      // choose different baselines without creating new repository identities.
      const repository=Object.values(state.codeV1||{})[0]?.repository || randomUUID();
      const record={repository,baseline:a.baseline,target:a.target,by:me,revision:1};
      state.codeV1??={};
      state.codeV1[a.card]=record;
    } else if(a.op==="deliver") {
      requireRoom(current && canDeliver,"forbidden");
      current.deliveries??=[];
      requireRoom(current.deliveries.length<100,"limit");
      const {branch,commit,summary,tests,review,files,observed}=a;
      for(const text of [branch,summary,tests,review]) checkSharedFields({text});
      requireRoom(!current.deliveries.some(d=>d.id===a.request),"conflict");
      current.deliveries.push({id:a.request,by:me,at:Date.now(),branch,commit,summary,tests,review,files,observed});
      current.revision++;
    } else if(a.op==="handoff") {
      requireRoom(current && canDeliver,"forbidden");
      current.handoffs??=[];
      const {delivery,decisions,blocked,next,execution}=a;
      requireRoom(current.deliveries?.some(d=>d.id===delivery) && !current.handoffs.some(h=>h.id===a.request),"conflict");
      requireRoom(current.handoffs.length<100,"limit");
      for(const text of [decisions,blocked,next]) checkSharedFields({text});
      current.handoffs.push({id:a.request,by:me,at:Date.now(),version:a.version,delivery,decisions,blocked,next,execution});
      current.revision++;
    } else if(a.op==="take") {
      requireRoom(canDeliver,"forbidden");
      const h=current?.handoffs?.find(h=>h.id===a.id);
      requireRoom(h && !h.claimed && h.execution==="settled" && h.version===a.version,"conflict");
      h.claimed={by:me,device:auth.id,at:Date.now()};
      current.revision++;
    }
    const reply=view(state.codeV1[a.card]);
    state.receipts.push({id:a.request,device:auth.id,hash});
    state.receipts=state.receipts.slice(-1024);
    // Code has its own revision. A metadata update must not reset a task
    // form or force old clients to reload an identical shared room view.
    await atomicJSON(file,state);
    return reply;
  };
  return a.op==="read"?run():withLock(file,run);
}
