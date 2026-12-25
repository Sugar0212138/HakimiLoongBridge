import {categories,areas,impacts,setups,isSensitive} from "../shared/feedback-fields.mjs";
import {harnessControls} from "./harness.js";

type Call=<T>(request:Record<string,unknown>)=>Promise<T>;
type Report={report_id:string;category:keyof typeof categories;area:keyof typeof areas;impact:string};
type Summary=Pick<Report,"category"|"area">&{id:string};

export function openFeedback(call:Call,historyOnly=false) {
  const {element,field,area,hint,box,button,notice}=harnessControls;
  const dialog=element("dialog","","harness");
  dialog.id="bridge-feedback";
  dialog.setAttribute("aria-label","产品反馈");
  const status=notice(),content=element("div","","feedback-body"),actions=element("div"),stored=element("div");
  const head=element("header");
  head.append(element("h2",historyOnly?"反馈历史":"产品反馈"),button("关闭 Esc",status,()=>dialog.close()));
  dialog.append(head,content,status);
  dialog.onkeydown=e=>e.stopPropagation();
  dialog.onclose=()=>dialog.remove();
  const select=(labels:Record<string,string>)=>{
    const el=element("select","","select");
    for(const [key,label] of Object.entries(labels)) el.add(new Option(label,key));
    return el;
  };
  const category=select(categories),topic=select(areas),impact=select(impacts),setup=select(setups);
  const description=area("",4);
  description.maxLength=800;
  description.placeholder="想做什么，在哪一步完成或卡住，后来如何继续？";
  const info=box("附带 Bridge 版本、系统类型和处理器架构");
  const form=element("div");
  form.append(field("类型",category),field("功能",topic),field("影响",impact),field("设备场景",setup),
    field("说明 · 最多 800 字",description),info.row);
  let revision=0;
  function invalidate() { revision++;actions.replaceChildren();status.textContent=""; }
  form.oninput=invalidate;
  const preview=button("预览脱敏内容",status,async()=>{
    invalidate();
    const current=revision;
    const report=await call<Report>({op:"preview",draft:{category:category.value,area:topic.value,impact:impact.value,
      setup:setup.value,description:description.value,diagnostics:info.input.checked}});
    if(current!==revision||!dialog.open) return;
    const save=button("确认保存到本机",status,async()=>{
      if(current!==revision) return;
      const saved=await call<Report>({op:"save",id:report.report_id});
      if(current===revision) {
        invalidate();
        description.value="";info.input.checked=false;setup.selectedIndex=0;
      }
      status.textContent="已保存到本机，未分享。";
      await list(saved.report_id);
    },true);
    actions.append(hint("请逐项核对。自动脱敏可能遗漏隐私，修改后需重新预览。"),
      element("pre",JSON.stringify(report,null,2)),save);
    save.scrollIntoView({block:"nearest"});
  },true);
  const options=element("select","","select");
  options.setAttribute("aria-label","已保存反馈");
  const detail=element("div");
  stored.append(element("h3","本机反馈箱"),options,detail);
  let generation=0;
  async function show(id:string) {
    const current=++generation;
    detail.replaceChildren();
    if(!id) return;
    const report=await call<Report>({op:"get",id});
    if(current!==generation||!dialog.open) return;
    const share=async(op:string)=>{
      const result=await call<{cancelled?:boolean}>({op,id});
      status.textContent=result.cancelled?"已取消。":op==="issue"?"已打开草稿。请在网页复核后自行发布。":"已导出。请自行决定是否分享文件。";
    };
    detail.append(element("pre",JSON.stringify(report,null,2)));
    if(!historyOnly) {
      detail.append(button("导出 JSON",status,()=>share("export")));
      if(!isSensitive(report)) detail.append(button("打开 GitHub 草稿",status,()=>share("issue")));
      else detail.append(hint("敏感报告仅供私下处理，请勿公开。"));
    }
    detail.append(button("删除本机反馈",status,async()=>{
      if(!window.confirm("删除这份本机反馈？已导出的文件和外部分享不受影响。")) return;
      await call({op:"delete",id});
      await list();
      status.textContent="已从本机反馈箱删除。";
    }));
  }
  options.onchange=()=>{void show(options.value).catch(e=>status.textContent=String(e));};
  async function list(id="") {
    const current=++generation;
    const rows=await call<Summary[]>({op:"list"});
    if(current!==generation||!dialog.open) return;
    options.replaceChildren(new Option(rows.length?"选择已保存的反馈 · "+rows.length:"还没有本机反馈",""));
    for(const row of rows) options.add(new Option(areas[row.area]+" · "+categories[row.category]+" · "+row.id.slice(0,8),row.id));
    options.value=id;
    await show(options.value);
    if(id) stored.scrollIntoView({block:"nearest"});
  }
  if(historyOnly)content.append(hint("可查看或删除本机报告。需要填写或分享时，请在扩展管理启用产品反馈。"),stored);
  else content.append(hint("只保存主动填写的内容。请勿粘贴凭据、聊天或完整日志。默认不上传，不用于个人记忆。"),
    form,preview,actions,stored);
  document.body.append(dialog);
  dialog.showModal();
  void list().catch(e=>status.textContent=String(e));
  return dialog;
}
