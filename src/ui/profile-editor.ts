import {harnessControls} from "./harness.js";
import {publications,profileKinds,profileRoles,profileUses,suggestedSkills} from "../shared/profile-fields.mjs";
const {element,area,field,box,hint,group}=harnessControls;
export type Project={project:string;reg:string;revision:string|null;enabled:boolean;events:string[];retired?:boolean};
export type Call=<T>(input:Record<string,unknown>)=>Promise<T>;
export type Action=(label:string,fn:()=>unknown,primary?:boolean)=>HTMLButtonElement;
export type Proof={path?:string;start?:number;end?:number;kind:string;id?:string;goal?:string;revision?:string};
export type View={location:string;excerpt:string;version:string};
export type Entry={title:string;alias:string;date:string;role:string;action:string;collaborators:string;basis:string;result:string;
  limit:string;reason:string;skills:string[];status:string;authors:string;uses:string[];refs:Proof[];compare:boolean;
  experiment?:{name:string;version:string;receipt:string;value:string}};
export type Detail={id:string;reg:string;active:boolean;valid:boolean;project:string;revision:string;
  entry:Entry;views:View[];affected:string[]};
export function select(labels:Record<string,string>,value?:string) {
  const el=element("select","","select");
  for(const [key,name] of Object.entries(labels)) el.add(new Option(name,key));
  if(value) el.value=value;
  return el;
}
export function input(value="",placeholder="") {
  const item=element("input","","input");item.value=value;item.placeholder=placeholder;
  return item;
}
export function proofView(v:View) {
  const out=element("div");
  out.append(hint(v.location+" · "+v.version.slice(0,12)),element("pre",v.excerpt));
  return out;
}
export function editor(host:HTMLElement,call:Call,act:Action,project:Project,saved:()=>Promise<void>,
  previous?:Detail,clue?:{ref:Proof;excerpt:string}) {
  const prior=previous?.entry;
  const id=previous?.id||crypto.randomUUID();
  const title=input(prior?.title,"一项可核对的成果"),date=input(prior?.date||new Date().toISOString().slice(0,7));
  const alias=input(prior?.alias,"留空时正文不显示项目名称");
  date.type="month";
  const role=select(profileRoles,prior?.role);
  const action=area(prior?.action,2),basis=area(prior?.basis,2),collaborators=input(prior?.collaborators,"队友、Agent 或独立完成");
  const result=area(prior?.result,2),limit=input(prior?.limit,"适用范围、反例或还没验证的部分");
  const skills=input(prior?.skills.join("、"),"用顿号分隔，可增删、合并和拆分"),reason=input(prior?.reason,"为什么足以支持上述能力？");
  const status=select(publications,prior?.status),authors=input(prior?.authors,"按原始顺序填写");
  const uses=Object.entries(profileUses).map(([key,label])=>({key,...box(label,prior?.uses.includes(key))}));
  const form=element("div"),preview=element("div"),proofs=element("div"),suggestions=element("div");
  const refs=new Map<HTMLElement,()=>Proof>();
  const fields=group("附加信息 · 同一实验、量化比较和学术状态",!!prior?.experiment||!!prior?.compare||!!prior&&prior.status!=="none");
  const exp=prior?.experiment;
  const name=input(exp?.name),version=input(exp?.version),receipt=input(exp?.receipt),value=input(exp?.value);
  const compare=box("前两处依据是可比的基线和候选测量记录",prior?.compare);
  let generation=0;
  const invalidate=()=>{generation++;preview.replaceChildren();};
  form.oninput=invalidate;
  function add(ref?:Proof) {
    const row=element("section");
    if(ref&&ref.kind!=="file") {
      row.append(hint(profileKinds[ref.kind]+" · "+ref.id));
      refs.set(row,()=>ref);
    } else {
      const path=input(ref?.path,"项目内相对路径，如 docs/result.md");
      const start=input(String(ref?.start||1)),end=input(ref?.end?String(ref.end):"","PDF 留空");
      row.append(field("文件",path),field("起始行或 PDF 物理页",start),field("结束行（可选）",end));
      refs.set(row,()=>({kind:"file",path:path.value.trim(),start:Number(start.value),...(end.value?{end:Number(end.value)}:{})}));
    }
    row.append(act("移除这处依据",()=>{refs.delete(row);row.remove();invalidate();}));
    proofs.append(row);
    invalidate();
  }
  for(const ref of prior?.refs||(clue?[clue.ref]:[undefined])) add(ref);
  fields.append(hint("同一实验被论文和代码重复引用时，四项一起填写。原始回执标识须能区分同名实验。"),
    field("实验名称",name),field("实验版本",version),field("原始回执标识",receipt),field("核对值及单位",value),
    compare.row,hint("测量使用两条 JSON 原始记录。字段和计算口径见内置帮助。"),
    field("学术状态",status),field("作者及顺序",authors));
  form.append(element("h3",(previous?"修订贡献":"登记个人贡献")+" · "+project.project),
    hint("先确认你具体做了哪一步。项目名称、原始资料和归属依据仅用于本机核对。"),
    field("成果简称",title),field("可公开的项目别名",alias),field("完成月份",date),field("本人分工",role),field("本人行动 · 可用于正文",action),
    field("归属依据",basis),field("协作边界",collaborators),field("项目结果（可选）",result),field("限制与反例",limit),
    field("能力标签",skills),act("从行动提取候选",()=>{
      suggestions.replaceChildren();
      const tags=suggestedSkills(action.value);
      if(!tags.length) suggestions.append(hint("没有匹配的本地标签，可手动填写。"));
      for(const k of tags) suggestions.append(act("加上 "+k,()=>{
        skills.value=[...new Set([...skills.value.split(/[、，,]/).map(v=>v.trim()).filter(Boolean),k])].join("、");
        invalidate();
      }));
    }),suggestions,field("关联理由",reason),
    element("h3","原始依据"),proofs,act("增加一处依据",()=>{
      if(refs.size>=5) throw Error("每项至多五处依据");add();
    }),fields,element("h3","允许用于哪些草稿"),hint("不选则仅留在本机档案中。每次实际导出仍需预览确认。"),...uses.map(c=>c.row));
  const read=()=>({title:title.value,alias:alias.value,date:date.value,role:role.value,action:action.value,collaborators:collaborators.value,
    result:result.value,basis:basis.value,limit:limit.value,reason:reason.value,authors:authors.value,status:status.value,
    skills:skills.value.split(/[、，,]/).map(v=>v.trim()).filter(Boolean),uses:uses.filter(c=>c.input.checked).map(c=>c.key),
    refs:[...refs.values()].map(f=>f()),compare:compare.input.checked,
    ...([name,version,receipt,value].some(e=>e.value)?{experiment:{name:name.value,version:version.value,receipt:receipt.value,value:value.value}}:{})});
  host.append(form,act("核对依据与范围",async()=>{
    invalidate();
    const seq=generation;
    const entry=read();
    const offered=await call<{views:View[];comparison?:{sentence:string};ticket:string;affected:string[]}>({
      op:"offer",reg:project.reg,id,expected:previous?.revision||null,entry});
    if(seq!==generation||!host.isConnected) return;
    preview.append(element("h3","本人核对"),...offered.views.map(proofView),
      hint(offered.comparison?.sentence||""),hint("允许范围 · "+(entry.uses.map(k=>profileUses[k]).join("、")||"仅本机")+
        "。影响 "+offered.affected.length+" 份已存目标。"),
      hint("请核对分工、数字、公开权限和原文。原始摘录不会写入档案。"),
      act("确认归属并保存",async()=>{
        if(seq!==generation||JSON.stringify(read())!==JSON.stringify(entry)) throw Error("内容已修改，请重新核对");
        await call({op:"save",ticket:offered.ticket,confirmed:true});
        await saved();
      },true));
    preview.scrollIntoView({block:"nearest"});
  },true),preview);
}
