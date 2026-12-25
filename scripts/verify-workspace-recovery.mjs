// Isolated accelerated acceptance. The job and its clock are synthetic.
// Only status, watch and incremental log reads reach the temporary node.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {advancePlan,totals} from "../src/backend/objective-plans.mjs";
import {localContext} from "../src/backend/harness-admin.mjs";
import {digest} from "../src/backend/harness-profile.mjs";
import {readLedger} from "../src/backend/harness-budget.mjs";
import {atomicJSON,readJSON} from "../src/backend/storage.mjs";
import {stateFile} from "../src/backend/workspace-node.mjs";
import {objectives} from "../tests/fixtures/objectives.mjs";
import {registerNode} from "../tests/fixtures/workspace-node.mjs";

const cleanup=[];
const size=x=>Buffer.byteLength(JSON.stringify(x));
const hours=6*3600*1000;
try {
  const f=await objectives({after:fn=>cleanup.push(fn)});
  const {host,card}=f;
  await host.write("move",{card:card.id,version:1,action:"claim"});
  await host.bind();
  const {a,space,config,dir,write,create}=await registerNode(f,host);
  config.maxSeconds=22000;
  await write();
  const {instance,node}=await a.request(create);
  const ctx=await localContext(host.service,host.id);
  const source={id:randomUUID(),project:host.id,registration:host.registration,node,version:"v1",commit:create.commit};
  const action={id:"check",source:source.id,registration:host.registration,version:source.version,node,device:a.id,
    commit:source.commit,space,request:randomUUID(),state:"pending",action:"diff",tokens:0,seconds:22000,
    after:[],history:[],limit:1,queued:0};
  const id=randomUUID(),file=stateFile(dir),saved=path.join(f.temp,"plan.json");
  const log=Buffer.from("line\n".repeat(7000));
  const idle=process.memoryUsage.rss(),start=performance.now();
  let peak=idle,clock=0,starts=0,queries=0,lost=0,logBytes=0,offline=0,modelCalls=0;
  const unexpected=[];
  let plan={tasks:[action],parallel:1,limitSeconds:22000,limitTokens:0,bytes:0};
  const env={service:host.service,g:{sources:[source]},time:()=>clock,save:()=>atomicJSON(saved,plan),
    resolve:async()=>({s:source,ctx:{...ctx,recheck:async()=>{}}}),
    access:async(_project,_board,{action:p})=>{
      if(p.kind==="status") return a.request(p);
      if(p.kind==="run") {
        if(["codex","agy"].includes(p.check)) ++modelCalls;
        ++starts;
        assert.equal(p.check,"diff");
        assert.equal(starts,1);
        assert.equal((await readJSON(saved)).tasks[0].inputHash,digest(p));
        const state=await readJSON(file);
        state.jobs.push({...p,node,id,hash:digest(p),device:a.id,epoch:1,status:"running",started:1,at:1,
          heartbeat:Date.now(),bytes:log.length,tokens:0});
        await fs.writeFile(path.join(dir,id+".log"),log);
        await atomicJSON(file,state);
        throw Error("simulated lost start response");
      }
      if(p.kind!=="watch" || p.request!==action.request) unexpected.push(p.kind);
      assert.equal(p.kind,"watch");
      assert.equal(p.request,action.request);
      ++queries;
      if(clock>=hours/2 && clock<hours/2+180000) {
        ++offline;
        throw Error("simulated disconnect");
      }
      const result=await a.request(p);
      assert.equal(result.job.id,id);
      assert.equal(result.jobs,undefined);
      if(result.job.status==="passed" && !lost) {
        lost=size(result);
        throw Error("simulated lost completion response");
      }
      return result;
    }};
  const read=async offset=>{
    const p={kind:"read",job:id,instance,offset};
    const out=await a.request(p);
    logBytes+=size(p)+size(out);
    assert.equal(out.incomplete,false);
    assert.deepEqual(Buffer.from(out.log,"base64"),log.subarray(offset,out.next));
    return out.next;
  };
  await advancePlan(env,plan);
  assert.equal(plan.tasks[0].state,"unknown");
  const cursor=path.join(f.temp,"cursor.json");
  await atomicJSON(cursor,{id,offset:await read(0)});
  // Same 2-to-60 second backoff as the coordinator, with no wall-clock sleep.
  let interval=2000,restored=false;
  while(clock<hours) {
    clock=Math.min(hours,clock+interval);
    if(!restored && clock>=hours/2) {
      plan=await readJSON(saved);
      restored=true;
    }
    const before=plan.tasks[0].state;
    await advancePlan(env,plan);
    if(clock>=hours/2 && clock<hours/2+180000) assert.equal(plan.tasks[0].state,"unknown");
    interval=before===plan.tasks[0].state?Math.min(interval*2,60000):2000;
    peak=Math.max(peak,process.memoryUsage.rss());
  }
  const state=await readJSON(file);
  assert.equal(state.jobs.length,1);
  Object.assign(state.jobs[0],{status:"passed",ended:hours+1,unchanged:true,exit:0});
  await atomicJSON(file,state);
  await advancePlan(env,plan);
  assert.ok(lost>0);
  assert.equal(plan.tasks[0].state,"unknown");
  assert.equal(totals(plan).reserved,22000);
  plan=await readJSON(saved);
  await advancePlan(env,plan);
  await advancePlan(env,plan);
  const ledger=await readLedger(ctx);
  assert.deepEqual(unexpected,[]);
  assert.equal(starts,1);
  assert.equal(modelCalls,0);
  assert.ok(offline>0 && restored);
  assert.equal(totals(plan).starts,1);
  assert.equal(totals(plan).reserved,0);
  assert.equal(totals(plan).seconds,hours/1000);
  assert.equal(ledger.jobs,1);
  assert.equal(ledger.executionMs,hours);
  assert.equal(plan.status,"complete");
  assert.equal(totals(plan).tokens,0);
  const restart=await readJSON(cursor);
  assert.equal(restart.id,id);
  let offset=restart.offset;
  while(offset<log.length) {
    const next=await read(offset);
    assert.ok(next>offset);
    offset=next;
  }
  console.log(JSON.stringify({platform:process.platform,simulatedSeconds:hours/1000,elapsedMs:Math.round(performance.now()-start),
    simulatedStarts:starts,watchAttempts:queries,offlineAttempts:offline,modelCalls,chargedMs:ledger.executionMs,planBytes:plan.bytes,
    lostTerminalResponseBytes:lost,logRequestAndResponseBytes:logBytes,resumeOffset:restart.offset,finalOffset:offset,
    idleRss:idle,sampledPeakRss:peak}));
} finally {
  for(const fn of cleanup.reverse()) await fn();
}
