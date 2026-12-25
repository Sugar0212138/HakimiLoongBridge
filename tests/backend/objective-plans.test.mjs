import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {objectives} from "../fixtures/objectives.mjs";
import {registerNode} from "../fixtures/workspace-node.mjs";
import {startWorkspaceNode} from "../../src/backend/workspace-service.mjs";
import {advancePlan,totals} from "../../src/backend/objective-plans.mjs";
import {localContext} from "../../src/backend/harness-admin.mjs";
import {readLedger} from "../../src/backend/harness-budget.mjs";
import {digest} from "../../src/backend/harness-profile.mjs";
import {stateFile} from "../../src/backend/workspace-node.mjs";
import {readJSON} from "../../src/backend/storage.mjs";

const task=(s,id,action,after=[])=>({id,source:s.id,action,after,criteria:"test",task:"inspect",seconds:25});
test("DAG is checked before arming and human approval and pause gate later work",async t=>{
  const {act,attach,host}=await objectives(t);
  const paper=await attach("paper","P");
  const plan=randomUUID(),a=task(paper,"a","inspect"),b=task(paper,"b","human",["a"]),c=task(paper,"c","inspect",["b"]);
  const input={tasks:[a,b,c],limitSeconds:60,limitTokens:0};
  await assert.rejects(act("propose",{...input,tasks:[{...a,after:["b"]},b]}),/循环/);
  await assert.rejects(act("propose",{...input,tasks:[b]}),/不存在/);
  await assert.rejects(act("propose",{...input,tasks:[{...a,action:"test"}]}),/副本/);
  const {confirm}=await act("propose",input);
  const arm={...input,confirm,plan};
  const r=await act("arm",arm);
  assert.deepEqual(r.tasks.map(t=>t.state),["done","pending","pending"]);
  assert.deepEqual((await act("arm",arm)).tasks,r.tasks);
  await assert.rejects(act("arm",{...arm,limitSeconds:61}),/内容变化/);
  await act("pause",{plan});
  await assert.rejects(act("decide",{plan,task:"b",note:"ok"}),/不可/);
  await act("resume",{plan});
  await host.service.store.updateSettings({activeController:"gemini"});
  const switched=await act("tick",{plan});
  assert.equal(switched.transfer.from,"agy");
  assert.equal(switched.status,"paused");
  assert.equal(switched.tasks[2].state,"pending");
  await act("resume",{plan});
  assert.equal((await act("decide",{plan,task:"b",note:"ok"})).status,"complete");
});

test("offline source shows only its last verification and never treats stale capacity as current",async t=>{
  const f=await objectives(t);
  const {act,attach,host,card}=f;
  await host.write("move",{card:card.id,version:1,action:"claim"});
  await host.bind();
  const fixture=await registerNode(f,host);
  const node=await startWorkspaceNode(fixture.dir);
  let live;
  const view=async()=>(await act("view")).sources[0];
  try {
    await fixture.connect(node.port,host,fixture.a);
    await attach(host.id,"server",{location:"server",board:{binding:host.binding,card:card.id}});
    live=await view();
    assert.equal(live.environment.os,process.platform);
    assert.equal(live.environment.free,1);
    assert.ok(live.environment.actions.includes("diff"));
    assert.ok(live.environment.checked>0);
  } finally {await node.close();}
  const offline=await view();
  assert.deepEqual(offline,{id:live.id,alias:live.alias,available:false,
    lastKnown:{checked:live.environment.checked,os:process.platform,node:live.node}});
  await assert.rejects(act("propose",{tasks:[{...task(live,"a","diff"),space:fixture.space}],limitTokens:0,limitSeconds:60}),/不可达/);
  const restored=await startWorkspaceNode(fixture.dir);
  try {
    await fixture.connect(restored.port,host,fixture.a);
    assert.equal((await view()).available,true);
    fixture.config.grants=[];
    await fixture.write();
    assert.deepEqual(await view(),{id:live.id,alias:live.alias,available:false});
  } finally {await restored.close();}
  assert.equal((await view()).lastKnown,undefined);
  assert.equal((await readJSON(stateFile(fixture.dir))).jobs.length,0);
});

test("workspace coordinator runs an actual isolated pinned Git check and only settles once",async t=>{
  const f=await objectives(t);
  const {act,attach,host,card}=f;
  await host.write("move",{card:card.id,version:1,action:"claim"});
  await host.bind();
  const fixture=await registerNode(f,host);
  const node=await startWorkspaceNode(fixture.dir);
  try {
    await fixture.connect(node.port,host,fixture.a);
    await fixture.a.request(fixture.create);
    const s=await attach(host.id,"gpu",{location:"server",board:{binding:host.binding,card:card.id}});
    const input={tasks:[{...task(s,"a","diff"),space:fixture.space}],limitTokens:0,limitSeconds:60};
    const {confirm}=await act("propose",input);
    const plan=randomUUID();
    let result=await act("arm",{...input,confirm,plan});
    for(let i=0;i<12 && result.status!=="complete";i++) {
      await delay(300);
      result=await act("tick",{plan});
    }
    assert.equal(result.status,"complete",JSON.stringify(result));
    assert.equal(result.usage.starts,1);
    assert.equal(result.usage.tokens,0);
    assert.equal(result.tasks[0].result.exit,0);
    const {audit}=await readJSON(stateFile(fixture.dir));
    assert.ok(audit.some(e=>e.kind==="watch" && e.job===result.tasks[0].job && e.request===result.tasks[0].request));
    assert.equal(audit.filter(e=>e.kind==="run").length,1);
    assert.deepEqual((await act("tick",{plan})).usage,result.usage);
    assert.equal((await fixture.a.request({kind:"status"})).jobs.length,1);
  } finally {await node.close();}
});

export async function simulation(f,lose=true) {
  const {host,goal}=f;
  const ctx=await localContext(host.service,host.id);
  const project={id:randomUUID(),project:host.id,node:randomUUID(),board:{},version:"1",commit:"f".repeat(40),registration:host.registration};
  const step={...task(project,"a","test"),space:randomUUID(),node:project.node,commit:project.commit,version:project.version,
    registration:host.registration,limit:2,history:[],seconds:22000,queued:0,tokens:0,request:randomUUID(),state:"pending"};
  let clock=10,starts=0,disk,offline=false,cancels=0,polls=0;
  const jobs=[];
  const plan={tasks:[step],parallel:2,limitSeconds:30000,limitTokens:0,bytes:0};
  const env={service:host.service,time:()=>clock,g:{sources:[project]},goal,save:()=>{disk=structuredClone(plan);},
    resolve:async()=>({s:project,ctx:{...ctx,recheck:async()=>{}}}),
    access:async(id,board,{action:a})=>{
      if(offline) throw Error("offline");
      if(a.kind==="run") {
        assert.equal(disk.tasks[0].state,"reserved");
        starts++;
        const job={...a,id:randomUUID(),node:project.node,at:clock,started:clock,status:"running",epoch:1,here:true,inputHash:digest(a)};
        jobs.push(job);
        if(lose) throw Error("lost receipt");
        return {job,node:project.node};
      }
      if(a.kind==="cancel") cancels++;
      polls++;
      return {node:project.node,jobs,actions:["test"],gpu:{id:"gpu0"},free:1,runsLeft:2,maxSeconds:86400,
        spaces:[{id:step.space,status:"ready"}]};
    }};
  return {env,ctx,plan,jobs,advance:ms=>clock+=ms,offline:v=>offline=v,stats:()=>({starts,cancels,polls}),disk:()=>structuredClone(disk)};
}

test("lost receipt, restart and accelerated six-hour run preserve holds, never redispatch and charge once",async t=>{
  const model=await simulation(await objectives(t));
  const {env,plan,stats,jobs,advance,offline,disk,ctx}=model;
  await advancePlan(env,plan);
  assert.equal(plan.tasks[0].state,"unknown");
  assert.equal(totals(plan).reserved,22000);
  const restored=disk();
  offline(true);
  await advancePlan(env,restored);
  assert.equal(restored.tasks[0].state,"unknown");
  offline(false);
  await advancePlan(env,restored);
  assert.equal(restored.tasks[0].job,jobs[0].id);
  advance(21600000);
  Object.assign(jobs[0],{status:"passed",ended:env.time(),exit:0});
  await advancePlan(env,restored);
  await advancePlan(env,restored);
  assert.equal(stats().starts,1);
  assert.equal(totals(restored).tokens,0);
  assert.equal(totals(restored).seconds,21600);
  assert.equal((await readLedger(ctx)).executionMs,21600000);
});

test("offline cancellation persists and GPU reservations and budget gate other work",async t=>{
  const {env,plan,stats,jobs,offline}=await simulation(await objectives(t),false);
  const other={...plan.tasks[0],id:"b",request:randomUUID(),node:randomUUID(),source:randomUUID()};
  const secondary={...env.g.sources[0],id:other.source,node:other.node,board:{secondary:true}};
  env.g.sources.push(secondary);
  plan.limitSeconds=60000;
  plan.tasks.push(other);
  const resolve=env.resolve;
  env.resolve=async id=>id===other.source?{...await resolve(id),s:secondary}:resolve(id);
  const access=env.access;
  env.access=async(id,board,action)=>board.secondary?{...await access(id,board,action),node:secondary.node}:access(id,board,action);
  await advancePlan(env,plan);
  assert.equal(stats().starts,1);
  assert.equal(other.state,"pending");
  assert.equal(other.reason,"busy");
  plan.limitSeconds=24000;
  await advancePlan(env,plan);
  assert.equal(other.reason,"budget");
  plan.cancel=true;
  offline(true);
  await advancePlan(env,plan);
  assert.equal(plan.status,"cancelling");
  assert.equal(stats().cancels,0);
  offline(false);
  await advancePlan(env,plan);
  assert.equal(stats().cancels,1);
  Object.assign(jobs[0],{status:"cancelled",ended:200});
  await advancePlan(env,plan);
  assert.equal(plan.status,"cancelled");
  assert.equal(stats().starts,1);
});
