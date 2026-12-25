import {boardNode,type NodeReceipt} from "./board-node.js";
import {boardPrivate} from "./board-private.js";
import {element,field,row,entry,editor,hint,pane,when,select,labelOf,copyText,type TaskUI,type Card} from "./board-view.js";

type Delivery={id:string;by:string;branch:string;commit:string;summary:string;tests:string;files:number;observed:boolean;review?:string;at:number};
type Handoff={id:string;by:string;delivery:string;execution:string;decisions:string;blocked:string;next:string;
  version:number;claimed?:{by:string;here:boolean}};
type Draft={id:string;agent:string;workDir:string;commit:string;prompt:string};
const labels:Record<string,string>={commit:"提交",baseline:"基线",message:"提交说明",remote:"本机远端",target:"目标",dirty:"本机有修改",
  paths:"文件",branch:"分支",workDir:"独立目录",tests:"成员自述检查",review:"合并请求",summary:"改动概况",
  left:"交付 A",right:"交付 B",remoteHead:"远端分支当前提交",observed:"已核实远端与本次提交相同",files:"文件全文",
  id:"记录",delivery:"交付",agent:"接手 Agent",decisions:"决定",next:"下一步",execution:"原执行",blocked:"阻塞",
  title:"目标",criteria:"验收条件",audience:"当前可见成员",unpublishedChanges:"本机有未提交文件",overlap:"可能重叠",
  pushConfirmedByAuthor:"发布者核对过推送",prompt:"草稿",tree:"集成结果",conflicts:"冲突文件",check:"独立检查",
  path:"文件",content:"内容",before:"对照提交",name:"检查项",exit:"退出码",draft:"本机草稿",revision:"交付版本"};
function receiptText(values:Record<string,unknown>) {
  function format(v:unknown):string {
    if(Array.isArray(v)) return v.length?v.map(format).join("\n"):"无";
    if(v && typeof v==="object") return "\n"+receiptText(v as Record<string,unknown>);
    if(typeof v==="boolean") return v?"是":"否";
    return String(v??"无");
  }
  return Object.entries(values).filter(([k,v])=>k!=="status" && k!=="kind" && v!==undefined)
    .map(([k,v])=>(labels[k]||k)+"　"+format(v)).join("\n");
}
type Code={repository:string;baseline:string;target:string;revision:number;deliveries:Delivery[];handoffs:Handoff[]};
type Info={code:Code|null;canSet:boolean;canDeliver:boolean;linked:boolean;confirm:string;checkedAt:string;
  device:string;version:number;drafts:Draft[];
  git:{head:string;branch:string|null;dirty:boolean;shallow:boolean;available:boolean}};

export function boardCode(ui:TaskUI,card:Card) {
  const {api,action}=ui;
  const content=element("div");
  const call=<T>(op:string,args:Record<string,unknown>={})=>api<T>("code",{card:card.id,action:{op,...args}});
  const inspect=async()=>{
    content.replaceChildren();
    show(await call<Info>("inspect"));
  };
  const panel=element("div");
  panel.append(row(action("代码 · 核对本机仓库",inspect),hint("按需读取 Git，不拉取代码")),content);
  function show(info:Info) {
    const {code,git}=info;
    const box=pane(info.linked?"已关联本机仓库":"关联本机仓库",
      hint([git.branch||"HEAD 已分离",git.dirty?"有未提交改动":"无本机改动",git.shallow?"浅克隆":"",when(info.checkedAt)].filter(Boolean).join(" · ")),
      element("p","本机提交 "+git.head,"cb-body"));
    content.replaceChildren(box);
    if(code) box.append(hint("看板仓库 "+code.repository+" · 目标分支 "+code.target),
      element("p","指定基线 "+code.baseline,"cb-body"));
    if(!git.available) return box.append(hint("本机缺少指定基线。请核对仓库和浅克隆范围。"));
    if(!info.linked) {
      if(!code && !info.canSet) return box.append(hint("等待看板或任务负责人设置基线。"));
      const target=entry("目标分支，例如 main",160,code?.target||git.branch||"");
      if(!code) box.append(field("目标分支",target));
      const request=crypto.randomUUID();
      box.append(hint(code?"请人工核对本机与看板的仓库身份。共享祖先不足以证明相同。":
        "成员可见基线提交号和目标分支，不分享目录、远端地址和未提交内容。"),
        action(code?"确认对应此仓库":"确认设置基线",async()=>{
          if(!target.value.trim()) throw Error("请填写目标分支");
          show(await call<Info>("associate",{request,confirm:info.confirm,target:target.value.trim()}));
        },true));
      return;
    }
    if(code) deliveryPanel(box,info,code);
  }
  function deliveryPanel(box:HTMLElement,info:Info,code:Code) {
    const {deliveries}=code;
    const remote=entry("本机远端别名",96,"origin");
    const branch=entry("bridge/…",160,info.git.branch?.startsWith("bridge/")?info.git.branch:"");
    const hash=entry("完整提交号",64,info.git.head);
    const preview=element("div");
    const receipt=element("div");
    let ready=0;
    const actions:Record<string,string>={commit:"提交到新分支",tree:"创建独立工作树",push:"推送分支",publish:"发布交付",
      fetch:"取回指定提交",pinned:"取回交接时的提交",trial:"试合并",handoff:"发布交接",take:"在此设备继续"};
    function show(node:HTMLElement) {
      preview.replaceChildren(node);node.scrollIntoView({block:"nearest"});
    }
    const prepare=async(plan:Record<string,unknown>&{kind:string})=>{
      preview.replaceChildren();
      const request=crypto.randomUUID();
      const seq=++ready;
      const result=await call<{confirm:string;details:Record<string,unknown>}>("preview",{plan,request});
      const label=actions[plan.kind];
      const {nodeReceipt,...visible}=plan;
      const diff=element("pre",receiptText({...visible,...result.details}));
      const choice=pane("核对"+label,diff);
      choice.append(action("确认"+label,async()=>{
        if(seq!==ready) throw Error("输入已修改，请重新预览");
        const result2=await call<{status:string;branch?:string;commit?:string;check?:{exit:number}|null}>("apply",{plan,request,confirm:result.confirm});
        if(result2.branch) branch.value=result2.branch;
        if(result2.commit) hash.value=result2.commit;
        const labels:Record<string,string>={created:"独立工作树已创建",local:"已在本机提交",pushed:"远端提交已核对",
          published:"已发布，请重新核对本机仓库以查看",verified:"已取回并核对原提交",conflict:"存在冲突，未改动本机工作树",
          mergeable:result2.check?.exit?"可合并，空白检查未通过，尚未写回":"可合并，尚未写回",
          handed:"交接已发布",taken:"接手草稿已保存"};
        ready++;preview.replaceChildren();
        receipt.replaceChildren(pane(labels[result2.status]||"操作完成",element("pre",receiptText({...result2}))));
        receipt.scrollIntoView({block:"nearest"});
      },true));
      show(choice);
    };
    const section=(name:string,...items:HTMLElement[])=>{
      const section=element("details");section.append(element("summary",name),...items);box.append(section);
    };
    const tests=editor("自述测试结果，未运行时请注明",2,"",800);
    const proof=element("div");
    let nodeReceipt:NodeReceipt|undefined;
    box.append(boardNode(ui,card.id,[{branch:code.target,commit:code.baseline},...deliveries.map(({branch,commit})=>({branch,commit}))],info.canDeliver,(ref,text,reference)=>{
      branch.value=ref.branch;hash.value=ref.commit;
      nodeReceipt=reference;
      proof.replaceChildren();
      if(reference) {
        proof.append(hint("预览和发布均会核对原节点。"+text),action("移除节点回执",()=>{
          nodeReceipt=undefined;
          proof.replaceChildren();
          tests.dispatchEvent(new Event("input",{bubbles:true}));
        }));
      } else {
        proof.append(hint("旧节点无法在线复核，可手动核对后填写成员说明。"+text));
      }
      tests.dispatchEvent(new Event("input",{bubbles:true}));
      const target=tests.closest("details");
      if(target) target.open=true;
      tests.focus();
    }),field("本机远端别名 · 核对、推送和取回时访问",remote));
    box.addEventListener("input",()=>{ready++;preview.replaceChildren();});
    if(info.canDeliver) {
      const paths=editor("每行一个现有文本文件的相对路径",3);
      const message=entry("提交说明",240);
      section("从基线创建独立工作树或提交",
        hint("创建工作树供独立开发。也可以直接选取当前目录的文件全文提交到新分支，保留原分支和暂存区。"),
        action("预览独立工作树",()=>prepare({kind:"tree"})),field("选择提交文件",paths),field("提交说明",message),
        action("预览提交",()=>prepare({kind:"commit",message:message.value,paths:paths.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)})));
      const summary=editor("要分享的改动概况",2,"",800);
      const review=entry("可选 HTTPS 链接",360);
      const ref=()=>({branch:branch.value,commit:hash.value});
      section("交付已有提交",field("分支",branch),field("提交号",hash),
        hint("推送会发送可达历史，只允许新建 bridge/ 分支。若丢失回执，请重新预览，先核对远端。"),
        action("预览推送",()=>prepare({kind:"push",...ref(),remote:remote.value})),
        field("改动概况",summary),proof,field("验证结果",tests),field("合并请求",review),
        hint("确认后全体看板成员可见。清空远端别名可仅发布本机提交引用。"),
        action("预览发布",()=>prepare({kind:"publish",...ref(),remote:remote.value||undefined,summary:summary.value,
          nodeReceipt,tests:tests.value.trim() || (nodeReceipt?"未另行复验":""),review:review.value||undefined})));
    }
    for(const d of deliveries) {
      const result=pane(labelOf(ui.board,d.by)+" · "+d.branch,
        element("p",d.commit,"cb-body"),hint((d.observed?"发布者曾核对远端":"未核对推送")+" · "+d.files+" 个文件 · "+when(d.at)),
        element("p",d.summary,"cb-body"),hint("成员自述 · "+d.tests),hint("交付编号 "+d.id));
      if(d.review) result.append(element("p",d.review,"cb-body"));
      result.append(action("核对此交付",()=>prepare({kind:"fetch",id:d.id,remote:remote.value})));
      box.append(result);
    }
    if(deliveries.length>1) {
      const list=Object.fromEntries(deliveries.map(d=>[d.id,d.branch+" · "+d.commit.slice(0,9)]));
      const left=select("交付 A",list),right=select("交付 B",list,deliveries.at(-1)!.id);
      box.append(row(left,right,action("预览试合并",()=>prepare({kind:"trial",left:left.value,right:right.value,remote:remote.value}))),
        hint("先对比可能重叠的文件。试合并会检查合并结果相对任务基线新增的空白错误，仍需运行项目测试。"));
    }
    if(deliveries.length && info.canDeliver) {
      const delivery=select("基于哪次交付",Object.fromEntries(deliveries.map(d=>[d.id,d.branch+" · "+d.commit.slice(0,9)])));
      const decisions=editor("关键决定",2,"",800),blocked=editor("阻塞和缺失的材料",2,"",800),next=editor("具体下一步",2,"",800);
      const status=select("原执行状态",{unknown:"待核对",running:"执行中",settled:"已核实结束"});
      section("准备交接",hint("全体看板成员可见。请只填写可公开的摘要，未提交修改和原对话留在本机。"),
        field("交付",delivery),field("原执行状态",status),field("决定",decisions),field("阻塞",blocked),field("下一步",next),
        action("预览交接",()=>prepare({kind:"handoff",delivery:delivery.value,decisions:decisions.value,blocked:blocked.value,
          next:next.value,execution:status.value})));
    }
    section("准备交接 · 仅发给我的设备",boardPrivate(ui,card.id));
    for(const h of [...code.handoffs].reverse()) {
      const d=deliveries.find(d=>d.id===h.delivery);
      const local=info.drafts.find(item=>item.id===h.id);
      const missing=h.version!==info.version || h.execution!=="settled";
      const text=h.version!==info.version?"任务版本已变，请更新交接":h.execution!=="settled"?"请先核对原执行回执":
        h.claimed?labelOf(ui.board,h.claimed.by)+" 已接手":"等待接手";
      const node=pane("交接 · "+text,hint((d?.commit||"缺少交付")+(d?.observed?"":" · 未确认推送")),
        element("p",["决定　"+h.decisions,"阻塞　"+h.blocked,"下一步　"+h.next].join("\n"),"cb-body"));
      if(local) node.append(hint(local.agent+" 本机草稿 · 未发送"),element("pre",local.workDir+"\n"+local.prompt),
        action("复制接手草稿",()=>copyText(local.prompt,ui.message)));
      else if(!missing && info.canDeliver && (!h.claimed || h.claimed.here)) {
        const agent=select("本机 Agent",{Codex:"Codex",AGY:"AGY"});
        node.append(row(agent,action(h.claimed?"恢复本机草稿":"在此设备继续",()=>prepare({kind:"take",id:h.id,agent:agent.value}))),
          action("取回交接时的提交",()=>prepare({kind:"pinned",id:h.id,remote:remote.value})),
          hint("分支前进后仍只取交接版本。接手将新建独立工作树并保留本机草稿，不自动发消息。"));
      }
      box.append(node);
    }
    box.append(preview,receipt);
  }
  return panel;
}
