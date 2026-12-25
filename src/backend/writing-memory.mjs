// Desktop-only writing preferences. No conversation text, prompt, feedback,
// job output or model inference is accepted as a learning signal.
import {randomUUID} from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {z} from "zod";
import {redactText} from "./redactor.mjs";

const rules=[
  {id:"measure",label:"量化效果",text:"用数据说明改善幅度，无数据时注明限制。"},
  {id:"limits",label:"标明适用条件",text:"陈述结论时同时说明适用条件和边界。"},
  {id:"terms",label:"保留术语原文",text:"专业术语首次出现时保留原文。"},
];
const rule=z.enum(["measure","limits","terms"]);
const action=(kind,fields={})=>z.object({kind:z.literal(kind),...fields}).strict();
const version={expected:z.union([z.literal("initial"),z.string().uuid()])};
const field={...version,rule};
const targets=z.array(z.enum(["agy","gemini","codex"])).max(3);
export const writingAction=z.discriminatedUnion("kind",[
  action("list"),action("learn",{...version,enabled:z.boolean()}),
  action("complete",{task:z.string().uuid(),revision:z.number().int().positive(),
    adopted:z.array(rule).max(3),...version}),
  action("save",{...field,text:z.string().trim().min(1).max(240),targets}),
  action("stop",field),action("delete",field),action("restore",{...field,revision:z.number().int().positive()}),
  action("mute",{...field,muted:z.boolean()}),
]);
const windowMs=30*24*3600*1000;
const initial=()=>({version:"initial",enabled:false,entries:{},muted:[],cooldown:{}});

async function access(ctx,write,fn) {
  const file=path.join(ctx.folder,"writing-memory-v1.sqlite");
  if(!write) {
    try {await fs.access(file);}
    catch(e) {if(e.code==="ENOENT") return fn(initial()); throw e;}
  }
  const {DatabaseSync}=await import("node:sqlite");
  if(write) await fs.mkdir(ctx.folder,{recursive:true});
  const db=new DatabaseSync(file,{readOnly:!write});
  try {
    db.exec("PRAGMA busy_timeout=1500");
    if(write) db.exec(`PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS prefs(id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS signals(task TEXT, rule TEXT, at INTEGER, PRIMARY KEY(task,rule));
      BEGIN IMMEDIATE`);
    const row=db.prepare("SELECT body FROM prefs WHERE id=1").get();
    const state=row?JSON.parse(row.body):initial();
    // The single row has only three fields and five prior texts per field.
    // Signals are separate and never loaded by preview or listing.
    const result=fn(state,db);
    if(write) {
      db.prepare("INSERT OR REPLACE INTO prefs VALUES (1,?)").run(JSON.stringify(state));
      db.exec("COMMIT");
    }
    return result;
  } finally {db.close();}
}

const describe=s=>({...s,rules});
const check=(s,expected)=>{
  if(s.version!==expected) throw Error("写作记忆已变化，请刷新后核对");
};
function clean(ctx,text) {
  if(redactText(text,{projectRoot:ctx.root,extraSecrets:ctx.service.getSecrets?.()||[]})!==text ||
      /[\u0000-\u001f]|-----BEGIN |(?:密码|令牌|密钥|token|password|secret|api[_-]?key|cookie|authorization)\s*[:：=]|[\w.+-]+@[\w.-]+|(?:https?:\/\/|\\\\)/i.test(text))
    throw Error("写作偏好请用不含凭据、路径或换行的短句");
  return text;
}
export async function manageWriting(ctx,a) {
  if(a.kind==="list") return access(ctx,false,describe);
  if(a.kind==="complete") throw Error("请先核对整项任务");
  return access(ctx,true,(s,db)=>{
    check(s,a.expected);
    const old=s.entries[a.rule];
    if(a.kind==="learn") {
      s.enabled=a.enabled;
      if(!a.enabled) db.exec("DELETE FROM signals");
    } else if(a.kind==="mute") {
      s.muted=s.muted.filter(id=>id!==a.rule);
      if(a.muted) s.muted.push(a.rule);
      db.prepare("DELETE FROM signals WHERE rule=?").run(a.rule);
      delete s.cooldown[a.rule];
    } else if(a.kind==="delete") {
      if(!old) throw Error("未找到该偏好");
      delete s.entries[a.rule];
      db.prepare("DELETE FROM signals WHERE rule=?").run(a.rule);
      delete s.cooldown[a.rule];
    } else {
      if(a.kind!=="save"&&!old) throw Error("未找到该偏好");
      const prior=a.kind==="restore"?old.history.find(v=>v.revision===a.revision):old;
      if(a.kind==="restore"&&!prior) throw Error("该修订已不可恢复");
      const text=clean(ctx,a.kind==="save"?a.text:prior.text);
      const history=old?[{text:old.text,revision:old.revision},...old.history].slice(0,5):[];
      s.entries[a.rule]={revision:(old?.revision||0)+1,text,history,active:a.kind!=="stop",
        targets:a.kind==="save"?[...new Set(a.targets)]:[]};
      db.prepare("DELETE FROM signals WHERE rule=?").run(a.rule);
    }
    s.version=randomUUID();
    return describe(s);
  });
}

// Called only for the first durable, user-confirmed completion under the
// task lock. Never replay suggestions after a crash or a missed response.
export async function observeWriting(ctx,a,now=Date.now()) {
  if(!a.adopted.length) return;
  return access(ctx,true,(s,db)=>{
    check(s,a.expected);
    if(!s.enabled) return;
    db.prepare("DELETE FROM signals WHERE at<=? OR at>?").run(now-windowMs,now);
    const adopted=new Set(a.adopted);
    for(const id of adopted) {
      if(!s.muted.includes(id)&&!s.entries[id])
        db.prepare("INSERT OR IGNORE INTO signals VALUES(?,?,?)").run(a.task,id,now);
    }
    db.exec("DELETE FROM signals WHERE rowid IN (SELECT rowid FROM signals ORDER BY at DESC,rowid DESC LIMIT -1 OFFSET 512)");
    const choices=db.prepare("SELECT rule,count(*) AS n FROM signals GROUP BY rule HAVING count(*)>=3 ORDER BY n DESC,rule").all();
    const hit=choices.find(({rule})=>adopted.has(rule)&&!s.entries[rule]&&!s.muted.includes(rule)&&!(s.cooldown[rule]>now));
    if(!hit) return;
    s.cooldown[hit.rule]=now+windowMs;
    s.version=randomUUID();
    return {rule:hit.rule,count:hit.n,version:s.version};
  });
}

export async function eligibleWriting(ctx,target) {
  return access(ctx,false,s=>rules.flatMap(({id,label})=>{
    const item=s.entries[id];
    if(!item?.active || !item.targets.includes(target)) return [];
    return [{id,label,text:clean(ctx,item.text),revision:item.revision,version:s.version}];
  }));
}
