import path from "node:path";
import { z } from "zod";
import { atomicJSON,readJSON,withLock } from "./storage.mjs";
import { digest,keySchema,pathSchema,denied,within,relativePath } from "./harness-profile.mjs";
import { localContext } from "./harness-admin.mjs";
import { inspectPath } from "./project-reader.mjs";
import { manageTeam } from "./team.mjs";

const text=z.string().trim().min(1).max(600);
const stage=z.object({id:keySchema,goal:text,files:z.array(pathSchema).min(1).max(24),
  write:z.array(pathSchema).min(1).max(12),check:text,sensitive:z.boolean().default(false)}).strict();
const create=z.object({action:z.literal("create"),id:keySchema,goal:text,level:z.number().int().min(0).max(3),
  milestones:z.array(stage).min(1).max(32),budget:z.object({actions:z.number().int().min(1).max(200),
    seconds:z.number().int().min(1).max(31536000),repeatFailures:z.number().int().min(1).max(10)}).strict()}).strict();
const command=z.discriminatedUnion("action",[
  create,z.object({id:keySchema,action:z.literal("approve"),confirm:z.string()}).strict(),
  z.object({id:keySchema,action:z.literal("switch"),model:keySchema}).strict(),
  ...["status","run","pause","takeover","resume","cancel","rollback"].map(action=>z.object({id:keySchema,action:z.literal(action)}).strict())
]);
const final=new Set(["completed","stopped","cancelled","advice"]);
const snapshot=(g,clock)=>{
  const elapsed=Math.max(0,(g.finished??clock())-g.started),spent={...g.spent,elapsedMs:elapsed};
  const remaining={actions:g.budget.actions-spent.actions,seconds:Math.max(0,g.budget.seconds-elapsed/1000)};
  const stage=g.milestones[g.position];
  const outstanding=g.milestones.length-g.position;
  const minimumActions=g.level===0 ? 0:Math.max(0,(g.level===1 ? outstanding*2-Number(!!g.planned) : outstanding)-Number(!!g.pending));
  const suggestions=g.level===0 ? g.milestones.map(m=>m.id+" · 先核对 "+m.files.join("、")+
    "，再按「"+m.check+"」验证「"+m.goal+"」"+(m.sensitive?"。操作前需单独确认":"")):undefined;
  return {...g,spent,remaining,suggestions,forecast:{minimumActions,
    meanActionMs:g.reports.length?Math.round(g.reports.reduce((n,r)=>n+r.elapsedMs,0)/g.reports.length):null,
    shortfall:remaining.actions<minimumActions},next:g.pending?.id || stage?.id || null,
    decision:g.status==="approval"?stage?.goal:g.status==="decision"?g.reports.at(-1)?.summary:null};
};

async function sources(ctx,plan) {
  const versions={};
  if (new Set(plan.milestones.map(m=>m.id)).size!==plan.milestones.length) throw Error("重复里程碑");
  for (const m of plan.milestones) {
    if (m.write.some(p=>!m.files.includes(p) || plan.level>0 && !within(ctx.policy.write,p))) throw denied();
    for(const p of m.files) {
      if (relativePath(p)!==p) throw denied();
      versions[p]=(await inspectPath(ctx,p)).version;
    }
  }
  return digest(versions);
}

function stop(g,reason,clock) {
  g.status="stopped";g.reason=reason;g.finished=clock();
}
function bound(g,clock) {
  if (clock()>=g.started+1000*g.budget.seconds) stop(g,"time",clock);
  else if(g.spent.actions>=g.budget.actions) stop(g,"actions",clock);
}
function nextRequest(g,clock) {
  if(g.status==="quota") {
    bound(g,clock);
    if(g.status==="quota" && clock()>=g.retryAt) g.status="ready";
  }
  if(g.status!=="ready") return;
  bound(g,clock);
  if (g.status!=="ready") return;
  const s=g.milestones[g.position],plan=g.level===1 && !g.planned;
  if(!plan && (s.sensitive || g.level===1) && !g.approved) {
    g.confirm=digest([g.key,g.sources,g.position,g.spent.actions,s]);
    g.status="approval";return;
  }
  const id="goal-"+digest([g.key,g.spent.actions]).slice(0,40);
  const base={files:s.files,cpu:1,memoryMiB:128,owner:s.id};
  const tasks=plan?[{...base,id:"plan",role:"planning",goal:g.goal+" / "+s.goal}]:[
    {...base,id:"build",role:"development",tree:"candidate",write:s.write,
      goal:(s.goal+(g.feedback?"\n上次验证未通过 · "+g.feedback:"")).slice(0,1200)},
    {...base,id:"check",role:"testing",tree:"candidate",after:["build"],goal:s.check}
  ];
  g.spent.actions++;
  g.approved=false;
  g.pending={id,started:clock(),milestone:s.id,plan};
  g.status="running";
  return {action:"run",id,tasks};
}

function checkpoint(g,r,clock) {
  const pending=g.pending;
  if (!r || r.status==="running" || r.tasks?.some(t=>t.status==="uncertain")) {
    if(!r || r?.tasks?.some(t=>t.status==="uncertain")) g.status="uncertain";
    return;
  }
  if(!r.tasks) {stop(g,"revoked",clock);return;}
  const m=g.milestones[g.position],last=r.tasks.at(-1),waiting=r.tasks.find(t=>t.result?.deferSeconds);
  const report={...pending,elapsedMs:Math.max(0,clock()-pending.started),status:r.status,summary:last.result?.summary,
    receipts:r.tasks.map(t=>({id:t.receipt,role:t.role,model:t.model,status:t.status,reason:t.reason}))};
  g.reports.push(report);
  g.spent.calls+=r.tasks.filter(t=>t.childPid).length;
  delete g.pending;
  if(g.status==="cancelled") return;
  if (clock()>=g.started+1000*g.budget.seconds) {stop(g,"time",clock);return;}
  if(waiting) {
    g.status="quota";g.retryAt=clock()+waiting.result.deferSeconds*1000;g.waitingRole=waiting.role;return;
  }
  if(r.status!=="completed") {
    stop(g,r.tasks.find(t=>t.reason)?.reason || "interrupted",clock);return;
  }
  if(pending.plan) {g.planned=true;g.status="ready";return;}
  report.verdict=last.result?.verdict;
  if(!report.verdict || report.verdict==="decision") {g.status="decision";return;}
  if(report.verdict==="fail") {
    // Varying model prose must not reset the same failed acceptance gate.
    const key=digest([m.id,m.check]);
    g.failures[key]=(g.failures[key]||0)+1;
    if(g.level<3) stop(g,"verification",clock);
    else if(g.failures[key]>=g.budget.repeatFailures) stop(g,"repeated_failure",clock);
    else {g.feedback=report.summary.slice(0,400);g.status="ready";}
    return;
  }
  g.candidate=pending.id;
  g.candidates.push(g.candidate);
  g.position++;
  g.feedback=null;g.planned=false;
  g.status=g.position===g.milestones.length?"completed":"ready";
  if(g.status==="completed") g.finished=clock();
}

export async function manageGoal(service,project,input,{clock=Date.now}={}) {
  const req=command.parse(input);
  const ctx=await localContext(service,project);
  const key=digest([ctx.folder,req.id]),file=path.join(ctx.folder,"goals",key+".json");
  const read=()=>readJSON(file,null);
  const change=fn=>withLock(file,async()=>{
    const g=await read();
    if(!g) throw denied("目标不存在");
    const out=await fn(g);
    await atomicJSON(file,g);
    return out;
  });
  const authorized=(state,current)=>current.policy.enabled && current.policy.autonomy?.maxLevel>=state.level &&
    current.revision===state.revision && (!state.level || current.policy.team);
  if(req.action==="create") return withLock(file,async()=>{
    const old=await read();
    if(old && old.fingerprint!==digest(req)) throw Error("目标已绑定，升级或修改范围需显式批准新目标");
    const g=old || {...req,key,revision:ctx.revision,fingerprint:digest(req),started:clock(),position:0,
      status:req.level?"ready":"advice",spent:{actions:0,calls:0},reports:[],failures:{},candidates:[],candidate:null};
    if(!authorized(g,ctx)) throw denied("等级或项目授权不足");
    if(!old) {
      g.sources=await sources(ctx,g);
      await atomicJSON(file,g);
    }
    return snapshot(g,clock);
  });
  let current=await read();
  if(!current) throw denied("未找到当前登记的目标");
  if(!authorized(current,ctx) && req.action!=="cancel") {
    return {id:req.id,status:"stopped",reason:"revoked",receipts:current.reports.map(r=>r.id),pending:current.pending?.id};
  }
  if(req.action==="status") return snapshot(current,clock);
  if(req.action!=="run") {
    let cancel;
    const result=await change(g=>{
      if(req.action==="rollback") {
        const index=g.candidates.indexOf(g.candidate);
        if(index<1 || g.pending) throw Error("没有可回退的已验候选");
        g.candidate=g.candidates[index-1];
      } else if(!final.has(g.status)) {
        if(req.action==="cancel") {cancel=g.pending?.id;g.status="cancelled";g.finished=clock();}
        else if(req.action==="pause" || req.action==="takeover") {
          if(!g.held) g.held=g.status;
          g.status=req.action==="pause"?"paused":"taken_over";
        } else if(req.action==="resume" && g.held) {
          g.status=g.held;delete g.held;
        } else if(req.action==="approve" && g.status==="approval" && req.confirm===g.confirm) {
          g.approved=true;g.status="ready";delete g.confirm;
        } else if(req.action==="switch" && g.status==="quota" && g.waitingRole==="development" &&
            ctx.policy.autonomy.switchModels.includes(req.model) && ctx.policy.team.models.some(m=>m.id===req.model)) {
          g.model=req.model;g.status="ready";
        } else throw Error("动作未获准或目标状态已变化");
      }
      return snapshot(g,clock);
    });
    if(cancel) await manageTeam(service,project,{action:"cancel",id:cancel}).catch(()=>{});
    return authorized(current,ctx)?result:{id:req.id,status:"cancelled"};
  }

  for (;;) {
    const action=await change(async g=>{
      if(final.has(g.status) || g.held) return null;
      if(!authorized(g,await localContext(service,project))) {stop(g,"revoked",clock);return null;}
      if(g.pending) return {id:g.pending.id,action:"recover"};
      if(await sources(ctx,g)!==g.sources) {stop(g,"source_changed",clock);return null;}
      return nextRequest(g,clock);
    });
    if(!action) break;
    const beforeAction=async()=>{
      const g=await read();
      if((g.status!=="running" && g.held!=="running" || g.status==="cancelled") || g.pending?.id!==action.id || clock()>=g.started+g.budget.seconds*1000 ||
         !authorized(g,await localContext(service,project))) throw denied();
      // Keep the current role's receipt. No dependent role may start on hold.
      return {held:!!g.held};
    };
    const result=await manageTeam(service,project,action,{beforeAction,developmentModel:current.model}).catch(()=>null);
    const again=await change(g=>{
      if(g.pending?.id!==action.id || g.held) return false;
      checkpoint(g,result,clock);
      return g.status==="ready";
    });
    if(!again) break;
  }
  current=await read();
  return authorized(current,await localContext(service,project))?snapshot(current,clock):{id:req.id,status:"stopped",reason:"revoked"};
}
