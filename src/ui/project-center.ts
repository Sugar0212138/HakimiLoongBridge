import {showDevices} from "./center-devices.js";
import {showTeam} from "./center-team.js";
type Call=<T>(payload:Record<string,unknown>)=>Promise<T>;
type Page<T>={rows:T[];total:number};
type Counts={running:number;today:number;attention:number;tasks:number};
type Location={reg:string;name:string};
type Project=Location&Counts&{updated:number;remoteOnly?:boolean;places?:string[]};
type Job={id:string;title:string;source:"local"|"service"|"node";at:number;status:string;controller:string;link?:string;epoch?:number;
  here?:boolean;cancelling?:boolean;commit?:string};
type Position={id:string;name:string;title:string;owner:string;os:string;at:number;baseline:string;instance:string;rights:string[];spaces:{branch:string;commit:string}[]};
type Target={id:string;host:string;name:string;node:string;revision:string;group?:string;repository:string;baseline:string};
type Directory={hasLocations?:boolean;alerts?:boolean;owners?:string[];hosts?:{id:string;name:string}[];unavailable?:{host:string;status:string}[]};
type Task={reg:string;id:string;title:string;revision:string;order?:string;context?:string;reasons:string[];updated:number;
  running:boolean;queued:boolean;done:number;cancelled:boolean;attempts:number;jobs?:Job[];remote?:boolean};
type Summary=Directory&{projects:Page<Project>;stats:Counts;attention:Page<Task&Location>;missing:number;at:number};
type Host={call:Call;register:()=>void;enter:(project:Location,task?:Task)=>Promise<void>;workbench:()=>void;
  newDraft:(text:string)=>Promise<void>};
const time=(at:number)=>at?new Date(at).toLocaleString("zh-CN",{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}):"";
const statuses:Record<string,string>={running:"运行中",queued:"排队中",succeeded:"执行成功",completed:"执行完成",
  reserved:"已预留",passed:"检查通过",unknown:"状态待核对",timeout:"超时",changed:"版本变更",
  aborted:"已停止",cancelled:"已取消",awaiting_approval:"待审批",failed:"执行失败",interrupted:"执行中断"};
const views:Record<string,string>={all:"全部任务",attention:"待我处理",running:"运行中",today:"今日已完成",completed:"已完成",waiting:"待推进"};
const el=<K extends keyof HTMLElementTagNameMap>(tag:K,text="",cls="")=>{
  const node=document.createElement(tag);
  node.className=cls;node.textContent=text;return node;
};
const key="bridge.start-page";
function startup() {try{return localStorage.getItem(key)!=="work";}catch{return true;}}
export function mountProjectCenter({call,enter,register,workbench,newDraft}:Host) {
  const root=el("section"),header=el("header"),bar=el("div","","pc-toolbar"),feedback=el("div","","pc-error"),
    content=el("main"),results=el("div","","pc-results"),stamp=el("span","","pc-muted"),filter=el("select"),query=el("input");
  root.id="project-center";
  root.hidden=true;
  root.setAttribute("aria-label","项目中心");
  feedback.setAttribute("role","status");
  const state={offset:0,todoOffset:0,taskOffset:0,reg:"",selected:"",scroll:0};
  let version=0,loading=false,last="",timer=0,navigating=false,focus="";
  const button=(title:string,fn:()=>unknown,cls="")=>{
    const b=el("button",title,cls);
    b.type="button";
    b.onclick=async()=>{
      b.disabled=true;
      try {await fn();}catch(e){feedback.textContent=String(e);}finally{b.disabled=false;}
    };
    return b;
  };
  const toolbar=(label:string,name:string,title:string)=>{
    const b=button(label,()=>document.getElementById("btn-desktop-"+name)?.click());
    b.title=title;b.setAttribute("aria-label",title);return b;
  };
  const back=button("← 全部项目",()=>changeProject(""),"pc-back");
  const leave=()=>{hide();workbench();};
  const work=button("进入工作台",leave,"pc-primary");
  header.append(el("strong","Bridge"),el("span","项目中心"),el("div","","pc-space"),work,
    toolbar("↔","width","切换宽度"),toolbar("▔","collapse","折叠"),toolbar("−","tray","最小化到托盘"),toolbar("×","close","退出"));
  const preference=el("label"),resume=el("input");
  resume.type="checkbox";resume.checked=!startup();
  resume.onchange=()=>{
    try {localStorage.setItem(key,resume.checked?"work":"center");} catch {feedback.textContent="无法保存启动偏好";resume.checked=!resume.checked;}
  };
  preference.append(resume,document.createTextNode("启动时继续上次工作"));
  const foot=el("footer");
  const alerts=el("label"),subscribe=el("input");
  subscribe.type="checkbox";alerts.hidden=true;
  alerts.append(subscribe,document.createTextNode("远程异常提醒"));
  subscribe.onchange=async()=>{
    subscribe.disabled=true;
    try {await call({op:"alerts",enabled:subscribe.checked});await refresh(false,true);}
    catch {subscribe.checked=!subscribe.checked;feedback.textContent="提醒设置未保存，请重试。";}
    finally {subscribe.disabled=false;}
  };
  foot.append(stamp,preference,alerts);
  query.type="search";query.placeholder="搜索项目或任务";query.maxLength=120;query.setAttribute("aria-label","搜索项目、任务或作业编号");
  for(const [v,label] of Object.entries(views))filter.add(new Option(label,v));
  filter.setAttribute("aria-label","任务状态");
  const reset=()=>{
    state.offset=state.todoOffset=state.taskOffset=state.scroll=content.scrollTop=0;
    last="";return refresh();
  };
  filter.onchange=reset;
  const device=el("select");
  device.setAttribute("aria-label","执行位置");
  device.hidden=true;
  device.onchange=reset;
  const owner=el("select");
  owner.setAttribute("aria-label","任务负责人");
  owner.hidden=true;owner.onchange=reset;
  query.oninput=()=>{version++;window.clearTimeout(timer);timer=window.setTimeout(reset,180);};
  let refreshTeam:ReturnType<typeof showTeam>|undefined;
  bar.append(back,query,filter,device,owner,button("刷新",()=>refresh(false,true)),
    button("团队项目",()=>{refreshTeam=showTeam(root,call);}),
    button("设备",()=>showDevices(call,()=>void refresh())),button("＋ 登记项目",register));
  content.append(results);
  root.append(header,bar,feedback,content,foot);
  root.addEventListener("keydown",e=>{
    if(e.key==="Escape"&&e.target!==query) {
      if(state.reg) void changeProject("");else leave();
    }
    if(e.key!=="F1"&&e.key!=="F2")e.stopPropagation();
  });
  document.body.append(root);
  document.documentElement.dataset.projectCenter="true";
  document.addEventListener("visibilitychange",()=>{
    if(document.hidden)root.querySelector<HTMLDialogElement>("dialog[open]")?.close();
    else void refresh(true);
  });
  document.addEventListener("click",e=>{if((e.target as HTMLElement)?.closest?.("[data-project-center-open]")) show();});
  function visibility(value:boolean) {
    root.hidden=!value;
    for(const id of ["studio-shell","classic-shell"]) {
      const shell=document.getElementById(id);
      if(shell)shell.inert=value;
    }
  }
  function hide() {
    if(root.hidden)return;
    document.querySelector<HTMLDialogElement>("#center-devices[open]")?.close();
    root.querySelector<HTMLDialogElement>("dialog[open]")?.close();
    device.replaceChildren();
    owner.replaceChildren();
    visibility(false);
    window.clearTimeout(timer);
    version++;last="";loading=false;
    state.scroll=content.scrollTop;
    results.replaceChildren();
    void call({op:"release"}).catch(()=>{});
  }
  function show() {
    visibility(true);
    query.focus();
    void refresh();
  }
  let previous:{offset:number;todoOffset:number;query:string;status:string;scroll:number}|undefined;
  async function changeProject(reg:string,task?:string) {
    if(reg) {
      if(!state.reg)previous={offset:state.offset,todoOffset:state.todoOffset,query:query.value,status:filter.value,scroll:content.scrollTop};
      query.value="";filter.value="all";state.scroll=0;
    } else if(previous) {
      state.offset=previous.offset;state.todoOffset=previous.todoOffset;query.value=previous.query;filter.value=previous.status;state.scroll=previous.scroll;
    }
    state.reg=reg;state.selected=focus=task||"";state.taskOffset=0;
    last="";content.scrollTop=0;
    await refresh();
  }
  function pagination(host:HTMLElement,count:number,field:"offset"|"todoOffset"|"taskOffset") {
    const start=state[field];
    if(!start&&count<=20)return;
    const nav=el("div","","pc-pages");
    const move=(delta:number)=>{state[field]=Math.max(0,start+delta);last="";state.scroll=0;return refresh();};
    if(start)nav.append(button("上一页",()=>move(-20)));
    nav.append(el("span",(start+1)+"–"+Math.min(count,start+20)+" / "+count));
    if(start+20<count)nav.append(button("下一页",()=>move(20)));
    host.append(nav);
  }
  async function open(p:Location,t?:Task) {
    if(navigating)return;
    navigating=true;
    const stamp=version;
    try {
      const check=await call<Location&{task?:Task}>({op:"check",reg:p.reg,task:t?.id,revision:t?.revision});
      if(stamp!==version||root.hidden)return;
      await enter(check,check.task);
      hide();
    } finally {navigating=false;}
  }
  function row(title:string,subtitle:string) {
    const r=el("div","","pc-row"),info=el("div","","pc-info");
    info.append(el("strong",title),el("small",subtitle));
    r.append(info);
    return r;
  }
  function inbox(t:Task&Location) {
    const r=row(t.title,t.name+" · 本人 · "+time(t.updated));
    r.append(el("span",t.reasons.join(" · "),"pc-warn"),
      t.order||t.context ? button(t.order?"查看工单":"核对任务",()=>open(t,t)):
      button("核对作业",()=>changeProject(t.reg,t.id)));
    return r;
  }
  function summary(data:Summary) {
    const cards=el("div","","pc-metrics");
    for(const [k,value,label] of [["all",data.projects.total,"项目"],["running",data.stats.running,"运行中"],
      ["attention",data.stats.attention,"待我处理"],["today",data.stats.today,"今日已完成"]] as const) {
      const item=button("",()=>{filter.value=k;return reset();},k===filter.value?"current":"");
      item.dataset.view=k;
      item.append(el("span",label),el("strong",String(value)));cards.append(item);
    }
    results.append(cards);
    const section=(heading:string)=>{
      const block=el("section");
      block.append(el("h2",heading));results.append(block);return block;
    };
    if(data.attention.total) {
      const todo=section("待我处理 · "+data.attention.total);
      for(const t of data.attention.rows)todo.append(inbox(t));
      pagination(todo,data.attention.total,"todoOffset");
    }
    const projects=section((data.hasLocations?"可见项目":"本机项目")+" · "+data.projects.total);
    if(!data.projects.total)projects.append(el("p",query.value||filter.value!=="all"?"当前范围没有匹配项。":"还没有本机项目。点上方「登记项目」选择目录。"));
    for(const p of data.projects.rows) {
      const r=row(p.name,[p.remoteOnly?"仅远程":"本机",...(p.places||[]),p.tasks+" 项任务",time(p.updated)].filter(Boolean).join(" · "));
      if(p.attention)r.append(el("span",p.attention+" 待处理","pc-warn"));
      if(p.running)r.append(el("span",p.running+" 运行中","pc-live"));
      if(p.today)r.append(el("span",p.today+" 今日完成","pc-done"));
      r.append(button("查看项目",()=>changeProject(p.reg)));projects.append(r);
    }
    pagination(projects,data.projects.total,"offset");
    if(data.missing)results.append(button("未归属 · "+data.missing+" 项，单独核对",()=>changeProject("unassigned"),"pc-muted"));
    stamp.textContent=(data.hasLocations?"可见范围":"本机")+" · "+time(data.at)+" 更新";
  }
  async function associate(id:string) {
    const data=await call<{projects:Location[];locations:Target[]}>({op:"locations"});
    const source=data.locations.find(l=>l.id===id);
    if(!source||root.hidden)throw Error("位置已变化，请重新核对");
    const box=el("dialog","","pc-associate"),pick=el("select"),error=el("p","","pc-warn");
    pick.setAttribute("aria-label","关联至项目");
    pick.add(new Option("选择目标项目","-"));
    if(source.group)pick.add(new Option("拆成独立远程项目",""));
    for(const p of data.projects)pick.add(new Option("本机 · "+p.name+" · "+p.reg.slice(0,8),p.reg));
    for(const p of data.locations)if(p.id!==id)pick.add(new Option(p.host+" · "+p.name+" · "+p.node.slice(0,8),p.id));
    box.append(el("h2",source.name+" · "+source.host),el("p","仓库 "+source.repository+" · 基线 "+source.baseline),
      el("p","仅合并项目中心的展示。核对来源后再关联，不会复制文件或授予操作权限。"),pick,error,
      button("取消",()=>box.close()),button("确认关联",async()=>{
        if(pick.value==="-"){error.textContent="请选择目标或拆分。";return;}
        const target=data.locations.find(l=>l.id===pick.value);
        if(!window.confirm("将 "+source.name+"（"+source.node+"）关联至\n"+pick.selectedOptions[0].text+
          (target?"\n仓库 "+target.repository+" · 基线 "+target.baseline:"")+"\n确认继续？"))return;
        try {
          await call({op:"groupLocation",link:id,revision:source.revision,target:pick.value,confirmed:true});
          box.close();device.value="";await changeProject("");
        } catch {box.close();throw Error("关联未完成，请重新核对位置和授权。");}
      },"pc-primary"));
    box.onclose=()=>box.remove();
    box.onkeydown=e=>e.stopPropagation();
    root.append(box);box.showModal();
  }
  function observe(link:string,job?:string) {
    const box=el("dialog","","pc-associate"),body=el("pre"),status=el("p"),controls=el("div","","pc-heading");
    let cursor:{offset:number;revision:string}|undefined,busy=false;
    const read=async(mode:"first"|"next"|"tail")=>{
      if(busy)return;
      busy=true;status.textContent="正在核对原节点…";
      try {
        const request=job?{kind:"logs",job,cursor:mode==="next"?cursor:undefined,tail:mode==="tail"}:{kind:"metrics"};
        const data=await call<any>({op:"observe",link,request});
        if(!box.open)return;
        if(job) {
          cursor=data.cursor;
          body.textContent=data.body||"暂无完整日志行";
          status.textContent=["字节 "+data.start+"–"+data.cursor.offset+" / "+data.length,
            data.rotated?"日志已轮转，从头读取":"",data.incomplete?"日志有缺口或截断":"",
            data.pending?"等待完整行":""].filter(Boolean).join(" · ");
        } else {
          const gb=(n:number)=>(n/1073741824).toFixed(2)+" GiB";
          status.textContent="整机采样 · "+time(data.at);
          body.textContent=["CPU　"+(data.cpu===null?"未知":data.cpu+"%"),
            "内存　"+gb(data.total-data.free)+" / "+gb(data.total),
            "GPU　"+(data.utilization===null?"利用率未知":data.utilization+"%")].join("\n");
        }
      } catch {body.textContent="";status.textContent="节点不可达、日志变化或权限不足，请重新核对。";}
      finally {busy=false;}
    };
    if(job)controls.append(button("从头读",()=>read("first")),button("下一段",()=>read("next")));
    controls.append(button(job?"最新日志":"重新采样",()=>read("tail")),button("关闭",()=>box.close()));
    box.append(el("h2",job?"脱敏日志 · "+job:"执行主机资源"),status,body,controls);
    box.onclose=()=>box.remove();box.onkeydown=e=>e.stopPropagation();
    root.append(box);box.showModal();void read("tail");
  }
  async function handoff(p:Position) {
    const request={op:"handoff",link:p.id};
    const preview=await call<{draft:string;revision:string}>(request);
    if(root.hidden)return;
    const box=el("dialog","","pc-associate"),message=el("p","","pc-warn");
    box.append(el("h2","交接摘要 · "+p.title),el("pre",preview.draft),
      el("p","节点没有可验证的原生会话。可在当前主控新建草稿。请核对目标项目及执行目录，再决定是否发送。"),message,
      button("关闭",()=>box.close()),button("用摘要新建对话草稿",async()=>{
        if(navigating)return;
        navigating=true;
        try {
          const fresh=await call<{revision:string}>(request);
          if(!box.open)return;
          if(preview.revision!==fresh.revision)throw Error("交接内容已变化，请重新预览。");
          await newDraft(preview.draft);
          box.close();hide();
        } catch(e) {message.textContent=String(e);}
        finally {navigating=false;}
      },"pc-primary"));
    box.onclose=()=>box.remove();box.onkeydown=e=>e.stopPropagation();
    root.append(box);box.showModal();
  }
  async function control(j:Job) {
    const label=j.here?"请求取消":"接管原作业";
    if(!confirm(label+" "+j.id+"（控制代次 "+j.epoch+"）？\n"+(j.here?"原执行端将尝试停止该作业。":"接管不会重启作业，原设备将不能直接取消。")))return;
    let note;
    try {
      const result=await call<{epoch:number}>({op:"control",link:j.link,job:j.id,kind:j.here?"cancel":"take",epoch:j.epoch,confirmed:true});
      note=j.here?"已请求取消，请核对执行端最终状态。":"已接管原作业，控制代次 "+result.epoch+"。";
    } catch {note="控制结果待核对，已按原节点刷新，请先查看原作业 "+j.id+"。";}
    await call({op:"refreshLocations",force:true}).catch(()=>{});
    await refresh(false,false,true);
    feedback.textContent=note;
  }
  function tasks(page:Page<Task>&{name:string;remoteOnly?:boolean;positions?:Position[]}) {
    const project={reg:state.reg,name:page.name},unknown=state.reg==="unassigned";
    const heading=el("div","","pc-heading");
    heading.append(el("h2",page.name+" · "+page.total+" 项"));
    const code=el("div","","pc-muted");
    code.hidden=true;
    if(!unknown&&!page.remoteOnly)heading.append(button("核对本机版本",async()=>{
      const info=await call<{head:string;branch:string|null;dirty:boolean;at:number}>({op:"code",reg:project.reg});
      code.textContent=[info.branch||"分离 HEAD",info.head,info.dirty?"有未提交改动":"工作区干净",time(info.at)].join(" · ");
      code.hidden=false;
    }),button("进入项目工作区",()=>open(project),"pc-primary"));
    results.append(heading,code);
    if(page.remoteOnly)results.append(el("div","仅远程 · 本机无副本，可在执行位置核对作业。","pc-muted"));
    for(const p of page.positions||[]) {
      const block=el("section"),r=row(p.name+" · "+p.title,
        [p.os,"成员 "+p.owner.slice(0,8),"实例 "+p.instance.slice(0,8),"基线 "+p.baseline.slice(0,12),time(p.at)].join(" · "));
      r.append(button("关联或拆分",()=>associate(p.id)));
      if(p.rights.includes("metrics"))r.append(button("整机资源",()=>observe(p.id)));
      r.append(button("查看交接",()=>handoff(p)));
      block.append(r);
      block.append(el("small","位置编号 "+p.id));
      for(const s of p.spaces)block.append(el("p",s.branch+" · 固定提交 "+s.commit));
      results.append(block);
    }
    if(unknown)results.append(el("p","未找到当前有效的项目关联，未计入首页任务统计。"));
    if(!page.total)results.append(el("p","当前范围暂无任务。"));
    for(const t of page.rows) {
      const block=el("section","","pc-task");
      const r=row(t.title,[t.remote?"远程":"本机",t.attempts+" 次执行",time(t.updated)].filter(Boolean).join(" · "));
      if(t.running)r.append(el("span","运行中","pc-live"));
      if(t.reasons.length)r.append(el("span",t.reasons.join(" · "),"pc-warn"));
      if(!t.running&&!t.reasons.length)r.append(el("span",t.done?"已完成":t.cancelled?"已取消":t.queued?"排队中":"待推进",t.done?"pc-done":"pc-muted"));
      if(t.order||t.context)r.append(button(t.order?"查看工单":"核对任务",()=>open(project,t)));
      block.append(r);
      if(t.jobs?.length) {
        const details=el("details"),label=el("summary","执行记录 · "+t.jobs.length);
        details.open=state.selected===t.id;
        details.ontoggle=()=>{if(!details.isConnected)return;if(details.open)state.selected=t.id;else if(state.selected===t.id)state.selected="";};
        details.append(label);
        for(const job of t.jobs) {
          const line=row(job.id,[statuses[job.status]||"待核对",job.controller==="local"?"本机":job.controller,time(job.at)].filter(Boolean).join(" · "));
          const output=el("pre");output.hidden=true;
          const position=page.positions?.find(p=>p.id===job.link);
          if(position) {
            line.append(el("span","代次 "+job.epoch+" · "+job.commit?.slice(0,10),"pc-muted"));
            if(job.cancelling)line.append(el("span","取消待确认","pc-warn"));
            else if(position.rights.includes("control")&&position.rights.includes("run")&&["running","reserved"].includes(job.status))
              line.append(button(job.here?"请求取消":"接管原作业",()=>control(job)));
          }
          if(job.link&&page.positions?.some(p=>p.id===job.link&&p.rights.includes("logs")))
            line.append(button("查看日志",()=>observe(job.link!,job.id)));
          if(job.source!=="node")line.append(button("查看回执",async()=>{
            if(!output.hidden){output.hidden=true;return;}
            const result=await call<{body:string}>({op:"result",reg:project.reg,task:t.id,revision:t.revision,job:job.id});
            output.textContent=result.body;output.hidden=false;
          }));
          details.append(line,output);
        }
        block.append(details);
      }
      results.append(block);
    }
    pagination(results,page.total,"taskOffset");
    stamp.textContent=(page.positions?.length?"可见范围":"本机")+" · "+time(Date.now())+" 更新";
  }
  function scope(data:Directory) {
    alerts.hidden=!data.hasLocations&&!data.alerts;
    if(!subscribe.disabled)subscribe.checked=!!data.alerts;
    const selected=device.value;
    device.hidden=!!state.reg||(!data.hasLocations&&!selected);
    const options=[new Option("所有位置",""),new Option("本机","local")];
    for(const h of data.hosts||[])options.push(new Option(h.name+" · "+h.id.slice(0,6),h.id));
    if(selected&&!options.some(o=>o.value===selected))options.push(new Option("原位置不可用",selected));
    device.replaceChildren(...options);device.value=selected;
    const previous=owner.value;
    owner.hidden=!!state.reg||(!data.hasLocations&&!previous);
    owner.replaceChildren(new Option("所有负责人",""),new Option("本人（本机）","local"));
    for(const id of data.owners||[])owner.add(new Option("成员 "+id.slice(0,8),id));
    if(previous&&previous!=="local"&&!data.owners?.includes(previous))owner.add(new Option("原成员不可用",previous));
    owner.value=previous;
    if(data.unavailable?.length) {
      const status:Record<string,string>={pending:"正在核对",offline:"离线，状态待核对",expired:"授权过期",denied:"未获授权"};
      const names=data.unavailable.map(p=>p.host+" · "+(status[p.status]||"不可用"));
      results.append(el("div","统计不完整　"+[...new Set(names)].join("，"),"pc-warn"));
      root.querySelector<HTMLDialogElement>("dialog[open]:not(.pc-team)")?.close();
    }
  }
  async function refresh(periodic=false,force=false,localOnly=false) {
    if(root.hidden||document.hidden||document.documentElement.dataset.desktopCollapsed==="true"||periodic&&(loading||navigating))return;
    if(root.querySelector(".pc-team[open]")){await refreshTeam?.();return;}
    refreshTeam=undefined;
    const current=++version;
    loading=true;
    back.hidden=!state.reg;
    const filters={query:query.value,status:filter.value,device:device.value||undefined,owner:owner.value||undefined};
    const request=state.reg?{op:"tasks",reg:state.reg,offset:state.taskOffset,focus:focus||undefined,...filters}:
      {op:"overview",offset:state.offset,todoOffset:state.todoOffset,...filters};
    try {
      const packet=await call<any>(request);
      if(current!==version||root.hidden)return;
      if(packet.lost) {
        root.querySelector<HTMLDialogElement>("dialog[open]")?.close();
        results.replaceChildren();await changeProject("");return;
      }
      if(packet.hasLocations&&!localOnly) {
        void call<{changed:boolean}>({op:"refreshLocations",force}).then(r=>{
          if(r.changed&&current===version&&!root.hidden)return refresh(false,false,true);
        }).catch(()=>{if(current===version)feedback.textContent="远程位置核对失败，统计可能不完整。";});
      }
      const next=JSON.stringify({...packet,at:undefined});
      if(!periodic||!last) feedback.textContent="";
      if(next===last)return;
      const scroll=last?content.scrollTop:state.scroll;
      results.replaceChildren();
      scope(packet);
      if(state.reg) {state.taskOffset=packet.offset;tasks(packet);} else summary(packet);
      content.scrollTop=scroll;last=next;
      if(focus)results.querySelector("details[open]")?.scrollIntoView({block:"nearest"});
      focus="";
    } catch(e) {
      if(current===version) {
        last="";results.replaceChildren();stamp.textContent="";
        root.querySelector<HTMLDialogElement>("dialog[open]")?.close();
        feedback.textContent="项目摘要不可用，仍可进入工作台。"+String(e);
      }
    } finally {if(current===version)loading=false;}
  }
  if(startup())show();
  return {refresh,hide,get visible(){return !root.hidden;}};
}
