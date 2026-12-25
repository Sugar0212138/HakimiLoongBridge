import path from "node:path";
import {z} from "zod";
import {localContext} from "./harness-admin.mjs";
import {digest,denied,pathSchema} from "./harness-profile.mjs";
import {checkDefinition} from "./harness-checks.mjs";
import {readLedger,budgetView,assertBudget} from "./harness-budget.mjs";
import {manageTeam,teamQueue,desktopTeamKey} from "./team.mjs";
import {integration,prepareTeam} from "./team-worktree.mjs";
import {ownerExited} from "./storage.mjs";
import {codexDriver} from "./parallel-codex.mjs";
import {original,candidates,clean,install} from "./parallel-candidates.mjs";

const hash=z.string().regex(/^[a-f0-9]{64}$/);
const text=z.string().trim().min(1).max(1200);
const lane=z.object({goal:text,write:z.array(pathSchema).min(1).max(12)}).strict();
const planSchema=z.object({mode:z.enum(["split","race","pipeline"]),goal:text,criteria:text,
  a:lane,b:lane,read:z.array(pathSchema).max(24),minutes:z.number().int().min(1).max(1440)}).strict();
const bound={registration:hash},ref={...bound,id:z.string().uuid()};
const command=z.discriminatedUnion("op",[
  z.object({op:z.literal("list"),...bound}).strict(),
  z.object({op:z.literal("preview"),...ref,plan:planSchema}).strict(),
  z.object({op:z.literal("start"),...ref,plan:planSchema,confirm:hash}).strict(),
  ...["status","pause","resume","cancel","recover","diff"].map(op=>z.object({op:z.literal(op),...ref}).strict()),
  z.object({op:z.literal("adopt"),...ref,choice:z.enum(["A","B","AB"]),confirm:hash}).strict(),
]);

async function permission(ctx) {
  const settings=await ctx.service.store.settings();
  if(!ctx.policy.enabled || !ctx.policy.write.length || !ctx.project.allowedSandboxes.includes("workspace-write")
    || !["workspace-write","danger-full-access"].includes(settings.sandbox))
    throw Error("请先在本机授予项目 workspace-write、设置读写范围并检查全局沙箱上限");
  return settings;
}

function policy(ctx,model) {
  const base=ctx.policy.team;
  return {cpu:base?.cpu??2,memoryMiB:base?.memoryMiB??2048,gpus:[],
    parallel:Math.min(base?.parallel??2,2),maxCalls:Math.min(base?.maxCalls??3,3),
    roles:{development:model,review:model},models:[{id:model}]};
}

async function prepare(ctx,req) {
  const settings=await permission(ctx),plan=req.plan;
  const model=settings.model || "default",effort=settings.reasoningEffort;
  const limits=policy(ctx,model);
  if(limits.maxCalls<3) throw Error("本项目团队调用上限不足三次");
  const shared=plan.a.write.filter(p=>plan.b.write.includes(p));
  if(plan.mode==="split" && shared.length) throw Error("分工写入范围不能重叠，请改用竞争或流水线");
  const required=ctx.policy.checks.filter(c=>c.required);
  if(required.some(c=>c.format!=="node-test")) throw Error("此项目含无法在隔离副本安全执行的必需检查，暂不支持并行开发");
  const checks=[];
  for(const c of required) {
    if(c.inputs.some(p=>[...plan.a.write,...plan.b.write].includes(p))) throw Error("独立验收输入不能由开发角色修改");
    checks.push({id:c.id,label:c.label,hash:await checkDefinition(ctx,c)});
  }
  const files=[...new Set([...plan.read,...plan.a.write,...plan.b.write,...required.flatMap(c=>c.inputs)])];
  if(files.length>24 || new Set(files.map(p=>p.normalize("NFC").toLowerCase())).size!==files.length)
    throw Error("请选择不超过 24 份文件，并核对路径大小写");
  const slots=Math.max(1,Math.min(limits.parallel,limits.cpu,limits.memoryMiB));
  limits.parallel=slots;
  const task=(id,role,tree,goal,write,after=[])=>({id,role,tree,goal,write,after,files,
    owner:"codex-"+id,cpu:1,memoryMiB:Math.min(512,Math.floor(limits.memoryMiB/slots)||1)});
  const pipeline=plan.mode==="pipeline";
  const tasks=[task("A","development","A",plan.a.goal,plan.a.write),
    task("B","development",pipeline?"A":"B",plan.b.goal,plan.b.write,pipeline?["A"]:[]),
    task("review","review","review",plan.criteria,[],["A","B"])];
  const inputs=await prepareTeam(ctx,tasks);
  if(inputs.reduce((n,f)=>n+f.text.length,0)>192000) throw Error("请将总输入缩小到 192000 字符以内");
  for(const f of inputs) {
    const source=await original(ctx,f.path);
    if(source.version!==f.version || f.text!==source.text) throw Error("输入文件变化，请重新预览");
  }
  const baseline=digest(inputs);
  const meta={plan,model,effort,controller:settings.activeController,checks,confirm:"",
    project:path.basename(ctx.folder),files};
  meta.confirm=digest([req.id,meta,baseline,ctx.revision]);
  return {meta,baseline,limits,tasks};
}

function status(ctx,r,live) {
  if(!r?.desktop || r.key!==desktopTeamKey(ctx,r.id)) throw denied("未找到本机并行任务");
  const stale=r.revision!==ctx.revision || !ctx.policy.enabled;
  const orphan=r.status==="running" && (r.ownerPid===process.pid?!live.has(r.key):ownerExited(r.ownerPid));
  const uncertain=r.tasks.some(t=>t.status==="uncertain");
  const state=r.adoption?.state || (uncertain || orphan ? "uncertain" :
    r.status==="running" && r.cancel?"cancelling":r.status==="running" && r.held?"paused":r.status);
  const head={id:r.id,state,createdAt:r.createdAt,stale};
  if(stale) return {...head,goal:"项目授权已变更"};
  const {plan,model,controller}=r.desktop;
  return {...head,goal:plan.goal,criteria:plan.criteria,mode:plan.mode,model,controller,
    choice:r.adoption?.choice,calls:r.calls,limits:r.limits,conflicts:integration(r).conflicts.map(c=>c.path),
    tasks:r.tasks.map(t=>({id:t.id,name:t.role==="review"?"独立验收":"Codex "+t.id,goal:t.goal,write:t.write,receipt:t.receipt,status:t.status,
      thread:t.threadId,started:t.started,finished:t.finished,tokens:t.tokens,reason:t.reason,error:t.error,
      summary:t.result?.summary,evidence:t.evidence,checks:t.evidence?undefined:t.checks,files:t.result?.edits.map(e=>e.path)}))};
}

function proof(run,option) {
  const evidence=run.tasks.find(t=>t.role==="review")?.evidence?.find(e=>e.id===option.id);
  if(run.cancel || run.adoption || !["completed","stopped"].includes(run.status) ||
      evidence?.verdict!=="pass" || evidence.hash!==option.hash || !option.diff.length) return null;
  return digest([run.key,run.revision,run.fingerprint,evidence,option.hash]);
}

// One runtime per desktop backend. The queue is durable, the map only owns
// in-flight promises. Reopening a dialog never starts or resumes a model.
export function createParallel(service,engine,options={}) {
  const live=new Map();
  let closing=false;
  async function invoke(project,input) {
    const req=command.parse(input),ctx=await localContext(service,project);
    if(req.registration!==path.basename(ctx.folder)) throw denied("项目登记已变化，请重新打开看板");
    const key=desktopTeamKey(ctx,req.id),queue=teamQueue(service,key);
    if(req.op==="list") {
      const data=(await queue.list()).filter(r=>r.desktop?.project===req.registration).reverse();
      const budget=budgetView(ctx,await readLedger(ctx));
      return {runs:data.map(r=>{
        const {id,state,goal,mode,createdAt,stale}=status(ctx,r,live);
        return {id,state,goal,mode,createdAt,stale};
      }),budget,access:await permission(ctx).then(()=>"",e=>e.message),
        read:ctx.policy.read,write:ctx.policy.write,controller:(await service.store.settings()).activeController};
    }
    const current=await queue.read();
    const guard=async()=>{
      const next=await localContext(service,project);
      if(next.revision!==ctx.revision) throw denied("项目授权已变化");
      await permission(next);
    };
    if(req.op==="preview" || req.op==="start") {
      if(current) {
        if(req.op==="start" && current.fingerprint===req.confirm && digest(current.desktop.plan)===digest(req.plan))
          return status(ctx,current,live);
        throw Error("任务 ID 已使用，请打开原任务或新建");
      }
      const config=await prepare(ctx,req);
      const ledger=await readLedger(ctx),budget=budgetView(ctx,ledger);
      assertBudget(ctx,ledger,"job");
      if(budget.limits.maxJobs-budget.jobs<3) throw Error("任务预算不足三次，请先核对本机预算");
      const verifications=config.meta.checks.length*(req.plan.mode==="race"?2:1);
      if(budget.limits.maxVerifications-budget.verifications<verifications)
        throw Error("独立检查预算不足，请先核对本机预算");
      if(req.op==="preview") return {...config.meta,budget,slots:Math.min(config.limits.parallel,config.limits.cpu)};
      if(req.confirm!==config.meta.confirm) throw Error("文件、授权或任务预览已变化，请重新确认");
      const {adapter}=await import("./adapter-access.mjs");
      await adapter(service.dir,"codex",{mode:"exec"});
      const execute=await codexDriver(engine,options);
      if(closing) throw Error("桌面即将关闭");
      const duplicate=live.get(key);
      if(duplicate) {
        if(duplicate.confirm!==req.confirm) throw Error("任务标识冲突");
        await duplicate.ready;
      } else {
        let ready;
        const started=new Promise(resolve=>{ready=resolve;});
        const desktop={...config,revision:ctx.revision,ready,execute,
          describe:e=>clean(ctx,e.message,300)};
        const job=manageTeam(service,project,{action:"run",id:req.id,tasks:config.tasks},{desktop,beforeAction:guard});
        const admission=Promise.race([started,job]);
        const done=job.finally(()=>live.delete(key));
        done.catch(()=>{}); // A failed owner is shown as uncertain; never replay.
        live.set(key,{ready:admission,done,queue,id:req.id,confirm:req.confirm});
        await admission;
      }
      return status(ctx,await queue.read(),live);
    }
    const view=status(ctx,current,live);
    if(req.op==="status") return view;
    if(req.op==="cancel" || req.op==="recover") {
      if(live.has(key) && req.op==="recover") return view;
      await manageTeam(service,project,{action:req.op,id:req.id},{desktop:{}});
      return status(ctx,await queue.read(),live);
    }
    if(view.stale) throw denied("项目授权已变化");
    await guard();
    if(req.op==="pause" || req.op==="resume") {
      if(view.state==="uncertain") throw Error("请先核对原进程");
      await queue.edit(r=>{
        if(r.status!=="running" || r.cancel) throw Error("任务已结束或正在取消");
        r.held=req.op==="pause";
      });
      return status(ctx,await queue.read(),live);
    }
    if(req.op==="diff") {
      if(current.status==="running") throw Error("请等待执行结束");
      return {options:(await candidates(ctx,current)).map(o=>({id:o.id,diff:o.diff,confirm:proof(current,o)}))};
    }
    const option=(await candidates(ctx,current)).find(o=>o.id===req.choice);
    if(!option || proof(current,option)!==req.confirm) throw Error("请先通过验收并确认本次差异");
    await queue.edit(r=>{
      if(proof(r,option)!==req.confirm) throw Error("此任务已处理或状态变化");
      r.adoption={state:"applying",choice:req.choice};
    });
    try {
      await install(ctx,current,option,guard);
    } catch(e) {
      await queue.edit(r=>{r.adoption.state=e.code==="WORKSPACE_LOCKED"?"busy":"check_files";
        if(r.adoption.state==="busy") delete r.adoption;});
      throw e;
    }
    await queue.edit(r=>{r.adoption.state="adopted";r.adoption.at=Date.now();});
    return status(ctx,await queue.read(),live);
  }
  return {invoke,ids:()=>[...live.values()].map(v=>v.id),async close(abort) {
    closing=true;
    const entries=[...live.values()];
    await Promise.allSettled(entries.map(async e=>{
      await e.ready;
      await e.queue.edit(r=>{if(abort || r.held) r.cancel=true;});
    }));
    await Promise.allSettled(entries.map(e=>e.done));
  }};
}
