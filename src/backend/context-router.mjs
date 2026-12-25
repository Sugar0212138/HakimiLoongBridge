import { selectedSkills } from "./harness-skills.mjs";
import { searchMemory } from "./project-memory.mjs";

const generic=new Set(("the and for how what check please this that from with only about 你好 您好 谢谢 今天 怎么 怎么样 请问 这个 那个 这些 " +
  "进行 如何 请帮 帮我 我们 需要 根据 现有 当前 核对 检查 结果 是否 本轮 要求 解释 复核 分析 相关 对比 以及 使用 问题 " +
  "说明 进展 任务 情况 继续 状态 下一步 事项 未决 能否 控制 支撑 研究 一下").split(/\s+/));
const scientific=/非相干功率|非相干|相干功率|误差上界|上界|时延扩展|射线追踪|路径枚举|数值验证|浮点误差|控制变量|公式|访存|显存|精度|误差|功率|式\s*\(\d+\)/gu;
let segmenter;

// Keep identifiers and quoted phrases intact. Segment Chinese locally, with a
// small fallback for Node builds that lack the Intl dictionary.
export function queryTerms(question) {
  const text=question.normalize("NFKC").toLowerCase();
  const terms=new Set();
  function add(word) {
    if (word.length>=2 && word.length<=64 && !generic.has(word) && !/^\d+$/.test(word)) terms.add(word);
  }
  for (const [,phrase] of text.matchAll(/["“《「]([^\s"”》」]{2,64})["”》」]/gu)) add(phrase);
  for (const [word] of text.matchAll(/[a-z0-9]+(?:[_.-][a-z0-9]+)*/gu)) add(word);
  for (const [term] of text.matchAll(scientific)) add(term.replace(/\s/g,""));
  for (const [token] of text.matchAll(/\p{Script=Han}+/gu)) {
    if (terms.size>=16) break;
    if (token.length<=4) add(token);
    if (Intl.Segmenter) {
      segmenter??=new Intl.Segmenter("zh",{granularity:"word"});
      for (const part of segmenter.segment(token)) {
        if (part.isWordLike && !(part.segment==="相干" && token[part.index-1]==="非")) add(part.segment);
        if (terms.size>=16) break;
      }
    } else add(token);
  }
  return [...terms].filter(w=>w!=="相干" || !text.includes("非相干")).slice(0,8);
}

// Task recommendations never consider private records, records pinned to
// other tasks or another turn's text. Project-wide MCP queries retain their
// existing per-caller access checks and do not include task-specific state.
export async function routeQuestion(ctx,question,{task=false,local=false,exclude=[],omitNotes=false,builtinScope,ratings}={}) {
  if (!question?.trim()) return {skills:[],notes:[]};
  const skills=await selectedSkills(question,ctx.policy.skills,ctx.policy.disabledSkills,{ctx,external:task,builtinScope,ratings});
  if (omitNotes || (!local && !ctx.policy.shareMemory)) return {skills,notes:[]};
  const terms=queryTerms(question);
  if (!terms.length) return {skills,notes:[]};
  const find=words=>searchMemory(ctx,{query:words.join(" "),limit:12,local,
    shareableOnly:task,recommend:true,exclude});
  let candidates=await find(terms);
  // Trigram FTS cannot index two-character terms. In mixed questions let
  // them improve ranking first; only scan for them if indexed matches fail.
  const short=terms.filter(w=>Array.from(w).length<3);
  if (short.length && short.length<terms.length && !candidates.some(n=>n.usable)) {
    candidates=await find(short);
  }
  const notes=[];
  for (const n of candidates) {
    if (!n.usable) continue;
    const text=[n.title,n.body,n.source,...n.files].join(" ").normalize("NFKC").toLowerCase();
    const matches=terms.filter(w=>text.includes(w));
    if (!matches.length) continue;
    notes.push({...n,reason:"命中「"+matches.slice(0,3).join("、")+"」"});
    if (notes.length===(task?3:4)) break;
  }
  return {skills,notes};
}
