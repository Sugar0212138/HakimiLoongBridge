import { z } from "zod";
import { accessProject, denied, digest, keySchema, pathSchema, relativePath, within, projectFolder } from "./harness-profile.mjs";
import { inspectPath } from "./project-reader.mjs";
import { assertBudget, checkStep, readLedger, reserveOperation, settleOperation, startOperation, updateStep } from "./harness-budget.mjs";
import { resolveChange, captureBaseline, verifyChange, checkDefinitions, loadEvidence, isCurrentEvidence, sameDefinitions, recordAcceptance, reconcilePlanDecision } from "./harness-evidence.mjs";
import { WorkOrderStore, composeDispatchedPrompt } from "./work-orders.mjs";
import { ProjectRelay } from "./project-relay.mjs";
import { WebAuthStore } from "./web-auth.mjs";
import { assertActiveController } from "./controller-gate.mjs";
import { SANDBOX_RANK } from "../shared/schemas.mjs";

import { requirementsFor } from "./harness-requirements.mjs";

const text = z.string().trim().min(1).max(600);
const list = z.array(text).max(24);
export const changeFields = {
  proposal_id:keySchema, goal:z.string().trim().min(1).max(3000).optional(),
  scope_files:z.array(pathSchema).min(1).max(32).optional(),
  constraints:list.optional(),acceptance_criteria:list.optional(),check_ids:z.array(keySchema).max(20).optional(),
  requirement_keys:z.array(keySchema).max(24).optional(),task_id:keySchema.optional(),handoff_id:keySchema.optional(),
  criterion_checks:z.array(z.array(keySchema).max(20)).max(24).optional(),
  manual_checks:list.optional(), plan_id:keySchema.optional(),step_id:keySchema.optional(),
  parent_job_id:keySchema.optional(), evidence_id:keySchema.optional(), hypothesis:text.optional(),
  request_id:z.string().regex(/^turn-[\da-f-]{36}$/i).optional(),
  dispatch_key:z.string().regex(/^exec-[\da-f-]{36}$/i).optional(),
};

function orderView(order,ctx) {
  const req=order.changeRequest;
  return {proposal_id:req.proposalId,project_id:req.projectId,work_order_id:order.id,status:order.status,job_id:order.jobId || null,
    ...(ctx.revision===req.revision && {requirements:req.requirements,task_id:req.taskId ?? null}),
    expires_at:req.expiresAt,check_ids:req.checkIds,manual_checks:req.manual,criterion_checks:req.criterionChecks,
    parent_job_id:req.parentJobId || null,depth:req.depth,approval_required:order.status==="draft",
    ...(order.status==="draft" && {expired:Date.parse(req.expiresAt)<=Date.now()})};
}
function normalizeHypothesis(s) {
  return digest(s.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]+/gu,""));
}
async function parentFor(ctx,input) {
  if (!input.parent_job_id) {
    if (input.evidence_id || input.hypothesis) throw Error("返工必须指定父任务");
    return {depth:0,failures:[],hypotheses:[]};
  }
  if (!input.hypothesis || !input.evidence_id) throw Error("请给出失败证据和新的修复假设");
  const {job,order}=await resolveChange(ctx,input.parent_job_id);
  const req=order.changeRequest;
  const evidence=await loadEvidence(ctx,job,input.evidence_id);
  if (!job.threadId || job.status!=="completed" || order.status!=="reviewing" ||
      evidence?.status!=="failed" || evidence.category!=="code" || !await isCurrentEvidence(ctx,job,order,evidence)) {
    throw Error("无法按原任务返工，请先核对本轮代码失败证据和会话");
  }
  if (req.planId!==input.plan_id || req.stepId!==input.step_id) throw Error("返工必须沿用原计划和子任务");
  const failure=evidence.failure_key;
  const hypothesis=normalizeHypothesis(input.hypothesis);
  if (req.hypotheses.includes(hypothesis)) throw Error("请针对失败证据提出新的假设");
  if (req.failures.filter(v=>v===failure).length+1 >= ctx.policy.budget.maxRepeatFailures ||
      req.depth>=ctx.policy.budget.maxReworks) throw Error("重复失败或返工已到上限，请重新规划");
  return {parentJobId:job.jobId,evidenceId:evidence.evidence_id,hypothesis:input.hypothesis,
    parentRequest:req,threadId:job.threadId,depth:req.depth+1,failures:[...req.failures,failure],hypotheses:[...req.hypotheses,hypothesis]};
}
async function checkScope(ctx,paths) {
  for (const rel of paths) {
    if (!within(ctx.policy.write,rel)) throw denied("申请文件超出可写授权范围");
    await inspectPath(ctx,rel,{create:true});
  }
}

export async function proposeChange(ctx,a) {
  const orders = new WorkOrderStore(ctx.service.dir);
  const key=digest([ctx.folder,ctx.principal.id,a.proposal_id]);
  const prior=(await orders.list()).find(o=>o.changeRequest?.key===key);
  const query = Object.keys(a).every(k=>["proposal_id","project_id"].includes(k));
  if (query) {
    if (!prior) throw denied("未找到修改申请");
    return orderView(prior,ctx);
  }
  if (!a.goal || !a.scope_files?.length || !a.acceptance_criteria?.length) throw Error("修改申请需要目标、精确文件范围和验收条件");
  const paths = [...new Set(a.scope_files.map(v=>relativePath(v)))].sort();
  const fingerprint=digest([key,a.goal,paths,a.constraints || [],a.acceptance_criteria,a.check_ids || [],
    a.manual_checks || [],a.parent_job_id,a.evidence_id,a.hypothesis,a.plan_id,a.step_id,a.request_id,a.dispatch_key,
    ...(a.criterion_checks ? [a.criterion_checks] : []),
    ...(a.requirement_keys || a.task_id || a.handoff_id ? [{keys:a.requirement_keys,task:a.task_id,handoff:a.handoff_id}] : [])]);
  if (prior) {
    if (fingerprint!==prior.changeRequest.fingerprint) throw Error("同一申请标识已绑定不同内容");
    return orderView(prior,ctx);
  }
  await assertActiveController(ctx.service.store,"gemini");
  if (!!a.request_id!==!!a.dispatch_key) throw Error("网页轮次标识和派单键需要同时提供");
  await ProjectRelay.allowNewWebJob(ctx.service.dir,ctx.project.id,a.request_id,a.dispatch_key);
  await checkScope(ctx,paths);
  const parent = await parentFor(ctx,a);
  if (!!a.task_id!==!!a.handoff_id || (parent.parentRequest && parent.parentRequest.taskId!==a.task_id))
    throw Error("任务需沿用已确认的任务和交接标识");
  if (a.task_id) await verifyTask(ctx,a.task_id,a.handoff_id);
  const data=await readLedger(ctx);
  assertBudget(ctx,data,"job",{rework:!!a.parent_job_id});
  const step = (a.plan_id || a.step_id) && checkStep(data,ctx,a.plan_id,a.step_id,paths,!!a.parent_job_id);
  const ids=[...new Set([...ctx.policy.checks.filter(c=>c.required).map(c=>c.id),...(a.check_ids || [])])];
  if (!ids.length && !a.manual_checks?.length) throw Error("至少选择一项本机检查或明确人工复核项");
  // Never infer that one green suite proves several unrelated requirements.
  // Unknown mappings are converted into explicit human review items.
  const criteria=[...a.acceptance_criteria];
  const criterionChecks=a.criterion_checks ? [...a.criterion_checks] : criteria.map(()=>criteria.length===1 ? ids : []);
  if (criterionChecks.length!==criteria.length || criterionChecks.some(row=>
    new Set(row).size!==row.length || row.some(id=>!ids.includes(id)))) throw Error("请逐项对应验收条件和本轮已选择的检查 ID");
  for (const condition of step?.completion || []) {
    if (criteria.includes(condition)) continue;
    criteria.push(condition);
    criterionChecks.push([]);
  }
  const checks=ids.map(id=>ctx.policy.checks.find(c=>c.id===id));
  const definitions=await checkDefinitions(ctx,checks);
  if (checks.some(c=>c.inputs.some(input=>paths.includes(input)))) throw Error("验收输入与修改范围重叠，请在本机重新核对检查");
  const {threadId,parentRequest,...lineage}=parent;
  const requirements=requirementsFor({a,key,parent:parentRequest,criteria,criterionChecks,checks,definitions});
  const manual=[...new Set([...(a.manual_checks || []),...requirements.filter(r=>!r.entries.length).map(r=>r.expected)])];
  const req={key,projectId:ctx.project.id,callerId:ctx.principal.id,tokenId:ctx.principal.tokenId,
    proposalId:a.proposal_id,fingerprint,revision:ctx.revision,definitions,checkIds:ids,
    registration:digest(ctx.folder),taskId:a.task_id,handoffId:a.handoff_id,requirements,
    manual,criterionChecks,planId:a.plan_id,stepId:a.step_id,
    requestId:a.request_id,dispatchKey:a.dispatch_key,...lineage,
    expiresAt:new Date(Date.now()+ctx.policy.approvalMinutes*60000).toISOString()};
  await ctx.recheck();
  const prompt=["仅在已批准的工作区和文件范围内执行。不要修改验收程序、测试输入或其他文件。",
    ...(step?.spec ? ["批准规格 "+step.spec.id+" · 修订 "+step.specRevision,
      JSON.stringify({requirements:step.spec.requirements,nonGoals:step.spec.nonGoals,
        decisions:step.spec.decisions,interfaces:step.spec.interfaces})] : []),
    ...(a.hypothesis ? ["上轮证据 "+a.evidence_id,"新假设 "+a.hypothesis] : []),
    "完成后说明实际变更、测试结果及未验证的条件。"].join("\n");
  // Check the full prompt before claiming the dispatch key. Allow room for
  // the sequence number, and never truncate the last acceptance criterion.
  composeDispatchedPrompt({id:"WO-"+Number.MAX_SAFE_INTEGER,changeRequest:req,goal:a.goal,prompt,scopeFiles:paths,
    constraints:a.constraints || [],verification:criteria});
  const target=await ctx.service.bindChangeTarget(ctx,req);
  if (target?.longTask!==undefined) req.longTask=target.longTask;
  const order=await orders.create({title:"[Gemini] "+a.goal,goal:a.goal,prompt,scopeFiles:paths,constraints:a.constraints || [],
    verification:criteria,changeRequest:req,cwd:ctx.root,agentName:"codex",sandbox:"workspace-write",
    worktree:false,enableBoard:false,resumeLocalThreadId:threadId,status:"draft",
    model:target?.model,reasoningEffort:target?.reasoningEffort});
  return orderView(order,ctx);
}

export async function approvedContext(service,order,{verifyToken=true}={}) {
  const req=order.changeRequest;
  const principal={id:req.callerId,allowedProjects:[req.projectId],tokenId:req.tokenId};
  if (verifyToken && req.tokenId) {
    const valid=(await new WebAuthStore(service.dir).listTokens()).some(t=>t.id===req.tokenId && t.callerId===req.callerId &&
      !t.revoked && (!t.expiresAt || Date.parse(t.expiresAt)>Date.now()) &&
      t.allowedProjects?.some(p=>p===req.projectId || p==="*"));
    if (!valid) throw denied("原调用方授权已失效");
  }
  return accessProject(service,principal,req.projectId,{writable:true});
}

async function verifyTask(ctx,taskId,ticket) {
  const {readWebTask}=await import("./task-context.mjs");
  await readWebTask(ctx,taskId,ticket);
}
async function validateOrder(ctx,order) {
  const req=order.changeRequest;
  await assertActiveController(ctx.service.store,"gemini");
  await ProjectRelay.allowNewWebJob(ctx.service.dir,ctx.project.id,req.requestId,req.dispatchKey);
  if (order.cwd!==ctx.root || order.worktree || order.sandbox!=="workspace-write" ||
      req.revision!==ctx.revision || Date.parse(req.expiresAt)<=Date.now()) throw Error("申请已过期或项目授权已变化，请重新申请");
  if (req.planId) checkStep(await readLedger(ctx),ctx,req.planId,req.stepId,order.scopeFiles,!!req.parentJobId);
  if (req.taskId) await verifyTask(ctx,req.taskId,req.handoffId);
  await checkScope(ctx,order.scopeFiles);
  if (!await sameDefinitions(ctx,order)) throw Error("检查程序或输入已变化，请重新申请");
  if (req.parentJobId) {
    const parent=await parentFor(ctx,{parent_job_id:req.parentJobId,evidence_id:req.evidenceId,
      hypothesis:req.hypothesis,plan_id:req.planId,step_id:req.stepId});
    if (parent.threadId!==order.resumeLocalThreadId) throw Error("原任务会话已变化");
  }
}
export async function approveChange({service,workOrders,engine,order,confirmation,longTask,model,effort}) {
  const req=order.changeRequest;
  if (confirmation!==req.fingerprint) throw Error("请在本机核对并确认修改范围及检查项");
  if (order.jobId) return {jobId:order.jobId};
  const ctx=await approvedContext(service,order);
  await validateOrder(ctx,order);
  const settings=await service.store.settings();
  if (SANDBOX_RANK[settings.sandbox]<SANDBOX_RANK["workspace-write"]) throw Error("本机沙箱上限为只读，请先在设置中明确允许工作区写入");
  const ledger=await readLedger(ctx);
  assertBudget(ctx,ledger,"job",{rework:!!req.parentJobId});
  assertBudget(ctx,ledger,"verification");
  const claimed=await workOrders.claimDraft(order.id,{}, {approvedFingerprint:confirmation});
  const step={planId:req.planId,stepId:req.stepId,orderId:order.id,paths:order.scopeFiles,rework:!!req.parentJobId};
  let charged=false,started=false;
  const lifecycle={
    changeRequest:req,
    async before(job) {
      await validateOrder(await approvedContext(service,claimed),claimed);
      if (job.sandbox!=="workspace-write" || job.cwd!==ctx.root || job.executionCwd && job.executionCwd!==ctx.root) throw denied();
      await captureBaseline(ctx,job,claimed);
      await updateStep(ctx,step);
      charged=await reserveOperation(ctx,"job",job.jobId,{requestedAt:claimed.createdAt,
        rework:step.rework,planId:req.planId,stepId:req.stepId});
      if (!charged) throw Error("原任务已保留，不能重复执行");
      await startOperation(ctx,"job",job.jobId);
      started=true;
    },
    async after(job,changes,signal) {
      if (charged) await settleOperation(ctx,"job",job.jobId,{tokens:changes.turnTokenUsage?.totalTokens});
      if (!started) {
        await updateStep(ctx,{...step,decision:"failed"}).catch(()=>{});
        return;
      }
      const final={...job,...changes};
      const record=await verifyChange(ctx,final,claimed,{signal});
      return {verificationId:record.evidence_id,verificationStatus:record.status};
    }
  };
  try {
    return await engine.dispatch({work_order_id:claimed.id,cwd:ctx.root,prompt:composeDispatchedPrompt(claimed),
      sandbox:"workspace-write",title:claimed.title,worktree:false,enable_board:false,wait_seconds:0,
      resume_local_thread_id:claimed.resumeLocalThreadId,model:model ?? claimed.model,
      reasoning_effort:effort ?? claimed.reasoningEffort,long_task:longTask===undefined ? req.longTask : longTask,lifecycle});
  } catch (err) {
    const job=(await service.store.jobs()).find(j=>j.workOrderId===order.id);
    if (!job) await workOrders.revertUnlinkedDispatch(order.id,"draft","未启动执行，请核对原申请");
    throw err;
  }
}
export async function reviewChange({service,workOrders,order,decision,id,note,manual}) {
  if (decision==="cancelled") {
    if (order.status==="dispatched") throw Error("请先核对并中止运行中的任务");
    const closed=await workOrders.update(order.id,{status:"cancelled",decisionNote:note},{verifiedChange:true});
    if (closed.changeRequest.planId && closed.jobId) {
      const project=(await service.projects.list()).find(p=>p.id===closed.changeRequest.projectId);
      if (project) await reconcilePlanDecision({project,folder:projectFolder(service.dir,project)},closed);
    }
    return closed;
  }
  if (decision!=="approved" || order.status!=="reviewing") throw Error("只能在本轮执行完成后验收");
  const ctx=await approvedContext(service,order,{verifyToken:false});
  const {job}=await resolveChange(ctx,order.jobId);
  const lock=await service.workspaceLocks.acquire({workspaceDir:ctx.root,jobId:"review-"+job.jobId,controller:"local-cli"});
  try {
    await recordAcceptance(ctx,job,order,{id,note,manual,accept:()=>workOrders.update(order.id,
      {status:"approved",decisionNote:note},{verifiedChange:true})});
    return workOrders.get(order.id);
  } finally { await service.workspaceLocks.release({lockId:lock.lockId}); }
}
