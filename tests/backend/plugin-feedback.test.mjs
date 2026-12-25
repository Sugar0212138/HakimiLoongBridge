import assert from "node:assert/strict";
import test from "node:test";
import {access,mkdtemp,readFile,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {Storage} from "../../src/backend/storage.mjs";
import {createWorkerRuntime} from "../../src/desktop/backend-worker.mjs";
import {createFeedbackBox} from "../../src/desktop/product-feedback.mjs";
import {shareSavedFeedback} from "../../src/desktop/feedback-sharing.mjs";
import {seed} from "../../scripts/benchmark-project-center.mjs";

const draft={category:"experience",area:"workspace",impact:"minor",setup:"one",description:"synthetic",diagnostics:false};
async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),"bridge-plugin-feedback-"));
  const workers=new Set();
  t.after(async()=>{
    for(const worker of workers)await worker.stop();
    await rm(dir,{recursive:true,force:true,maxRetries:5});
  });
  function start(options={}) {
    const {handleMessage:request}=createWorkerRuntime({desktop:true,store:new Storage(dir),resourceMode:"fast",
      engine:{live:new Map()},overseer:{live:new Map()},gemini:{close(){}},...options});
    const manage=payload=>request({kind:"extensions",payload});
    const list=()=>manage({op:"list"});
    const worker={request,list,manage,
      feedback:payload=>request({kind:"product_feedback",payload}),
      history:payload=>request({kind:"feedback_history",payload}),
      set:async enabled=>manage({op:"set",expected:(await list()).revision,id:"bridge.feedback",enabled}),
      async stop(){workers.delete(worker);await request({kind:"shutdown"});}};
    workers.add(worker);
    return worker;
  }
  const old=createFeedbackBox(dir);
  const id=(await old({op:"preview",draft})).report_id;
  const saved=await old({op:"save",id});
  return {start,dir,id,saved};
}

test("existing report survives off, shutdown and re-enable; legacy form IPC and stale preview stay disabled",async t=>{
  const {start,dir,id,saved}=await fixture(t);
  const worker=start();
  assert.equal((await worker.list()).items[0].status,"ready");
  await assert.rejects(worker.manage({op:"set",id:"bridge.core",enabled:false,expected:0}));
  await assert.rejects(worker.manage({op:"list",path:"extra"}));
  assert.deepEqual(await worker.feedback({op:"get",id}),saved);
  const stale=await worker.feedback({op:"preview",draft});
  await worker.set(false);
  await assert.rejects(worker.feedback({op:"list"}),/已关闭/);
  await assert.rejects(worker.feedback({op:"save",id:stale.report_id}),/已关闭/);
  for(const op of ["preview","save","export","issue"])await assert.rejects(worker.history({op,id}));
  assert.deepEqual(await worker.history({op:"get",id}),saved);
  await worker.stop();
  const next=start();
  assert.equal((await next.list()).items[0].status,"disabled");
  const state=join(dir,"bridge-plugins-v1.json");
  assert.doesNotMatch(await readFile(state,"utf8"),/synthetic|description|report_id/);
  await next.set(true);
  await assert.rejects(next.feedback({op:"save",id:stale.report_id}),/重新预览/);
  assert.deepEqual(await next.feedback({op:"get",id}),saved);
  const preview=await next.feedback({op:"preview",draft});
  await next.set(false);
  await next.set(true);
  await assert.rejects(next.feedback({op:"save",id:preview.report_id}),/重新预览/);
  await next.set(false);
  await next.history({op:"delete",id});
  assert.deepEqual(await next.history({op:"list"}),[]);
});

test("native confirmation cannot outlive removal, disable or disable followed by enable",async t=>{
  const {start,dir,id}=await fixture(t);
  const worker=start(),second=start(),filePath=join(dir,"feedback.json");
  let prompts=0,opened=0;
  const share=(op,run)=>shareSavedFeedback({op,id},{worker,shell:{openExternal:()=>{opened++;}},
    dialog:{showMessageBox:async()=>{prompts++;await run();return {response:1};},
      showSaveDialog:async()=>{prompts++;await run();return {filePath};}}});
  await assert.rejects(share("export",()=>second.set(false)),/设置已变化/);
  await assert.rejects(access(filePath),{code:"ENOENT"});
  await assert.rejects(share("issue",()=>{}),/已关闭/);
  assert.equal(prompts,1);
  await second.set(true);
  await assert.rejects(share("issue",async()=>{await second.set(false);await second.set(true);}),/设置已变化/);
  await assert.rejects(share("issue",()=>second.history({op:"delete",id})),/不存在/);
  assert.equal(opened,0);
});

test("safe boot preserves projects, jobs and choices; no management, history or service via headless IPC",async t=>{
  const {start,dir,id,saved}=await fixture(t);
  await seed(dir,2);
  const before=await readFile(join(dir,"jobs.json"));
  const safe=start({coreOnly:true});
  assert.equal((await safe.list()).coreOnly,true);
  await assert.rejects(safe.set(true));
  await assert.rejects(safe.feedback({op:"get",id}));
  assert.deepEqual(await safe.history({op:"get",id}),saved);
  const overview=await safe.request({kind:"project_center",payload:{op:"overview"}});
  assert.equal(overview.stats.tasks,20);
  await safe.stop();
  assert.deepEqual(await readFile(join(dir,"jobs.json")),before);
  await assert.rejects(access(join(dir,"bridge-plugins-v1.json")),{code:"ENOENT"});
  const headless=start({desktop:false});
  for(const kind of ["extensions","feedback_history","product_feedback","feedback_share"])
    await assert.rejects(headless.request({kind,payload:{op:"list"}}),/Unknown worker/);
});
