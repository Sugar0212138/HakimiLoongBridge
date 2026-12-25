import path from "node:path";
import {z} from "zod";
import {readJSON} from "./storage.mjs";
import {permitted} from "./workspace-access.mjs";
import {digest} from "./harness-profile.mjs";
import {inspectPath,readProjectFile} from "./project-reader.mjs";
import {isCurrentEvidence,loadEvidence} from "./harness-evidence.mjs";
import {redactText} from "./redactor.mjs";

const key=z.string().min(1).max(160);
const line=z.number().int().positive().max(1000000);
export const locator=z.discriminatedUnion("kind",[
  z.object({kind:z.literal("file"),path:z.string().min(1).max(400),start:line,end:line.optional()}).strict(),
  ...["order","writing"].map(kind=>z.object({kind:z.literal(kind),id:key}).strict()),
  ...["delivery","reference"].map(kind=>z.object({kind:z.literal(kind),goal:key,revision:key,id:key}).strict()),
]);

export async function origin(env,project,registration) {
  const {ctx,grant}=await permitted(env.service,project);
  if(path.basename(ctx.folder)!==registration) throw Error("项目登记已变化");
  return {ctx,grant,project,registration};
}

const epoch=v=>typeof v==="number"?v:Date.parse(v);
const tasks=async ctx=>(await readJSON(path.join(ctx.folder,"task-context.json"),{tasks:[]})).tasks;
const goals=ctx=>readJSON(path.join(ctx.folder,"objectives-v1","index.json"),[]);

async function approvals(env,ctx) {
  const orders=await env.workOrders.list({scope:"all",status:"approved"});
  const jobs=new Map((await env.service.store.jobs()).filter(j=>j.projectId===ctx.project.id &&
    j.registrationId && j.registrationId===ctx.project.registrationId).map(j=>[j.jobId,j]));
  const linked=new Set((await tasks(ctx)).map(t=>digest([path.basename(ctx.folder),t.id])));
  return orders.filter(o=>o.status==="approved" && (jobs.get(o.jobId)?.workOrderId===o.id ||
    (o.taskProject===ctx.project.id && linked.has(o.taskOrigin)))).map(order=>({order,job:jobs.get(order.jobId)}));
}

// Enumerate only already confirmed local receipts. Never walk the repository,
// resolve a server or request the excerpt as part of discovery.
export async function discover(env,source,kinds) {
  const {ctx,registration}=source;
  const out=[];
  const add=(ref,stamp,at,group)=>{
    if(!Number.isFinite(epoch(at))) return;
    const version=digest([registration,ref,stamp]);
    out.push({ref,version,at:epoch(at),group:group||version});
  };
  if(kinds.includes("writing")) for(const t of await tasks(ctx)) {
    if(t.writingAccepted && t.purpose==="writing") add({kind:"writing",id:t.id},t.writingAccepted,t.writingAccepted,digest([registration,t.id]));
  }
  if(kinds.includes("order")) for(const {order:o} of await approvals(env,ctx))
    add({kind:"order",id:o.id},[o.jobId,o.closedAt],o.closedAt||o.updatedAt,o.taskOrigin);
  if(kinds.some(k=>k==="delivery"||k==="reference")) for(const g of await goals(ctx)) {
    const {revision}=g.history.at(-1);
    const active=id=>g.sources.some(s=>s.id===id&&!s.unbound&&s.location==="local");
    if(kinds.includes("delivery")) for(const d of Object.values(g.deliveries||{}))
      if(d.revision===revision&&active(d.source)) add({kind:"delivery",goal:g.id,revision,id:d.delivery},d.commit,d.at);
    if(kinds.includes("reference")) for(const r of g.references)
      if(!r.revoked && r.expires>Date.now() && r.revision===revision && active(r.source))
        add({kind:"reference",goal:g.id,revision,id:r.reference},r.version,r.at);
  }
  await ctx.recheck();
  return out.sort((a,b)=>b.at-a.at||a.version.localeCompare(b.version));
}

export async function resolveProof(env,source,ref) {
  const {ctx,grant,project,registration}=source;
  let excerpt,stamp,at,location,experiment,group;
  if(ref.kind==="file") {
    const pdf=/\.pdf$/i.test(ref.path);
    if(ref.end!==undefined && (pdf || ref.end<ref.start || ref.end-ref.start>=20)) throw Error("请选择一个 PDF 物理页或至多 20 行文本");
    const info=await inspectPath(ctx,ref.path);
    if(info.bytes>64*1024*1024) throw Error("单份档案依据限 64 MiB");
    const data=await readProjectFile(ctx,{path:info.rel,version:info.version,...(pdf?{page:ref.start}:{start_line:ref.start,end_line:ref.end??ref.start})});
    if(!data.text?.trim()||!pdf && data.end_line!==(ref.end??ref.start)) throw Error("没有完整可核对的片段");
    location=info.rel+(pdf?" · p."+ref.start:" · L"+ref.start+"–"+data.end_line);
    excerpt=data.text;
    stamp=[info.version,data.paper_version,digest(excerpt)];
  } else {
    const event=(await discover(env,source,[ref.kind])).find(e=>digest(e.ref)===digest(ref));
    if(!event) throw Error("原记录已不可用");
    at=event.at;group=event.group;
    location=ref.kind+" · "+ref.id;
    if(ref.kind==="writing") {
      const task=(await tasks(ctx)).find(t=>t.id===ref.id);
      if(!task?.writingAccepted) throw Error("任务尚未验收");
      stamp=[task.revision,task.writingAccepted];
      excerpt=task.goal+" · "+task.decisions;
    } else if(ref.kind==="order") {
      const approved=(await approvals(env,ctx)).find(i=>i.order.id===ref.id);
      if(!approved) throw Error("工单已变化");
      const {order,job}=approved;
      if(order.changeRequest) {
        const row=job && await loadEvidence(ctx,job);
        if(!row || row.status!=="passed" || job.status!=="completed" || !await isCurrentEvidence(ctx,job,order,row))
          throw Error("检查依据已变化");
        stamp=[order.updatedAt,row.evidence_id,row.version];
      } else stamp=[order.updatedAt,order.jobId];
      excerpt=[order.title,order.decisionNote].filter(Boolean).join(" · ")||"已验收工单";
    } else {
      const {collaborationAction}=await import("./collaboration.mjs");
      const r=await collaborationAction(env.service,project,{op:"objective",registration,action:{
        id:ref.goal,revision:ref.revision,...(ref.kind==="reference"?{kind:"trace",reference:ref.id}:{kind:"outputs"})}},env.workOrders);
      if(ref.kind==="reference") {
        if(r.status!=="active") throw Error("原引用已失效");
        location=r.alias+" · "+r.locator;
        excerpt=r.claim+" · 限制 "+r.limit;
        stamp=[r.version,r.reference,r.expires];
        if(r.experiment) experiment={name:r.experiment,version:r.experimentVersion,value:r.value};
      } else {
        const delivery=Object.values(r.deliveries).find(d=>d.delivery===ref.id);
        if(!delivery) throw Error("原交付已失效");
        stamp=delivery;
        excerpt="已登记 Git 交付 · "+delivery.commit;
      }
    }
  }
  await ctx.recheck();
  const version=digest([registration,grant,ref,stamp]);
  // No source excerpt in the profile database.
  return {proof:{ref,version,group,experiment:experiment&&digest([experiment.name,experiment.version]),
      value:experiment?.value?digest(experiment.value):undefined},
    view:{location,at,excerpt:redactText(excerpt,{projectRoot:ctx.root,extraSecrets:env.service.getSecrets?.()||[],maxChars:800}),
      version,experiment}};
}
