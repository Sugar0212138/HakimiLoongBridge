import { stages,templates,stepSkills } from "./workflow-library.mjs";

const normalize=value=>value.normalize("NFKC").toLowerCase().trim();
const identifier=/^[a-z][a-z0-9-]{0,47}$/;
const pageSize=8;

export function createWorkflowCatalog(items,steps) {
  const byId=new Map();
  const categories=new Set();
  for (const item of items) {
    const {id,title,category,purpose,tags,outcome,phases}=item;
    const stages=Object.values(phases).flat();
    if (!identifier.test(id) || byId.has(id) || !["research","writing"].includes(purpose) ||
        !title || !category || !outcome || !stages.length || new Set(stages).size!==stages.length ||
        Object.entries(phases).some(([label,ids])=>!label || !Array.isArray(ids) || !ids.length) ||
        stages.some(s=>!identifier.test(s) || !Object.hasOwn(steps,s))) throw Error("无效的工作流定义 "+id);
    const labels=stages.map(s=>steps[s].title);
    // Index descriptors only. A shared review question should not make
    // every template containing that step look like a title match.
    const fields=[title,tags.join(" "),[category,...Object.keys(phases),...labels,outcome].join(" ")].map(normalize);
    categories.add(category);
    byId.set(id,{summary:{id,title,category,purpose,outcome},fields,phases,stages});
  }
  function search({category="",query="",page=0}={}) {
    const terms=[...new Set(normalize(query).split(/\s+/).filter(Boolean))];
    const matches=[];
    for (const {summary,fields} of byId.values()) {
      if (category && summary.category!==category) continue;
      let score=0;
      for (const term of terms) {
        const index=fields.findIndex(f=>f.includes(term));
        if (index<0) {score=-1;break;}
        score+=fields[0]===term ? 8 : [4,2,1][index];
      }
      if (score>=0) matches.push({summary,score});
    }
    matches.sort((a,b)=>b.score-a.score || a.summary.id.localeCompare(b.summary.id,"en"));
    return {categories:[...categories],total:matches.length,pages:Math.ceil(matches.length/pageSize),
      entries:matches.slice(page*pageSize,(page+1)*pageSize).map(m=>m.summary)};
  }
  function detail(id) {
    const hit=byId.get(id);
    if (!hit) throw Error("工作流不存在，请重新选择");
    const stages=Object.entries(hit.phases).flatMap(([phase,ids])=>
      ids.map(key=>({key:id+"/"+key,phase,...steps[key]})));
    return {...hit.summary,stages};
  }
  function validate(key,purpose) {
    const [id,stage,...more]=key.split("/");
    const hit=byId.get(id);
    if (!hit || hit.summary.purpose!==purpose || more.length || !hit.stages.includes(stage))
      throw Error("请核对工作流、阶段和任务用途");
  }
  return {search,detail,validate};
}

export const workflowCatalog=createWorkflowCatalog(templates,stages);

export function stageSkillScope(key,question) {
  const [id,step]=key.split("/");
  const template=templates.find(t=>t.id===id);
  if (template && Object.values(template.phases).flat().includes(step) && stages[step].prompt===question)
    return stepSkills[step];
}
