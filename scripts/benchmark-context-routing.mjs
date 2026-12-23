// Synthetic, isolated routing workload. One shared input version, no network,
// model or external job. Bulk seeding measures reads independently of ingestion.
import { mkdtemp,rm,stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { sampleProject } from "./benchmark-context.mjs";
import { saveMemory } from "../src/backend/project-memory.mjs";
import { routeQuestion } from "../src/backend/context-router.mjs";

const dir=await mkdtemp(path.join(tmpdir(),"bridge-route-"));
let fixture;
try {
  fixture=await sampleProject(dir);
  const {ctx}=fixture;
  const sample=await saveMemory(ctx,{kind:"decision",title:"TiamiTwin 非相干功率误差上界",confirmed:true,
    body:"仅为检索样例，不能用于推断时延扩展。",source:"fixture",files:["input.txt"]});
  const file=path.join(ctx.folder,"memory.sqlite");
  const db=new DatabaseSync(file);
  try {
    db.exec("BEGIN IMMEDIATE");
    const insert=db.prepare("INSERT INTO notes(id,kind,modified,item) VALUES(?,?,?,?)");
    const index=db.prepare("INSERT INTO idx(id,body) VALUES(?,?)");
    for (let i=1;i<7000;i++) {
      const row={...sample,id:"fixture-"+i,title:(i%10===0?"实验误差分析":"项目操作记录")+" "+i,
        body:"这是一条合成条目，用于对比召回与过滤。".repeat(6)};
      insert.run(row.id,row.kind,row.updated_at,JSON.stringify(row));
      index.run(row.id,[row.title,row.body,row.source,...row.files].join(" "));
    }
    db.exec("COMMIT");
  } finally {db.close();}
  const bytes=(await stat(file)).size;
  for (const question of ["TiamiTwin","核对 TiamiTwin 论文的非相干功率误差上界","你好"]) {
    const times=[];
    let hits;
    for (let i=0;i<20;i++) {
      const start=performance.now();
      const {notes}=await routeQuestion(ctx,question,{task:true,local:true});
      times.push(performance.now()-start);
      hits=notes.length;
      if (question==="你好") assert.equal(hits,0);
      else assert.deepEqual(notes.map(n=>n.id),[sample.id]);
    }
    times.sort((a,b)=>a-b);
    console.log(JSON.stringify({question,records:7000,bytes,runs:times.length,hits,
      p50Ms:+times[9].toFixed(2),p95Ms:+times[18].toFixed(2)}));
  }
} finally {
  await fixture?.service.dispose({abortActive:true});
  await rm(dir,{recursive:true,force:true,maxRetries:4});
}
