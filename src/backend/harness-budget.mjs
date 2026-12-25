import path from "node:path";
import { z } from "zod";
import { atomicJSON, now, readJSON, withLock } from "./storage.mjs";
import { digest, keySchema, pathSchema, relativePath, within } from "./harness-profile.mjs";

const short = z.string().trim().min(1).max(600);
export const PlanSchema = z.object({
  id:keySchema, goal:short,
  steps:z.array(z.object({
    id:keySchema, goal:short, milestone:short.optional(),owner:z.enum(["codex","controller","human"]).default("codex"),
    depends_on:z.array(keySchema).max(24).default([]),
    scope_files:z.array(pathSchema).max(40).default([]),
    completion:z.array(short).min(1).max(20),
  }).strict()).min(1).max(24),
}).strict();
export function validatePlan(input,policy) {
  const plan = PlanSchema.parse(input);
  const map = new Map(plan.steps.map(s=>[s.id,s]));
  if (map.size !== plan.steps.length) throw Error("子任务 ID 不能重复");
  const done = new Set(), visiting = new Set();
  function visit(id) {
    if (done.has(id)) return;
    if (visiting.has(id)) throw Error("计划存在循环依赖");
    if (!map.has(id)) throw Error("依赖项不存在");
    visiting.add(id);
    const step = map.get(id);
    step.scope_files = step.scope_files.map(v => relativePath(v));
    if (step.scope_files.some(v => !within(policy.read,v))) throw Error("子任务超出项目授权范围");
    step.depends_on.forEach(visit);
    visiting.delete(id);
    done.add(id);
  }
  plan.steps.forEach(step => visit(step.id));
  return plan;
}

const ledgerFile = ctx => path.join(ctx.folder,"budget.json");
function empty() {
  return {since:now(),jobs:0,reworks:0,reviews:0,verifications:0,toolCalls:0,bytes:0,
    executionMs:0,tokens:0,unknownTokens:0,operations:{},tools:{},plans:[]};
}
export async function readLedger(ctx) {
  return readJSON(ledgerFile(ctx),empty());
}
export async function editLedger(ctx,fn) {
  const file = ledgerFile(ctx);
  return withLock(file,async () => {
    const data = await readLedger(ctx);
    const result = await fn(data);
    await atomicJSON(file,data);
    return result;
  });
}
export function budgetView(ctx,data,time = Date.now()) {
  const limits = ctx.policy.budget;
  let spent=data.executionMs, waitMs=0;
  for (const op of Object.values(data.operations)) {
    if (op.startedAt && !op.finishedAt && !op.insideVerification) spent+=Math.max(0,time-Date.parse(op.startedAt));
    // Sum time to admission separately for each job. A queue or an approval
    // may outlast the execution budget without using up any of that budget.
    if (op.kind==="job") {
      const end=op.startedAt || op.finishedAt;
      const elapsed=(end?Date.parse(end):time)-Date.parse(op.requestedAt || op.reservedAt);
      if (Number.isFinite(elapsed)) waitMs+=Math.max(0,elapsed);
    }
  }
  const result = {since:data.since,limits,jobs:data.jobs,reworks:data.reworks,reviews:data.reviews,
    verifications:data.verifications,toolCalls:data.toolCalls,toolBytes:data.bytes,executionMs:spent,waitMs,
    measuredTokens:data.tokens,unknownTokenJobs:data.unknownTokens,unknownDurations:data.unknownDurations || 0};
  return result;
}
export function assertBudget(ctx,data,kind,{rework = false,objective = false,heldTokens = 0,heldMs = 0} = {}) {
  const b = budgetView(ctx,data), l = b.limits;
  const stop = name => { throw Object.assign(Error("自动操作预算已用尽或无法核实（"+name+"），请在本机核对。原任务继续接收回执。"),{code:"BUDGET"}); };
  if (b.toolCalls >= l.maxToolCalls) stop("工具调用");
  if (l.maxTokens !== null && (b.unknownTokenJobs || b.measuredTokens >= l.maxTokens)) stop("Token");
  if (l.maxExecutionMinutes !== null && (b.unknownDurations || b.executionMs >= l.maxExecutionMinutes * 60000)) stop("执行时间");
  if (objective) {
    // Called by reserveOperation inside the ledger lock. Count the remaining
    // time estimate only, since budgetView already includes elapsed time.
    let pendingTokens=0,remainingMs=0,slots=0;
    const time=Date.now();
    for(const op of Object.values(data.operations)) {
      if(!op.objective || op.finishedAt) continue;
      slots++;
      pendingTokens+=op.heldTokens??0;
      const elapsed=op.startedAt?Math.max(0,time-Date.parse(op.startedAt)):0;
      remainingMs+=Math.max(0,(op.heldMs??0)-elapsed);
    }
    if(l.maxTokens!==null && b.measuredTokens+pendingTokens+heldTokens>l.maxTokens) stop("Token 预留");
    if(l.maxExecutionMinutes!==null && b.executionMs+remainingMs+heldMs>l.maxExecutionMinutes*60000) stop("执行时间预留");
    if(slots>=(ctx.policy.team?.parallel??1)) stop("项目并发");
  }
  if (kind === "job" && b.jobs >= l.maxJobs) stop("任务");
  if (kind === "job" && rework && b.reworks >= l.maxReworks) stop("返工");
  if (kind === "review" && b.reviews >= l.maxReviews) stop("自动复核");
  if (kind === "verification" && b.verifications >= l.maxVerifications) stop("独立检查");
}
export async function accountTool(ctx, tool, bytes) {
  return editLedger(ctx,data => {
    data.toolCalls++;
    data.bytes += bytes;
    data.tools[tool] = (data.tools[tool] || 0)+1;
  });
}
export async function reserveOperation(ctx,kind,id,attrs = {}) {
  const key = digest([kind,id]);
  return editLedger(ctx,data => {
    if (Object.hasOwn(data.operations,key)) return false;
    assertBudget(ctx,data,kind,attrs);
    if (kind === "job") {data.jobs++;if (attrs.rework) data.reworks++;}
    else if (kind === "review") data.reviews++;
    else if (kind === "verification") data.verifications++;
    else throw Error("未知操作");
    data.operations[key] = {kind,id,reservedAt:now(),ownerPid:process.pid,...attrs};
    return true;
  });
}
export async function startOperation(ctx,kind,id,startedAt=now()) {
  return editLedger(ctx,data => {
    const current = data.operations[digest([kind,id])];
    if (!current || current.finishedAt) throw Error("未找到待执行的预算记录");
    current.startedAt ??= startedAt;
  });
}
// Only for a request durably closed without a job by its original node.
export async function releaseUnstartedObjective(ctx,id,inputHash) {
  return editLedger(ctx,data=>{
    const op=data.operations[digest(["job",id])];
    if(!op) return; // Coordinator may have crashed before reserving at all.
    if(!op.objective || op.inputHash!==inputHash || op.id!==id || op.kind!=="job")
      throw Error("原派单预算记录不符");
    if(op.released) return;
    if(op.finishedAt || data.jobs<1 || op.rework && data.reworks<1) throw Error("原派单预算已结算，需人工核对");
    op.finishedAt=now();
    op.released=true;
    data.jobs--;
    if(op.rework) data.reworks--;
  });
}
export async function settleOperation(ctx,kind,id,{finishedAt=now(),tokens,uncertainEnd=false}={}) {
  return editLedger(ctx,data => {
    const current = data.operations[digest([kind,id])];
    if (!current || current.finishedAt) return;
    current.finishedAt = finishedAt;
    if (current.startedAt) {
      if (uncertainEnd) {
        current.uncertainEnd=true;
        data.unknownDurations=(data.unknownDurations||0)+1;
      } else {
        current.executionMs = Math.max(0,Date.parse(finishedAt)-Date.parse(current.startedAt));
        if (!current.insideVerification) data.executionMs += current.executionMs;
      }
      if (kind === "job" || current.insideVerification) {
        if (Number.isSafeInteger(tokens) && tokens>=0) {
          data.tokens += tokens;
          current.tokens = tokens;
        } else data.unknownTokens++;
      }
    }
  });
}
export async function resetBudget(ctx,expected) {
  return editLedger(ctx,async data=>{
    if ((!expected || expected!==data.since) && data.jobs+data.verifications+data.reviews+data.toolCalls) throw Error("预算窗口已变化，请刷新");
    if (Object.values(data.operations).some(op => !op.finishedAt)) throw Error("仍有操作未结束，请先核对原任务");
    const fresh = empty();
    fresh.plans = data.plans;
    await atomicJSON(path.join(ctx.folder,"archive",digest(data)+".json"),data);
    Object.assign(data,fresh,{unknownDurations:0});
  });
}
export async function savePlan(ctx,input) {
  const plan = validatePlan(input,ctx.policy);
  const owner = ctx.principal.id;
  return editLedger(ctx,data => {
    const current = data.plans.find(p=>p.owner === owner && p.plan.id === plan.id);
    if (current) {
      if (digest(current.plan) !== digest(plan)) throw Error("同一计划标识已绑定不同内容");
      return current;
    }
    assertBudget(ctx,data,"plan");
    const entry = {owner,plan,createdAt:now(),steps:plan.steps.map(s=>({id:s.id,status:"pending"}))};
    data.plans.push(entry);
    return entry;
  });
}
export function planView(entry) {
  return {...entry.plan,...(entry.spec && {specification:{id:entry.spec.id,revision:entry.revision,
    ...(entry.archived && {archived:entry.archived}),...(entry.replaced && {replaced:entry.replaced})}}),
    steps:entry.plan.steps.map(s => {
    const record = entry.steps.find(v => v.id === s.id);
    const blockers = s.depends_on.filter(id => entry.steps.find(v=>v.id===id)?.status !== "accepted");
    if(entry.archived || entry.replaced) blockers.push(entry.archived?"已归档":"已被新修订替代");
    return {...s,...record,blockers,ready:record.status==="pending" && !blockers.length};
  })};
}
export function checkStep(data,ctx,planId,stepId,paths,rework=false) {
  const entry = data.plans.find(p=>p.plan.id === planId && p.owner === ctx.principal.id);
  if (!entry) throw Error("未找到对应计划");
  const step = planView(entry).steps.find(s=>s.id===stepId);
  if (!step || step.owner !== "codex" || step.blockers.length ||
      (rework ? step.status !== "failed" : !step.ready)) throw Error("子任务尚未就绪或已被领取");
  if (!step.scope_files.length || paths.some(p=>!within(step.scope_files,p))) throw Error("申请超出子任务范围");
  return entry.spec ? {...step,spec:entry.spec,specRevision:entry.revision}:step;
}
export async function updateStep(ctx,{planId,stepId,orderId,paths,rework,decision,note,ifOwned=false}) {
  if (!planId) return;
  return editLedger(ctx,data=>{
    const entry = data.plans.find(p=>p.plan.id===planId && p.owner === ctx.principal.id);
    const step = entry?.steps.find(s=>s.id===stepId);
    if (ifOwned && (!orderId || step?.orderId!==orderId)) return;
    if (!step) throw Error("子任务不存在");
    if (!decision) {
      if (step.orderId===orderId && step.status==="running") return;
      checkStep(data,ctx,planId,stepId,paths,rework);
      Object.assign(step,{orderId,status:"running",updatedAt:now()});
    } else {
      if (orderId && step.orderId!==orderId) throw Error("子任务已由另一工单接手");
      if (orderId && ["accepted","cancelled"].includes(step.status)) return planView(entry);
      if (!orderId) {
        const item = planView(entry).steps.find(s=>s.id===stepId);
        if (item.owner==="codex" || !item.ready || !note?.trim()) throw Error("仅可在本机核对已就绪的人工或主控步骤");
      }
      step.status = z.enum(["accepted","failed","pending","reviewing","cancelled"]).parse(decision);
      step.note = note?.slice(0,400);
      step.updatedAt = now();
    }
    return planView(entry);
  });
}
