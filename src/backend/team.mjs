import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { digest,denied } from "./harness-profile.mjs";
import { withLock,atomicJSON,readJSON,ownerExited } from "./storage.mjs";
import { localContext } from "./harness-admin.mjs";
import { readLedger,reserveOperation,startOperation,settleOperation } from "./harness-budget.mjs";
import { runCheck } from "./harness-checks.mjs";
import { TeamRequest,prepareTeam,materialize,adapterCheck,treeDir,roleInput,applyRole,integration } from "./team-worktree.mjs";

const active=t=>["running","uncertain"].includes(t.status);
function resources(tasks) {
  const live=tasks.filter(active);
  return {cpu:live.reduce((n,t)=>n+t.cpu,0),memoryMiB:live.reduce((n,t)=>n+t.memoryMiB,0),
    gpus:live.flatMap(t=>t.gpu?[t.gpu]:[]),parallel:live.length};
}
function terminal(run) {
  if(run.tasks.some(t=>active(t)||t.status==="pending")) return;
  run.status=run.cancel?"cancelled":run.tasks.every(t=>t.status==="completed")?"completed":"stopped";
}
function display(ctx,r) {
  if (!r) throw denied("未找到调度请求");
  if (r.revision!==ctx.revision || !ctx.policy.enabled || (!ctx.policy.team && !r.desktop))
    return {id:r.id,status:"authorization_changed",resources:resources(r.tasks)};
  return {...r,resources:resources(r.tasks),...integration(r)};
}
function allocate(all,run,policy,available) {
  const busy=resources(all.flatMap(r=>r.tasks)),jobs=[];
  const limits=all.filter(r=>r.tasks.some(active)).map(r=>r.limits).concat(policy);
  for(const t of run.tasks) {
    if(t.status!=="pending") continue;
    if (run.cancel) {t.status="cancelled";continue;}
    const deps=run.tasks.filter(d=>t.after.includes(d.id));
    if(deps.some(d=>d.status==="pending" || active(d))) continue;
    const survivingAlternative=run.desktop?.plan.mode==="race" && t.role==="review" && deps.some(d=>d.status==="completed");
    const reason=!survivingAlternative && deps.some(d=>d.status!=="completed" || d.result?.deferSeconds)?"dependency":
      !policy.models.some(m=>m.id===t.model)?"model":
      t.cpu>policy.cpu || t.memoryMiB>policy.memoryMiB || (t.gpu && !policy.gpus.includes(t.gpu))?"resources":
      run.calls>=policy.maxCalls || jobs.length>=available?"budget":null;
    if(reason) {Object.assign(t,{status:"blocked",reason});continue;}
    if(limits.some(l=>busy.parallel>=l.parallel || busy.cpu+t.cpu>l.cpu || busy.memoryMiB+t.memoryMiB>l.memoryMiB) ||
        t.gpu && busy.gpus.includes(t.gpu)) continue;
    Object.assign(t,{status:"running",started:Date.now()});
    jobs.push(t.id);
    busy.cpu+=t.cpu;busy.memoryMiB+=t.memoryMiB;busy.parallel++;
    if(t.gpu) busy.gpus.push(t.gpu);
    run.calls++;
  }
  terminal(run);
  return jobs;
}

// The desktop driver is supplied by the trusted caller, never parsed from a
// team request. Separate keys keep CLI, autonomous and desktop receipts apart.
export const desktopTeamKey=(ctx,id)=>digest([ctx.folder,"desktop",id]);
export function teamQueue(service,key) {
  const file=path.join(service.dir,"team-queue.json");
  const edit=fn=>withLock(file,async()=>{
    const all=await readJSON(file,[]);
    const row=all.find(r=>r.key===key);
    const before=row?.desktop && JSON.stringify(row);
    const result=await fn(row,all);
    if(!before || before!==JSON.stringify(row)) await atomicJSON(file,all);
    return result;
  });
  const list=()=>readJSON(file,[]);
  return {edit,list,read:async()=> (await list()).find(r=>r.key===key)};
}

export async function manageTeam(service,project,input,{developmentModel,beforeAction,desktop}={}) {
  const req=TeamRequest.parse(input),ctx=await localContext(service,project);
  const policy=desktop?.limits || ctx.policy.team,key=desktop ? desktopTeamKey(ctx,req.id) : digest([ctx.folder,req.id]);
  const {edit,read}=teamQueue(service,key);
  const guard=async()=>{
    const state=await beforeAction?.();
    const current=await localContext(service,project);
    if(developmentModel && !current.policy.autonomy?.switchModels.includes(developmentModel)) throw denied();
    if(!policy || !ctx.policy.enabled || current.revision!==ctx.revision ||
        (desktop && desktop.revision!==current.revision)) throw denied("团队配置不可用或授权已变化");
    return state;
  };
  if(req.action==="status") return display(ctx,await read());
  if(req.action==="cancel" || req.action==="recover") return edit(async r=>{
    if(!r) throw denied();
    if(req.action==="cancel" && r.status==="running") r.cancel=true;
    const exited=service.isExited || ownerExited;
    for(const t of r.tasks) {
      const gone=exited(r.ownerPid);
      if ((gone || r.cancel) && t.status==="pending") Object.assign(t,{status:"cancelled",reason:"stopped"});
      if (!active(t) || !gone && t.status!=="uncertain") continue;
      // An unknown child may outlive the owner. Never free that reservation
      // on a heartbeat timeout, or send the same request a second time.
      if(!t.childPid || !exited(t.childPid)) {t.status="uncertain";continue;}
      if(r.desktop && t.verification) await settleOperation(ctx,"verification",t.verification,{tokens:0,uncertainEnd:true});
      await settleOperation(ctx,"job",t.receipt,{uncertainEnd:true}).catch(()=>{});
      await service.workspaceLocks.listActive({prune:true});
      Object.assign(t,{status:"failed",reason:"interrupted",finished:Date.now()});
    }
    terminal(r);
    return display(ctx,r);
  });
  await guard();
  const fingerprint=desktop ? desktop.meta.confirm : developmentModel?digest([req,developmentModel]):digest(req);
  const prior=await read();
  if(prior) {
    if(prior.fingerprint!==fingerprint) throw Error("请求标识已绑定其他任务");
    return display(ctx,prior);
  }
  const inputs=await prepareTeam(ctx,req.tasks);
  if(desktop && digest(inputs)!==desktop.baseline) throw Error("预览后输入文件已变化，请重新核对");
  const created=await edit(async(r,all)=>{
    if(r) {
      if(r.fingerprint!==fingerprint) throw Error("请求标识冲突");
      return false;
    }
    await guard();
    const {cpu,memoryMiB,parallel}=policy;
    const run={key,id:req.id,fingerprint,revision:ctx.revision,ownerPid:process.pid,status:"running",calls:0,
      ...(desktop && {desktop:desktop.meta,createdAt:Date.now()}),
      limits:{cpu,memoryMiB,parallel},baseline:digest(inputs),versions:Object.fromEntries(inputs.map(f=>[f.path,f.version])),
      hashes:Object.fromEntries(inputs.map(f=>[f.path,digest(f.text)])),
      tasks:req.tasks.map(t=>({...t,model:(t.role==="development" && developmentModel) || policy.roles[t.role] || null,receipt:"role-"+digest([key,t.id]),status:"pending"}))};
    await materialize(ctx,run,inputs);
    all.push(run);
    return true;
  });
  if(!created) return display(ctx,await read());
  desktop?.ready?.();
  async function execute(run,t) {
    let lock,charged=false,uncertain=false,tokens,final={status:"failed",reason:"process"};
    const controller=new AbortController();
    let checking=false;
    const poll=async()=>{
      if(checking) return;
      checking=true;
      try {
        if((await read())?.cancel) controller.abort();
        await guard();
      } catch {controller.abort();}
      finally {checking=false;}
    };
    const timer=setInterval(poll,desktop ? 1000 : 150);
    try {
      const checked=desktop ? null : await adapterCheck(ctx,t);
      const dir=treeDir(ctx,run,t.tree);
      if(t.write.length) lock=await service.workspaceLocks.acquire({workspaceDir:dir,jobId:t.receipt,controller:"local-cli"});
      const payload=await roleInput(ctx,run,t);
      await guard();
      if((await read()).cancel) {final={status:"cancelled"};return;}
      charged=await reserveOperation(ctx,"job",t.receipt,{team:key});
      if(!charged) {final={status:"blocked",reason:"duplicate"};return;}
      await startOperation(ctx,"job",t.receipt);
      const update=props=>edit(r=>Object.assign(r.tasks.find(s=>s.id===t.id),props));
      const controls={signal:controller.signal,onSpawn:async childPid=>{
        await update({childPid});
        if(lock && !await service.workspaceLocks.update(lock.lockId,{childPid})) throw Error("workspace lock lost");
      }};
      const outcome=desktop ? await desktop.execute({ctx,run,t,payload,dir,controls,update,guard})
        : await runCheck({...ctx,root:dir},checked,{...controls,roleInput:payload});
      if(desktop) tokens=outcome.tokens;
      if(outcome.unconfirmed) {
        uncertain=true;
        if(lock) await service.workspaceLocks.update(lock.lockId,{cancelUnconfirmed:true});
        final={status:"uncertain",reason:"unknown_exit"};return;
      }
      if(controller.signal.aborted || (await read()).cancel) {final={status:"cancelled"};return;}
      if(outcome.status!=="passed") return;
      await guard();
      await roleInput(ctx,run,t);
      const result=await applyRole(ctx,run,t,outcome.reply).catch(()=>null);
      if(!result) {final={status:"failed",reason:"invalid_result"};return;}
      tokens=desktop ? outcome.tokens : result.tokens;
      final={status:"completed",result,...(desktop && {evidence:outcome.evidence})};
    } catch (e) {
      if (desktop && e.cancelConfirmed===false) {
        uncertain=true;
        if(lock) await service.workspaceLocks.update(lock.lockId,{cancelUnconfirmed:true,childPid:e.childPid});
        final={status:"uncertain",reason:"unknown_exit"};
      } else if(desktop && controller.signal.aborted) final={status:"cancelled"};
      else final={status:"blocked",reason:/预算/.test(e.message)?"budget":e.code==="WORKSPACE_LOCKED"?"conflict":"authorization_or_input",
        ...(desktop && {error:desktop.describe(e)})};
    } finally {
      clearInterval(timer);
      if(charged) await settleOperation(ctx,"job",t.receipt,{tokens,uncertainEnd:uncertain});
      if(lock && !uncertain) await service.workspaceLocks.release({lockId:lock.lockId});
      await edit(r=>{
        Object.assign(r.tasks.find(s=>s.id===t.id),final,{finished:Date.now()});
        terminal(r);
      });
    }
  }
  const pending=new Set();
  while(true) {
    const {run,jobs}=await edit(async(r,all)=>{
      let state;
      try {state=await guard();} catch {r.cancel=true;}
      if(r.tasks.some(t=>t.status==="uncertain")) r.cancel=true;
      if ((state?.held || r.held) && !r.cancel) return {run:r,jobs:[]};
      const available=ctx.policy.budget.maxJobs-(await readLedger(ctx)).jobs;
      return {run:r,jobs:allocate(all,r,policy,available)};
    });
    for(const id of jobs) {
      const operation=execute(run,run.tasks.find(t=>t.id===id)).finally(()=>pending.delete(operation));
      pending.add(operation);
    }
    if(pending.size) await Promise.race(pending);
    else if(run.status!=="running" || run.tasks.some(t=>t.status==="uncertain")) break;
    else await delay(desktop ? 750 : 150);
  }
  return display(await localContext(service,project),await read());
}
