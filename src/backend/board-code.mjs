import path from "node:path";
import {z} from "zod";
import {readJSON,atomicJSON,withLock} from "./storage.mjs";
import {digest} from "./harness-profile.mjs";
import {contactCodeHub} from "./collaboration-hub.mjs";
import {boardCodeAction,branch} from "./board-code-protocol.mjs";
import {roomId,requireRoom,checkSharedFields} from "./collaboration-room.mjs";
import {inspectGit} from "./board-git.mjs";
import {gitPlan,deliveryOperation} from "./board-delivery.mjs";

const confirm=z.string().regex(/^[a-f0-9]{64}$/);
const operations=z.discriminatedUnion("op",[
  z.object({op:z.literal("inspect")}).strict(),
  z.object({op:z.literal("node"),expected:roomId.optional(),position:roomId.optional(),action:z.record(z.string(),z.unknown())}).strict(),
  z.object({op:z.literal("private"),action:z.record(z.string(),z.unknown())}).strict(),
  z.object({op:z.literal("preview"),request:roomId,plan:gitPlan}).strict(),
  z.object({op:z.literal("apply"),request:roomId,plan:gitPlan,confirm}).strict(),
  z.object({op:z.literal("associate"),confirm,request:roomId,target:branch}).strict(),
]);

export async function desktopCode(ctx,link,card,input,guard) {
  const a=operations.parse(input);
  const file=path.join(path.dirname(ctx.file),"code",link.id,card+".json");
  const contact=async payload=>{
    await guard();
    const body={protocol:1,card,...payload};
    const out=link.origin?await contactCodeHub(link,body):await boardCodeAction(ctx.service.dir,link.room,link.key,body);
    requireRoom(out.device===link.device && out.card===card,"denied");
    await guard();
    return out;
  };
  async function snapshot() {
    const shared=await contact({op:"read"});
    const info=await inspectGit(ctx.cwd,shared.code?.baseline);
    const local=await readJSON(file,null);
    const scope=[ctx.registration,link.id,link.room,link.device,card,info.identity];
    const linked=!!shared.code && local?.binding===digest([...scope,shared.code.repository]);
    const stamp=digest([scope,shared,info,linked]);
    const drafts=linked?Object.values(local.drafts||{}).filter(d=>shared.code.handoffs.some(h=>
      h.id===d.id && h.claimed?.here && h.version===shared.version)):[];
    const {identity,changes,...git}=info;
    return {shared,scope,public:{...shared,git,drafts,linked,confirm:stamp,checkedAt:new Date().toISOString()}};
  }
  if(a.op==="inspect") return (await snapshot()).public;
  if(a.op==="private") {
    const view=(await snapshot()).public;
    requireRoom(view.linked && view.git.available,"forbidden");
    const {privateAction}=await import("./board-private.mjs");
    return privateAction(ctx,link,view,a.action,guard,async()=>{
      if((await snapshot()).public.confirm!==view.confirm) throw Error("预演期间仓库或设备授权已变化，请重新核对");
    });
  }
  if(a.op==="node") {
    const view=(await snapshot()).public;
    requireRoom(view.linked && view.git.available,"forbidden");
    const p=a.action;
    if(["create","run","deliver"].includes(p.kind)) requireRoom(view.canDeliver,"forbidden");
    if(p.kind==="create" && !(p.commit===view.code.baseline && p.branch===view.code.target ||
      view.code.deliveries.some(d=>d.branch===p.branch && d.commit===p.commit))) throw Error("仅可同步已关联的分支与提交");
    const {contactWorkspace}=await import("./workspace-service.mjs");
    try {return await contactWorkspace(ctx.service.dir,view,p,a.expected,a.position);}
    finally {await guard();}
  }
  return withLock(file,async()=>{
    const {shared,scope,public:view}=await snapshot();
    if(a.op==="preview" || a.op==="apply") {
      const recheck=async()=>{
        if((await snapshot()).public.confirm!==view.confirm) throw Error("交付期间版本或授权变化");
      };
      const saveDraft=async draft=>{
        await guard();
        const data=await readJSON(file,null);
        data.drafts??={};
        data.drafts[draft.id]??=draft;
        await atomicJSON(file,data);
        return data.drafts[draft.id];
      };
      return deliveryOperation({ctx,view,contact,guard:recheck,saveDraft},a);
    }
    if(view.confirm!==a.confirm) throw Error("仓库、任务或授权已变化，请重新核对预览");
    if(a.op==="associate") {
      if(!view.git.available) throw Error("缺少指定基线，请先核对来源仓库与提交");
      if(shared.code && a.target!==shared.code.target) throw Error("目标分支已变化");
      checkSharedFields({text:a.target},{projectRoot:ctx.cwd,extraSecrets:ctx.service.getSecrets?.()||[]});
      const result=shared.code?shared:await contact({op:"associate",revision:0,version:shared.version,
        request:a.request,target:a.target,baseline:view.git.head});
      if(!result.code || result.code.baseline!==(shared.code?.baseline||view.git.head)) throw Error("请重新核对仓库关联");
      if(!view.linked) await atomicJSON(file,{binding:digest([...scope,result.code.repository])});
      return (await snapshot()).public;
    }
  });
}
