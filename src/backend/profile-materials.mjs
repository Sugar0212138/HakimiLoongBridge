import {z} from "zod";
import {digest} from "./harness-profile.mjs";
import {redactText} from "./redactor.mjs";
import {locator} from "./profile-sources.mjs";
import {directions,publications,profileRoles,profileUses,suggestedSkills} from "../shared/profile-fields.mjs";

export const id=z.string().uuid();
export const stamp=z.string().regex(/^[\da-f]{64}$/);
const oneLine=(max=240)=>z.string().trim().min(1).max(max).refine(s=>!(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]|-----BEGIN |(?:密码|密钥|令牌|secret|token|password|authorization)\s*[:=：]/i.test(s)) && redactText(s)===s);
const text=oneLine();
const publicText=text.refine(s=>!/(?:https?:|file:|[\\<>`\[\]]|(?:job|turn|task|thread|session)[_-][a-z0-9-]+|\b[\da-f]{8}-[\da-f-]{27,}|[\w.+-]+@[\w.-]+|(?:^|\s)\/\S+|\d\s*(?:%|％|倍|×))/i.test(s));
const list=(schema,n)=>z.array(schema).max(n).refine(a=>new Set(a).size===a.length);
export const entrySchema=z.object({
  title:text,alias:publicText.or(z.literal("")).default(""),action:publicText,role:z.enum(Object.keys(profileRoles)),basis:text,
  collaborators:text,result:publicText.or(z.literal("")),limit:text,
  date:z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  skills:list(oneLine(48),12),reason:text,
  status:z.enum(Object.keys(publications)),authors:publicText.or(z.literal("")),
  uses:list(z.enum(Object.keys(profileUses)),3),
  refs:z.array(locator).min(1).max(5),
  experiment:z.object({name:oneLine(80),version:oneLine(80),receipt:oneLine(120),value:oneLine(80)}).strict().optional(),
  compare:z.boolean().default(false),
}).strict().superRefine((v,ctx)=>{
  const issue=message=>ctx.addIssue({code:"custom",message});
  if(!["none","software","external"].includes(v.status)&&!v.authors) issue("请按原始顺序填写作者");
  if(v.status==="external" && v.uses.length) issue("他人文献仅作本机背景");
  if(v.compare && (v.refs.length<2||v.refs.slice(0,2).some(r=>r.kind!=="file"))) issue("对照需要前两条独立文件依据");
  if(new Set(v.refs.map(r=>digest(r))).size!==v.refs.length) issue("依据重复");
});
export const targetSchema=z.object({
  direction:z.enum(Object.keys(directions)),use:z.enum(Object.keys(profileUses)),
  name:oneLine(80),requirements:z.array(oneLine(160)).min(1).max(32),
  template:z.boolean(),picks:z.array(z.object({id,revision:stamp,showResult:z.boolean(),showAlias:z.boolean().default(false),
    showAuthors:z.boolean().default(false),showMetrics:z.boolean().default(false)}).strict()).max(32)
}).strict().refine(t=>(t.direction==="phd")===(t.use==="academic") &&
  new Set(t.picks.map(p=>p.id)).size===t.picks.length);

const metric=z.object({mode:z.enum(["simulated","measured"]),receipt:oneLine(100),input:oneLine(100),device:oneLine(60),
  precision:oneLine(20),metric:oneLine(32),statistic:oneLine(30),unit:oneLine(16),toolchain:oneLine(60),
  repeats:z.number().int().positive(),correct:z.literal(true),amount:z.number().positive().finite()}).strict();
export function compareMetrics(views) {
  const parse=v=>{
    try { return metric.parse(JSON.parse(v.excerpt)); }
    catch { throw Error("请核对两条测量记录格式、正确性检查和非零基线"); }
  };
  const [l,r]=views.slice(0,2).map(parse);
  if(l.receipt===r.receipt || Object.keys(l).some(k=>!["amount","receipt"].includes(k)&&l[k]!==r[k]))
    throw Error("两份测量回执重复或实验条件不一致");
  const delta=(r.amount-l.amount)/l.amount*100;
  if(!Number.isFinite(delta)) throw Error("测量范围不可比较");
  const sentence=(l.mode==="simulated"?"模拟":"实测")+"项目结果，"+l.device+" 上的 "+l.metric+"（"+l.statistic+"）从 "+
    l.amount+" "+l.unit+" 到 "+r.amount+" "+l.unit+"，变化 "+(delta>0?"+":"")+delta.toFixed(2)+"%";
  if(!publicText.safeParse(sentence.split("，变化 ")[0]).success) throw Error("请核对测量字段");
  return {sentence,calculation:"("+r.amount+" − "+l.amount+") / "+l.amount+" × 100%，保留两位小数",
    identity:digest([l.receipt,r.receipt]),value:digest([l,r])};
}

// Group shared receipts, not repository names. Different local names for the
// same skill stay editable; suggestions never write the accepted relation.
export function identity(entry,proofs,comparison) {
  const x=entry.experiment;
  if(comparison) return comparison;
  if(x) return {identity:digest([x.name,x.version,x.receipt]),value:digest(x.value)};
  const common=proofs.find(p=>p.group);
  return {identity:common?.group||proofs[0].version};
}

const normalize=s=>s.toLowerCase().replace(/\s+/g,"");
export function matchRequirement(requirement,skills) {
  const q=normalize(requirement);
  return skills.some(k=>q.includes(normalize(k))||suggestedSkills(requirement).includes(k));
}
