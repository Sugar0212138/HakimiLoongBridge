import path from "node:path";
import {z} from "zod";
import {readJSON,atomicJSON,withLock} from "./storage.mjs";
import {roomId,credential,parseRoom,requireRoom} from "./collaboration-room.mjs";
import {digest} from "./harness-profile.mjs";

const base={protocol:z.literal(1),card:roomId};
const key=z.string().max(300).regex(/^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+-----END PUBLIC KEY-----\s*$/);
const keys={encrypt:key,verify:key};
const expiry=z.number().int().safe().positive();
const sealed=z.string().min(32).max(420000).regex(/^[\w.-]+$/);
const meta={id:roomId,from:roomId,to:roomId,expires:expiry};
const hand=z.object(meta).strict();
export const mailWire=z.discriminatedUnion("op",[
  z.object({...base,op:z.literal("enable"),...keys}).strict(),
  z.object({...base,op:z.literal("list")}).strict(),
  z.object({...base,op:z.literal("send"),...meta,sealed}).strict(),
  z.object({...base,op:z.literal("get"),id:roomId}).strict(),
  z.object({...base,op:z.literal("revoke"),id:roomId}).strict(),
]);
export const mailPacket=z.object({...base,room:roomId,device:roomId,
  peers:z.array(z.object({id:roomId,...keys}).strict()).max(100),
  items:z.array(hand).max(30),sealed:sealed.optional()}).strict();

export async function mailAction(dir,room,key,input) {
  const p=parseRoom(mailWire,input);
  const file=path.join(dir,"collaboration",parseRoom(roomId,room)+".json");
  return withLock(file,async()=>{
    const state=await readJSON(file,null);
    const hash=digest(parseRoom(credential,key));
    const me=state?.devices.find(d=>d.keyHash===hash);
    requireRoom(me && state.room===room && state.codeV1?.[p.card],"denied");
    const live=id=>state.devices.some(d=>d.id===id && d.member===me.member);
    const store=path.join(dir,"device-mail-v1",room,me.member,p.card+".json");
    const data=await readJSON(store,{peers:[],items:[]});
    const now=Date.now();
    data.peers=data.peers.filter(d=>live(d.id));
    const peer=id=>data.peers.find(d=>d.id===id);
    data.items=data.items.filter(d=>peer(d.from) && peer(d.to) && d.expires>now);
    const item=data.items.find(d=>d.id===p.id);
    if(p.op==="enable") {
      const own=peer(me.id);
      requireRoom(!own || own.encrypt===p.encrypt && own.verify===p.verify,"conflict");
      if(!own) data.peers.push({id:me.id,encrypt:p.encrypt,verify:p.verify});
    }
    requireRoom(peer(me.id),"forbidden");
    if(p.op==="send") {
      requireRoom(!item && me.id===p.from && peer(p.to) && p.to!==p.from,"forbidden");
      requireRoom(p.expires>now && p.expires-now<=86400000,"expired");
      requireRoom(data.items.length<30,"limit");
      data.items.push({...hand.parse({id:p.id,from:p.from,to:p.to,expires:p.expires}),sealed:p.sealed});
    }
    if(p.op==="revoke") {
      requireRoom(item && item.from===me.id,"expired");
      data.items=data.items.filter(d=>d!==item);
    }
    if(p.op==="get") requireRoom(item && item.to===me.id,"expired");
    await atomicJSON(store,data);
    return mailPacket.parse({protocol:1,card:p.card,room,device:me.id,peers:data.peers,
      items:data.items.filter(d=>d.from===me.id || d.to===me.id).map(({sealed,...d})=>d),
      sealed:p.op==="get"?item.sealed:undefined});
  });
}
