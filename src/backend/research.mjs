import path from "node:path";
import { z } from "zod";
import { atomicJSON, now, readJSON, withLock } from "./storage.mjs";
import { denied,digest,keySchema,pathSchema } from "./harness-profile.mjs";
import { Conditions,saveMemory,rawMeasurement,ExperimentSchema } from "./project-memory.mjs";
import { inspectPath,readText } from "./project-reader.mjs";
import { runCheck,checkDefinition,workspaceVersion } from "./harness-checks.mjs";
import { reserveOperation,startOperation,settleOperation } from "./harness-budget.mjs";
import { loadEvidence } from "./harness-evidence.mjs";

const label=z.string().trim().min(1).max(180);
const amount=z.number().finite().min(0);
const value=z.union([z.number().finite(),keySchema]);
export const Study=z.object({
  id:keySchema,name:label,hypothesis:label,axis:keySchema,baseline:value,values:z.array(value).min(1).max(100),
  algorithm:pathSchema,input:pathSchema,reference:pathSchema,conditions:Conditions,
  tolerance:amount,minImprovement:amount.max(1),maxVariation:amount.max(1),
  budget:z.object({runs:z.number().int().min(1).max(101),seconds:z.number().positive().finite().max(86400),
    cost:z.number().int().nonnegative().safe()}).strict(),
  stopOnGain:z.boolean().optional(),
  evidence:z.object({job_id:keySchema,evidence_id:keySchema}).strict().optional()
}).strict().refine(s=>new Set([s.baseline,...s.values]).size===s.values.length+1,"基线和候选不能重复");
const array=z.array(z.number().finite()).min(1).max(4096);
const measurement=z.object({
  phase:z.enum(["accuracy","timing"]),conditions:Conditions,value,values:array.optional(),
  measured_device:label.optional(),samples:z.array(z.number().finite().positive()).max(1000).optional()
}).strict();

export function statistics(values) {
  const sorted=values.slice().sort((a,b)=>a-b),i=sorted.length>>1;
  const median=sorted.length%2 ? sorted[i]:sorted[i-1]/2+sorted[i]/2;
  return {median,variation:(sorted.at(-1)-sorted[0])/median,min:sorted[0],max:sorted.at(-1)};
}

export function decide(trial,base,plan) {
  if (trial.max_error>plan.tolerance) return "inaccurate";
  if (trial.variation>plan.maxVariation) return "unstable";
  if (!base) return "baseline";
  if (trial.median>=base.median || 1-trial.median/base.median<plan.minImprovement) return "no_gain";
  return trial.max<base.min ? "keep":"overlap";
}

async function approvedFiles(ctx,plan,runner) {
  const rows=[];
  for (const p of new Set([plan.algorithm,plan.input,plan.reference,...runner.inputs])) {
    const info=await inspectPath(ctx,p);
    rows.push({path:info.rel,version:info.version});
  }
  if (rows.length>16) throw Error("请收窄实验关联文件范围");
  return rows;
}

async function link(ctx,plan,version) {
  if (!plan.evidence) return;
  const job=(await ctx.service.store.jobs()).find(j=>j.jobId===plan.evidence.job_id && j.projectId===ctx.project.id &&
    j.changeRequest?.revision===ctx.revision);
  const row=job && await loadEvidence(ctx,job);
  if(!row || row.evidence_id!==plan.evidence.evidence_id || row.version!==version || row.status!=="passed" ||
      !row.review || !row.changed_files.includes(plan.algorithm)) throw Error("未找到同版本已验收的算法变更");
  return {...plan.evidence,work_order_id:row.work_order_id,round:row.round,requirements:job.changeRequest.requirements || []};
}

async function archive(ctx,state,trial,raw,folder) {
  const {plan,files}=state;
  const fileVersion=p=>files.find(r=>r.path===p).version;
  const id="run-"+digest([state.key,trial.value]).slice(0,32);
  const ref=plan.conditions.mode+"/"+plan.id+"/"+id;
  const hash=digest(raw);
  const experiment={name:plan.name,code_version:fileVersion(plan.algorithm),input_version:fileVersion(plan.input),
    environment:{device:plan.conditions.device,driver:plan.conditions.driver},parameters:{axis:plan.axis},
    metrics:[{name:"max_error",value:trial.max_error,unit:"absolute"},
      ...(trial.samples?[{name:"runtime",value:trial.median,unit:"ms"}]:[])],
    outcome:!trial.samples || trial.decision==="unstable"?"failed":"passed",evidence:ref,
    protocol:{...plan.conditions,hypothesis:trial.hypothesis.slice(0,180),tolerance:plan.tolerance,
      reference_version:fileVersion(plan.reference),max_error:trial.max_error,variation:trial.variation??null,
      samples:trial.samples || [],raw_hash:hash,axis:plan.axis,axis_value:trial.value,baseline_id:state.trials[0]?.experiment_id || id,
      decision:trial.decision,requirement_ids:state.origin?.requirements.map(r=>r.requirement_id)}};
  await atomicJSON(path.join(folder,id+".json"),{id,hash,raw,study:plan.id,version:state.version,origin:state.origin,
    experiment_hash:digest(ExperimentSchema.parse(experiment)),files});
  await saveMemory(ctx,{kind:"experiment",title:(plan.name+" · "+plan.axis+"="+trial.value).slice(0,180),
    body:trial.hypothesis+" · "+trial.decision,source:ref,files:files.map(f=>f.path),experiment},
    {id,generated:true,privateOnly:true});
  Object.assign(trial,{experiment_id:id,evidence:ref,raw_hash:hash});
}

export async function optimize(ctx,input) {
  if(!ctx.local || !ctx.policy.enabled || !ctx.policy.research) throw denied("请先在本机登记实验程序");
  await ctx.recheck();
  const plan=Study.parse(input),{runner,costPerPhase}=ctx.policy.research;
  const key=digest(plan);
  const folder=path.join(ctx.folder,"research",plan.conditions.mode,plan.id);
  const file=path.join(folder,"study.json");
  return withLock(file,async()=>{
    const old=await readJSON(file,null);
    const files=await approvedFiles(ctx,plan,runner);
    const definition=await checkDefinition(ctx,runner);
    if (old) {
      if (old.key!==key) throw Error("同一实验标识已绑定不同条件");
      let stale=!!old.stale || old.definition!==definition || digest(old.files)!==digest(files);
      for (const trial of old.trials) {
        if (!await rawMeasurement(ctx,trial.evidence,trial.experiment_id,trial.raw_hash)) stale=true;
      }
      return {...old,stale,...(stale && {recommended:[],hardware_claim:false})};
    }
    const reference=array.parse(JSON.parse(await readText(ctx,await inspectPath(ctx,plan.reference))));
    const owner="study-"+key.slice(0,32);
    const lock=await ctx.service.workspaceLocks.acquire({workspaceDir:ctx.root,jobId:owner,controller:"local-cli"});
    let hold=false;
    const started=performance.now(),allowed=plan.budget,spent={phases:0,runs:0,cost:0};
    const state={key,plan,files,definition,spent,status:"running",started_at:now(),trials:[],recommended:[],hardware_claim:false};
    const save=()=>atomicJSON(file,state);
    const remaining=()=>allowed.seconds*1000-(performance.now()-started);
    const stop=reason=>{state.stop=reason;throw Error(reason);};
    async function guard() {
      await ctx.recheck();
      if (definition!==await checkDefinition(ctx,runner) || digest(files)!==digest(await approvedFiles(ctx,plan,runner)) ||
          (await workspaceVersion(ctx)).version!==state.version) stop("changed_inputs");
      if(remaining()<1) stop("time");
    }
    async function phase(name,candidate) {
      await guard();
      if (spent.cost+costPerPhase>allowed.cost) stop("cost");
      const id=owner+"-"+spent.phases;
      if(!await reserveOperation(ctx,"verification",id,{jobId:owner,round:spent.runs})) stop("unknown_receipt");
      try {
        await startOperation(ctx,"verification",id);
        state.pending={id,phase:name,value:candidate};
        spent.phases++;spent.cost+=costPerPhase;
        await save();
        if (remaining()<1) stop("time");
        const measurementRequest={phase:name,axis:plan.axis,value:candidate,conditions:plan.conditions,
          algorithm:plan.algorithm,input:plan.input};
        const result=await runCheck(ctx,runner,{measurement:measurementRequest,
          signal:AbortSignal.timeout(Math.max(1,Math.floor(remaining()))),
          onSpawn:async childPid=>{
            if(!await ctx.service.workspaceLocks.update(lock.lockId,{childPid})) throw Error("实验锁已丢失");
          }});
        if (result.unconfirmed) {
          hold=true;
          await ctx.service.workspaceLocks.update(lock.lockId,{cancelUnconfirmed:true});
          stop("unconfirmed");
        }
        if (remaining()<1 || result.timed_out) stop("time");
        if (result.status!=="passed" || !result.sample) stop(result.blocker || "measurement_failed");
        const data=measurement.parse(JSON.parse(result.sample));
        if (plan.conditions.mode==="gpu" && data.measured_device!==plan.conditions.device) stop("unverified_device");
        if (data.value!==candidate || data.phase!==name) stop("wrong_sample");
        state.differences=Object.keys(plan.conditions).filter(k=>data.conditions[k]!==plan.conditions[k]);
        if(state.differences.length) stop("incomparable");
        await guard();
        delete state.pending;
        return data;
      } finally { await settleOperation(ctx,"verification",id,{uncertainEnd:hold}); }
    }
    try {
      state.version=(await workspaceVersion(ctx)).version;
      state.origin=await link(ctx,plan,state.version);
      await save();
      for(const candidate of [plan.baseline,...plan.values]) {
        if (spent.runs>=allowed.runs) stop("runs");
        const trial={value:candidate,hypothesis:plan.hypothesis+" · "+plan.axis+"="+candidate};
        const accuracy=await phase("accuracy",candidate);
        spent.runs++;
        if (accuracy.values?.length!==reference.length || accuracy.samples) stop("invalid_reference");
        trial.max_error=Math.max(...accuracy.values.map((v,i)=>Math.abs(v-reference[i])));
        const raw={accuracy};
        if (trial.max_error<=plan.tolerance) {
          raw.timing=await phase("timing",candidate);
          if (raw.timing.values || raw.timing.samples?.length!==plan.conditions.repeats) stop("invalid_repeats");
          trial.samples=raw.timing.samples;
          Object.assign(trial,statistics(trial.samples));
        }
        trial.decision=decide(trial,state.trials[0],plan);
        await archive(ctx,state,trial,raw,folder);
        state.trials.push(trial);
        if (trial.decision==="keep") state.recommended.push(candidate);
        await save();
        if (state.trials.length===1 && trial.decision!=="baseline") stop("invalid_baseline");
        if (plan.stopOnGain && trial.decision==="keep") stop("target_met");
      }
      state.status="completed";
    } catch(err) {
      state.status="stopped";
      state.stop??=/预算/.test(err.message)?"project_budget":err.code==="FORBIDDEN"?"permission":"unverified";
    } finally {
      if(!hold) await ctx.service.workspaceLocks.release({lockId:lock.lockId});
    }
    if (["changed_inputs","permission","unknown_receipt","unconfirmed","unverified"].includes(state.stop)) {
      state.stale=true;
      state.recommended=[];
    }
    state.hardware_claim=plan.conditions.mode==="gpu" && state.recommended.length>0;
    state.finished_at=now();
    state.elapsed_ms=Math.round(performance.now()-started);
    await save();
    return state;
  });
}
