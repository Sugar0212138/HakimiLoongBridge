import { harnessControls } from "./harness.js";

export const {element,field,area,hint,notice,group,box}=harnessControls;
export type Invoke=<T>(name:string,args:Record<string,unknown>)=>Promise<T>;
export const statuses={todo:"待认领",working:"进行中",review:"待验收",done:"已完成"};
export const kinds={understanding:"我的理解",suggestion:"建议",question:"疑问",blocker:"阻塞",progress:"进展",result:"结果",decision:"决定"};
export const sources={human:"本人",codex:"参考 Codex",agy:"参考 AGY",other:"参考其他工具"};
export const outcomes={accepted:"已采纳",declined:"未采纳",resolved:"已解决"};
export type Card={id:string;title:string;criteria?:string;creator:string;assignee:string|null;
  contributors:{member:string;scope:string}[];version:number;status:keyof typeof statuses;at:string};
const stages={review:"提交验收",return:"退回补充",accept:"验收通过",reopen:"重新打开",participate:"认领分工",withdraw:"退出协作"};
export type Post={id:string;card:string;author:string;kind:keyof typeof kinds;text:string;stage?:keyof typeof stages;
  source:keyof typeof sources;at:string;reply?:string;outcome?:keyof typeof outcomes};
export function postLabel(p:Post) {
  if(p.stage) return stages[p.stage];
  if(p.outcome) return outcomes[p.outcome];
  return p.kind==="understanding"?"理解":kinds[p.kind];
}
export const participates=(c:Card,id:string)=>c.assignee===id || c.contributors.some(h=>h.member===id);
export type Board={
  room:string;goal:string;revision:number;me:string;owner:string;device:string;hostDevice:string;
  members:{id:string;name:string;removed:boolean}[];devices:{id:string;member:string;name:string}[];
  invites:{id:string;kind:"member"|"device";by:string;until:number}[];cards:Card[];posts:Post[];
};
export type Connection={binding:string;room:string;goal:string;origin?:string;port?:number};
export type Index={registration:string;connections:Connection[]};
export type Issued={code:string;id:string};
export type Button=(label:string,handler:()=>unknown,primary?:boolean)=>HTMLButtonElement;
export type TaskUI={
  board:Board;action:Button;draw:(top?:boolean)=>void;back:()=>void;
  message:(text:string)=>void;invoke:Invoke;
  api:<T>(op:string,args?:Record<string,unknown>)=>Promise<T>;
  write:(args:Record<string,unknown>)=>Promise<void>;
};
export function row(...items:HTMLElement[]) {
  const line=element("div","","cb-row");line.append(...items);return line;
}
export function pane(title:string,...items:HTMLElement[]) {
  const section=element("section","","cb-pane");
  if(title) section.append(element("h3",title));
  section.append(...items);return section;
}
export function entry(placeholder:string,length=32,value="",type="text") {
  const input=element("input","","input");
  input.type=type;input.placeholder=placeholder;input.maxLength=length;input.value=value;input.autocomplete="off";
  return input;
}
export function editor(placeholder:string,rows=3,value="",max=2000) {
  const item=area(value,rows);item.maxLength=max;item.placeholder=placeholder;return item;
}
export function select(label:string,items:Record<string,string>,value?:string) {
  const choice=element("select","","select");
  choice.setAttribute("aria-label",label);
  for(const [id,title] of Object.entries(items)) choice.add(new Option(title,id));
  if(value!==undefined) choice.value=value;
  return choice;
}
export function labelOf(b:Board,id:string|null) {
  const member=b.members.find(m=>m.id===id);
  return !member?"未认领":member.name+(member.removed?" · 已离开":id===b.me?" · 我":"");
}
export const when=(at:string|number)=>new Date(at).toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});
export function textRequired(value:string,message:string) {
  if(!value.trim()) throw Error(message);
  return value.trim();
}
export function unanswered(posts:Post[]) {
  const resolved=new Set(posts.map(p=>p.outcome && p.reply));
  return posts.filter(p=>["suggestion","question","blocker"].includes(p.kind) && !resolved.has(p.id));
}
export function tag(text:string,state="") {
  const value=element("span",text,"cb-tag");
  value.dataset.state=state;
  return value;
}
export function copyText(text:string,message:(s:string)=>void) {
  return navigator.clipboard.writeText(text).then(()=>message("已复制。"),()=>message("无法自动复制，请选中文字后手动复制。"));
}
