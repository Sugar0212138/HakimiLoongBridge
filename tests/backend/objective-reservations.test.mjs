import assert from "node:assert/strict";
import test from "node:test";
import {randomUUID} from "node:crypto";
import {objectives} from "../fixtures/objectives.mjs";
import {registerNode} from "../fixtures/workspace-node.mjs";
import {localContext} from "../../src/backend/harness-admin.mjs";
import {advancePlan,totals} from "../../src/backend/objective-plans.mjs";
import {configureHarness,digest} from "../../src/backend/harness-profile.mjs";
import {readLedger} from "../../src/backend/harness-budget.mjs";

async function prepare(t) {
  const f=await objectives(t);
  const {host,card}=f;
  await host.write("move",{card:card.id,version:1,action:"claim"});
  await host.bind();
  const node=await registerNode(f,host);
  await node.a.request(node.create);
  const ctx=await localContext(host.service,host.id);
  const s={id:randomUUID(),project:host.id,registration:host.registration,version:"v1",node:node.scope.node,commit:node.create.commit};
  const step={id:"step",source:s.id,node:s.node,device:node.a.id,registration:s.registration,version:s.version,commit:s.commit,
    space:node.space,request:randomUUID(),state:"pending",action:"diff",history:[],seconds:20,tokens:0,after:[],limit:2,queued:Date.now()};
  const plan={tasks:[step],limitSeconds:60,limitTokens:1000,parallel:2,bytes:0};
  let snapshot,late,attempts=0;
  const env={service:host.service,time:Date.now,g:{sources:[s]},save:async()=>{snapshot??=structuredClone(plan);},
    resolve:async()=>({s,ctx:{...ctx,recheck:async()=>{}}}),
    access:async(id,ref,{action})=>{
      if(action.kind==="run") {
        late=action;
        attempts++;
        throw Error("disconnect before delivery");
      }
      return node.a.request(action);
    }};
  return {env,node,ctx,plan,step,host,durable:()=>structuredClone(snapshot),late:()=>late,attempts:()=>attempts};
}

test("cancellation closes a never-delivered request at the original node before releasing the project budget",async t=>{
  const {env,ctx,plan,node,durable,late,attempts}=await prepare(t);
  await advancePlan(env,plan);
  const restored=durable();
  assert.equal(restored.tasks[0].state,"reserved");
  assert.equal((await readLedger(ctx)).jobs,1);
  await advancePlan(env,restored);
  assert.equal(restored.tasks[0].state,"unknown");
  assert.equal(totals(restored).reserved,20);
  restored.cancel=true;
  const access=env.access;
  env.access=async(...args)=>{
    const out=await access(...args);
    if(args[2].action.kind==="cancelPending") throw Error("lost cancellation receipt");
    return out;
  };
  await advancePlan(env,restored);
  assert.equal(restored.status,"cancelling");
  assert.equal((await readLedger(ctx)).jobs,1);
  env.access=access;
  await advancePlan(env,restored);
  assert.equal(restored.status,"cancelled");
  assert.equal(totals(restored).reserved,0);
  assert.equal(totals(restored).starts,0);
  assert.equal((await readLedger(ctx)).jobs,0);
  await assert.rejects(node.a.request(late()),/取消/);
  assert.equal((await node.a.request({kind:"status"})).jobs.length,0);
  assert.equal(attempts(),1);
  const before=durable();
  before.cancel=true;
  await advancePlan(env,before);
  assert.equal(before.status,"cancelled");
  assert.equal((await readLedger(ctx)).jobs,0);
});

test("missing capability, different node state and a previously observed job keep the hold",async t=>{
  const {env,ctx,plan,node,durable,late}=await prepare(t);
  await advancePlan(env,plan);
  const restored=durable();
  restored.cancel=true;
  const access=env.access;
  let calls=0;
  for(const override of [{features:[]},{instance:randomUUID()}]) {
    env.access=async(...args)=>{
      if(args[2].action.kind==="cancelPending") calls++;
      return {...await access(...args),...override};
    };
    await advancePlan(env,restored);
    assert.equal(restored.status,"cancelling");
  }
  restored.tasks[0].job=randomUUID();
  env.access=async(...args)=>{
    if(args[2].action.kind==="cancelPending") calls++;
    return access(...args);
  };
  await advancePlan(env,restored);
  assert.equal(calls,0);
  assert.equal((await readLedger(ctx)).jobs,1);
  await assert.rejects(node.a.request({...late(),instance:randomUUID()}),/登记已变化/);
  node.config.grants[0].rights=["view"];
  await node.write();
  await assert.rejects(node.a.request({kind:"cancelPending",instance:late().instance,request:late().request,
    space:late().space,inputHash:digest(late())}),/授权/);
});

test("a job already registered on the node cannot be classified as never started",async t=>{
  const {node,step}=await prepare(t);
  const p={kind:"run",space:step.space,commit:step.commit,request:step.request,check:"diff",seconds:20};
  const {job}=await node.a.request(p);
  const {instance}=await node.a.request({kind:"status"});
  const query={kind:"cancelPending",request:p.request,space:p.space,inputHash:digest(p),instance};
  const actual=await node.a.request(query);
  assert.equal(actual.job.id,job.id);
  assert.equal(actual.closed,undefined);
  await assert.rejects(node.a.request({...query,inputHash:"0".repeat(64)}));
  for(let i=0;i<100;i++) {
    const view=await node.a.request({kind:"status"});
    if(view.jobs[0].status==="passed") return;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.fail("worker did not complete");
});

test("a crash after project admission cannot leave an invisible budget reservation",async t=>{
  const {plan,env,ctx,durable,node}=await prepare(t);
  const save=env.save;
  env.save=async()=>{
    if((await readLedger(ctx)).jobs>0) throw Error("simulated crash");
    await save();
  };
  await assert.rejects(advancePlan(env,plan),/crash/);
  const persisted=durable();
  assert.ok(persisted);
  assert.equal(persisted.tasks[0].state,"reserved");
  assert.equal(persisted.tasks[0].charged,true);
  assert.equal(persisted.tasks[0].inputHash,plan.tasks[0].inputHash);
  assert.equal((await readLedger(ctx)).jobs,1);
  persisted.cancel=true;
  env.save=save;
  await advancePlan(env,persisted);
  assert.equal((await readLedger(ctx)).jobs,0);
  assert.equal((await node.a.request({kind:"status"})).jobs.length,0);
});

test("two plans share one project token limit while a request is outstanding",async t=>{
  const {host,ctx,env,step,plan,attempts}=await prepare(t);
  await configureHarness(host.dir,host.id,{budget:{...ctx.policy.budget,maxTokens:80}});
  ctx.policy.budget.maxTokens=80;
  ctx.policy.team={parallel:2};
  Object.assign(step,{action:"codex",task:"synthetic",tokens:50});
  const other=structuredClone(plan);
  other.tasks[0].request=randomUUID();
  const access=env.access;
  env.access=async(...args)=>{
    const packet=await access(...args);
    return {...packet,actions:["codex"]};
  };
  await Promise.all([advancePlan(env,plan),advancePlan(env,other)]);
  assert.equal(attempts(),1);
  assert.equal((await readLedger(ctx)).jobs,1);
  assert.deepEqual([plan,other].map(p=>p.tasks[0].reason||p.tasks[0].state).sort(),["budget","unknown"]);
  const holder=plan.tasks[0].state==="unknown"?plan:other;
  const waiting=holder===plan?other:plan;
  holder.cancel=true;
  await advancePlan(env,holder);
  assert.equal((await readLedger(ctx)).jobs,0);
  await advancePlan(env,waiting);
  assert.equal(attempts(),2);
});

test("time and parallel slots are both reserved across plans until a known outcome",async t=>{
  const {env,ctx,plan,step,attempts,node}=await prepare(t);
  node.config.maxSeconds=60;
  await node.write();
  ctx.policy.budget.maxExecutionMinutes=1;
  ctx.policy.team={parallel:2};
  step.seconds=40;
  const next=structuredClone(plan);
  next.tasks[0].request=randomUUID();
  await advancePlan(env,plan);
  await advancePlan(env,next);
  assert.equal(next.tasks[0].reason,"budget");
  ctx.policy.budget.maxExecutionMinutes=10;
  ctx.policy.team.parallel=1;
  await advancePlan(env,next);
  assert.equal(attempts(),1);
  assert.equal(next.tasks[0].reason,"budget");
  ctx.policy.team.parallel=2;
  await advancePlan(env,next);
  assert.equal(attempts(),2);
});
