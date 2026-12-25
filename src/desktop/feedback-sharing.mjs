import fs from "node:fs/promises";
import {isDeepStrictEqual} from "node:util";
import { categories, areas, isSensitive } from "../shared/feedback-fields.mjs";

export async function shareSavedFeedback(input,{worker,...native}) {
  let expected;
  return handleFeedback(input,{...native,request:async({id})=>{
    const result=await worker.request({kind:"feedback_share",idToShare:id,expected});
    expected=result.revision;
    return result.report;
  }});
}

// Only the main process can use native dialogs. The renderer never supplies
// the exported body, destination path or external URL.
export async function handleFeedback(input,{request,dialog,win,shell}) {
  if(input?.op!=="export" && input?.op!=="issue") return request(input);
  const report=await request({op:"get",id:input.id});
  const verify=async()=>{
    if(!isDeepStrictEqual(report,await request({op:"get",id:input.id})))throw Error("报告已变化，请重新核对");
  };
  const body=JSON.stringify(report,null,2);
  if(input.op==="export") {
    const save=await dialog.showSaveDialog(win,{title:"导出本地反馈 · 请使用新文件名",
      defaultPath:"bridge-feedback-"+report.report_id+".json",filters:[{name:"JSON",extensions:["json"]}]});
    if(save.canceled || !save.filePath) return {cancelled:true};
    await verify();
    try { await fs.writeFile(save.filePath,body+"\n",{flag:"wx",mode:0o600}); }
    catch(err) {
      if(err.code==="EEXIST") throw Error("目标已存在，请选择新文件名");
      throw Error("无法导出反馈，请检查保存位置");
    }
    return {exported:true};
  }
  if(isSensitive(report)) throw Error("敏感报告请私下处理，不能打开公开草稿");
  const url=new URL("https://github.com/Sugar0212138/HakimiLoongBridge/issues/new");
  url.searchParams.set("title","[Bridge] "+areas[report.area]+" · "+categories[report.category]);
  url.searchParams.set("body","```json\n"+body.replaceAll("`","\\u0060").replaceAll("@","\\u0040")+"\n```");
  if(url.href.length>7500) throw Error("草稿链接过长，请改用导出 JSON");
  const answer=await dialog.showMessageBox(win,{type:"warning",title:"确认分享至 GitHub",buttons:["取消","打开 GitHub 草稿"],
    defaultId:0,cancelId:0,message:"打开后以下内容会发送给 GitHub，并可能留在浏览器历史中。发布需在网页另行确认。",
    detail:body});
  if(answer.response!==1) return {cancelled:true};
  await verify();
  await shell.openExternal(url.href);
  return {opened:true};
}
