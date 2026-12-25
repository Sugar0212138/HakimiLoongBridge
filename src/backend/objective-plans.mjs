import {randomUUID} from "node:crypto";
import {z} from "zod";
import {digest,keySchema} from "./harness-profile.mjs";
import {validatePlan,reserveOperation,releaseUnstartedObjective,settleOperation} from "./harness-budget.mjs";
import {roomId,checkSharedFields} from "./collaboration-room.mjs";
import {localContext} from "./harness-admin.mjs";
import {placement,verifyPlacement,recommend,recommendFields} from "./objective-placement.mjs";

const short=z.string().trim().min(1).max(600);
const tokens=z.number().int().min(0).max(10000000);
const spec=z.object({id:keySchema,source:roomId,action:z.enum(["inspect","diff","test","build","codex","agy","human","gemini"]),
  after:z.array(keySchema).max(24).default([]),criteria:short,task:short,seconds:z.number().int().min(1).max(86400),
  retry:z.number().int().min(0).max(2).default(0),tokens:tokens.default(0),space:roomId.optional(),placement:placement.optional()}).strict();
const proposal={tasks:z.array(spec).min(1).max(24),limitSeconds:z.number().int().min(1).max(604800),
  limitTokens:tokens,parallel:z.number().int().min(1).max(2).default(2)};
const identity={plan:roomId};
export const planOps=op=>[
  op("recommend",recommendFields),
  op("propose",proposal),op("arm",{...proposal,confirm:z.string().regex(/^[a-f0-9]{64}$/),...identity}),
  op("progress"),op("tick",identity),op("pause",identity),op("resume",identity),op("cancel",identity),
  op("decide",{...identity,task:keySchema,note:short}),
];
const active=t=>["reserved","running","unknown"].includes(t.state);
export const inProgress=g=>g.plan && (g.plan.tasks.some(active) || !["cancelled","complete","stopped"].includes(g.plan.status));
const model=t=>["codex","agy"].includes(t.action);
const manual=t=>["human","gemini"].includes(t.action);
const held=t=>[...t.history,...(t.result?[t.result]:[])];
export function totals(plan) {
  const view={seconds:0,reserved:0,tokens:0,heldTokens:0,unknown:0,queueMs:0,retries:0,bytes:plan.bytes,starts:0};
  for(const t of plan.tasks) {
    if(active(t)) {view.reserved+=t.seconds;view.heldTokens+=t.tokens;}
    view.retries+=t.history.length;
    for(const a of held(t)) {
      view.seconds+=a.durationMs/1000;
      view.queueMs+=a.queueMs;
      if(a.started) view.starts++;
      if(a.tokens===null) view.unknown++;
      else view.tokens+=a.tokens;
    }
  }
  return view;
}
const size=value=>Buffer.byteLength(JSON.stringify(value));
export async function preparePlan(env,a) {
  validatePlan({id:env.g.id,goal:env.goal.goal,steps:a.tasks.map(t=>({id:t.id,goal:t.task,
    depends_on:t.after,completion:[t.criteria]}))},{read:[]});
  const tasks=[];
  for(const t of a.tasks) {
    const {s,ctx}=await env.resolve(t.source);
    const remote=!manual(t) && (t.action!=="inspect" || s.location==="server");
    if(remote && (!s.node || !s.board || !t.space || s.location!=="server")) throw Error("请指定获准节点及独立副本");
    if(model(t)!==!!t.tokens) throw Error("模型任务必须有 token 上限，固定操作应为零");
    if(t.placement)await verifyPlacement(env,t,a);
    for(const text of [t.task,t.criteria]) checkSharedFields({text},{projectRoot:ctx.root,extraSecrets:ctx.service.getSecrets?.()||[]});
    tasks.push({...t,alias:s.alias,version:s.version,node:s.node,commit:s.commit,registration:s.registration,
      limit:ctx.policy.team?.parallel??1,device:s.device});
  }
  const plan={revision:env.goal.revision,grant:env.grant,tasks,limitSeconds:a.limitSeconds,limitTokens:a.limitTokens,parallel:a.parallel};
  return {...plan,confirm:digest(plan)};
}
function describe(plan) {
  if(!plan) return null;
  const {grant,...visible}=plan;
  return JSON.parse(JSON.stringify({...visible,usage:totals(plan)}));
}
const target=(env,t)=>env.g.sources.find(s=>s.id===t.source);
async function remote(env,plan,t,action) {
  const s=target(env,t);
  const result=await env.access(s.project,s.board,{op:"node",expected:t.node,action});
  if(result.node!==t.node) throw Error("节点变化");
  plan.bytes+=size(action)+size(result);
  return result;
}
async function close(env,plan,t,result) {
  if(t.result) return;
  if(t.charged) {
    const ctx=await localContext(env.service,target(env,t).project);
    if(!ctx.folder.endsWith(t.registration)) throw Error("项目登记变化，原预算待核对");
    if(result.neverStarted) await releaseUnstartedObjective(ctx,t.request,t.inputHash);
    else await settleOperation(ctx,"job",t.request,{finishedAt:new Date(t.dispatched+result.durationMs).toISOString(),tokens:result.tokens});
  }
  t.result=result;
  t.state=result.status==="passed"?"done":result.status==="cancelled"?"cancelled":"failed";
  if(!plan.cancel && t.state==="failed" && result.status==="failed" && result.unchanged && t.history.length<t.retry) {
    t.history.push(result);
    Object.assign(t,{state:"pending",result:undefined,request:randomUUID(),job:undefined,charged:false,queued:env.time(),epoch:undefined});
  }
}
async function observe(env,p,t,j) {
  if(!j || j.inputHash!==t.inputHash || j.request!==t.request || j.commit!==t.commit || j.node!==t.node || j.space!==t.space ||
    j.check!==t.action || t.job && t.job!==j.id) throw Error("需核对原作业");
  t.job=j.id;
  t.epoch??=j.epoch;
  t.logBytes=j.bytes;
  t.logTotal=j.totalBytes;
  t.logIncomplete=!!j.truncated || !!j.writeError;
  t.checked=env.time();
  t.environment={os:j.os,runtime:j.runtime,tools:j.tools};
  if(["reserved","running","unknown"].includes(j.status)) {
    t.state=j.status;
    if(p.cancel && !j.cancel && t.epoch===j.epoch && j.here && !t.cancelSent) {
      await remote(env,p,t,{kind:"cancel",job:t.job,epoch:t.epoch});
      t.cancelSent=true;
    }
    if(!j.here || t.epoch!==j.epoch) {t.reason="taken";p.paused=true;}
    return;
  }
  if(!j.here || t.epoch!==j.epoch) {t.reason="taken";p.paused=true;}
  await close(env,p,t,{job:j.id,status:j.status,exit:j.exit,unchanged:j.unchanged,started:!!j.started,
    tokens:model(t)?j.tokens??null:0,durationMs:Math.max(0,(j.ended||j.at)-(j.started||j.at)),
    queueMs:t.dispatched-t.queued+Math.max(0,(j.started||j.at)-j.at)});
}
function admit(plan,t,now) {
  const busy=plan.tasks.filter(active);
  if(busy.length>=plan.parallel || busy.filter(x=>x.registration===t.registration).length>=t.limit ||
    t.node && busy.some(x=>x.node===t.node)) return false;
  const u=totals(plan);
  if(u.unknown && model(t) || u.tokens+u.heldTokens+t.tokens>plan.limitTokens ||
    u.seconds+u.reserved+t.seconds>plan.limitSeconds) {
    t.reason="budget";
    return false;
  }
  return !t.next || t.next<=now;
}
async function dispatch(env,p,t) {
  const {s,ctx}=await env.resolve(t.source);
  if(t.placement)await verifyPlacement({...env,resolve:id=>env.recheck(id)},t,p);
  if(t.version!==s.version || t.registration!==s.registration || t.node!==s.node) throw Error("版本不符");
  if(t.action==="inspect") {
    t.dispatched=env.time();
    t.environment={os:process.platform,runtime:process.version};
    if(t.node) {
      const node=await remote(env,p,t,{kind:"inspect",space:t.space});
      if(node.detail.head!==t.commit || node.detail.dirty) throw Error("节点输入与计划不符");
      t.environment={os:node.os,runtime:node.runtime,tools:node.tools};
    }
    return close(env,p,t,{job:t.request,status:"passed",started:true,exit:0,tokens:0,durationMs:env.time()-t.dispatched,queueMs:t.dispatched-t.queued});
  }
  const node=await remote(env,p,t,{kind:"status"});
  if(t.placement&&t.placement.instance!==node.instance)throw Error("节点登记已变化");
  t.checked=env.time();
  t.environment={os:node.os,runtime:node.runtime,tools:node.tools,gpu:node.gpu};
  if(!node.free || !node.actions.includes(t.action) || !node.spaces.some(s=>s.id===t.space && s.status==="ready") ||
     !node.runsLeft || node.maxSeconds<t.seconds) {
    t.reason=!node.free?"busy":"capability";return;
  }
  if(node.gpu && p.tasks.some(x=>active(x) && x.gpu===node.gpu.id)) {t.reason="busy";return;}
  t.gpu=node.gpu?.id;
  t.instance=node.features?.includes("cancelPending")?node.instance:undefined;
  t.watch=!!t.instance && node.features.includes("jobWatch");
  const action={kind:"run",space:t.space,commit:t.commit,request:t.request,check:t.action,seconds:t.seconds,
    ...(t.placement?{needs:t.placement.needs}:{}),
    ...(model(t)?{task:t.task,maxTokens:t.tokens}:{}),...(t.instance?{instance:t.instance}:{})};
  // Hash the same field order and optional values as the node's persisted
  // request. Adding a placement constraint must not change receipt matching.
  const {nodeAction}=await import("./workspace-node.mjs");
  t.inputHash=digest(nodeAction.parse(action));
  t.dispatched=env.time();
  // Persist the intent before either external side effect. Recovery only
  // reconciles this key, even if a crash occurred before the ledger write.
  t.charged=true;
  t.state="reserved";
  await env.save();
  await ctx.recheck();
  try {
    if(!await reserveOperation(ctx,"job",t.request,{rework:t.history.length>0,objective:true,inputHash:t.inputHash,
      heldTokens:t.tokens,heldMs:t.seconds*1000,startedAt:new Date(t.dispatched).toISOString()}))
      throw Error("需核对预算占用");
  } catch(e) {
    if(e.code==="BUDGET") {t.state="pending";t.charged=false;}
    throw e;
  }
  const {job}=await remote(env,p,t,action);
  await observe(env,p,t,job);
}
async function reconcile(env,p,t) {
  const node=await remote(env,p,t,t.watch?{kind:"watch",instance:t.instance,request:t.request}:{kind:"status"});
  if(t.instance && t.instance!==node.instance) throw Error("原节点登记已变化");
  let job=t.watch?node.job:node.jobs.find(j=>j.request===t.request);
  if(!job && !t.job && p.cancel && t.instance && node.features?.includes("cancelPending")) {
    const reply=await remote(env,p,t,{kind:"cancelPending",instance:t.instance,request:t.request,space:t.space,inputHash:t.inputHash});
    const r=reply.closed;
    if(!reply.job && reply.instance===t.instance && r?.instance===t.instance && r.request===t.request &&
      r.inputHash===t.inputHash && r.space===t.space && r.device===t.device) {
      return close(env,p,t,{status:"cancelled",neverStarted:true,started:false,tokens:0,durationMs:0,queueMs:t.dispatched-t.queued});
    }
    job=reply.job;
  }
  return observe(env,p,t,job);
}
export async function advancePlan(env,p) {
  for(const t of p.tasks.filter(active)) {
    try {
      await reconcile(env,p,t);
    } catch {t.state="unknown";}
  }
  for(const t of p.tasks) {
    if(t.state!=="pending") continue;
    if(p.cancel) {t.state="cancelled";continue;}
    if(p.paused) continue;
    const deps=t.after.map(id=>p.tasks.find(other=>other.id===id));
    if(deps.some(d=>["failed","cancelled","blocked"].includes(d.state))) {t.state="blocked";continue;}
    if(deps.some(d=>d.state!=="done")) continue;
    if(manual(t)) {t.reason="human";continue;}
    if(!admit(p,t,env.time())) continue;
    try {
      delete t.reason;
      await dispatch(env,p,t);
    } catch(e) {
      if(active(t)) t.state="unknown";
      else t.reason=/预算/.test(e.message)?"budget":"unavailable";
    }
  }
  const busy=p.tasks.some(active);
  p.status=busy?(p.cancel?"cancelling":p.paused?"paused":"running"):p.cancel?"cancelled":
    p.tasks.every(t=>t.state==="done")?"complete":p.paused?"paused":p.tasks.some(t=>t.state==="pending")?"waiting":"stopped";
  await env.save();
  return describe(p);
}

export async function planAction(env,a) {
  env.time??=Date.now;
  const {g,save}=env;
  let p=g.plan;
  if(a.kind==="recommend")return recommend(env,a);
  if(a.kind==="progress") return describe(p);
  if(a.kind==="propose") return preparePlan(env,a);
  if(a.kind==="arm") {
    if(p?.id===a.plan) {
      if(p.requestHash!==digest(a)) throw Error("同一计划号内容变化");
      return describe(p);
    }
    if(inProgress(g)) throw Error("请先核对原计划");
    if(g.past?.some(old=>old.id===a.plan)) throw Error("历史计划不能重新派发");
    const plan=await preparePlan(env,a);
    if(plan.confirm!==a.confirm) throw Error("计划预览已变化");
    if(p) (g.past??=[]).push(p);
    const at=env.time();
    p=g.plan={...plan,requestHash:digest(a),id:a.plan,at,status:"ready",bytes:0,
      tasks:plan.tasks.map(t=>({...t,state:"pending",request:randomUUID(),history:[],queued:at}))};
    await save();
  } else if(!p || p.id!==a.plan || p.revision!==env.goal.revision) throw Error("计划或修订已变化");
  if(p.grant!==env.grant) throw Error("工作空间权限变化，请先核对原节点");
  const controller=(await env.service.store.settings()).activeController||"agy";
  if(p.controller && p.controller!==controller && a.kind!=="cancel") {
    p.paused=true;
    p.transfer={from:p.controller,to:controller,at:env.time()};
    p.controller=controller;
    await save();
    return advancePlan(env,p);
  }
  p.controller=controller;
  if(a.kind==="pause") p.paused=true;
  if(a.kind==="resume") p.paused=false;
  if(a.kind==="cancel") p.cancel=true;
  if(a.kind==="decide") {
    const t=p.tasks.find(t=>t.id===a.task);
    if(!t || t.state!=="pending" || t.reason!=="human" || p.paused || p.cancel) throw Error("当前步骤不可确认");
    t.state="done";t.note=a.note;
  }
  await save();
  return advancePlan(env,p);
}
