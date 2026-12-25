import {element,field,row,hint,entry,editor,select,when,pane,type Invoke,type Button,type Card} from "./board-view.js";

const modes={split:"分工并行",race:"竞争方案",pipeline:"流水线"};
type Mode=keyof typeof modes;
const guidance={
  split:"A、B 同时开发不同文件，合在一起验收。两个写入清单不能重叠。",
  race:"A、B 从相同输入独立尝试，分别验收。最终只能采纳一个方案。",
  pipeline:"A 先开发，B 在 A 的结果上继续，最后验收合并结果。",
};
const states:Record<string,string>={pending:"等待中",running:"执行中",completed:"执行结束",stopped:"部分中止",
  paused:"已暂停后续步骤",cancelled:"已取消",cancelling:"正在停止",uncertain:"待核对",blocked:"已阻止",
  failed:"失败",adopted:"已采纳",applying:"写入中，请核对原文件",check_files:"写入异常，请检查原文件",
  pass:"通过",fail:"未通过",decision:"需人工判断",ready:"待人工采纳",rejected:"无可采纳的结果"};
const reasons:Record<string,string>={dependency:"前置任务未完成",resources:"资源不足",budget:"预算不足",model:"模型不可用",
  unknown_exit:"无法确认进程已退出",interrupted:"进程中断",invalid_result:"候选格式无效",conflict:"写锁冲突",stopped:"已停止"};
type Budget={jobs:number;limits:{maxJobs:number};measuredTokens:number;unknownTokenJobs:number};
type Brief={id:string;state:string;goal:string;createdAt:number;mode:Mode;stale?:boolean};
type Check={label:string;status:string;exit_code:number;log:string;observation?:string};
type Evidence={id:string;checks:Check[];note:string;verdict:string;quality?:{status:string;violations:string[]}};
type Task={name:string;receipt:string;thread?:string;status:string;goal:string;summary?:string;error?:string;
  reason?:string;started?:number;finished?:number;tokens?:number;files?:string[];evidence?:Evidence[];checks?:Evidence[]};
type Run=Brief&{model:string;controller:string;criteria:string;calls:number;tasks:Task[];choice?:string;conflicts:string[]};
type History={runs:Brief[];budget:Budget;access:string;read:string[];write:string[];controller:string};
type Diff={id:string;confirm?:string;diff:{path:string;line:number;added:string[];removed:string[]}[]};
type Preview={confirm:string;model:string;effort:string;controller:string;slots:number;files:string[];budget:Budget;checks:{label:string}[]};
type Draft={mode:Mode;goal:string;criteria:string;a:string;b:string;left:string;right:string;read:string;minutes:string};
type UI={project:string;registration:string;invoke:Invoke;action:Button;message:(s:string)=>void;cards:()=>Card[];
  plan?:(controller:string,prompt:string)=>Promise<string>};
const blank=():Draft=>({mode:"split",goal:"",criteria:"",a:"",b:"",left:"",right:"",read:"",minutes:"240"});
const paths=(s:string)=>Array.from(new Set(s.split(/\r?\n/).map(p=>p.trim()).filter(Boolean)));
const columns=(...nodes:HTMLElement[])=>{const box=element("div","","cb-columns");box.append(...nodes);return box;};
const state=(s:string)=>states[s]||s;
const reviewer=(id:string)=>id==="AB"?"合并结果":"方案 "+id;
function more(title:string,body:string) {
  const el=element("details");el.append(element("summary",title),element("pre",body));return el;
}
function badge(s:string) {
  const b=element("span",state(s),"px-state");b.dataset.state=s;return b;
}
export function parallelPanel(ui:UI) {
  const {project,registration,invoke,action,message}=ui;
  const root=element("section","","px-panel");
  const call=<T>(op:string,data:Record<string,unknown>={})=>
    invoke<T>("app_project_relay",{project_id:project,parallel:{op,registration,...data}});
  let history:History,active:Run|undefined,d=blank(),revision=0,planning=false,editing=false;
  let id=crypto.randomUUID(),preview:Preview|undefined,diffs:Diff[]|undefined;
  const label=()=>history.controller==="gemini"?"Gemini 网页":"AGY";
  const dirty=()=>!!(d.goal||d.a||d.b||d.criteria||d.left||d.right||d.read);
  const plan=()=>({mode:d.mode,goal:d.goal,criteria:d.criteria,a:{goal:d.a,write:paths(d.left)},
    b:{goal:d.b,write:paths(d.right)},read:paths(d.read),minutes:Number(d.minutes)});
  async function load() {
    const seq=++revision;
    const data=await call<History>("list");
    if(seq!==revision) return;
    history=data;
    if(active) await change("status");
    else draw();
  }
  async function change(op:string,target=active?.id,extra:Record<string,unknown>={}) {
    const seq=++revision;
    const result=await call<Run>(op,{id:target,...extra});
    if(seq!==revision) return;
    active=result;
    if(op!=="status") diffs=undefined;
    draw();
  }
  function draw() {
    root.replaceChildren();
    if(!history) return;
    if(active) return detail(active);
    const {budget:b,runs,access}=history;
    root.append(pane("本机并行开发",row(element("strong",project),hint("项目任务 "+b.jobs+" / "+b.limits.maxJobs+
      " · 已计量 "+b.measuredTokens.toLocaleString()+" tokens"+(b.unknownTokenJobs?" · "+b.unknownTokenJobs+" 项用量未知":""))),
      hint("本机调度 · 两路 Codex + 独立验收。文件、日志和结果不会同步给看板成员。")));
    if(access) root.append(pane("尚未取得写入授权",hint(access),hint("在「项目任务与授权」核对可读范围和允许修改的子范围。无需授权网页调用方。")));
    if(!access && (editing || runs.length===0)) form();
    else if(!access) root.append(row(action(dirty()?"继续草稿":"新建并行任务",()=>{editing=true;draw();},true)));
    if(runs.length && !editing) {
      const list=pane("最近任务",hint("点击任务可查看分工、候选和验收回执。"));
      for(const r of runs) {
        const name=action(r.goal,()=>change("status",r.id));name.classList.add("px-link");
        list.append(row(badge(r.state),name,hint((modes[r.mode]||"")+" · "+when(r.createdAt))));
      }
      root.append(list);
    }
  }
  function form() {
    const output=element("div");
    const reset=()=>{preview=undefined;output.replaceChildren();};
    const bind=(key:Exclude<keyof Draft,"mode">,e:HTMLTextAreaElement|HTMLInputElement)=>{
      e.value=d[key];e.dataset.parallel=key;
      e.oninput=()=>{d[key]=e.value;reset();};
      return e;
    };
    const mode=select("执行方式",modes,d.mode);
    const help=hint(guidance[d.mode]);
    mode.onchange=()=>{d.mode=mode.value as Mode;help.textContent=guidance[d.mode];reset();};
    const header=pane("目标和验收标准",row(mode,help));
    const cards=ui.cards();
    if(cards.length) {
      const pull=select("使用任务卡",{"":"从任务卡带入目标…",...Object.fromEntries(cards.map(c=>[c.id,c.title]))});
      pull.onchange=()=>{
        const c=cards.find(v=>v.id===pull.value);
        if(c && (!(d.goal||d.criteria)||window.confirm("替换目标和验收标准？"))) {
          d.goal=c.title;d.criteria=c.criteria || "";reset();draw();
        }
      };
      header.append(field("可选任务卡",pull));
    }
    header.append(field("要完成什么",bind("goal",editor("例如优化射线求交的运行时间",2,undefined,1200))),
      field("共同验收标准",bind("criteria",editor("写明预期结果、约束和验证方式",2,undefined,1200))));
    if(ui.plan) {
      const ask=element("button",planning?"主控正在拟分工…":"请 "+label()+" 拟分工","delwo-btn");
      ask.type="button";ask.disabled=planning;
      ask.onclick=async()=>{
        if(!d.goal.trim()) return message("请先填写目标");
        const before=JSON.stringify(d);
        if(!window.confirm("把当前目标、验收标准和执行方式发给 "+label()+" 拟定两项分工？将替换 A、B 的说明。不会发送文件或启动开发。")) return;
        planning=true;draw();
        try {
          const answer=await ui.plan!(history.controller,["请只规划，不调用任何工具，不派单。为两个 Codex 执行者各写一项明确的开发要求，分别不超过 600 字。",
            '只回复 JSON 对象 {"a":"任务 A","b":"任务 B"}。',guidance[d.mode],d.goal,d.criteria].join("\n"));
          if(JSON.stringify(d)!==before || !root.isConnected) return;
          const split=JSON.parse(answer.trim().replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/,""));
          if(![split.a,split.b].every(s=>typeof s==="string" && s.trim() && s.length<=1200)) throw Error("请手动填写分工");
          d.a=split.a;d.b=split.b;reset();
        } catch(e) {if(root.isConnected) message(e instanceof SyntaxError?"主控未返回有效分工，请核对原回答或手动填写":String(e));}
        finally {planning=false;if(root.isConnected) draw();}
      };
      header.append(row(ask,hint("可选 · 仅起草说明，写入范围由你指定")));
    }
    const lane=(a:boolean)=>pane(a?"Codex A":"Codex B",
      field("分工说明",bind(a?"a":"b",editor(a?"实现第一个方案":"实现第二个方案",3,undefined,1200))),
      field("可改的现有文件 · 每行一个相对路径",bind(a?"left":"right",editor(a?"src/a.cpp":"src/b.cpp",2,undefined,6000))));
    const time=bind("minutes",entry("240",4,"","number"));time.min="1";time.max="1440";
    const settings=pane("执行边界",hint("两路可读本次输入的全部文件。接收项目已授权的现有 UTF-8 文本，保留未提交内容。"),
      field("补充只读文件 · 每行一个相对路径",bind("read",editor("可选，例如 include/geometry.h",2,undefined,9600))),
      field("每次 Codex 调用的最长分钟数",time),hint("可读范围 "+history.read.join("、")+" · 可写范围 "+history.write.join("、")));
    const inspect=action("预览并行任务",async()=>{
      const data=plan();
      if(![d.goal,d.criteria,d.a,d.b,d.left,d.right].every(s=>s.trim())) throw Error("请填写目标、验收标准和两项分工及其写入文件");
      if(!Number.isInteger(data.minutes)||data.minutes<1||data.minutes>1440) throw Error("请输入 1 到 1440 的整数分钟");
      preview=await call<Preview>("preview",{id,plan:data});
      show(preview);
      output.scrollIntoView({block:"nearest"});
    },true);
    const buttons=row(inspect);
    if(history.runs.length) buttons.append(action("返回列表",()=>{editing=false;draw();}));
    settings.append(buttons);
    function show(p:Preview) {
      output.replaceChildren(pane("确认本次执行",
        hint(modes[d.mode]+" · "+p.model+" / "+p.effort+" · 最多 3 次 Codex 调用 · 同时最多 "+(d.mode==="pipeline"?1:p.slots)+" 路"),
        element("pre",["A 修改 "+paths(d.left).join("、"),"B 修改 "+paths(d.right).join("、"),"全部输入 "+p.files.join("、")].join("\n")),
        hint(p.checks.length?"独立验收 · 运行 "+p.checks.map(c=>c.label).join("、")+"，再只读复核":"本项目未配置必需测试。仅做独立只读复核，不能据此认定测试通过。"),
        hint("使用本机 Codex 登录账户，跳过个人配置。必需测试会在副本上运行候选代码。写入原项目时另行确认。"),
        action("启动并行开发",async()=>{
          if(preview!==p || planning) throw Error("请等待主控完成并重新预览");
          const run=await call<Run>("start",{id,plan:plan(),confirm:p.confirm});
          revision++;active=run;d=blank();id=crypto.randomUUID();preview=undefined;editing=false;diffs=undefined;draw();
        },true)));
    }
    root.append(header,columns(lane(true),lane(false)),settings,output);
    if(preview) show(preview);
  }
  function detail(r:Run) {
    const buttons=row(action("所有并行任务",async()=>{active=undefined;diffs=undefined;editing=false;await load();}),
      action("刷新进度",()=>change("status")));
    const reviewed=!r.stale && ["completed","stopped"].includes(r.state);
    const outcome=reviewed ? (r.tasks.some(t=>t.evidence?.some(v=>v.verdict==="pass"))?"ready":"rejected") : r.state;
    const top=pane("",buttons,row(badge(outcome),element("h2",r.goal)));
    root.append(top);
    if(r.stale) return;
    if(["running","paused"].includes(r.state)) {
      buttons.append(action(r.state==="running"?"暂停后续步骤":"继续执行",()=>change(r.state==="running"?"pause":"resume")),
        action("取消执行",()=>{if(window.confirm("结束本批次的执行进程并取消后续步骤？"))return change("cancel");}));
      if(r.state==="paused") top.append(hint("本轮仍会完成，暂停期间不启动后续步骤。"));
    }
    if(r.state==="uncertain") buttons.append(action("核对原进程",()=>change("recover")));
    top.append(hint(modes[r.mode]+" · "+r.model+" · 已调度 "+r.calls+" / 3 · "+when(r.createdAt)),element("p",r.criteria));
    if(r.conflicts.length) top.append(hint("方案修改了相同文件，仅可择一采纳 · "+r.conflicts.join("、")));
    if(r.choice) top.append(hint("选择的结果 · "+reviewer(r.choice)));
    const panels=r.tasks.map(t=>{
      const box=pane("",row(element("strong",t.name),badge(t.status)),hint(t.goal));
      if(t.started) {
        const elapsed=hint("");
        elapsed.dataset.started=String(t.started);
        elapsed.textContent=Math.floor(((t.finished||Date.now())-t.started)/1000)+" 秒";
        if(t.finished) delete elapsed.dataset.started;
        box.append(row(elapsed,hint(t.tokens===undefined?"用量待核对":t.tokens+" tokens")));
      }
      if(t.error || t.reason) box.append(hint(t.error || reasons[t.reason!] || t.reason!));
      if(t.files?.length) box.append(element("code",t.files.join("、")));
      if(t.summary) box.append(element("p",t.summary,"cb-body"));
      for(const v of t.evidence || t.checks || []) {
        box.append(row(element("strong",reviewer(v.id)),...(v.verdict?[badge(v.verdict)]:[])),hint(v.note||"等待复核"));
        if(v.quality?.violations.length) box.append(hint((v.quality.status==="blocked"?"质量规则阻止采纳":"质量提示")+" · "+v.quality.violations.join("，")));
        if(!v.checks.length) box.append(hint("只读评审 · 未运行自动化测试"));
        for(const c of v.checks) box.append(more(c.label+" · "+c.status+" · 退出码 "+(c.exit_code??"未知")+
          (c.observation && c.observation!=="verified"?" · 未确认指定入口":""),c.log));
      }
      box.append(more("执行回执",t.receipt+(t.thread?"\nCodex · "+t.thread:"")));
      return box;
    });
    root.append(columns(panels[0],panels[1]),panels[2]);
    if(["completed","stopped","cancelled"].includes(r.state)) {
      root.append(action("对比改动",async()=>{
        diffs=(await call<{options:Diff[]}>("diff",{id:r.id})).options;
        draw();root.lastElementChild?.scrollIntoView({block:"nearest"});
      },true));
    }
    if(diffs) {
      if(!diffs.length) root.append(hint("没有可比较的候选"));
      for(const option of diffs) {
        const panel=pane(reviewer(option.id));
        for(const part of option.diff) {
          panel.append(element("h4",part.path+" · 第 "+part.line+" 行"));
          for(const lines of [part.removed,part.added]) if(lines.length) {
            const add=lines===part.added;
            panel.append(element("pre",lines.map(s=>(add?"+ ":"− ")+s).join("\n"),add?"px-add":"px-remove"));
          }
        }
        if(option.confirm) panel.append(action("采纳"+reviewer(option.id),()=>change("adopt",r.id,{choice:option.id,confirm:option.confirm}),true));
        else panel.append(hint("未通过本次验收或没有改动，不能写入原项目。"));
        root.append(panel);
      }
    }
  }
  async function tick() {
    if(!root.isConnected || !active || !["running","cancelling","paused"].includes(active.state)) return;
    const seq=revision;
    const result=await call<Run>("status",{id:active.id});
    if(seq!==revision || !root.isConnected) return;
    if(JSON.stringify(result)===JSON.stringify(active)) {
      root.querySelectorAll<HTMLElement>("[data-started]").forEach(el=>{
        el.textContent=Math.floor((Date.now()-Number(el.dataset.started))/1000)+" 秒";
      });
      return;
    }
    active=result;draw();
  }
  return {root,load,tick,dirty};
}
