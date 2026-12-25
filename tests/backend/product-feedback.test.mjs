import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {randomUUID} from "node:crypto";
import {execFileSync} from "node:child_process";
import {createFeedbackBox} from "../../src/desktop/product-feedback.mjs";
import {handleFeedback} from "../../src/desktop/feedback-sharing.mjs";
import {createWorkerRuntime} from "../../src/desktop/backend-worker.mjs";
import {requiresDangerConfirmation} from "../../src/desktop/desktop-security.mjs";
import {APP_TOOL_NAMES} from "../../src/shared/schemas.mjs";
import {summarizeFeedback} from "../../scripts/summarize-feedback.mjs";

const draft={category:"experience",area:"handoff",impact:"workaround",setup:"multi",diagnostics:false,
  description:"切换设备后找不到当前控制人"};
async function fixture(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bridge-feedback-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:3}));
  const request=createFeedbackBox(dir);
  const preview=fields=>request({op:"preview",draft:{...draft,...fields}});
  const save=async fields=>request({op:"save",id:(await preview(fields)).report_id});
  return {dir,request,preview,save};
}

test("feedback retains only the confirmed redacted preview, never an identity or project",async t=>{
  const {dir,request,preview,save}=await fixture(t);
  const list=()=>request({op:"list"});
  assert.deepEqual(await list(),[]);
  await assert.rejects(preview({job_id:"private"}));
  await assert.rejects(preview({environment:{version:"9.9.9"}}));
  const stale=await preview();
  const report=await preview({description:String.raw`完成 D:\Users\private-name\doc.txt /home/private-name/a me@private.test https://private.test/path job-badvalue 10.25.1.2
    Bearer secretTokenX token=secretTokenY`});
  assert.deepEqual(await fs.readdir(dir),[]);
  const serialized=JSON.stringify(report);
  assert.match(serialized,/完成/);
  assert.doesNotMatch(serialized,/private|secretToken|badvalue|10\.25|environment/);
  await assert.rejects(request({op:"save",id:stale.report_id}),/预览/);
  const id=report.report_id;
  await assert.rejects(request({op:"save",id,body:"substitution"}));
  assert.deepEqual(await request({op:"save",id}),report);
  await assert.rejects(request({op:"save",id}),/预览/);
  assert.deepEqual(await list(),[{id,category:draft.category,area:draft.area}]);
  assert.deepEqual(await createFeedbackBox(dir)({op:"get",id}),report);
  assert.deepEqual(await fs.readdir(dir),["product-feedback-v1.sqlite"]);
  assert.doesNotMatch((await fs.readFile(path.join(dir,"product-feedback-v1.sqlite"))).toString(),/private-name|secretToken/);
  const {environment}=await save({diagnostics:true});
  assert.equal(environment.platform,process.platform);
  assert.equal(environment.arch,process.arch);
  assert.deepEqual(Object.keys(environment).sort(),["arch","platform","version"]);
  await request({op:"delete",id});
  await assert.rejects(request({op:"get",id}),/不存在/);
  assert.equal((await list()).length,1);
});

test("feedback sharing is explicit, cancellable, fixed-destination and cannot overwrite existing files",async t=>{
  const {dir,request,save}=await fixture(t);
  const report=await save({description:"<b>test</b> ``` @mention\nsecond line"});
  const id=report.report_id;
  const opened=[],prompts=[],filePath=path.join(dir,"export.json");
  let cancel=true;
  const dialog={showSaveDialog:async()=>({canceled:cancel,filePath}),
    showMessageBox:async(_,message)=>{prompts.push(message);return {response:cancel?0:1};}};
  const call=(op,key=id)=>handleFeedback({op,id:key,url:"https://invalid.test/",body:"evil"},
    {request,dialog,shell:{openExternal:url=>opened.push(url)}});
  assert.deepEqual(await call("issue"),{cancelled:true});
  assert.deepEqual(await call("export"),{cancelled:true});
  assert.equal(opened.length,0);
  await assert.rejects(fs.access(filePath));
  cancel=false;
  await call("export");
  assert.deepEqual(JSON.parse(await fs.readFile(filePath,"utf8")),report);
  await assert.rejects(call("export"),/已存在/);
  await call("issue");
  assert.deepEqual(JSON.parse(prompts[0].detail),report);
  assert.equal(prompts[0].defaultId,0);
  const url=new URL(opened[0]);
  assert.equal(url.origin+url.pathname,"https://github.com/Sugar0212138/HakimiLoongBridge/issues/new");
  const body=url.searchParams.get("body");
  assert.doesNotMatch(body,/@mention|evil/);
  assert.deepEqual(JSON.parse(body.slice(8,-4)),report);
  for(const fields of [{category:"privacy"},{impact:"risk"}]) await assert.rejects(call("issue",(await save(fields)).report_id),/敏感/);
  await request({op:"delete",id});
  await assert.rejects(call("issue"),/不存在/);
  assert.equal(opened.length,1);
});

test("offline analysis counts reports once, quarantines conflicts and outputs no paths, ids or descriptions",async t=>{
  const {dir,save}=await fixture(t);
  const row=await save({description:"unshared-personal-text"});
  const unique=fields=>({...row,report_id:randomUUID(),...fields});
  const same=unique({});
  const files=[];
  for(const value of [row,row,same,{...same,description:"changed"},unique({setup:"one"}),
    unique({category:"privacy"}),unique({category:"success",impact:"minor"}),unique({impact:"blocked"}),
    unique({schema:2}),unique({project:"private"}),"a".repeat(18000)]) {
    const file=path.join(dir,files.length+".json");
    await fs.writeFile(file,JSON.stringify(value));
    files.push(file);
  }
  files.push(dir,path.join(dir,"missing.json"));
  const summary=await summarizeFeedback(files);
  assert.deepEqual([summary.reports,summary.duplicates,summary.conflictingIds,summary.invalid],[5,1,1,5]);
  assert.deepEqual(summary.groups.map(g=>g.priority),["private_review","blocked","review","success"]);
  assert.deepEqual(summary.groups[2].setups,{multi:1,one:1});
  assert.doesNotMatch(JSON.stringify(summary),new RegExp("personal|private-text|bridge-feedback|"+row.report_id));
  const output=execFileSync(process.execPath,["scripts/summarize-feedback.mjs",...files.slice(0,2)],{encoding:"utf8"});
  assert.equal(JSON.parse(output).reports,1);
  assert.doesNotMatch(output,/personal|bridge-feedback/);
});

test("feedback cannot be invoked by MCP or non-desktop workers, personal disclosures require native confirmation",async t=>{
  const {dir}=await fixture(t);
  const msg={kind:"product_feedback",payload:{op:"list"}};
  const create=desktop=>createWorkerRuntime({desktop,store:{dir},engine:{},overseer:{},gemini:{},resourceMode:"fast"});
  await assert.rejects(create(false).handleMessage(msg),/Unknown worker/);
  const local=create(true);
  assert.deepEqual(await local.handleMessage(msg),[]);
  assert.ok(!APP_TOOL_NAMES.some(name=>name.includes("feedback")));
  await assert.rejects(local.handleMessage({kind:"invoke_tool",name:"product_feedback",args:{}}),/Disallowed/);
  const confirm=targets=>requiresDangerConfirmation("app_project_relay",{project_id:"pilot",context:{op:"writing",action:{kind:"save",targets}}});
  assert.ok(!confirm([]));
  assert.match(confirm(["gemini"]).message,/pilot.*gemini/);
});
