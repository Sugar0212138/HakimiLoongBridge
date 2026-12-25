import type { LongTaskPolicy, LongTaskView, Snapshot, WorkOrder } from "./types.js";
import { scheduledGoalText,type ScheduledGoal } from "./goal-store.js";
import { longTaskLabel, MAX_TASK_MINUTES } from "../shared/long-task.mjs";

type Invoke = <T>(name:string,args:Record<string,unknown>)=>Promise<T>;
type Query = Record<string,unknown>;
type RecordItem = {id:string;title:string;kind:string;source:string;version?:string;revision:number;
  claim?:{type:string;locator:string;experiments:string[]};unconfirmed_sources?:boolean;
  body:string;files:string[];confirmed:boolean;validity:string;privateOnly?:boolean;experiment?:Record<string,unknown>};
type Metric={value:number;unit:string};
type Comparison={versions:string[];differences:string[];comparable:boolean;warning?:string;evidence:string[];
  metrics:Array<{name:string;left:Metric|null;right:Metric|null;comparable:boolean;mismatch:string|null;delta?:number}>};
type Check = {id:string;format?:string;toolchain?:string;label:string;inputs:string[];remote:boolean;required:boolean;timeoutSeconds:number;executable:string;args:string[]};
type Step = {id:string;milestone?:string;owner:string;goal:string;completion:string[];ready:boolean;blockers:string[];status:string;orderId?:string};
type Status = {
  root:string;authorizedCallers:string[];writable:boolean;policyVersion:string;
  timing:LongTaskPolicy|null;nextAgy:LongTaskPolicy|null;
  skillRegistry:{id:string;title:string;optIn:boolean;available:boolean;description?:string;version?:string;bytes?:number;requires:string[]}[];
  policy:{enabled:boolean;callers:string[];read:string[];write:string[];shareMemory:boolean;shareRelay:boolean;saveFailures?:boolean;
    workspace?:boolean;autonomy?:{maxLevel:number}|null;
    codeIndex?:{git?:string}|null;
    review?:{port:number;model:string}|null;quality?:Record<string,unknown>|null;
    checks:Check[];skills:string[];disabledSkills?:string[];budget:Record<string,number|null>};
  budget:{jobs:number;reworks:number;reviews:number;verifications:number;measuredTokens:number;unknownTokenJobs:number;
    toolCalls:number;toolBytes:number;executionMs:number;waitMs?:number;unknownDurations?:number;since:string};
  plans:{id:string;owner:string;goal:string;steps:Step[];specification?:{id:string;revision:number;archived?:string;replaced?:string}}[];
};
type Evidence = {evidence_id?:string;status:string;source:string;can_accept?:boolean;version?:string;message?:string;
  checks:Array<{id:string;requirement_ids?:string[];observation?:string;next?:string;
    before?:{job_id:string;round:number;evidence_id:string;version:string};label?:string;status:string;log?:string;exit_code?:number;cases?:{passed:number;failed:number;skipped:number};
    case_results?:{name:string;status:string}[];omitted_cases?:number;failures?:string[]}>;
  assessment?:Array<{criterion:string;check_ids:string[];status:string;source:string}>;
  quality?:{new_files:number;added:number;removed:number;complexity:number;interfaces:string[];violations:string[];status:string;upper_bound?:boolean};
  independent_review?:{calls:number;tokens:number|null;elapsed_ms:number;cost:number|null;status:string;reason?:string;
    stages:{phase:string;verdict:string;summary:string;findings:{file:string;line?:number;reason:string}[]}[]};
  rework?:{files:string[];check_id?:string;reason:string}[];
  changed_files?:string[];outside_scope?:number;diff?:{files:Array<{path:string;start_line:number;removed:string;added:string;truncated:boolean}>};
  next?:string;review?:{note:string;results:{criterion:string;note:string}[]};};
type Binding = {profile?:string;url?:string};
type WebOnce = {long_task?:LongTaskPolicy|null;auto_review?:boolean};
const once = new Map<string,WebOnce>();
const target = (project:string,binding?:Binding|null)=>JSON.stringify([project,binding?.profile,binding?.url]);
export const webOnce = (project:string,binding?:Binding|null)=>once.get(target(project,binding));
export function consumeWebOnce(project:string,binding?:Binding|null,expected?:WebOnce) {
  if (expected && webOnce(project,binding)===expected) {
    once.delete(target(project,binding));
    document.querySelectorAll("bridge-project-relay").forEach(el=>el.dispatchEvent(new Event("project-change")));
  }
}
function element<K extends keyof HTMLElementTagNameMap>(tag:K,text="",cls="") {
  const e=document.createElement(tag);
  e.className=cls;
  if (text) e.textContent=text;
  return e;
}
function field(title:string,...inputs:HTMLElement[]) {
  const label=element("label","","harness-field");
  label.append(element("span",title),...inputs);
  return label;
}
function box(label:string,initial=false) {
  const input=element("input");
  input.type="checkbox";input.checked=initial;
  const row=element("label","","harness-check");row.append(input,label);
  return {row,input};
}
function input(value="",type="text") {
  const item=element("input","","input");item.type=type;item.value=value;
  return item;
}
function area(value="",rows=3) {
  const a=element("textarea","","input");a.value=value;a.rows=rows;return a;
}
function hint(text:string) {return element("div",text,"harness-hint");}
function notice() {
  const status=element("div","","harness-message");
  status.setAttribute("role","status");
  return status;
}
function button(label:string,feedback:HTMLElement,action:()=>unknown,primary=false) {
  const b=element("button",label,"delwo-btn"+(primary?" harness-primary":""));
  b.type="button";
  b.onclick=async()=>{
    if (b.disabled) return;
    b.disabled=true;feedback.textContent="";
    try {await action();} catch(e) {feedback.textContent=String(e);}
    finally {b.disabled=false;}
  };
  return b;
}
function group(title:string,open=false) {
  const panel=element("details","","harness-section");panel.open=open;panel.append(element("summary",title));return panel;
}
const date=(value?:string|null)=>value?new Date(value).toLocaleString():"暂无";
export const harnessControls={element,field,box,area,hint,notice,button,group};
const statusNames:Record<string,string>={running:"运行中",queued:"排队中",awaiting_approval:"等待批准",succeeded:"执行完成",
  completed:"执行完成",failed:"失败",cancelled:"已取消",aborted:"已中止",interrupted:"执行中断",pending_manual:"待人工复核",
  passed:"通过",stale:"证据已过期",insufficient:"证据不足",not_run:"未运行",approved:"已验收",draft:"待批准",dispatched:"已派发",
  reviewing:"待验收",pending:"待处理",accepted:"已验收",skipped:"已跳过"};
export function describeTask(row:LongTaskView,now=Date.now()) {
  const t=row.longTask,elapsed=t.startedAt?Math.max(0,Math.floor(((row.finishedAt?Date.parse(row.finishedAt):now)-Date.parse(t.startedAt))/60000)):null;
  const quiet = now-Date.parse(row.lastEventAt || t.startedAt || "")>=60000;
  let state=statusNames[row.status]||row.status;
  if (row.needsHumanAction) state="状态待核对";
  else if (row.status==="running") {
    if (!t.startedAt) state="执行准备中";
    else if (quiet) state+=" · 暂无新输出";
    if (row.overdue) state+=" · 已超预计";
  }
  return state+(elapsed===null?"":" · "+Math.floor(elapsed/60)+" 小时 "+elapsed%60+" 分");
}
export function taskRows(host:HTMLElement,rows:LongTaskView[],invoke?:Invoke) {
  const frag=document.createDocumentFragment();
  for (const row of rows) {
    const detail=group(describeTask(row));
    const feedback=notice();
    const timing=row.longTask;
    detail.append(element("div",[row.projectId,row.jobId,"第 "+(row.round+1)+" 轮"].filter(Boolean).join(" · ")),
      hint(longTaskLabel(timing.policy)),hint("开始 "+date(timing.startedAt)+" · 提醒 "+date(timing.remindAt)),
      hint("硬截止 "+(timing.deadlineAt===null?"未设置":date(timing.deadlineAt))),
      hint("上次确认进程存活 "+date(row.lastAliveAt)+" · 有效进展 "+date(timing.lastProgressAt)),
      hint("最近输出 "+date(row.lastEventAt)));
    if (invoke && row.status==="running" && !row.needsHumanAction && timing.startedAt && (!row.service || row.projectId)) {
      detail.append(button("中止本轮",feedback,async()=>{
        if (!window.confirm("确认请求中止 "+row.jobId+" 的本轮执行？")) return;
        if (row.service) {
          const stopped=await invoke<{confirmed:boolean}>("app_project_relay",{project_id:row.projectId,management:{op:"stop",job:row.jobId,startedAt:timing.startedAt}});
          feedback.textContent=stopped.confirmed?"已确认停止":"等待确认停止，请核对原任务";
        } else {
          await invoke("app_abort_job",{job_id:row.jobId,expected_round:row.round});
          feedback.textContent="已请求停止，请核对本轮状态";
        }
      }),feedback);
    }
    frag.append(detail);
  }
  host.replaceChildren(frag);
}
function timingEditor(initial?:LongTaskPolicy|null,standard="普通任务") {
  const panel=element("div","","harness-timing");
  const mode=element("select","","select select-compact");
  mode.setAttribute("aria-label","执行时限");
  for (const [label,id] of [[standard,"default"],["长任务 · 只提醒","remind"],["长任务 · 设硬截止","stop"]]) mode.add(new Option(label,id));
  mode.value=initial ? initial.hardLimitMinutes===null?"remind":"stop":"default";
  const expected=input(String(initial?.expectedMinutes || 240),"number");
  const hard=input(String(initial?.hardLimitMinutes || 480),"number");
  for (const item of [expected,hard]) {item.min="1";item.max=String(MAX_TASK_MINUTES);item.step="1";}
  const e=field("提醒时间（分钟）",expected),h=field("请求中止（分钟）",hard);
  const note=hint("");
  function value() {
    if (mode.value==="default") return null;
    const early=expected.valueAsNumber,late=hard.valueAsNumber;
    if (!Number.isInteger(early) || early<1 || early>MAX_TASK_MINUTES) throw Error("提醒时间需为 1 至 "+MAX_TASK_MINUTES+" 分钟");
    if (mode.value==="stop" && (!Number.isInteger(late) || late<=early || late>MAX_TASK_MINUTES)) throw Error("硬截止需晚于提醒时间，最多 7 天");
    return {expectedMinutes:early,hardLimitMinutes:mode.value==="stop"?late:null};
  }
  function refresh() {
    e.hidden=mode.value==="default";h.hidden=mode.value!=="stop";
    try {const v=value();note.textContent=v ? "从实际执行开始计时 · "+longTaskLabel(v) : standard;}
    catch(err) {note.textContent=String(err);}
  }
  panel.append(mode,e,h,note);
  panel.oninput=refresh;mode.onchange=refresh;refresh();
  return {panel,value};
}
const split=(text:string)=>text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
const admin=(invoke:Invoke,project:string)=><T>(management:Query)=>invoke<T>("app_project_relay",{project_id:project,management});

function describeComparison(data:Comparison) {
  const reasons:Record<string,string>={experiment:"实验名称不同",input_version:"输入版本不同",stale:"关联文件或版本已变化",
    unspecified_environment:"环境信息不完整",unspecified_parameters:"参数信息不完整",unconfirmed:"包含待核实记录",
    incomplete_or_failed:"包含失败、超时或未完成的实验"};
  const show=(m:Metric|null)=>m?m.value+" "+m.unit:"无记录";
  const lines=[data.versions.join(" → ")+" · "+(data.comparable?"记录条件可比":"部分或全部指标不可比")];
  if (data.warning) lines.push(data.warning);
  for (const key of data.differences) {
    const detail=key.startsWith("environment.")?"环境不同 · "+key.slice(12):
      key.startsWith("parameters.")?"参数不同 · "+key.slice(11):key;
    lines.push(reasons[key] || detail);
  }
  if (!data.metrics.length) lines.push("没有已记录的指标");
  for (const m of data.metrics) {
    const gap=m.comparable && m.delta!==undefined ? "对照减基线 "+m.delta+" "+m.left?.unit :
      m.mismatch==="unit"?"单位不同":m.mismatch==="missing"?"缺少指标":"条件不符，未计算差值";
    lines.push(m.name+" · "+show(m.left)+" → "+show(m.right)+" · "+gap);
  }
  lines.push("基线依据 · "+data.evidence[0],"对照依据 · "+data.evidence[1]);
  return lines.join("\n");
}

type RayReport={
  math:{applicable:boolean;boundDb?:number;limits:string};
  experiment:{status:string;performance:string;accuracy:string;mode?:string;reasons?:string[];
    conditions?:Record<string,unknown>;axis?:string;tolerance?:number;workspace?:string;
    files?:{path:string;version:string}[];origin?:string;
    trials?:{id:string;evidence:string;value:string|number;max_error:number;median?:number;decision:string}[]};
  literature:{status:string;path?:string;version?:string;limits?:string;citations?:{page:number;locator:string}[]};
};
function rayPanel(api:ReturnType<typeof admin>,feedback:HTMLElement,first:HTMLSelectElement,second:HTMLSelectElement) {
  const panel=group("RaySimGPU · 联合复核");
  const keep=input("1","number"),omit=input("0.02","number"),job=input();
  keep.step=omit.step="any";
  const same=box("同一批已枚举路径"),incoherent=box("非相干功率求和");
  const output=element("div");
  let generation=0;
  const clear=()=>{generation++;output.replaceChildren();};
  panel.oninput=clear;
  const labels:Record<string,string>={unverified:"待核对",sample_only:"仅样例或非 GPU 对照通过",
    not_passed:"未通过",gpu_passed:"本次 GPU 对照通过",passed:"通过",failed:"未通过",unknown:"待核对",
    improved:"满足登记的提速条件",not_applicable:"数值未通过，不采纳计时",not_proven:"未证明提速",
    simulated:"模拟",gpu:"GPU",cpu:"CPU",stale:"原始来源已失效",unconfirmed:"请先核对并确认实验记录"};
  panel.append(hint("默认功率来自题设。若上方已选两次实验，将同时核对原测量。仅查本机记录，不执行新实验。"),
    field("保留功率（mW）",keep),field("省略功率上限（mW）",omit),same.row,incoherent.row,
    field("文献证据包 job_id（可选）",job),button("核对上界和实验依据",feedback,async()=>{
      clear();
      const seq=generation;
      if(!keep.value || !omit.value) throw Error("请填写两项功率");
      const {math,experiment:e,literature:l}=await api<RayReport>({op:"ray_review",keep:keep.valueAsNumber,
        omit:omit.valueAsNumber,samePaths:same.input.checked,incoherent:incoherent.input.checked,
        ...(first.value && second.value && {left_id:first.value,right_id:second.value}),
        ...(job.value.trim() && {literature_job:job.value.trim()})});
      if(seq!==generation) return;
      output.append(element("strong","数学适用范围"),hint(math.applicable?
        "低估上界 10 log₁₀(1 + U_omit / P_keep) ≈ "+math.boundDb!.toPrecision(6)+" dB":"尚未确认两项前提，不给出上界。"),
        hint(math.limits),element("strong","独立实验 · "+labels[e.status]),
        hint("正确性 "+labels[e.accuracy]+" · 性能 "+labels[e.performance]+(e.mode?" · "+labels[e.mode]:"")));
      for(const reason of e.reasons||[]) output.append(hint(labels[reason]||reason));
      if(e.trials) {
        output.append(hint("登记的最大绝对误差容差 "+e.tolerance+"，与上述 dB 上界分别核对。"));
        for(const trial of e.trials) output.append(hint(e.axis+"="+trial.value+" · 最大绝对误差 "+trial.max_error+
          (trial.median!==undefined?" · 中位耗时 "+trial.median+" ms":"")+" · "+trial.decision),hint("原始测量 "+trial.evidence));
        const proof=group("查看输入、工作区和检查版本");
        proof.append(element("pre",JSON.stringify({conditions:e.conditions,workspace:e.workspace,files:e.files,check:e.origin},null,2)));
        output.append(proof);
      }
      output.append(element("strong","文献对照"),hint("TiamiTwin 仅作阅读对照。题设数值不属于论文实测。"));
      if(l.status==="reference") {
        output.append(hint(l.path+" · "+l.version));
        for(const c of l.citations||[]) output.append(hint("物理页 "+c.page+" · "+c.locator));
        output.append(hint("不能支持　"+l.limits),hint("公式、图表及适用条件请回看原页。"));
      } else output.append(hint(l.status==="none"?"未指定文献回执":"原文、授权或证据包无法核实"));
    }),output);
  return {panel,clear};
}

function memoryPanel(invoke:Invoke,project:string,feedback:HTMLElement) {
  const panel=group("记忆与实验");
  const api=admin(invoke,project);
  const term=input(),list=element("div"),editor=element("div");
  const compare=element("div");
  const first=element("select","","select select-compact"),second=first.cloneNode() as HTMLSelectElement;
  const ray=rayPanel(api,feedback,first,second);
  const result=element("pre");
  function edit(record?:RecordItem) {
    const type=element("select","","select select-compact");
    for (const [id,name] of [["decision","决策"],["project","项目"],["failure","失败"],["experiment","实验"]]) type.add(new Option(name,id));
    type.value=record?.kind || "decision";
    const title=input(record?.title),body=area(record?.body),source=input(record?.source),version=input(record?.version);
    const files=area(record?.files.join("\n"),2),confirmed=box("已核对来源和适用范围",record?.confirmed);
    const experiment=area(JSON.stringify(record?.experiment || {
      name:"",code_version:"",input_version:"",environment:{device:""},parameters:{iterations:1},
      metrics:[{name:"",value:0,unit:"ms"}],outcome:"incomplete",evidence:""
    },null,2),7);
    const claim=area(record?.claim?JSON.stringify(record.claim,null,2):"",3);
    const citation=field("论文引用（决定可填 JSON，含 type、locator 和 experiments）",claim);
    const detail=field("实验条件与指标（JSON）",experiment);
    citation.hidden=type.value!=="decision";
    type.onchange=()=>{detail.hidden=type.value!=="experiment";citation.hidden=type.value!=="decision";};
    detail.hidden=type.value!=="experiment";
    editor.replaceChildren(field("类型",type),field("标题",title),field("记录",body),field("出处",source),
      field("适用版本（可选）",version),field("关联输入文件，每行一个项目内路径",files),detail,citation,confirmed.row,
      button("保存记录",feedback,async()=>{
        const item={kind:type.value,title:title.value,body:body.value,source:source.value,version:version.value||undefined,
          confirmed:confirmed.input.checked,files:split(files.value),...(type.value==="decision" && claim.value.trim() && {claim:JSON.parse(claim.value)}),...(type.value==="experiment" && {experiment:JSON.parse(experiment.value)})};
        await api({op:"save",item,id:record?.id,expected:record?.revision});
        editor.replaceChildren();await search();
      },true),button("收起",feedback,()=>editor.replaceChildren()));
  }
  async function search() {
    const {records}=await api<{records:RecordItem[]}>({op:"memory",query:term.value.trim()||undefined});
    list.replaceChildren();first.replaceChildren();second.replaceChildren();result.textContent="";ray.clear();
    for (const r of records) {
      const line=group(r.title+(r.privateOnly?" · 仅本机":"")+" · "+(r.validity==="stale"?"已过期":!r.confirmed?"待核实":r.validity==="current"?"已核对":"版本待核对"));
      line.append(hint(r.source+" · "+r.id),element("pre",r.body));
      if(r.kind==="failure") {
        const review=element("pre");
        line.append(button("核对失败条件",feedback,async()=>{
          review.textContent="";
          const v=await api<{status:string;job?:string;round?:number;evidence?:string;checks?:string[];
            version?:string;current?:string;differences:string[];next:string}>({op:"failure_review",id:r.id,expected:r.revision});
          review.textContent=[v.status==="same"?"已记录条件一致，原失败仅作风险提示":v.status==="changed"?"条件变化":"证据不足，待核对",
            ...(v.job?["原作业 "+v.job+" · 轮次 "+v.round+" · "+v.evidence,"失败检查 "+v.checks?.join("、"),
              "原版本 "+v.version,"当前版本 "+v.current]:[]),...v.differences,v.next,
            "本次只核对记录，不运行测试。需要复现时请另行批准检查。"].join("\n");
        }),review);
      }
      if (r.claim) line.append(hint(r.claim.type+" · "+r.claim.locator+" · "+r.claim.experiments.join("、")),
        hint(r.validity==="stale"?"来源已变化，请复核":r.unconfirmed_sources?"实验待确认":"已关联实验"));
      if (r.experiment) {
        first.add(new Option(r.title+" · "+r.id.slice(-6),r.id));
        second.add(new Option(r.title+" · "+r.id.slice(-6),r.id));
        line.append(element("pre",JSON.stringify(r.experiment,null,2)));
      }
      line.append(button("更正",feedback,()=>edit(r)),button("删除",feedback,async()=>{
        if (!window.confirm("删除本地项目记录「"+r.title+"」？")) return;
        await api({op:"delete",id:r.id,expected:r.revision});
        editor.replaceChildren();await search();
      }));
      list.append(line);
    }
    if (!records.length) list.append(hint("没有匹配的记录"));
    compare.hidden=first.length<2;second.selectedIndex=1;
  }
  compare.hidden=true;
  first.onchange=second.onchange=()=>{result.textContent="";ray.clear();};
  compare.append(field("基线",first),field("对照",second),button("比较两次实验",feedback,async()=>{
    const left_id=first.value,right_id=second.value;
    result.textContent="";
    const data=await api<Comparison>({op:"compare",left_id,right_id});
    if (left_id===first.value && right_id===second.value) result.textContent=describeComparison(data);
  }),result);
  panel.append(field("本项目检索",term),button("查找",feedback,search),button("新增记录",feedback,()=>edit()),editor,compare,ray.panel,list);
  panel.ontoggle=()=>{if (panel.open) void search().catch(e=>{feedback.textContent=String(e);});};
  return panel;
}

type ExternalEntry={id:string;title:string;description:string;bytes:number;hash:string;enabled:boolean};
type ExternalCatalog={directory:string;scope:string;invalid:number;entries:ExternalEntry[]};

type WorkspaceTask={id:string;purpose:string;goal:string};
type WorkspaceView={
  enabled:boolean;projects:string[];notice:string;tasks:WorkspaceTask[];
  documents:{path:string;version:string}[];documents_truncated:boolean;
  knowledge:{id:string;title:string;kind:string;validity:string;confirmed:boolean}[];
  models:string[];roles:Record<string,string>;skills:{title:string;enabled:boolean}[];
  workflows:{title:string;category:string}[];
  issued:{id:string;experiment:string;target:string;task:string;status:string;expires:number}[];
  shared:{id:string;label:string;source:string;expires:number;payload:Query}[];
  references:{request_id:string;status:string;locator?:string;claim?:string}[];
};
function workspacePanel(api:ReturnType<typeof admin>,feedback:HTMLElement) {
  const panel=group("工作空间 · 成果与引用"),term=input(),tasks=element("select","","select select-compact");
  const results=element("div"),preview=element("div");
  const send=<T>(request:Query)=>api<T>({op:"workspace",request});
  const display=(data:unknown)=>element("pre",JSON.stringify(data,null,2));
  const labels:Record<string,string>={active:"有效",review:"来源或任务变化，需复核",revoked:"授权已撤销",expired:"已过期"};
  let choices:WorkspaceTask[]=[],generation=0;
  tasks.add(new Option("仅本项目",""));
  function clear() {generation++;results.replaceChildren();preview.replaceChildren();}
  term.oninput=tasks.onchange=clear;
  results.oninput=results.onchange=()=>{generation++;preview.replaceChildren();};
  async function inspect(request:Query,action?:string) {
    const turn=++generation;
    preview.replaceChildren();
    const data=await send<{confirm?:string}>(request);
    if(turn!==generation) return;
    const {confirm,...details}=data;
    preview.append(display(details));
    preview.scrollIntoView?.({block:"nearest"});
    if (action && confirm) preview.append(button(action==="grant"?"批准所示共享":"确认保存所示引用",feedback,async()=>{
      if(turn!==generation) return;
      const receipt=await send({...request,action,confirm});
      if (turn!==generation) return;
      await browse();
      preview.append(display(receipt));
    },true));
  }
  async function browse() {
    clear();
    const turn=generation;
    const task=choices.find(t=>t.id===tasks.value);
    const scope=task?{task:task.id,purpose:task.purpose}:{};
    const query=term.value.trim()||undefined;
    const v=await send<WorkspaceView>({action:"browse",...scope,query});
    if(turn!==generation) return;
    if (!query) {
      choices=v.tasks;
      tasks.replaceChildren();
      tasks.add(new Option("仅本项目",""));
      for(const t of choices) tasks.add(new Option(t.goal+" · "+t.purpose+" · "+t.id,t.id));
      tasks.value=task?.id || "";
    }
    results.append(hint(v.enabled?"可见项目 · "+v.projects.join("、"):"跨项目共享已关闭 · 仅本项目"),hint(v.notice));
    if(v.enabled) {
      for(const r of v.references) {
        const row=group((r.locator || r.request_id)+" · "+labels[r.status]);
        if(r.status==="active") row.append(hint(r.claim || ""),button("追溯实验和验收",feedback,
          ()=>inspect({action:"trace",...scope,request_id:r.request_id})));
        results.append(row);
      }
      for(const g of v.shared) {
        const row=group(g.source+" · "+g.label);
        const locator=input(),claim=area("",2);
        row.append(hint("有效至 "+date(new Date(g.expires).toISOString())),display(g.payload),
          field("论文图表或章节",locator),field("结论",claim),button("预览引用",feedback,()=>inspect({
            action:"preview",...scope,grant:g.id,request_id:crypto.randomUUID(),locator:locator.value,claim:claim.value
          },"deliver")));
        results.append(row);
      }
      const share=group("共享本项目的实验摘要");
      const experiment=input(),target=input(),taskId=input(),label=input(),expires=input("24","number");
      const purpose=element("select","","select select-compact");
      purpose.add(new Option("写作","writing"));purpose.add(new Option("研究","research"));
      share.append(hint("请先在接收项目核对任务编号和用途。仅分享预览所示的版本与指标。"),
        field("实验编号",experiment),field("公开名称",label),field("接收项目编号",target),field("任务编号",taskId),
        field("用途",purpose),field("有效小时数",expires),button("预览共享",feedback,()=>inspect({
          action:"offer",experiment:experiment.value.trim(),target:target.value.trim(),task:taskId.value.trim(),
          purpose:purpose.value,label:label.value,expires:Date.now()+Math.round(expires.valueAsNumber*3600000)
        },"grant")));
      for(const g of v.issued) {
        share.append(hint(g.experiment+" → "+g.target+" · "+g.task+" · "+labels[g.status]+" · "+new Date(g.expires).toLocaleString()));
        if (g.status==="active" || g.status==="review") share.append(button("撤销共享",feedback,async()=>{
          if(!window.confirm("撤销对 "+g.target+" 的授权？"+v.notice)) return;
          await send({action:"revoke",grant:g.id});
          await browse();
        }));
      }
      results.append(share);
    }
    const records=group("知识与实验 · "+v.knowledge.length,true);
    for(const n of v.knowledge) {
      records.append(hint(n.title+" · "+n.id+" · "+(n.validity==="stale"?"需复核":n.confirmed?"已确认":"待确认")));
      if(n.kind==="experiment" && n.confirmed && n.validity==="current")
        records.append(button("查看原始测量和验收",feedback,()=>inspect({action:"proof",experiment:n.id})));
    }
    results.append(records);
    for(const [label,entries] of [
      ["研究和写作任务",v.tasks.map(t=>t.goal+" · "+t.purpose+" · "+t.id)],
      ["文献与文稿"+(v.documents_truncated?" · 结果已截断":""),v.documents.map(d=>d.path+" · "+d.version)],
      ["模型和角色",[...v.models,...Object.entries(v.roles).map(([r,m])=>r+" → "+m)]],
      ["内置 Skill",v.skills.map(s=>s.title+(s.enabled?"":" · 未启用"))],
      ["工作流",v.workflows.map(w=>w.category+" · "+w.title)]
    ] as [string,string[]][]) {
      const section=group(label+" · "+entries.length);
      for(const entry of entries) section.append(hint(entry));
      results.append(section);
    }
  }
  panel.append(hint("先查询本项目，再选择具体任务查询获准的成果。预览和保存只在本机进行。"),
    field("关键词",term),field("接收任务",tasks),button("查询工作空间",feedback,browse),preview,results);
  return panel;
}

function autonomyPanel(api:ReturnType<typeof admin>,feedback:HTMLElement) {
  const panel=group("长期目标与检查点"),id=input(),output=element("pre");
  panel.append(field("本机已批准的目标 ID",id),hint("解除暂停后，仍在运行的调度会继续。已退出时请用本机 goal 命令恢复。"));
  for (const [action,label] of [["status","读取进度"],["pause","暂停"],["takeover","接管"],["resume","解除暂停"],
    ["rollback","回退候选"],["cancel","取消目标"]]) {
    panel.append(button(label,feedback,async()=>{
      const target=id.value.trim();
      if(!target) throw Error("请填写目标 ID");
      if(action!=="status" && !window.confirm(label+" · "+target+"？")) return;
      output.textContent="";
      const goal=await api<ScheduledGoal>({op:"goal_control",id:target,action});
      if(id.value.trim()===target) output.textContent=scheduledGoalText(goal);
    }));
  }
  panel.append(output);
  id.oninput=()=>{output.textContent="";};
  return panel;
}

function impactPanel(api:ReturnType<typeof admin>,feedback:HTMLElement) {
  type Source={path:string;name:string;line:number;version:string;confidence:string;kind:string};
  type Graph={matches:Source[];paths:Source[][];decisions:Source[];truncated:boolean;
    git:{path:string;comparison:string;staged:boolean}[];evidence:{path:string;evidence_id:string;job_id:string}[];
    retest:{files:string[];check_ids:string[]};metrics:{documents:number;parsed:number;refresh_ms:number;query_ms:number}};
  const panel=group("代码影响与复验建议"),query=input(),out=element("div");
  const describe=(s:Source)=>s.path+" L"+s.line+(s.name?" · "+s.name:"")+" · "+s.version.slice(0,10)+
    " · "+({inferred:"推测，待核实",static:"静态匹配",observed:"定义位置",mention:"文档提及"}[s.confidence]||s.confidence);
  panel.append(field("符号、相对路径或 文件#符号",query),button("查询影响",feedback,async()=>{
    out.replaceChildren();
    const r=await api<Graph>({op:"impact",target:query.value.trim()});
    out.append(hint("文件 "+r.metrics.documents+" · 本次解析 "+r.metrics.parsed+" · 更新 "+r.metrics.refresh_ms+" ms · 查询 "+r.metrics.query_ms+" ms"));
    if(r.truncated) out.append(hint("结果不完整，请结合文件查阅核实。"));
    if(!r.matches.length) out.append(hint("当前范围内没有匹配定义"));
    for(const s of r.matches) out.append(hint(describe(s)));
    for(const p of r.paths) out.append(element("pre",p.map(describe).join("\n  → ")));
    for(const d of r.decisions) out.append(hint("决策 · "+describe(d)));
    for(const g of r.git) out.append(hint("Git · "+g.path+" · "+g.comparison+(g.staged?" · 已暂存":"")));
    for(const e of r.evidence) out.append(hint("历史证据 · "+e.path+" · "+e.job_id+" · "+e.evidence_id));
    out.append(hint("建议复验 · "+([...r.retest.check_ids,...r.retest.files].join("、") || "待核实")));
  }),out);
  return panel;
}

function externalSkills(api:ReturnType<typeof admin>,feedback:HTMLElement) {
  const panel=group("外部 Skill · 按项目启用");
  const list=element("div"),location=hint("展开后自动发现本机目录中的 SKILL.md。"),filter=input();
  const count=hint("");
  let catalog:ExternalCatalog|undefined,page=0,generation=0;
  const render=()=>{
    if (!catalog) return;
    const term=filter.value.trim().toLowerCase();
    const entries=catalog.entries.filter(g=>[g.id,g.title,g.description].join(" ").toLowerCase().includes(term));
    list.replaceChildren();
    const pages=Math.max(1,Math.ceil(entries.length/10));
    page=Math.min(page,pages-1);
    count.textContent=entries.length+" 项 · 第 "+(page+1)+" / "+pages+" 页 · "+catalog.invalid+" 个文件无效";
    for (const g of entries.slice(page*10,page*10+10)) {
      const card=group((g.enabled?"已启用 · ":"待核对 · ")+g.id+" · "+g.title);
      const ref={scope:catalog.scope,id:g.id,hash:g.hash};
      const detail=element("div");
      const change=async(enabled:boolean)=>{
        if (enabled && !window.confirm("仅为此项目启用 "+g.id+" 的当前版本？可在任务预览中手动附带原文或摘录，内容可能发给所选模型。")) return;
        await api({op:"skill_access",...ref,enabled});
        g.enabled=enabled;render();
        feedback.textContent=g.id+(enabled?" 已启用":" 已停用");
      };
      card.append(hint(g.description),hint(g.bytes+" 字节 · v"+g.hash.slice(0,12)),
        button("查看完整正文",feedback,async()=>{
          const {guide}=await api<{guide:string}>({op:"skill_preview",...ref});
          detail.replaceChildren(element("pre",guide));
          if (!g.enabled) detail.append(button("确认此版本并启用",feedback,()=>change(true),true));
        }),detail);
      if (g.enabled) card.append(button("停用",feedback,()=>change(false)));
      list.append(card);
    }
    if (page>0) list.append(button("上一页",feedback,()=>{page--;render();}));
    if (page+1<pages) list.append(button("下一页",feedback,()=>{page++;render();}));
  };
  const refresh=async()=>{
    const seq=++generation;
    location.textContent="正在核对 Skill 目录…";
    catalog=undefined;list.replaceChildren();count.textContent="";
    const result=await api<ExternalCatalog>({op:"skill_catalog"});
    if (seq!==generation) return;
    catalog=result;
    location.textContent="在 "+catalog.directory+" 下按 文件夹名/SKILL.md 存放，name 与文件夹名一致。正文变更后需重新启用。";
    page=0;render();
  };
  filter.oninput=()=>{page=0;render();};
  const reload=button("刷新 Skill 目录",feedback,refresh);
  panel.append(location,field("按标识、标题或描述搜索",filter),reload,count,list);
  panel.ontoggle=()=>{if (panel.open && !catalog) reload.click();};
  return panel;
}

export async function showHarness(project:string,snapshot:()=>Snapshot|null,invoke:Invoke,binding?:Binding|null) {
  if (document.getElementById("bridge-harness")) return;
  const api=admin(invoke,project);
  let status=await api<Status>({op:"status"});
  if (document.getElementById("bridge-harness")) return;
  const dialog=element("dialog","","delwo-dialog harness");
  dialog.id="bridge-harness";dialog.setAttribute("aria-label","项目任务与授权");
  const head=element("div","","delwo-head"),body=element("div","","delwo-body"),feedback=notice();
  head.append(element("strong","项目任务 · "+project),button("关闭",feedback,()=>dialog.close()));
  dialog.append(head,body,feedback);dialog.onclose=()=>dialog.remove();
  document.body.append(dialog);
  function render() {
    const p=status.policy;
    const gemini=snapshot()?.settings.activeController==="gemini";
    const timing=group("执行时限",true);
    const current=webOnce(project,binding);
    const editor=timingEditor(gemini && current?.long_task!==undefined ? current.long_task :
      gemini ? status.timing : status.nextAgy || status.timing,
      "普通任务 · 后台执行默认 15 分钟，桌面引擎沿用原设置");
    timing.append(hint("项目默认 · "+longTaskLabel(status.timing)),
      hint("预计时间只提醒一次。关闭自动中止后，执行本身仍可能持续消耗额度。"),editor.panel);
    const review=box("本轮结果未读时，允许 Gemini 在原对话自动复核一次（会消耗主控额度）",current?.auto_review);
    if (gemini && binding && p.enabled && p.budget.maxReviews) timing.append(review.row);
    if (!gemini || binding) timing.append(button(gemini?"仅用于当前对话下一次派单":"仅用于项目下一次 AGY 派单",feedback,async()=>{
      const policy=editor.value();
      if (gemini) {
        once.set(target(project,binding),{long_task:policy,...(review.input.checked && {auto_review:true})});
      } else status=await api<Status>({op:"timing",target:"agy",policy});
      feedback.textContent=policy ? "下次派单 · "+longTaskLabel(policy):gemini?"本轮为普通任务":"已取消下次 AGY 设置";
      document.querySelectorAll("bridge-project-relay").forEach(el=>el.dispatchEvent(new Event("project-change")));
    },true));
    if (gemini && binding) timing.append(button("恢复项目默认",feedback,()=>{
      consumeWebOnce(project,binding,webOnce(project,binding));feedback.textContent="已清除本轮设置";render();
    }));
    timing.append(button("保存为项目默认",feedback,async()=>{
      status=await api<Status>({op:"timing",target:"project",policy:editor.value()});render();
      feedback.textContent="项目默认已更新，正在执行的任务不变";
    }));
    const active=group("长任务与回执",true);
    const tasks=element("div");
    const repaint=()=>{
      const rows=(snapshot()?.longTasks || []).filter(j=>j.projectId===project);
      taskRows(tasks,rows,invoke);
      if (!rows.length) tasks.append(hint("暂无长任务"));
    };
    repaint();
    active.append(tasks,button("刷新本地状态",feedback,repaint));
    const access=group("网页授权与独立检查 · "+(p.enabled?"已启用":"未启用"));
    const enabled=box("启用本项目的扩展工具",p.enabled),relay=box("允许读取接力卡摘要",p.shareRelay);
    const memory=box("允许检索共享记忆和实验",p.shareMemory);
    const workspace=box("启用本机跨项目引用，每项共享需另外批准",p.workspace);
    const failures=box("本机保存独立检查的失败摘要",p.saveFailures ?? p.shareMemory);
    const callers=area(p.callers.join("\n"),2),reader=area(p.read.join("\n"),3),writer=area(p.write.join("\n"),2);
    access.append(hint(status.root),enabled.row,hint("启用后，所选调用方可直接读取授权文件。修改仍需本机逐单批准。"),
      hint("本项目已授权的调用方 · "+(status.authorizedCallers.join("、")||"无")),
      field("调用方标识，每行一个",callers),field("可读目录或文件，每行一个相对路径",reader));
    if (status.writable) access.append(field("允许申请修改的子范围，每行一个相对路径",writer));
    else access.append(hint("注册项目仅允许只读。批准修改前需在本机登记可写权限。"));
    access.append(workspace.row,hint("关闭后原有跨项目批准失效，重新启用需再授权。"),relay.row,failures.row,memory.row,hint("关闭共享时新保存的失败摘要仅供本机查看。以后打开共享也不会自动公开这些记录。"));
    const registry=group("项目 Skill 注册表");
    registry.append(hint("通用项默认可用，专项需勾选。缺少依赖时该项不参与推荐。字节数只统计指导正文。更改项目设置后，已有记忆的文件版本可能需要重新核对。"));
    const skills=status.skillRegistry.map(info=>{
      const {id,title,optIn}=info;
      const skill=box(title+(optIn?" · 专项":""),(!optIn || p.skills.includes(id)) && !p.disabledSkills?.includes(id));
      skill.input.disabled=!info.available;
      const deps=info.requires.map(key=>status.skillRegistry.find(s=>s.id===key)?.title||key);
      registry.append(skill.row,hint(info.available ?
        info.description+" · "+info.bytes+" 字节 · v"+info.version+(deps.length?" · 依赖 "+deps.join("、"):"") : "文件缺失或格式无效"));
      return {id,optIn,...skill};
    });
    registry.append(button("保存授权与预算",feedback,()=>saveSettings(),true));
    access.append(registry);
    access.append(hint("本机检查项 · 通过 npm run harness 配置可信程序与固定参数"));
    for (const c of p.checks) access.append(hint([c.id,c.label,c.required?"必需":"可选",c.remote?"允许网页复验":"仅本机",c.timeoutSeconds+" 秒"].join(" · ")),
      element("pre",JSON.stringify([c.executable,...c.args])));
    if (p.quality) access.append(hint("变更规模限制"),element("pre",JSON.stringify(p.quality,null,2)));
    access.append(hint(p.review?"本机只读评审 · "+p.review.model+" · 端口 "+p.review.port:"独立模型评审已关闭"));
    const b=status.budget;
    const budgets=group("项目预算与计划");
    budgets.append(hint("起算于 "+date(b.since)),hint("任务 "+b.jobs+" · 返工 "+b.reworks+" · 检查 "+b.verifications+" · 自动复核 "+b.reviews),
      hint("执行和检查 "+Math.ceil(b.executionMs/60000)+" 分钟"+
        (b.waitMs===undefined?"":" · 派发前等待 "+Math.round(b.waitMs/60000)+" 分钟")+
        (b.unknownDurations?" · "+b.unknownDurations+" 项时长未知":"")+
        " · 已报告 "+b.measuredTokens+" Token · "+b.unknownTokenJobs+" 项用量未知"),
      hint("工具调用 "+b.toolCalls+" 次 · 返回 "+b.toolBytes+" 字节，Gemini Token 未知"));
    const labels:Record<string,string>={maxJobs:"派单上限",maxReworks:"返工上限",maxRepeatFailures:"相同失败停止次数",maxToolCalls:"工具调用预算",
      maxVerifications:"独立检查上限",maxTokens:"已计量 Token 上限",maxExecutionMinutes:"累计执行分钟",maxReviews:"自动复核上限"};
    const limits=Object.entries(p.budget).map(([key,v])=>{
      const control=input(v===null?"":String(v),"number");control.min="0";
      if (v===null) control.placeholder="未限制";
      budgets.append(field(labels[key]||key,control));
      return {key,control};
    });
    const saveSettings=async()=>{
      const policy={enabled:enabled.input.checked,callers:split(callers.value),read:split(reader.value),write:status.writable?split(writer.value):[],
        workspace:workspace.input.checked,saveFailures:failures.input.checked,shareMemory:memory.input.checked,shareRelay:relay.input.checked,
        skills:skills.filter(s=>s.optIn && s.input.checked).map(s=>s.id),
        ...(p.disabledSkills || skills.some(s=>!s.optIn && !s.input.checked)
          ? {disabledSkills:skills.filter(s=>!s.optIn && !s.input.checked).map(s=>s.id)} : {}),
        budget:Object.fromEntries(limits.map(({key,control})=>[key,control.value===""?null:control.valueAsNumber]))};
      if (policy.enabled && !policy.callers.length) throw Error("请明确选择已获授权的调用方");
      if (!window.confirm("确认将当前授权范围和预算应用到项目 "+project+"？修改授权或检查项会使原审批失效。")) return;
      status=await api<Status>({op:"policy",expected:status.policyVersion,policy});
      render();feedback.textContent="授权和预算已保存";
    };
    access.append(button("保存授权与预算",feedback,saveSettings,true));
    budgets.append(button("保存授权与预算",feedback,saveSettings,true),button("开始新预算周期",feedback,async()=>{
      if (!window.confirm("存档本期用量并重新开始项目预算？")) return;
      status=await api<Status>({op:"reset_budget",since:b.since});render();
    }));
    for (const plan of status.plans) {
      const spec=plan.specification;
      const item=group((spec?spec.id+" · 修订 "+spec.revision+" · ":"")+plan.id+" · "+plan.goal);
      if (spec) {
        const view=element("div");
        if (spec.archived || spec.replaced) item.append(hint(spec.archived?"已归档":"已有新修订"));
        item.append(button("查看规格与修订差异",feedback,async()=>{
          const receipt=await api<{spec:unknown;diff:unknown;milestones:unknown}>({op:"spec",
            request:{action:"get",id:spec.id,revision:spec.revision}});
          view.replaceChildren(element("pre",JSON.stringify({milestones:receipt.milestones,
            spec:receipt.spec,diff:receipt.diff},null,2)));
        }),view);
      }
      for (const step of plan.steps) {
        item.append(element("strong",step.id+" · "+step.goal),hint([step.milestone,step.ready?"就绪":"",step.owner,statusNames[step.status]||step.status,
          step.orderId,step.blockers.length?"等待 "+step.blockers.join("、"):""].filter(Boolean).join(" · ")),hint(step.completion.join("；")));
        if (step.ready && step.owner!=="codex") {
          const note=input();
          item.append(field("完成证据",note),button("确认完成",feedback,async()=>{
            await api({op:"step",caller:plan.owner,planId:plan.id,stepId:step.id,note:note.value});
            status=await api<Status>({op:"status"});render();
          }));
        }
      }
      budgets.append(item);
    }
    body.replaceChildren(timing,active,access,workspacePanel(api,feedback),...(p.autonomy?[autonomyPanel(api,feedback)]:[]),...(p.enabled && p.codeIndex?[impactPanel(api,feedback)]:[]),externalSkills(api,feedback),budgets,memoryPanel(invoke,project,feedback));
  }
  render();dialog.showModal();
}

export function renderChangeOrder(host:HTMLElement,wo:WorkOrder,snap:Snapshot,invoke:Invoke,apply:(next:Snapshot)=>void) {
  const req=wo.changeRequest!;
  const job=wo.jobId ? snap.jobs.find(j=>j.jobId===wo.jobId):undefined;
  const detail=wo.jobId && snap.selectedJob?.jobId===wo.jobId?snap.selectedJob:null;
  const key=[wo.id,wo.status,wo.updatedAt,job?.status,job?.verificationId,detail?.lastResponse?.length,snap.settings.sandbox,
    job?.status==="running" ? job.eventCount : ""].join("/");
  if (host.querySelector<HTMLElement>(".harness-order")?.dataset.renderKey===key) return;
  const wrap=element("div","","harness harness-order");wrap.dataset.renderKey=key;
  const feedback=notice(),actions=element("div","","harness-actions");
  const api=admin(invoke,req.projectId);
  const title=element("strong",wo.id+" · "+(statusNames[wo.status]||wo.status)+" · "+req.projectId);
  wrap.append(title,hint("Gemini · "+req.callerId+" · 申请 "+req.proposalId),
    element("h3","目标"),element("p",wo.goal),hint("实际工作区 · "+wo.cwd),hint("权限 · workspace-write · 在原目录执行，完成后检查范围"),
    element("h3","允许修改的文件"),element("pre",wo.scopeFiles.join("\n")));
  if (req.planId) {
    wrap.append(hint("计划 "+req.planId+" · 子任务 "+req.stepId));
    if(wo.prompt?.includes("批准规格 ")) wrap.append(element("pre",wo.prompt));
  }
  if (req.parentJobId) wrap.append(hint("返工 "+req.depth+" · "+req.parentJobId+" · "+req.evidenceId),
    element("p","新假设 · "+req.hypothesis));
  if (wo.constraints.length) wrap.append(element("h3","约束"),element("pre",wo.constraints.join("\n")));
  wrap.append(hint("关联任务 · "+(req.taskId || "未知")+" · 登记版本 "+(req.registration?.slice(0,12)||"未知")),
    element("h3","验收条件"));
  wo.verification.forEach((criterion,i)=>{
    const checks=req.criterionChecks?.[i] ?? req.checkIds;
    const item=req.requirements?.[i];
    wrap.append(element("p",criterion),hint("需求 "+(item?.requirement_id || "未知")+" · 修订 "+(item?.revision_id || "未知")),
      hint(checks.length?"检查项 · "+checks.join("、"):"需人工复核"));
    if (!item?.entries.length) wrap.append(hint("实际入口未知"+(item?" · 需人工复核":"")));
    for (const e of item?.entries || []) wrap.append(hint(e.scenario+" · "+e.path+"#"+e.operation+
      " · "+e.check_id+(e.caseName?" / "+e.caseName:"")+(e.expectedFailure?" · 预期失败 "+e.expectedFailure:"")));
  });
  wrap.append(hint("本机检查 · "+(req.checkIds.join("、")||"未选")),hint("人工复核 · "+(req.manual.join("、")||"未选")));
  const action=async(name:string,args:Query)=>{
    const next=await invoke<Snapshot>(name,{work_order_id:wo.id,scope:"all",...args});
    apply(next);
  };
  if (wo.status==="draft") {
    wrap.append(hint("批准有效期至 "+date(req.expiresAt)));
    const p=req.longTask!==undefined ? req.longTask : snap.projectLongTasks?.find(v=>v.projectId===req.projectId)?.policy;
    wrap.append(hint("Codex · "+(wo.model || snap.settings.model || "默认模型")+" · "+
      (wo.reasoningEffort || snap.settings.reasoningEffort || "默认推理强度")));
    if (snap.settings.sandbox==="read-only") wrap.append(hint("当前沙箱为只读，批准前需在本机设置中允许工作区写入。"));
    const timing=timingEditor(p,"普通任务 · 桌面引擎原设置");
    wrap.append(timing.panel);
    const ack=box("我已核对允许修改的文件和独立检查，批准本次在原目录写入");
    const programs=element("div");
    let ready=false;
    void api<Status>({op:"status"}).then(status=>{
      for (const id of req.checkIds) {
        const check=status.policy.checks.find(c=>c.id===id);
        if (!check) throw Error("本机检查定义已失效");
        programs.append(hint(id+" · "+[check.label,check.toolchain,check.format].filter(Boolean).join(" · ")+" · 限时 "+check.timeoutSeconds+" 秒"),
          element("pre",JSON.stringify([check.executable,...check.args])));
      }
      const p=status.policy;
      if(p.quality) programs.append(hint("变更规模策略"),element("pre",JSON.stringify(p.quality)));
      if(p.review) programs.append(hint("批准后会把方案、变更片段和验证摘要交给本机只读评审 · "+
        p.review.model+" · 127.0.0.1 端口 "+p.review.port+" · 最多两次模型调用"));
      ready=true;
    }).catch(e=>{feedback.textContent=String(e);});
    wrap.append(programs,ack.row);
    actions.append(button("批准并派发一次",feedback,async()=>{
      if (!ready || !ack.input.checked) throw Error("请核对检查程序后勾选本次写入批准");
      await action("app_approve_work_order",{confirm_change:req.fingerprint,long_task:timing.value()});
    },true));
  } else if (wo.jobId) {
    wrap.append(hint("任务 "+wo.jobId+" · "+(statusNames[job?.status||""] || job?.status || "查询中")));
    if (job?.error) wrap.append(element("pre",job.error));
    if (job?.status==="running") {
      if (job.lastEventText) wrap.append(hint(job.lastEventText.slice(0,300)));
      actions.append(button("请求中止",feedback,async()=>{
        if (window.confirm("请求中止 "+wo.jobId+"？")) apply(await invoke<Snapshot>("app_abort_job",{job_id:wo.jobId,expected_round:job.whipCount}));
      }));
    }
    if (detail?.lastResponse) {
      const response=group("Codex 回答",true);response.append(element("pre",detail.lastResponse));wrap.append(response);
    }
    if (job && job.status!=="running") {
      const independent=element("div"),note=area(wo.decisionNote || "");
      const manual=req.manual.map(label=>({label,answer:area("",2)}));
      let row:Evidence|undefined;
      const examine=async()=>{
        row=await api<Evidence>({op:"evidence",job:wo.jobId,round:job.whipCount,caller:req.callerId});
        independent.replaceChildren(element("h3","Bridge 独立验证 · "+(statusNames[row.status]||row.status)));
        if (row.version) independent.append(hint("轮次 "+job.whipCount+" · "+row.evidence_id),hint("版本 "+row.version));
        independent.append(hint([row.message,row.next].filter(Boolean).join(" ")));
        if (row.outside_scope) independent.append(hint("发现 "+row.outside_scope+" 项范围外变更，请核对本地工作区"));
        for (const item of row.assessment || []) independent.append(element("p",[
          statusNames[item.status]||item.status,item.criterion,item.source==="human"?"人工":item.check_ids.join("、")
        ].join(" · ")));
        const q=row.quality,review=row.independent_review;
        if(q){
          independent.append(element("h3","变更规模 · "+({blocked:"已阻止",warning:"提醒",passed:"通过"}[q.status]||q.status)),
            hint("新文件 "+q.new_files+" · 新增 "+q.added+" 行 · 删除 "+q.removed+" 行 · 分支增量 "+q.complexity+
              (q.upper_bound?" · 行数为上界":"")));
          if(q.interfaces.length) independent.append(hint("未计划接口 · "+q.interfaces.join("、")));
          for(const warning of q.violations) independent.append(hint(warning));
        }
        if(review){
          independent.append(element("h3","只读评审 · "+({disabled:"已关闭",blocked:"阻塞",changes:"要求修改",not_run:"未运行",passed:"通过"}[review.status]||review.status)),
            hint(review.calls+" 次 · "+review.elapsed_ms+" ms · "+(review.tokens??"未知")+" Token · 费用 "+(review.cost??"未知")));
          for(const s of review.stages){
            independent.append(element("p",(s.phase==="spec"?"规格":"质量")+" · "+(s.verdict==="pass"?"通过":"需修改")+" · "+s.summary));
            for(const f of s.findings) independent.append(hint(f.file+(f.line?" L"+f.line:"")+" · "+f.reason));
          }
        }
        for (const item of row.rework || []) independent.append(hint("复查 "+(item.check_id || item.reason)+" · "+item.files.join("、")));
        if (row.review) {
          independent.append(hint("人工复核结论 · "+row.review.note));
          for (const result of row.review.results) independent.append(hint(result.criterion+" · "+result.note));
        }
        for (const check of row.checks) {
          const panel=group(check.id+" · "+(statusNames[check.status]||check.status));
          panel.append(hint("退出码 "+(check.exit_code??"未知")+(check.cases?" · 通过 "+check.cases.passed+" · 失败 "+check.cases.failed+" · 跳过 "+check.cases.skipped:"")));
          if (check.requirement_ids?.length) panel.append(hint("关联需求 · "+check.requirement_ids.join("、")));
          if (check.observation) panel.append(hint("入口 · "+(check.observation==="verified"?"已验证":
            check.observation==="expected_failure"?"复现预期失败":"未确认")));
          if (check.before) panel.append(hint("修复前预期失败 · "+check.before.job_id+" · 轮次 "+check.before.round),
            hint(check.before.evidence_id+" · "+check.before.version));
          if (check.next) panel.append(hint(check.next));
          if (check.failures?.length) panel.append(element("pre","失败用例\n"+check.failures.join("\n")));
          if (check.case_results?.length) panel.append(element("pre",check.case_results.map(item=>
            (statusNames[item.status]||item.status)+" · "+item.name).join("\n")));
          if (check.omitted_cases) panel.append(hint("另有 "+check.omitted_cases+" 项未展开，统计包含全部用例。"));
          if (check.log) panel.append(element("pre",check.log));
          independent.append(panel);
        }
        for (const file of row.diff?.files || []) {
          const panel=group(file.path+" · 第 "+(file.start_line || 1)+" 行"+(file.truncated?" · 片段":""));
          panel.append(element("pre","− "+(file.removed||"")+"\n+ "+(file.added||"")));
          independent.append(panel);
        }
      };
      wrap.append(independent,button("核对最新证据",feedback,examine));
      void examine().catch(e=>{feedback.textContent=String(e);});
      if (wo.status==="reviewing") {
        for (const item of manual) wrap.append(field(item.label,item.answer));
        wrap.append(field("人工验收结论",note));
        actions.append(button("确认验收",feedback,async()=>{
          if (!row?.evidence_id || (!row.can_accept && row.status!=="pending_manual")) throw Error("请先补齐本轮必需证据");
          await action("app_update_work_order",{status:"approved",decisionNote:note.value,evidence_id:row.evidence_id,
            manual_reviews:manual.map(m=>m.answer.value)});
        },true));
      } else if (wo.decisionNote) wrap.append(hint(wo.decisionNote));
    }
  }
  if (wo.status==="draft" || wo.status==="reviewing") actions.append(button("拒绝并关闭",feedback,async()=>{
    if (window.confirm("关闭本申请？已有执行记录会保留。")) await action("app_update_work_order",{status:"cancelled"});
  }));
  wrap.append(actions,feedback);host.replaceChildren(wrap);
}
