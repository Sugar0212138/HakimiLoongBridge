import {objectivePlan} from "./objective-plan.js";
import {measurementPanel,referenceStates,workflowPanel} from "./objective-workflows.js";
import {element,field,row,entry,editor,hint,pane,select,when,type Invoke,type Button,type Board,type Index} from "./board-view.js";

type Goal={id:string;revision:string;goal:string;purpose:string;requirements:string[];at:number};
type Verified={os:string;checked:number};
type Source={id:string;project:string;alias:string;input:string;location:string;paths:string[];version:string;
  lastKnown?:Verified&{node:string};environment?:Verified&{runtime:string;architecture:string;free:number;
    actions:string[];tools:string[];gpu?:{id:string;reserved:boolean;utilization?:number|null}};
  commit?:string;node?:string;available:boolean};
type View=Goal & {controller:string;history:Goal[];sources:Source[];pending:{id:string;outdated:boolean}[]};
type Citation={reference:string;alias:string;path:string;locator:string;claim:string;quote?:string;limit:string;value?:string;
  contribution?:string;basis?:string;version:string;commit?:string};
type Matrix={rows:{requirement:string;count:number;status:string;evidence:{conflict:boolean;references:Citation[]}[]}[];
  unavailable:{reference:string;status:string}[]};
const modes={career:"求职",research:"科研",other:"其他"};
const lines=(v:string)=>v.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
function group(label:string,...nodes:HTMLElement[]) {
  const section=element("details");section.append(element("summary",label),...nodes);return section;
}
const labels:Record<string,string>={...referenceStates,
  gap:"缺少证据",conflict:"数据冲突",review:"待复核"};
export type ObjectiveCall=<T>(kind:string,fields?:Record<string,unknown>)=>Promise<T>;
export function objectivesPanel(project:string,projects:string[],registration:string,invoke:Invoke,action:Button,
  planner?:(controller:string,prompt:string)=>Promise<string>) {
  const root=element("div");
  let selected="",revision="";
  const relay=<T>(project_id:string,collaboration:Record<string,unknown>)=>invoke<T>("app_project_relay",{project_id,collaboration});
  const call:ObjectiveCall=(kind,fields={})=>relay(project,{op:"objective",registration,action:kind==="list"?
    {kind}:{kind,id:selected,...(kind==="new"?{}:{revision}),...fields}});
  const load=async()=>{
    root.replaceChildren(hint("请在发起项目和来源项目分别启用工作空间分享。默认仅本机本人可见。"));
    const goals=await call<Goal[]>("list");
    const goal=goals.find(g=>g.id===selected)??goals.at(-1);
    const create=edit();
    if(!goal) {root.append(create);return;}
    selected=goal.id;revision=goal.revision;
    const pick=select("当前工作空间",Object.fromEntries(goals.map(g=>[g.id,g.goal])),selected);
    root.append(row(pick,action("打开工作空间",()=>{selected=pick.value;return load();})),group("新建工作空间",create));
    const g=await call<View>("view");
    root.append(pane(g.goal,hint(g.requirements.join(" · ")),hint("待重验引用 "+g.pending.filter(p=>p.outdated).length),
      group("修改目标与查看历史",edit(g),...g.history.map(v=>hint(when(v.at)+" · "+v.goal+" · "+v.requirements.join(" / "))))));
    const list=pane("项目与执行位置",group("添加来源",attach()));
    for(const s of g.sources) {
      const last=s.lastKnown,env=s.environment;
      const status=s.available?(s.location==="local"?"本机":"服务器")+" · "+(s.commit||s.version).slice(0,12):
        last?"节点离线 · 上次已知 "+last.os+" · "+last.node+" · "+when(last.checked):"待核对来源或权限";
      list.append(row(hint(s.alias+" · "+status),action("移除关联",async()=>{await call("unbind",{source:s.id});await load();})));
      if(s.available && env) {
        list.append(hint("节点 "+s.node+" · "+env.os+" "+env.architecture+" · "+env.runtime+" · "+when(env.checked)),
          hint("空闲 "+env.free+" · 可用操作 "+(env.actions.join(" / ")||"无")+" · 工具 "+(env.tools.join(" / ")||"未登记")));
        if(env.gpu) list.append(hint("GPU "+env.gpu.id+(env.gpu.reserved?" 已预留":" 未预留")+
          " · 利用率 "+(env.gpu.utilization==null?"未知":env.gpu.utilization+"%")));
      }
    }
    root.append(list,objectivePlan(g,call,action,planner));
    const available=g.sources.filter(s=>s.available && s.paths.length);
    if(available.length) root.append(group("申请引用证据",evidence(g,available)));
    const report=element("div");
    const update=async()=>{
      const m=await call<Matrix>("matrix");
      render(m,report,update);
      report.append(workflowPanel(g.purpose,g.sources,m.rows.flatMap(r=>r.evidence.flatMap(e=>e.references)),call,action));
    };
    root.append(pane("证据",action("核对来源与缺口",update),report));
  };
  function edit(goal?:Goal) {
    const title=entry("本机目标",200,goal?.goal||"");
    const purpose=select("用途",modes,goal?.purpose||"career");
    const criteria=editor("每行一项验收要求",3,goal?.requirements.join("\n")||"",2000);
    const id=goal?.id||crypto.randomUUID();
    return pane(goal?"调整后旧引用需要重新确认":"新建工作空间",field("目标",title),field("用途",purpose),field("验收要求",criteria),
      action(goal?"确认新修订":"创建工作空间",async()=>{
        const result=await call<Goal>(goal?"revise":"new",{id,goal:title.value,purpose:purpose.value,requirements:lines(criteria.value)});
        selected=result.id;await load();
      },true));
  }
  function attach() {
    const picker=select("来源项目",Object.fromEntries(projects.map(p=>[p,p])));
    const alias=entry("显示别名",60);
    const input=select("版本依据",{files:"已授权资料清单",git:"干净 Git 提交"});
    const location=select("执行位置",{local:"本机",server:"服务器"});
    const position=entry("项目中心位置编号（留空使用默认节点）",36);
    position.hidden=true;location.onchange=()=>{position.hidden=location.value!=="server";};
    const paths=editor("相对路径，每行一项。只核对 Git 提交可留空",3);
    const output=element("div"),slot=element("div");
    let ref:(()=>unknown)|undefined;
    const loadBoard=action("选择已关联任务卡",async()=>{
      const id=picker.value;
      const index=await relay<Index>(id,{op:"list"});
      const list:{binding:string;card:string;name:string}[]=[];
      for(const c of index.connections) {
        const {board}=await relay<{board:Board}>(id,{op:"sync",registration:index.registration,binding:c.binding});
        for(const card of board.cards) list.push({binding:c.binding,card:card.id,name:c.goal+" · "+card.title});
      }
      const pick=select("关联任务",{"":"不关联",...Object.fromEntries(list.map((c,i)=>[i,c.name]))});
      ref=()=>{const item=list[Number(pick.value)];return pick.value && item?{binding:item.binding,card:item.card,
        position:location.value==="server"?position.value.trim()||undefined:undefined}:undefined;};
      slot.replaceChildren(pick);output.replaceChildren();
    });
    picker.onchange=()=>{ref=undefined;slot.replaceChildren();};
    const form=pane("仅本机绑定，不上传目录",row(picker,alias),row(input,location),position,paths,loadBoard,slot,output);
    form.addEventListener("input",()=>output.replaceChildren());
    form.append(action("预览来源",async()=>{
      const spec={project:picker.value,alias:alias.value,input:input.value,paths:lines(paths.value),location:location.value,board:ref?.()};
      const s=await call<Source&{confirm:string}>("preview",spec);
      output.replaceChildren(element("pre",[s.alias,s.commit||s.version,s.node||"本机",...s.paths].join("\n")),
        action("确认绑定",async()=>{await call("bind",{...spec,confirm:s.confirm});await load();}));
    }));
    return form;
  }
  function evidence(g:Goal,list:Source[]) {
    const source=select("来源",Object.fromEntries(list.map(s=>[s.id,s.alias])));
    const req=select("要求",Object.fromEntries(g.requirements.map(v=>[v,v])));
    const type=select("类型",{code:"代码",paper:"文献",test:"测试",contribution:"个人贡献"});
    const file=select("文件",{}),start=entry("起始行或物理页",7,"1","number"),end=entry("结束行，可选",7,"","number");
    const update=()=>file.replaceChildren(...list.find(s=>s.id===source.value)!.paths.map(p=>new Option(p,p)));
    update();source.onchange=update;
    const quote=entry("",1,"","checkbox");
    const metrics=g.purpose==="research"?measurementPanel():undefined;
    const inputs=Object.entries({question:"具体问题",claim:"主张",limit:"无法支持什么",experiment:"可选 · 原始实验标识",
      experimentVersion:"实验版本",value:"数值与单位",contribution:"本人职责",basis:"归属依据"}).map(([k,v])=>[k,entry(v,240)] as const);
    const view=element("div");
    const form=pane("仅向当前目标授权，24 小时有效",row(req,source,type),file,row(start,end),...inputs.map(([,el])=>el),
      field("允许引用短摘录",quote),view);
    form.addEventListener("input",()=>view.replaceChildren());
    if(metrics) form.append(metrics.panel);
    form.append(action("预览证据",async()=>{
      const spec={requirement:req.value,source:source.value,type:type.value,path:file.value,start:Number(start.value),
        end:end.value?Number(end.value):undefined,expires:Date.now()+86400000,shareQuote:quote.checked,measurement:metrics?.read(),
        ...Object.fromEntries(inputs.map(([k,v])=>[k,v.value||undefined]))};
      const result=await call<{confirm:string;localPreview:string;locator:string;cached:boolean}>("offer",spec);
      view.replaceChildren(hint(g.goal+" · "+result.locator+(result.cached?" · 已复用缓存":"")),
        hint(quote.checked?"含下列短摘录":"下列原文仅本机预览"),element("pre",result.localPreview),
        action("批准本次引用",async()=>{await call("approve",{...spec,confirm:result.confirm});await load();}));
    }));
    return form;
  }
  function render(result:Matrix,report:HTMLElement,update:()=>Promise<void>) {
    report.replaceChildren();
    for(const item of result.rows) {
      const box=pane(item.requirement+" · "+labels[item.status]+" · "+item.count+" 组");
      for(const source of item.evidence) for(const r of source.references) {
        const block=pane(r.alias+" · "+r.locator,hint([r.claim,r.value,r.quote].filter(Boolean).join(" · ")),
          hint("限制　"+r.limit),hint(r.contribution?"本人职责待确认　"+r.contribution+" · "+r.basis:"无个人归属依据"),
          hint(r.path+" · "+(r.commit||r.version)),hint("引用 "+r.reference));
        block.append(action("撤销引用",async()=>{await call("revoke",{reference:r.reference});await update();}));
        box.append(block);
      }
      report.append(box);
    }
    for(const r of result.unavailable) report.append(hint(r.reference+" · "+labels[r.status]));
  }
  return {root,load};
}
