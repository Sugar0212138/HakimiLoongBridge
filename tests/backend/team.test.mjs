import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { JobService } from "../../src/backend/job-service.mjs";
import { configureHarness,digest } from "../../src/backend/harness-profile.mjs";
import { localContext } from "../../src/backend/harness-admin.mjs";
import { readLedger } from "../../src/backend/harness-budget.mjs";

const fixture=async(t,overrides={})=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bridge-team-"));
  const root=path.join(dir,"trial"),adapter=path.join(dir,"adapter.mjs");
  const service=new JobService(dir,{autoStart:false,checkGitChanges:false,env:{}});
  t.after(async()=>{await service.dispose({abortActive:true});await fs.rm(dir,{recursive:true,force:true,maxRetries:4});});
  await fs.mkdir(path.join(root,"src"),{recursive:true});
  await fs.writeFile(path.join(root,"src/value.mjs"),"export const size=1");
  const body=`import fs from "node:fs";
    let raw="";
    for await (const data of process.stdin) raw+=data;
    const input=JSON.parse(raw);
    if(input.goal==="crash") process.exit(4);
    if(input.goal==="wait") await new Promise(r=>setTimeout(r,15000));
    try {fs.writeFileSync("unsafe","fail");process.exit(7)} catch {}
    await new Promise(r=>setTimeout(r,140));
    if(input.goal==="defer" && input.model==="large"){
      console.log('BRIDGE_ROLE {"summary":"quota","deferSeconds":10,"tokens":0}');
      console.log("ROLE_DONE");process.exit(0);
    }
    const verdict=input.role==="testing"?(input.goal==="fail"?"fail":input.goal==="ask"?"decision":"pass"):undefined;
    const edits=input.role==="development" || input.goal==="attack" ? [{"path":"src/value.mjs","text":"export const size="+input.goal}]:[];
    const measurement=input.role==="experiment"?{conditions:"synthetic-1",unit:"ms",samples:[5,6,5],mode:"simulated"}:undefined;
    console.log("BRIDGE_ROLE "+JSON.stringify({summary:input.files[0]?.text || input.goal,edits,measurement,verdict,tokens:4}));
    console.log("ROLE_DONE");`;
  await fs.writeFile(adapter,body);
  await service.projects.register({id:"team",rootDir:root,allowedSandboxes:["read-only","workspace-write"]});
  await service.store.updateSettings({sandbox:"workspace-write"});
  const policy={enabled:true,read:["src"],write:["src"],callers:["alice"],budget:{maxJobs:20},
    team:{cpu:4,memoryMiB:512,gpus:["device0"],parallel:3,maxCalls:12,roles:{exploration:"small",development:"large",
      experiment:"small",testing:"disabled",review:"small"},
      models:[{id:"small",adapter,sha256:digest(body)},{id:"large",adapter,sha256:digest(body)}]},...overrides};
  await configureHarness(dir,"team",policy);
  const {manageTeam}=await import("../../src/backend/team.mjs");
  const ctx=await localContext(service,"team");
  const call=(args,engine=service)=>manageTeam(engine,"team",args);
  return {call,root,dir,ctx,service,policy,adapter};
};
const task=(id,extra={})=>({id,role:"exploration",owner:id,goal:id,files:["src/value.mjs"],cpu:1,memoryMiB:128,...extra});
const dev=(id,tree,goal)=>task(id,{role:"development",tree,write:["src/value.mjs"],goal});
const run=(id,tasks)=>({action:"run",id,tasks});

test("two investigators overlap, competing worktrees expose owners and experiment GPU leases serialize",async t=>{
  const f=await fixture(t);
  const batch=run("batch",[task("a"),task("b"),dev("left","one","2"),dev("right","two","3"),
    task("m1",{role:"experiment",tree:"one",after:["left"],gpu:"device0"}),
    task("m2",{role:"experiment",tree:"two",after:["right"],gpu:"device0"})]);
  const [r]=await Promise.all([f.call(batch),f.call(batch)]);
  const result=await f.call({action:"status",id:batch.id});
  assert.equal(result.status,"completed",JSON.stringify(result));
  const [a,b,left,right,m1,m2]=result.tasks;
  assert.ok(Math.max(a.started,b.started)<Math.min(a.finished,b.finished));
  assert.ok(m1.started>=m2.finished || m2.started>=m1.finished);
  assert.equal(left.model,"large");
  assert.equal(a.model,"small");
  assert.equal(m1.result.summary,"export const size=2");
  assert.equal(m2.result.summary,"export const size=3");
  assert.equal(await fs.readFile(path.join(f.root,"src/value.mjs"),"utf8"),"export const size=1");
  assert.equal(result.comparisons[0].comparable,true);
  assert.deepEqual(result.conflicts[0].owners.sort(),["left","right"]);
  assert.equal(result.resources.gpus.length,0);
  assert.equal((await readLedger(f.ctx)).jobs,6);
  assert.equal((await f.call(batch)).tasks[0].receipt,a.receipt);
  await assert.rejects(f.call(run("batch",[task("other")])),/标识/);
  await assert.rejects(f.call(run("conflict",[dev("x","same","2"),dev("y","same","4")])),/冲突/);
  await assert.rejects(f.call(run("illegal",[task("x",{write:["src/value.mjs"]})])),/角色|只读/);
  await assert.rejects(f.call(run("escape",[task("x",{files:["../outside"]})])));
  assert.equal((await f.service.workspaceLocks.listActive()).length,0);
  assert.ok(r.id);
});

test("role failures, model denial, resource and budget exhaustion cannot grant another role",async t=>{
  const f=await fixture(t,{budget:{maxJobs:2}});
  const result=await f.call(run("bad",[task("a",{goal:"attack"}),task("b",{goal:"crash"}),
    task("c",{after:["b"]}),task("d",{role:"testing"}),task("e",{memoryMiB:600}),task("f")]));
  assert.deepEqual(result.tasks.map(r=>r.reason),["invalid_result","process","dependency","model","resources","budget"]);
  assert.equal((await readLedger(f.ctx)).jobs,2);
  assert.equal(result.resources.cpu,0);
  assert.equal(await fs.readFile(path.join(f.root,"src/value.mjs"),"utf8"),"export const size=1");
});

test("cancel and restart use persisted ownership and never resend a stopped role",async t=>{
  const f=await fixture(t);
  const req=run("cancel",[task("work",{goal:"wait",gpu:"device0"}),task("after",{after:["work"]})]);
  const live=f.call(req);
  let current;
  for(let i=0;i<150;i++){
    current=await f.call({action:"status",id:req.id}).catch(()=>null);
    if(current?.tasks[0].childPid) break;
    await new Promise(resolve=>setTimeout(resolve,20));
  }
  assert.ok(current?.tasks[0].childPid);
  const second=new JobService(f.dir,{autoStart:false,checkGitChanges:false,env:{}});
  t.after(()=>second.dispose({abortActive:true}));
  const owned=await f.call({action:"recover",id:req.id},second);
  assert.deepEqual(owned.resources.gpus,["device0"]);
  await f.call({action:"cancel",id:req.id},second);
  const cancelled=await live;
  assert.equal(cancelled.status,"cancelled");
  assert.equal(cancelled.resources.cpu,0);
  assert.equal((await f.call(req,second)).status,"cancelled");
  assert.equal((await readLedger(f.ctx)).jobs,1);
});

test("orphan recovery checks both owner and child before freeing device, settles once and leaves a trace",async t=>{
  const f=await fixture(t);
  const {reserveOperation,startOperation}=await import("../../src/backend/harness-budget.mjs");
  const {atomicJSON}=await import("../../src/backend/storage.mjs");
  const key=digest([f.ctx.folder,"lost"]);
  const receipt="role-"+digest([key,"orphan"]);
  await reserveOperation(f.ctx,"job",receipt,{team:key});
  await startOperation(f.ctx,"job",receipt);
  const pid=123456,child=123457;
  await atomicJSON(path.join(f.dir,"team-queue.json"),[{id:"lost",key,ownerPid:pid,revision:f.ctx.revision,
    status:"running",tasks:[{...task("orphan"),status:"running",gpu:"device0",receipt,childPid:child}]}]);
  f.service.isExited=p=>p===pid;
  const recover=()=>f.call({action:"recover",id:"lost"});
  const held=await recover();
  assert.equal(held.tasks[0].status,"uncertain");
  assert.deepEqual(held.resources.gpus,["device0"]);
  f.service.isExited=p=>p===pid || p===child;
  assert.equal((await recover()).tasks[0].reason,"interrupted");
  assert.equal((await recover()).resources.cpu,0);
  assert.equal((await readLedger(f.ctx)).unknownDurations,1);
  const actual=await f.call(run("next",[task("ok",{gpu:"device0"})]));
  assert.equal(actual.status,"completed");
  await fs.appendFile(f.adapter,"\n// changed");
  const denied=await f.call(run("changed",[task("bad")]));
  assert.equal(denied.tasks[0].reason,"authorization_or_input");
  assert.equal((await readLedger(f.ctx)).jobs,2);
});

const goalConfig=async t=>{
  const f=await fixture(t,{autonomy:{maxLevel:3,switchModels:["small"]}});
  await configureHarness(f.dir,"team",{team:{...f.policy.team,roles:{...f.policy.team.roles,planning:"small",testing:"small"}}});
  const {manageGoal}=await import("../../src/backend/autonomy.mjs");
  let time=100000;
  const call=(id,action,extra={},s=f.service)=>manageGoal(s,"team",{id,action,...extra},{clock:()=>time});
  const stage=(id,check="pass",goal="2")=>({id,goal,files:["src/value.mjs"],write:["src/value.mjs"],check});
  const create=(id,level,extra={})=>call(id,"create",{level,goal:"verify value",milestones:[stage("one")],
    budget:{actions:5,seconds:600,repeatFailures:2},...extra});
  return {...f,call,create,stage,advance:ms=>time+=ms};
};

test("L0 advises, L1 plans before explicit approval, L2 stops on failure, L3 iterates under the repeat limit",async t=>{
  const f=await goalConfig(t);
  await f.create("advice",0);
  const advice=await f.call("advice","run");
  assert.equal(advice.status,"advice");
  assert.match(advice.suggestions[0],/src\/value\.mjs.*pass/);
  assert.equal(advice.forecast.minimumActions,0);
  assert.equal((await readLedger(f.ctx)).jobs,0);
  await assert.rejects(f.call("advice","run",{level:3}));
  await f.create("ask",1);
  const ready=await f.call("ask","run");
  assert.equal(ready.status,"approval");
  assert.equal(ready.forecast.minimumActions,1);
  assert.equal(ready.spent.calls,1);
  assert.ok(ready.reports[0].summary);
  await assert.rejects(f.call("ask","approve",{confirm:"wrong"}));
  await f.call("ask","approve",{confirm:ready.confirm});
  const done=await f.call("ask","run");
  assert.equal(done.status,"completed");
  assert.equal(done.spent.calls,3);
  assert.ok(done.candidate);
  for (const level of [2,3]){
    const id="test"+level;
    await f.create(id,level,{milestones:[f.stage("bad","fail")]});
    const failed=await f.call(id,"run");
    assert.equal(failed.reason,level===2?"verification":"repeated_failure");
    assert.equal(failed.spent.actions,level===2?1:2);
    assert.equal(failed.remaining.actions,level===2?4:3);
    assert.equal(failed.candidate,null);
  }
  await f.create("sensitive",3,{milestones:[{...f.stage("manual"),sensitive:true}]});
  assert.equal((await f.call("sensitive","run")).status,"approval");
  await f.create("choice",3,{milestones:[f.stage("choice","ask")]});
  assert.equal((await f.call("choice","run")).status,"decision");
});

test("autonomy preserves receipts through quotas, takeover, withdrawal, deadlines and candidate rollback",async t=>{
  const f=await goalConfig(t);
  await f.create("wait",2,{milestones:[f.stage("first","pass","defer"),f.stage("second","pass","3")]});
  const quota=await f.call("wait","run");
  assert.equal(quota.status,"quota");
  const reboot=new JobService(f.dir,{autoStart:false,checkGitChanges:false,env:{}});
  t.after(()=>reboot.dispose({abortActive:true}));
  for(let i=0;i<8;i++) assert.equal((await f.call("wait","status",{},reboot)).spent.calls,1);
  assert.equal((await f.call("wait","run")).spent.calls,1);
  await assert.rejects(f.call("wait","switch",{model:"other"}));
  await f.call("wait","switch",{model:"small"});
  await f.call("wait","pause");
  assert.equal((await f.call("wait","run")).status,"paused");
  await f.call("wait","takeover");
  assert.equal((await f.call("wait","run")).status,"taken_over");
  await f.call("wait","resume");
  const done=await f.call("wait","run",{},reboot);
  assert.equal(done.status,"completed");
  assert.equal(done.candidates.length,2);
  const src=path.join(f.root,"src/value.mjs");
  await fs.writeFile(src,"// user edit");
  const restored=await f.call("wait","rollback");
  assert.equal(restored.candidate,done.candidates[0]);
  assert.equal(await fs.readFile(src,"utf8"),"// user edit");
  await f.create("one",3,{milestones:[f.stage("one","fail")],budget:{actions:1,seconds:60,repeatFailures:3}});
  assert.equal((await f.call("one","run")).reason,"actions");
  await f.create("late",3);
  f.advance(7200000);
  const late=await f.call("late","run");
  assert.equal(late.reason,"time");
  assert.equal(late.spent.calls,0);
  await f.create("withdraw",3);
  await configureHarness(f.dir,"team",{autonomy:null});
  assert.equal((await f.call("withdraw","run")).reason,"revoked");
});

test("lost goal dispatch remains unknown across reboot and monitoring never creates a new attempt",async t=>{
  const f=await goalConfig(t);
  const {atomicJSON,readJSON}=await import("../../src/backend/storage.mjs");
  const task=await f.create("lost",3);
  const file=path.join(f.ctx.folder,"goals",task.key+".json");
  const stored=await readJSON(file,null);
  await atomicJSON(file,{...stored,status:"running",pending:{id:"unknown-request",milestone:"one",started:100000}});
  const reboot=new JobService(f.dir,{autoStart:false,checkGitChanges:false,env:{}});
  t.after(()=>reboot.dispose({abortActive:true}));
  f.advance(300000);
  for (const action of ["run","status","run"]) {
    const receipt=await f.call("lost",action,{},reboot);
    assert.equal(receipt.status,"uncertain");
    assert.equal(receipt.pending.id,"unknown-request");
  }
  assert.equal((await readLedger(f.ctx)).jobs,0);
  assert.equal((await f.call("lost","cancel")).pending.id,"unknown-request");
  assert.equal((await f.call("lost","run")).status,"cancelled");
});

test("a running isolated goal can be cancelled while its worker is silent",async t=>{
  const f=await goalConfig(t);
  await f.create("silent",2,{milestones:[f.stage("long","pass","wait")]});
  const active=f.call("silent","run");
  for(let i=0;i<200;i++){
    const status=await f.call("silent","status");
    if(status.pending && (await readLedger(f.ctx)).jobs===1) break;
    await new Promise(resolve=>setTimeout(resolve,20));
  }
  await f.call("silent","cancel");
  const final=await active;
  assert.equal(final.status,"cancelled");
  assert.ok(final.reports[0]?.id || final.pending?.id);
  assert.equal((await readLedger(f.ctx)).jobs,1);
  assert.equal((await f.call("silent","run")).status,"cancelled");
});

test("pausing during development holds the next verification until explicit resume",async t=>{
  const f=await goalConfig(t);
  await f.create("hold",2);
  const running=f.call("hold","run");
  const delay=()=>new Promise(resolve=>setTimeout(resolve,20));
  const queue=async()=>JSON.parse(await fs.readFile(path.join(f.dir,"team-queue.json"),"utf8").catch(()=>"[]"))[0];
  for(let i=0;i<250 && !(await queue())?.tasks[0].childPid;i++) await delay();
  assert.equal((await f.call("hold","pause")).status,"paused");
  try {
    for(let i=0;i<250 && (await queue()).tasks[0].status!=="completed";i++) await delay();
    await f.call("hold","takeover");
    for(let i=0;i<16;i++) await delay();
    assert.equal((await readLedger(f.ctx)).jobs,1);
    assert.equal((await queue()).tasks[1].status,"pending");
  } finally {
    await f.call("hold","resume");
    await running;
  }
  const done=await f.call("hold","run");
  assert.equal(done.status,"completed");
  assert.equal(done.spent.calls,2);
  assert.equal((await readLedger(f.ctx)).jobs,2);
});
