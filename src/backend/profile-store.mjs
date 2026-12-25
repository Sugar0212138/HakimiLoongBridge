import {DatabaseSync} from "node:sqlite";
import {join} from "node:path";
import {existsSync,mkdirSync} from "node:fs";
import {digest} from "./harness-profile.mjs";

export const profileFile=dir=>join(dir,"capability-profile-v1.sqlite");
export function database(dir,fn) {
  const file=profileFile(dir);
  const fresh=!existsSync(file);
  if(fresh) mkdirSync(dir,{recursive:true});
  const db=new DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout=1000; PRAGMA secure_delete=ON; PRAGMA foreign_keys=ON");
    if(fresh||!db.prepare("PRAGMA user_version").get().user_version) db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS sources(reg TEXT PRIMARY KEY, project TEXT NOT NULL, grantId TEXT, events TEXT, revision TEXT);
      CREATE TABLE IF NOT EXISTS clues(id TEXT PRIMARY KEY, reg TEXT, eventKey TEXT, at INTEGER, body TEXT);
      CREATE INDEX IF NOT EXISTS clue_time ON clues(reg,at DESC);
      CREATE TABLE IF NOT EXISTS dismissed(id TEXT PRIMARY KEY,reg TEXT);
      CREATE TABLE IF NOT EXISTS items(id TEXT PRIMARY KEY, reg TEXT, revision TEXT, active INTEGER,
        resultId TEXT, amount TEXT, title TEXT, date TEXT, body TEXT, proofs TEXT);
      CREATE INDEX IF NOT EXISTS by_date ON items(reg,active,date DESC,id);
      CREATE INDEX IF NOT EXISTS by_result ON items(resultId,active);
      CREATE TABLE IF NOT EXISTS skills(item TEXT REFERENCES items(id) ON DELETE CASCADE, name TEXT, PRIMARY KEY(item,name));
      CREATE INDEX IF NOT EXISTS by_skill ON skills(name,item);
      CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY, revision TEXT, body TEXT, updated INTEGER);
      CREATE TABLE IF NOT EXISTS dependencies(draft TEXT REFERENCES drafts(id) ON DELETE CASCADE, item TEXT, PRIMARY KEY(draft,item));
      CREATE INDEX IF NOT EXISTS by_item ON dependencies(item,draft);
      CREATE TABLE IF NOT EXISTS checkpoint(id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE, reg TEXT, body TEXT);
      PRAGMA user_version=1;
      COMMIT`);
    return fn(db);
  } finally { db.close(); }
}
export function transaction(dir,fn) {
  return database(dir,db=>{
    db.exec("BEGIN IMMEDIATE");
    const result=fn(db);
    db.exec("COMMIT");
    return result;
  });
}

export function rememberEvents(db,reg,events) {
  const until=Date.now()-30*86400000;
  db.prepare("DELETE FROM clues WHERE reg=? AND at<=?").run(reg,until);
  const add=db.prepare("INSERT OR IGNORE INTO clues SELECT ?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM dismissed WHERE id=?)");
  let added=0,ignored=0,full=false;
  let count=db.prepare("SELECT count(*) n FROM clues WHERE reg=?").get(reg).n;
  for(const event of events) {
    const id=digest([reg,event.version]);
    if(event.at<=until||event.at>Date.now()) {ignored++;continue;}
    if(count>=200) {full=true;break;}
    const {changes}=add.run(id,reg,event.group,event.at,JSON.stringify(event.ref),id);
    added+=changes;count+=changes;
  }
  return {added,ignored,full,duplicates:full?undefined:events.length-added-ignored};
}
export function dismiss(db,reg,group) {
  db.prepare("INSERT OR IGNORE INTO dismissed SELECT id,reg FROM clues WHERE reg=? AND eventKey=?").run(reg,group);
  db.prepare("DELETE FROM clues WHERE reg=? AND eventKey=?").run(reg,group);
}
export function affected(db,id) {
  return db.prepare("SELECT draft FROM dependencies WHERE item=?").all(id).map(r=>r.draft);
}
export function putItem(db,row) {
  const {id,reg,revision,active,identity,value,entry,proofs}=row;
  db.prepare(`INSERT INTO items VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
    revision=excluded.revision,active=excluded.active,resultId=excluded.resultId,amount=excluded.amount,
    title=excluded.title,date=excluded.date,body=excluded.body,proofs=excluded.proofs`)
    .run(id,reg,revision,active?1:0,identity,value??null,entry.title,entry.date,JSON.stringify(entry),JSON.stringify(proofs));
  db.prepare("DELETE FROM skills WHERE item=?").run(id);
  const add=db.prepare("INSERT INTO skills VALUES(?,?)");
  for(const skill of entry.skills) add.run(id,skill);
}
export function item(db,id) {
  const r=db.prepare("SELECT * FROM items WHERE id=?").get(id);
  if(!r) throw Error("原贡献已移除");
  return {id,reg:r.reg,revision:r.revision,active:!!r.active,identity:r.resultId,value:r.amount,
    entry:JSON.parse(r.body),proofs:JSON.parse(r.proofs),affected:affected(db,id)};
}
export function search(db,regs,{offset=0,query="",skill="",includeStopped=false}) {
  if(!regs.length) return [];
  const args=[...regs];
  const filters=["i.reg IN ("+regs.map(()=>"?")+")"];
  if(!includeStopped) filters.push("i.active=1");
  if(skill) {filters.push("i.id IN (SELECT item FROM skills WHERE name=?)");args.push(skill);}
  if(query) {
    filters.push("(instr(lower(i.title),lower(?)) OR i.id IN (SELECT item FROM skills WHERE instr(lower(name),lower(?))))");
    args.push(query,query);
  }
  return db.prepare(`SELECT i.id,i.reg,i.title,i.revision,i.active,i.date,i.resultId,
    json_extract(i.body,'$.uses') uses,json_extract(i.body,'$.status') status,
    (SELECT json_group_array(name) FROM skills WHERE item=i.id) tags
    FROM items i WHERE `+filters.join(" AND ")+" ORDER BY i.date DESC,i.id LIMIT 20 OFFSET ?").all(...args,offset)
    .map(({tags,uses,...r})=>({...r,skills:JSON.parse(tags),uses:JSON.parse(uses)}));
}

// Count distinct outcomes before attributing cross-project practice. Two
// projects citing a single experiment do not establish two independent runs.
export function abilities(db,regs,offset) {
  if(!regs.length) return [];
  return db.prepare(`SELECT name,count(*) contributions,count(DISTINCT i.reg) projects,
     count(DISTINCT i.resultId) outcomes,sum(json_array_length(i.proofs)) refs
     FROM skills JOIN items i ON i.id=skills.item
     WHERE i.active=1 AND i.reg IN (`+regs.map(()=>"?")+`)
     GROUP BY name ORDER BY name LIMIT 20 OFFSET ?`).all(...regs,offset)
    .map(r=>({...r,cross:r.outcomes>1&&r.projects>1}));
}
