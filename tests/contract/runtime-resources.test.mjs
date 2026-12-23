import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {EventEmitter} from "node:events";
import {createSnapshotStream, createIdleReclaimer, DetailCache, desktopMemory} from "../../src/desktop/runtime-resources.mjs";
import {snapshotInterval, summaryInterval, unpackSnapshot} from "../../src/shared/runtime-policy.mjs";
import {DesktopWindowStateSchema} from "../../src/shared/schemas.mjs";
import {readLocalSession,createModelReader} from "../../src/backend/local-sessions.mjs";
import {WindowStateStore} from "../../src/desktop/window-state.mjs";
import {createWorkerRuntime} from "../../src/desktop/backend-worker.mjs";
import {Storage} from "../../src/backend/storage.mjs";

async function tmp(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bridge-runtime-"));
  t.after(()=>fs.rm(dir,{force:true,recursive:true,maxRetries:3}));
  return dir;
}
test("a legacy desktop defaults to balanced mode, persists user selection and backs off while hidden",async t=>{
  const dir=await tmp(t);
  const store=new WindowStateStore(dir);
  const initial=await store.load([]);
  assert.equal(initial.resourceMode,"balanced");
  assert.equal(snapshotInterval(initial,true),1800);
  assert.equal(snapshotInterval(initial,false),10000);
  assert.equal(snapshotInterval({...initial,collapsed:true},true),0);
  assert.equal(snapshotInterval({...initial,visible:false},true),0);
  assert.equal(summaryInterval(initial,false,false),30000);
  assert.equal(summaryInterval({...initial,collapsed:true},true,false),6000);
  assert.equal(snapshotInterval({...initial,resourceMode:"fast"},false),2500);
  store.update({resourceMode:"eco"});
  await store.flush();
  const saved=await new WindowStateStore(dir).load([]);
  assert.equal(snapshotInterval(saved,false),20000);
  assert.throws(()=>DesktopWindowStateSchema.parse({resourceMode:"bad"}));
});

test("the worker never caches a full snapshot and reconstructs edits, removals and reorders across JSON IPC",()=>{
  const stream=createSnapshotStream();
  const send=(v,token)=>JSON.parse(JSON.stringify(stream.pack(v,token)));
  const a={jobId:"a",title:"same",events:["large".repeat(5000)]}, b={jobId:"b",title:"same"};
  const first={jobs:[a,b],selectedJob:a,workOrders:[],engine:{runningJobs:1},board:null,activeSessionId:"old"};
  const p=send(first);
  const base=unpackSnapshot(p);
  assert.deepEqual(base,first);
  const same=send(first,p.token);
  assert.equal(same.same,true);
  assert.ok(JSON.stringify(same).length<100);
  assert.equal(unpackSnapshot(same,base),base);
  const changed={...first,jobs:[{...b,title:"edit"},a],activeSessionId:undefined};
  const next=send(changed,same.token);
  assert.equal(next.rows.jobs[1],0);
  assert.ok(!JSON.stringify(next).includes("largelarge"));
  const merged=unpackSnapshot(next,base);
  assert.deepEqual(merged,JSON.parse(JSON.stringify(changed)));
  assert.equal(merged.jobs[1],base.jobs[0]);
  const last={jobs:[],selectedJob:null};
  const end=send(last,next.token);
  assert.deepEqual(unpackSnapshot(end,merged),last);
  // A lost reply or memory release must fall back to a complete transfer.
  const stale=send(first,p.token);
  assert.deepEqual(unpackSnapshot(stale),first);
  stream.clear();
  assert.deepEqual(unpackSnapshot(send(first,stale.token)),first);
});

test("desktop poll publishes a matching tray summary without a second read and rejects unrelated tools",async t=>{
  const dir=await tmp(t);
  const store=new Storage(dir);
  let reads=0,summary;
  const jobs=store.jobs.bind(store);
  store.jobs=async()=>{reads++; return jobs();};
  const actions=[];
  let settled=0,finish;
  const worker=createWorkerRuntime({store,home:dir,desktop:true,onDesktopSummary:value=>{summary=value;},
    onTurnSettled:()=>{settled++;},
    gemini:{close(){},async resources(action,idleMs){actions.push([action,idleMs]);return null;}},
    health:async()=>({status:"ok",codex:{warnings:[]},agy:{warnings:[]},localSessions:{},reverseBridge:{logEntries:0}})});
  try {
    const done=new Promise(resolve=>{finish=resolve;});
    worker.overseer.live.set("fake",{done});
    const poll=token=>worker.handleMessage({kind:"desktop_poll",args:{scope:"all"},token});
    const packet=await poll();
    const snap=unpackSnapshot(packet);
    assert.equal(reads,1);
    assert.equal(summary.todayTokens,snap.usageSummary.todayTotal.totalTokens);
    assert.equal(summary.runningJobs,snap.engine.runningJobs);
    const next=await poll(packet.token);
    assert.deepEqual(unpackSnapshot(next,snap).scope,"all");
    finish();
    await done;
    worker.overseer.live.delete("fake");
    assert.equal(settled,1);
    await assert.rejects(worker.handleMessage({kind:"desktop_poll",args:{scope:"invalid"}}));
    await assert.rejects(worker.handleMessage({kind:"invoke_tool",name:"resources"}),/Disallowed/);
    await assert.rejects(worker.handleMessage({kind:"resource_mode",mode:"unknown"}));
    await worker.handleMessage({kind:"resource_mode",mode:"fast"});
    const result=await worker.handleMessage({kind:"resources",release:true});
    assert.equal(result.mode,"fast");
    assert.ok(result.rss>0);
    assert.deepEqual(actions,[["release",0]]);
    const full=await poll(next.token);
    assert.deepEqual(unpackSnapshot(full).scope,"all");
  } finally {
    worker.overseer.live.delete("fake");
    await worker.handleMessage({kind:"shutdown",abortLocal:true});
  }
});

test("concurrent startup views share recovery, see its changes and never cache subsequent external jobs",async t=>{
  const dir=await tmp(t);
  const store=new Storage(dir);
  const {spawnSync}=await import("node:child_process");
  const child=spawnSync(process.execPath,["-e",""],{stdio:"ignore",windowsHide:true});
  assert.equal(child.status,0);
  const stamp=new Date().toISOString();
  const job={jobId:"managed",title:"waiting for evidence",driver:"exec",status:"running",whipCount:0,
    sandbox:"workspace-write",ownerPid:child.pid,startedAt:stamp,updatedAt:stamp,cwd:dir,changeRequest:{key:"local"}};
  await store.mutateJobs(jobs=>jobs.push(job));
  const original=store.recoverInterrupted.bind(store);
  let recoveries=0;
  store.recoverInterrupted=async args=>{
    recoveries++;
    assert.equal(args.managedOnly,true);
    assert.equal(args.jobs[0].jobId,job.jobId);
    return original(args);
  };
  const worker=createWorkerRuntime({desktop:true,store,home:dir,gemini:{close(){}}});
  try {
    const read=()=>worker.handleMessage({kind:"desktop_summary"});
    const views=await Promise.all([read(),read()]);
    assert.equal(recoveries,1);
    assert.deepEqual(views.map(v=>[v.totalJobs,v.runningJobs]),[[1,0],[1,0]]);
    assert.equal((await store.jobs())[0].status,"failed");
    await store.mutateJobs(jobs=>jobs.unshift({...job,jobId:"cli",changeRequest:undefined}));
    const next=await read();
    assert.equal(next.runningJobs,1);
    assert.equal(next.activeJobTitle,job.title);
    assert.equal(recoveries,1);
  } finally { await worker.handleMessage({kind:"shutdown",abortLocal:true}); }
});

test("app-server reclamation honors idle time, changes of process and all outstanding operations",()=>{
  let now=0,stopped=0;
  const app=Object.assign(new EventEmitter(),{child:{pid:27},pending:new Map(),activeTurns:new Map(),
    stop(){ stopped++; this.child=null; }});
  const engine={app,live:new Map(),reservations:new Set(),driver:"app-server",state:"ready"};
  const reclaim=createIdleReclaimer(engine,()=>now);
  assert.equal(reclaim("balanced"),"warm");
  now=599999;
  assert.equal(reclaim("balanced"),"warm");
  now++;
  assert.equal(reclaim("fast"),"warm");
  for (const key of [app.pending,app.activeTurns,engine.live]) {
    key.set("k",true);
    assert.equal(reclaim("eco",true),"busy"); key.clear();
  }
  engine.reservations.add("job");
  assert.equal(reclaim("eco",true),"busy");
  engine.reservations.clear();
  engine.quotaProbe=Promise.resolve();
  assert.equal(reclaim("eco",true),"busy"); engine.quotaProbe=null;
  app.starting=true;
  assert.equal(reclaim("eco",true),"busy"); app.starting=false;
  app.on("notification",()=>{});
  assert.equal(reclaim("eco",true),"busy"); app.removeAllListeners();
  assert.equal(reclaim("eco",true,true),"busy");
  assert.equal(stopped,0);
  now+=180000;
  app.child={pid:28};
  assert.equal(reclaim("eco"),"warm");
  now+=180000;app.lastUsedAt=now;
  assert.equal(reclaim("eco"),"warm");
  now+=180000;
  assert.equal(reclaim("eco"),"released");
  assert.equal(stopped,1);
  assert.equal(engine.state,"idle");
  assert.equal(reclaim("eco",true),"offline");
  app.child={pid:29};
  assert.equal(reclaim("fast",true),"released");
  assert.equal(stopped,2);
});

test("local display cache verifies file version and read limits, resizes and rejects late fills after release",async t=>{
  const home=await tmp(t);
  const cache=new DetailCache("balanced");
  const folder=path.join(home,"sessions","2026","12","13");
  await fs.mkdir(folder,{recursive:true});
  const file=path.join(folder,"sample.jsonl");
  const message=text=>JSON.stringify({type:"event_msg",payload:{type:"user_message",message:text}})+"\n";
  await fs.writeFile(file,message("first"));
  const read=opts=>readLocalSession({thread_id:"sample",...opts},home,cache);
  const first=await read();
  assert.equal(first.turns[0].text,"first");
  assert.equal(await read(),first);
  assert.equal((await read({max_chars_per_turn:2})).turns[0].text,"fi");
  await fs.appendFile(file,message("second"));
  assert.equal((await read()).turns.at(-1).text,"second");
  assert.equal(cache.entries.size,3);
  cache.resize("eco");
  assert.equal(cache.entries.size,1);
  const generation=cache.generation;
  cache.clear();
  cache.put("stale",first,generation);
  assert.equal(cache.entries.size,0);
  await fs.unlink(file);
  const missing=await read();
  assert.equal(missing.lookupStatus,"missing_file");
  assert.deepEqual(missing.turns,[]);
});

test("model metadata reuse invalidates on either Codex source file changing",async t=>{
  const dir=await tmp(t);
  const file=path.join(dir,"models_cache.json");
  await fs.writeFile(file,JSON.stringify([{slug:"model-a",instructions:"hidden"}]));
  const read=createModelReader(dir);
  const first=await read();
  assert.equal(await read(),first);
  assert.equal(JSON.stringify(first).includes("hidden"),false);
  await fs.writeFile(path.join(dir,"config.toml"),'model = "configured"');
  assert.equal((await read())[0].id,"configured");
  await fs.writeFile(file,JSON.stringify([{slug:"model-two"}]));
  assert.equal((await read())[1].id,"model-two");
});

test("desktop memory distinguishes Electron KiB, worker RSS bytes and a separate service",()=>{
  const result=desktopMemory([{type:"Browser",pid:1,memory:{workingSetSize:1024}},{type:"Tab",pid:2,memory:{workingSetSize:1024}}],
    {pid:3,rss:1024},{pid:4,rss:8192,webMcpEnabled:true});
  assert.equal(result.rows.length,4);
  assert.equal(result.desktopBytes,2*1048576+1024);
  assert.equal(result.rows[3].bytes,8192);
});
