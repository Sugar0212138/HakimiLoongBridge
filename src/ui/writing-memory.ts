import {harnessControls} from "./harness.js";

type Rule={id:string;label:string;text:string};
type Item={revision:number;text:string;targets:string[];active:boolean;history:{revision:number;text:string}[]};
type State={version:string;enabled:boolean;entries:Record<string,Item>;rules:Rule[];muted:string[]};
type Offer={rule:string;count:number;version:string};
type Result={repeated?:boolean;skipped?:boolean;legacy?:boolean;offer?:Offer};
type Task={id:string;revision:number;writingRoot?:boolean;writingAccepted?:string};
type Call=<T>(request:Record<string,unknown>)=>Promise<T>;

export function writingPanel(task:Task,api:Call,check:()=>void,legacy:boolean,updated:()=>void) {
  const {element,field,area,box,hint,group,button,notice}=harnessControls;
  const panel=group("个人记忆 · 写作偏好与任务验收");
  const body=element("div"),message=notice();
  panel.append(message,body);
  const call=<T>(action:Record<string,unknown>)=>api<T>({op:"writing",action});
  let loaded=false,busy=false;
  const run=async(fn:()=>Promise<void>)=>{
    if(busy) return;
    busy=true;
    try {await fn();} catch(e){message.textContent=String(e);} finally {busy=false;}
  };
  const act=(label:string,fn:()=>Promise<void>,primary=false)=>button(label,message,()=>run(fn),primary);
  const complete=async(expected:string,adopted:string[])=>{
    check();
    const result=await call<Result>({kind:"complete",task:task.id,revision:task.revision,expected,adopted});
    task.writingAccepted="accepted";
    if(!result.repeated) task.revision++;
    updated();
    message.textContent="任务已验收。"+(result.skipped?"学习状态已变化或不可用，未生成建议。":result.legacy?"已有长期偏好，已跳过建议。":"");
    return result;
  };
  const load=async()=>{
    try {show(await call<State>({kind:"list"}));loaded=true;}
    catch {
      body.replaceChildren(hint("个人记忆暂不可用，可重试或跳过学习。"),act("重试",load));
      if(!task.writingAccepted) body.append(act("仅确认本次写作完成",async()=>{
        await complete("initial",[]);
        body.replaceChildren(hint("本次未使用个人记忆。"));
      }));
    }
  };
  panel.ontoggle=()=>{if(panel.open&&!loaded) void run(load);};

  function show(state:State,offer?:Offer) {
    const {enabled,version:expected,entries,rules}=state;
    const change=async(action:Record<string,unknown>,status:string)=>{
      check();
      const next=await call<State>({...action,expected});
      show(next);message.textContent=status;
    };
    body.replaceChildren(hint("只用于本项目的写作任务。默认仅本机，不读取聊天。已发送的内容仍可能保留在原对话中。"));
    if(legacy) body.append(hint("已有长期偏好时，向同一接收方优先附带原偏好，验收建议暂停。"));
    function form(rule:Rule) {
      const item=entries[rule.id];
      const text=area(item?.text??rule.text,2);
      text.maxLength=240;
      const targets=[["agy","AGY"],["gemini","Gemini 网页"],["codex","Codex 只读执行"]].map(([id,name])=>
        ({id,...box(name,item?.targets.includes(id))}));
      const edit=element("div");
      edit.append(field("偏好短句",text),hint("可附带的接收方 · 不勾选只在本机保存。网页还需开启共享记忆。"),
        ...targets.map(t=>t.row),act("保存这条偏好",()=>change({kind:"save",rule:rule.id,text:text.value,
          targets:targets.filter(t=>t.input.checked).map(t=>t.id)},"已保存，请重新预览。"),true));
      if(item) {
        if(item.active) edit.append(act("停止使用",()=>change({kind:"stop",rule:rule.id},"已停用并清除接收许可。")));
        edit.append(act("删除本机偏好",async()=>{
          if(window.confirm("删除这条偏好、全部修订与学习信号？历史对话和已发内容不会删除。"))
            await change({kind:"delete",rule:rule.id},"已删除本机记录。");
        }));
        if(item.history.length) {
          const versions=group("最近修订 · 恢复时仅本机可见");
          for(const v of item.history) versions.append(hint("v"+v.revision+" · "+v.text),
            act("恢复 v"+v.revision,()=>change({kind:"restore",rule:rule.id,revision:v.revision},"已恢复，接收方须重新选择。")));
          edit.append(versions);
        }
      }
      return edit;
    }
    if(offer&&offer.version===expected) {
      const rule=rules.find(r=>r.id===offer.rule)!;
      const card=element("div","","harness-suggestion");
      const why=hint("过去 30 天有 "+offer.count+" 项写作任务采用「"+rule.label+"」。要记住吗？可直接离开。");
      const ignore=button("这次忽略",message,()=>card.remove());
      card.append(why,hint(rule.text),button("查看并保存",message,()=>card.replaceChildren(why,form(rule),ignore)),
        ignore,act("不再建议此项",()=>change({kind:"mute",rule:rule.id,muted:true},"本项目不再建议此项。")));
      body.append(card);
    }
    body.append(act(enabled?"关闭建议并清除观察记录":"启用验收时建议记忆",()=>change({kind:"learn",enabled:!enabled},
      enabled?"已关闭，已保存的偏好不受影响。":"仅在验收时最多建议一条。")),
      hint("同一改法在 30 天内由 3 个不同任务明确采用后才可建议。无需等待，也能手动保存。"));
    const manage=group("查看与手动保存 · "+Object.keys(entries).length+" 条");
    for(const r of rules) {
      const item=entries[r.id];
      const status=!item?"未保存":!item.active?"已停用":item.targets.length?item.targets.join(" / "):"仅本机";
      const row=group(r.label+" · "+status+(item?" · v"+item.revision:""));
      row.append(form(r));
      if(state.muted.includes(r.id)) row.append(act("恢复此项建议",()=>change({kind:"mute",rule:r.id,muted:false},"已恢复，从零累计。")));
      manage.append(row);
    }
    body.append(manage,act("刷新写作记忆",load));
    if(task.writingAccepted) {
      body.append(hint("已确认完成。返工或刷新不会重复建议。"));
      return;
    }
    const flags=enabled&&task.writingRoot&&!legacy?rules.filter(r=>!entries[r.id]&&!state.muted.includes(r.id))
      .map(r=>({id:r.id,...box(r.label)})):[];
    const review=group("验收本次写作任务");
    review.append(hint("只确认本项写作已完成，不改变工单验收和团队卡片。每项任务只有首次验收可给建议。"));
    if(flags.length) review.append(hint("本次明确采用的改法 · 可不选"),...flags.map(t=>t.row));
    review.append(act("确认本次写作完成",async()=>{
      const result=await complete(expected,flags.filter(t=>t.input.checked).map(t=>t.id));
      if(result.offer) show({...state,version:result.offer.version},result.offer);
      else show(state);
    },true));
    body.append(review);
  }
  return panel;
}
