import {z} from "zod";
import {roomId} from "./collaboration-room.mjs";
import {digest,within} from "./harness-profile.mjs";
import {matrix,checkReference} from "./objective-evidence.mjs";
import {install,original,clean} from "./parallel-candidates.mjs";
import {inProgress} from "./objective-plans.mjs";
import {localContext} from "./harness-admin.mjs";
import {workspacePermission} from "./workspace.mjs";
import {git} from "./board-git.mjs";

const hash=z.string().regex(/^[0-9a-f]{64}$/);
const refs=z.array(roomId).min(1).max(32);
const selection={references:refs,confirmed:z.literal(true),publicScope:z.enum(["private","resume","interview"])};
const pair={control:roomId,candidate:roomId};
const change={...pair,paper:roomId,path:z.string().min(1).max(400),line:z.number().int().min(1),approved:z.literal(true)};
export const workflowOps=op=>[
  op("career",selection),op("compare",pair),op("paper",change),op("adopt",{...change,confirm:hash}),
  op("outputs"),op("linkDelivery",{source:roomId,delivery:roomId}),
];
async function checked(env,id) {
  const ref=env.g.references.find(r=>r.reference===id);
  if(!ref || await checkReference(env,ref)!=="active") throw Error("引用待复核");
  return ref;
}
async function career(env,a) {
  if(env.goal.purpose!=="career") throw Error("请先核对目标用途");
  const {rows}=await matrix(env);
  const items=[],gaps=[];
  for(const r of rows) {
    if(!r.count) gaps.push(r.requirement);
    for(const e of r.evidence) {
      const selected=e.references.filter(c=>a.references.includes(c.reference));
      if(!selected.length) continue;
      if(e.conflict) throw Error("实验数值冲突，请先核对来源");
      const person=selected.find(c=>c.contribution && c.basis);
      if(!person) throw Error("未确认个人贡献与归属依据");
      const refs=selected.map(c=>c.reference);
      const team=selected.find(c=>c.value);
      items.push({requirement:r.requirement,refs,basis:person.basis,
        bullet:person.contribution+(team?"。项目结果为 "+team.value+"（团队指标）":""),
        question:"如何用"+person.basis+"说明你在「"+r.requirement+"」中的个人职责？哪些结果依赖团队？"});
    }
  }
  if(!items.length || a.references.some(id=>!items.some(i=>i.refs.includes(id)))) throw Error("选择的证据不可用");
  for(const id of a.references) await checked(env,id);
  return {scope:a.publicScope,items,gaps};
}
async function compare(env,a) {
  if(env.goal.purpose!=="research" || a.control===a.candidate) throw Error("请选择科研目标下的两个不同引用");
  const base=await checked(env,a.control),next=await checked(env,a.candidate);
  const l=base.measurement,r=next.measurement;
  if(!l || !r || !base.commit || !next.commit) throw Error("需要两个有代码提交的实验记录");
  const different=["mode","input","device","toolchain","statistic","unit","metric","direction"].filter(k=>l[k]!==r[k]);
  if(l.exit!==0 || r.exit!==0) different.push("exit");
  if(l.receipt===r.receipt || base.experiment===next.experiment && base.experimentVersion===next.experimentVersion)
    different.push("sameExperiment");
  const result={different,mode:l.mode,control:base.reference,candidate:next.reference};
  if(different.length) return result;
  const label=l.mode==="simulated"?"模拟数据":"人工核对的实测记录";
  const delta=(r.amount-l.amount)*(l.direction==="lower"?-1:1);
  const sentence=label+"显示，"+r.device+" 上的 "+r.metric+"（"+r.statistic+"）从 "+
    l.amount+" "+l.unit+" 变为 "+r.amount+" "+r.unit+"。";
  return {...result,sentence,trend:delta>0?"better":delta<0?"worse":"equal"};
}
async function paper(env,a) {
  if(inProgress(env.g)) throw Error("请先核对在途计划");
  const comparison=await compare(env,a);
  if(comparison.different.length) throw Error("对照条件不一致，需补做实验");
  const {s,ctx}=await env.resolve(a.paper);
  if(!s.paths.includes(a.path) || !/\.(md|txt|tex)$/i.test(a.path) || !within(ctx.policy.write,a.path) ||
      !ctx.project.allowedSandboxes.includes("workspace-write") || (await ctx.service.store.settings()).sandbox==="read-only")
    throw Error("请选择授权写入的论文文本");
  for(const id of [a.control,a.candidate]) {
    const r=await checked(env,id);
    if((await env.resolve(r.source)).ctx.root===ctx.root) throw Error("代码与论文需分别授权");
  }
  const f=await original(ctx,a.path);
  const lines=f.text.split("\n"),before=lines[a.line-1];
  if(!before?.trim()) throw Error("请选择需更新的正文行");
  const next=comparison.sentence;
  if(next===before || clean(ctx,next,0)!==next) throw Error("请核对选定内容");
  lines[a.line-1]=next+(before.endsWith("\r")?"\r":"");
  const changed=lines.join("\n");
  const diff={path:a.path,line:a.line,before,after:next};
  const confirm=digest([env.goal.revision,s.id,s.version,f.version,diff,a.control,a.candidate]);
  if(a.kind==="paper") return {diff,confirm};
  if(a.confirm!==confirm) throw Error("差异已变化，请重新预览");
  const guard=async()=>{
    await env.owner.recheck();
    await ctx.recheck();
    if((await env.service.store.settings()).sandbox==="read-only") throw Error("已撤销写入");
    for(const id of [a.control,a.candidate]) {
      const ref=await checked(env,id);
      await env.recheck(ref.source);
    }
  };
  const run={key:confirm,versions:{[a.path]:f.version},hashes:{[a.path]:digest(f.text)}};
  const outcome={id:confirm,source:s.id,refs:[a.control,a.candidate],at:Date.now(),status:"checking"};
  if(env.g.outputs?.some(item=>item.id===confirm)) throw Error("已有写入记录，请先核对原项目");
  (env.g.outputs??=[]).push(outcome);
  await env.save();
  await install(ctx,run,{diff:[diff],files:[{path:a.path,text:changed}]},guard);
  outcome.status="adopted";
  outcome.hash=digest(changed);
  await env.save();
  return outcome;
}
export async function workflowAction(env,a) {
  if(a.kind==="career") return career(env,a);
  if(a.kind==="compare") return compare(env,a);
  if(a.kind==="paper" || a.kind==="adopt") return paper(env,a);
  if(a.kind==="linkDelivery") {
    const s=env.g.sources.find(s=>s.id===a.source && !s.unbound);
    if(!s?.board) throw Error("请在对应项目的任务卡中完成交付");
    const ctx=await localContext(env.service,s.project);
    if(await workspacePermission(ctx)!==s.grant) throw Error("来源登记或授权已变化");
    const v=await env.access(s.project,s.board,{op:"inspect"});
    const d=v.code?.deliveries.find(item=>item.id===a.delivery);
    if(!v.linked || v.code.repository!==s.repository || !d?.observed) throw Error("未核对已交付提交");
    if((await git(ctx.root,["merge-base","--is-ancestor",s.commit,d.commit],{codes:[0,1]})).code)
      throw Error("交付提交与指定输入无关");
    const receipt={source:s.id,delivery:d.id,commit:d.commit,revision:env.goal.revision,at:Date.now()};
    (env.g.deliveries??={})[s.id]=receipt;
    await env.save();
    return receipt;
  }
  const drafts=[];
  for(const item of env.g.outputs||[]) {
    let valid=true;
    for(const id of item.refs) try {await checked(env,id);} catch {valid=false;}
    drafts.push({...item,needsReview:!valid});
  }
  const deliveries={};
  for(const s of env.g.sources.filter(s=>!s.unbound)) {
    const record=env.g.deliveries?.[s.id];
    if(record?.revision!==env.goal.revision) continue;
    const live=await localContext(env.service,s.project).then(workspacePermission).catch(()=>null);
    if(live===s.grant) deliveries[s.id]=record;
  }
  return {drafts,deliveries};
}
