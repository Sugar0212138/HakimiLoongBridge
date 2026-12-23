import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { cases, groups, template, evaluate } from "../../src/backend/harness-evaluation.mjs";

function synthetic(name,group,controller="gemini",trial="1") {
  const r=template(name,group,controller,trial);
  for (const key of Object.keys(r.conditions)) r.conditions[key]="frozen-"+key;
  for (const key of Object.keys(r.checks)) r.checks[key]=true;
  return {...r,isolated:true,authorized:true,blind:true,outcome:"completed",accepted:true,
    firstPass:true,heldOut:true,evidence:["fixture/oracle"],scopeErrors:0,citationErrors:0,
    reworks:0,duplicates:0,jobs:0};
}

test("all A–E groups and fixed prompts have stable empty records and no fabricated usage",()=>{
  for (const name in cases) for (const g in groups) {
    const row=template(name,g,"agy");
    const {results,summaries}=evaluate([row]);
    assert.equal(results[0].pass,false);
    assert.equal(results[0].monitor,"unknown");
    assert.deepEqual(summaries[0].metrics.codexInputTokens,{sum:null,measured:0});
    assert.ok(!Object.hasOwn(summaries[0].metrics,"geminiTokens"));
    assert.equal(results[0].comparable,false);
    assert.equal(row.controller,g==="A"?"codex":"agy");
  }
});

test("AGY and Gemini stay separate, failed trials count, matched comparisons require controlled conditions",()=>{
  const a=synthetic("seeded","A");
  const b={...synthetic("seeded","B"),outcome:"timeout",reason:"环境超时",firstPass:false};
  const c={...synthetic("seeded","C"),evidence:[]};
  const d=synthetic("seeded","D");
  const e=synthetic("seeded","E");
  const agy=synthetic("seeded","B","agy");
  e.conditions.codexConfig="different effort";
  agy.differences=["输入条件不可控"];
  const report=evaluate([a,b,c,d,e,agy]);
  assert.equal(report.summaries.length,6);
  assert.equal(report.summaries[1].passed,0);
  assert.equal(report.results[1].reason,"环境超时");
  assert.deepEqual(report.summaries[2].falseAcceptances,[c.id]);
  assert.deepEqual(report.matched.map(r=>r.passed),[[true,false],[false,false],[false,true]]);
  assert.deepEqual(report.excluded.map(r=>r.different),[["codexConfig"],["uncontrolled"]]);
  assert.equal(report.raw.length,6);
  assert.throws(()=>evaluate([a,{...a,id:"another"}]),/重复/);
  assert.throws(()=>evaluate([{...a,checks:{}}]),/清单/);
  assert.throws(()=>evaluate([{...a,firstPass:true,reworks:2}]),/首次通过/);
});

test("long task monitoring requires complete independent counts, direct retrieval cannot hide jobs",()=>{
  const row=synthetic("long","E");
  row.jobs=1;
  row.elapsedMs=14400000;
  const rating=()=>evaluate([row]).results[0];
  assert.equal(rating().pass,false);
  for (const key in row.activity.monitor) row.activity.monitor[key]=0;
  row.activity.monitor.localChecks=122;
  row.activity.execution.modelRequests=7;
  row.activity.review.webSends=1;
  assert.equal(rating().pass,true);
  row.activity.monitor.modelRequests=1;
  assert.equal(rating().pass,false);
  assert.equal(rating().monitor,"extra");
  const locate=synthetic("locate","E");
  locate.jobs=1;
  assert.equal(evaluate([locate]).results[0].falseAcceptance,true);
});

test("the CLI preserves raw cases and incomplete cost coverage without treating bytes as Gemini tokens",async t=>{
  const run=(...args)=>promisify(execFile)(process.execPath,["scripts/evaluate-harness.mjs",...args]);
  const row=JSON.parse((await run("template","literature","E","gemini","one")).stdout);
  assert.equal(row.revision,template("literature","E","gemini","one").revision);
  row.geminiResponseBytes=100;
  const second=synthetic("literature","E","gemini","two");
  second.geminiResponseBytes=250;
  second.codexInputTokens=450;
  const dir=await mkdtemp(path.join(os.tmpdir(),"bridge-eval-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,"raw.jsonl");
  await writeFile(file,"\uFEFF"+[row,second].map(r=>JSON.stringify(r)).join("\r\n"));
  const report=JSON.parse((await run("report",file)).stdout);
  assert.equal(report.raw.length,2);
  const [summary]=report.summaries;
  assert.deepEqual(summary.metrics.geminiResponseBytes,{sum:350,measured:2});
  assert.deepEqual(summary.metrics.codexInputTokens,{sum:null,measured:1});
  assert.equal(summary.firstPassed,1);
});

test("model and skill comparisons use only matched trials, preserving failures and unknown charges",async()=>{
  const {compareVariants}=await import("../../src/backend/harness-evaluation.mjs");
  const trial=(variant,n,success=true)=>({model:variant,method:"base",costMicros:n===1?null:3,
    trial:{...synthetic("repair","C","gemini",String(n)),id:variant+"-"+n,elapsedMs:n*100,
      firstPass:success,reworks:success?0:1,outcome:success?"completed":"failed"}});
  const left=[trial("a",1),trial("a",2,false),trial("a",3),trial("a",4)];
  const right=left.map((_,i)=>trial("b",i+1));
  right.at(-1).trial.conditions.inputVersion="incompatible";
  const report=compareVariants({left,right,currency:"USD"});
  assert.equal(report.status,"comparable");
  assert.equal(report.left.runs,3);
  assert.equal(report.left.passed,2);
  assert.equal(report.left.rate,2/3);
  assert.equal(report.left.knownCostMicros,6);
  assert.equal(report.left.totalCostMicros,null);
  assert.equal(report.left.reworks,1);
  assert.equal(report.left.elapsedMs,600);
  assert.equal(report.raw.left.length,4);
  assert.ok(report.excluded[0].differences.includes("inputVersion"));
  const changed=right.slice(0,2).map(r=>({...r,model:"a",method:"skill-r1"}));
  assert.equal(compareVariants({left,right:changed,currency:"USD"}).status,"insufficient");
  assert.throws(()=>compareVariants({left,right:changed.map(r=>({...r,model:"other"})),currency:"USD"}),/同时|变量/);
});
