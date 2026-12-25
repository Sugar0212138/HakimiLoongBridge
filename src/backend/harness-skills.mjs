import { readSkill } from "./skill-documents.mjs";
import { guideExcerpt, readMatch, searchSkillIndex, skillTerms, syncSkillIndex } from "./skill-index.mjs";

// Trusted built-in rules. External documents cannot supply regexes or dependencies.
const catalog = [
  {id:"goal-design",match:/(?:拟定?|起草|挑选?|选择|推荐|规划|设定|设置|制定|设计|打磨|细化|生成)\s*(?:下(?:一)?轮|下一|一|新|本轮|本次)?(?:个|条|项|份)?\s*(?:科研|研究|工程)?\s*(?:\/?goal\b|目标(?!检测|跟踪|函数|识别|路径|目录|位置|数量|参数|信号))|目标设计|下一(?:轮|个|步)研究方向|\b(?:goal (?:design|setting)|(?:draft|choose|refine|plan|set) (?:(?:a|the|my) )?(?:next )?goal)\b/iu},
  {id:"cuda-optimization",optIn:true,requires:["performance-analysis"],match:/\bcuda\b|内核性能|显存|访存/iu},
  {id:"numerical-validation",optIn:true,match:/误差|数值验证|精度|上界|浮点|量纲|\bnumerical\b/iu},
  {id:"ray-tracing-research",optIn:true,match:/射线追踪|射线跟踪|路径枚举|相干功率|时延扩展|\b(?:ray tracing|raysimgpu)\b/iu},
  {id:"paper-writing",optIn:true,match:/润色|(?:修改|修订)(?:毕业|小)?论文|论文写作|学术写作|撰写|改写|论文摘要|论文结论|统一术语|写作风格|\b(?:proofread|rewrite|manuscript)\b/iu},
  {id:"systematic-debugging",match:/调试|排查|报错|复现|修复|回归失败|根因|失败用例|\b(?:bug|debug|reproduce|fix|regression)\b/iu},
  {id:"code-review",match:/审查代码|代码审查|评审|审阅|审查变更|\breview\b/iu},
  {id:"result-verification",match:/验收|核对结果|测试结果|是否通过|独立检查|\b(?:verify|verification|acceptance)\b/iu},
  {id:"literature-evidence",match:/论文|文献|原页|引文|页码|\b(?:paper|pdf|arxiv)\b/iu},
  {id:"performance-analysis",match:/性能|内存|加速|吞吐|耗时|延迟|\b(?:performance|benchmark|latency|memory)\b/iu},
  {id:"experiment-design",match:/实验设计|设计实验|对照实验|控制变量|\bexperiment(?:al)? design\b/iu},
  {id:"codebase-exploration",match:/定位实现|调用链|查找文件|代码入口|项目结构|(?<!审)查代码|\b(?:codebase|entrypoint|find files)\b/iu},
  {id:"task-planning",match:/分解|子任务|跨模块|任务规划|拆解|制定计划|\b(?:planning|dependencies|subtasks?)\b/iu},
  {id:"context-routing",match:/上下文路由|选择技能|选择\s*skill|筛选上下文|\bcontext routing\b/iu},
];
const byId=new Map(catalog.map(entry=>[entry.id,entry]));
export const skillNames = Object.freeze([...byId.keys()]);
const enabledFor = (entry,enabled,disabled) =>
  !disabled.includes(entry.id) && (!entry.optIn || enabled.includes(entry.id));

function dependencies(entry,stack=[]) {
  if (!entry || stack.includes(entry.id)) throw Error("无效的内置 Skill 依赖");
  return [...new Set((entry.requires || []).flatMap(id=>[
    id,...dependencies(byId.get(id),[...stack,entry.id])
  ]))];
}
for (const entry of catalog) entry.requires=dependencies(entry);

async function loadGuide(entry,match) {
  const {id,requires=[],optIn=false}=entry;
  const doc=await readSkill(null,{id,external:false}).catch(()=>null);
  if (!doc) return {id,title:id,optIn,requires,available:false};
  return {...guideExcerpt(doc,match?.part),requires,optIn};
}

export async function skillRegistry() {
  const entries=await Promise.all(catalog.map(entry=>loadGuide(entry)));
  return entries.map(({guide,...info})=>info);
}

// Eligibility is determined before retrieval and independently of query text.
// Failed index reads may fall back to bundled rules, never to unapproved files.
export async function selectedSkills(question,enabled=[],disabled=[],options={}) {
  if (!question?.trim()) return [];
  const {ctx,external=false,builtinScope}=options;
  const text=question.normalize("NFKC");
  const candidates=new Map(),excluded=[];
  for (const entry of catalog) {
    if (![entry.id,...entry.requires].every(id=>(!builtinScope || builtinScope.includes(id)) &&
        enabledFor(byId.get(id),enabled,disabled))) {
      excluded.push(entry.id);
      continue;
    }
    const hit=text.match(entry.match);
    if (hit) candidates.set(entry.id,{entry,reason:"命中「"+hit[0].slice(0,48)+"」",priority:3});
    // Routine requests about evidence or testing must not prompt a change of goal.
    else if (entry.id==="context-routing" || entry.id==="goal-design") excluded.push(entry.id);
  }
  const size=skillTerms(text).length;
  if (ctx && size) {
    let matches=[];
    try {
      await syncSkillIndex(ctx.service.dir,skillNames);
      matches=await searchSkillIndex(ctx,text,{external,exclude:[...excluded,...disabled]});
    } catch { /* Admin inspection reports index failures; rules are still usable. */ }
    for (const match of matches) {
      const item=candidates.get(match.id);
      if (item) {
        item.match=match;
        continue;
      }
      const strong=match.hits.length>=Math.max(2,Math.ceil(Math.min(16,size)/4)) || match.hits.some(w=>w.length>=4) ||
        (size===1 && match.hits[0]===text.toLowerCase());
      if (!strong) continue;
      const entry=byId.get(match.id) || (match.external && {id:match.id,requires:[]});
      if (!entry) continue;
      const reason=(match.body?"正文":"名称或描述")+"命中「"+(match.bodyHits || match.metaHits).slice(0,3).join("、")+"」";
      candidates.set(match.id,{entry,reason,priority:match.score,match});
    }
  }

  const chosen=new Map(),loads=new Map();
  // Ratings never introduce a candidate or override eligibility. Resolve a
  // version only for matching rules with an explicit local preference.
  for(const candidate of candidates.values()) {
    const {entry,match}=candidate;
    const rating=options.ratings?.get(entry.id);
    if(!rating) continue;
    const guide=await (byId.has(entry.id)?loadGuide(entry,match):readMatch(ctx.service.dir,match));
    loads.set(entry.id,guide);
    if(guide?.available && guide.version===rating.version) candidate.rank=rating.prefer?1:-1;
  }
  for (const {entry,reason,match,rank} of [...candidates.values()].sort((a,b)=>(b.rank||0)-(a.rank||0)||b.priority-a.priority)) {
    if (chosen.has(entry.id)) continue;
    const group=[entry.id,...entry.requires].filter(id=>!chosen.has(id));
    if (chosen.size+group.length>3) continue;
    const guides=await Promise.all(group.map(id=>{
      if (!loads.has(id)) loads.set(id,byId.has(id)
        ? loadGuide(byId.get(id),candidates.get(id)?.match)
        : readMatch(ctx.service.dir,match));
      return loads.get(id);
    }));
    if (guides.some(g=>!g?.available)) continue;
    for (const g of guides) {
      chosen.set(g.id,{requires:[],...g,reason:g.id===entry.id ? reason : guides[0].title+" 所需",
        ...(g.id===entry.id && rank && {rank})});
    }
    if (chosen.size===3) break;
  }
  return [...chosen.values()];
}

// Local reviewed guidance is not a directory Skill. It has no executable
// content, tool grants, implicit dependencies or automatic delivery.
export function experienceSkill(record) {
  return {id:"experience-"+record.id,title:record.taskType,guide:record.method,version:record.hash,
    available:true,requires:[],source:record.evidence_id,revision:record.revision};
}
