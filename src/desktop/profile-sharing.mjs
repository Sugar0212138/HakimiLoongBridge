import fs from "node:fs/promises";

// The renderer only holds a short-lived ticket. Resolve it after the native
// picker, never accept a renderer-supplied path or Markdown body.
export async function profileDialog(input,{request,win,dialog}) {
  if(input?.op==="release") throw Error("请通过本机导出窗口核对材料");
  if(input?.op!=="export") return request(input);
  const selected=await dialog.showSaveDialog(win,{title:"仅导出刚才核对的正文 · 使用新文件名",
    defaultPath:"application.md",filters:[{name:"Markdown",extensions:["md"]}]});
  if(selected.canceled||!selected.filePath) return {cancelled:true};
  if(!/\.md$/i.test(selected.filePath)) throw Error("仅支持 Markdown 文件");
  const {body}=await request({op:"release",ticket:input.ticket,confirmed:true});
  try {
    await fs.writeFile(selected.filePath,body,{flag:"wx",mode:0o600});
  } catch(e) {
    throw Error(e.code==="EEXIST"?"文件已存在，请重新预览并使用新文件名":"导出失败，请检查文件位置并重新预览");
  }
  return {exported:true};
}
