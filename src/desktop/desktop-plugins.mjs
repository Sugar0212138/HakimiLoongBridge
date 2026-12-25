import {z} from "zod";
import {createPluginHost,officialPlugin} from "../backend/plugin-runtime.mjs";
import {contentAction,contentResult} from "../shared/content-sdk.mjs";
import {specialistDefinitions} from "../backend/specialist-plugins.mjs";
import {queryDefinitions} from "../backend/query-plugins.mjs";
import {adapterDefinitions} from "../backend/adapter-plugins.mjs";
import {packRequest} from "../backend/official-packs.mjs";
import {ProjectRegistry} from "../backend/project-registry.mjs";
import {readJSON} from "../backend/storage.mjs";
import path from "node:path";
import {feedbackOperations,feedbackResult} from "../shared/feedback-report.mjs";
import {loaders} from "./plugin-loaders.mjs";

const feedback="bridge.feedback";
const capability="feedback.form";
const project=z.object({id:z.string().max(64),registration:z.string().uuid()}).strict().optional();
const management=z.discriminatedUnion("op",[
  packRequest,
  z.object({op:z.literal("content"),expected:z.number().int().nonnegative(),input:contentAction}).strict(),
  z.object({op:z.literal("projects")}).strict(),
  z.object({op:z.literal("list"),project,details:z.boolean().optional()}).strict(),
  z.object({op:z.literal("set"),id:z.string(),expected:z.number().int().nonnegative(),enabled:z.boolean(),project,
    details:z.boolean().optional()}).strict(),
]);

// On explicit management only. Never include a job ID, prompt or file path.
async function addActivity(dir,registration,view,activity) {
  let count=null,at=null,serviceCount=null;
  const active=j=>["queued","running","awaiting_approval"].includes(j.status);
  try {
    const data=await readJSON(path.join(dir,"service-jobs.json"),{jobs:[]});
    const jobs=Array.isArray(data)?data:data.jobs;
    const rows=jobs.filter(j=>j.literature&&(!registration||registration===j.registrationId));
    count=rows.filter(active).length;
    serviceCount=jobs.filter(active).length;
    at=rows.reduce((last,row)=>Math.max(last,Date.parse(row.updatedAt)||0),0)||null;
  } catch { /* Keep the ability to disable even if the service ledger is unreadable. */ }
  for(const item of view.items) {
    if(item.id==="bridge.pdf"||item.id==="bridge.evidence") {
      item.evidenceJobs=count;
      item.lastEvidence=at;
    }
    if(registration)continue;
    if(item.id==="bridge.codex")item.serviceJobs=serviceCount;
    const local=activity[item.id];
    if(Number.isSafeInteger(local)&&local>=0)item.localTurns=local;
  }
}

export function desktopDefinitions(dir) {
  return [{
    manifest:{id:feedback,title:"产品反馈",version:"1.0.0",activation:"on-demand",coreApi:1,dataVersion:1,
      platforms:["win32","darwin","linux"],requires:{},provides:{[capability]:1},
      permissions:["feedback.local"],impact:"关闭后不能填写、保存或分享新反馈，仍可查看和删除已保存的报告。"},
    contracts:{[capability]:{input:feedbackOperations,output:feedbackResult}},
    async activate() {
      const {createFeedbackBox}=await loaders[feedback]();
      const call=createFeedbackBox(dir);
      return {handle:(_,input,ctx)=>call(input,ctx.check),dispose:call.dispose};
    },
  },officialPlugin("bridge.checklists","外部核对清单","content.checklist","checklists.local",
    "仅在本机查看和保存外部纯文本，不传给模型。关闭后保留已导入清单。",
    contentAction,contentResult,async()=>{
      const {openViewer}=await loaders["bridge.checklists"]();
      return openViewer(dir);
    }),...specialistDefinitions(),...queryDefinitions(),...adapterDefinitions()];
}

export function createDesktopPlugins(dir,{coreOnly,activity=()=>({})}={}) {
  const host=createPluginHost({dir,definitions:desktopDefinitions(dir),coreOnly,
    authorize:({scope,id,permissions})=>scope.source==="desktop"&&permissions.length===1&&(
      id===feedback&&permissions[0]==="feedback.local"||
      id==="bridge.checklists"&&permissions[0]==="checklists.local")});
  const call=input=>host.invoke(capability,input,{scope:{source:"desktop"}});
  return {
    async manage(input) {
      const {op,project,details,...args}=management.parse(input);
      if(op==="content") {
        if((await host.describe()).revision!==args.expected)throw Error("请先刷新扩展设置");
        return host.invoke("content.checklist",args.input,{scope:{source:"desktop"}});
      }
      if(op==="projects")return (await new ProjectRegistry(dir).list())
        .filter(p=>p.registrationId).map(p=>({id:p.id,registration:p.registrationId}));
      const registration=project?.registration;
      if(project&&(await new ProjectRegistry(dir).get(project.id))?.registrationId!==registration)
        throw Error("项目登记已变化，请重新打开扩展管理");
      const view=op==="package"?await host.packages(input):op==="list"?await host.describe(registration):await host.configure({...args,registration});
      if(op==="package"&&!args.confirm)return view;
      if(details)await addActivity(dir,registration,view,activity());
      return view;
    },
    feedback:call,
    async share(id,expected) {
      const {revision}=await host.describe();
      if(expected!==undefined&&revision!==expected)throw Error("扩展设置已变化，请重新核对报告");
      const report=await call({op:"get",id});
      if(revision!==(await host.describe()).revision)throw Error("扩展设置已变化，请重新核对报告");
      return {report,revision};
    },
    close:host.close,
  };
}
