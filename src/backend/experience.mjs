import path from "node:path";
import { z } from "zod";
import { atomicJSON,now,readJSON,withLock } from "./storage.mjs";
import { keySchema,digest,denied } from "./harness-profile.mjs";
import { resolveChange,loadEvidence,isCurrentEvidence } from "./harness-evidence.mjs";
import { approvedContext } from "./harness-changes.mjs";
import { experienceSkill } from "./harness-skills.mjs";
import { VariantPair,compareVariants } from "./harness-evaluation.mjs";

const label=z.string().trim().min(1).max(120);
const conditions=z.object({input:label,environment:label,budget:label}).catchall(label);
const scope={taskType:keySchema,conditions};
const version={id:keySchema,revision:z.number().int().positive()};
export const ExperienceCommand=z.discriminatedUnion("action",[
  z.object({action:z.literal("propose"),id:keySchema,expected:z.number().int().nonnegative(),
    kind:z.enum(["skill","workflow","ranking","failure"]),method:z.string().trim().min(1).max(2000),
    ...scope,job_id:keySchema,evidence_id:keySchema}).strict(),
  z.object({action:z.literal("approve"),...version,confirm:z.string()}).strict(),
  z.object({action:z.literal("rollback"),...version}).strict(),
  z.object({action:z.literal("revoke"),...version}).strict(),
  z.object({action:z.literal("history"),id:keySchema}).strict(),
  z.object({action:z.literal("recommend"),...scope}).strict(),
  z.object({action:z.literal("evaluate"),id:keySchema,pair:VariantPair}).strict(),
  z.object({action:z.literal("report"),id:keySchema}).strict(),
]);

async function facts(ctx,a) {
  const task=(await ctx.service.store.jobs()).find(j=>j.jobId===a.job_id);
  if (!task?.changeRequest || task.projectId!==ctx.project.id || task.changeRequest.revision!==ctx.revision)
    throw denied("原验收证据不在当前项目授权范围内");
  const asCaller={...ctx,principal:{id:task.changeRequest.callerId}};
  const {order,job}=await resolveChange(asCaller,a.job_id);
  await approvedContext(ctx.service,order);
  const row=await loadEvidence(ctx,job);
  const negative=a.kind==="failure";
  if(row?.evidence_id!==a.evidence_id || !await isCurrentEvidence(ctx,job,order,row) ||
    (negative ? row.status!=="failed" || row.category!=="code" || order.status!=="reviewing" :
      order.status!=="approved" || row.status!=="passed" || row.review?.source!=="human")) throw denied("需要当前验收或可核实的独立失败证据");
  const counterexamples=[];
  let current=order.changeRequest;
  function add(failed) {
    if (failed?.status==="failed" && failed.category==="code") {
      counterexamples.push({job_id:failed.job_id,evidence_id:failed.evidence_id,version:failed.version,
        failure_key:failed.failure_key,cases:failed.checks.flatMap(c=>c.failures||[]).slice(0,12)});
    }
  }
  if(negative) add(row);
  for(let depth=0;current.parentJobId && depth<10;depth++){
    const previous=await resolveChange(asCaller,current.parentJobId);
    const parent=previous.order.changeRequest;
    if(parent.revision!==ctx.revision || digest(parent.definitions)!==digest(current.definitions)) break;
    add(await loadEvidence(ctx,previous.job,current.evidenceId));
    current=parent;
  }
  return {registration:digest(ctx.folder),work_order_id:order.id,version:row.version,round:row.round,counterexamples,
    requirements:order.changeRequest.requirements?.map(r=>r.revision_id) || []};
}

async function valid(ctx,r) {
  if(!r) return false;
  try {return r.source_hash===digest(await facts(ctx,r));} catch {return false;}
}

async function recommend(ctx,data,input) {
  const response={skills:[],workflows:[],ranking:[],failures:[],excluded:[]};
  for(const series of data.series) {
    const r=series.versions.find(r=>r.revision===series.active);
    if(!r || r.taskType!==input.taskType || !await valid(ctx,r)) continue;
    const keys=new Set([...Object.keys(r.conditions),...Object.keys(input.conditions)]);
    const differences=[...keys].filter(k=>r.conditions[k]!==input.conditions[k]);
    if (differences.length) {response.excluded.push({id:r.id,differences});continue;}
    response.failures.push(...r.counterexamples);
    if(r.kind==="skill") response.skills.push(experienceSkill(r));
    else if (r.kind==="failure") response.failures.push({job_id:r.job_id,evidence_id:r.evidence_id,method:r.method});
    else if(r.kind==="workflow" || r.kind==="ranking") response[r.kind==="workflow"?"workflows":"ranking"].push(r);
  }
  return response;
}

export async function experience(ctx,a) {
  if(!ctx.local || !ctx.policy.experience) throw denied("本机未启用经验建议");
  await ctx.recheck();
  const file=path.join(ctx.folder,"experience.json");
  return withLock(file,async()=>{
    const data=await readJSON(file,{series:[],reports:[]});
    if(a.action==="recommend") {
      const result=await recommend(ctx,data,a);
      await ctx.recheck();
      return result;
    }
    if(a.action==="evaluate" || a.action==="report") {
      const previous=data.reports.find(r=>r.id===a.id);
      if(a.action==="report") {
        if(!previous) throw Error("评测不存在");
        return previous;
      }
      const report={id:a.id,...compareVariants(a.pair)};
      if(previous && digest(previous)!==digest(report)) throw Error("评测标识冲突");
      if(!previous) data.reports.push(report);
      await atomicJSON(file,data);
      return report;
    }
    let item=data.series.find(r=>r.id===a.id);
    if(!item && a.action==="propose") {
      item={id:a.id,versions:[],events:[]};
      data.series.push(item);
    }
    if(!item) throw Error("未找到本项目经验");
    if(a.action==="history") return item;
    let result;
    if(a.action==="propose") {
      if(item.versions.length!==a.expected) throw Error("候选修订已变化");
      const source=await facts(ctx,a);
      const {expected,action,...contents}=a;
      result={...contents,...source,revision:a.expected+1,source_hash:digest(source)};
      result.hash=digest(result);
      item.versions.push(result);
    } else {
      const selected=item.versions.find(r=>r.revision===a.revision);
      if(a.action==="approve") {
        if(!selected || selected.hash!==a.confirm || !await valid(ctx,selected)) throw Error("候选或验收来源已失效");
        if(item.active!==selected.revision) {item.previous=item.active;item.active=selected.revision;}
      } else {
        if(item.active!==a.revision) throw Error("生效修订已变化");
        if(a.action==="rollback") {
          const previous=item.versions.find(r=>r.revision===item.previous);
          if(!await valid(ctx,previous)) throw Error("原批准版本不可用");
          item.active=item.previous;
        } else delete item.active;
        delete item.previous;
      }
      result={id:item.id,active:item.active??null};
    }
    item.events.push({action:a.action,at:now(),revision:a.revision??result.revision,active:item.active??null});
    await ctx.recheck();
    await atomicJSON(file,data);
    return result;
  });
}
