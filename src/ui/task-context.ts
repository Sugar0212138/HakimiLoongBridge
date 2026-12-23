import { harnessControls } from "./harness.js";
import { stageGuide,workflowPicker,type Workflow } from "./task-workflows.js";

type Target="agy"|"gemini"|"codex";
type Purpose="writing"|"research";
type Session={profile?:string;url?:string};
type Preview={ticket:string;bytes:number;prompt:string;remaining:number;omitted:string[]};
type Suggestions={
  skills:{id:string;title:string;reason:string;requires:string[];bytes:number;version:string;
    external?:boolean;section?:string;excerpt?:boolean}[];
  notes:{id:string;title:string;reason:string;source:string;revision:number;evidence?:string}[];
};
export type ContextDelivery=(project:string,target:Target,packet:Preview,binding?:Session|null)=>Promise<void>;
type Task={id:string;revision:number;goal:string;constraints:string;decisions:string;next:string;workflowStage?:string;
  purpose:Purpose;targets:Target[];jobs:string[];notes:string[];
  bindings:{session:string;target:Target}[];pending?:{request:string;target:Target};
  receipts:{id:string;status:string;check?:string;evidence?:string}[]};
type Preference={text:string;revision:number;targets:Target[]};
type State={registration:string;tasks:Task[];jobs:{id:string;title:string;status:string}[];
  notes:{id:string;title:string}[];callers:string[];
  preferences:Record<"user"|"project",Partial<Record<Purpose,Preference>>>};
const {element,field,box,area,hint,notice,button,group}=harnessControls;
const names={agy:"AGY",gemini:"Gemini 网页",codex:"Codex"};
type Invoke=<T>(name:string,args:Record<string,unknown>)=>Promise<T>;
function pick(pairs:string[][]) {
  const select=element("select","","select select-compact");
  for (const [value,label] of pairs) select.add(new Option(label,value));
  return select;
}
function permissions(initial:Target[]=[]){
  const row=element("div","","row row-wrap");
  const controls=(Object.keys(names) as Target[]).map(id=>{
    const toggle=box(names[id],initial.includes(id));row.append(toggle.row);
    return {id,toggle};
  });
  return {row,read:()=>controls.filter(c=>c.toggle.input.checked).map(c=>c.id)};
}

function showSuggestions(host:HTMLElement,{skills,notes}:Suggestions) {
  host.replaceChildren();
  const skillRows=skills.map(item=>({...item,toggle:box(item.external?"外部 · "+item.title+"（"+item.id+"）":item.title,!item.external)}));
  const noteRows=notes.map(item=>({...item,toggle:box(item.title,false)}));
  if (!skills.length && !notes.length) host.append(hint("未找到相关的已启用 Skill 或有效项目资料，可直接预览。"));
  if (skills.length) host.append(hint("本轮推荐的 Skill · 可取消勾选。选择专项时会带上必要依赖。"));
  for (const item of skillRows) {
    const dependencies=skillRows.filter(g=>item.requires.includes(g.id));
    item.toggle.input.onchange=()=>{
      if (item.toggle.input.checked) {
        for (const dep of dependencies) dep.toggle.input.checked=true;
      } else {
        for (const g of skillRows) if (g.requires.includes(item.id)) g.toggle.input.checked=false;
      }
    };
    host.append(item.toggle.row,hint(item.reason+(item.section?" · "+(item.excerpt?"章节摘录 ":"章节 ")+item.section:"")+
      " · "+item.bytes+" 字节 · v"+item.version+
      (dependencies.length?" · 依赖 "+dependencies.map(g=>g.title).join("、"):"")));
  }
  if (notes.length) host.append(hint("额外项目资料 · 只附带你勾选的记录，仅本轮有效。"));
  for (const item of noteRows) host.append(item.toggle.row,hint(item.reason+" · 出处 "+item.source+
    (item.evidence?" · 证据 "+item.evidence:"")+" · 修订 "+item.revision));
  return ()=>({
    skills:skillRows.filter(g=>g.toggle.input.checked).map(({id,version})=>({id,version})),
    notes:noteRows.filter(n=>n.toggle.input.checked).map(({id,revision})=>({id,revision})),
  });
}

export async function showTaskContext(project:string,gemini:boolean,binding:Session|null|undefined,
  invoke:Invoke,deliver:ContextDelivery) {
  if (document.getElementById("bridge-harness")) return;
  const api=<T>(context:Record<string,unknown>)=>invoke<T>("app_project_relay",{project_id:project,context});
  let state=await api<State>({op:"list"});
  if (document.getElementById("bridge-harness")) return;
  const dialog=element("dialog","","delwo-dialog harness");
  dialog.id="bridge-harness";dialog.setAttribute("aria-label","任务上下文");
  const head=element("div","","delwo-head"),body=element("div","","delwo-body"),feedback=notice();
  head.append(element("strong","任务上下文 · "+project),button("关闭",feedback,()=>dialog.close()));
  dialog.append(head,body,feedback);dialog.onclose=()=>dialog.remove();
  const address={registration:state.registration};
  const workflows=<T>(request:Record<string,unknown>)=>api<T>({...request,...address});
  const drafts=new Map<string,string>();
  let version=0;
  const reload=async(id="")=>{
    const next=await api<State>({op:"list"});
    if (next.registration!==address.registration) throw Error("项目已重新登记，请关闭后重开");
    state=next;await render(id);
  };
  async function render(id="") {
    const current=++version;
    const task=state.tasks.find(t=>t.id===id);
    const picker=pick([["","独立会话 · 不附加上下文"],["new","＋ 新建任务"],
      ...state.tasks.map(t=>[t.id,"继续 · "+t.goal.slice(0,50)])]);
    picker.value=id;
    picker.onchange=()=>{feedback.textContent="";render(picker.value);};
    body.replaceChildren(field("选择工作",picker));
    if (!id) {
      body.append(hint("关闭后使用原输入框即可。只有在这里预览并发送，才会附加任务资料并消耗临时轮数。"));
      return;
    }
    let workflow:Workflow|undefined;
    if (task?.workflowStage) {
      try {
        workflow=await workflows<Workflow>({op:"workflow_detail",id:task.workflowStage.split("/")[0]});
      } catch (e) {
        if (current===version) feedback.textContent=String(e);
      }
      if (current!==version) return;
    }
    const stage=workflow && workflow.purpose===task?.purpose ? workflow.stages.find(s=>s.key===task.workflowStage) : undefined;
    const editor=group(task?"查看或修改任务与授权":"填写任务与授权",!task);
    const goal=area(task?.goal,2),constraints=area(task?.constraints,2),decisions=area(task?.decisions,2),next=area(task?.next,2);
    const purpose=pick([["research","研究与开发"],["writing","论文写作"]]);
    purpose.value=task?.purpose||"research";
    let dirty=false,invalidate:(()=>void)|undefined;
    const editing=()=>{dirty=true;invalidate?.();};
    const guide=workflowPicker(workflows,feedback,purpose,workflow,task?.workflowStage,editing);
    const targets=permissions(task?.targets);
    editor.append(field("目标",goal),field("用途",purpose),guide.editor,field("必要约束",constraints),field("已做决定",decisions),
      field("下一步",next),hint("允许在预览确认后向以下接收方发送资料。网页接手还需要网页授权。"),targets.row);
    const checks=(label:string,items:{id:string;title:string}[],ids:string[]=[])=>{
      const details=group(label+" · "+ids.length);
      const selected=new Set(ids);
      for (const item of items) {
        const c=box(item.title,selected.has(item.id));
        c.input.onchange=()=>{if(c.input.checked)selected.add(item.id);else selected.delete(item.id);};
        details.append(c.row);
      }
      for(const key of ids) if(!items.some(i=>i.id===key)){
        const c=box("需核对 · "+key,true);
        c.input.onchange=()=>{if(c.input.checked)selected.add(key);else selected.delete(key);};
        details.append(c.row);
      }
      if(!items.length && !ids.length) details.append(hint("暂无可关联项"));
      editor.append(details);
      return ()=>Array.from(selected);
    };
    const jobs=checks("关联原执行",state.jobs.map(j=>({id:j.id,title:j.id+" · "+j.status+" · "+(j.title||"")})),task?.jobs);
    const notes=checks("选择已确认且有效的项目记忆",state.notes,task?.notes);
    editor.oninput=editing;
    editor.append(button("保存任务",feedback,async()=>{
      const saved=await api<Task>({op:"save",...address,id:task?.id,expected:task?.revision||0,
        fields:{goal:goal.value,purpose:purpose.value,workflowStage:guide.read(),constraints:constraints.value,decisions:decisions.value,
          next:next.value,targets:targets.read(),jobs:jobs(),notes:notes()}});
      if (current===version) {
        await reload(saved.id);
        feedback.textContent="任务已保存";
      }
    },true));
    body.append(editor);
    if (!task) return;
    body.append(hint("修订 "+task.revision+" · 已关联 "+task.bindings.length+" 段对话"),
      button("刷新原任务",feedback,()=>reload(id)));
    for(const r of task.receipts) body.append(hint(r.id+" · "+r.status+(r.check?" · 最近检查 "+r.check+" · "+(r.evidence||"暂无证据"):"")));
    if(task.pending) {
      body.append(hint("上次发送待核对 · "+task.pending.request+"。先查看原对话及任务回执，切勿重发。"),
        button("已核对，关闭本次待确认记录",feedback,async()=>{
          if(!window.confirm("请先核对原对话，若已产生工单请手动关联。关闭会清除本轮临时要求，不会重发或终止任何任务。"))return;
          await api({op:"review",...address,task:id,request:task.pending!.request});await reload(id);
        }));
      return;
    }
    const prefs=group(task.purpose==="research"?"研究与开发偏好":"论文写作偏好");
    for(const owner of ["project","user"] as const) {
      const entry=state.preferences[owner][task.purpose];
      const value=area(entry?.text,2);
      const allowed=permissions(entry?.targets);
      const label=owner==="user"?"跨项目长期偏好":"本项目偏好";
      prefs.append(field(label+" · 留空保存可撤销",value),allowed.row,button("保存"+label,feedback,async()=>{
        if (dirty) throw Error("请先保存任务修改");
        const saved=await api<Preference>({op:"preference",...address,purpose:task.purpose,expected:entry?.revision||0,
          text:value.value,scope:owner,targets:allowed.read()});
        if (current!==version) return;
        state.preferences[owner][task.purpose]=saved;
        await render(id);
        feedback.textContent=label+(saved.text?"已保存":"已撤销");
      }));
    }
    body.append(prefs);
    const send=group("本轮上下文",true);
    const dest=pick([[gemini?"gemini":"agy",gemini?"Gemini · 当前网页对话":"AGY · 只读接手"],["codex","Codex · 新建只读执行"]]);
    const caller=pick([["","选择已授权网页调用方"],...state.callers.map(c=>[c,c])]);
    const threads=pick([...task.bindings.filter(b=>b.target==="agy").reverse().map(b=>[b.session,"续接 "+b.session]),["","新建 AGY 对话"]]);
    const webRow=field("网页接收方",caller),agyRow=field("接手对话",threads);
    const limit=area("",2),rounds=pick(Array.from({length:20},(_,i)=>[String(i+1),(i+1)+" 轮"]));
    const draftKey=id+"|"+(task.workflowStage || "");
    const defaultPrompt="请核对当前进展和未决事项，说明下一步。";
    const prompt=area(drafts.get(draftKey)??defaultPrompt);
    prompt.oninput=()=>{drafts.set(draftKey,prompt.value);};
    const omit=box("本次排除可选记忆"),noPref=box("本次排除长期偏好");
    const view=element("div"),choices=element("div");
    let readChoices:ReturnType<typeof showSuggestions>|undefined;
    let generation=0;
    const clearSelection=()=>{
      generation++;view.replaceChildren();readChoices=undefined;choices.replaceChildren();
    };
    invalidate=()=>{clearSelection();send.hidden=true;feedback.textContent="请先保存任务修改，再预览本轮内容。";};
    send.oninput=event=>{
      if (!choices.contains(event.target as Node)) clearSelection();
      else {generation++;view.replaceChildren();}
    };
    const sync=()=>{
      webRow.hidden=dest.value!=="gemini";agyRow.hidden=dest.value!=="agy";
      rounds.disabled=dest.value==="codex";
      if (rounds.disabled) rounds.value="1";
    };
    dest.onchange=sync;sync();
    async function receiver(){
      const target=dest.value as Target;
      let session="";
      if (target==="gemini"){
        if(!binding?.url || !binding.profile)throw Error("请先选择 Gemini 对话");
        const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify([binding.profile,binding.url])));
        session=Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("");
      } else if(target==="agy") session=threads.value;
      return {...address,target,task:id,session};
    }
    const ephemeral=group("临时要求 · 仅当前上下文对话");
    ephemeral.append(hint("按本面板确认发送的轮次计算，后台重启清除。单次 Codex 执行仅本轮生效。"),
      field("要求 · 留空应用可清除",limit),field("有效期",rounds),button("应用临时要求",feedback,async()=>{
        const recipient=await receiver();
        const {remaining}=await api<{remaining:number}>({op:"temporary",...recipient,
          text:limit.value,rounds:recipient.target==="codex"?1:Number(rounds.value)});
        generation++;view.replaceChildren();feedback.textContent="剩余 "+remaining+" 轮";
      }));
    send.append(field("发送到",dest),webRow,agyRow,ephemeral);
    if (workflow && stage) {
      send.append(stageGuide(workflow,stage),button("填入本阶段要求",feedback,()=>{
        if (dirty) throw Error("请先保存任务修改");
        if (prompt.value===stage.prompt) return;
        if (prompt.value.trim() && prompt.value!==defaultPrompt && !window.confirm("用本阶段问题替换当前草稿？")) return;
        prompt.value=stage.prompt;
        drafts.set(draftKey,prompt.value);
        clearSelection();
      }));
    }
    send.append(field("本轮要求",prompt),omit.row,noPref.row,
      hint("可按本轮要求在本机筛选，不调用模型。启用专项请到「任务与授权 → 网页授权与独立检查 → 项目 Skill 注册表」。"),
      button("推荐 Skill 与资料",feedback,async()=>{
        if(dirty) throw Error("请先保存任务修改");
        const seq=++generation;
        readChoices=undefined;choices.replaceChildren();view.replaceChildren();
        const recipient=await receiver();
        const result=await api<Suggestions>({op:"recommend",...recipient,caller:caller.value||undefined,
          prompt:prompt.value,omitNotes:omit.input.checked});
        if(version!==current||seq!==generation||!dialog.open)return;
        readChoices=showSuggestions(choices,result);
      }),choices,
      button("预览本轮内容",feedback,async()=>{
        if(dirty)throw Error("请先保存任务修改");
        const seq=++generation;
        view.replaceChildren();
        const recipient=await receiver();
        const packet=await api<Preview>({op:"preview",...recipient,caller:caller.value||undefined,prompt:prompt.value,
          omitNotes:omit.input.checked,omitPreferences:noPref.input.checked,selection:readChoices?.()});
        if(version!==current||seq!==generation||!dialog.open)return;
        view.append(hint(names[recipient.target]+" · 附加 "+packet.bytes+" 字节 · 临时要求剩余 "+packet.remaining+
          " 轮"+(packet.omitted.length?" · 未纳入 "+packet.omitted.join("、"):"")+
          (recipient.target==="codex"?" · 派发时另附标准只读工单编号和目标":"")),element("pre",packet.prompt),
          button(recipient.target==="codex"?"确认新建只读执行":"确认发送并接手",feedback,async()=>{
            if(dirty || seq!==generation || version!==current)throw Error("内容已变化，请重新预览");
            generation++;view.replaceChildren();
            await deliver(project,recipient.target,packet,binding);
            dialog.close();
          },true));
      }),view);
    body.append(send);
  }
  void render();
  document.body.append(dialog);
  dialog.showModal();
}
