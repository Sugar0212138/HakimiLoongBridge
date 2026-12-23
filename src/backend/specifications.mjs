import { z } from "zod";
import { digest, keySchema, denied, within } from "./harness-profile.mjs";
import { PlanSchema, editLedger, planView, readLedger, validatePlan } from "./harness-budget.mjs";
import { projectImpact } from "./project-impact.mjs";
import { ArtifactBundle,importOpenSpec,exportOpenSpec } from "./openspec.mjs";
import { now } from "./storage.mjs";

const text=z.string().trim().min(1).max(600);
const statements=z.array(text).max(24);
const revision=z.number().int().nonnegative();
const spec=z.object({
  id:keySchema,caller:z.string().trim().min(1).max(120),goal:text,requirements:statements.min(1),
  nonGoals:statements,decisions:statements,
  interfaces:z.array(z.object({target:text,contract:text}).strict()).max(12),
  changes:PlanSchema.shape.steps,source:ArtifactBundle.optional(),
}).strict();
const candidate={spec,expected:revision};
const read={id:keySchema,revision:revision.optional()};
export const SpecCommand=z.discriminatedUnion("action",[
  z.object({action:z.literal("preview"),...candidate}).strict(),
  z.object({action:z.literal("approve"),...candidate,confirm:z.string()}).strict(),
  z.object({action:z.literal("get"),...read}).strict(),
  z.object({action:z.literal("archive"),id:keySchema,expected:revision}).strict(),
  z.object({action:z.literal("import"),source:ArtifactBundle}).strict(),
  z.object({action:z.literal("export"),...read}).strict(),
]);

const locate=(data,id,revision)=>data.plans.findLast(e=>e.spec?.id===id && (revision===undefined || e.revision===revision));
function show(entry) {
  if (!entry) throw Error("未找到该规格修订");
  const plan=planView(entry);
  const groups=new Set(plan.steps.map(s=>s.milestone || "未分组"));
  const milestones=[...groups].map(name=>{
    const steps=plan.steps.filter(s=>(s.milestone||"未分组")===name);
    return {name,changes:steps.map(s=>s.id),status:steps.every(s=>s.status==="accepted")?"accepted":
      steps.some(s=>s.ready)?"ready":steps.some(s=>["running","reviewing"].includes(s.status))?"active":"blocked"};
  });
  return {spec:entry.spec,revision:entry.revision,approved:entry.createdAt,confirm:entry.confirm,plan,
    milestones,diff:entry.diff,archived:entry.archived,replaced:entry.replaced};
}

function prepare(ctx,data,a) {
  const input=a.spec,previous=locate(data,input.id);
  if((previous?.revision??0)!==a.expected) throw Error("规格修订已变化，请重新预览");
  if (!ctx.policy.callers.includes(input.caller) || (previous && previous.owner!==input.caller)) throw denied();
  if (new Set(input.interfaces.map(d=>d.target)).size!==input.interfaces.length) throw Error("接口目标冲突");
  const source=input.source && importOpenSpec(input.source);
  if(source && source.requirements.some(r=>!input.requirements.includes(r.body)))
    throw Error("原始制品和需求冲突，请保留导入的要求原文");
  const next=a.expected+1;
  const id="spec-"+digest([ctx.folder,input.id,next,input]).slice(0,32);
  const plan=validatePlan({id,goal:input.goal,steps:input.changes},ctx.policy);
  if(plan.steps.some(s=>s.owner==="codex" && (!s.scope_files.length || s.scope_files.some(p=>!within(ctx.policy.write,p)))))
    throw denied("变更超出本机可写授权");
  const diff=[];
  for(const field of ["goal","requirements","nonGoals","decisions","interfaces","changes","source"]) {
    const before=previous?.spec[field] ?? null,after=input[field] ?? null;
    if(digest(before)!==digest(after)) diff.push({field,before:field==="source"?digest(before):before,after:field==="source"?digest(after):after});
  }
  if(!diff.length) throw Error("规格没有变化");
  const confirm=digest([ctx.revision,input,next,previous?.confirm]);
  return {plan,diff,revision:next,confirm};
}

export async function specification(ctx,a) {
  if(!ctx.local) throw denied();
  if(a.action==="import") return importOpenSpec(a.source);
  const data=await readLedger(ctx);
  if(a.action==="get" || a.action==="export") {
    const current=show(locate(data,a.id,a.revision));
    if(a.action==="get") return current;
    if(!current.spec.source) throw Error("该修订未关联 OpenSpec 原始制品");
    return exportOpenSpec(importOpenSpec(current.spec.source));
  }
  await ctx.recheck();
  if (a.action==="preview") {
    const preview=prepare(ctx,data,a),impacts=[];
    const previous=locate(data,a.spec.id);
    const diffs=preview.diff.find(d=>d.field==="interfaces");
    if(previous && diffs && ctx.policy.codeIndex) {
      const changed=new Set([...diffs.before,...diffs.after].map(d=>d.target));
      for(const target of changed) {
        if(diffs.before.find(d=>d.target===target)?.contract===diffs.after.find(d=>d.target===target)?.contract) continue;
        impacts.push({target,...await projectImpact(ctx,{target})});
      }
    }
    return {...preview,impacts,index_enabled:!!ctx.policy.codeIndex,prior:previous && show(previous).plan};
  }
  return editLedger(ctx,async ledger=>{
    await ctx.recheck();
    if(a.action==="archive") {
      const previous=locate(ledger,a.id);
      if(!previous || previous.revision!==a.expected) throw Error("规格版本已变化");
      if(previous.steps.some(s=>s.status!=="accepted")) throw Error("仍有未验收变更，无法归档");
      previous.archived??=now();
      return show(previous);
    }
    const entry=prepare(ctx,ledger,a);
    if (a.confirm!==entry.confirm) throw Error("请确认本次规格预览与授权范围");
    if (ledger.plans.some(p=>p.owner===a.spec.caller && p.plan.id===entry.plan.id)) throw Error("计划标识冲突");
    const old=locate(ledger,a.spec.id);
    if(old && old.steps.some(s=>["running","reviewing"].includes(s.status))) throw Error("请先处理在途工单");
    if(old) old.replaced=entry.plan.id;
    const approved={...entry,owner:a.spec.caller,spec:a.spec,createdAt:now(),steps:entry.plan.steps.map(s=>({id:s.id,status:"pending"}))};
    ledger.plans.push(approved);
    return show(approved);
  });
}
