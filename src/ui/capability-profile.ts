import {harnessControls} from "./harness.js";
import {directions,profileKinds,profileUses,profileRoles} from "../shared/profile-fields.mjs";
import {editor,select,input,proofView,type Project,type Call,type Detail,type Action,type View,type Proof} from "./profile-editor.js";

const {element,field,hint,area,button,notice,group,box}=harnessControls;
type Item={id:string;revision:string;reg:string;title:string;skills:string[];active:boolean;uses:string[];date:string};
type Pick={id:string;revision:string;showMetrics:boolean;showResult:boolean;showAuthors:boolean;showAlias?:boolean};
type Target={name:string;direction:string;requirements:string[];template:boolean;use:string;picks:Pick[]};
type Draft={id:string;revision:string;target:Target};
type Packet={ticket?:string;body:string;invalid:{id:string;message:string}[];gaps:string[];
  sentences:{id:string;line:string;basis:string;reason:string;limit:string;question:string;calculation?:string;related:number[]}[]};

export function openProfile(call:Call,project?:string) {
  if(document.getElementById("bridge-profile")) return;
  const dialog=element("dialog","","harness"),head=element("header"),nav=element("nav"),status=notice();
  dialog.id="bridge-profile";
  dialog.setAttribute("aria-label","个人能力档案");
  const body=element("div","","profile-body");
  let busy=false,dirty=false,projects:Project[]=[],selected=new Set<string>();
  const leave=()=>!dirty||window.confirm("放弃当前未保存的改动？");
  async function run(fn:()=>unknown) {
    if(busy||!dialog.open) return;
    busy=true;
    try {await fn();} catch(e){status.textContent=String(e);} finally {busy=false;}
  }
  const act:Action=(label,fn,primary=false)=>button(label,status,()=>run(fn),primary);
  head.append(element("h2","个人能力档案"),button("关闭 Esc",status,()=>{if(leave())dialog.close();}));
  dialog.onkeydown=e=>e.stopPropagation();
  dialog.oncancel=e=>{if(!leave())e.preventDefault();};
  dialog.onclose=()=>dialog.remove();
  dialog.append(head,nav,body,status);
  document.body.append(dialog);dialog.showModal();
  const label=(reg:string)=>projects.find(p=>p.reg===reg)?.project||"未登记";
  const regs=()=>projects.filter(p=>p.enabled&&selected.has(p.reg)).map(p=>p.reg);
  const start=(tab:string)=>{
    body.replaceChildren();body.scrollTop=0;dirty=false;body.oninput=null;
    nav.querySelectorAll("button").forEach(b=>b.setAttribute("aria-current",String(b.textContent===tab)));
  };
  const tabs:[string,()=>Promise<void>][]=[
    ["项目与线索",sources],["个人贡献",()=>library()],["跨项目能力",()=>skills()],["申请材料",()=>goals()],
  ];
  for(const [title,fn] of tabs) nav.append(act(title,()=>{if(leave())return fn();}));
  const page=(host:HTMLElement,offset:number,count:number,fn:(n:number)=>unknown)=>{
    if(offset)host.append(act("上一页",()=>fn(offset-20)));
    if(count===20)host.append(act("下一页",()=>fn(offset+20)));
  };
  function scope(change?:()=>void) {
    const choices=group("本次选择 · "+regs().map(label).join("、"),!regs().length);
    for(const p of projects.filter(p=>p.enabled)) {
      const c=box(p.project,selected.has(p.reg));
      c.input.onchange=()=>{
        if(c.input.checked) selected.add(p.reg);else selected.delete(p.reg);
        choices.querySelector("summary")!.textContent="本次选择 · "+regs().map(label).join("、");
        change?.();
      };
      choices.append(c.row);
    }
    body.append(choices);
  }
  async function sources() {
    start("项目与线索");
    projects=await call<Project[]>({op:"projects"});
    if(!projects.length) {body.append(hint("请先在本机登记项目。"));return;}
    const current=projects.find(p=>p.project===project)||projects.find(p=>p.enabled)||projects[0];
    project=current.project;
    const chooser=select(Object.fromEntries(projects.map(p=>[p.project,p.project])),project);
    chooser.onchange=()=>{project=chooser.value;void run(sources);};
    body.append(field("来源项目",chooser),hint("先在「任务与授权」勾选「启用本机跨项目引用」并设置文件只读范围。档案仅本人可见，不接入产品反馈。"));
    const options=Object.entries(profileKinds).filter(([k])=>["order","delivery","writing"].includes(k))
      .map(([key,label])=>({key,...box(label,current.events.includes(key))}));
    const {reg}=current;
    const configure=async(enabled:boolean)=>{
      if(!enabled&&!window.confirm("停止本项目采集、清除待核对线索并停用已有贡献？")) return;
      await call({op:"configure",reg,expected:current.revision,enabled,events:options.filter(o=>o.input.checked).map(o=>o.key)});
      if(enabled)selected.add(reg);else selected.delete(reg);
      await sources();
    };
    const settings=group(current.enabled?"已启用 · 修改采集范围":"启用本机档案",!current.enabled);
    settings.append(hint("验收后只登记线索，不自动认定为本人贡献。全部留空时仅手动登记。"),
      ...options.map(o=>o.row),act(current.enabled?"保存采集范围":"启用这个项目",()=>configure(true),true));
    if(current.enabled)settings.append(act("停用项目",()=>configure(false)));
    if(!current.retired)body.append(settings);
    if(current.revision) {
      const clear=group("本机数据管理");
      clear.append(act("清除本项目档案",async()=>{
        const review=await call<{confirm:string;count:number;drafts:number}>({op:"purge",reg});
        if(!window.confirm("删除本项目 "+review.count+" 条贡献、线索和恢复点？涉及 "+review.drafts+" 份目标。原项目和已导出文件不受影响。"))return;
        await call({op:"purge",reg,confirm:review.confirm});selected.delete(reg);await sources();
      }));
      body.append(clear);
    }
    if(!current.enabled)return;
    selected.add(reg);
    const line=element("div");
    const clues=async(offset=0)=>{
      const rows=await call<{id:string;group:string;at:number;kind:string;n:number}[]>({op:"clues",reg,offset});
      line.replaceChildren(element("h3","待核对"));
      if(!rows.length)line.append(hint("本页暂无验收线索。可手动登记或按日期补录。"));
      for(const r of rows) {
        const row=element("section"),detail=element("div");
        row.append(element("strong",profileKinds[r.kind]+" · "+new Date(r.at).toLocaleDateString()+" · "+r.n+" 份回执"),
          act("查看线索",async()=>{
            const v=await call<View&{ref:Proof}>({op:"inspect",reg,clue:r.id});
            detail.replaceChildren(proofView(v),act("加入档案",()=>edit(current,undefined,v)));
          }),act("忽略这组",async()=>{await call({op:"dismiss",reg,group:r.group});await clues(offset);}),detail);
        line.append(row);
      }
      page(line,offset,rows.length,clues);
    };
    const after=input(new Date(Date.now()-29*86400000).toISOString().slice(0,10));after.type="date";
    const result=element("div");
    async function history(offset=0) {
      const request={op:"history",reg,after:Date.parse(after.value),offset};
      const h=await call<{confirm:string;count:number;next:number|null;rows:{kind:string;at:number}[]}>(request);
      result.replaceChildren(hint("共 "+h.count+" 条 · 本页 "+h.rows.length+" 条"),
        ...h.rows.map(r=>hint(profileKinds[r.kind]+" · "+new Date(r.at).toLocaleString())));
      if(h.rows.length)result.append(act("确认补录本页",async()=>{
        const summary=await call<{added:number;ignored:number;duplicates?:number;full:boolean}>({...request,confirm:h.confirm});
        result.replaceChildren(hint("新增 "+summary.added+" · 已过期 "+summary.ignored+
          (summary.full?" · 已达 200 条上限，请处理后重试":" · 重复或忽略 "+summary.duplicates)));
        if(h.next!==null)result.append(act("预览下一批",()=>history(h.next!)));
        await clues();
      }));
    }
    after.oninput=()=>result.replaceChildren();
    const backfill=group("补录近期记录");
    backfill.append(hint("按原事件日期保留 30 天线索。更早的成果可用原始文件手动登记。"),
      field("开始日期",after),act("预览历史记录",()=>history()),result);
    const backup=group("本机恢复点");
    for(const op of ["checkpoint","restore"]) backup.append(act(op==="checkpoint"?"保存本项目恢复点":"恢复为停用状态",async()=>{
      if(!window.confirm(op==="checkpoint"?"覆盖本机的上一份恢复点？":"覆盖已有条目的当前内容并清空使用许可？已删除的条目不会恢复。"))return;
      const r=await call<{count:number}>({op,reg,confirmed:true});status.textContent="已处理 "+r.count+" 条。";
    }));
    body.append(act("登记个人贡献",()=>edit(current),true),act("刷新线索",()=>clues()),line,backfill,backup);
    await clues();
  }
  function edit(p:Project,previous?:Detail,clue?:{ref:Proof;excerpt:string}) {
    start("个人贡献");selected.add(p.reg);
    body.oninput=()=>{dirty=true;};
    editor(body,call,act,p,async()=>{await library();status.textContent="已保存贡献，原草稿中的旧版本需重新选择。";},previous,clue);
  }
  async function trace(host:HTMLElement,id:string,manage=false) {
    host.replaceChildren();
    const r=await call<Detail>({op:"detail",id});
    const e=r.entry;
    host.append(element("strong",r.project+" · "+e.title+" · "+(r.active?r.valid?"已复核":"依据已变化":"已停用")),
      element("p",profileRoles[e.role]+" · "+e.action),hint("归属依据 · "+e.basis+"。分工 · "+e.collaborators),
      hint("项目结果 · "+(e.result||"未填写")+"。限制 · "+e.limit),hint("能力 · "+e.skills.join("、")+"。"+e.reason),
      hint("允许用途 · "+(e.uses.map(k=>profileUses[k]).join("、")||"仅本机")),
      ...r.views.map(proofView));
    if(!manage)return;
    const targets=await call<{id:string;name:string}[]>({op:"targets",offset:0});
    host.append(hint("涉及目标 · "+(r.affected.map(id=>targets.find(t=>t.id===id)?.name||id.slice(0,8)).join("、")||"无")),
      act("修订并重新授权",()=>edit(projects.find(p=>p.reg===r.reg)!,r)));
    for(const op of r.active?["stop","delete"]:["delete"])host.append(act(op==="stop"?"停用贡献":"删除贡献",async()=>{
      if(!window.confirm((op==="stop"?"停用":"删除")+"这项贡献？影响 "+r.affected.length+" 份目标。已导出文件不受影响。"))return;
      await call({op,id,revision:r.revision,...(op==="delete"?{confirmed:true}:{})});
      await library();
    }));
  }
  async function library(skill="") {
    start("个人贡献");
    const name=input("","搜索简称或能力标签"),items=element("div");
    scope(()=>items.replaceChildren(hint("范围已变更，请重新查询。")));
    const render=async(offset=0)=>{
      items.replaceChildren();
      const rows=await call<Item[]>({op:"list",regs:regs(),query:name.value,skill,includeStopped:!skill,offset});
      if(!rows.length) items.append(hint("本页没有匹配的贡献。请检查项目选择和授权。"));
      for(const r of rows) {
        const section=element("section"),detail=element("div");
        section.append(element("strong",r.title+" · "+label(r.reg)),hint([r.date,...r.skills,r.active?"":"已停用"].join("  ")),
          act("核对与修订",()=>trace(detail,r.id,true)),detail);items.append(section);
      }
      page(items,offset,rows.length,render);
    };
    if(skill)body.append(hint("按能力查看 · "+skill),act("清除筛选",()=>library()));
    body.append(field("检索",name),act("查询贡献",()=>render()),items);
    await render();
  }
  async function skills(offset=0) {
    start("跨项目能力");
    const results=element("div");
    scope(()=>results.replaceChildren(hint("范围已变更，请重新汇总。")));
    body.append(act("按所选项目汇总",()=>skills()),hint("按本人确认的标签和独立成果计数。原始依据在使用前逐项复核。"),results);
    const rows=await call<{name:string;projects:number;outcomes:number;refs:number;cross:boolean}[]>({op:"abilities",regs:regs(),offset});
    if(!rows.length)results.append(hint("本页暂无已确认的能力。"));
    for(const r of rows) {
      const row=element("section");
      row.append(element("strong",r.name+" · "+(r.cross?"跨项目实践":"单项或同源依据")),
        hint(r.projects+" 个项目 · "+r.outcomes+" 项独立成果 · "+r.refs+" 处依据"),act("查看相关贡献",()=>library(r.name)));
      results.append(row);
    }
    page(results,offset,rows.length,skills);
  }
  async function goals(offset=0) {
    start("申请材料");
    body.append(act("新建申请目标",()=>application(),true),hint("每份材料独立保存选材和用途。只在本机生成，不自动投递。"));
    const list=await call<{id:string;name:string;revision:string}[]>({op:"targets",offset});
    for(const r of list) {
      const row=element("section");
      row.append(element("strong",r.name),act("打开目标",async()=>application(await call<Draft>({op:"open",id:r.id}))),
        act("删除目标",async()=>{
          if(!window.confirm("删除这份目标？保留贡献与已导出文件。"))return;
          await call({op:"forget",id:r.id,revision:r.revision});await goals();
        }));body.append(row);
    }
    page(body,offset,list.length,goals);
  }
  function application(original?:Draft) {
    start("申请材料");
    const saved=original?.target,id=original?.id||crypto.randomUUID();
    let expected=original?.revision||null,seq=0;
    const direction=select(Object.fromEntries(Object.entries(directions).map(([k,v])=>[k,v.label])),saved?.direction);
    const use=select(profileUses,saved?.use);
    const name=input(saved?.name||directions[direction.value].label);
    const requirements=area(saved?.requirements.join("\n")||directions[direction.value].requirements.join("\n"),4);
    const selectedRows=element("div"),options=element("div"),preview=element("div");
    const picks=new Map<string,Pick>((saved?.picks||[]).map(p=>[p.id,p]));
    const invalidate=()=>{seq++;preview.replaceChildren();dirty=true;};
    scope(()=>{
      options.replaceChildren();
      if(picks.size) {
        picks.clear();selectedRows.replaceChildren(hint("范围已变更，请按新范围重新选材。"));
      }
    });
    body.oninput=invalidate;
    const rows=()=>requirements.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    const setUse=()=>{
      const phd=direction.value==="phd";use.disabled=phd;
      if(phd)use.value="academic";else if(use.value==="academic")use.value="resume";
      for(const o of use.options)o.disabled=!phd&&o.value==="academic";
    };
    setUse();
    direction.onchange=()=>{
      name.value=directions[direction.value].label;requirements.value=directions[direction.value].requirements.join("\n");
      picks.clear();selectedRows.replaceChildren();options.replaceChildren();setUse();invalidate();
    };
    use.onchange=()=>{picks.clear();selectedRows.replaceChildren();options.replaceChildren();invalidate();};
    requirements.oninput=()=>options.replaceChildren();
    async function showPicks() {
      selectedRows.replaceChildren(element("h3","已选贡献 · "+picks.size));
      for(const p of picks.values()) {
        const row=element("section"),proof=element("div");
        row.append(act("移除",()=>{picks.delete(p.id);invalidate();return showPicks();}));
        selectedRows.append(row);
        try {
          const r=await call<Detail>({op:"detail",id:p.id});
          row.prepend(element("strong",r.entry.title+" · "+r.project));
          if(!r.valid||!r.active||r.revision!==p.revision||!r.entry.uses.includes(use.value)) {
            row.append(hint("版本、依据或用途失效，请移除并重新核对。"));continue;
          }
          const toggle=(key:"showAuthors"|"showMetrics"|"showResult"|"showAlias",text:string)=>{
            const c=box(text,p[key]);c.input.onchange=()=>{p[key]=c.input.checked;};row.append(c.row);
          };
          if(r.entry.alias)toggle("showAlias","附带公开别名 · "+r.entry.alias);
          if(r.entry.result)toggle("showResult","附带项目结果");
          if(r.entry.compare)toggle("showMetrics","附带测量对照");
          if(use.value==="academic"&&r.entry.authors)toggle("showAuthors","附带作者顺序");
          row.append(act("优先展示",()=>{
            const rest=[...picks.values()].filter(x=>x!==p);picks.clear();
            for(const v of [p,...rest])picks.set(v.id,v);
            invalidate();return showPicks();
          }),act("查看原始依据",()=>trace(proof,p.id)),proof);
        } catch {row.append(hint("贡献已移除或来源不可用")); }
      }
    }
    function choose(r:{id:string;revision:string;title:string;reg:string}) {
      return act("选用 "+r.title+" · "+label(r.reg),()=>{
        picks.set(r.id,{id:r.id,revision:r.revision,showResult:false,showAuthors:false,showMetrics:false});
        invalidate();return showPicks();
      });
    }
    const all=async(offset=0)=>{
      const list=await call<Item[]>({op:"list",regs:regs(),offset});
      options.replaceChildren(hint("其他可选实践 · 请手动判断可迁移性。"));
      for(const r of list.filter(r=>r.uses.includes(use.value)))options.append(choose(r));
      page(options,offset,list.length,all);
    };
    const recommend=async()=>{
      const groups=await call<{text:string;candidates:(Item&{name:string})[]}[]>({op:"suggest",use:use.value,regs:regs(),requirements:rows()});
      options.replaceChildren();
      for(const g of groups) {
        const section=element("section");
        section.append(element("strong",g.text));
        if(!g.candidates.length)section.append(hint("缺少直接匹配。可回到项目补充依据，或手动选取可迁移经验。"));
        for(const r of g.candidates)section.append(hint("匹配能力 · "+r.name),choose(r));
        options.append(section);
      }
    };
    const save=async()=>{
      const current=++seq;preview.replaceChildren();
      const result=await call<{revision:string}>({op:"target",id,expected,target:{name:name.value,direction:direction.value,
        requirements:rows(),template:requirements.value===directions[direction.value].requirements.join("\n"),use:use.value,picks:[...picks.values()]}});
      expected=result.revision;
      if(current!==seq)return;
      dirty=false;
      const packet=await call<Packet>({op:"preview",id,revision:expected}).catch(e=>{
        throw Error("申请目标已保存，预览未完成。"+String(e));
      });
      if(current!==seq||!dialog.open)return;
      preview.append(element("h3","本机预览 · "+profileUses[use.value]),element("pre",packet.body));
      for(const r of packet.invalid) preview.append(hint(r.id.slice(0,8)+" · "+r.message));
      if(packet.gaps.length)preview.append(hint("未证明 · "+packet.gaps.join("、")));
      for(const s of packet.sentences) {
        const line=group(s.line),proof=element("div");
        line.append(hint("对应要求 · "+(s.related.join("、")||"手选实践")+"。"+s.reason),
          hint(s.basis+" · "+s.limit),hint(s.calculation||""),hint(s.question),act("核对本句依据",()=>trace(proof,s.id)),proof);
        preview.append(line);
      }
      if(packet.ticket) {
        const approval=box("已逐句核对内容与用途，允许仅导出上方正文");
        approval.input.oninput=e=>e.stopPropagation();
        preview.append(approval.row,act("导出 Markdown",async()=>{
          if(!approval.input.checked||current!==seq)throw Error("请先核对正文并确认导出");
          const result=await call<{cancelled?:boolean}>({op:"export",ticket:packet.ticket});
          if(!result.cancelled)preview.replaceChildren();
          status.textContent=result.cancelled?"已取消导出。":"已导出正文。";
        },true));
      }
      status.textContent="目标已保存。修改后需重新预览。";
      preview.scrollIntoView({block:"nearest"});
    };
    body.append(field("申请方向",direction),field("材料用途",use),field("本机目标名称",name),
      field("目标要求 · 每行一项",requirements),hint("默认要求为示例，可换成实际岗位或研究要求。更换方向或用途需重新选材。"),
      act("按要求推荐",recommend),act("浏览全部贡献",()=>all()),options,selectedRows,act("保存目标并预览",save,true),preview);
    return showPicks();
  }
  void run(sources);
}
