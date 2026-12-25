import {directions,publications,profileRoles} from "../shared/profile-fields.mjs";
import {matchRequirement} from "./profile-materials.mjs";

export function compose(target,items,rules) {
  const rows=target.requirements.map((text,i)=>({line:i+1,text,refs:[]}));
  const sentences=[],seen=new Set();
  for(const item of items) {
    const {entry,id,revision,identity,choice,comparison}=item;
    const related=rows.filter(r=>matchRequirement(r.text,entry.skills));
    for(const r of related) r.refs.push(id);
    const academic=target.direction==="phd";
    if(choice.showAuthors&&(!academic||!entry.authors)) throw Error("作者仅用于已核对的学术条目");
    if(choice.showMetrics&&!comparison) throw Error("缺少可比的测量依据");
    const parts=[[entry.date,choice.showAlias&&entry.alias,profileRoles[entry.role],entry.action].filter(Boolean).join(" · ")];
    if(academic) parts.unshift(publications[entry.status]+(choice.showAuthors?" · "+entry.authors:""));
    if(!seen.has(identity)) {
      if(choice.showResult&&entry.result) parts.push((rules?.result??"项目结果为 ")+entry.result);
      if(choice.showMetrics) parts.push(comparison.sentence);
      if(choice.showMetrics||choice.showResult&&entry.result) seen.add(identity);
    }
    const line=parts.join("。");
    sentences.push({id,revision,line,related:related.map(r=>r.line),basis:entry.basis,limit:entry.limit,
      reason:entry.reason,question:rules?rules.question+"。依据为「"+entry.basis+"」。":"如何用「"+entry.basis+"」说明你的职责，哪些部分依赖团队或工具？",
      calculation:choice.showMetrics?comparison.calculation:undefined});
  }
  const body=["# "+directions[target.direction].label,"",...sentences.map(s=>"- "+s.line)].join("\n")+"\n";
  return {body,sentences,rows,gaps:rows.filter(r=>!r.refs.length).map(r=>r.text)};
}
