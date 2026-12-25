import { z } from "zod";
import { digest, keySchema, configureHarness, readPolicy, projectScope } from "./harness-profile.mjs";
import { budgetView, readLedger, resetBudget, planView, updateStep, settleOperation } from "./harness-budget.mjs";
import { saveMemory, deleteMemory, compareExperiments, searchMemory, MemoryInputSchema } from "./project-memory.mjs";
import { evidenceView, reconcileVerification, reconcilePlanDecision,reviewFailure } from "./harness-evidence.mjs";
import { WorkOrderStore } from "./work-orders.mjs";
import { WebAuthStore } from "./web-auth.mjs";
import { selectedSkills, skillNames, skillRegistry } from "./harness-skills.mjs";
import { externalCatalog,reviewExternal } from "./skill-index.mjs";
import { LongTaskPolicySchema } from "../shared/schemas.mjs";
import { DaemonClient } from "./job-daemon.mjs";
import { workspaceAction, WorkspaceCommand } from "./workspace.mjs";
import { experience,ExperienceCommand } from "./experience.mjs";
import { specification, SpecCommand } from "./specifications.mjs";
import { optimize, Study } from "./research.mjs";
import { projectImpact, impactFields } from "./project-impact.mjs";
import { JobService } from "./job-service.mjs";

const caller=z.string().min(1).max(120), revision=z.number().int().positive();
const fields = z.object({
  enabled:z.boolean(),callers:z.array(caller),read:z.array(z.string()),write:z.array(z.string()),
  workspace:z.boolean().optional(),shareRelay:z.boolean(),shareMemory:z.boolean(),saveFailures:z.boolean().optional(),
  skills:z.array(z.enum(skillNames)),disabledSkills:z.array(z.enum(skillNames)).optional(),budget:z.record(z.unknown()).optional(),
}).strict();
const sha=z.string().regex(/^[0-9a-f]{64}$/);
const skillRef={id:keySchema,hash:sha,scope:sha};
export const AdminActionSchema=z.discriminatedUnion("op",[
  z.object({op:z.literal("skill_catalog")}).strict(),
  z.object({op:z.literal("skill_preview"),...skillRef}).strict(),
  z.object({op:z.literal("skill_access"),...skillRef,enabled:z.boolean()}).strict(),
  z.object({op:z.literal("status")}),
  z.object({op:z.literal("goal_control"),id:keySchema,action:z.enum(["status","pause","resume","takeover","rollback","cancel"])}).strict(),
  z.object({op:z.literal("workspace"),request:WorkspaceCommand}).strict(),
  z.object({op:z.literal("experience"),request:ExperienceCommand}).strict(),
  z.object({op:z.literal("spec"),request:SpecCommand}).strict(),
  z.object({op:z.literal("optimize"),plan:Study}).strict(),
  z.object({op:z.literal("impact"),...impactFields,rebuild:z.boolean().optional()}).strict(),
  z.object({op:z.literal("policy"),expected:z.string(),policy:fields}),
  z.object({op:z.literal("timing"),target:z.enum(["project","agy"]),policy:LongTaskPolicySchema.nullable()}),
  z.object({op:z.literal("evidence"),job:keySchema,round:z.number().int().min(0),caller}),
  z.object({op:z.literal("memory"),query:z.string().max(200).optional(),version:z.string().max(128).optional()}),
  z.object({op:z.literal("save"),item:MemoryInputSchema,id:keySchema.optional(),expected:revision.optional()}),
  z.object({op:z.literal("delete"),id:keySchema,expected:revision}),
  z.object({op:z.literal("compare"),left_id:keySchema,right_id:keySchema}),
  z.object({op:z.literal("failure_review"),id:keySchema,expected:revision}).strict(),
  z.object({op:z.literal("ray_review"),keep:z.number().finite().positive(),omit:z.number().finite().nonnegative(),
    samePaths:z.boolean(),incoherent:z.boolean(),left_id:keySchema.optional(),right_id:keySchema.optional(),
    literature_job:keySchema.optional()}).strict(),
  z.object({op:z.literal("step"),caller,planId:keySchema,stepId:keySchema,note:z.string().trim().min(1).max(400)}),
  z.object({op:z.literal("reset_budget"),since:z.string()}),
  z.object({op:z.literal("stop"),job:keySchema,startedAt:z.string()}),
  z.object({op:z.literal("guidance"),query:z.string().max(400)}),
]);
export async function localContext(service,id,owner) {
  const {project,cwd:root}=await service.projects.resolve(id);
  const policy=await readPolicy(service.dir,project);
  return {service,project,root,policy,...await projectScope(service,project,policy),principal:{id:owner || "local"},local:true};
}

// Only explicit local inspection/reset reconciles accounting. A snapshot or
// tool poll must not scan evidence, replay work or consume another allowance.
async function reconcileUsage(ctx) {
  const data=await readLedger(ctx);
  const pending=Object.values(data.operations).filter(op=>!op.finishedAt);
  const steps=new Set(data.plans.flatMap(p=>p.steps.filter(s=>s.orderId && !["accepted","cancelled"].includes(s.status))
    .map(s=>s.orderId)));
  if (!pending.length && !steps.size) return data;
  const {service,project}=ctx;
  const [remote,local,orders]=await Promise.all([pending.length ? service.readJobs() : [],service.store.jobs(),
    steps.size ? new WorkOrderStore(service.dir).list() : []]);
  const changes=new Map(local.filter(j=>j.changeRequest && j.projectId===project.id && j.cwd===ctx.root).map(j=>[j.jobId,j]));
  for (const op of pending) {
    if (op.kind==="job") {
      const stored=remote.find(j=>j.jobId===op.id && j.projectId===project.id && j.harnessBudget &&
        (!j.budgetRegistration || ctx.folder.endsWith(j.budgetRegistration)));
      if (stored) {
        await service.settleBudget(stored);
        continue;
      }
      const job=changes.get(op.id);
      if (!job?.finishedAt || job.status==="running" || await service.workspaceLocks.findConflict(ctx.root)) continue;
      const turn=job.turns?.find(t=>t.round===job.whipCount);
      await settleOperation(ctx,"job",op.id,{finishedAt:job.finishedAt,tokens:turn?.tokenUsage?.totalTokens,
        uncertainEnd:!!job.indeterminateMutation || job.cancelConfirmed===false || !!job.needsHumanAction});
    } else if (op.kind==="verification") {
      const job=changes.get(op.jobId);
      if (job && op.round===job.whipCount && op.ownerPid && service.isExited(op.ownerPid))
        await reconcileVerification(ctx,job,op);
    } else if (op.kind==="review" && op.ownerPid && service.isExited(op.ownerPid)) {
      await settleOperation(ctx,op.kind,op.id,{uncertainEnd:true});
    }
  }
  for (const order of orders) {
    if (steps.has(order.id)) await reconcilePlanDecision(ctx,order,changes.get(order.jobId));
  }
  return readLedger(ctx);
}

export async function adminAction(service,id,input) {
  const a=AdminActionSchema.parse(input);
  const ctx=await localContext(service,id,a.caller);
  const {project,policy}=ctx;
  switch (a.op) {
    case "goal_control": {
      const {manageGoal}=await import("./autonomy.mjs");
      return manageGoal(service,id,{id:a.id,action:a.action});
    }
    case "workspace":return workspaceAction(ctx,a.request,localContext);
    case "experience":
    case "failure_review":
    case "ray_review":
    case "spec":
    case "optimize":
    case "impact": {
      const guarded={...ctx,recheck:async()=>{
        const fresh=await localContext(service,id);
        if(!fresh.policy.enabled || fresh.revision!==ctx.revision) throw Error("项目授权已变化，请重新查询");
      }};
      if(a.op==="failure_review") {
        await guarded.recheck();
        return reviewFailure(guarded,a.id,a.expected);
      }
      if(a.op==="ray_review") {
        const {reviewRayStudy}=await import("./ray-review.mjs");
        return reviewRayStudy(guarded,a);
      }
      if(a.op==="experience") return experience(guarded,a.request);
      if(a.op==="spec") return specification(guarded,a.request);
      return a.op==="impact"?projectImpact(guarded,a):optimize(guarded,a.plan);
    }
    case "timing":
      if (a.target==="project") await service.projects.setLongTask(id,a.policy);
      else await service.projects.setNextAgyTask(id,a.policy);
      break;
    case "policy":
      await configureHarness(service.dir,id,a.policy,a.expected);
      break;
    case "save":
      return saveMemory(ctx,a.item,{id:a.id,expected:a.expected});
    case "delete": return deleteMemory(ctx,a.id,a.expected);
    case "memory": return {records:await searchMemory(ctx,{local:true,...a,limit:40})};
    case "compare": return compareExperiments(ctx,{...a,local:true});
    case "step": return updateStep(ctx,{...a,decision:"accepted"});
    case "evidence": return evidenceView(ctx,a.job,a.round,{includeDiff:true,includeLog:true});
    case "skill_catalog": return externalCatalog(ctx,skillNames);
    case "skill_preview":
    case "skill_access": return reviewExternal(ctx,skillNames,a);
    case "guidance": return selectedSkills(a.query,policy.skills,policy.disabledSkills,{ctx,external:true});
    case "reset_budget": await reconcileUsage(ctx);await resetBudget(ctx,a.since);break;
    case "stop": {
      const job=await service.getJob(a.job);
      if (job?.projectId!==id || job.status!=="running" || !job.longTask?.startedAt ||
         job.longTask.startedAt!==a.startedAt) throw Error("原任务状态已改变，请刷新核对");
      const client=await DaemonClient.connect(service.dir);
      if (!client) throw Error("任务服务未连接，请核对原执行实例");
      const result=await client.cancelJob({jobId:a.job,isLocalAdmin:true,reason:"用户在本机中止长任务"});
      return {status:result.job?.status,confirmed:result.cancelConfirmed===true};
    }
  }
  if (a.op!=="status") return adminAction(service,id,{op:"status"});
  const {callers}=await new WebAuthStore(service.dir).projectAccess(project);
  const data=await reconcileUsage(ctx);
  return {
    project:id,root:ctx.root,policyVersion:digest(policy),timing:project.longTask || null,nextAgy:project.nextAgyLongTask || null,
    authorizedCallers:[...callers],writable:project.allowedSandboxes.includes("workspace-write"),
    skillRegistry:await skillRegistry(),
    policy,
    budget:budgetView(ctx,data),tools:data.tools,plans:data.plans.map(p=>({owner:p.owner,...planView(p)})),
  };
}
export function localAdmin(dir) {
  const service=new JobService(dir,{autoStart:false});
  return (id,input)=>adminAction(service,id,input);
}
