import {element,field,row,entry,editor,hint,pane,select,when,type Button} from "./board-view.js";
import type {ObjectiveCall} from "./objectives.js";

type Source={alias:string;available:boolean;id:string;node?:string;commit?:string;version:string};
type Goal={id:string;controller:string;sources:Source[];goal:string;requirements:string[]};
type Step={id:string;alias:string;action:string;criteria:string;task:string;after:string[];seconds:number;retry:number;tokens:number;
  version:string;node?:string;commit?:string;space?:string;state:string;job?:string;reason?:string;checked?:number;logBytes?:number;
  logTotal?:number;logIncomplete?:boolean;request:string;result?:{exit?:number;neverStarted?:boolean};environment?:{os:string}};
type Plan={id:string;confirm:string;status:string;tasks:Step[];at:number;usage:{seconds:number;tokens:number;heldTokens:number;
  reserved:number;retries:number;queueMs:number;unknown:number;bytes:number};transfer?:{from:string;to:string}};
const actions={inspect:"核对输入",diff:"Git 空白检查",test:"固定测试",build:"构建",codex:"节点 Codex",agy:"节点 AGY",
  human:"人工检查",gemini:"等待 Gemini 网页判断"};
const labels:Record<string,string>={ready:"已批准",waiting:"等待条件",pending:"等待",running:"执行中",paused:"暂停",
  reserved:"已预留",unknown:"待核对",done:"已结束",complete:"计划已完成",cancelled:"已取消",cancelling:"核对取消",
  stopped:"已停止",failed:"未通过",blocked:"上游未通过",budget:"预算不足",busy:"节点或 GPU 忙",
  unavailable:"权限或来源不可用",human:"需确认",taken:"已由其他设备接管",capability:"缺少能力、副本或额度"};
const label=(k:string)=>labels[k]||actions[k as keyof typeof actions]||k;
const num=(v:number)=>entry("",8,String(v),"number");
const split=(v:string)=>v.split(/[\s,，]+/).filter(Boolean);
export function objectivePlan(g:Goal,api:ObjectiveCall,button:Button,planner?:((controller:string,prompt:string)=>Promise<string>)) {
  const sources=g.sources.filter(s=>s.available);
  const panel=pane("任务与预算"),progress=element("div");
  const summary=(s:Step)=>[s.id+" · "+s.alias+" · "+label(s.action),s.task,"验收　"+s.criteria,
    (s.node||"本机")+" · "+(s.commit||s.version),s.space?"执行副本 "+s.space:"",
    "依赖 "+(s.after.join(" / ")||"无")+" · "+s.seconds+" 秒 · "+s.tokens+" token · 重试 "+s.retry].filter(Boolean).join("\n");
  const load=async()=>render(await api<Plan|null>("progress"));
  let next=0;
  const render=(p:Plan|null)=>{
    progress.replaceChildren();
    if(!p) return;
    const command=async(kind:string,extra={})=>render(await api<Plan>(kind,{plan:p.id,...extra}));
    const u=p.usage;
    if(p.transfer && p.status==="paused") progress.append(hint("主控从 "+p.transfer.from+" 切到 "+p.transfer.to+"，核对原作业后再恢复。"));
    progress.append(hint(label(p.status)+" · "+when(p.at)+" · 计划 "+p.id),
      hint("运行 "+u.seconds+" 秒 · 已预留 "+u.reserved+" 秒 · 排队 "+u.queueMs+" ms · 重试 "+u.retries),
      hint("模型 "+u.tokens+" token · 未知用量 "+u.unknown+" 项 · 已预留 "+u.heldTokens+" · 节点有效载荷 "+u.bytes+" B"));
    if(!["complete","cancelled","stopped"].includes(p.status)) {
      progress.append(row(button("检查原作业并推进",()=>command("tick")),
        button(p.status==="paused"?"恢复计划":"暂停计划",()=>command(p.status==="paused"?"resume":"pause")),
        button("请求取消计划",()=>command("cancel"))));
    }
    for(const t of p.tasks) {
      const slot=pane(t.id+" · "+label(t.state)+(t.reason?" · "+label(t.reason):""),
        hint(t.task),hint(t.criteria));
      if(t.job) slot.append(hint((t.environment?.os||"")+" · 作业 "+t.job+" · 日志 "+(t.logBytes||0)+" B"),
        hint("上次核对 "+(t.checked?when(t.checked):"未知")+" · 退出码 "+(t.result?.exit??"未知")));
      if(t.job && t.logIncomplete) slot.append(hint("日志未完整保存，原输出 "+(t.logTotal??"未知")+" B，请在节点核对。"));
      if(t.state==="unknown" && !t.job) slot.append(hint("派单 "+t.request+" · 尚未收到作业编号。请先核对原节点，勿另行补发。确认取消后，须由原节点核实才能释放预留。"));
      if(t.result?.neverStarted) slot.append(hint("原节点已确认未启动，派单已关闭，预留已释放。"));
      if(t.state==="pending" && t.reason==="human") {
        const note=entry("已确认的判断与依据",600);
        slot.append(row(note,button("确认并继续",()=>command("decide",{task:t.id,note:note.value}))));
      }
      progress.append(slot);
    }
  };
  panel.append(hint("工作空间 "+g.id+"。先查原计划，核对后再批准新步骤。"),button("查看原计划",load),progress);
  if(!sources.length) return panel;
  const form=element("details"),rows=element("div"),preview=element("div");
  const maxTime=num(3600),maxTokens=num(0),parallel=num(2);
  const items=new Map<string,{read:()=>Record<string,unknown>;task:HTMLTextAreaElement;criteria:HTMLInputElement}>();
  function add(source:Source) {
    const id="t"+(++next),action=select("动作",source.node?actions:{inspect:actions.inspect,human:actions.human,gemini:actions.gemini});
    const task=editor("具体问题和范围",2,"核对 "+source.alias+" 的输入版本",600);
    const criteria=entry("验收要求",600,g.requirements[0]);
    const after=entry("依赖编号，如 t1,t2",120),seconds=num(300),retry=num(0),tokens=num(0);
    const space=entry("已创建的节点副本编号",36);
    const block=pane(id+" · "+source.alias,action,task,criteria,after);
    if(source.node) block.append(space,row(field("秒",seconds),field("重试上限",retry),field("token",tokens)));
    let selected=source.id,placement:unknown;
    if(source.node) {
      const choices=element("details"),advice=element("div"),cores=num(1),memory=num(256);
      const gpu=select("GPU",{"no":"无要求","yes":"需要 GPU"}),tool=entry("需要的工具（可选）",60);
      const clear=()=>{if(placement)space.value="";placement=undefined;selected=source.id;advice.replaceChildren();};
      for(const input of [cores,memory,gpu,tool,action,seconds,tokens,space])input.addEventListener("input",clear);
      type Option={source:string;alias:string;space:string;instance:string;reason:string;blocked?:boolean;cores:number;
        memoryMiB:number;duration:number|null;queue:number|null};
      const compare=button("核对候选节点",async()=>{
        clear();preview.replaceChildren();
        if(["inspect","human","gemini"].includes(action.value))throw Error("请选择 Git 空白检查、测试、构建或已授权的节点模型");
        const needs={cores:Number(cores.value),memoryMiB:Number(memory.value),gpu:gpu.value==="yes",tool:tool.value};
        const result=await api<{rows:Option[];chosen?:string}>("recommend",{source:source.id,action:action.value,needs,
          seconds:Number(seconds.value),tokens:Number(tokens.value),limitSeconds:Number(maxTime.value),limitTokens:Number(maxTokens.value)});
        advice.replaceChildren(hint("仅比较已有同版本副本，数据移动 0 B。按历史排队加执行耗时排序，同分优先可用算力。"));
        for(const r of result.rows) {
          const choice=pane(r.alias+(r.source===result.chosen?" · 推荐":""),hint(r.reason));
          if(!r.blocked)choice.append(hint(r.cores+" 核 · 可用内存 "+r.memoryMiB+" MiB · 排队 "+(r.queue??"未知")+" ms · 耗时 "+(r.duration??"未知")+" ms"),
            button("固定到此副本",()=>{
              selected=r.source;space.value=r.space;placement={anchor:source.id,instance:r.instance,needs};
              preview.replaceChildren();advice.replaceChildren(hint("已固定 "+r.alias+" · "+r.space+"，批准前再次核对。"));
            }));
          advice.append(choice);
        }
      });
      choices.append(element("summary","可选 · 比较执行节点"),row(field("最少核数",cores),field("最少内存 MiB",memory)),gpu,tool,
        compare,button("恢复原来源手选",()=>{clear();preview.replaceChildren();}),advice);
      block.append(choices);
    }
    block.append(button("移除此步骤",()=>{items.delete(id);block.remove();preview.replaceChildren();}));
    items.set(id,{task,criteria,read:()=>({id,source:selected,placement,action:action.value,task:task.value,criteria:criteria.value,
      after:split(after.value),space:space.value||undefined,seconds:Number(seconds.value),retry:Number(retry.value),tokens:Number(tokens.value)})});
    rows.append(block);preview.replaceChildren();
  }
  const choice=select("任务来源",Object.fromEntries(sources.map(s=>[s.id,s.alias])));
  form.append(element("summary","拟定新计划"),row(choice,button("增加步骤",()=>add(sources.find(s=>s.id===choice.value)!))),
    rows,row(field("总秒数",maxTime),field("总 token",maxTokens),field("并发上限",parallel)));
  for(const source of sources) add(source);
  form.addEventListener("input",()=>preview.replaceChildren());
  if(planner) form.append(button("请当前主控拟定分工",async()=>{
    if(!window.confirm("将本机目标、验收要求和步骤草稿交给当前主控拟定说明？不发送文件。")) return;
    const tasks=[...items].map(([id,v])=>({id,task:v.task.value,criteria:v.criteria.value}));
    const answer=await planner(g.controller,["只拟定分工，不派单，不调用工具。按原 id 回复 JSON 数组，每项只写 id、task 和 criteria。",
      g.goal,...g.requirements,JSON.stringify(tasks)].join("\n"));
    const result=JSON.parse(answer.trim().replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/,""));
    if(!Array.isArray(result) || result.length!==items.size || new Set(result.map(r=>r.id)).size!==items.size ||
      result.some(r=>!items.has(r.id) || [r.task,r.criteria].some(v=>typeof v!=="string" || !v.trim() || v.length>600)))
      throw Error("主控回复格式无法确认，保留原计划");
    for(const r of result) {items.get(r.id)!.task.value=r.task;items.get(r.id)!.criteria.value=r.criteria;}
    preview.replaceChildren();
  }));
  form.append(button("预览分工与消耗",async()=>{
    const input={tasks:[...items.values()].map(v=>v.read()),limitSeconds:Number(maxTime.value),
      limitTokens:Number(maxTokens.value),parallel:Number(parallel.value)};
    const spec=await api<Plan>("propose",input);
    const plan=crypto.randomUUID();
    preview.replaceChildren(...spec.tasks.map(t=>element("pre",summary(t))),
      hint("批准包含自动运行及设定的重试，节点模型会消耗该机额度。"),
      button("批准并开始",async()=>{
        const p=await api<Plan>("arm",{...input,confirm:spec.confirm,plan});
        form.open=false;preview.replaceChildren();render(p);
      },true));
  }),preview);
  panel.append(form);
  return panel;
}
