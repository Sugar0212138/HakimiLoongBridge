export type RemovalTarget = {kind:"codex"|"agy"|"overseer"|"gemini"; id:string; profile?:string};
export type RemovalPlan = RemovalTarget & {title:string; local:boolean; original:string; blocked:string; referenced?:boolean;
  linked:{id:string;blocked:string}[]};
export type Selection = {original:boolean;codex:string[]};

export function removalButton(kind:RemovalTarget["kind"], escapedId:string, escapedTitle:string) {
  return '<button type="button" class="rail-remove" title="移除或删除对话" aria-label="移除或删除 '+escapedTitle+
    '" data-remove-kind="'+kind+'" data-remove-id="'+escapedId+'">删除</button>';
}

export function chooseRemoval(plan:RemovalPlan, submit:(s:Selection)=>Promise<void>, error:(e:string)=>void) {
  if (document.getElementById("conversation-removal")) return;
  const dialog=document.createElement("dialog");
  dialog.id="conversation-removal";
  dialog.className="delwo-dialog";
  dialog.setAttribute("aria-labelledby","removal-heading");
  const el=(tag:string,style:string,text="")=>{
    const element=document.createElement(tag);
    element.className=style;
    element.textContent=text;
    return element;
  };
  const header=el("div","delwo-head");
  const heading=el("div","delwo-title",plan.local ? "移除或删除对话" : "删除原对话");
  heading.id="removal-heading";
  header.append(heading);
  const body=el("div","delwo-body");
  body.append(el("strong","",plan.title));
  if (plan.local) body.append(el("div","delwo-hint","默认只从 Bridge 列表移除。未勾选的原对话、工单和派单回执会保留。"));
  if (plan.referenced) body.append(el("div","delwo-warn","已有任务引用这个 Codex 对话。删除后将无法再用它续接。"));
  const option=(name:string,id:string,blocked:string)=>{
    const label=el("label","delwo-opt "+(blocked ? "is-disabled":"is-danger"));
    const box=document.createElement("input");
    box.type="checkbox"; box.disabled=!!blocked;
    const desc=el("div","delwo-opt-copy");
    desc.append(el("div","delwo-opt-title",name),el("div","delwo-opt-desc",id));
    if (blocked) desc.append(el("div","delwo-warn",blocked));
    label.append(box,desc);
    body.append(label);
    return box;
  };
  const source={gemini:"Gemini 网页",agy:"AGY",overseer:"AGY",codex:"Codex"}[plan.kind];
  const originalLabel=plan.kind==="gemini" ? "删除 Gemini 网页上的原对话" : "删除 "+source+" 原对话";
  const original=plan.original ? option(originalLabel,plan.original,plan.blocked) : undefined;
  if (plan.kind==="gemini" && original && !plan.blocked)
    body.append(el("div","delwo-hint","勾选后，扩展会在原 Chrome 配置中操作这段聊天。网页删除成功后，Bridge 才会移除记录。"));
  const linked=plan.linked.map(c=>({id:c.id,box:option("删除关联的 Codex 原对话",c.id,c.blocked)}));
  const footer=el("div","delwo-foot");
  const cancel=document.createElement("button"), confirm=document.createElement("button");
  cancel.className="delwo-btn"; cancel.textContent="取消"; cancel.autofocus=true;
  confirm.className="delwo-btn danger";
  footer.append(cancel,confirm);
  dialog.append(header,body,footer);
  const selection=()=>({original:!!original?.checked,codex:linked.filter(c=>c.box.checked).map(c=>c.id)});
  const sync=()=>{
    const s=selection();
    confirm.disabled=!plan.local && !s.original;
    confirm.textContent=plan.kind==="gemini" && s.original && !s.codex.length ? "核对并删除网页对话" :
      s.original || s.codex.length || !plan.local ? "核对并删除" : "仅从 Bridge 移除";
  };
  dialog.onchange=sync;
  sync();
  cancel.onclick=()=>dialog.close();
  dialog.onclose=()=>dialog.remove();
  confirm.onclick=async()=>{
    dialog.close();
    try { await submit(selection()); } catch(e) { error(String(e)); }
  };
  document.body.append(dialog);
  dialog.showModal();
}
