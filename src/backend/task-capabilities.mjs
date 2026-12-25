import {createPluginHost} from "./plugin-runtime.mjs";
import {adapterDefinitions} from "./adapter-plugins.mjs";
import {specialistDefinitions} from "./specialist-plugins.mjs";
import {workflowCatalog} from "./task-workflows.mjs";

// This is local discovery only. It accepts no renderer-supplied provider ID,
// activates no code and grants no file, execution or delivery authority.
const evidenceRequest=/文献证据|证据包|查原文|核对原文|原页|页码|公式号|引用出处|论文依据|\b(?:pdf|arxiv)\b/iu;
const limits={
  disabled:"已停用，可在 F1 扩展管理启用",
  restricted:"此项目已限制，需在本机核对项目设置",
  dependency:"依赖不可用，请先核对 PDF 阅读",
  safe:"安全启动中",incompatible:"当前版本或平台不兼容",
  failed:"扩展故障，请在 F1 扩展管理核对",
};

export function selectCapabilities(items,{stage,target,prompt,canRead}) {
  const selected=[];
  const providers=new Map();
  for(const item of items)for(const name of Object.keys(item.provides))providers.set(name,item);
  function add(name,reason,missing) {
    const entry=providers.get(name);
    const gap=missing||(!entry?"未安装":limits[entry.status]||(!["ready","active"].includes(entry.status)?"暂不可用":undefined));
    selected.push({name,title:entry?.title||name,reason,source:entry?.source,version:entry?.version,...(gap&&{gap})});
    return !gap;
  }
  add("adapter."+target,"本轮接收方");
  const evidence=stage?.key.endsWith("/evidence");
  if(evidence||evidenceRequest.test(prompt)) {
    const reason=evidence?"当前阶段 · "+stage.title:"本轮要求涉及原文定位";
    if(canRead) {
      const pages=add("pdf.read",reason);
      const executor=target==="codex"?!selected[0].gap:add("adapter.codex","文献证据工单需要执行器");
      add("evidence.prepare",reason,!pages?"需先恢复 PDF 阅读":!executor?"需先恢复 Codex 执行器":undefined);
    } else {
      // Do not disclose which providers are enabled on a denied path.
      selected.push({name:"read",title:"项目原文",reason,gap:"未配置读取范围，请核对项目授权或跳过"});
    }
  }
  return selected;
}

export async function taskCapabilities(ctx,task,{target,prompt}) {
  const stage=task.workflowStage&&workflowCatalog.detail(task.workflowStage.split("/")[0])
    .stages.find(s=>s.key===task.workflowStage);
  const host=createPluginHost({dir:ctx.service.dir,definitions:[...adapterDefinitions(),...specialistDefinitions()]});
  let entries;
  try {
    const {items}=await host.describe(ctx.project.registrationId);
    const canRead=ctx.policy.enabled&&ctx.policy.read.length>0&&ctx.project.allowedSandboxes.includes("read-only");
    entries=selectCapabilities(items,{target,prompt,stage,canRead});
  } catch(error) {
    if(error.code!=="PLUGIN_SETTINGS")throw error;
    entries=[{name:"settings",title:"扩展管理",reason:"无法核对本轮能力",gap:"扩展配置损坏，已暂停可选操作"}];
  } finally {await host.close();}
  return {entries,descriptorBytes:Buffer.byteLength(JSON.stringify(entries))};
}
