import {paperDigest} from "./literature-evidence.mjs";
import path from "node:path";
import {digest} from "./harness-profile.mjs";
import {checkDefinition,workspaceVersion} from "./harness-checks.mjs";
import {Conditions,compareExperimentRows,rawMeasurement,searchMemory} from "./project-memory.mjs";
import {Study,statistics,decide} from "./research.mjs";
import {inspectPath,readText} from "./project-reader.mjs";
import {readJSON} from "./storage.mjs";
import {redactText} from "./redactor.mjs";

// This bound follows from the supplied hypotheses. No observation or
// literature result is used to infer an upper bound on omitted power.
export function omissionBound({keep,omit,samePaths,incoherent}) {
  if(!Number.isFinite(keep) || keep<=0 || !Number.isFinite(omit) || omit<0)
    throw Error("保留功率必须为正，省略功率上限必须非负");
  const limits="只覆盖同一批已枚举路径的非相干功率求和。不覆盖未枚举路径，不能直接约束 RMS 时延扩展误差。";
  if(!samePaths || !incoherent) return {applicable:false,limits};
  const ratio=omit/keep;
  const log=Number.isFinite(ratio)?Math.log1p(ratio):Math.log(omit)-Math.log(keep);
  return {applicable:true,keep,omit,boundDb:10*log/Math.LN10,limits};
}

async function paperReceipt(ctx,id) {
  if(!id) return {status:"none"};
  const missing={status:"unverified"};
  const job=(await ctx.service.readJobs()).find(j=>j.jobId===id && j.projectId===ctx.project.id &&
    ctx.project.registrationId && j.registrationId===ctx.project.registrationId && j.cwd===ctx.root);
  if(job?.status!=="succeeded" || !job.literature?.pdf || !job.paperVersion || !job.evidencePacket ||
     !job.evidencePacket.citations.length || job.evidencePacket.citations.some(c=>!job.evidencePages?.includes(c.page))) return missing;
  // Hash only an authorized original. Do not launch the PDF reader or
  // retrieve an old cached copy when the original is absent.
  const info=await inspectPath(ctx,job.literature.pdf);
  const {version}=await paperDigest(info.file,{expected:info.stat});
  if(version!==job.paperVersion || (await inspectPath(ctx,info.rel)).version!==info.version) return missing;
  const clean=text=>redactText(text,{projectRoot:ctx.root,extraSecrets:ctx.service.getSecrets?.()||[],maxChars:320});
  return {status:"reference",job:id,path:info.rel,version:job.paperVersion,
    citations:job.evidencePacket.citations.map(c=>({page:c.page,locator:clean(c.locator)})),
    limits:clean(job.evidencePacket.cannot_support)};
}

const unknown=(...reasons)=>({status:"unverified",reasons,accuracy:"unknown",performance:"unknown"});
async function reviewPair(ctx,left,right) {
  if(!left || !right || left===right) return unknown("请选择同一实验的基线和另一项候选");
  if(!ctx.policy.research) return unknown("本项目未启用独立实验");
  const rows=[];
  for(const id of [left,right]) rows.push((await searchMemory(ctx,{id,local:true,kind:"experiment",limit:1}))[0]);
  if(rows.some(r=>!r?.experiment?.protocol)) return unknown("缺少独立实验协议或原始记录");
  const protocols=rows.map(r=>r.experiment.protocol);
  const report=compareExperimentRows(rows);
  const reasons=report.differences.filter(r=>!["incomplete_or_failed","invalid_samples"].includes(r));
  if(rows.some(r=>r.validity!=="current")) reasons.push("原始文件或测量已变化");
  if(protocols.some(p=>!p.path_set)) reasons.push("缺少路径集合摘要");
  if(protocols.some(p=>p.baseline_id!==left)) reasons.push("请选择对应实验的原基线");
  if(reasons.length) return unknown(...reasons);
  const folder=path.dirname(rows[0].experiment.evidence);
  const study=await readJSON(path.join(ctx.folder,"research",folder,"study.json"),null);
  const plan=Study.parse(study?.plan);
  if(!study.finished_at || study.stale || study.pending || study.key!==digest(plan) ||
     study.definition!==await checkDefinition(ctx,ctx.policy.research.runner))
    return unknown("原实验未结束或配置、环境已变化");
  const reference=JSON.parse(await readText(ctx,await inspectPath(ctx,plan.reference)));
  if(!Array.isArray(reference) || !reference.length || !reference.every(Number.isFinite)) return unknown("缺少数值参考");
  const trials=[];
  for(const [i,r] of rows.entries()) {
    const p=protocols[i];
    const original=await rawMeasurement(ctx,r.experiment.evidence,r.id,p.raw_hash);
    if(!original || original.study!==plan.id || original.version!==study.version ||
       original.experiment_hash!==digest(r.experiment) || digest(original.files)!==digest(r.refs) ||
       digest(original.files)!==digest(study.files)) return unknown("测量版本或来源无法核实");
    const {raw}=original;
    const entry=study.trials.find(item=>item.experiment_id===r.id);
    const matches=(sample,phase)=>sample?.phase===phase && sample.value===p.axis_value &&
      Object.keys(Conditions.shape).every(k=>sample.conditions?.[k]===plan.conditions[k] && p[k]===plan.conditions[k]) &&
      (p.mode!=="gpu" || sample.measured_device===p.device);
    if(!entry || entry.evidence!==r.experiment.evidence || entry.raw_hash!==p.raw_hash || entry.value!==p.axis_value ||
       (i===0?entry.value!==plan.baseline:!plan.values.includes(entry.value)) ||
       p.axis!==plan.axis || p.tolerance!==plan.tolerance || !matches(raw.accuracy,"accuracy") ||
       raw.accuracy.values?.length!==reference.length || !raw.accuracy.values.every(Number.isFinite))
      return unknown("实验参数或数值来源不一致");
    const error=Math.max(...raw.accuracy.values.map((v,k)=>Math.abs(v-reference[k])));
    if(!Number.isFinite(error) || error!==p.max_error) return unknown("误差无法复算");
    const trial={id:r.id,evidence:r.experiment.evidence,value:p.axis_value,max_error:error};
    if(error<=plan.tolerance) {
      if(!matches(raw.timing,"timing") || p.samples.length!==p.repeats ||
         digest(raw.timing.samples)!==digest(p.samples)) return unknown("计时原始记录或重复次数不符");
      Object.assign(trial,statistics(p.samples));
    }
    trial.decision=decide(trial,trials[0],plan);
    if(trial.decision!==p.decision || trial.decision!==entry.decision) return unknown("原决定与复算不一致");
    trials.push(trial);
  }
  if((await workspaceVersion(ctx)).version!==study.version) return unknown("工作区内容已变化，请重做受影响的实验");
  const numeric=trials.every(t=>t.max_error<=plan.tolerance);
  const gain=numeric && trials[0].decision==="baseline" && trials[1].decision==="keep" && report.comparable;
  return {status:!gain?"not_passed":plan.conditions.mode==="gpu"?"gpu_passed":"sample_only",
    accuracy:numeric?"passed":"failed",performance:!numeric?"not_applicable":gain?"improved":"not_proven",
    trials,mode:plan.conditions.mode,conditions:plan.conditions,tolerance:plan.tolerance,
    axis:plan.axis,workspace:study.version,files:study.files,origin:study.origin?.evidence_id};
}

export async function reviewRayStudy(ctx,a) {
  if(!ctx.local || !ctx.policy.enabled) throw Error("请在本机启用项目检查");
  await ctx.recheck();
  const math=omissionBound(a);
  const experiment=await reviewPair(ctx,a.left_id,a.right_id).catch(()=>unknown("原实验记录、文件或检查程序不可核实"));
  const literature=await paperReceipt(ctx,a.literature_job).catch(()=>({status:"unverified"}));
  await ctx.recheck();
  return {math,experiment,literature};
}
