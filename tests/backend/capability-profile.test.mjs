import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {sampleProject} from "../../scripts/benchmark-context.mjs";
import {configureHarness,digest} from "../../src/backend/harness-profile.mjs";
import {contextAction} from "../../src/backend/task-context.mjs";
import {createProfile} from "../../src/backend/capability-profile.mjs";
import {createDesktopPlugins} from "../../src/desktop/desktop-plugins.mjs";
import {profileFile,database} from "../../src/backend/profile-store.mjs";
import {createWorkerRuntime} from "../../src/desktop/backend-worker.mjs";
import {profileDialog} from "../../src/desktop/profile-sharing.mjs";
import {directions} from "../../src/shared/profile-fields.mjs";
import {APP_TOOL_NAMES} from "../../src/shared/schemas.mjs";
import {objectives} from "../fixtures/objectives.mjs";

const file={kind:"file",path:"input.txt",start:1};
const entry={title:"任务恢复",action:"设计断线恢复规则",basis:"设计评审私有依据",role:"design",
  collaborators:"Agent 实现，团队评审",result:"隔离重试只执行一次",limit:"非生产环境",skills:["可靠性设计","工具协议"],
  date:"2026-10",reason:"明确幂等边界",uses:["resume","interview","academic"],refs:[file],authors:"",status:"none"};
async function setup(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"capability-profile-"));
  const {service,root}=await sampleProject(dir);
  t.after(async()=>{await service.dispose();await fs.rm(dir,{recursive:true,force:true,maxRetries:5});});
  const env={service,workOrders:{list:async()=>[]}};
  const profile=createProfile(env),call=profile.run;
  const setupSource=async project=>{
    await configureHarness(dir,project,{enabled:true,workspace:true,read:["input.txt"]});
    const p=(await call({op:"projects"})).find(p=>p.project===project);
    await call({op:"configure",reg:p.reg,expected:p.revision,enabled:true,events:["writing"]});
    return p.reg;
  };
  const enable=()=>setupSource("pilot");
  const add=async name=>{
    const folder=path.join(dir,name);
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder,"input.txt"),"sample "+name);
    await service.projects.register({id:name,rootDir:folder});
    return setupSource(name);
  };
  const save=async(reg,fields={},previous)=>{
    const offer=await call({op:"offer",reg,id:previous?.id||randomUUID(),expected:previous?.revision||null,entry:{...entry,...fields}});
    return call({op:"save",ticket:offer.ticket,confirmed:true});
  };
  const draft=async(records,direction="agent",opts={})=>call({op:"target",id:randomUUID(),expected:null,
    target:{direction,name:direction,use:direction==="phd"?"academic":"resume",template:true,
      requirements:[...directions[direction].requirements,"分布式训练"],picks:records.map(({id,revision})=>({id,revision,showResult:true,...opts}))}});
  const preview=target=>call({op:"preview",...target});
  const release=ticket=>call({op:"release",ticket,confirmed:true});
  return {env,service,profile,call,dir,root,save,enable,add,draft,preview,release};
}

test("material generation can be disabled without losing drafts or allowing a stale export",async t=>{
  const {call,dir,enable,save,draft,preview,release}=await setup(t);
  const manager=createDesktopPlugins(dir);
  t.after(()=>manager.close());
  const set=async enabled=>manager.manage({op:"set",id:"bridge.materials",enabled,
    expected:(await manager.manage({op:"list"})).revision});
  const record=await save(await enable()),target=await draft([record]);
  const first=await preview(target),second=await preview(target);
  assert.ok(first.ticket&&second.ticket);
  await set(false);
  await assert.rejects(preview(target),/扩展已关闭/);
  await assert.rejects(release(first.ticket),/扩展已关闭/);
  assert.equal((await call({op:"open",id:target.id})).revision,target.revision);
  assert.equal((await call({op:"detail",id:record.id})).active,true);
  await set(true);
  await assert.rejects(release(second.ticket),/已变化/);
  const fresh=await preview(target);
  assert.equal((await release(fresh.ticket)).body,first.body);
});

test("A01/A02 private entry is opt-in, versioned, bound to registration and isolated from desktop tools",async t=>{
  const {dir,env,call,enable,save,service}=await setup(t);
  await assert.rejects(fs.access(profileFile(dir)));
  const [p]=await call({op:"projects"});
  assert.equal(p.enabled,false);
  await assert.rejects(save(p.reg));
  const reg=await enable();
  const saved=await save(reg);
  const restart=createProfile(env).run;
  const result=await restart({op:"detail",id:saved.id});
  assert.ok(result.valid);
  assert.equal(result.views[0].excerpt,"fixture v1");
  assert.ok(!(await fs.readFile(profileFile(dir))).includes("fixture v1"));
  assert.equal((await restart({op:"list",regs:[reg]})).length,1);
  await assert.rejects(save(reg,{refs:[{...file,path:"../private.txt"}]}));
  await configureHarness(dir,"pilot",{workspace:false});
  await configureHarness(dir,"pilot",{workspace:true});
  assert.deepEqual(await call({op:"list",regs:[reg]}),[]);
  await assert.rejects(restart({op:"detail",id:saved.id}));
  const runtime=createWorkerRuntime({store:service.store,desktop:false,engine:{},overseer:{}});
  await assert.rejects(runtime.handleMessage({kind:"capability_profile",payload:{op:"projects"}}),/Unknown/);
  assert.ok(!APP_TOOL_NAMES.includes("capability_profile"));
});

test("A03/A04 human acceptance produces only one clue, omission and disk failure never change task completion",async t=>{
  const {enable,call,service,dir}=await setup(t);
  const reg=await enable();
  const runtime=createWorkerRuntime({store:service.store,desktop:true,engine:{},overseer:{},gemini:{},resourceMode:"fast"});
  const invoke=context=>runtime.handleMessage({kind:"invoke_tool",name:"app_project_relay",args:{project_id:"pilot",context:{registration:reg,...context}}});
  const create=()=>invoke({op:"save",expected:0,fields:{purpose:"writing",goal:"private task goal",constraints:"",next:"",decisions:"",jobs:[],targets:["agy"],notes:[]}});
  const done=task=>invoke({op:"writing",action:{kind:"complete",expected:"initial",task:task.id,revision:task.revision,adopted:[]}});
  const clues=()=>call({op:"clues",reg});
  const task=await create();
  assert.deepEqual(await clues(),[]);
  assert.equal((await done(task)).accepted,true);
  assert.equal((await done(task)).repeated,true);
  for(let i=0;i<60&&!(await clues()).length;i++) await new Promise(resolve=>setTimeout(resolve,30));
  const [clue]=await clues();
  assert.equal(clue.n,1);
  assert.ok(!(await fs.readFile(profileFile(dir))).includes("private task goal"));
  assert.match((await call({op:"inspect",reg,clue:clue.id})).excerpt,/private task/);
  const history={op:"history",reg,after:0};
  const {confirm}=await call(history);
  assert.equal((await call({...history,confirm})).added,0);
  await call({op:"dismiss",reg,group:clue.group});
  assert.equal((await call({...history,confirm})).added,0);
  const [p]=await call({op:"projects"});
  await call({op:"configure",reg,expected:p.revision,enabled:true,events:[]});
  await done(await create());
  await new Promise(resolve=>setTimeout(resolve,50));
  assert.deepEqual(await clues(),[]);
  await assert.rejects(call({...history,confirm}));
  const hist=await call(history);
  assert.equal((await call({...history,confirm:hist.confirm})).added,1);
  await fs.writeFile(profileFile(dir),"invalid sqlite");
  assert.equal((await done(await create())).accepted,true);
  await new Promise(resolve=>setTimeout(resolve,60));
});

test("A05–A09 deduplicate shared evidence, split independent projects and preserve manual tags",async t=>{
  const {call,save,enable,add,preview,draft}=await setup(t);
  const a=await enable(),b=await add("thesis"),c=await add("competition");
  const experiment={name:"run-1",version:"v1",receipt:"receipt-a",value:"42"};
  await assert.rejects(save(a,{basis:""}));
  await assert.rejects(save(a,{status:"external"}));
  await assert.rejects(save(a,{action:"提升 30%"}));
  const gpu=await save(a,{experiment});
  const paper=await save(b,{experiment});
  const tags=()=>call({op:"abilities",regs:[a,b,c]});
  const [first]=await tags();
  assert.deepEqual([first.projects,first.refs,first.outcomes,first.cross],[2,2,1,false]);
  const contest=await save(c,{experiment:{...experiment,receipt:"receipt-b"}});
  assert.equal((await tags())[0].cross,true);
  const changed=await save(c,{skills:["另一个标签"],experiment:{...experiment,value:"41"}},contest);
  const attempt=await preview(await draft([gpu,paper]));
  assert.equal(attempt.invalid.length,2);
  assert.ok(!attempt.ticket);
  await call({op:"stop",id:changed.id,revision:changed.revision});
  assert.equal((await tags())[0].cross,false);
  const output=await preview(await draft([gpu,paper]));
  assert.equal(output.body.split("项目结果为").length,2);
  assert.equal((await call({op:"list",regs:[a,b,c],skill:"另一个标签",includeStopped:true})).length,1);
});

test("A03 order, task and delivery events are opt-in and recheck the original ledger on use",async t=>{
  const {call,profile,env,service,enable}=await setup(t);
  const reg=await enable();
  const task=await contextAction(service,"pilot",{op:"save",registration:reg,expected:0,fields:{
    goal:"sample",purpose:"writing",constraints:"",next:"",decisions:"",targets:["agy"],jobs:[],notes:[]}});
  const order={id:"WO-001",taskOrigin:digest([reg,task.id]),taskProject:"pilot",title:"reviewed",
    closedAt:new Date().toISOString(),updatedAt:new Date().toISOString(),status:"approved"};
  env.workOrders.list=async()=>[order];
  const event={kind:"order",id:order.id};
  const clues=()=>call({op:"clues",reg});
  await profile.observe(event);
  assert.deepEqual(await clues(),[]);
  const [p]=await call({op:"projects"});
  await call({op:"configure",reg,expected:p.revision,enabled:true,events:["writing","order","delivery"]});
  await profile.observe(event);
  await profile.observe(event);
  const [orderClue]=await clues();
  assert.match((await call({op:"inspect",reg,clue:orderClue.id})).excerpt,/reviewed/);
  await contextAction(service,"pilot",{op:"writing",registration:reg,action:{kind:"complete",task:task.id,
    revision:task.revision,expected:"initial",adopted:[]}},env.workOrders);
  await profile.observe({kind:"writing",id:task.id,project:"pilot"});
  assert.equal((await clues())[0].n,2);
  order.status="cancelled";
  await assert.rejects(call({op:"inspect",reg,clue:orderClue.id}));
  // A synthetic local receipt, no remote or git commands in the observer.
  const source=randomUUID(),delivery=randomUUID(),revision=randomUUID();
  const folder=path.join(service.dir,"harness",reg,"objectives-v1");
  await fs.mkdir(folder,{recursive:true});
  const {permitted}=await import("../../src/backend/workspace-access.mjs");
  const {grant}=await permitted(service,"pilot");
  const goal={id:randomUUID(),history:[{revision}],sources:[{id:source,location:"local",grant,project:"pilot"}],
    deliveries:{[source]:{source,revision,delivery,commit:"fixture",at:Date.now()}}};
  const ledger=path.join(folder,"index.json");
  await fs.writeFile(ledger,JSON.stringify([goal]));
  await profile.observe({kind:"delivery",id:delivery,project:"pilot"});
  const d=(await clues()).find(c=>c.kind==="delivery");
  assert.match((await call({op:"inspect",reg,clue:d.id})).excerpt,/fixture/);
  goal.sources[0].unbound=Date.now();
  await fs.writeFile(ledger,JSON.stringify([goal]));
  await assert.rejects(call({op:"inspect",reg,clue:d.id}));
});

test("A10–A14 four independent targets, no private metadata, changed sources disable only dependent lines",async t=>{
  const {call,save,enable,add,preview,draft,release,root}=await setup(t);
  const a=await enable(),b=await add("thesis");
  const first=await save(a);
  const second=await save(b,{status:"submitted",authors:"作者甲、作者乙",action:"推导适用边界",skills:["研究方法"],role:"research"});
  const goals=[];
  for(const direction of Object.keys(directions)) {
    const target=await draft([first,second],direction);
    goals.push(target);
    const view=await preview(target);
    assert.match(view.body,new RegExp(directions[direction].label));
    assert.ok(view.gaps.includes("分布式训练"));
    assert.equal(view.body.includes("在投"),direction==="phd");
    assert.doesNotMatch(view.body,/私有依据|作者甲|input.txt|fixture|已发表/);
    assert.equal(view.sentences.length,2);
    assert.equal((await release(view.ticket)).body,view.body);
    await assert.rejects(release(view.ticket));
  }
  const original=await call({op:"open",id:goals[0].id});
  const edited=await call({op:"target",id:original.id,expected:original.revision,
    target:{...original.target,requirements:["上传全部个人档案到网页"]}});
  assert.deepEqual((await preview(edited)).gaps,["上传全部个人档案到网页"]);
  const old=await preview(goals[1]);
  await fs.writeFile(path.join(root,"input.txt"),"changed source");
  await assert.rejects(release(old.ticket));
  const stale=await preview(goals[1]);
  assert.equal(stale.invalid.length,1);
  assert.equal(stale.sentences.length,1);
  assert.equal(stale.sentences[0].id,second.id);
  assert.ok(!stale.ticket);
});

test("A07 typed measurements reject mismatched inputs, zero and non-comparable claims",async t=>{
  const {root,enable,save,draft,preview}=await setup(t);
  const reg=await enable();
  const m={mode:"simulated",device:"GPU",metric:"耗时",input:"case A",toolchain:"fixture",unit:"ms",statistic:"中位数",
    precision:"fp32",repeats:4,correct:true,amount:10,receipt:"one"};
  const trial=async fields=>{
    await fs.writeFile(path.join(root,"input.txt"),JSON.stringify(m)+"\n"+JSON.stringify({...m,amount:8,receipt:"two",...fields}));
    return save(reg,{compare:true,refs:[file,{...file,start:2}]});
  };
  for(const x of [{mode:"measured"},{amount:0},{precision:"fp64"},{receipt:"one"},{correct:false},{device:"other"}]) await assert.rejects(trial(x));
  const saved=await trial({});
  const view=await preview(await draft([saved],"hpc",{showMetrics:true}));
  assert.match(view.body,/模拟项目结果.*-20.00%/);
});

test("A02 revoked or retired sources can be erased without granting access to their replacement",async t=>{
  const {service,root,call,enable,save}=await setup(t);
  const reg=await enable();
  const {id}=await save(reg);
  const stale=await call({op:"purge",reg});
  await save(reg,{title:"other"});
  await assert.rejects(call({op:"purge",reg,confirm:stale.confirm}));
  await service.projects.remove("pilot");
  await service.projects.register({id:"pilot",rootDir:root});
  const replacement=await enable();
  assert.notEqual(reg,replacement);
  assert.ok((await call({op:"projects"})).some(r=>r.reg===reg&&r.retired));
  assert.deepEqual(await call({op:"list",regs:[reg,replacement]}),[]);
  await assert.rejects(call({op:"detail",id}));
  const review=await call({op:"purge",reg});
  await call({op:"purge",reg,confirm:review.confirm});
  assert.equal((await call({op:"purge",reg})).count,0);
});

test("A05/A13 workspace references are rechecked with the original purpose and cannot alone authorize publishing",async t=>{
  const {host,attach,citation,approve,act}=await objectives(t);
  const workspace=await attach("paper","source");
  const {reference}=await approve(citation(workspace));
  const run=createProfile({service:host.service,workOrders:{list:async()=>[]}}).run;
  const {reg}=(await run({op:"projects"})).find(p=>p.project===host.id);
  await run({op:"configure",reg,enabled:true,expected:null,events:[]});
  const req={op:"history",reg,after:0};
  const {confirm}=await run(req);
  assert.equal((await run({...req,confirm})).added,1);
  const [clue]=await run({op:"clues",reg});
  const {ref}=await run({op:"inspect",reg,clue:clue.id});
  assert.equal(ref.id,reference);
  const {ticket}=await run({op:"offer",reg,entry:{...entry,refs:[ref]},id:randomUUID(),expected:null});
  const saved=await run({op:"save",ticket,confirmed:true});
  const target=await run({op:"target",id:randomUUID(),expected:null,target:{direction:"agent",name:"test",use:"resume",
    template:true,requirements:["可靠性设计"],picks:[{id:saved.id,revision:saved.revision,showResult:true}]}});
  assert.ok(!(await run({op:"preview",...target})).ticket);
  await act("revoke",{reference});
  const detail=await run({op:"detail",id:saved.id});
  assert.equal(detail.valid,false);
  assert.deepEqual(detail.views,[]);
});

test("A08/A10 manual suppression, scope selection and stale selection cannot put private details into a draft",async t=>{
  const {call,enable,add,save,draft,preview}=await setup(t);
  const reg=await enable(),other=await add("contest");
  await save(other);
  const local=await save(reg,{uses:[]});
  const suggest=()=>call({op:"suggest",regs:[reg],use:"resume",requirements:["可靠性设计"]});
  assert.deepEqual((await suggest())[0].candidates,[]);
  const first=await save(reg,{alias:"示例系统"},local);
  assert.equal((await suggest())[0].candidates.length,1);
  assert.doesNotMatch((await preview(await draft([first]))).body,/示例系统/);
  assert.match((await preview(await draft([first],"agent",{showAlias:true}))).body,/示例系统/);
  await save(reg,{skills:[]},first);
  assert.deepEqual((await suggest())[0].candidates,[]);
});

test("A13–A16 stale writers, rollback, destructive actions and native export recheck the same revision",async t=>{
  const {dir,call,save,enable,draft,preview,release,env}=await setup(t);
  const reg=await enable();
  const first=await save(reg);
  const target=await draft([first]);
  const filePath=path.join(dir,"application.md");
  const view=await preview(target);
  const share=(ticket,canceled=false)=>profileDialog({op:"export",ticket,body:"forged"},{request:call,
    dialog:{showSaveDialog:async()=>({filePath,canceled})}});
  assert.ok((await share(view.ticket,true)).cancelled);
  await assert.rejects(fs.access(filePath));
  await share(view.ticket);
  assert.equal(await fs.readFile(filePath,"utf8"),view.body);
  await assert.rejects(share((await preview(target)).ticket),/已存在/);
  await assert.rejects(profileDialog({op:"release"},{request:call}),/导出/);
  await call({op:"checkpoint",reg,confirmed:true});
  const offer=await call({op:"offer",reg,id:first.id,expected:first.revision,entry});
  const old=await preview(target);
  const second=await save(reg,{uses:["academic"]},first);
  assert.deepEqual(second.affected,[target.id]);
  await assert.rejects(call({op:"save",ticket:offer.ticket,confirmed:true}));
  await assert.rejects(release(old.ticket));
  assert.ok(!(await preview(await draft([second]))).ticket);
  await call({op:"restore",reg,confirmed:true});
  const item=await call({op:"detail",id:first.id});
  assert.equal(item.active,false);
  assert.deepEqual(item.entry.uses,[]);
  assert.throws(()=>database(dir,db=>{db.exec("BEGIN; DELETE FROM items");throw Error("power loss");}));
  assert.equal((await createProfile(env).run({op:"detail",id:first.id})).active,false);
  await call({op:"delete",id:item.id,revision:item.revision,confirmed:true});
  assert.equal((await call({op:"restore",reg,confirmed:true})).count,0);
  await assert.rejects(call({op:"detail",id:first.id}));
  assert.doesNotMatch((await fs.readFile(profileFile(dir))).toString(),/设计评审私有依据/);
});
