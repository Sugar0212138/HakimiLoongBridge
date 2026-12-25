import path from "node:path";
import { atomicJSON, now, ownerExited, readJSON, safeId, withLock } from "./storage.mjs";
import { denied, digest } from "./harness-profile.mjs";
import { checkDefinition, classifyFailure, diffExcerpt, recoveryAdvice, runCheck,
  snapshotScope, workspaceVersion, changedPaths } from "./harness-checks.mjs";
import { reserveOperation, startOperation, settleOperation, updateStep } from "./harness-budget.mjs";
import { WorkOrderStore } from "./work-orders.mjs";
import { assertActiveController } from "./controller-gate.mjs";
import { recordFailure,searchMemory } from "./project-memory.mjs";
import { redactText } from "./redactor.mjs";

import { measureQuality, reworkScope } from "./harness-quality.mjs";
import { readOnlyReview, reviewReceipt } from "./harness-review.mjs";
import { linkObservations, assessments } from "./harness-requirements.mjs";

const evidenceDir = (ctx,job) => path.join(ctx.folder,"evidence",safeId(job.jobId)+".w"+job.whipCount);
const receiptFile = (ctx,job) => path.join(evidenceDir(ctx,job),"latest.json");
const baselineFile = (ctx,job) => path.join(evidenceDir(ctx,job),"baseline.json");
const checkFile = (ctx,job,id) => path.join(evidenceDir(ctx,job),safeId(id)+".json");
const identity = (job,order) => ({registration_id:order.changeRequest.registration ?? null,
  task_id:order.changeRequest.taskId ?? null,project_id:order.changeRequest.projectId,work_order_id:order.id,job_id:job.jobId,round:job.whipCount});
const scopeChecks = (ctx,order) => order.changeRequest.checkIds.map(id => ctx.policy.checks.find(c=>c.id===id));
export async function checkDefinitions(ctx,checks) {
  const pairs = [];
  for (const c of checks) {
    if (!c) throw Error("检查项未在本机授权");
    pairs.push([c.id,await checkDefinition(ctx,c)]);
  }
  return Object.fromEntries(pairs);
}
export async function sameDefinitions(ctx,order) {
  const req = order.changeRequest;
  if (req.revision !== ctx.revision) return false;
  try {return digest(await checkDefinitions(ctx,scopeChecks(ctx,order))) === digest(req.definitions);}
  catch {return false;}
}

export async function resolveChange(ctx,jobId,round) {
  const job = (await ctx.service.store.jobs()).find(j=>j.jobId===jobId);
  if (!job?.changeRequest || job.changeRequest.callerId !== ctx.principal.id || job.projectId !== ctx.project.id ||
      job.cwd !== ctx.root || (job.executionCwd && job.executionCwd !== ctx.root) ||
      (round !== undefined && job.whipCount!==round)) throw denied("任务或轮次不可用");
  const order = await new WorkOrderStore(ctx.service.dir).get(job.workOrderId);
  if (!order.changeRequest || job.changeRequest.key !== order.changeRequest.key || order.jobId!==jobId) throw denied();
  return {job,order};
}

export async function captureBaseline(ctx,job,order) {
  await ctx.recheck();
  if (!await sameDefinitions(ctx,order)) throw Error("审批后检查定义或输入已变化");
  const workspace = await workspaceVersion(ctx);
  const excerpts = await snapshotScope(ctx,order.scopeFiles);
  await atomicJSON(baselineFile(ctx,job),{...identity(job,order),at:now(),workspace,excerpts});
}
export function failureFingerprint(results,category) {
  const signature = results.filter(c=>c.status!=="passed").map(c=>[
    c.id,c.category,c.exit_code,c.failures?.length ? c.failures : c.log?.split(/\r?\n/).find(l=>/error|fail|错误/i.test(l))?.slice(0,200),
  ]);
  return digest([category,signature]);
}
async function commit(ctx,job,record) {
  await atomicJSON(checkFile(ctx,job,record.evidence_id),record);
  // The status tools should never hash a workspace or load diffs on a poll.
  await atomicJSON(receiptFile(ctx,job),{id:record.evidence_id,status:record.status,
    finished_at:record.finished_at,worker_pid:record.status==="running"?record.worker_pid:undefined,
    review_pending:!!record.reviewCandidate});
}
export async function loadEvidence(ctx,job,id) {
  const key = id || (await readJSON(receiptFile(ctx,job),null))?.id;
  if (!key) return null;
  const row = await readJSON(checkFile(ctx,job,key),null);
  if (row && (row.project_id !== ctx.project.id || row.job_id !== job.jobId ||
      row.round !== job.whipCount || row.work_order_id !== job.workOrderId || row.evidence_id !== key)) throw denied();
  if (row?.reviewCandidate) {
    // The work-order transition is the commit point for a human decision.
    // If Bridge exited between the two writes, reconstruct only that decision.
    const order=await new WorkOrderStore(ctx.service.dir).get(job.workOrderId);
    if (order.status==="approved" && order.jobId===job.jobId && order.changeRequest?.key===job.changeRequest?.key &&
        (await readJSON(receiptFile(ctx,job),null))?.id===key) {
      row.review=row.reviewCandidate;
      row.status="passed";
    }
    delete row.reviewCandidate;
  }
  return row;
}
export async function recordedVerification(ctx,job) {
  const pointer=await readJSON(receiptFile(ctx,job),null);
  const last=pointer && (!pointer.status || pointer.review_pending) ? await loadEvidence(ctx,job,pointer.id) : pointer;
  let status=last?.status ?? (job.verificationStatus==="insufficient"?"insufficient":"not_run");
  if (status==="running" && last.worker_pid && ownerExited(last.worker_pid)) status="insufficient";
  return {work_order_id:job.workOrderId,round:job.whipCount,verification_id:pointer?.id ?? null,
    verification_status:status,verification_finished_at:last?.finished_at ?? null,
    verification_note:"仅表示最近采集的记录。请用 get_task_evidence 核对当前版本和逐项证据。"};
}
export async function isCurrentEvidence(ctx,job,order,row) {
  if (!row?.version || (await readJSON(receiptFile(ctx,job),null))?.id !== row.evidence_id) return false;
  if (!await sameDefinitions(ctx,order)) return false;
  return (await workspaceVersion(ctx)).version === row.version;
}

// Read-only, on demand. A memory entry is an index into the original
// verification, never the source of a new verification decision.
export async function reviewFailure(ctx,id,expected) {
  if(!ctx.local || !ctx.policy.enabled) throw denied();
  const [note]=await searchMemory(ctx,{id,kind:"failure",local:true});
  if(!note || note.revision!==expected) throw Error("失败记录已变化，请刷新");
  const unknown=reason=>({status:"unknown",differences:[reason],next:recoveryAdvice.unknown});
  const match=/^([\w-]+) \/ (check-[a-f0-9]{32})$/.exec(note.source);
  if(!match || id!=="failure-"+digest(match.slice(1)).slice(0,32)) return unknown("缺少自动记录的检查来源");
  const [,jobId,evidence]=match;
  const stored=(await ctx.service.store.jobs()).find(j=>j.jobId===jobId);
  if(!stored?.changeRequest?.callerId) return unknown("找不到原作业");
  let job,order,row,latest;
  try {
    ({job,order}=await resolveChange({...ctx,principal:{id:stored.changeRequest.callerId}},jobId));
    row=await loadEvidence(ctx,job,evidence);
    latest=await readJSON(receiptFile(ctx,job),null);
  } catch {return unknown("原工单或回执无法核实");}
  const req=order.changeRequest;
  if(!latest?.id || row?.status!=="failed" || !row.version || note.version!==row.version ||
     row.registration_id!==digest(ctx.folder) || req.registration!==row.registration_id ||
     !req.definitions || !Array.isArray(req.checkIds) || !Array.isArray(row.checks) ||
     row.checks.some(c=>!c?.id)) return unknown("原检查版本、登记或定义缺失");
  const changes=[];
  if(latest.id!==evidence) changes.push("已有更新的检查回执");
  if(note.validity==="stale") changes.push("关联文件版本变化或已不可读");
  if(req.revision!==ctx.revision) changes.push("项目授权或检查配置变化");
  const failed=row.checks.filter(c=>c.status==="failed").map(c=>c.id);
  if(!failed.length || failed.some(k=>!req.checkIds.includes(k) || !req.definitions[k]))
    return unknown("没有可核实的失败检查项，请核对原审批和评审意见");
  let unavailable=false;
  for(const k of req.checkIds) {
    const check=ctx.policy.checks.find(c=>c.id===k);
    if(!check) {changes.push("检查已停用 "+k);continue;}
    try {
      if(await checkDefinition(ctx,check)!==req.definitions[k]) changes.push("检查程序、参数或输入变化 "+k);
    } catch {changes.push("无法核实检查环境 "+k);unavailable=true;}
  }
  let current;
  try {current=(await workspaceVersion(ctx)).version;}
  catch {return unknown("工作区版本无法核对");}
  await ctx.recheck();
  if((await readJSON(receiptFile(ctx,job),null))?.id!==latest.id) return unknown("复核时原检查已更新");
  if(current!==row.version) changes.push("工作区内容已变化");
  const status=unavailable?"unknown":changes.length?"changed":"same";
  return {status,job:jobId,round:row.round,evidence,version:row.version,current,checks:failed,
    category:row.category,differences:changes,next:status==="same"?recoveryAdvice[row.category]||recoveryAdvice.unknown:
      "先核对差异，按当前版本重新申请相关检查。勿沿用旧结论。"};
}
function stepInfo(order) {
  const req = order.changeRequest;
  return {planId:req.planId,stepId:req.stepId,orderId:order.id};
}

// The work order is the durable decision. Repair a missed ledger write only
// for its original project registration, caller, step and accepted round.
export async function reconcilePlanDecision(ctx,order,job) {
  const req=order.changeRequest;
  if (!req?.planId || !order.jobId || req.projectId!==ctx.project.id ||
      req.key!==digest([ctx.folder,req.callerId,req.proposalId])) return;
  const owner={...ctx,principal:{id:req.callerId}};
  const step={...stepInfo(order),ifOwned:true};
  if (order.status==="cancelled") return updateStep(owner,{...step,decision:"cancelled"});
  if (order.status!=="approved" || !job || job.status!=="completed" || job.jobId!==order.jobId ||
      job.workOrderId!==order.id || job.changeRequest?.key!==req.key || job.cwd!==order.cwd) return;
  const row=await loadEvidence(ctx,job);
  if (row?.status!=="passed" || row.review?.source!=="human" || !row.review.note?.trim() ||
      row.review.note.slice(0,4000)!==order.decisionNote) return;
  return updateStep(owner,{...step,decision:"accepted",note:row.review.note});
}

async function executeVerification(ctx,job,order,record,selected,signal) {
  const req = order.changeRequest;
  const {evidence_id:id} = record;
  const initial = record.created_at;
  let unconfirmed;
  try {
    await startOperation(ctx,"verification",id,initial);
    await ctx.recheck();
    const baseline = await readJSON(baselineFile(ctx,job),null);
    if (!baseline || baseline.job_id!==job.jobId || baseline.work_order_id!==order.id ||
        baseline.round!==job.whipCount || baseline.project_id!==ctx.project.id) throw Error("缺少本轮工作区基线");
    const after = await workspaceVersion(ctx);
    if (record.expected_version && record.expected_version!==after.version)
      throw Error("复验前工作区已变化，本次没有启动检查");
    const changed = changedPaths(baseline.workspace,after);
    const outside = changed.filter(rel=>!order.scopeFiles.includes(rel));
    const excerpts = await snapshotScope(ctx,order.scopeFiles);
    const diff = diffExcerpt(baseline.excerpts,excerpts,changed);
    Object.assign(record,{version:after.version,baseline_version:baseline.workspace.version,
      changed_files:changed.filter(rel=>order.scopeFiles.includes(rel)),outside_scope:outside.length,diff});
    if (!outside.length && ctx.policy.quality) record.quality=measureQuality(ctx.policy.quality,baseline.excerpts,excerpts,changed);
    if (outside.length) {
      record.status="failed";record.category="permission";record.message="出现批准范围以外的变更，已暂停检查，请在本机核对";
    } else if (job.status!=="completed") {
      record.status="not_run";
      record.category=classifyFailure(job.error || "",{unknown:job.status==="aborted"});
      record.message="Codex 本轮未成功完成，独立检查未运行";
    } else if (record.quality?.status==="blocked") {
      record.status="failed";record.category="code";record.message=record.quality.violations.join("，");
    } else if (!await sameDefinitions(ctx,order)) {
      record.status="stale";record.message="检查程序或输入已变化，需要重新批准";
    } else {
      const previous = record.previous ? await loadEvidence(ctx,job,record.previous) : null;
      for (const check of scopeChecks(ctx,order)) {
        if (!selected.includes(check.id)) {
          const prior = previous?.version===after.version && previous.checks.find(c=>c.id===check.id);
          record.checks.push(prior ? {...prior,from:previous.evidence_id} : {id:check.id,status:"not_run",source:"bridge"});
          continue;
        }
        await ctx.recheck();
        if (record.requested_by==="web") await assertActiveController(ctx.service.store,"gemini");
        if ((await checkDefinition(ctx,check)) !== req.definitions[check.id]) throw Error("检查输入已变化");
        signal?.throwIfAborted();
        const result = await runCheck(ctx,check,{signal,onSpawn:async childPid=>{
          const lock=await ctx.service.workspaceLocks.update(record.lock_owner,{childPid});
          if (!lock) throw Error("无法确认工作区锁");
        }});
        if (result.unconfirmed) {
          unconfirmed=result.childPid;
          delete result.childPid;
          await ctx.service.workspaceLocks.update(record.lock_owner,{cancelUnconfirmed:true,...(unconfirmed && {childPid:unconfirmed})});
        }
        record.checks.push(result);
        if (result.unconfirmed || signal?.aborted || result.blocker || (check.format==="build" && result.status!=="passed")) break;
      }
      if (req.requirements) {
        let parent;
        if (req.parentJobId) {
          const prior=await resolveChange(ctx,req.parentJobId);
          parent={request:prior.order.changeRequest,row:await loadEvidence(ctx,prior.job,req.evidenceId)};
        }
        linkObservations(record,req,parent);
      }
      const failed = record.checks.find(c=>c.status==="failed");
      const incomplete = record.checks.find(c=>c.status!=="passed");
      if ((await workspaceVersion(ctx)).version!==after.version || !await sameDefinitions(ctx,order)) {
        record.status="stale";record.message="验证期间工作区或检查定义已变化";
      } else if (failed) {
        record.status="failed";record.category=failed.category;
      } else if (incomplete || record.checks.length!==req.checkIds.length) {
        record.status="insufficient";record.category=incomplete?.category || "unknown";
        if (incomplete?.next) record.message=incomplete.next;
      } else {
        await readOnlyReview(ctx,order,record,signal);
        await ctx.recheck();
        if (ctx.policy.review && ((await workspaceVersion(ctx)).version!==after.version || !await sameDefinitions(ctx,order))) {
          record.status="stale";record.message="评审期间工作区或检查输入变化";
        } else if (record.independent_review.status==="blocked") {
          record.status="insufficient";record.message=record.independent_review.reason;
        } else if (record.independent_review.status==="changes") {
          record.status="failed";record.category="code";record.message="独立评审要求修改，请核对具体问题";
        } else if (req.manual.length) record.status="pending_manual";
        else record.status=record.checks.length ? "passed" : "insufficient";
      }
    }
  } catch (err) {
    record.status="insufficient";record.category=classifyFailure(err.message,{unknown:true});
    record.message="无法确认本轮检查完整性，请在本机核对工作区、权限与检查输入";
  } finally {
    record.rework=reworkScope(order,record);
    if (record.status==="failed" || record.status==="not_run") {
      record.failure_key=failureFingerprint(record.checks,record.category);
    }
    if (record.category) record.next=recoveryAdvice[record.category];
    record.finished_at=now();
    await commit(ctx,job,record);
    await recordFailure(ctx,order,record).catch(()=>{});
    await settleOperation(ctx,"verification",id,{finishedAt:record.finished_at});
    await updateStep(ctx,{...stepInfo(order),decision:record.status==="failed"?"failed":"reviewing"});
  }
  return record;
}

// Record intent under a per-round lock before starting a check. A retry can
// read an in-flight or interrupted record but can never launch it twice.
export async function verifyChange(ctx,job,order,{requestId="initial",checks,remote=false,background=false,signal}={}) {
  const req=order.changeRequest;
  const selected = checks ?? req.checkIds;
  const id="check-"+digest([ctx.project.id,job.jobId,job.whipCount,remote?"web":"local",requestId]).slice(0,32);
  const file = receiptFile(ctx,job);
  if (new Set(selected).size !== selected.length || selected.some(k => !req.checkIds.includes(k) ||
      (remote && !ctx.policy.checks.some(c=>c.id===k && c.remote)))) throw denied("该检查未获准由网页请求");
  return withLock(file,async()=>{
    const duplicate = await loadEvidence(ctx,job,id);
    if (duplicate) {
      if (digest(selected)!==digest(duplicate.requested_checks)) throw Error("同一复验标识已绑定不同检查项");
      return duplicate;
    }
    const previous = await loadEvidence(ctx,job);
    if (previous?.status==="running") throw Error("本轮已有检查在执行或状态待核对");
    if (remote) {
      if (ctx.policy.review) throw denied("独立评审未授权网页触发额外模型调用，请在本机核对");
      await assertActiveController(ctx.service.store,"gemini");
      if (job.status!=="completed" || order.status!=="reviewing" || !previous?.version || previous.outside_scope)
        throw Error("复验只适用于已核准的同一版本，请在本机核对");
    }
    const lockOwner = remote ? id : job.jobId;
    const lock = remote && await ctx.service.workspaceLocks.acquire({workspaceDir:ctx.root,jobId:lockOwner,controller:"gemini-web"});
    const release = () => lock ? ctx.service.workspaceLocks.release({lockId:lock.lockId}) : Promise.resolve();
    let queued=false;
    try {
      if (remote) {
        await ctx.recheck();
        const current=await resolveChange(ctx,job.jobId,job.whipCount);
        if (current.order.status!=="reviewing" || current.job.status!=="completed" ||
            !await isCurrentEvidence(ctx,current.job,current.order,previous))
          throw Error("复验只适用于已核准的同一版本，请在本机核对");
      }
      if (!await reserveOperation(ctx,"verification",id,{jobId:job.jobId,round:job.whipCount}))
        throw Error("检查启动状态待核对，禁止重复运行");
      const record = {...identity(job,order),evidence_id:id,source:"bridge",created_at:now(),status:"running",
        previous:previous?.evidence_id,requested_checks:selected,requested_by:remote?"web":"local",
        checks:[],independent_review:reviewReceipt(!!ctx.policy.review),manual:req.manual,criteria:order.verification,lock_owner:lockOwner,worker_pid:process.pid,
        ...(remote && {expected_version:previous.version})};
      await commit(ctx,job,record);
      const operation=executeVerification(ctx,job,order,record,selected,signal);
      if (!background) return await operation;
      queued=true;
      operation.finally(release).catch(()=>{});
      return structuredClone(record);
    } finally { if (!queued) await release(); }
  });
}

export async function evidenceView(ctx,jobId,round,{id,includeDiff=false,includeLog=false}={}) {
  const {job,order}=await resolveChange(ctx,jobId,round);
  const row=await loadEvidence(ctx,job,id);
  if (!row) return {...identity(job,order),status:"not_run",source:"bridge",checks:[],can_accept:false};
  if (!ctx.local && order.changeRequest.revision!==ctx.revision) {
    return {...identity(job,order),status:"stale",stale:true,source:"bridge",checks:[],can_accept:false,
      message:"授权或项目配置已变化，请在本机核对原证据"};
  }
  const {worker_pid,lock_owner,diff,...safe}=row;
  if (safe.status==="running" && worker_pid && ownerExited(worker_pid)) {
    safe.status="insufficient";
    safe.message="检查进程已退出，原验证未确认，请在本机核对";
  }
  const stale=!!safe.version && !await isCurrentEvidence(ctx,job,order,row);
  if (stale) {safe.original_status=safe.status;safe.status="stale";safe.stale=true;}
  safe.checks=safe.checks.map(({log,...rest})=>includeLog && !stale ? {...rest,log}:rest);
  if (safe.review && !ctx.local) {
    const clean=note=>redactText(note,{projectRoot:ctx.root,extraSecrets:ctx.service.getSecrets?.() || [],maxChars:600});
    safe.review={...safe.review,note:clean(safe.review.note),
      results:safe.review.results.map(item=>({...item,note:clean(item.note)}))};
  }
  safe.assessment=assessments(order,safe);
  if (includeDiff && !stale) safe.diff=diff;
  safe.can_accept=safe.status==="passed" && job.status==="completed" && order.status==="reviewing";
  safe.execution={source:"codex",status:job.status,finished_at:job.finishedAt};
  return safe;
}

// The worker may have exited after starting a check or after writing its
// receipt but before accounting it. Never replay checks during recovery.
export async function reconcileVerification(ctx,job,op) {
  const file=receiptFile(ctx,job);
  return withLock(file,async()=>{
    const row=await loadEvidence(ctx,job,op.id);
    if (!row) return;
    if (row.status==="running" && row.worker_pid && ctx.service.isExited(row.worker_pid)) {
      if (await ctx.service.workspaceLocks.findConflict(ctx.root)) return;
      Object.assign(row,{status:"insufficient",category:"unknown",finished_at:now(),uncertain_end:true,
        message:"原独立检查已中断，未确认完成，未自动重试",next:recoveryAdvice.unknown});
      // An older check must not replace a later receipt.
      if ((await readJSON(file,null))?.id===op.id) await commit(ctx,job,row);
      else await atomicJSON(checkFile(ctx,job,op.id),row);
    }
    if (row.status!=="running" && row.finished_at) {
      await settleOperation(ctx,"verification",op.id,{finishedAt:row.finished_at,uncertainEnd:!!row.uncertain_end});
    }
  });
}

export async function recordAcceptance(ctx,job,order,{id,note,manual,accept}) {
  const file=receiptFile(ctx,job);
  return withLock(file, async ()=>{
    const current=await resolveChange(ctx,job.jobId,job.whipCount);
    if (current.order.status!=="reviewing" || current.job.status!=="completed") throw Error("工单状态已变化，请重新核对");
    await ctx.recheck();
    const row=await loadEvidence(ctx,job,id);
    if (job.status!=="completed" || !row || !id || !["passed","pending_manual"].includes(row.status) ||
        !await isCurrentEvidence(ctx,job,order,row)) throw Error("本轮必需检查未通过、缺少证据或证据已过期");
    const results = row.manual.map((criterion,i)=>({criterion,note:manual?.[i]?.trim(),source:"human"}));
    if (results.some(r=>!r.note) || !note?.trim()) throw Error("请填写人工复核项和验收结论");
    row.reviewCandidate={source:"human",note,results,at:now()};
    await commit(ctx,job,row);
    await accept();
    row.review=row.reviewCandidate;
    delete row.reviewCandidate;
    row.status="passed";
    await commit(ctx,job,row);
    await updateStep(ctx,{...stepInfo(order),decision:"accepted",note});
    return row;
  });
}
