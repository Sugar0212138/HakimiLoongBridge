import {element,field,row,entry,editor,hint,pane,when,select,copyText,type TaskUI} from "./board-view.js";

type Content={text:string;source:string;mode:string;files:{path:string;text:string}[]};
type Meta={id:string;from:string;to:string;expires:number};
type Inbox={fingerprint:string;peers:string[];items:Meta[];received:(Meta&{at:number;source:string})[]};
type Preview={confirm:string;bytes:number;redacted:boolean;content:Content};
const present=(c:Content)=>[c.source,c.text,...c.files.map(f=>f.path+"\n"+f.text)].join("\n\n");
export function boardPrivate(ui:TaskUI,card:string) {
  const {action,board}=ui;
  const device=(id:string)=>(board.devices.find(d=>d.id===id)?.name||"设备")+" · "+id;
  const api=<T>(kind:string,extra:Record<string,unknown>={})=>ui.api<T>("code",{card,action:{op:"private",action:{kind,...extra}}});
  const panel=element("div"),body=element("div");
  const refresh=async(kind="list")=>show(await api<Inbox>(kind));
  panel.append(hint("默认关闭。两端分别启用，直接从另一台设备核对指纹。不要把指纹发到团队讨论。"),
    row(action("启用本机私有接续",()=>refresh("enable")),action("刷新本人设备与私件",()=>refresh())),body);
  function show(data:Inbox) {
    body.replaceChildren(hint("本机指纹 "+data.fingerprint));
    if(data.peers.length) {
      const target=select("收件设备",Object.fromEntries(data.peers.map(id=>[id,device(id)])));
      const identity=entry("收件设备显示的指纹",24);
      const source=select("来源",{Codex:"Codex",AGY:"AGY",Gemini:"Gemini",other:"其他"});
      const mode=select("范围",{summary:"仅摘要",excerpt:"已导出的片段",transcript:"已导出的完整记录"});
      const input=editor("只粘贴已确认导出的内容",4,"",60000);
      const check=entry("",1,"","checkbox");
      const paths=editor("仅限基线已有的文本文件，每行一个相对路径",2,"",3200);
      paths.disabled=true;
      check.onchange=()=>{paths.disabled=!check.checked;};
      const view=element("div");
      const form=pane("仅发给我的设备",field("接收设备",target),field("核对对方指纹",identity),
        row(source,mode),field("导出文本",input),field("附加尚未提交的修改",check),paths);
      form.addEventListener("input",()=>view.replaceChildren());
      form.append(action("预览私件",async()=>{
        const draft={id:crypto.randomUUID(),to:target.value,fingerprint:identity.value.trim(),source:source.value,mode:mode.value,
          text:input.value,paths:check.checked?paths.value.split(/\r?\n/).map(p=>p.trim()).filter(Boolean):[],expires:Date.now()+3600000};
        const result=await api<Preview>("preview",draft);
        view.replaceChildren(hint(device(draft.to)+" · "+result.bytes+" B · "+when(draft.expires)+" 前有效 · "+
          (result.redacted?"已遮盖疑似私密信息":"未自动遮盖，请人工检查")),element("pre",present(result.content)),
          action("加密并投递",async()=>{
            await api("send",{...draft,confirm:result.confirm});
            view.replaceChildren(hint("已投递，请在目标设备查收"));
            await refresh();
          },true));
      }),view);
      body.append(form);
    } else body.append(hint("尚无已启用的本人其他设备"));
    for(const item of data.items) {
      const out=item.from===board.device;
      const ref=pane((out?"已投递 · ":"待接收 · ")+device(out?item.to:item.from),hint("有效至 "+when(item.expires)));
      const id=item.id;
      if(out) ref.append(action("撤回投递",async()=>{await api("revoke",{id});await refresh();}),hint("已保存的副本仍会保留。"));
      else {
        const fingerprint=entry("发件设备显示的指纹",24);
        ref.append(row(fingerprint,action("核对并接收",async()=>{await api("receive",{id,fingerprint:fingerprint.value.trim()});await refresh();})));
      }
      body.append(ref);
    }
    for(const item of [...data.received].reverse()) {
      const {id}=item;
      const view=element("div");
      body.append(pane("本机已收 · "+item.source+" · "+when(item.at),hint(device(item.from)),action("回看记录",async()=>{
        const {content}=await api<{content:Content}>("history",{id});
        const summary=editor("请整理接续摘要",3,item.mode==="summary"?content.text:"",60000);
        view.replaceChildren(element("pre",present(content)),hint("未确认原生会话，无法直接续接。整理摘要后可复制到新会话，由你确认发送。"),
          summary,action("复制新会话摘要",()=>copyText(summary.value,ui.message)));
        if(content.files.length) {
          const result=element("div");
          view.append(action("在独立目录预演",async()=>{
            result.replaceChildren();
            const r=await api<{workDir:string;files:{path:string;conflict:boolean;diff:string;localDiff?:string}[]}>("trial",{id});
            result.append(hint(r.workDir),...r.files.map(f=>element("pre",f.path+(f.conflict?" · 本机已有不同修改":"")+
              "\n基线 → 收到的草稿\n"+f.diff+(f.localDiff?"\n基线 → 本机文件\n"+f.localDiff:""))));
          }),result);
        }
      }),view));
    }
  }
  return panel;
}
