// Only authorized replicas of an already published Git input are eligible.
// Recommendations do not create jobs, copy data, or grant execution rights.
import {z} from "zod";
import {roomId} from "./collaboration-room.mjs";
import {assertBudget,readLedger} from "./harness-budget.mjs";
import {needs,fits} from "./placement.mjs";

export const placement=z.object({anchor:roomId,instance:roomId,needs}).strict();
export const recommendFields={source:roomId,pinned:roomId.optional(),needs,
  action:z.enum(["diff","test","build","codex","agy"]),
  seconds:z.number().int().min(1).max(86400),tokens:z.number().int().min(0).max(10000000),
  limitSeconds:z.number().int().positive().max(604800),limitTokens:z.number().int().min(0).max(10000000)};

function requireCandidate(value,message) {
  if(!value)throw Object.assign(Error(message),{placement:true});
}
const median=list=>list.length?list.sort((a,b)=>a-b)[Math.floor(list.length/2)]:null;
export async function verifyPlacement(env,step,limits) {
  const {anchor,instance,needs}=step.placement;
  const {s:origin}=await env.resolve(anchor);
  const {s,ctx,server:node,canDeliver}=await env.resolve(step.source);
  const require=requireCandidate;
  require(s.location==="server"&&s.node&&s.board&&node&&s.node===node.node&&canDeliver,"节点或任务未授权");
  require(s.repository&&s.repository===origin.repository&&s.board.card===origin.board?.card&&
    s.version===origin.version&&s.commit===origin.commit,"仓库、任务或输入版本不同");
  require(!s.paths.length&&!origin.paths.length,"需要额外资料，禁止自动迁移");
  require(node.instance&&(!instance||instance===node.instance)&&node.features?.includes("jobWatch")&&
    node.features.includes("cancelPending"),"节点实例变化或无法核对原作业");
  require(node.capacity&&node.actions.includes(step.action),"资源或操作许可待核对");
  require(node.free&&node.runsLeft&&node.maxSeconds>=step.seconds&&fits(node.capacity,needs,node.gpu,node.tools),
    "节点忙、资源不足或工具不匹配");
  require(step.seconds<=limits.limitSeconds&&step.tokens<=limits.limitTokens,"超出计划预算");
  require(["codex","agy"].includes(step.action)===!!step.tokens,"模型需要额度，固定检查的额度应为零");
  assertBudget(ctx,await readLedger(ctx),"job",{objective:true,heldTokens:step.tokens,heldMs:step.seconds*1000});
  const space=node.spaces.find(v=>v.status==="ready"&&v.commit===s.commit&&(!step.space||v.id===step.space));
  require(space,"没有符合版本的可用副本");
  const current=await env.access(s.project,s.board,{op:"node",expected:s.node,
    action:{kind:"inspect",space:space.id}});
  require(current.instance===node.instance&&current.detail?.head===s.commit&&current.detail.related&&
    !current.detail.dirty&&!current.detail.over,"副本有变化或超出配额");
  require(current.capacity?.actions?.includes(step.action)&&current.free&&fits(current.capacity,needs,current.gpu,current.tools),
    "版本不在许可范围或容量已变化");
  await ctx.recheck();
  const history=node.jobs.filter(j=>j.status==="passed"&&j.check===step.action&&j.commit===s.commit&&
    j.ended>j.started&&j.started>=j.at).slice(-12);
  const duration=median(history.map(j=>j.ended-j.started));
  const queue=median(history.map(j=>j.started-j.at));
  return {source:s.id,alias:s.alias,node:s.node,space:space.id,instance:node.instance,commit:s.commit,
    cores:current.capacity.cores,memoryMiB:current.capacity.memoryMiB,duration,queue,bytes:0,
    estimate:duration===null?null:duration+queue};
}
export async function recommend(env,a) {
  const candidates=env.g.sources.filter(s=>s.node&&!s.unbound);
  requireCandidate(candidates.length<=32,"候选超过 32 个，请缩小工作空间");
  const {query}=await import("./query-plugins.mjs");
  return query(env.service.dir,"nodes.recommend",{pinned:a.pinned},{
    async candidates(check) {
      const rows=[];
      for(const s of candidates) {
        await check();
        try {
          const row=await verifyPlacement(env,{...a,source:s.id,placement:{anchor:a.source,needs:a.needs}},a);
          rows.push(row);
        } catch(e) {
          rows.push({source:s.id,alias:s.alias,blocked:true,reason:e.placement?e.message:e.code==="BUDGET"?
            "项目预算或并发不足":"授权、连接或输入版本待核对"});
        }
      }
      return rows;
    },
  });
}
