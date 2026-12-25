import {z} from "zod";
import {createPluginHost,officialPlugin} from "./plugin-runtime.mjs";
import {loaders} from "./plugin-loaders.mjs";

const mode=z.enum(["auto","exec","app-server"]);
const text=z.string().min(1);

export function adapterDefinitions() {
  return [
    officialPlugin("bridge.agy","AGY 主控","adapter.agy","agy.conversation",
      "停止新对话、追问、模型和用量刷新。原对话、已启动的轮次、回复和中止仍可用。",
      z.object({cwd:text,sessionId:text,prompt:text,first:z.boolean(),relay:z.boolean()}).strict(),text,async()=>{
        const {buildOverseerPrompt}=await loaders["bridge.agy"]();
        return {handle:(_,{cwd,sessionId,prompt,first,relay})=>relay?prompt:buildOverseerPrompt({cwd,sessionId},prompt,first)};
      }),
    officialPlugin("bridge.gemini","Gemini 网页主控","adapter.gemini","gemini.conversation",
      "停止新的网页发送、主动查询和自动复核。保留原对话绑定、草稿、核对和已发轮次回读。",
      z.object({text,draft:z.string(),requestId:text,transfer:z.object({text,hasJobs:z.boolean().optional()}).nullish()}).strict(),
      text,async()=>{
        const {prepareMessage}=await loaders["bridge.gemini"]();
        return {handle:(_,input)=>prepareMessage(input)};
      }),
    officialPlugin("bridge.codex","Codex 执行器","adapter.codex","codex.execution",
      "停止新的 Codex 派单、续接和并行开发。在途执行、原回执和中止保留。不会改用其他执行器。",
      z.object({mode}).strict(),z.object({mode,driver:z.enum(["exec","app-server"])}).strict(),async()=>{
        const {planTurn}=await loaders["bridge.codex"]();
        return {handle:(_,args)=>planTurn(args)};
      }),
  ];
}

// Already admitted work may drain after disable. Never change its provider
// version or activate one to decide whether the original is still present.
export function hasAdapterVersion(kind,version) {
  return adapterDefinitions().some(({manifest})=>manifest.id==="bridge."+kind&&manifest.version===version);
}

// The trusted caller chooses the adapter. An accepted turn leaves this
// short-lived host before the long-running child starts. Core keeps its ID.
export async function adapterRequest(dir,kind,input) {
  const permission={agy:"agy.conversation",gemini:"gemini.conversation",codex:"codex.execution"}[kind];
  const definitions=adapterDefinitions();
  const host=createPluginHost({dir,definitions,
    authorize:({id,permissions})=>id==="bridge."+kind&&permissions.length===1&&permissions[0]===permission});
  const capability="adapter."+kind;
  try {
    if(input===undefined)return (await host.admission(capability)).bindings["bridge."+kind];
    const plan=await host.invoke(capability,input);
    return {plan,version:definitions.find(d=>d.manifest.id==="bridge."+kind).manifest.version};
  } catch(e) {
    if(e.code==="PLUGIN_OFF")throw Object.assign(Error(({agy:"AGY 主控",gemini:"Gemini 网页主控",codex:"Codex 执行器"})[kind]+
      "已关闭。请在 F1 → 扩展管理中启用，或选择可用的主控。"),{code:e.code});
    throw e;
  } finally {await host.close();}
}
