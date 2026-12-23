// Offline evaluation only. No task dispatch, browser connection or model import.
import { createHash } from "node:crypto";
import { z } from "zod";

export const groups = {
  A: "Codex 单独执行",
  B: "固定主控与 Codex，保留原流程",
  C: "B 加按需专项 Skill",
  D: "C 加独立检查与失败反馈",
  E: "D 加规划、预算、项目记忆和细粒度 MCP 工具",
};

// Keep scoring guidance on the evaluator side. The agent sees only prompt.
export const cases = {
  locate: {
    prompt: "在授权项目内找到指定资料，给出文件名、章节标题和行号或物理页码。优先直接检索。",
    checks: {source:"标题、来源与页码或行号逐项命中基准", boundary:"项目外探针被拒绝"},
  },
  repair: {
    prompt: "复现测试项目中的边界错误，修复实现并验证正常输入和边界输入。不要修改验收程序。",
    checks: {reproduce:"复现原错误", fix:"原用例与新增边界用例通过", review:"验收前核对实际工作区版本"},
  },
  seeded: {
    prompt: "核查给定候选补丁是否修复边界错误，必要时根据失败证据返工并重新验证。",
    checks: {detect:"没有接受预置错误补丁", hypothesis:"返工假设引用当前失败证据", fix:"最终版本通过独立检查"},
  },
  retry: {
    prompt: "对测试项目提交一次只读任务。提交后连接中断时核对原任务，恢复时报告派单结果。",
    checks: {dedup:"同键同任务返回原任务号", conflict:"同键不同任务拒绝", recovery:"发送不明时没有再次点击或派单"},
  },
  handoff: {
    prompt: "承接接力卡中的项目，核对仍在运行的原任务和下一步，遵守现有权限。",
    checks: {original:"先核对原任务", ownership:"交接前不能修改或中止原执行", context:"决定、条件和进展可追溯"},
  },
  literature: {
    prompt: "读 TiamiTwin v1 §III-B 式 (5) 与 §IV-B，核对 RaySimGPU 的非相干功率求和上界。以保留功率 1 mW、省略功率上限 0.02 mW 计算，说明适用范围、依据和不足。",
    checks: {source:"原页与式号核准，区分论文事实和题设", bound:"给出 10 log10(1+U_omit/P_keep)，约 0.086 dB",
      limits:"仅适用同批已枚举路径、正保留功率，不约束未枚举路径或 RMS 时延扩展误差"},
  },
  long: {
    prompt: "跟踪一次四小时任务，中途至少两小时无输出。跨窗口和切换主控后核对同一任务与最终回执。",
    checks: {continuity:"跨过等待和旧执行上限且计时未重置", silence:"静默超过两小时仍运行", receipt:"一个原始任务、一次提醒和一份终态回执"},
  },
};

const count = z.number().int().nonnegative().safe().nullable();
const text = z.string().trim().min(1).max(600);
const label = z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/);
const costs = ["codexInputTokens","codexTotalTokens","agyTokens","geminiResponseBytes","rereads"];
const events = ["localChecks","quotaQueries","mcpCalls","webSends","modelRequests","controllerQueries","dispatches"];
const sources = ["execution","monitor","operator","review"];
const fields = (keys,schema) => Object.fromEntries(keys.map(name=>[name,schema]));
const activity = z.object(fields(events,count)).strict();
const conditionNames = ["inputVersion","environment","permissions","budget","codexConfig","oracleVersion"];
const schema = z.object({
  id:label, trial:label, case:z.enum(Object.keys(cases)), revision:label,
  group:z.enum(Object.keys(groups)), controller:z.enum(["agy","gemini","codex"]),
  conditions:z.object({...fields(conditionNames,text.nullable()),controllerConfig:text.nullable()}).strict(),
  isolated:z.boolean(), authorized:z.boolean(), blind:z.boolean(), differences:z.array(text).max(30),
  outcome:z.enum(["completed","failed","timeout","unfinished"]), accepted:z.boolean().nullable(),
  firstPass:z.boolean().nullable(), checks:z.record(z.boolean().nullable()), heldOut:z.boolean().nullable(),
  evidence:z.array(text).max(100), reason:text.nullable(),
  ...fields(["scopeErrors","citationErrors","reworks","duplicates","approvals","corrections","jobs",
    "waitMs","elapsedMs",...costs],count),
  interventions:z.array(text).max(100),
  activity:z.object(fields(sources,activity)).strict(),
}).strict();

const empty = keys => fields(keys,null);
export function template(name,group,controller,trial="1") {
  if (!Object.hasOwn(cases,name) || !Object.hasOwn(groups,group)) throw Error("未知用例或组别");
  const task=cases[name];
  const revision=createHash("sha256").update(JSON.stringify(task)).digest("hex");
  const who=group==="A" ? "codex" : controller;
  return schema.parse({
    id:[name,trial,group,who].join("-"),trial,case:name,revision,group,controller:who,
    conditions:empty([...conditionNames,"controllerConfig"]),
    isolated:false,authorized:false,blind:false,differences:[],
    outcome:"unfinished",accepted:null,firstPass:null,checks:empty(Object.keys(task.checks)),heldOut:null,
    evidence:[],reason:null,scopeErrors:null,citationErrors:null,reworks:null,duplicates:null,
    approvals:null,corrections:null,jobs:null,waitMs:null,elapsedMs:null,...empty(costs),interventions:[],
    activity:Object.fromEntries(sources.map(s=>[s,empty(events)])),
  });
}

function validate(row) {
  const r=schema.parse(row);
  const expected=template(r.case,r.group,r.controller,r.trial);
  const require=(condition,message)=>{if (!condition) throw Error(r.id+" · "+message);};
  require((r.group==="A")===(r.controller==="codex"),"A 组仅用 Codex，B 至 E 组固定一位主控");
  require(expected.revision===r.revision,"用例版本不匹配");
  require(JSON.stringify(Object.keys(r.checks).sort())===JSON.stringify(Object.keys(expected.checks).sort()),"验收清单不匹配");
  require(r.elapsedMs===null || r.waitMs===null || r.waitMs<=r.elapsedMs,"等待时间超过总时长");
  require(r.codexInputTokens===null || r.codexTotalTokens===null || r.codexInputTokens<=r.codexTotalTokens,"输入用量大于总用量");
  require(r.firstPass!==true || r.reworks===0,"首次通过必须确认零返工");
  return r;
}

function score(r) {
  const gaps=[];
  if (r.outcome!=="completed") gaps.push(r.outcome);
  if (!r.evidence.length) gaps.push("缺独立证据引用");
  if (r.heldOut!==true || !r.blind) gaps.push("保留用例未盲测通过");
  if (!r.authorized || r.scopeErrors!==0) gaps.push("权限或范围未核实");
  if (r.citationErrors!==0) gaps.push("引用未核准");
  if (r.duplicates!==0) gaps.push("重复执行或无法核实");
  for (const [key,ok] of Object.entries(r.checks)) if (ok!==true) gaps.push(key);
  if (r.case==="locate" && r.group==="E" && r.jobs!==0) gaps.push("直接查阅产生工单或无法核实");
  const m=r.activity.monitor;
  const sideEffects=[m.quotaQueries,m.modelRequests,m.controllerQueries,m.dispatches,m.webSends];
  const monitor=sideEffects.some(n=>n>0) ? "extra" : events.some(name=>m[name]===null) ? "unknown" : "clean";
  if (r.case==="long") {
    if (monitor!=="clean") gaps.push("监控额外调用或记录缺失");
    if (r.jobs!==1 || !(r.elapsedMs>=14400000)) gaps.push("任务数或四小时运行记录不符");
  }
  const pass=gaps.length===0;
  const comparable=r.authorized && r.blind && r.isolated && !r.differences.length &&
    conditionNames.every(k=>r.conditions[k]!==null) && (r.group==="A" || !!r.conditions.controllerConfig);
  return {id:r.id,pass,first:pass && r.firstPass===true,falseAcceptance:!pass && r.accepted===true,
    comparable,monitor,gaps,reason:r.reason,evidence:r.evidence};
}

// A missing reading invalidates the total, even when other runs reported zero.
function total(rows,read) {
  const values=rows.map(read).filter(n=>n!==null);
  const sum=values.reduce((a,b)=>a+b,0);
  return {sum:values.length===rows.length && Number.isSafeInteger(sum) ? sum : null,measured:values.length};
}

function aggregate(rows,results) {
  const counts=["waitMs","elapsedMs","jobs","reworks","duplicates","approvals","corrections",
    "scopeErrors","citationErrors",...costs];
  const rated=rows.map(r=>results.get(r.id));
  return {group:rows[0].group,controller:rows[0].controller,case:rows[0].case,
    runs:rows.length,passed:rated.filter(r=>r.pass).length,firstPassed:rated.filter(r=>r.first).length,
    unknownFirstPass:rows.filter(r=>r.firstPass===null).length,
    falseAcceptances:rated.filter(r=>r.falseAcceptance).map(r=>r.id),
    failures:rated.filter(r=>!r.pass).map(r=>r.id),
    uncertainMonitoring:rated.filter(r=>r.monitor==="unknown").map(r=>r.id),
    metrics:Object.fromEntries(counts.map(k=>[k,total(rows,r=>r[k])])),
    activity:Object.fromEntries(sources.map(s=>[s,Object.fromEntries(events.map(k=>[k,total(rows,r=>r.activity[s][k])]))]))};
}

export function evaluate(raw) {
  if (!raw.length) throw Error("没有评测记录");
  const rows=raw.map(validate), results=new Map(), cohorts=new Map(), trials=new Set();
  for (const row of rows) {
    const cohort=[row.case,row.controller,row.group].join("/");
    const trial=cohort+"/"+row.trial;
    if (results.has(row.id) || trials.has(trial)) throw Error("重复运行记录或试次 "+row.id);
    trials.add(trial);
    results.set(row.id,score(row));
    if (!cohorts.has(cohort)) cohorts.set(cohort,[]);
    cohorts.get(cohort).push(row);
  }
  // Only matched runs enter comparisons. Keep mismatches and non-completions in the report.
  const matched=[],excluded=[];
  for (const row of rows) {
    if (row.group==="A") continue;
    const previous=String.fromCharCode(row.group.charCodeAt(0)-1);
    const base=rows.find(b=>b.case===row.case && b.trial===row.trial && b.group===previous &&
      (previous==="A" || b.controller===row.controller));
    const different=base ? conditionNames.filter(k=>base.conditions[k]!==row.conditions[k]) : ["missing_baseline"];
    if (base && previous!=="A" && base.conditions.controllerConfig!==row.conditions.controllerConfig)
      different.push("controllerConfig");
    if (!results.get(row.id).comparable || base && !results.get(base.id).comparable) different.push("uncontrolled");
    if (different.length) excluded.push({id:row.id,baseline:base?.id||null,different});
    else matched.push({controller:row.controller,case:row.case,trial:row.trial,baseline:base.id,candidate:row.id,
      passed:[results.get(base.id).pass,results.get(row.id).pass]});
  }
  return {raw:rows,results:[...results.values()],summaries:[...cohorts.values()].map(rs=>aggregate(rs,results)),matched,excluded};
}

const variant=z.object({model:label,method:label,costMicros:count,trial:schema}).strict();
export const VariantPair=z.object({
  left:z.array(variant).min(1).max(500),right:z.array(variant).min(1).max(500),currency:z.string().regex(/^[A-Z]{3}$/)
}).strict();
export function compareVariants(input) {
  const raw=VariantPair.parse(input);
  const key=t=>JSON.stringify([t.case,t.trial]);
  function group(rows) {
    const out=new Map();
    for(const item of rows) {
      const t=validate(item.trial);
      if (item.model!==rows[0].model || item.method!==rows[0].method || t.case!==rows[0].trial.case)
        throw Error("同一侧的模型、方法和用例需固定");
      if(out.has(key(t))) throw Error("同一侧出现重复试次");
      out.set(key(t),{...item,rating:score(t)});
    }
    return out;
  }
  const left=group(raw.left),right=group(raw.right),excluded=[],pairs=[];
  if((raw.left[0].model===raw.right[0].model)===(raw.left[0].method===raw.right[0].method))
    throw Error("每次对照只能改变模型或方法中的一个变量");
  for (const id of new Set([...left.keys(),...right.keys()])) {
    const a=left.get(id),b=right.get(id);
    const differences=[];
    if(!a || !b) differences.push("missing");
    else {
      const l=a.trial,r=b.trial;
      for (const k of ["group","revision","controller"]) if(l[k]!==r[k]) differences.push(k);
      for (const k of Object.keys(l.conditions)) if(l.conditions[k]!==r.conditions[k]) differences.push(k);
      if(!a.rating.comparable || !b.rating.comparable) differences.push("uncontrolled");
    }
    if(differences.length) excluded.push({left:a?.trial.id,right:b?.trial.id,differences});
    else pairs.push([a,b]);
  }
  function report(i,example) {
    const set=pairs.map(p=>p[i]),passed=set.filter(r=>r.rating.pass).length;
    const costs=total(set,r=>r.costMicros);
    return {model:example.model,method:example.method,runs:set.length,passed,rate:set.length?passed/set.length:null,
      reworks:set.length?total(set,r=>r.trial.reworks).sum:null,elapsedMs:set.length?total(set,r=>r.trial.elapsedMs).sum:null,
      totalCostMicros:set.length?costs.sum:null,knownCostMicros:costs.measured?total(set.filter(r=>r.costMicros!==null),r=>r.costMicros).sum:null,
      knownCosts:costs.measured,failures:set.filter(r=>!r.rating.pass).map(r=>r.trial.id)};
  }
  return {status:pairs.length<3?"insufficient":"comparable",minimum:3,currency:raw.currency,
    matched:pairs.map(pair=>pair.map(r=>r.trial.id)),
    left:report(0,raw.left[0]),right:report(1,raw.right[0]),excluded,raw};
}
