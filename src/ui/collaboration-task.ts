import {element,field,row,entry,editor,hint,pane,select,tag,box,copyText,kinds,sources,statuses,participates,postLabel,
  outcomes,when,labelOf,textRequired,unanswered,type TaskUI,type Card,type Post} from "./board-view.js";

import {boardCode} from "./board-code.js";
type Preview={ticket:string;prompt:string};
type Target="codex"|"agy"|"work";
export type TaskDraft={
  kind:Post["kind"];source:Post["source"];text:string;reply:string;delivery:string;
  deciding:string;reason:string;scope:string;filter:string;target:Target;question:string;selected:Set<string>;
  preview?:Preview;answer:string;agent?:Target;
};
export function newTaskDraft():TaskDraft {
  return {kind:"understanding",source:"human",text:"",reply:"",delivery:"",deciding:"",reason:"",
    filter:"all",scope:"",target:"codex",question:"",selected:new Set(),answer:""};
}
export function taskDetail(ui:TaskUI,c:Card,d:TaskDraft) {
  const {board:b,action,write,draw}=ui;
  const owner=b.owner===b.me,mine=c.assignee===b.me;
  const task=element("div","","cb-task");
  const top=row(action("‹ 看板",ui.back),tag(statuses[c.status],c.status),hint(labelOf(b,c.assignee)));
  const description=pane("",top,element("h2",c.title));
  if(c.criteria) description.append(element("p",c.criteria,"cb-body"));
  description.append(boardCode(ui,c));
  for(const person of c.contributors) {
    description.append(row(element("strong",labelOf(b,person.member)),element("span",person.scope,"cb-body")));
  }
  if(c.status==="working" && !mine) {
    const joined=c.contributors.find(h=>h.member===b.me);
    const part=entry("例如 负责接口测试，使用独立分支",180,d.scope || joined?.scope);
    part.oninput=()=>d.scope=part.value;
    const contribute=action(joined?"更新我的分工":"公布分工并加入",async()=>{
      await write({op:"move",card:c.id,version:c.version,action:"participate",text:textRequired(part.value,"请填写分工。")});
      d.scope="";d.preview=undefined;draw(true);
    },!joined);
    description.append(field("我的分工",part),contribute);
    if(joined) description.append(action("退出协作",async()=>{
      await write({op:"move",card:c.id,version:c.version,action:"withdraw"});
      d.scope="";d.preview=undefined;draw(true);
    }));
  }
  const controls=row();
  const move=(label:string,transition:string,reason=false,primary=false)=>action(label,async()=>{
    const text=reason?textRequired(d.delivery,"请填写交付说明或验收理由。"):undefined;
    if(transition==="release" && !window.confirm("确定释放任务，允许其他成员重新认领？")) return;
    await write({op:"move",card:c.id,version:c.version,action:transition,text});
    d.delivery="";d.preview=undefined;draw(true);
  },primary);
  if(c.status==="todo") controls.append(move("认领任务","claim",false,true));
  if((c.status==="working" && mine) || (owner && ["review","done"].includes(c.status))) {
    const working=c.status==="working";
    const deliver=editor(working?"记录分支、提交或交付物，以及实际验证结果":"说明验收、退回或重开理由",2,d.delivery);
    deliver.oninput=()=>d.delivery=deliver.value;
    description.append(field(working?"交付说明":"验收理由",deliver));
    if(working) controls.append(move("提交验收","review",true,true));
    if(c.status==="review") controls.append(move("验收通过","accept",true,true),move("退回补充","return",true));
    if(c.status==="done") controls.append(move("重新打开","reopen",true));
  }
  if(c.status==="working" && (mine || owner)) controls.append(move("释放任务","release"));
  description.append(controls);
  const posts=b.posts.filter(p=>p.card===c.id);
  const columns=element("div","","cb-columns cb-detail");
  const sidebar=element("div","","cb-editors");
  sidebar.append(composer(ui,c,d,posts),assistant(ui,c,d));
  columns.append(timeline(ui,c,d,posts),sidebar);
  task.append(description,columns);
  return task;
}

function composer(ui:TaskUI,c:Card,d:TaskDraft,posts:Post[]) {
  const {board:b,action,draw,write,message}=ui;
  const kind=select("发言类型",Object.fromEntries(Object.entries(kinds)
    .filter(([id])=>id!=="decision" || b.owner===b.me)),d.kind);
  const source=select("发言来源",sources,d.source);
  const body=editor("写下你的理解、建议或疑问，发布后本看板成员可见。",4,d.text);
  body.dataset.boardComment="";
  body.oninput=()=>d.text=body.value;
  kind.onchange=()=>d.kind=kind.value as Post["kind"];
  source.onchange=()=>d.source=source.value as Post["source"];
  const form=pane("发表意见");
  const original=posts.find(p=>p.id===d.reply);
  if(original) form.append(row(hint("回复 "+labelOf(b,original.author)+" · "+original.text.slice(0,52)),
    action("取消回复",()=>{d.reply="";draw();})));
  form.append(row(kind,source),field("分享给看板成员",body),action("发布到看板",async()=>{
    await write({op:"post",card:c.id,kind:d.kind,source:d.source,
      text:textRequired(d.text,"请先写下要分享的内容。"),reply:d.reply || undefined});
    d.text="";d.reply="";d.source="human";d.filter="all";d.preview=undefined;
    draw();message("已发布，所有看板成员可见。");
  },true),hint("发布前请去除个人信息、凭据和不应共享的项目内容。"));
  return form;
}

function timeline(ui:TaskUI,c:Card,d:TaskDraft,posts:Post[]) {
  const {board:b,action,draw,write}=ui;
  const pending=unanswered(posts);
  const views:Record<string,string>={all:"全部",people:"各人理解",pending:"待回应 "+pending.length,decisions:"决定"};
  const tabs=row();
  for(const [id,name] of Object.entries(views)) {
    const button=action(name,()=>{d.filter=id;draw();});
    button.setAttribute("aria-pressed",String(d.filter===id));tabs.append(button);
  }
  const feed=pane("讨论 · "+posts.length,tabs);
  feed.classList.add("cb-feed");
  const lookup=new Map(posts.map(p=>[p.id,p]));
  const resolved=new Map(posts.filter(p=>p.outcome).map(p=>[p.reply,p]));
  const renderPost=(p:Post)=>{
    const item=element("article","","cb-post");
    item.dataset.postId=p.id;
    const decision=resolved.get(p.id);
    const head=row(element("strong",labelOf(b,p.author)),tag(postLabel(p),p.kind));
    if(p.source!=="human") head.append(hint(sources[p.source]));
    head.append(hint(when(p.at)));
    item.append(head);
    const original=p.reply && lookup.get(p.reply);
    if(original) item.append(element("blockquote",labelOf(b,original.author)+" · "+original.text.slice(0,150)));
    item.append(element("p",p.text,"cb-body"));
    if(decision?.outcome) item.append(element("blockquote",outcomes[decision.outcome]+" · "+decision.text,"cb-decision"));
    const controls=row(action("回复",()=>{
      d.reply=p.id;draw();
      requestAnimationFrame(()=>document.querySelector<HTMLTextAreaElement>("#bridge-board [data-board-comment]")?.focus());
    }));
    if(b.me===b.owner && pending.includes(p)) controls.append(action("处理",()=>{
      d.deciding=p.id;d.reason="";draw();
    }));
    const selected=box("给我的 Agent 参考",d.selected.has(p.id));
    selected.input.onchange=()=>{
      if(selected.input.checked && d.selected.size===8) {
        selected.input.checked=false;ui.message("每次最多附带 8 条意见。");return;
      }
      if(selected.input.checked) d.selected.add(p.id);else d.selected.delete(p.id);
      d.preview=undefined;draw();
    };
    controls.append(selected.row);item.append(controls);
    if(d.deciding===p.id && pending.includes(p)) {
      const reason=editor("写明依据和下一步",2,d.reason);
      reason.oninput=()=>d.reason=reason.value;
      const decide=(outcome:keyof typeof outcomes,label:string)=>action(label,async()=>{
        await write({op:"resolve",card:c.id,post:p.id,outcome,text:textRequired(reason.value,"请写明理由。")});
        d.deciding="";d.reason="";d.filter="all";draw();
      },outcome!=="declined");
      item.append(field("处理理由",reason));
      if(p.kind==="suggestion") item.append(decide("accepted","采纳"),decide("declined","不采纳"));
      else item.append(decide("resolved","标记已解决"));
      item.append(action("取消",()=>{d.deciding="";d.reason="";draw();}));
    }
    feed.append(item);
  };
  if(d.filter==="people") {
    for(const member of b.members) {
      const views=posts.filter(p=>p.kind==="understanding" && p.author===member.id);
      if(!views.length && member.removed) continue;
      feed.append(element("h4",labelOf(b,member.id)));
      if(!views.length) feed.append(hint("还没有发表理解。"));
      views.reverse().forEach(renderPost);
    }
  } else {
    const visible=posts.filter(p=>d.filter==="pending"?pending.includes(p):d.filter==="decisions"?p.kind==="decision":true);
    if(!visible.length) feed.append(hint(!posts.length?"还没有讨论。先写下你的理解，让同伴核对分工和验收要求。":"此处暂无内容。"));
    visible.reverse().forEach(renderPost);
  }
  return feed;
}

function assistant(ui:TaskUI,c:Card,d:TaskDraft) {
  const {board:b,action,api,invoke,draw,message}=ui;
  const allowed=c.status==="working" && participates(c,b.me);
  if(!allowed && d.target==="work") {d.target="codex";d.preview=undefined;}
  const choices:Record<string,string>={codex:"Codex · 只读提问",agy:"AGY · 只读提问"};
  if(allowed) choices.work="本机工单草稿";
  const target=select("本机 Agent",choices,d.target);
  const question=editor("补充本轮要求，可留空。不会发布到团队。",2,d.question,1000);
  const card=pane("我的 Agent",hint("用本机账号和当前项目目录。只附带目标、任务、验收要求和你勾选的意见。"),
    target,field("仅本机使用",question));
  if(!allowed) card.append(hint("认领任务或加入协作后，还可以准备本机工单草稿。"));
  const clear=()=>{d.preview=undefined;card.querySelector(".cb-preview")?.remove();};
  target.onchange=()=>{d.target=target.value as Target;clear();};
  question.oninput=()=>{d.question=question.value;clear();};
  card.append(action("预览材料 · "+d.selected.size+" 条意见",async()=>{
    d.preview=await api<Preview>("preview",{card:c.id,target:d.target,question:d.question,selected:[...d.selected]});
    draw();
  }));
  if(d.selected.size) card.append(action("清除勾选",()=>{d.selected.clear();d.preview=undefined;draw();}));
  const packet=d.preview;
  if(packet) {
    const preview=element("section","","cb-preview");
    preview.append(element("pre",packet.prompt),action("复制材料",()=>copyText(packet.prompt,message)));
    if(d.target==="work") {
      preview.append(action("保存为本机工单草稿",async()=>{
        clear();
        const result=await api<{order:string}>("draft",{ticket:packet.ticket});
        message("本机草稿 "+result.order+" 已保存。请到工单核对目录与权限，再决定是否执行。");
      },true));
    } else {
      const name=d.target==="codex"?"Codex":"AGY";
      preview.append(action("确认询问 "+name,async()=>{
        if(d.answer && !window.confirm("新的答复会替换下方私人草稿，确认继续吗？")) return;
        clear();message("正在询问本机 "+name+"，关闭窗口不会取消已发送的请求。");
        const result=await invoke<{answer:string}>("app_btw_ask",{board_ticket:packet.ticket,prompt:packet.prompt,
          target:d.target==="codex"?"codex":"overseer",include_context:false});
        if(!result.answer?.trim()) throw Error("没有收到答复，请检查本机 Agent。");
        d.answer=result.answer;d.agent=d.target;draw();message("已收到私人答复，尚未分享。");
      },true),hint("可能消耗本机模型额度，答复只有你可见。"));
    }
    card.append(preview);
  }
  if(d.answer) {
    const draft=editor("编辑成可以分享的摘要",6,d.answer,20000);
    draft.oninput=()=>d.answer=draft.value;
    card.append(field("私人答复 · 可编辑",draft),action("填入发言框",()=>{
      if(d.answer.length>2000) throw Error("请先将摘要精简到 2000 字以内。");
      if(d.text && !window.confirm("确认用此摘要替换发言草稿？")) return;
      d.text=d.answer;d.source=d.agent==="codex"?"codex":"agy";d.answer="";draw();
      message("已填入发言框，请检查内容并手动发布。");
    }),action("丢弃答复",()=>{d.answer="";draw();}));
  }
  return card;
}
