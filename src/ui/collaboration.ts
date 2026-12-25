import {element,field,entry,row,editor,hint,notice,pane,select,statuses,tag,copyText,
  textRequired,labelOf,unanswered,when,group,postLabel,sources,participates,type Board,type Connection,type Index,type Issued,type Invoke,
  type Button,type TaskUI} from "./board-view.js";
import {newTaskDraft,taskDetail,type TaskDraft} from "./collaboration-task.js";
import {parallelPanel} from "./parallel.js";
import {objectivesPanel} from "./objectives.js";

type Page="board"|"members"|"connect"|"parallel"|"objectives";
type Result={board:Board;invitation?:Issued;connection:Connection};
const recent=new Map<string,string>();

// The dialog owns its drafts and polling lifetime. Nothing here is included
// in the normal project relay, web MCP tools, snapshots or chat history.
type Desktop={pick:()=>Promise<string|null>;registered:()=>void;plan?:(controller:string,prompt:string)=>Promise<string>};
export function showCollaboration(known:string[],initial:string,invoke:Invoke,desktop:Desktop) {
  const projects=[...known];
  if(document.getElementById("bridge-board")) return;
  const dialog=element("dialog","","delwo-dialog harness");
  dialog.id="bridge-board";dialog.setAttribute("aria-label","协作看板");
  const top=element("div","","cb-top"),nav=element("nav","","cb-nav");
  const main=element("main","","cb-main"),feedback=notice(),syncStatus=element("span","","cb-sync");
  const frame=element("div","","cb-frame");
  let project=projects.includes(initial)?initial:projects[0];
  let registering=!project;
  let data:Index={connections:[],registration:""},binding="",board:Board|undefined;
  let issuance:Issued|undefined,card="",page:Page="board";
  let adding=false,filter="all",activity="all",loading=false,polling=false,epoch=0;
  let taskTitle="",criteria="";
  const pendingCards=new Map<string,{title:string;criteria:string;adding:boolean}>();
  const drafts=new Map<string,TaskDraft>();
  const parallel=new Map<string,ReturnType<typeof parallelPanel>>();
  const objectives=new Map<string,ReturnType<typeof objectivesPanel>>();
  const link=()=>data.connections.find(c=>c.binding===binding);
  const message=(text:string)=>{feedback.textContent=text;};
  const request=<T>(collaboration:Record<string,unknown>)=>
    invoke<T>("app_project_relay",{project_id:project,collaboration});
  const api=<T>(op:string,args:Record<string,unknown>={})=>request<T>({op,registration:data.registration,binding,...args});
  // Keep an uncertain request's id across manual refresh and retry. A
  // successful reply retires it, so intentionally equal later posts work.
  const retry=new Map<string,string>();
  const write=async(action:Record<string,unknown>)=>{
    const key=JSON.stringify([binding,action]);
    const id=retry.get(key) || crypto.randomUUID();
    retry.set(key,id);
    if(retry.size>32) retry.delete(retry.keys().next().value!);
    const result=await api<Result>("write",{action:{...action,request:id}});
    retry.delete(key);
    board=result.board;
    syncStatus.textContent="已更新";
  };
  const run=async(fn:()=>unknown)=>{
    if(loading || !dialog.open) return;
    epoch++;loading=true;frame.inert=true;message("");
    try {await fn();} catch(error) {
      if(!dialog.open) return;
      if(revoked(error)) unavailable();
      message(String(error));
    } finally {frame.inert=false;loading=false;}
  };
  const action:Button=(label,fn,primary=false)=>{
    const b=element("button",label,"delwo-btn"+(primary?" harness-primary":""));
    b.type="button";b.onclick=()=>void run(fn);
    return b;
  };
  const close=element("button","关闭","delwo-btn cb-close");
  close.type="button";
  const leave=()=>{
    const unsaved=taskTitle || criteria || [...pendingCards].some(([id,item])=>id!==binding && (item.title || item.criteria)) || [...drafts.values()].some(d=>d.text || d.answer || d.reason || d.delivery || d.scope || d.question);
    if((!unsaved && ![...parallel.values()].some(p=>p.dirty())) || window.confirm("关闭会丢弃本窗口中还没有发布的草稿，确认关闭吗？")) dialog.close();
  };
  close.onclick=leave;
  dialog.oncancel=e=>{e.preventDefault();leave();};
  const header=element("header","","delwo-head");
  header.append(element("strong","协作看板"),syncStatus,close);
  frame.append(top,nav,main);
  dialog.append(header,frame,feedback);
  document.body.append(dialog);
  dialog.showModal();

  const revoked=(e:unknown)=>/已撤销|项目登记已变化|本地连接已变化/.test(String(e));
  function unavailable() {
    board=undefined;issuance=undefined;
    syncStatus.textContent="连接不可用";
    draw();
  }
  async function refresh(auto=false) {
    const at=epoch;
    if(!binding || page==="connect" || page==="parallel" || page==="objectives") return;
    try {
      const result=await api<{board:Board&{unchanged?:boolean};connection:Connection}>("sync",auto && board?{since:board.revision}:{});
      if(at!==epoch || !dialog.open) return;
      const known=link();
      if(known) Object.assign(known,result.connection);
      if(result.board.unchanged) {syncStatus.textContent=known?.origin?"已连接":"本机";return;}
      if(auto && main.contains(document.activeElement) && document.activeElement?.matches("input,textarea,select")) {
        syncStatus.textContent="有更新 · 刷新查看";
        return;
      }
      board=result.board;
      syncStatus.textContent=known?.origin?"已连接":"本机";
      draw();
    } catch(e) {
      if(at!==epoch || !dialog.open) return;
      if(!auto || revoked(e) || board) {unavailable();message(String(e));}
    }
  }
  function reset(id:string) {
    if(binding) pendingCards.set(binding,{title:taskTitle,criteria,adding});
    binding=id;board=undefined;issuance=undefined;
    const draft=pendingCards.get(binding);
    card="";page=id?"board":"connect";filter="all";activity="all";adding=!!draft?.adding;
    taskTitle=draft?.title || "";criteria=draft?.criteria || "";syncStatus.textContent="";
    if(id) recent.set(project,id);
  }
  async function openProject() {
    data={connections:[],registration:""};reset("");
    if(!project) {draw();return;}
    main.replaceChildren(hint("正在读取本机项目…"));
    try {data=await request<Index>({op:"list"});}
    catch(e) {draw();throw e;}
    reset(data.connections.find(c=>c.binding===recent.get(project))?.binding || data.connections[0]?.binding || "");
    if(binding) await refresh();
    else draw();
  }
  async function connect(args:Record<string,unknown>) {
    const res=await request<Index&{binding:string;board:Board}>({registration:data.registration,...args});
    data={registration:res.registration,connections:res.connections};
    reset(res.binding);board=res.board;
    draw(true);
  }
  async function disconnect() {
    if(!window.confirm("移除本机连接后需要重新邀请。此操作不会撤销远端设备或删除已发布内容。")) return;
    data=await api<Index>("disconnect");
    reset(data.connections[0]?.binding || "");
    if(binding) await refresh(); else draw(true);
  }

function draw(topOfPage=false) {
    if(!dialog.open) return;
    const scroll=topOfPage?0:main.scrollTop;
    top.replaceChildren();nav.replaceChildren();main.replaceChildren();
    if(registering) {registrationPage();return;}
    const projectPick=select("本机项目",Object.fromEntries(projects.map(id=>[id,id])),project);
    projectPick.onchange=()=>void run(()=>{project=projectPick.value;return openProject();});
    top.append(field("本机项目",projectPick));
    if(data.connections.length) {
      const choice=select("当前看板",Object.fromEntries(data.connections.map(c=>[c.binding,
        (c.origin?"已加入 · ":"本机 · ")+c.goal])),binding);
      choice.onchange=()=>void run(async()=>{reset(choice.value);await refresh();});
      top.append(field("当前看板",choice));
    }
    if(data.registration) {
      const tabs:Partial<Record<Page,string>>=data.connections.length?
        {board:"任务看板",parallel:"并行开发",objectives:"工作空间",members:"成员与设备",connect:"新建或加入"}:
        {connect:"新建或加入",parallel:"并行开发",objectives:"工作空间"};
      for(const key of Object.keys(tabs) as Page[]) {
        const b=action(tabs[key]!,async()=>{
          page=key;card="";issuance=undefined;
          if(key==="parallel") {draw(true);await parallel.get(data.registration)!.load();}
          else if(key==="objectives") {draw(true);await objectives.get(data.registration)!.load();}
          else if(key!=="connect") await refresh();else draw(true);
        });
        b.setAttribute("aria-pressed",String(key===page));nav.append(b);
      }
      if(page!=="connect") nav.append(action("刷新",()=>page==="parallel"?parallel.get(data.registration)!.load():
        page==="objectives"?objectives.get(data.registration)!.load():refresh()));
    }
    top.append(action("登记项目",()=>{registering=true;draw(true);}));
    if(!data.registration) {
      main.append(pane("无法读取本机项目",hint("请核对已登记的目录，或选择另一个项目。"),action("重试",openProject)));
      return;
    }
    if(page==="objectives") {
      if(!objectives.has(data.registration)) objectives.set(data.registration,objectivesPanel(project,projects,data.registration,invoke,action,desktop.plan));
      main.append(objectives.get(data.registration)!.root);
    } else if(page==="parallel") {
      const registration=data.registration;
      if(!parallel.has(registration)) parallel.set(registration,parallelPanel({project,registration,action,invoke,message,
        plan:desktop.plan,cards:()=>data.registration===registration?board?.cards||[]:[]}));
      main.append(parallel.get(registration)!.root);
    }
    else if(page==="connect") connectionPage();
    else if(!board) {
      main.append(pane("看板暂时不可用",hint("请核对服务和设备权限。连接恢复后刷新即可继续。"),
        action("重新连接",()=>refresh(),true)));
      if(link()?.origin) main.append(action("移除本机连接",disconnect));
    } else if(page==="members") members(board,link()!);
    else if(card) {
      const found=board.cards.find(c=>c.id===card);
      if(found) {
        const key=binding+"/"+card;
        if(!drafts.has(key)) drafts.set(key,newTaskDraft());
        const ui:TaskUI={board,draw,api,action,invoke,write,message,back:()=>{card="";draw(true);}};
        main.append(taskDetail(ui,found,drafts.get(key)!));
      } else {card="";kanban(board);}
    } else kanban(board);
    main.scrollTop=scroll;
  }

  function registrationPage() {
    const id=entry("例如 bridge-demo",64);
    const root=entry("选择你自己的项目目录",4096);
    root.readOnly=true;
    const pick=action("选择目录",async()=>{
      const folder=await desktop.pick();
      if(folder) root.value=folder;
    });
    const register=action("仅在本机登记",async()=>{
      const project_id=textRequired(id.value,"请填写本机项目标识。");
      if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(project_id) || project_id.includes(".."))
        throw Error("标识应以字母或数字开头，可含点、短横线和下划线，不能包含连续两点。");
      const folder=textRequired(root.value,"请先选择本机项目目录。");
      await invoke("app_project_relay",{project_id,collaboration:{op:"register",root:folder}});
      projects.push(project_id);
      project=project_id;registering=false;
      desktop.registered();
      await openProject();
    },true);
    const box=pane("登记本机项目",hint("每位成员选择自己电脑上的项目目录。标识只在本机使用，可以和同事不同。"),
      field("本机项目标识",id),field("项目目录",root),pick,
      hint("登记只读项目，不向网页调用方授权。不会上传目录、代码或历史对话。请将项目和 Bridge 数据目录分开。"),register);
    if(projects.length) box.append(action("取消",()=>{registering=false;draw();}));
    main.append(box);
  }

  function connectionPage() {
    const name=entry("例如 小林"),device=entry("例如 工作站"),goal=entry("例如 对齐两个入口的模型列表",220);
    const add=action("创建本机看板",()=>connect({op:"create",goal:textRequired(goal.value,"请填写共同目标。"),
      name:textRequired(name.value,"请填写显示名。"),device:textRequired(device.value,"请给这台设备取名。")}),true);
    const start=pane("从自己的任务开始",hint("看板保存在本机。以后可以邀请同事，或在另一台电脑上继续。"),
      field("共同目标",goal),field("我的显示名",name),field("设备名",device),add);
    const origin=entry("https:// 或 http://127.0.0.1:8796",500),code=entry("粘贴一次性邀请码",160,"","password");
    const otherName=entry("团队里的显示名"),otherDevice=entry("例如 笔记本");
    const user=field("我的显示名",otherName),note=hint("请核对服务地址。只使用来自可信成员的邀请。");
    code.oninput=()=>{
      const pair=code.value.trim().startsWith("bridge1.device.");
      user.hidden=pair;
      note.textContent=pair?"正在配对本人设备，将沿用原成员的身份和权限。":"新成员会得到独立身份。请核对服务地址。";
    };
    const join=action("连接已有看板",()=>{
      const pair=code.value.trim().startsWith("bridge1.device.");
      return connect({op:"join",origin:textRequired(origin.value,"请输入协作服务地址。"),
        code:textRequired(code.value,"请输入邀请码。"),name:pair?undefined:textRequired(otherName.value,"请填写显示名。"),
        device:textRequired(otherDevice.value,"请给这台设备取名。")});
    });
    const joinForm=pane("使用邀请连接",hint("新成员和本人的其他设备都从这里加入。项目名和目录可以不同。"),
      field("服务地址",origin),field("邀请码",code),user,field("设备名",otherDevice),note,join);
    const columns=element("div","","cb-columns");columns.append(start,joinForm);
    main.append(columns);
  }

  function kanban(b:Board) {
    const participants=b.members.filter(m=>!m.removed);
    const summary=element("div","","cb-summary");
    summary.append(element("h2",b.goal),hint(labelOf(b,b.me)+"　·　"+participants.length+" 位成员　·　已完成 "+
      b.cards.filter(c=>c.status==="done").length+" / "+b.cards.length));
    const toggle=action(adding?"收起新任务":"＋ 新任务",()=>{
      adding=!adding;draw(true);
      if(adding) requestAnimationFrame(()=>main.querySelector<HTMLInputElement>("[data-task-title]")?.focus());
    },true);
    const choose=select("筛选任务",{all:"全部任务",mine:"我参与的",pending:"待回应"},filter);
    choose.onchange=()=>void run(()=>{filter=choose.value;draw();});
    main.append(summary);
    if(b.cards.length) main.append(row(toggle,choose));
    if(adding || !b.cards.length) {
      const title=entry("例如 验证 Studio 选择器",100,taskTitle),detail=editor("验收条件、分工、分支约定等",2,criteria);
      title.dataset.taskTitle="";
      title.oninput=()=>taskTitle=title.value;detail.oninput=()=>criteria=detail.value;
      const create=action("添加到待认领",async()=>{
        await write({op:"card",title:textRequired(title.value,"请输入任务标题。"),criteria:detail.value.trim() || undefined});
        adding=false;taskTitle="";criteria="";filter="all";draw(true);
      },true);
      main.append(pane(b.cards.length?"新任务":"添加第一个任务",field("任务标题",title),field("验收要求",detail),create));
    }
    const lanes=element("div","","cb-lanes");
    for(const state of Object.keys(statuses) as (keyof typeof statuses)[]) {
      const column=element("section","","cb-lane");column.dataset.state=state;
      let count=0;
      for(const c of b.cards.filter(c=>c.status===state).sort((x,y)=>y.at.localeCompare(x.at))) {
        const posts=b.posts.filter(p=>p.card===c.id),pending=unanswered(posts).length;
        if(filter==="mine" && !participates(c,b.me) || filter==="pending" && !pending) continue;
        const tile=action("",()=>{card=c.id;draw(true);});
        tile.className="cb-card";
        const who=labelOf(b,c.assignee)+(c.contributors.length?" · 另有 "+c.contributors.length+" 人协作":"");
        tile.append(element("strong",c.title),element("span",who,"cb-muted"));
        const meta=row(element("span",posts.length+" 条讨论","cb-muted"));
        if(pending) meta.append(tag(pending+" 待回应","review"));
        tile.append(meta);
        column.append(tile);count++;
      }
      column.prepend(row(element("strong",statuses[state]),element("span",String(count),"cb-count")));
      if(!count) column.append(hint("暂无任务"));
      lanes.append(column);
    }
    main.append(lanes);
    if(!b.posts.length) return;
    const tabs=row();
    const section=pane("",tabs);
    section.classList.add("cb-activity");
    for(const [value,title] of Object.entries({all:"最近讨论",people:"各人理解",pending:"待回应",decisions:"决定"})) {
      const tab=action(title,()=>{activity=value;draw();});
      tab.setAttribute("aria-pressed",String(value===activity));
      tabs.append(tab);
    }
    const timeline=(activity==="pending"?unanswered(b.posts):b.posts).slice().reverse();
    const seen=new Set<string>();
    for(const p of timeline) {
      if(activity==="decisions" && p.kind!=="decision") continue;
      if(activity==="people" && (p.kind!=="understanding" || seen.has(p.author))) continue;
      seen.add(p.author);
      const task=b.cards.find(c=>c.id===p.card);
      if(!task) continue;
      const open=action("",()=>{
        card=task.id;
        const key=binding+"/"+card;
        const d=drafts.get(key) || newTaskDraft();
        d.filter=activity;drafts.set(key,d);
        draw(true);
        requestAnimationFrame(()=>main.querySelector('[data-post-id="'+p.id+'"]')?.scrollIntoView({block:"nearest"}));
      });
      open.className="cb-activity-item";
      open.append(element("strong",labelOf(b,p.author)),
        tag(postLabel(p),p.kind),
        element("span",p.text,"cb-excerpt"),element("span",task.title,"cb-context"),
        hint((p.source==="human"?"":sources[p.source]+" · ")+when(p.at)));
      section.append(open);
      if(activity!=="people" && section.childElementCount>6) break;
    }
    if(section.childElementCount===1) section.append(hint("暂无相关意见。"));
    if(activity==="people") {
      const waiting=participants.filter(m=>!seen.has(m.id));
      if(waiting.length) section.append(hint("尚未发表理解　"+waiting.map(m=>m.name).join("、")));
    }
    main.append(section);
  }

function members(b:Board,connection:Connection) {
    const owner=b.me===b.owner;
    const host=!connection.origin;
    const sharing=pane("连接方式");
    if(host) {
      const port=entry("端口",5,String(connection.port || 8796),"number");
      port.min="1024";port.max="65535";
      const start=action("开启本机连接",async()=>{
        data=await api<Index>("start",{port:Number(port.value)});draw();
      });
      const stop=action("停止本机连接",async()=>{
        data=await api<Index>("stop");draw();
      });
      sharing.append(hint("同一台电脑上的其他系统用户，或通过私有隧道连接的设备，可使用本机服务。关闭看板窗口后仍可连接，退出 Bridge 会停止。"));
      if(connection.port) sharing.append(row(element("code","http://127.0.0.1:"+connection.port),stop));
      else sharing.append(field("本机端口",port),start);
      const help=group("跨电脑共享");
      const command="npm.cmd run collaboration -- --room "+b.room+
        ' --host 0.0.0.0 --port 8796 --cert "证书链.pem" --key "私钥.pem"';
      help.append(hint("在本机 Bridge 仓库目录运行，替换证书路径，按需加 --data-dir 指定桌面数据目录。与上方同端口的服务只能运行一个。"),
        element("pre",command),action("复制启动命令",()=>copyText(command,message)),
        hint("把证书对应的 HTTPS 地址和邀请码分别交给对方。也可以将上方本机端口交给可信 HTTPS 代理或 SSH 隧道。"));
      sharing.append(help);
    } else sharing.append(element("code",connection.origin),hint("此项目通过独立设备连接。使用的模型和项目目录由你自己的 Bridge 管理。"),
      action("移除本机连接",disconnect));

    const invite=pane("邀请与配对",hint("邀请码有效期 30 分钟，只能使用一次。请通过可信渠道传递。"));
    const create=async(kind:"member"|"device")=>{
      if(kind==="device" && !window.confirm("此码会授予你当前的身份和权限。只用于自己的另一台设备，继续吗？")) return;
      const result=await api<Result>("invite",{kind});
      board=result.board;issuance=result.invitation;draw();
    };
    if(owner) invite.append(action("邀请新成员",()=>create("member"),true));
    invite.append(action("配对我的另一台设备",()=>create("device")),
      hint("配对码只给自己使用。其他人应使用由看板负责人签发的成员邀请。"));
    const grant=b.invites.find(i=>i.id===issuance?.id && i.until>Date.now());
    if(issuance && grant) {
      const code=editor("",3,issuance.code);code.readOnly=true;
      invite.append(field(grant.kind==="device"?"本人配对码":"新成员邀请码",code),
        action("复制一次性码",()=>copyText(code.value,message)),hint("只在此处显示，请同时告知服务地址。"));
    }
    for(const grant of b.invites.filter(i=>i.until>Date.now())) {
      invite.append(row(hint((grant.kind==="device"?"设备配对":"新成员")+" · "+labelOf(b,grant.by)+" · "+when(grant.until)+" 过期"),
        action("取消邀请",async()=>{
          await write({op:"cancel",invite:grant.id});draw();
        })));
    }
    const columns=element("div","","cb-columns");
    columns.append(sharing,invite);
    const people=pane("看板成员",hint("显示名和设备名由成员填写。每个人在自己的设备上调用 Agent，共享的内容仅限主动发布的材料。"));
    for(const person of b.members) {
      const member=element("div","","cb-person");
      const summary=row(element("strong",labelOf(b,person.id)));
      if(person.id===b.owner) summary.append(tag("负责人","working"));
      if(owner && !person.removed && b.owner!==person.id) summary.append(action("移除成员",async()=>{
        if(!window.confirm("移除「"+person.name+"」的所有设备并释放未完成任务？已发布意见将保留。")) return;
        await write({op:"remove",member:person.id});draw();
      }));
      member.append(summary);
      const devices=b.devices.filter(d=>d.member===person.id);
      for(const d of devices) {
        const item=row(hint(d.name+(d.id===b.device?" · 当前设备":"")+(b.hostDevice===d.id?" · 托管机":"")));
        if(d.id!==b.device && b.hostDevice!==d.id) item.append(action("撤销设备",async()=>{
          if(!window.confirm("撤销「"+d.name+"」的访问权限？撤销最后一台设备会移除该成员并释放未完成任务。")) return;
          await write({op:"revoke",device:d.id});draw();
        }));
        member.append(item);
      }
      people.append(member);
    }
    main.append(columns,people);
  }

  const timer=window.setInterval(async()=>{
    if(polling || loading || !dialog.open || document.hidden || registering || page==="connect") return;
    polling=true;
    try {
      if(page==="parallel") await parallel.get(data.registration)?.tick();
      else if(board) await refresh(true);
    } catch(error) {if(page==="parallel") message(String(error));}
    finally {polling=false;}
  },5000);
  dialog.onclose=()=>{epoch++;window.clearInterval(timer);drafts.clear();parallel.clear();dialog.remove();};
  void run(openProject);
}
