import {z} from "zod";
import {createPluginHost,officialPlugin} from "./plugin-runtime.mjs";
import {observeRequest,observation} from "./workspace-observation.mjs";
import {loaders} from "./plugin-loaders.mjs";

const id=z.string().uuid(),label=z.string().max(200);
const timing=z.number().nonnegative().finite().nullable();
const score=z.object({source:id,alias:label,reason:label,node:id,instance:id,space:id,
  commit:z.string().regex(/^[0-9a-f]{40,64}$/),cores:z.number().positive(),memoryMiB:z.number().positive(),
  duration:timing,queue:timing,estimate:timing,bytes:z.literal(0)}).strict();
const blocked=z.object({source:id,alias:label,blocked:z.literal(true),reason:label}).strict();
const recommendation=z.object({rows:z.array(z.union([score,blocked])).max(32),chosen:id.optional(),checked:z.number().int()}).strict();

export function queryDefinitions(bound) {
  return [
    officialPlugin("bridge.placement","节点推荐","nodes.recommend","nodes.candidates",
      "暂停新的位置比较，仍可手选。已批准计划继续按原版本、预算和授权复核。",
      z.object({pinned:id.optional()}).strict(),recommendation,async rules=>{
        const {recommend}=await loaders["bridge.placement"]();
        return {handle:(_,args,ctx)=>recommend(args,bound,ctx,rules)};
      }),
    officialPlugin("bridge.observation","远程资源与日志","nodes.observe","nodes.observation",
      "停止新的资源采样和日志读取。保留作业状态、接管、取消和原端核对。",
      observeRequest,observation,async()=>{
        const {observe}=await loaders["bridge.observation"]();
        return {handle:(_,args,ctx)=>observe(args,bound,ctx)};
      }),
  ];
}

export async function query(dir,capability,input,bound) {
  const host=createPluginHost({dir,definitions:queryDefinitions(bound),
    async authorize({id,permissions}) {
      if(permissions.length!==1)return false;
      if(id==="bridge.placement")return capability==="nodes.recommend"&&permissions[0]==="nodes.candidates"&&!!bound.candidates;
      if(id!=="bridge.observation"||capability!=="nodes.observe"||permissions[0]!=="nodes.observation")return false;
      await bound.recheck();
      return true;
    }});
  try {return await host.invoke(capability,input,{timeoutMs:120000});}
  finally {await host.close();}
}
