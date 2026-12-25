import path from "node:path";
import {randomUUID} from "node:crypto";
import {z} from "zod";
import {checkSharedFields,roomId} from "./collaboration-room.mjs";
import {digest,relativePath} from "./harness-profile.mjs";
import {readProjectFile,inspectPath} from "./project-reader.mjs";
import {atomicJSON,readJSON} from "./storage.mjs";

const short=z.string().trim().min(1).max(240);
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const pos=z.number().int().min(1).max(1000000);
const measurement=z.object({mode:z.enum(["simulated","measured"]),input:hash,receipt:short,device:short,toolchain:short,
  metric:short,statistic:short,amount:z.number().finite(),unit:short,direction:z.enum(["lower","higher"]),
  exit:z.number().int().min(-1).max(65535)}).strict();
const citation={
  source:roomId,requirement:short,question:short,path:z.string().max(400),
  start:pos,end:pos.optional(),shareQuote:z.boolean(),claim:short,limit:short,
  type:z.enum(["code","test","paper","contribution"]),experiment:short.optional(),experimentVersion:short.optional(),
  value:short.optional(),contribution:short.optional(),basis:short.optional(),
  measurement:measurement.optional(),expires:z.number().int().safe().positive(),
};
export const evidenceOps=op=>[
  op("offer",citation),op("approve",{...citation,confirm:hash}),
  op("trace",{reference:roomId}),op("revoke",{reference:roomId}),
];

async function prepare(env,a) {
  const {s,ctx,bytes,data}=await env.resolve(a.source);
  const pdf=/\.pdf$/i.test(a.path);
  if(!s.paths.includes(a.path) || !env.goal.requirements.includes(a.requirement) ||
      pdf && a.end || a.end && (a.end<a.start || a.end-a.start>19)) throw Error("需指定已授权文件、验收项和有效的页码或行号");
  if(Boolean(a.experiment)!==Boolean(a.experimentVersion) || Boolean(a.basis)!==Boolean(a.contribution))
    throw Error("请同时提供实验与版本、贡献与依据");
  if(a.expires<=Date.now()) throw Error("授权已过期");
  if(a.measurement && (a.type!=="test" || !s.commit || !a.experiment || env.goal.purpose!=="research"))
    throw Error("请为科研测试记录填写来源实验和版本");
  if(a.measurement) for(const text of Object.values(a.measurement).filter(v=>typeof v==="string"))
    checkSharedFields({text},{projectRoot:ctx.root,extraSecrets:ctx.service.getSecrets?.()||[]});
  const locator=pdf?{page:a.start}:{start_line:a.start,end_line:a.end??a.start};
  const rel=relativePath(a.path);
  const file=data.files.find(f=>f.path===rel);
  if(!file) throw Error("文件未列入当前来源清单，请重新核对");
  const key=digest([s.registration,s.grant,s.version,a.question,a.path,locator,"excerpt-2"]);
  const cache=path.join(ctx.folder,"objective-cache",key+".json");
  let excerpt=await readJSON(cache,null);
  const cached=!!excerpt;
  if(!cached) {
    const result=await readProjectFile(ctx,{path:a.path,version:file.stat,...locator});
    if(pdf && result.paper_version!==file.hash) throw Error("PDF 版本已变化，请重新核对");
    if(!result.text?.trim()) throw Error("没有可用文本，请在原项目核对原页");
    excerpt={text:result.text.slice(0,480),shortened:result.text.length>480 || !!result.truncated,
      end:result.end_line};
  }
  const {kind,confirm,...fields}=a;
  for(const text of Object.values(fields).filter(v=>typeof v==="string")) {
    checkSharedFields({text},{projectRoot:ctx.root,extraSecrets:ctx.service.getSecrets?.()||[]});
  }
  await ctx.recheck();
  const info=await inspectPath(ctx,a.path);
  if(info.version!==file.stat) throw Error("资料已变化，请重新核对");
  if(!cached) await atomicJSON(cache,excerpt);
  const grant={...fields,owner:env.grant,purpose:env.goal.purpose,version:s.version,sourceGrant:s.grant,
    locator:pdf?"p."+a.start:"L"+a.start+"–"+excerpt.end,alias:s.alias,commit:s.commit,
    quote:a.shareQuote?excerpt.text:undefined,shortened:excerpt.shortened};
  const stamp=digest(grant);
  const {owner,sourceGrant,...preview}=grant;
  return {grant,preview:{...preview,recipient:env.goal.goal,confirm:stamp,cached,bytesRead:bytes+(cached?0:info.bytes),
    reads:cached?0:1,localPreview:excerpt.text}};
}
export async function checkReference(env,r) {
  if(r.revoked) return "revoked";
  if(r.expires<=Date.now()) return "expired";
  if(r.owner!==env.grant || r.purpose!==env.goal.purpose || r.revision!==env.goal.revision) return "scope";
  try {
    const {s,ctx}=await env.resolve(r.source);
    if(s.version!==r.version || s.grant!==r.sourceGrant) return "changed";
    await ctx.recheck();
  } catch {return "changed";}
  return "active";
}
function deliver(r) {
  const {owner,sourceGrant,confirm,id,revision,...visible}=r;
  return visible;
}
export async function evidenceAction(env,a) {
  const {g,save}=env;
  if(a.kind==="offer" || a.kind==="approve") {
    const {grant,preview}=await prepare(env,a);
    if(a.kind==="offer") return preview;
    if(a.confirm!==preview.confirm || grant.expires<=Date.now()) throw Error("预览已变化，请重新核对");
    let item=g.references.find(r=>r.confirm===a.confirm);
    if(item?.revoked) throw Error("原授权已撤销");
    if(!item) {
      item={...grant,reference:randomUUID(),confirm:a.confirm,at:Date.now()};
      g.references.push(item);
      await save();
    }
    return {reference:item.reference,version:item.version};
  }
  const r=g.references.find(r=>r.reference===a.reference);
  if(!r) throw Error("没有此引用");
  if(a.kind==="revoke") {
    r.revoked??=Date.now();
    await save();
    return {reference:r.reference,status:"revoked"};
  }
  const status=await checkReference(env,r);
  if(status!=="active") return {reference:r.reference,status};
  return {status,...deliver(r)};
}
export async function matrix(env) {
  const active=[],unavailable=[];
  for(const r of env.g.references) {
    const status=await checkReference(env,r);
    if(status==="active") active.push(r);
    else unavailable.push({reference:r.reference,status});
  }
  await env.owner.recheck();
  const cutoff=Date.now();
  for(const r of active) if(r.expires<=cutoff) unavailable.push({reference:r.reference,status:"expired"});
  const rows=env.goal.requirements.map(requirement=>{
    const groups=new Map();
    for(const r of active.filter(r=>r.requirement===requirement && r.expires>cutoff)) {
      const key=r.experiment?digest([r.experiment,r.experimentVersion]):r.reference;
      if(!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(deliver(r));
    }
    const evidence=[...groups.values()].map(references=>({references,
      conflict:new Set(references.map(r=>r.value).filter(Boolean)).size>1}));
    const conflict=evidence.some(e=>e.conflict);
    return {requirement,evidence,count:evidence.length,status:conflict?"conflict":evidence.length?"review":"gap"};
  });
  return {rows,unavailable,bytes:Buffer.byteLength(JSON.stringify({rows,unavailable}))};
}
