import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {createProjectCenter} from "../../src/backend/project-center.mjs";
import {createWorkerRuntime} from "../../src/desktop/backend-worker.mjs";
import {ProjectRegistry} from "../../src/backend/project-registry.mjs";
import {projectFolder,digest} from "../../src/backend/harness-profile.mjs";
import {atomicJSON,Storage} from "../../src/backend/storage.mjs";
import {APP_TOOL_NAMES} from "../../src/shared/schemas.mjs";

const at=new Date(2026,9,24,12).getTime(),when=(offset=0)=>new Date(at+offset).toISOString();
async function setup(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"bridge-center-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5}));
  const dir=path.join(root,"state"),registry=new ProjectRegistry(dir);
  const register=async(id,name=id)=>{
    const rootDir=path.join(root,name);
    await fs.mkdir(rootDir,{recursive:true});
    return registry.register({id,rootDir});
  };
  const p=await register("sample");
  await register("empty");
  const folder=projectFolder(dir,p),reg=path.basename(folder);
  const job={title:"original",projectId:p.id,registrationId:p.registrationId,status:"completed",finishedAt:when(),jobId:"j1",sessionId:"a"};
  let clock=at;
  const call=createProjectCenter(dir,{clock:()=>clock});
  return {dir,reg,folder,call,job,p,register,registry,tick:n=>{clock+=n;},
    write:(name,value)=>atomicJSON(path.join(dir,name+".json"),value),
    tasks:tasks=>atomicJSON(path.join(folder,"task-context.json"),{tasks})};
}
test("N03a cached pages invalidate on first context, replacement, deletion, filter change and release",async t=>{
  const {call,tasks,folder,reg,job,write}=await setup(t);
  const view=()=>call({op:"overview"});
  await write("jobs",[job]);
  assert.equal((await view()).stats.attention,0);
  assert.equal((await view()).stats.attention,0);
  await tasks([{id:"new",goal:"first",pending:true,jobs:[job.jobId]}]);
  assert.equal((await view()).stats.attention,1);
  assert.equal((await call({op:"overview",query:"empty"})).stats.tasks,0);
  assert.equal((await view()).attention.rows[0].title,"first");
  await tasks([{id:"new",goal:"other",pending:true,jobs:[job.jobId]}]);
  assert.equal((await view()).attention.rows[0].title,"other");
  await fs.unlink(path.join(folder,"task-context.json"));
  assert.equal((await view()).stats.attention,0);
  assert.equal((await call({op:"tasks",reg})).rows[0].title,"original");
  await call({op:"release"});
  assert.equal((await view()).stats.tasks,1);
});

test("N03a desktop overview spans sessions, keeps empty projects and only loads individual results on demand",async t=>{
  const {call,dir,reg,write,job,tick}=await setup(t);
  const empty=await call({op:"overview"});
  assert.equal(empty.projects.total,2);
  await write("jobs",[{...job,lastResponse:"response text",prompt:"private prompt"},
    {...job,jobId:"j2",sessionId:"b",status:"running",finishedAt:null}]);
  await write("service-jobs",{jobs:[{...job,jobId:"s1",status:"failed",desktopResponse:"service result"}]});
  const view=await call({op:"overview"});
  assert.deepEqual(view.stats,{tasks:3,today:1,attention:1,running:1});
  assert.equal(view.projects.rows.find(p=>p.name==="empty").tasks,0);
  assert.doesNotMatch(JSON.stringify(view),/private prompt|response text|service result|rootDir/);
  const group=await call({op:"tasks",reg,status:"attention"});
  assert.equal(group.total,1);
  const task=group.rows[0];
  const result={op:"result",reg,task:task.id,revision:task.revision,job:"s1"};
  assert.match((await call(result)).body,/service result/);
  await assert.rejects(call({...result,job:"j1"}));
  await assert.rejects(call({...result,path:"anything"}));
  tick(86400000);
  assert.equal((await call({op:"overview"})).stats.today,0);
  await write("service-jobs",{jobs:[]});
  await assert.rejects(call(result),/变化/);
  await call({op:"release"});
  assert.equal((await call({op:"overview"})).stats.attention,0);
  const store=new Storage(dir);
  const runtime=createWorkerRuntime({desktop:false,store,engine:{},overseer:{}});
  await assert.rejects(runtime.handleMessage({kind:"project_center",payload:{op:"overview"}}),/Unknown/);
  assert.equal(APP_TOOL_NAMES.includes("project_center"),false);
});
test("N03a joins explicit task origins and attempts, requires acceptance and excludes reopened work",async t=>{
  const {call,reg,write,job,tasks}=await setup(t);
  const task={id:"subject",goal:"check rerun",jobs:["j2"],revision:2,updated:when(),events:[{kind:"decision",at:when(-5000)}]};
  const order={id:"WO-001",title:"work",taskOrigin:digest([reg,task.id]),taskProject:job.projectId,jobId:"j2",status:"reviewing",updatedAt:when()};
  await tasks([task]);
  await write("work-orders",{orders:[order]});
  await write("jobs",[{...job,workOrderId:order.id,status:"failed"},{...job,jobId:"j2",workOrderId:order.id}]);
  const v=await call({op:"overview"});
  assert.deepEqual(v.stats,{running:0,today:0,tasks:1,attention:1});
  assert.equal(v.attention.rows[0].attempts,2);
  assert.deepEqual(v.attention.rows[0].reasons,["待验收"]);
  await write("work-orders",{orders:[{...order,status:"approved",closedAt:when(200)}]});
  assert.equal((await call({op:"overview"})).stats.today,1);
  await tasks([{...task,events:[{kind:"decision",at:when(500)}]}]);
  assert.equal((await call({op:"overview"})).stats.today,0);
  await write("work-orders",{orders:[{...order,status:"draft",jobId:null}]});
  assert.equal((await call({op:"overview"})).attention.rows[0].reasons.includes("待审批"),true);
});
test("N03a an unrelated registration cannot adopt unassigned, ambiguous or retired records",async t=>{
  const {call,reg,write,job,registry,register,tasks}=await setup(t);
  await tasks([{id:"private",goal:"past",jobs:[]}]);
  await write("jobs",[job,{...job,jobId:"no-reg",registrationId:null}]);
  const initial=await call({op:"overview"});
  assert.equal(initial.stats.tasks,2);
  assert.equal(initial.missing,1);
  await registry.remove("sample");
  const next=await register("sample","new-root");
  assert.notEqual(next.registrationId,job.registrationId);
  const now=await call({op:"overview"});
  assert.equal(now.stats.tasks,0);
  assert.equal(now.missing,2);
  assert.doesNotMatch(JSON.stringify(now),/past/);
  await assert.rejects(call({op:"tasks",reg}),/变化/);
  await assert.rejects(call({op:"check",reg}),/变化/);
});
test("N03a optional Git inspection is scoped to a selected live registration",async t=>{
  const {call,reg,p}=await setup(t);
  await assert.rejects(call({op:"code",reg}),/Git/);
  const git=(...args)=>execFileSync("git",args,{cwd:p.rootDir,windowsHide:true,encoding:"utf8"}).trim();
  git("init","-q","-b","main");
  git("-c","user.name=Demo","-c","user.email=dev@example.invalid","-c","commit.gpgsign=false","commit","--allow-empty","-qm","example");
  const info=await call({op:"code",reg});
  assert.equal(info.head,git("rev-parse","HEAD"));
  assert.equal(info.dirty,false);
  assert.equal(info.branch,"main");
  await fs.writeFile(path.join(p.rootDir,"sample.txt"),"change");
  assert.equal((await call({op:"code",reg})).dirty,true);
});
test("N03a interrupted executions, missing receipts, paginated rows and partial matches",async t=>{
  const {call,reg,tasks,job,write}=await setup(t);
  await write("jobs",[{...job,status:"interrupted",needsHumanAction:true}]);
  await tasks(Array.from({length:23},(_,i)=>({id:"t"+i,goal:"paper "+i,jobs:i===1?["missing"]:[]})));
  const packet=await call({op:"overview"});
  assert.equal(packet.stats.attention,2);
  assert.equal((await call({op:"tasks",reg,offset:20})).rows.length,4);
  const focus=(await call({op:"tasks",reg,offset:20})).rows[3].id;
  assert.equal((await call({op:"tasks",reg,focus})).offset,20);
  assert.equal((await call({op:"overview",query:"PAPER 17"})).stats.tasks,1);
  assert.equal((await call({op:"overview",status:"running"})).projects.total,0);
});
