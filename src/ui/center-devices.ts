import {harnessControls} from "./harness.js";
import {input,select} from "./profile-editor.js";
const {element,field,hint,button,notice,group}=harnessControls;
type Call=<T>(payload:Record<string,unknown>)=>Promise<T>;
type Identity={os:string;architecture:string};
type Location={id:string;node:string;instance:string;checked:number;expires:number;status:string;rights:string[];revision:string};
type Host=Identity&{id:string;name:string;kind:string;locations:Location[];revision:string};
type Snapshot={local:Identity&{id:string};slots:string[];hosts:Host[]};
type Candidate=Identity&{host:string;node:string;instance:string;ticket:string;expires:number;rights:string[];project:string};
const kinds={computer:"远程主机",server:"服务器"};
const labels:Record<string,string>={view:"查看",create:"建副本",run:"执行",deliver:"交付",archive:"回收",models:"模型",metrics:"整机资源",logs:"脱敏日志",control:"接管和取消"};
const status:Record<string,string>={verified:"上次已核对",expired:"已过期",offline:"暂时离线",denied:"授权已失效，请重新登记"};
const rights=(r:string[])=>r.map(k=>labels[k]||k).join("、")||"无";
const when=(n:number)=>new Date(n).toLocaleString();
const system=(info:Identity)=>info.os+" / "+info.architecture;

export function showDevices(call:Call,onChange:()=>void) {
  if(document.getElementById("center-devices"))return;
  const panel=element("dialog","","delwo-dialog harness"),top=element("div","","delwo-head"),
    body=element("div","","delwo-body"),message=notice();
  panel.id="center-devices";
  panel.setAttribute("aria-label","设备管理");
  const act=(label:string,fn:()=>unknown,primary=false)=>button(label,message,async()=>{
    if(body.inert)return;
    body.inert=true;
    try {await fn();}finally{body.inert=false;}
  },primary);
  top.append(element("strong","设备管理"),button("关闭",message,()=>panel.close()));
  panel.append(top,body,message);
  panel.onclose=()=>{panel.remove();onChange();};
  panel.onkeydown=e=>e.stopPropagation();
  document.body.append(panel);panel.showModal();
  async function render(current="") {
    const data=await call<Snapshot>({op:"devices"});
    if(!panel.open)return;
    body.replaceChildren(element("strong","本机 · "+system(data.local)),hint("本机登记 "+data.local.id));
    for(const host of data.hosts) {
      const block=group(host.name+" · "+kinds[host.kind as keyof typeof kinds]+" · "+system(host),true);
      block.append(hint("主机编号 "+host.id));
      for(const link of host.locations) {
        const section=element("section");
        section.append(element("strong",status[link.status]+" · "+rights(link.rights)),
          hint("节点 "+link.node+" · 实例 "+link.instance),
          hint("上次确认 "+when(link.checked)+" · 到期 "+when(link.expires)),
          act("重新核对",async()=>{
            const {status}=await call<{status:string}>({op:"verifyDevice",id:link.id});
            await render();
            message.textContent=status==="verified"?"已核对原节点和授权。":status==="offline"?
              "节点未连接，未改变原作业。":"节点或权限不再匹配，已移除该位置，请重新确认。";
          }),
          act("移除位置",async()=>{
            if(!confirm("仅移除本地位置？保留连接文件、原工作区和作业。"))return;
            await call({op:"forgetLocation",id:link.id,revision:link.revision});
            await render();
          }),
          act("撤销目录授权",async()=>{
            if(!confirm("由节点撤销当前连接的项目中心访问权？原看板和工作区授权不变。再次使用需管理员更新授权。"))return;
            await call({op:"withdrawDevice",id:link.id,revision:link.revision,confirmed:true});
            await render();
            message.textContent="节点已确认撤销。";
          }));
        block.append(section);
      }
      block.append(act("移除设备",async()=>{
        if(!confirm("移除此设备在项目中心的全部位置？保留原节点、作业、授权和连接文件。"))return;
        await call({op:"forgetDevice",host:host.id,revision:host.revision});
        await render();
      }));
      body.append(block);
    }
    const form=group("登记远程主机或服务器",true);
    form.append(hint("只使用已配置的本机回环地址或 SSH 隧道。请先向管理员确认节点身份和目录权限。"),
      act("导入连接文件",async()=>{
        const result=await call<{slot?:string}>({op:"importDevice"});
        if(result.slot)await render(result.slot);
      }),hint("导入会在本机数据目录保存连接凭据。只选可信来源的 JSON。"));
    if(data.slots.length) {
      const choices=select(Object.fromEntries(data.slots.map(s=>[s,(s.startsWith("board-")?"工作区 · ":"连接 · ")+s.slice(s.indexOf("-")+1)])),current);
      const result=element("div");
      choices.onchange=()=>result.replaceChildren();
      form.append(field("本机已配置的连接",choices),act("核对节点身份",async()=>{
        result.replaceChildren();
        const info=await call<Candidate>({op:"previewDevice",slot:choices.value});
        const previous=data.hosts.find(h=>h.id===info.host);
        const name=input(previous?.name||"","例　实验室计算机"),kind=select(kinds,previous?.kind);
        name.maxLength=64;
        if(previous)name.disabled=kind.disabled=true;
        result.append(hint(info.project+" · "+system(info)),hint("主机 "+info.host),
          hint("节点 "+info.node+" · 实例 "+info.instance),
          hint("权限 "+rights(info.rights)+" · 到期 "+when(info.expires)),
          field("本机显示名称",name),field("设备类型",kind),
          act(previous?"追加到已登记设备":"确认登记",async()=>{
            await call({op:"pairDevice",ticket:info.ticket,name:name.value,kind:kind.value});
            await render();message.textContent="登记成功，未启动任何作业。";
          },true));
      }),result);
    }
    body.append(form);
  }
  void render().catch(e=>{message.textContent=String(e);});
}
