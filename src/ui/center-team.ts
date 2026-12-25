type Role="observer"|"executor"|"reviewer"|"admin";
type Stage="waiting"|"working"|"review"|"blocked"|"done";
type Device={device:string;member:string;name:string};
type Row={id:string;revision:number;title:string;text:string;stage:Stage;role:Role;at:number;
  grants?:{device:string;member:string;role:Role}[]};
type Board={binding:string;reg:string;name:string;goal:string};
type Packet={admin:boolean;rows:Row[];choices:Device[]};
type Call=<T>(payload:Record<string,unknown>)=>Promise<T>;
const stages={waiting:"待推进",working:"处理中",review:"待审核",blocked:"需返工",done:"已验收"};
const roles={observer:"观察者",executor:"执行者",reviewer:"审核者",admin:"管理员"};
const el=<K extends keyof HTMLElementTagNameMap>(tag:K,label="",cls="")=>{
  const e=document.createElement(tag);
  e.textContent=label;e.className=cls;return e;
};
export function showTeam(root:HTMLElement,call:Call) {
  const box=el("dialog","","pc-associate pc-team"),bar=el("div","","pc-heading"),
    pick=el("select"),body=el("div"),note=el("p","","pc-warn"),filter=el("select");
  box.setAttribute("aria-label","团队项目中心");
  pick.setAttribute("aria-label","协作看板");
  filter.setAttribute("aria-label","团队范围");
  filter.add(new Option("团队可见","all"));filter.add(new Option("我的待办","mine"));
  let links:Board[]=[],generation=0,busy=false,last="",data:Packet|undefined;
  const button=(title:string,fn:()=>unknown)=>{
    const b=el("button",title);b.type="button";b.onclick=()=>{void fn();};return b;
  };
  const reset=()=>{last="";data=undefined;body.replaceChildren();};
  async function load(action:Record<string,unknown>={op:"list"},periodic=false) {
    const link=links[pick.selectedIndex-1];
    if(!link||!box.open||busy)return;
    const rev=++generation,writing=action.op!=="list";
    if(writing) {
      if(!window.confirm("确认将所选操作提交到当前看板的团队项目中心？成员只会看到已授权的共享摘要。"))return;
      action.request=crypto.randomUUID();
      busy=true;body.inert=true;pick.disabled=true;
    }
    try {
      const result=await call<Packet>({op:"team",binding:link.binding,reg:link.reg,action});
      if(!box.open||rev!==generation)return;
      const next=JSON.stringify(result);
      note.textContent="";
      if(periodic&&last===next)return;
      last=next;data=result;render();
    } catch {
      if(rev!==generation)return;
      reset();
      note.textContent=writing?"操作未获确认，请先刷新并核对已有记录。":"服务离线或权限已变化，已隐藏团队数据。";
    } finally {if(writing){busy=false;body.inert=false;pick.disabled=false;}}
  }
  const due=(r:Row)=>r.stage!=="done"&&(r.role==="admin"||r.role==="reviewer"&&r.stage==="review"||
    r.role==="executor"&&r.stage!=="review");
  function render() {
    if(!data)return;
    body.replaceChildren();
    const rows=data.rows.filter(r=>filter.value!=="mine"||due(r));
    body.append(el("h2",(filter.value==="mine"?"我的待办":"团队可见")+" · "+rows.length+" 个项目 · "+
      rows.filter(due).length+" 待处理 · "+rows.filter(r=>r.stage==="done").length+" 已验收"));
    for(const r of rows) {
      const section=el("section"),controls=el("div","","pc-heading"),ref={id:r.id,revision:r.revision};
      section.append(el("h2",r.title+" · "+stages[r.stage]),el("small",roles[r.role]+" · 修订 "+r.revision+" · "+new Date(r.at).toLocaleString()),
        el("p",r.text));
      const input=el("textarea");input.maxLength=600;input.placeholder="公开的进展、验收依据或返工理由";
      const advance=(stage:Stage)=>controls.append(button(stages[stage],()=>load({op:"progress",...ref,stage,text:input.value})));
      if(r.role==="admin"||r.role==="executor"&&!["review","done"].includes(r.stage)) {
        advance("working");advance("review");
      }
      if((r.role==="admin"||r.role==="reviewer")&&r.stage==="review"){advance("done");advance("blocked");}
      if(controls.childElementCount)section.append(input,controls);
      if(data.admin) {
        const user=el("select"),role=el("select"),permissions=el("div","","pc-heading");
        user.setAttribute("aria-label","授权设备");role.setAttribute("aria-label","项目权限");
        for(const d of data.choices)user.add(new Option(d.name+" · "+d.device.slice(0,6),d.device));
        role.add(new Option("撤销访问",""));for(const [v,l] of Object.entries(roles))role.add(new Option(l,v));
        user.onchange=()=>{role.value=r.grants?.find(g=>g.device===user.value)?.role||"";};
        user.dispatchEvent(new Event("change"));
        if(data.choices.length)permissions.append(user,role,button("保存权限",()=>{
          const d=data!.choices.find(d=>d.device===user.value)!;
          return load({op:"grant",...ref,device:d.device,member:d.member,role:role.value||null});
        }));
        permissions.append(button("撤回发布",()=>load({op:"withdraw",...ref})));
        section.append(permissions);
      }
      body.append(section);
    }
    if(data.admin&&filter.value==="all") {
      const title=el("input"),text=el("textarea");
      title.placeholder="共享项目名";title.maxLength=80;
      text.placeholder="仅填写同意共享的任务、结论和下一步";text.maxLength=600;
      body.append(el("h2","发布项目摘要"),title,text,
        button("确认发布",()=>load({op:"publish",id:crypto.randomUUID(),title:title.value,text:text.value})));
    }
  }
  pick.add(new Option("选择已连接的看板",""));
  pick.onchange=()=>{generation++;reset();note.textContent="";void load();};
  filter.onchange=render;
  bar.append(el("h2","团队项目"),filter,button("刷新团队",()=>load()),button("返回个人项目",()=>box.close()));
  box.append(bar,pick,note,body);
  box.onkeydown=e=>e.stopPropagation();
  root.append(box);box.showModal();
  const visibility=()=>{if(document.hidden)box.close();};
  document.addEventListener("visibilitychange",visibility);
  box.onclose=()=>{generation++;reset();document.removeEventListener("visibilitychange",visibility);box.remove();};
  void call<Board[]>({op:"boards"}).then(list=>{
    if(!box.open)return;
    links=list;
    for(const l of list)pick.add(new Option(l.name+" · "+l.goal,l.binding));
    if(!list.length)note.textContent="请先在工作台的协作看板创建或加入看板。";
  }).catch(()=>{note.textContent="无法读取本机看板登记。";});
  return ()=>box.open&&!document.hidden?load({op:"list"},true):undefined;
}
