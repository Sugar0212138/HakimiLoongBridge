import {harnessControls} from "./harness.js";
import {showChecklists} from "./checklists.js";

type Call=<T>(input:Record<string,unknown>)=>Promise<T>;
type Item={id:string;title:string;version:string;source:string;enabled:boolean;status:string;
  projectScoped:boolean;restricted:boolean;evidenceJobs?:number|null;lastEvidence?:number|null;
  localTurns?:number;serviceJobs?:number|null;
  pack?:{title?:string;version?:string;rollback?:string;recovered:boolean};
  provides:Record<string,number>;requires:Record<string,number>;permissions:string[];pending:number;lastUsed:number|null;impact:string};
export type ExtensionList={revision:number;coreOnly:boolean;items:Item[]};
type PackagePreview={confirm:string;changes:{title:string;enabled:boolean;impact:string;permissions:string[];
  from?:string;to?:string;packTitle?:string;bytes?:number;requires?:string[]}[]};

const labels:Record<string,string>={
  ready:"按需启用",loading:"正在加载",active:"已加载",disabled:"已关闭",restricted:"项目已限制",
  failed:"故障",draining:"等待操作结束",safe:"安全启动",incompatible:"平台不兼容",dependency:"依赖不可用",
};
const rights:Record<string,string>={"feedback.local":"本机反馈表单与报告","pdf.source":"获准的 PDF 原文和对应版本缓存",
  "checklists.local":"手动选择的清单和本机清单库",
  "evidence.pages":"本次授权阅读的页面与问题","profile.approved":"已选且授权用于本次材料的贡献字段",
  "nodes.candidates":"已核对的节点条件与历史耗时","nodes.observation":"单次授权采样或一段脱敏日志",
  "agy.conversation":"当前主控输入和会话引用","gemini.conversation":"本轮输入和已批准的接力摘要",
  "codex.execution":"执行模式，工单仍需原审批与预算检查"};

export function openExtensions(call:Call,changed:(list:ExtensionList)=>void) {
  const {element,hint,button,notice}=harnessControls;
  const dialog=element("dialog","","harness");
  dialog.id="bridge-extensions";
  dialog.setAttribute("aria-label","扩展管理");
  const header=element("header"),status=notice(),body=element("div","","extension-body");
  type Project={id:string;registration:string};
  const picker=element("select","","select"),projects=new Map<string,Project>();
  picker.setAttribute("aria-label","扩展设置范围");
  picker.add(new Option("本机默认",""));
  picker.onchange=()=>{body.replaceChildren();void load().catch(e=>status.textContent=String(e));};
  header.append(element("h2","扩展管理"),button("刷新",status,load),button("关闭 Esc",status,()=>dialog.close()));
  dialog.append(header,picker,body,status);
  dialog.onclose=()=>dialog.remove();
  dialog.onkeydown=e=>e.stopPropagation();
  let revision=-1;
  async function load(input:Record<string,unknown>={op:"list"}) {
    const current=picker.value,project=projects.get(current);
    const list=await call<ExtensionList>({...input,project,details:true});
    if(current!==picker.value)return;
    if(list.revision<revision)return;
    revision=list.revision;
    // A committed toggle must reach the still-open help page even if the
    // user has already dismissed the management dialog.
    if(!project)changed(list);
    if(!dialog.open)return;
    body.replaceChildren(hint(list.coreOnly?"安全启动中，已暂停可选扩展。退出安全启动后可修改设置。":
      project?"限制仅作用于所选项目。解除限制仍需本机启用并通过项目授权。":
      "开关保存在本机。启用扩展不会扩大项目权限。项目、审批、执行记录和恢复始终可用。"));
    const names=new Map(list.items.flatMap(item=>Object.keys(item.provides).map(id=>[id,item.title] as const)));
    const review=element("div");
    let sequence=0;
    async function preview(request:Record<string,unknown>) {
      const token=++sequence;
      review.replaceChildren();
      const operation={op:"package",expected:list.revision,request};
      const plan=await call<PackagePreview>(operation);
      if(token!==sequence||!review.isConnected)return;
      if(!plan.changes.length){review.append(hint("此组合已生效"));return;}
      review.append(hint("请核对变更 · 仅保存在本机，不联网。已有记录与项目限制保留。"));
      for(const item of plan.changes) {
        const rightsText=item.permissions.map(p=>rights[p]??p).join("、");
        const version=item.to?" · "+item.from+" → "+item.to+" · 两个版本槽共 "+item.bytes+" 字节":"";
        const deps=item.requires?.map(id=>names.get(id)??id).join("、")||"无";
        review.append(hint([item.title+(item.enabled?" · 启用":" · 停用")+version,item.packTitle,
          "范围 · "+rightsText,item.to?"依赖 · "+deps:undefined,item.impact].filter(Boolean).join(" ")));
      }
      review.append(button("确认应用变更",status,async()=>{
        if(token===sequence&&review.isConnected)await load({...operation,confirm:plan.confirm});
      },true),button("取消变更",status,()=>{sequence++;review.replaceChildren();}));
      review.scrollIntoView({block:"nearest"});
    }
    if(!project&&!list.coreOnly) {
      const panel=harnessControls.group("组合配置与官方离线包");
      const preset=element("select","","select");
      preset.setAttribute("aria-label","扩展组合");
      for(const [id,title] of Object.entries({minimal:"仅内核",development:"软件开发",research:"科研写作",
        hpc:"HPC",team:"团队协作",full:"完整配置"}))preset.add(new Option(title,id));
      const file=element("input");
      file.type="file";file.accept=".json";file.hidden=true;file.setAttribute("aria-label","官方扩展包");
      preset.onchange=()=>{sequence++;review.replaceChildren();};
      file.onchange=async()=>{
        const selected=file.files?.[0];
        if(!selected)return;
        file.value="";
        const token=++sequence;
        review.replaceChildren();status.textContent="";
        try {
          if(selected.size>16384)throw Error("官方包过大，请核对版本");
          const text=await selected.text();
          if(token===sequence)await preview({action:"import",text});
        } catch(e){status.textContent=String(e);}
      };
      panel.append(hint("组合只调整本机开关。也可在下方逐项设置。官方规则包不会执行外部脚本。"),
        preset,button("预览组合",status,()=>preview({action:"preset",name:preset.value})),
        file,button("导入官方包",status,()=>file.click()));
      body.append(panel,review);
    }
    for(const item of list.items) {
      if(project&&!item.projectScoped)continue;
      const row=element("section");
      row.dataset.extension=item.id;
      const heading=element("div","","extension-title");
      heading.append(element("strong",item.title),element("span",labels[item.status]??item.status));
      const set=(enabled:boolean)=>load({op:"set",id:item.id,enabled,expected:list.revision});
      if(!list.coreOnly&&item.status!=="incompatible") {
        if(project)heading.append(button(item.restricted?"解除限制":"限制此项目",status,()=>set(item.restricted)));
        else {
          if(item.status==="failed")heading.append(button("重试",status,()=>set(true)));
          heading.append(button(item.enabled?"停用":"启用",status,()=>set(!item.enabled),!item.enabled));
        }
      }
      const required=Object.keys(item.requires).map(id=>names.get(id)??id);
      const detail=element("details");
      detail.append(element("summary","版本、权限与运行情况"),
        hint([item.source==="builtin"?"官方内置":item.source,item.version,
          required.length?"依赖 "+required.join("、"):"无扩展依赖"].join(" · ")),
        hint("访问范围 · "+(item.permissions.map(p=>rights[p]??p).join("、")||"无")),
        hint("共享工作进程，独立内存用量未知"));
      if(item.evidenceJobs!==undefined) {
        detail.append(hint("最近证据工单更新 · "+(item.lastEvidence?new Date(item.lastEvidence).toLocaleString():"暂无记录")));
        if(item.evidenceJobs!==0)heading.append(hint(item.evidenceJobs===null?"工单状态未知":"进行中 "+item.evidenceJobs+" 个证据工单"));
      } else if(item.id==="bridge.feedback")detail.append(hint("进行中 "+item.pending+" · 本次启动最近使用 "+
        (item.lastUsed?new Date(item.lastUsed).toLocaleString():"未使用")));
      else detail.append(hint("按请求释放，未记录使用时间。"));
      if(item.pack) {
        heading.append(hint(item.pack.version?"官方包 "+item.pack.version:"内置规则"));
        if(item.pack.recovered)row.append(hint("当前包不可用，已恢复到兼容版本。请移除或导入新版。"));
        if(item.pack.title)detail.append(hint(item.pack.title));
        if(!project&&!list.coreOnly) {
          if(item.pack.rollback)detail.append(button("回滚到 "+item.pack.rollback,status,()=>preview({action:"rollback",id:item.id})));
          detail.append(button("移除独立包",status,()=>preview({action:"remove",id:item.id})));
        }
      }
      if(item.localTurns)heading.append(hint("本窗口跟踪 "+item.localTurns+" 轮"));
      if(item.serviceJobs!==undefined&&item.serviceJobs!==0)
        heading.append(hint(item.serviceJobs===null?"服务工单状态未知":"服务跟踪 "+item.serviceJobs+" 个工单"));
      row.append(heading,hint(item.impact),detail);
      if(item.id==="bridge.checklists"&&["ready","active"].includes(item.status)) {
        const content=element("div");
        row.append(button("查看外部清单",status,()=>showChecklists(content,call,list.revision,status)),content);
      }
      body.append(row);
    }
  }
  document.body.append(dialog);
  dialog.showModal();
  void call<Project[]>({op:"projects"}).then(rows=>{
    if(!dialog.open)return;
    for(const p of rows) {
      projects.set(p.registration,p);
      picker.add(new Option("项目 · "+p.id,p.registration));
    }
  }).catch(e=>status.textContent=String(e));
  void load().catch(e=>status.textContent=String(e));
  return dialog;
}
