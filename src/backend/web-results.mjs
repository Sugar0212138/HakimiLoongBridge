import { randomUUID } from "node:crypto";
import path from "node:path";
import { atomicJSON, now, readJSON, withLock } from "./storage.mjs";
import { WebAuthStore } from "./web-auth.mjs";
import { accessProject, denied, digest, readPolicy } from "./harness-profile.mjs";
import { assertBudget, readLedger, reserveOperation, settleOperation } from "./harness-budget.mjs";

// Result delivery outlives job retention, the UI process and budget resets.
// Keep only identifiers, timestamps and decisions. Never store remote text here.
const ledger = dir => path.join(dir,"web-results.json");
const resultKey = ({callerId,projectId,jobId,round}) => digest([callerId,projectId,jobId,round ?? 0]);
const actorKey = id => digest(["web",id]);
export const resultHistory = dir => readJSON(ledger(dir), {results:{},active:{}});
async function change(dir,fn) {
  return withLock(ledger(dir),async()=>{
    const state=await resultHistory(dir);
    const value=await fn(state);
    if (value!==false) await atomicJSON(ledger(dir),state);
    return value;
  });
}

export async function recordResultRead(dir,callerId,result) {
  if (!dir || !result.completed || !result.project_id || !result.job_id) return;
  const key=resultKey({callerId,projectId:result.project_id,jobId:result.job_id,round:result.round});
  await change(dir,state=>{
    const current=state.results[key] ??= {};
    if (current.readAt) return false;
    current.readAt=now();
  });
}

// A tool reply can arrive before the browser ends its turn. Never send a
// follow-up until the original answer has a positive end marker in SQLite.
export function resultDelivery(history,ref) {
  const record=history.results[resultKey(ref)];
  if (record?.readAt) return {result_read_at:record.readAt};
  return {pending_review:true,...(record?.note && {review_note:record.note})};
}

// Resolve the desktop operator's one-shot choice to exactly one current grant.
// A later policy change, token replacement or controller switch invalidates it.
async function reviewContext(service,projectId,grant) {
  const settings=await service.store.settings();
  if (settings.activeController!=="gemini" || settings.projectRelay) throw denied("请先完成主控交接");
  const {project}=await service.projects.resolve(projectId);
  const policy=await readPolicy(service.dir,project);
  const tokens=(await new WebAuthStore(service.dir).listTokens()).filter(t=>
    !t.revoked && (!t.expiresAt || Date.parse(t.expiresAt)>Date.now()) &&
    policy.callers.includes(t.callerId) && project.allowedCallers.some(id=>id==="*" || id===t.callerId) &&
    t.allowedProjects.some(id=>id==="*" || id===projectId));
  if (new Set(tokens.map(t=>t.callerId)).size!==1) throw denied("自动复核需要唯一有效的项目调用方");
  const ctx=await accessProject(service,{id:tokens[0].callerId,allowedProjects:[projectId]},projectId);
  const scope={revision:ctx.revision,callerId:ctx.principal.id,tokens:digest(tokens.map(t=>t.id).sort())};
  if (grant && (scope.revision!==grant.revision || scope.callerId!==grant.callerId || scope.tokens!==grant.tokens))
    throw denied("复核授权已变化");
  return {ctx,scope};
}
export async function prepareReviewGrant(service,projectId) {
  const {ctx,scope}=await reviewContext(service,projectId);
  assertBudget(ctx,await readLedger(ctx),"review");
  return scope;
}

export async function reserveReview(service,ref) {
  return change(service.dir,async state=>{
    const key=resultKey(ref);
    if (state.results[key] || state.active[actorKey(ref.callerId)]) return false;
    const stop = () => {
      state.results[key]={note:"结果待主控读取 · 授权或预算不符，未自动复核",skippedAt:now()};
      return null;
    };
    if (ref.grant?.callerId!==ref.callerId || !/^[a-zA-Z0-9_-]{1,96}$/.test(ref.jobId)) return stop();
    const access=await reviewContext(service,ref.projectId,ref.grant).catch(()=>null);
    if (!access) return stop();
    const ctx=access.ctx;
    const id="turn-"+randomUUID();
    // Reserving consumes the attempt even if a crash prevents the page click.
    const charged=await reserveOperation(ctx,"review",key,{requestId:id}).catch(()=>false);
    if (!charged) return stop();
    await settleOperation(ctx,"review",key);
    state.results[key]={requestId:id,reservedAt:now(),note:"已预留一次复核 · 请核对原轮，未读时不会重发"};
    return {requestId:id,jobId:ref.jobId,projectId:ref.projectId,callerId:ref.callerId,round:ref.round||0,
      grant:ref.grant,original:ref.requestId};
  });
}

// Called only after checking the browser predecessor. The guard is durable
// before click_granted, and is retained for an ambiguous send until resolved.
export async function beginReview(service,review) {
  return change(service.dir,async state=>{
    const row=state.results[resultKey(review)], actor=actorKey(review.callerId);
    if (!row || row.requestId!==review.requestId || row.readAt || row.clickedAt || state.active[actor])
      throw denied("原结果已读取或复核状态已变化");
    const {ctx}=await reviewContext(service,review.projectId,review.grant);
    // Check all other limits again. This request already owns one review slot.
    const budget=await readLedger(ctx);
    const op=budget.operations[digest(["review",resultKey(review)])];
    if (!op || op.requestId!==review.requestId) throw denied("复核预算窗口已变化");
    assertBudget(ctx,{...budget,reviews:budget.reviews-1},"review");
    row.clickedAt=now();
    row.note="自动复核已获准 · 等待主控读取";
    state.active[actor]={requestId:review.requestId,jobId:review.jobId,projectId:review.projectId};
  });
}

export async function finishReview(dir,review) {
  return change(dir,state=>{
    const row=state.results[resultKey(review)],actor=actorKey(review.callerId);
    if (!row || row.requestId!==review.requestId || row.endedAt) return false;
    if (state.active[actor]?.requestId===review.requestId) delete state.active[actor];
    row.endedAt=now();
    row.note="结果待主控读取 · 本轮复核机会已用完";
  });
}

export async function assertReviewTool(dir,callerId,tool,args) {
  if (!dir) return;
  const guard=(await resultHistory(dir)).active[actorKey(callerId)];
  if (!guard) return;
  if (!["get_task_status","get_task_result","get_task_evidence"].includes(tool) ||
      guard.jobId!==args.job_id || args.read || (args.project_id && args.project_id!==guard.projectId))
    throw denied("原对话正在自动复核，只可读取原 job_id 的状态、回执和证据");
}
