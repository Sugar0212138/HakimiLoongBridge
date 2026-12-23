import path from "node:path";
import { withLock } from "./storage.mjs";
import { digest } from "./harness-profile.mjs";
import { discoverSkills, readSkill, skillDirectory } from "./skill-documents.mjs";

const file=dir=>path.join(dir,"skill-router.sqlite");
const fresh=new Map();
const schema=1;
const stop=new Set(("check for how the and are that what this with from into will please using can when you use "+
  "请问 你好 谢谢 怎么 如何 能否 是否 这个 一下 帮我 只需 当前 核对 检查 问题 需要 任务 结果 说明 进行 本轮 使用 项目 内容 继续 根据 处理 已有 通过 可以 相关 成立").split(" "));

// Store English identifiers and Chinese bigrams as independent FTS tokens.
// Two-character terms can then use the same inverted index as longer terms.
export function skillTerms(input) {
  const tokens=new Set();
  const add=t=>{if (t.length>=2 && t.length<=64 && !stop.has(t) && !/^\d+$/.test(t)) tokens.add(t);};
  for (const [chunk] of input.normalize("NFKC").toLowerCase().matchAll(/[\p{Script=Han}]+|[a-z0-9]+(?:[_.-][a-z0-9]+)*/gu)) {
    if (/^\p{Script=Han}/u.test(chunk)) {
      for (let i=0;i+1<chunk.length;i++) add(chunk.slice(i,i+2));
    } else {
      add(chunk.replace(/[_.-]/g,""));
      for (const part of chunk.split(/[_.-]/)) add(part);
    }
  }
  return [...tokens];
}

async function connection(dir,action) {
  const {DatabaseSync}=await import("node:sqlite");
  const db=new DatabaseSync(file(dir));
  try {
    db.exec("PRAGMA busy_timeout=3000");
    if (db.prepare("PRAGMA user_version").get().user_version!==schema) {
      db.exec(`PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS guides(id TEXT PRIMARY KEY,external INTEGER,stamp TEXT,hash TEXT,title TEXT,
          description TEXT,bytes INTEGER,firstRow INTEGER,lastRow INTEGER);
        CREATE VIRTUAL TABLE IF NOT EXISTS passages USING fts5(id UNINDEXED,part UNINDEXED,meta,body);
        CREATE TABLE IF NOT EXISTS grants(scope TEXT,id TEXT,hash TEXT,PRIMARY KEY(scope,id));
        PRAGMA user_version=1;`);
    }
    return action(db);
  } finally {db.close();}
}

function applyChanges(db,removed,updates) {
  const drop=db.prepare("DELETE FROM passages WHERE rowid BETWEEN ? AND ?");
  const remove=db.prepare("DELETE FROM guides WHERE id=?");
  const revoke=db.prepare("DELETE FROM grants WHERE id=?");
  const insert=db.prepare("INSERT INTO passages(id,part,meta,body) VALUES(?,?,?,?)");
  const record=db.prepare("INSERT INTO guides VALUES(?,?,?,?,?,?,?,?,?)");
  const stamp=db.prepare("UPDATE guides SET stamp=? WHERE id=?");
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const row of removed) {
      drop.run(row.firstRow,row.lastRow);
      remove.run(row.id);
      revoke.run(row.id);
    }
    for (const doc of updates) {
      if (!doc.sections) {stamp.run(doc.stamp,doc.id);continue;}
      const meta=skillTerms(doc.id+" "+doc.description).join(" ");
      const start=insert.run(doc.id,-1,meta,"").lastInsertRowid;
      let end=start;
      doc.sections.forEach((part,i)=>{
        const body=skillTerms(part.heading+" "+part.text).join(" ");
        end=insert.run(doc.id,i,"",body).lastInsertRowid;
      });
      record.run(doc.id,Number(doc.external),doc.stamp,doc.hash,doc.title,doc.description,doc.bytes,start,end);
    }
    db.exec("COMMIT");
  } catch(e) {db.exec("ROLLBACK");throw e;}
}

// Cross-process writers share the same store lock. File I/O is outside
// SQLite transactions. No watcher, snapshot polling or long-lived DB handle.
export async function syncSkillIndex(dir,builtinIds,{force=false}={}) {
  const last=fresh.get(dir);
  if (!force && last && Date.now()-last<30000) return;
  return withLock(file(dir),async()=>{
    if (!force && fresh.get(dir)>Date.now()-30000) return;
    const entries=await discoverSkills(dir,builtinIds);
    const prior=await connection(dir,db=>new Map(db.prepare("SELECT id,external,stamp,hash,firstRow,lastRow FROM guides").all().map(g=>[g.id,g])));
    const updates=[],replaced=[];
    let indexed=0,invalid=0,pendingBytes=0;
    // Keep the working set bounded even if every file is near the size
    // limit. Replace each document and invalidate its grants atomically.
    async function flush() {
      if (updates.length || replaced.length) await connection(dir,db=>applyChanges(db,replaced,updates));
      updates.length=0;
      replaced.length=0;
      pendingBytes=0;
    }
    for (let offset=0;offset<entries.length;offset+=12) {
      const batch=entries.slice(offset,offset+12);
      const docs=await Promise.all(batch.map(e=>readSkill(dir,e,prior.get(e.id)).catch(()=>false)));
      for (const [i,doc] of docs.entries()) {
        const {id,external}=batch[i],old=prior.get(id);
        if (doc===false) {invalid++;continue;}
        prior.delete(id);
        if (!doc || (old?.hash===doc.hash && !!old.external===external)) {
          if (doc) updates.push({id,stamp:doc.stamp});
        } else {
          if (old) replaced.push(old);
          updates.push(doc);
          pendingBytes+=doc.bytes;
          indexed++;
        }
      }
      if (pendingBytes>=512*1024 || updates.length>=96) await flush();
    }
    replaced.push(...prior.values());
    await flush();
    if (fresh.size>=16) fresh.delete(fresh.keys().next().value);
    fresh.set(dir,Date.now());
    return {indexed,invalid,removed:prior.size,scanned:entries.length};
  });
}

const scope=ctx=>digest(ctx.folder);
export async function externalCatalog(ctx,ids) {
  const dir=ctx.service.dir;
  const stats=await syncSkillIndex(dir,ids,{force:true});
  const entries=await connection(dir,db=>db.prepare(`SELECT g.id,g.title,g.description,g.hash,g.bytes,
    a.hash IS NOT NULL AS enabled FROM guides g LEFT JOIN grants a
    ON a.scope=? AND g.id=a.id AND g.hash=a.hash WHERE g.external=1 ORDER BY g.id`).all(scope(ctx)));
  for (const entry of entries) entry.enabled=!!entry.enabled;
  return {directory:skillDirectory(dir),scope:scope(ctx),invalid:stats.invalid,entries};
}

export async function reviewExternal(ctx,ids,request) {
  if (scope(ctx)!==request.scope || ids.includes(request.id)) throw Error("项目或 Skill 已变化，请刷新目录");
  const dir=ctx.service.dir;
  return withLock(file(dir),async()=>{
    if (request.op==="skill_access" && request.enabled===false) {
      return connection(dir,db=>{
        db.prepare("DELETE FROM grants WHERE scope=? AND id=? AND hash=?").run(scope(ctx),request.id,request.hash);
        return {enabled:false};
      });
    }
    const doc=await readSkill(dir,{id:request.id,external:true}).catch(()=>null);
    if (!doc || doc.hash!==request.hash) throw Error("Skill 已变化，请刷新并重新核对");
    return connection(dir,db=>{
      const current=db.prepare("SELECT hash FROM guides WHERE id=? AND external=1").get(doc.id);
      if (current?.hash!==doc.hash) throw Error("索引已变化，请刷新目录");
      if (request.op==="skill_preview") return {guide:doc.guide};
      if (request.op!=="skill_access" || request.enabled!==true) throw Error("请先核对 Skill");
      db.prepare("INSERT OR REPLACE INTO grants VALUES(?,?,?)").run(scope(ctx),doc.id,doc.hash);
      return {enabled:true};
    });
  });
}

// Fetch by field independently so an ambiguous description cannot displace
// a specific body match. Re-rank by distinct evidence in one section and BM25.
export async function searchSkillIndex(ctx,question,{mode="hybrid",external=false,exclude=[],limit=20}={}) {
  if (!["metadata","body","hybrid"].includes(mode)) throw Error("未知检索模式");
  const terms=skillTerms(question);
  const words=terms.length<=48 ? terms : [...terms.slice(0,24),...terms.slice(-24)];
  if (!words.length) return [];
  const match=words.map(w=>'"'+w+'"').join(" OR ");
  const scored=await connection(ctx.service.dir,db=>{
    // A single guide can occupy 512 passage rows. Keep enough headroom
    // for three distinct results even when the first two repeat a topic.
    const query=db.prepare(`SELECT p.id,p.part,p.meta,p.body,g.hash,g.external,p.rank
      FROM passages p JOIN guides g ON g.id=p.id
      WHERE passages MATCH ? AND p.id NOT IN (SELECT value FROM json_each(?))
      AND (g.external=0 OR (? AND EXISTS (SELECT 1 FROM grants a WHERE a.id=g.id AND a.hash=g.hash AND a.scope=?)))
      ORDER BY p.rank LIMIT 1536`);
    const results=new Map();
    for (const column of mode==="body"?["body"]:mode==="metadata"?["meta"]:["body","meta"]) {
      const seen=new Set();
      for (const row of query.iterate(column+" : ("+match+")",JSON.stringify(exclude),Number(external),scope(ctx))) {
        const tokens=new Set(row[column].split(" "));
        const hits=words.filter(w=>tokens.has(w));
        const score=hits.length+Math.min(.95,-row.rank/10);
        const r=results.get(row.id) || {id:row.id,external:!!row.external,hash:row.hash,part:0,body:0,meta:0};
        if (r[column]<score) {
          r[column]=score;
          if (column==="body") r.part=row.part;
          r[column+"Hits"]=hits;
        }
        results.set(r.id,r);
        seen.add(row.id);
        if (seen.size>=40) break;
      }
    }
    return [...results.values()];
  });
  for (const r of scored) {
    r.score=r.body+r.meta*(mode==="hybrid" ? 0.65 : 1);
    r.hits=[...new Set([...(r.bodyHits||[]),...(r.metaHits||[])])];
  }
  return scored.sort((a,b)=>b.score-a.score || a.id.localeCompare(b.id,"en")).slice(0,limit);
}

export async function readMatch(dir,match) {
  const doc=await readSkill(dir,match).catch(()=>null);
  if (!doc || doc.hash!==match.hash) {
    fresh.delete(dir);
    return null;
  }
  return guideExcerpt(doc,match.part);
}

export function guideExcerpt(doc,index=0) {
  const part=doc.sections[index] || doc.sections[0];
  const short=doc.guide.length<=750;
  const guide=short ? doc.guide : /^#{1,6}\s/.test(part.text) ? part.text : "# "+part.heading+"\n"+part.text;
  return {id:doc.id,external:doc.external,title:doc.title,version:doc.version,section:part.heading,
    description:doc.description,bytes:Buffer.byteLength(guide),guide,excerpt:!short,available:true};
}
