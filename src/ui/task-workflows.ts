import { harnessControls } from "./harness.js";

type Summary={id:string;title:string;category:string;outcome:string;purpose:"research"|"writing"};
type Stage={key:string;phase:string;title:string;pass:string;retry:string;prompt:string};
export type Workflow=Summary & {stages:Stage[]};
type Results={entries:Summary[];categories:string[];total:number;pages:number};
type Request=<T>(request:Record<string,unknown>)=>Promise<T>;
const {element,field,group,hint,button}=harnessControls;

export function stageGuide(flow:Workflow,stage:Stage) {
  const card=element("div");
  card.append(element("strong",[flow.title,stage.phase,stage.title].join(" · ")),hint("完成条件　"+stage.pass),hint("未通过时　"+stage.retry));
  return card;
}

// Separate browsing from editing. Only an explicit selection changes the
// pending stage, and the normal task save is still required to persist it.
export function workflowPicker(request:Request,feedback:HTMLElement,purpose:HTMLSelectElement,
    initial:Workflow|undefined,key:string|undefined,changed:()=>void) {
  const editor=element("div"),current=element("div");
  const library=group("工作流库 · 按交付物或关键词查找");
  const query=element("input","","input");
  query.placeholder="如 CUDA、论文、消融";
  query.maxLength=120;
  const category=element("select","","select select-compact");
  category.add(new Option("全部类别",""));
  const results=element("div");
  let originalPurpose=purpose.value;
  let selected:string|null|undefined=key;
  let sequence=0,loaded=false;
  let loadingChoice=0;

  function clear() {
    sequence++;
    selected=null;
    purpose.disabled=false;
    purpose.value=originalPurpose;
    current.replaceChildren();
    changed();
  }

  function select(flow:Workflow,stage:Stage) {
    if (!purpose.disabled) originalPurpose=purpose.value;
    selected=stage.key;
    purpose.value=flow.purpose;
    purpose.disabled=true;
    const phase=element("select","","select select-compact");
    [...new Set(flow.stages.map(s=>s.phase))].forEach((name,i)=>phase.add(new Option((i+1)+" · "+name,name)));
    const steps=element("div");
    const guide=element("div");
    function showStep(value:Stage) {
      selected=value.key;
      guide.replaceChildren(stageGuide(flow,value));
    }
    function showPhase(name:string) {
      const groupSteps=flow.stages.filter(s=>s.phase===name);
      const activeStep=groupSteps.find(s=>s.key===selected) || groupSteps[0];
      const choice=element("select","","select select-compact");
      for (const s of groupSteps) choice.add(new Option(s.title,s.key));
      choice.value=activeStep.key;
      choice.onchange=()=>{
        showStep(groupSteps.find(s=>s.key===choice.value)!);
        changed();
      };
      steps.replaceChildren(...(groupSteps.length>1 ? [field("当前步骤",choice)] : []));
      showStep(activeStep);
    }
    phase.value=stage.phase;
    showPhase(stage.phase);
    phase.onchange=()=>{
      showPhase(phase.value);
      changed();
    };
    current.replaceChildren(field("当前阶段",phase),steps,guide,hint("保存后使用所示用途的偏好。阶段由你核对后切换，原决定和下一步请按需更新。"),
      button("解除工作流",feedback,clear));
  }
  const active=initial?.stages.find(s=>s.key===key);
  if (initial && active && purpose.value===initial.purpose) select(initial,active);
  else if (key) {
    current.append(hint("原工作流不可用，请重新选择或解除。"),button("解除工作流",feedback,clear));
  }

  async function search(page=0) {
    const turn=++sequence;
    results.replaceChildren(hint("正在查找…"));
    let data:Results;
    try {
      data=await request<Results>({op:"workflow_search",category:category.value,query:query.value,page});
    } catch (e) {
      if (turn===sequence) results.replaceChildren(hint(String(e)));
      return;
    }
    if (turn!==sequence) return;
    if (!loaded) {
      for (const name of data.categories) category.add(new Option(name,name));
      loaded=true;
    }
    results.replaceChildren(hint(data.total ? data.total+" 项 · 第 "+(page+1)+" / "+data.pages+" 页" : "没有匹配项，请减少关键词或改选类别。"));
    for (const entry of data.entries) {
      results.append(button("选用"+entry.title,feedback,async()=>{
        const choice=++sequence;
        loadingChoice=choice;
        try {
          const flow=await request<Workflow>({op:"workflow_detail",id:entry.id});
          if (choice!==sequence) return;
          const stage=flow.stages.find(s=>s.key===selected) || flow.stages[0];
          select(flow,stage);
          library.open=false;
          changed();
        } finally {
          if (loadingChoice===choice) loadingChoice=0;
        }
      }),hint(entry.category+" · "+entry.outcome));
    }
    if (page>0) results.append(button("上一页",feedback,()=>search(page-1)));
    if (page+1<data.pages) results.append(button("下一页",feedback,()=>search(page+1)));
  }
  const find=button("查找工作流",feedback,()=>search());
  category.onchange=()=>search();
  query.onkeydown=e=>{if (e.key==="Enter" && !e.isComposing) {e.preventDefault();find.click();}};
  library.oninput=e=>{
    e.stopPropagation();
    sequence++;
    results.replaceChildren();
  };
  library.ontoggle=()=>{if (library.open && !loaded && !query.value) void search();};
  library.append(field("工作类别",category),field("关键词",query),find,results);
  editor.append(current,library);
  return {editor,async suggest(keyword:string) {
    query.value=keyword;
    category.value="";
    library.open=true;
    await search();
  },read:()=>{
    if (loadingChoice && loadingChoice===sequence) throw Error("正在加载工作流，请稍后保存");
    return selected;
  }};
}
