// Private desktop API. No tool registration, snapshots or model messages.
import path from "node:path";
import {randomUUID} from "node:crypto";
import {existsSync} from "node:fs";
import {z} from "zod";
import {digest,projectFolder} from "./harness-profile.mjs";
import {redactText} from "./redactor.mjs";
import {discover,origin,resolveProof} from "./profile-sources.mjs";
import {database,transaction,rememberEvents,dismiss,item,putItem,affected,search,abilities,profileFile} from "./profile-store.mjs";
import {entrySchema,targetSchema,id,stamp,identity,compareMetrics,matchRequirement} from "./profile-materials.mjs";
import {specialistHost} from "./specialist-plugins.mjs";

const op=(kind,fields={})=>z.object({op:z.literal(kind),...fields}).strict();
const reg={reg:stamp};
const live={id,revision:stamp};
const edit={id,expected:stamp.nullable()};
const offset=z.number().int().min(0).max(1000000).default(0);
const capture=z.array(z.enum(["writing","order","delivery","reference"])).max(4);
const operations=z.discriminatedUnion("op",[
  op("projects"),op("configure",{...reg,expected:stamp.nullable(),enabled:z.boolean(),events:capture}),
  op("purge",{...reg,confirm:stamp.optional()}),
  op("history",{...reg,after:z.number().int().nonnegative(),offset,confirm:stamp.optional()}),
  op("clues",{...reg,offset}),op("dismiss",{...reg,group:stamp}),op("inspect",{...reg,clue:stamp}),
  op("offer",{...reg,...edit,entry:entrySchema}),op("save",{ticket:id,confirmed:z.literal(true)}),
  op("list",{regs:z.array(stamp).max(128),offset,query:z.string().max(80).default(""),skill:z.string().max(48).default(""),includeStopped:z.boolean().optional()}),
  op("abilities",{regs:z.array(stamp).max(128),offset}),op("detail",{id}),
  op("suggest",{regs:z.array(stamp).max(128),use:z.enum(["resume","academic","interview"]),requirements:z.array(z.string().max(160)).min(1).max(32)}),
  op("stop",live),op("delete",{...live,confirmed:z.literal(true)}),
  op("target",{...edit,target:targetSchema}),op("targets",{offset}),op("open",{id}),op("forget",live),
  op("preview",live),op("release",{ticket:id,confirmed:z.literal(true)}),
  op("checkpoint",{...reg,confirmed:z.literal(true)}),op("restore",{...reg,confirmed:z.literal(true)}),
]);
const changed=()=>{throw Error("来源、许可或修订已变化，请重新核对");};
const next=()=>digest(randomUUID());
const parseTarget=r=>{
  if(!r) throw Error("未找到该目标");
  return {id:r.id,revision:r.revision,target:JSON.parse(r.body)};
};
const row=(db,reg)=>db.prepare("SELECT * FROM sources WHERE reg=?").get(reg);
function same(db,source) {
  const current=row(db,source.registration);
  if(!current?.grantId||current.revision!==source.revision||current.grantId!==source.grant) changed();
}
const config=(db,reg)=>row(db,reg)?.revision||null;

export function createProfile(env) {
  const {dir}=env.service;
  const read=fn=>database(dir,fn);
  const write=fn=>transaction(dir,fn);
  const tickets=new Map();
  function issue(data) {
    const token=randomUUID();
    if(tickets.size>=32) tickets.delete(tickets.keys().next().value);
    tickets.set(token,{...data,until:Date.now()+300000});
    return token;
  }
  function take(key,kind) {
    const t=tickets.get(key);
    tickets.delete(key);
    if(!t||t.kind!==kind||t.until<=Date.now()) throw Error("请重新预览");
    return t;
  }
  async function source(reg) {
    const r=read(db=>row(db,reg));
    if(!r?.grantId) changed();
    const result=await origin(env,r.project,reg);
    if(result.grant!==r.grantId) changed();
    return {...result,revision:r.revision,events:JSON.parse(r.events)};
  }
  async function projects() {
    const registry=await env.service.projects.list();
    const current=read(db=>registry.map(p=>{
      const reg=path.basename(projectFolder(dir,p)),r=row(db,reg);
      return {project:p.id,reg,enabled:!!r?.grantId,revision:r?.revision||null,events:r?JSON.parse(r.events):[]};
    }));
    const remaining=read(db=>db.prepare("SELECT reg,revision FROM sources").all());
    for(const r of remaining) if(!current.some(p=>p.reg===r.reg))
      current.push({...r,project:"已移除的登记 · "+r.reg.slice(0,8),retired:true,enabled:false,events:[]});
    return current;
  }
  async function proofSet(src,entry) {
    const proofs=[],views=[];
    for(const ref of entry.refs) {
      const {proof,view}=await resolveProof(env,src,ref);
      proofs.push(proof);views.push(view);
    }
    const comparison=entry.compare?compareMetrics(views):undefined;
    const key=identity(entry,proofs,comparison);
    return {views,proofs,comparison,identity:key.identity,value:key.value};
  }
  async function review(a) {
    const src=await source(a.reg);
    const {refs,...fields}=a.entry;
    const content=JSON.stringify(fields);
    if(redactText(content,{maxChars:0,projectRoot:src.ctx.root,extraSecrets:env.service.getSecrets?.()||[]})!==content)
      throw Error("请移除凭据和本机路径");
    const result=await proofSet(src,a.entry);
    const old=read(db=>a.expected?item(db,a.id):null);
    if(old&&(old.reg!==a.reg||old.revision!==a.expected)) changed();
    const body={id:a.id,reg:a.reg,entry:a.entry,expected:a.expected};
    return {src,...result,body,seal:digest([body,src.revision,result.proofs])};
  }
  async function detail(id) {
    const r=read(db=>item(db,id));
    const src=await source(r.reg);
    try {
      const proof=await proofSet(src,r.entry);
      const valid=digest(proof.proofs)===digest(r.proofs);
      return {...r,project:src.project,valid,views:proof.views,comparison:proof.comparison};
    } catch {return {...r,project:src.project,valid:false,views:[]};}
  }
  async function draft(a) {
    const host=specialistHost(dir,{source:"profile",coreOnly:env.coreOnly});
    try {
      const {generation}=await host.admission("materials.compose");
      return await composeDraft(a,host,generation);
    } finally {await host.close();}
  }
  async function composeDraft(a,host,generation) {
    const readTarget=()=>read(db=>parseTarget(db.prepare("SELECT * FROM drafts WHERE id=?").get(a.id)));
    const {revision,target}=readTarget();
    if(a.revision!==revision) changed();
    const invalid=[],valid=[],sources=new Map();
    for(const pick of target.picks) {
      try {
        const r=read(db=>item(db,pick.id));
        if(r.revision!==pick.revision||!r.active) throw Error("贡献已修订或停用");
        if(!r.entry.uses.includes(target.use)||r.entry.status==="external") throw Error("用途未授权");
        if(!sources.has(r.reg)) sources.set(r.reg,await source(r.reg));
        const proof=await proofSet(sources.get(r.reg),r.entry);
        if(digest(proof.proofs)!==digest(r.proofs)) changed();
        if(r.entry.refs.every(p=>p.kind==="reference")) throw Error("临时引用须补充独立授权的原始依据");
        valid.push({...r,comparison:proof.comparison,choice:pick});
      } catch(e) { invalid.push({id:pick.id,message:"原贡献或用途需复核 · "+e.message}); }
    }
    const conflicts=new Set();
    read(db=>{
      for(const src of sources.values()) same(db,src);
      for(const r of valid) {
        if(item(db,r.id).revision!==r.revision) changed();
        if(r.value&&db.prepare("SELECT 1 FROM items WHERE resultId=? AND amount<>? AND active=1 LIMIT 1").get(r.identity,r.value)) conflicts.add(r.identity);
      }
    });
    if(readTarget().revision!==revision) changed();
    for(const r of valid) if(conflicts.has(r.identity)) invalid.push({id:r.id,message:"同一结果存在冲突数值"});
    const items=valid.filter(r=>!conflicts.has(r.identity));
    const result=await host.invoke("materials.compose",{target,items});
    if((await host.admission("materials.compose")).generation!==generation)changed();
    if(readTarget().revision!==revision)changed();
    read(db=>{
      for(const src of sources.values())same(db,src);
      for(const r of items)if(item(db,r.id).revision!==r.revision)changed();
    });
    const seal=digest([generation,revision,result.body,target.picks,[...sources.values()].map(s=>s.revision)]);
    return {...result,invalid,seal};
  }

  async function run(input) {
    const parsed=operations.safeParse(input);
    if(!parsed.success) {
      const first=parsed.error.issues[0];
      throw Error("请核对档案字段 "+first.path.join(".")+"。"+(first.code==="custom" && first.message!=="Invalid input"?first.message:"请填写必需项，避免路径、凭据或未经核实的百分比。"));
    }
    const a=parsed.data;
    if(a.op==="projects") return projects();
    if(a.op==="purge") return write(db=>{
      // Erasing local copies must not require restoring a withdrawn grant.
      const items=db.prepare("SELECT id,revision FROM items WHERE reg=? ORDER BY id").all(a.reg);
      const drafts=db.prepare("SELECT DISTINCT draft FROM dependencies JOIN items ON item=items.id WHERE reg=? ORDER BY draft").all(a.reg);
      const confirm=digest([a.reg,config(db,a.reg),items,drafts]);
      if(!a.confirm) return {confirm,count:items.length,drafts:drafts.length};
      if(confirm!==a.confirm) changed();
      for(const table of ["items","clues","dismissed","sources"]) db.prepare("DELETE FROM "+table+" WHERE reg=?").run(a.reg);
      tickets.clear();
      return {deleted:true};
    });
    if(a.op==="configure") {
      const p=(await projects()).find(p=>p.reg===a.reg);
      if(!p||p.retired||a.expected!==p.revision) changed();
      const src=a.enabled?await origin(env,p.project,a.reg):null;
      return write(db=>{
        if(config(db,a.reg)!==a.expected) changed();
        const old=row(db,a.reg);
        const revision=next();
        if(old && old.grantId!==src?.grant) {
          db.prepare("DELETE FROM clues WHERE reg=?").run(a.reg);
          db.prepare("UPDATE items SET active=0,revision=lower(hex(randomblob(32))) WHERE reg=?").run(a.reg);
        }
        db.prepare("INSERT OR REPLACE INTO sources VALUES (?,?,?,?,?)").run(a.reg,p.project,src?.grant||null,
          JSON.stringify(a.enabled?a.events:[]),revision);
        tickets.clear();
        return {revision};
      });
    }
    if(["list","abilities","suggest"].includes(a.op)) {
      const regs=[];
      for(const reg of new Set(a.regs)) {
        try {await source(reg);regs.push(reg);} catch { /* unavailable sources reveal nothing */ }
      }
      return read(db=>{
        if(a.op!=="suggest") return a.op==="list"?search(db,regs,a):abilities(db,regs,a.offset);
        if(!regs.length) return [];
        const groups=a.requirements.map(text=>({text,candidates:[]}));
        // The covering skills index avoids opening unrelated contribution bodies.
        const names=db.prepare("SELECT DISTINCT name FROM skills ORDER BY name").iterate();
        const candidates=db.prepare(`SELECT i.id,i.revision,i.title,i.date,i.resultId,i.reg FROM skills s JOIN items i ON s.item=i.id
          WHERE s.name=? AND i.active=1 AND i.reg IN (`+regs.map(()=>"?")+`) AND
          EXISTS (SELECT 1 FROM json_each(i.body,'$.uses') WHERE value=?) ORDER BY i.date DESC,i.id LIMIT 12`);
        for(const {name} of names) {
          const related=groups.filter(g=>matchRequirement(g.text,[name]));
          if(!related.length) continue;
          for(const r of candidates.all(name,...regs,a.use)) for(const g of related) {
            if(g.candidates.length<3 && !g.candidates.some(p=>p.resultId===r.resultId||p.id===r.id)) g.candidates.push({...r,name});
          }
        }
        return groups;
      });
    }
    if(a.op==="offer") {
      const {views,body,seal,comparison}=await review(a);
      return {views,comparison,ticket:issue({kind:"save",body,seal}),affected:read(db=>affected(db,a.id))};
    }
    if(a.op==="save") {
      const last=tickets.get(a.ticket);
      if(last?.kind==="saved"&&last.until>Date.now()) {
        const current=read(db=>item(db,last.receipt.id));
        if(current.revision!==last.receipt.revision) changed();
        return last.receipt;
      }
      const t=take(a.ticket,"save");
      const {src,proofs,seal,identity,value}=await review(t.body);
      if(t.seal!==seal) changed();
      const {body}=t;
      const receipt=write(db=>{
        same(db,src);
        const prior=db.prepare("SELECT revision FROM items WHERE id=?").get(body.id);
        if((prior?.revision||null)!==body.expected) changed();
        const revision=next();
        putItem(db,{...body,identity,value,proofs,revision,active:true});
        for(const proof of proofs) if(proof.group) dismiss(db,body.reg,proof.group);
        return {id:body.id,revision,affected:affected(db,body.id)};
      });
      tickets.set(a.ticket,{kind:"saved",until:t.until,receipt});
      return receipt;
    }
    if(a.op==="detail") return detail(a.id);
    if(a.op==="stop"||a.op==="delete") {
      return write(db=>{
        const r=item(db,a.id);
        if(a.revision!==r.revision) changed();
        if(a.op==="delete") db.prepare("DELETE FROM items WHERE id=?").run(a.id);
        else db.prepare("UPDATE items SET active=0,revision=? WHERE id=?").run(next(),a.id);
        tickets.clear();
        return {affected:r.affected};
      });
    }
    if(a.op==="target") return write(db=>{
      const prior=db.prepare("SELECT revision FROM drafts WHERE id=?").get(a.id);
      if((prior?.revision||null)!==a.expected) changed();
      const revision=next();
      db.prepare("INSERT OR REPLACE INTO drafts VALUES (?,?,?,?)").run(a.id,revision,JSON.stringify(a.target),Date.now());
      for(const p of a.target.picks) {
        if(item(db,p.id).revision!==p.revision) changed();
        db.prepare("INSERT INTO dependencies VALUES (?,?)").run(a.id,p.id);
      }
      return {id:a.id,revision};
    });
    if(a.op==="targets") return read(db=>db.prepare("SELECT id,revision,json_extract(body,'$.name') name FROM drafts ORDER BY updated DESC LIMIT 20 OFFSET ?").all(a.offset));
    if(a.op==="open") return read(db=>parseTarget(db.prepare("SELECT * FROM drafts WHERE id=?").get(a.id)));
    if(a.op==="forget") return write(db=>{
      if(!db.prepare("DELETE FROM drafts WHERE id=? AND revision=?").run(a.id,a.revision).changes) changed();
      return {deleted:true};
    });
    if(a.op==="preview") {
      const {seal,...view}=await draft(a);
      if(!view.invalid.length&&view.sentences.length) view.ticket=issue({kind:"export",body:a,seal});
      return view;
    }
    if(a.op==="release") {
      const t=take(a.ticket,"export");
      const result=await draft(t.body);
      if(result.seal!==t.seal||result.invalid.length||!result.sentences.length) changed();
      return {body:result.body};
    }
    const src=await source(a.reg);
    if(a.op==="history") {
      const events=(await discover(env,src,["writing","order","reference","delivery"])).filter(e=>e.at>=a.after);
      const page=events.slice(a.offset,a.offset+20);
      const confirm=digest([src.revision,events.map(e=>e.version),a.offset]);
      const info={count:events.length,rows:page.map(e=>({kind:e.ref.kind,at:e.at})),next:a.offset+20<events.length?a.offset+20:null};
      if(!a.confirm) return {...info,confirm};
      if(confirm!==a.confirm) changed();
      return write(db=>{same(db,src);return {...info,...rememberEvents(db,a.reg,page)};});
    }
    if(a.op==="clues") return read(db=>db.prepare(`SELECT eventKey as 'group',count(*) n,max(at) at,id,json_extract(body,'$.kind') kind
      FROM clues WHERE reg=? AND at>? GROUP BY eventKey ORDER BY at DESC,id LIMIT 20 OFFSET ?`)
      .all(a.reg,Date.now()-30*86400000,a.offset));
    if(a.op==="dismiss") return write(db=>{dismiss(db,a.reg,a.group);return {done:true};});
    if(a.op==="inspect") {
      const clue=read(db=>db.prepare("SELECT body FROM clues WHERE id=? AND reg=? AND at>?").get(a.clue,a.reg,Date.now()-30*86400000));
      if(!clue) changed();
      const ref=JSON.parse(clue.body);
      return {ref,...(await resolveProof(env,src,ref)).view};
    }
    return write(db=>{
      same(db,src);
      if(a.op==="checkpoint") {
        db.prepare("DELETE FROM checkpoint WHERE reg=?").run(a.reg);
        const {changes}=db.prepare("INSERT INTO checkpoint SELECT id,reg,body FROM items WHERE reg=?").run(a.reg);
        return {count:changes};
      }
      if(a.op!=="restore") throw Error("未知操作");
      const records=db.prepare("SELECT id,body FROM checkpoint WHERE reg=?").all(a.reg);
      for(const {id,body} of records) {
        const entry=entrySchema.parse(JSON.parse(body));
        entry.uses=[];
        putItem(db,{id,reg:a.reg,entry,proofs:[],revision:next(),active:false,identity:next()});
      }
      tickets.clear();
      return {count:records.length};
    });
  }

  // Notification only, after a successful human decision. No polling, no
  // prompt text and no failure path back into the work-order operation.
  async function observe(event) {
    if(!existsSync(profileFile(dir))) return;
    const regs=read(db=>db.prepare("SELECT reg,project,events FROM sources WHERE grantId IS NOT NULL").all());
    for(const r of regs) {
      if(event.project&&r.project!==event.project || !JSON.parse(r.events).includes(event.kind)) continue;
      try {
        const src=await source(r.reg);
        const match=(await discover(env,src,[event.kind])).filter(e=>e.ref.id===event.id);
        if(match.length) write(db=>{same(db,src);return rememberEvents(db,r.reg,match);});
      } catch { /* historical import can recover an interrupted notification */ }
    }
  }
  return {run,observe};
}
