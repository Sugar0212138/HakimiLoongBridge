import path from "node:path";
import { z } from "zod";
import { atomicJSON, now, readJSON, withLock } from "./storage.mjs";
import { denied, digest, keySchema, workspaceLedger } from "./harness-profile.mjs";
import { taskSummaries } from "./task-context.mjs";
import { searchMemory, rawMeasurement } from "./project-memory.mjs";
import { walk } from "./project-reader.mjs";
import { loadEvidence } from "./harness-evidence.mjs";
import { skillRegistry } from "./harness-skills.mjs";
import { templates } from "./workflow-library.mjs";

const line=z.string().trim().min(1).max(180).regex(/^[^\r\n]+$/);
const purpose=z.enum(["research","writing"]);
const scope={task:keySchema,purpose};
const share={target:z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/),...scope,experiment:keySchema,
  label:line,expires:z.number().int().positive().max(8640000000000000)};
const citation={...scope,grant:keySchema,request_id:keySchema,locator:line,claim:line};
const confirm=z.string().regex(/^[a-f0-9]{64}$/);
export const WorkspaceCommand=z.discriminatedUnion("action",[
  z.object({action:z.literal("browse"),task:keySchema.optional(),purpose:purpose.optional(),query:line.optional()}).strict(),
  z.object({action:z.literal("proof"),experiment:keySchema}).strict(),
  z.object({action:z.literal("offer"),...share}).strict(),
  z.object({action:z.literal("grant"),...share,confirm}).strict(),
  z.object({action:z.literal("revoke"),grant:keySchema}).strict(),
  z.object({action:z.literal("preview"),...citation}).strict(),
  z.object({action:z.literal("deliver"),...citation,confirm}).strict(),
  z.object({action:z.literal("trace"),...scope,request_id:keySchema}).strict()
]);
const notice="撤销或过期会阻止后续引用。已经送达的外部历史无法撤回。";
const registration=ctx=>path.basename(ctx.folder);
const enabled=ctx=>!!(ctx.policy.enabled && ctx.policy.workspace);
const match=(a,b)=>a.task===b.task && a.purpose===b.purpose;
const unavailable=()=>denied("共享不可用或来源已变化，请重新核对授权、任务和有效期");

async function permission(ctx) {
  if (!enabled(ctx)) throw unavailable();
  const epoch=await readJSON(path.join(ctx.folder,"workspace-epoch.json"),null);
  if (!epoch) throw unavailable();
  return digest([registration(ctx),ctx.revision,epoch]);
}
export {permission as workspacePermission};

// Never pass the local memory entry, source text, paths, raw samples or review
// notes to the recipient. Reconstruct the numerical summary on every use.
async function measurement(ctx,id) {
  const [record]=await searchMemory(ctx,{id,local:true,kind:"experiment",limit:1});
  const ex=record?.experiment;
  if (!record?.usable || !ex?.protocol) throw denied("请在来源项目确认实验并核实原始测量");
  const data=await rawMeasurement(ctx,ex.evidence,id,ex.protocol.raw_hash);
  const origin=data?.origin;
  if (!origin || data.experiment_hash!==digest(ex) || digest(record.refs)!==digest(data.files)) throw unavailable();
  const job=(await ctx.service.store.jobs()).find(j=>j.jobId===origin.job_id && j.projectId===ctx.project.id &&
    j.cwd===ctx.root && j.changeRequest?.revision===ctx.revision);
  const accepted=job && await loadEvidence(ctx,job);
  if (!accepted || accepted.status!=="passed" || accepted.review?.source!=="human" || accepted.version!==data.version ||
      accepted.evidence_id!==origin.evidence_id || accepted.work_order_id!==origin.work_order_id ||
      accepted.round!==origin.round || digest(job.changeRequest.requirements || [])!==digest(origin.requirements)) throw unavailable();
  const payload={experiment:id,revision:record.revision,code_version:ex.code_version,input_version:ex.input_version,
    workspace_version:data.version,raw_hash:data.hash,mode:ex.protocol.mode,outcome:ex.outcome,
    metrics:ex.metrics.map(({name,value,unit})=>({name,value,unit})),
    origin:{job_id:origin.job_id,round:origin.round,evidence_id:origin.evidence_id,work_order_id:origin.work_order_id,
      requirements:origin.requirements.map(({requirement_id,revision_id})=>({requirement_id,revision_id}))}};
  return {payload,data,accepted};
}

async function proposal(source,target,a) {
  if (source.folder===target.folder) throw unavailable();
  const sourceScope=await permission(source),targetScope=await permission(target);
  const task=(await taskSummaries(target)).find(t=>t.id===a.task && t.purpose===a.purpose);
  if (!task) throw unavailable();
  const {payload}=await measurement(source,a.experiment);
  const grant={source:source.project.id,from:registration(source),sourceScope,
    target:target.project.id,to:registration(target),targetScope,task:a.task,purpose:a.purpose,taskRevision:task.revision,
    experiment:a.experiment,label:a.label,expires:a.expires,version:digest(payload)};
  return {grant,payload,id:digest(grant)};
}

async function localCatalog(ctx,query) {
  const includes=value=>!query || JSON.stringify(value).toLowerCase().includes(query.toLowerCase());
  const [tasks,notes,skills,settings]=await Promise.all([taskSummaries(ctx),
    searchMemory(ctx,{local:true,query,limit:40}),skillRegistry(),ctx.service.store.settings()]);
  const files=[],state={entries:0,exhausted:false};
  if (ctx.policy.enabled) for await (const file of walk(ctx,".","*",state)) {
    if (!/\.(?:pdf|bib|tex|md)$/i.test(file.rel) || !includes(file.rel)) continue;
    if (files.length===40) {state.exhausted=true;break;}
    files.push({path:file.rel,version:file.version});
  }
  const team=ctx.policy.team;
  return {project:ctx.project.id,enabled:enabled(ctx),tasks:tasks.filter(includes),
    knowledge:notes.map(({id,title,kind,revision,validity,confirmed,claim})=>({id,title,kind,revision,validity,confirmed,claim})),
    documents:files,documents_truncated:state.exhausted,
    skills:skills.map(({id,title,available,optIn})=>({id,title,enabled:available && !ctx.policy.disabledSkills?.includes(id) &&
      (!optIn || ctx.policy.skills.includes(id))})).filter(includes),
    workflows:templates.map(({id,title,category,purpose})=>({id,title,category,purpose})).filter(includes),
    roles:team?.roles || {},models:[...new Set([settings.model,settings.overseerModel,ctx.policy.review?.model,
      ...(team?.models.map(m=>m.id) || [])].filter(Boolean))].filter(includes),
    projects:[ctx.project.id],shared:[],issued:[],references:[],notice};
}

// Only the local desktop and harness CLI call this entry point. The ledger
// serializes revocation and delivery across independent CLI processes.
export async function workspaceAction(ctx,a,resolve) {
  if (!ctx.local) throw denied();
  const fresh=id=>resolve(ctx.service,id).catch(()=>{throw unavailable();});
  if (a.action==="proof") {
    if (!ctx.policy.enabled) throw unavailable();
    const {data,accepted}=await measurement(ctx,a.experiment);
    if ((await fresh(ctx.project.id)).revision!==ctx.revision) throw unavailable();
    return {...data,acceptance:accepted};
  }
  const view=a.action==="browse" && await localCatalog(ctx,a.query);
  if (view && !enabled(ctx)) return view;
  const file=workspaceLedger(ctx.service.dir);
  return withLock(file,async()=>{
    const db=await readJSON(file,{grants:[],references:[]});
    // Once an expiry has been observed, a wall-clock correction must
    // not reopen a citation or allow the old offer to be replayed.
    const snapshot=Date.now();
    const elapsed=db.grants.filter(g=>!g.expired && g.expires<=snapshot);
    if (elapsed.length) {
      for (const g of elapsed) g.expired=snapshot;
      await atomicJSON(file,db);
    }
    const self=await fresh(ctx.project.id);
    if (self.folder!==ctx.folder || self.revision!==ctx.revision) throw unavailable();
    const own=registration(self);
    if (a.action==="revoke") {
      const row=db.grants.find(g=>g.from===own && g.id===a.grant);
      if (!row) throw unavailable();
      row.revoked ||= now();
      await atomicJSON(file,db);
      return {id:row.id,revoked:row.revoked,notice};
    }
    if (!enabled(self)) throw unavailable();
    async function verify(g) {
      if (g.revoked) return {status:"revoked"};
      if (g.expired || Date.now()>=g.expires) return {status:"expired"};
      try {
        const source=await fresh(g.source),target=await fresh(g.target);
        if (await permission(source)!==g.sourceScope || await permission(target)!==g.targetScope) return {status:"revoked"};
        const current=await proposal(source,target,g);
        if (current.id===g.id) return {status:"active",payload:current.payload};
      } catch { /* No peer details in a stale receipt or error. */ }
      return {status:"review"};
    }
    if (view) {
      for (const g of db.grants) {
        if (g.from===own) {
          const {status}=await verify(g);
          view.issued.push({id:g.id,target:g.target,task:g.task,purpose:g.purpose,experiment:g.experiment,
            expires:g.expires,version:g.version,created:g.created,revoked:g.revoked,status});
        }
        if (g.to!==own || !match(a,g)) continue;
        const {status,payload}=await verify(g);
        if (status==="active" && (!a.query || [g.source,g.label,g.experiment].some(v=>v.toLowerCase().includes(a.query.toLowerCase())))) {
          view.shared.push({id:g.id,source:g.source,label:g.label,expires:g.expires,version:g.version,payload});
        }
        for (const r of db.references.filter(r=>r.grant===g.id && r.to===own)) {
          view.references.push({request_id:r.request_id,status,...(status==="active" && {locator:r.locator,claim:r.claim,grant:g.id})});
        }
      }
      const cutoff=Date.now();
      const expired=new Set(view.shared.filter(g=>g.expires<=cutoff).map(g=>g.id));
      view.shared=view.shared.filter(g=>!expired.has(g.id));
      view.references=view.references.map(r=>expired.has(r.grant)?{request_id:r.request_id,status:"expired"}:r);
      view.projects=[...new Set([ctx.project.id,...view.shared.map(g=>g.source)])];
      return view;
    }
    if (a.action==="offer" || a.action==="grant") {
      const {id,grant,payload}=await proposal(self,await fresh(a.target),a);
      const prior=db.grants.find(g=>g.id===id);
      if (prior?.revoked || prior?.expired || a.expires<=Date.now()) throw unavailable();
      if (a.action==="offer") return {source:self.project.id,target:a.target,task:a.task,purpose:a.purpose,
        label:a.label,expires:a.expires,payload,confirm:id,notice};
      if (a.confirm!==id) throw denied("预览不匹配，请重新确认");
      if (!prior) {
        db.grants.push({...grant,id,created:now()});
        await atomicJSON(file,db);
      }
      return {id,version:grant.version,expires:grant.expires,notice};
    }
    const prior=db.references.find(r=>r.to===own && r.request_id===a.request_id);
    const trace=a.action==="trace";
    if (trace && (!prior || !match(a,prior))) throw unavailable();
    const grant=db.grants.find(g=>g.to===own && g.id===(trace?prior.grant:a.grant) && match(g,a));
    if (!grant) throw unavailable();
    const {status,payload}=await verify(grant);
    if (status!=="active" || grant.expires<=Date.now()) throw unavailable();
    const reference={grant:grant.id,version:grant.version,task:a.task,purpose:a.purpose,request_id:a.request_id,
      locator:trace?prior.locator:a.locator,claim:trace?prior.claim:a.claim};
    const token=digest([own,reference]);
    if (prior && token!==prior.token) throw denied("引用编号已用于其他内容");
    const result={reference,source:grant.source,label:grant.label,payload,expires:grant.expires,notice};
    if (a.action==="preview") return {...result,confirm:token};
    if (!trace && a.confirm!==token) throw denied("预览不匹配，请重新确认");
    const delivered=prior?.delivered || now();
    if (!prior) {
      db.references.push({...reference,token,to:own,delivered});
      await atomicJSON(file,db);
    }
    return {...result,delivered};
  });
}
