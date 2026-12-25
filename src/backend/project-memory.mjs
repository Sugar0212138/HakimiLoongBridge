import path from "node:path";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { digest, keySchema, pathSchema, denied } from "./harness-profile.mjs";
import { inspectPath } from "./project-reader.mjs";
import { redactText } from "./redactor.mjs";
import { now,readJSON } from "./storage.mjs";

const brief = z.string().trim().min(1).max(180);
const version = z.string().trim().min(1).max(128);
const labels = z.record(keySchema,z.union([brief,z.number().finite(),z.boolean()])).refine(o=>Object.keys(o).length<=32);
export const Conditions=z.object({
  mode:z.enum(["simulated","gpu","cpu"]),device:brief,driver:brief,compiler:brief,flags:brief,
  precision:brief,warmup:z.number().int().nonnegative().max(100000),synchronization:brief,
  repeats:z.number().int().min(3).max(1000),
  path_set:z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();
const protocol=Conditions.extend({
  hypothesis:brief,reference_version:version,tolerance:z.number().finite().nonnegative(),
  max_error:z.number().finite().nonnegative(),variation:z.number().finite().nonnegative().nullable(),
  samples:z.array(z.number().positive().finite()).max(1000),raw_hash:version,
  axis:keySchema,axis_value:z.union([z.number().finite(),keySchema]),baseline_id:keySchema,decision:brief,requirement_ids:z.array(keySchema).max(48).optional()
}).strict();
const claim=z.object({type:z.enum(["figure","table","equation","claim"]),locator:brief,
  experiments:z.array(keySchema).min(1).max(16)}).strict();
export const ExperimentSchema = z.object({
  name:brief,code_version:version,input_version:version,environment:labels,parameters:labels,
  metrics:z.array(z.object({name:brief,value:z.number().finite(),unit:brief}).strict()).max(40),
  protocol:protocol.optional(),
  outcome:z.enum(["passed","failed","timeout","incomplete"]),evidence:brief,
}).strict().refine(r=>new Set(r.metrics.map(m=>m.name)).size===r.metrics.length,"指标名称不能重复");
export const MemoryInputSchema = z.object({
  kind:z.enum(["project","decision","failure","experiment"]),title:brief,
  body:z.string().trim().min(1).max(3000),source:z.string().trim().min(1).max(300),
  confirmed:z.boolean().default(false),version:version.optional(),
  files:z.array(pathSchema).max(16).default([]),experiment:ExperimentSchema.optional(),claim:claim.optional(),
}).strict().refine(v=>!v.claim || v.kind==="decision","论文关联请保存为决定").refine(v=>(v.kind==="experiment")===!!v.experiment,"实验记录需要条件、指标和结果引用")
  .refine(v=>!v.experiment || !v.version || v.version===v.experiment.code_version,
    "适用版本与实验的代码版本不一致，请核对或清空适用版本");
export const memoryFields = {
  query:z.string().trim().min(1).max(200).optional(),version:version.optional(),
  limit:z.number().int().positive().max(20).default(6),
};

async function database(ctx,write,fn) {
  const file=path.join(ctx.folder,"memory.sqlite");
  if (!write && !await fs.stat(file).catch(()=>null)) return [];
  let sqlite;
  try {sqlite=await import("node:sqlite");}
  catch {throw Error("项目记忆需要支持 node:sqlite 的 Node 或桌面版 Bridge");}
  if (write) await fs.mkdir(ctx.folder,{recursive:true});
  const db=new sqlite.DatabaseSync(file,{readOnly:!write});
  try {
    db.exec("PRAGMA busy_timeout=3000");
    if (write) {
      db.exec("PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON");
      db.exec("CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY, owner TEXT, kind TEXT, name TEXT, version TEXT, modified TEXT, item TEXT NOT NULL)");
      db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS idx USING fts5(id UNINDEXED, body, tokenize='trigram')");
      db.exec("BEGIN IMMEDIATE");
    }
    const out=fn(db);
    if (write) db.exec("COMMIT");
    return out;
  } catch (err) {
    if (write) {try { db.exec("ROLLBACK"); } catch {}}
    throw err;
  } finally { db.close(); }
}

export async function saveMemory(ctx,input,{id,expected,owner=null,generated=false,privateOnly=false}={}) {
  const entry=MemoryInputSchema.parse(input);
  const refs=[];
  for (const file of entry.files) {
    const info=await inspectPath(ctx,file);
    refs.push({path:info.rel,version:info.version});
  }
  const stamp=now();
  if (id) keySchema.parse(id);
  return database(ctx,true,db=>{
    const old=id && db.prepare("SELECT owner,item FROM notes WHERE id=?").get(id);
    if (old && generated) return JSON.parse(old.item);
    if (id && !generated && (!old || JSON.parse(old.item).revision!==expected)) throw Error("记录已变化，请重新读取");
    const prior=old && JSON.parse(old.item);
    const dependencies=entry.claim?.experiments.map(id=>{
      const found=db.prepare("SELECT item FROM notes WHERE id=? AND kind='experiment'").get(id);
      if (!found) throw Error("实验不存在，请重新核对论文引用");
      const record=JSON.parse(found.item);
      return {id,revision:record.revision,evidence:record.experiment.evidence};
    });
    const item={...entry,id:id || "memo-"+randomUUID(),created_at:prior?.created_at || stamp,updated_at:stamp,
      revision:(prior?.revision||0)+1,refs,...(generated && {confirmed:false}),
      ...(dependencies && {dependencies}),
      ...((dependencies || prior?.privateOnly || privateOnly) && {privateOnly:true})};
    const label=entry.experiment?.name || null;
    const text=[entry.title,entry.body,entry.source,label,...entry.files].filter(Boolean).join(" ");
    db.prepare("INSERT OR REPLACE INTO notes VALUES (?,?,?,?,?,?,?)").run(item.id,old?.owner ?? owner,entry.kind,label,
      entry.version || entry.experiment?.code_version || null,stamp,JSON.stringify(item));
    db.prepare("DELETE FROM idx WHERE id=?").run(item.id);
    db.prepare("INSERT INTO idx(id,body) VALUES (?,?)").run(item.id,text);
    return item;
  });
}
export async function deleteMemory(ctx,id,expected) {
  keySchema.parse(id);
  return database(ctx,true,db=>{
    const old=db.prepare("SELECT item FROM notes WHERE id=?").get(id);
    if (!old || JSON.parse(old.item).revision!==expected) throw Error("记录已变化，请重新读取");
    db.prepare("DELETE FROM idx WHERE id=?").run(id);
    db.prepare("DELETE FROM notes WHERE id=?").run(id);
    return {id,deleted:true};
  });
}
const quoteFts = s => '"'+s.replaceAll('"','""')+'"';
function sanitize(ctx,value) {
  if (Array.isArray(value)) return value.map(v=>sanitize(ctx,v));
  if (value && typeof value==="object") return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,sanitize(ctx,v)]));
  return typeof value==="string" ? redactText(value,{projectRoot:ctx.root,extraSecrets:ctx.service.getSecrets?.()||[],maxChars:3000}) : value;
}
export async function rawMeasurement(ctx,ref,id,hash) {
  if(!/^(simulated|cpu|gpu)\/[a-zA-Z0-9][\w-]{0,95}\/run-[\da-f]{32}$/.test(ref) || !ref.endsWith("/"+id)) return null;
  const data=await readJSON(path.join(ctx.folder,"research",ref+".json"),null).catch(()=>null);
  return data?.id===id && data.hash===hash && data.raw && digest(data.raw)===hash ? data:null;
}
async function view(ctx,record,{local,version}) {
  let stale=false,unknown=false,unconfirmed=false;
  if (record.experiment?.protocol) {
    const raw=await rawMeasurement(ctx,record.experiment.evidence,record.id,record.experiment.protocol.raw_hash);
    if (!raw || raw.experiment_hash!==digest(record.experiment) || digest(record.refs)!==digest(raw.files)) stale=true;
  }
  const tag=record.version || record.experiment?.code_version;
  if (version && tag && tag!==version) stale=true;
  if (record.experiment && record.version && record.version!==record.experiment.code_version) stale=true;
  if (!record.refs.length && !record.dependencies?.length && (!tag || !version)) unknown=true;
  for (const ref of record.dependencies || []) {
    const [source]=await searchMemory(ctx,{id:ref.id,local,kind:"experiment",limit:1});
    if (!source || source.revision!==ref.revision || source.validity==="stale") stale=true;
    else if (source.validity==="unknown") unknown=true;
    if(!source?.confirmed) unconfirmed=true;
  }
  for (const ref of record.refs) {
    try { if ((await inspectPath(ctx,ref.path)).version!==ref.version) stale=true; }
    catch {stale=true;}
  }
  const validity=stale?"stale":unknown?"unknown":"current";
  const item={...record,validity,usable:record.confirmed && !unconfirmed && validity==="current",
    ...(unconfirmed && {unconfirmed_sources:true})};
  if (local) return item;
  const {refs,...remote}=item;
  return sanitize(ctx,remote);
}

// Each registration owns its own database. Automatic failure notes are visible
// to the originating caller only. Shared local notes require an explicit grant.
export async function searchMemory(ctx,{query,version,kind,experiment,limit=6,local=false,id,shareableOnly=false,recommend=false,exclude=[]}={}) {
  if (!local && !ctx.policy.shareMemory) throw denied("本项目未启用共享记忆");
  const rows=await database(ctx,false,db=>{
    const args=[],conditions=[];
    const where=(sql,...values)=>{conditions.push(sql);args.push(...values);};
    if (!local) where("(owner IS NULL OR owner=?) AND json_extract(item,'$.privateOnly') IS NOT 1",ctx.principal.id);
    if (shareableOnly) where("owner IS NULL AND json_extract(item,'$.privateOnly') IS NOT 1");
    if (recommend) {
      where("json_extract(item,'$.confirmed')=1 AND json_array_length(item,'$.refs')>0");
      if (exclude.length) where("notes.id NOT IN (SELECT value FROM json_each(?))",JSON.stringify(exclude));
    }
    if (kind) where("kind=?",kind);
    if (experiment) where("name=?",experiment);
    if (id) where("notes.id=?",id);
    if (kind==="experiment" && version) where("version=?",version);
    let from="notes",order="modified DESC";
    if (query?.trim()) {
      const words=query.trim().split(/\s+/).slice(0,10);
      from="notes JOIN idx ON notes.id=idx.id";
      const indexed=words.filter(w=>Array.from(w).length>=3);
      if (indexed.length && (recommend || indexed.length===words.length)) {
        where("idx MATCH ?",indexed.map(quoteFts).join(" OR "));
        order="rank, modified DESC";
      } else where("("+words.map(()=>"instr(lower(idx.body),lower(?))>0").join(" OR ")+")",...words);
      // Rank before checking source files. Only a bounded shortlist incurs
      // filesystem reads, even for a broad two-character Chinese keyword.
      if (recommend) {
        order="("+words.map(()=>"CASE WHEN instr(lower(idx.body),lower(?))>0 THEN 1 ELSE 0 END").join("+")+
          ") DESC, "+order+", notes.id";
        args.push(...words);
      }
    }
    const sql="SELECT item FROM "+from+(conditions.length?" WHERE "+conditions.join(" AND "):"")+" ORDER BY "+order+" LIMIT ?";
    return db.prepare(sql).all(...args,Math.min(50,Math.max(1,limit))).map(r=>JSON.parse(r.item));
  });
  return Promise.all(rows.map(r=>view(ctx,r,{local,version})));
}
function conditionDiff(a,b) {
  return [...new Set([...Object.keys(a),...Object.keys(b)])].filter(key=>a[key]!==b[key]);
}
export async function compareExperiments(ctx,{left_id,right_id,local=false}) {
  if (left_id===right_id) throw Error("请选择两次不同的实验");
  const rows=await Promise.all([left_id,right_id].map(async id=>(await searchMemory(ctx,{id,local,kind:"experiment",limit:1}))[0]));
  if (rows.some(r=>!r)) throw denied("未找到获准查看的两次实验");
  return compareExperimentRows(rows);
}
export function compareExperimentRows(rows) {
  const [left_id,right_id]=rows.map(r=>r.id);
  const [left,right]=rows.map(r=>r.experiment);
  const differences=[];
  if (left.name!==right.name) differences.push("experiment");
  if (left.input_version!==right.input_version) differences.push("input_version");
  for (const k of ["environment","parameters"]) {
    differences.push(...conditionDiff(left[k],right[k]).map(field=>k+"."+field));
    if (!Object.keys(left[k]).length || !Object.keys(right[k]).length) differences.push("unspecified_"+k);
  }
  if (left.protocol || right.protocol) {
    if (!left.protocol || !right.protocol) differences.push("missing_protocol");
    else {
      for (const k of [...Object.keys(Conditions.shape),"reference_version","tolerance","axis","baseline_id"])
        if (left.protocol[k]!==right.protocol[k]) differences.push("protocol."+k);
      for(const run of [left,right]) if (run.protocol.max_error>run.protocol.tolerance ||
        run.protocol.samples.length!==run.protocol.repeats) differences.push("invalid_samples");
    }
  }
  if (rows.some(r=>r.validity==="stale")) differences.push("stale");
  if (rows.some(r=>!r.confirmed)) differences.push("unconfirmed");
  if (rows.some(r=>r.experiment.outcome!=="passed")) differences.push("incomplete_or_failed");
  const metrics=[...new Set([...left.metrics,...right.metrics].map(m=>m.name))].map(name=>{
    const a=left.metrics.find(m=>m.name===name),b=right.metrics.find(m=>m.name===name);
    const mismatch=!a || !b?"missing":a.unit!==b.unit?"unit":null;
    const comparable=!differences.length && !mismatch;
    return {name,left:a || null,right:b || null,comparable,mismatch,...(comparable && {delta:b.value-a.value})};
  });
  const validity=rows.map(r=>r.validity);
  return {left_id,right_id,versions:[left.code_version,right.code_version],differences,metrics,validity,
    comparison_basis:"recorded_conditions",
    ...(validity.includes("unknown") && {warning:"部分记录没有可核对的关联文件。差值仅按已记录条件计算，请回查原始证据。"}),
    comparable:metrics.length>0 && metrics.every(m=>m.comparable),evidence:[left.evidence,right.evidence]};
}
export async function recordFailure(ctx,order,row) {
  // Unconfigured old profiles keep the original opt-in behavior.
  if (!(ctx.policy.saveFailures ?? ctx.policy.shareMemory) || row.status!=="failed") return;
  const req=order.changeRequest;
  const labels=row.checks.filter(c=>c.status==="failed").map(c=>c.id+" "+(c.failures || []).join(", ")).join("\n");
  const item={kind:"failure",title:order.title.slice(0,170),body:[row.category,labels,req.hypothesis,row.next].filter(Boolean).join("\n").slice(0,2800),
    source:row.job_id+" / "+row.evidence_id,version:row.version,files:order.scopeFiles.slice(0,16)};
  await saveMemory(ctx,item,{id:"failure-"+digest([row.job_id,row.evidence_id]).slice(0,32),
    owner:ctx.principal.id,generated:true,privateOnly:!ctx.policy.shareMemory});
}
