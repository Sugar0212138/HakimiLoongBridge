import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { sampleProject } from "../../scripts/benchmark-context.mjs";
import { JobService } from "../../src/backend/job-service.mjs";
import { createAppService } from "../../src/backend/app-service.mjs";
import { WorkOrderStore } from "../../src/backend/work-orders.mjs";
import { atomicJSON } from "../../src/backend/storage.mjs";
import { localContext } from "../../src/backend/harness-admin.mjs";
import { accessProject,configureHarness } from "../../src/backend/harness-profile.mjs";
import { saveMemory,searchMemory,recordFailure } from "../../src/backend/project-memory.mjs";
import { agyContinuity,claimContext,contextAction,readWebTask,recheckWebContext,settleContext,webSessionKey } from "../../src/backend/task-context.mjs";
import { GeminiChannel } from "../../src/desktop/gemini-channel.mjs";
import { openGeminiDB } from "../../src/desktop/gemini-db.mjs";
import { WebAuthStore } from "../../src/backend/web-auth.mjs";
import { ProjectRelay } from "../../src/backend/project-relay.mjs";
import { selectedSkills,skillRegistry } from "../../src/backend/harness-skills.mjs";
import { queryTerms } from "../../src/backend/context-router.mjs";

async function setup(t) {
  const dir=await mkdtemp(path.join(tmpdir(),"task-context-"));
  const fixture=await sampleProject(dir);
  const {service}=fixture;
  t.after(async()=>{await service.dispose({abortActive:true});await rm(dir,{recursive:true,force:true,maxRetries:4});});
  const initial=await contextAction(service,"pilot",{op:"list"});
  const registration=initial.registration;
  const act=(op,fields={})=>contextAction(service,"pilot",{op,registration,...fields});
  const create=(fields={})=>act("save",{expected:0,fields:{goal:"检查误差上界",constraints:"不覆盖未枚举路径",
    decisions:"非相干求和",next:"复核",targets:["agy","codex","gemini"],purpose:"research",jobs:[],notes:[],...fields}});
  const preview=(task,fields={})=>act("preview",{task,target:"agy",prompt:"进度",...fields});
  const take=packet=>claimContext(service,"pilot",packet.ticket,"local");
  const confirm=(intent,session)=>settleContext(service,"pilot",intent,{session});
  return {...fixture,dir,act,create,preview,take,confirm,registration};
}

const pickRoute=({skills,notes})=>({
  skills:skills.map(({id,version})=>({id,version})),
  notes:notes.map(({id,revision})=>({id,revision})),
});

test("writing acceptance observes distinct tasks once, never learns a chat, and cannot block completion",async t=>{
  const {act,create,preview,take,confirm,service}=await setup(t);
  const beforeJobs=await service.store.jobs();
  const writing=action=>act("writing",{action});
  const list=()=>writing({kind:"list"});
  let state=await list();
  const make=goal=>create({purpose:"writing",goal});
  const done=(task,adopted=["terms","measure","measure"])=>writing({kind:"complete",task:task.id,revision:task.revision,adopted,expected:state.version});
  assert.equal(state.enabled,false);
  const before=await make("before");
  assert.equal((await done(before,[])).offer,undefined);
  state=await writing({kind:"learn",enabled:true,expected:state.version});
  assert.equal((await done(before)).repeated,true);
  const a=await make("first"),b=await make("second"),c=await make("third");
  for(const task of [a,b]) {
    assert.equal((await done(task)).offer,undefined);
    assert.equal((await done(task)).repeated,true);
  }
  const results=await Promise.all([done(c),done(c)]);
  const offers=results.filter(r=>r.offer);
  assert.equal(offers.length,1);
  assert.equal(offers[0].offer.count,3);
  assert.equal(offers[0].offer.rule,"measure");
  assert.deepEqual((await list()).entries,{});
  assert.doesNotMatch((await preview(c.id)).prompt,/改善幅度/);
  state=await list();
  assert.equal((await done(await make("cooldown"),["measure"])).offer,undefined);
  state=await writing({kind:"mute",rule:"terms",expected:state.version,muted:true});
  assert.equal((await done(await make("muted"))).offer,undefined);
  const stale=await make("stale");
  const disabled=await writing({kind:"learn",enabled:false,expected:state.version});
  assert.deepEqual(await done(stale),{accepted:true,skipped:true});
  state=await writing({kind:"learn",enabled:true,expected:disabled.version});
  assert.equal((await done(stale)).repeated,true);
  assert.equal((await done(await make("reset"),["limits"])).offer,undefined);
  const blocked=await create({purpose:"writing",jobs:["compute"]});
  await assert.rejects(done(blocked),/作业/);
  const pending=await make("pending");
  const {intent}=await take(await preview(pending.id));
  await assert.rejects(done(pending));
  await confirm(intent,"test");
  assert.deepEqual(await service.store.jobs(),beforeJobs);
});

test("writing observation ages out and a damaged preference store cannot consume a task twice or leak an old preview",async t=>{
  const {act,create,preview,take,service}=await setup(t);
  const ctx=await localContext(service,"pilot");
  const {observeWriting}=await import("../../src/backend/writing-memory.mjs");
  const writing=action=>act("writing",{action});
  const state=await writing({kind:"learn",expected:"initial",enabled:true});
  const day=86400000;
  const observe=(task,days)=>observeWriting(ctx,{task,expected:state.version,adopted:["measure"]},days*day);
  for(const [task,when] of [["old",1],["recent",30],["recent",30],["new",31]]) assert.equal(await observe(task,when),undefined);
  const offer=await observe("newer",32);
  assert.equal(offer.count,3);
  const {version}=await writing({kind:"save",expected:offer.version,rule:"measure",text:"仅在正常状态使用",targets:["agy"]});
  const task=await create({purpose:"writing"});
  const packet=await preview(task.id);
  assert.match(packet.prompt,/仅在正常状态使用/);
  await writeFile(path.join(ctx.folder,"writing-memory-v1.sqlite"),"invalid sqlite file");
  await assert.rejects(take(packet),/变化/);
  const fallback=await preview(task.id);
  assert.match(fallback.omitted.join(),/不可用/);
  assert.doesNotMatch(fallback.prompt,/仅在正常状态使用/);
  const done=()=>writing({kind:"complete",expected:version,task:task.id,revision:task.revision,adopted:["terms"]});
  assert.deepEqual(await done(),{accepted:true,skipped:true});
  assert.deepEqual(await done(),{accepted:true,repeated:true});
});

test("pre-existing writing preferences take priority and manual saves do not reopen same-task suggestions",async t=>{
  const {act,create,preview}=await setup(t);
  const task=await create({purpose:"writing"});
  const writing=action=>act("writing",{action});
  const state=await writing({kind:"learn",expected:"initial",enabled:true});
  await act("preference",{scope:"project",purpose:"writing",expected:0,text:"旧写法",targets:["agy"]});
  const completion={kind:"complete",expected:state.version,task:task.id,revision:task.revision,adopted:["terms"]};
  assert.deepEqual(await writing(completion),{accepted:true,legacy:true});
  const {version}=await writing({kind:"save",expected:state.version,rule:"measure",text:"新写法",targets:["agy"]});
  const packet=await preview(task.id);
  assert.match(packet.prompt,/旧写法/);
  assert.doesNotMatch(packet.prompt,/新写法/);
  assert.deepEqual(await writing({...completion,expected:version}),{accepted:true,repeated:true});
});

test("personal writing revisions are target scoped, reversible, and removed from existing tickets and history",async t=>{
  const {act,preview,take,create,service,registration,dir}=await setup(t);
  const writing=action=>act("writing",{action});
  const task=await create({purpose:"writing"}),other=await create();
  const save={kind:"save",rule:"terms",text:"保留原始术语",targets:[],expected:"initial"};
  const local=await writing(save);
  assert.doesNotMatch((await preview(task.id)).prompt,/保留原始术语/);
  await assert.rejects(writing({...save,targets:["agy"]}),/变化/);
  await assert.rejects(writing({...save,expected:local.version,text:"Bearer abcdefghijklmn"}),/凭据/);
  const allowed=await writing({...save,expected:local.version,targets:["agy"]});
  const packet=await preview(task.id);
  assert.match(packet.prompt,/保留原始术语/);
  assert.doesNotMatch((await preview(task.id,{target:"codex"})).prompt,/保留原始术语/);
  assert.doesNotMatch((await preview(task.id,{omitPreferences:true})).prompt,/保留原始术语/);
  assert.doesNotMatch((await preview(other.id)).prompt,/保留原始术语/);
  const stop=await writing({kind:"stop",rule:"terms",expected:allowed.version});
  await assert.rejects(take(packet),/变化/);
  const restored=await writing({kind:"restore",rule:"terms",expected:stop.version,revision:2});
  assert.deepEqual(restored.entries.terms.targets,[]);
  assert.equal(restored.entries.terms.revision,4);
  const reboot=new JobService(dir,{autoStart:false});
  try {
    const read=()=>contextAction(reboot,"pilot",{op:"writing",registration,action:{kind:"list"}});
    assert.equal((await read()).entries.terms.text,save.text);
    await writing({kind:"delete",rule:"terms",expected:restored.version});
    assert.doesNotMatch(JSON.stringify(await read()),/保留原始术语/);
  } finally {await reboot.dispose({abortActive:true});}
  const app=createAppService({store:service.store,jobService:service,engine:{},overseer:{},desktop:false});
  await assert.rejects(app.invokeAppTool("app_project_relay",{project_id:"pilot",context:{op:"writing",registration,action:{kind:"list"}}}),/本机桌面/);
});

test("aside excludes preferences and notes without consuming a temporary round, web click rechecks revocation",async t=>{
  const {act,preview,take,confirm,create,dir,service}=await setup(t);
  const {id}=await saveMemory(await localContext(service,"pilot"),{title:"可选证据",body:"不在插问中附加",kind:"decision",source:"fixture",files:["input.txt"],confirmed:true});
  const task=await create({purpose:"writing",notes:[id]});
  const save=await act("writing",{action:{kind:"save",rule:"measure",text:"本项目独有写法",targets:["agy","gemini"],expected:"initial"}});
  await act("temporary",{task:task.id,target:"agy",rounds:1,text:"仅这次英文"});
  const aside=await preview(task.id,{aside:true});
  assert.doesNotMatch(aside.prompt,/本项目独有写法|仅这次英文|可选证据/);
  await assert.rejects(preview(task.id,{aside:true,target:"codex"}),/仅这次讨论/);
  await confirm((await take(aside)).intent,"side-session");
  assert.equal((await preview(task.id)).remaining,1);
  await service.store.updateSettings({activeController:"gemini"});
  await configureHarness(dir,"pilot",{enabled:true,shareRelay:true,shareMemory:false,callers:["owner"]});
  await new WebAuthStore(dir).issueToken({callerId:"owner",allowedProjects:["pilot"]});
  const opts={session:webSessionKey("profile","url"),caller:"owner",target:"gemini"};
  assert.doesNotMatch((await preview(task.id,opts)).prompt,/本项目独有写法/);
  await configureHarness(dir,"pilot",{shareMemory:true});
  const p=await preview(task.id,opts);
  assert.match(p.prompt,/本项目独有写法/);
  const {intent}=await claimContext(service,"pilot",p.ticket,"gemini",opts.session,p.prompt);
  await recheckWebContext(service,"pilot",intent,p.prompt);
  await act("writing",{action:{kind:"delete",rule:"measure",expected:save.version}});
  await assert.rejects(recheckWebContext(service,"pilot",intent,p.prompt),/变化/);
});

test("same confirmed AGY handoff skips only identical optional records and invalidates stale previews",async t=>{
  const {ctx,service,dir,registration,act,create,take,preview}=await setup(t);
  const item={kind:"decision",title:"fixture",source:"fixture",body:"repeat-data ".repeat(50),files:["input.txt"],confirmed:true};
  const notes=[];
  for(let i=0;i<3;i++) notes.push((await saveMemory(ctx,{...item,title:item.title+i})).id);
  const {id}=await create({jobs:["compute"],notes});
  const first=await preview(id,{incremental:true});
  assert.equal(first.delta.verified,false);
  const {intent,prompt}=await take(first);
  const thread={id:"session",sessionId:"associated",status:"running",
    turns:[{startedAt:"now",prompt,status:"running"}]};
  const continuity=agyContinuity({readState:async()=>({threads:[thread]}),get:()=>assert.fail("full thread list")},thread,prompt);
  const opts={session:thread.id,incremental:true};
  await settleContext(service,"pilot",intent,{session:thread.id,continuity});
  assert.equal((await preview(id,opts)).delta.verified,false);
  thread.status=thread.turns[0].status="completed";
  thread.conversationId="native";
  const next=await preview(id,opts);
  assert.deepEqual(next.delta.reused,notes);
  assert.match(next.prompt,/不覆盖未枚举路径/);
  assert.match(next.prompt,/job_id compute/);
  assert.doesNotMatch(next.prompt,/repeat-data|writing/);
  assert.ok(next.bytes<first.bytes);
  const math=await saveMemory(ctx,{...item,title:"pathsum",body:"pathsum formula proof"});
  const query={task:id,target:"agy",prompt:"pathsum",session:thread.id};
  const extra=await act("recommend",query);
  assert.ok(extra.notes.some(n=>n.id===math.id));
  const changedQuestion=await preview(id,{...opts,prompt:query.prompt,selection:pickRoute(extra)});
  assert.match(changedQuestion.prompt,/pathsum formula proof/);
  assert.deepEqual(changedQuestion.delta.reused,notes);
  assert.match((await preview(id,{session:thread.id})).prompt,/repeat-data/);
  assert.match((await preview(id,{incremental:true})).prompt,/repeat-data/);
  thread.conversationId="rebuilt";
  await assert.rejects(take(next),/变化/);
  assert.match((await preview(id,opts)).prompt,/repeat-data/);
  thread.conversationId="native";
  const restarted=new JobService(dir,{autoStart:false});
  try {
    const full=await contextAction(restarted,"pilot",{op:"preview",registration,task:id,target:"agy",prompt:"核对",...opts});
    assert.equal(full.delta.verified,false);
    assert.match(full.prompt,/repeat-data/);
  } finally {await restarted.dispose();}
  await saveMemory(ctx,{...item,body:"updated"},{id:notes[0],expected:1});
  const changed=await preview(id,opts);
  assert.deepEqual(changed.delta.reused,notes.slice(1));
  assert.match(changed.prompt,/updated/);
  await act("temporary",{task:id,target:"agy",session:thread.id,text:"only now",rounds:1});
  assert.match((await preview(id,opts)).prompt,/only now/);
  await writeFile(path.join(ctx.root,"input.txt"),"replaced");
  const stale=await preview(id,opts);
  assert.match(stale.prompt,/请勿沿用/);
  assert.doesNotMatch(stale.prompt,/updated|repeat-data/);
  assert.deepEqual(stale.omitted,notes);
});

test("Gemini incremental handoff needs the original completed answer and live connection through click",async t=>{
  const {dir,service,create,preview}=await setup(t);
  await service.store.updateSettings({activeController:"gemini"});
  await configureHarness(dir,"pilot",{enabled:true,shareRelay:true,shareMemory:true,callers:["owner"]});
  await new WebAuthStore(dir).issueToken({callerId:"owner",allowedProjects:["pilot"]});
  const note=await saveMemory(await localContext(service,"pilot"),{kind:"decision",title:"source",body:"included",
    files:["input.txt"],source:"fixture",confirmed:true});
  const {id}=await create({notes:[note.id]});
  const session=webSessionKey("profile","url");
  const options={session,caller:"owner",target:"gemini",incremental:true};
  const first=await preview(id,options);
  const claim=p=>claimContext(service,"pilot",p.ticket,"gemini",session,p.prompt);
  const {intent}=await claim(first);
  const original={request_id:first.ticket,profile:"profile",conversation:"url",confirmedAt:1,status:"generating"};
  const saved={profile:"profile",url:"url"};
  const dbDir=await mkdtemp(path.join(tmpdir(),"context-receipt-"));
  const db=await openGeminiDB(dbDir);
  t.after(async()=>{db.close();await rm(dbDir,{recursive:true,force:true});});
  db.save({...original,prompt:"private",preview:"preview"});
  const channel={child:{},db,online:saved,saved};
  const continuity=GeminiChannel.prototype.contextContinuity.call(channel,original);
  await settleContext(service,"pilot",intent,{session,continuity});
  assert.match((await preview(id,options)).prompt,/included/);
  original.status="completed";
  db.save({...original,reply:"large reply".repeat(10000)});
  db.save({...original,request_id:"other",conversation:"another"});
  assert.deepEqual(Object.keys(db.previousReceipt(saved)).sort(),["confirmedAt","request_id","status"]);
  const next=await preview(id,options);
  assert.deepEqual(next.delta.reused,[note.id]);
  const sent=await claim(next);
  db.save({...saved,conversation:saved.url,request_id:next.ticket,status:"pending"});
  await recheckWebContext(service,"pilot",sent.intent,sent.prompt);
  channel.contextEpoch=Symbol();
  await assert.rejects(recheckWebContext(service,"pilot",sent.intent,sent.prompt),/变化/);
});

test("local task capabilities follow the chosen stage, project restrictions and receiver without expanding prompts",async t=>{
  const {dir,act,create,preview,ctx,service}=await setup(t);
  const {createDesktopPlugins}=await import("../../src/desktop/desktop-plugins.mjs");
  const plugins=createDesktopPlugins(dir);
  t.after(()=>plugins.close());
  const base={goal:"核对引文",constraints:"",decisions:"",next:"",targets:["agy","codex"],purpose:"writing",jobs:[],notes:[]};
  const task=await create({...base,workflowStage:"thesis/evidence"});
  const ask={task:task.id,target:"agy",prompt:"请继续",includeCapabilities:true};
  const route=async()=> (await act("recommend",ask)).capabilities;
  assert.equal((await route()).entries[1].name,"read");
  await configureHarness(dir,"pilot",{enabled:true,read:["."],callers:["pilot-reader"]});
  const previous=await service.store.jobs();
  const {entries,descriptorBytes}=await route();
  assert.deepEqual(entries.map(e=>e.name),["adapter.agy","pdf.read","adapter.codex","evidence.prepare"]);
  assert.ok(entries.every(e=>!e.gap&&e.source==="builtin"));
  assert.ok(descriptorBytes===Buffer.byteLength(JSON.stringify(entries))&&descriptorBytes<1024);
  const project={id:"pilot",registration:ctx.project.registrationId};
  await plugins.manage({op:"set",id:"bridge.pdf",expected:0,enabled:false,project});
  const limited=await route();
  assert.match(limited.entries[1].gap,/项目已限制/);
  assert.match(limited.entries[3].gap,/PDF/);
  const packet=await preview(task.id,{aside:true,prompt:"还有一点",selection:{skills:[],notes:[]}});
  assert.doesNotMatch(packet.prompt,/pdf\.read|官方内置|项目已限制|本轮能力|核对原文/);
  await act("save",{id:task.id,expected:task.revision,fields:{...base,workflowStage:"thesis/draft"}});
  assert.deepEqual((await route()).entries.map(e=>e.name),["adapter.agy"]);
  const explicit=await act("recommend",{...ask,target:"codex",prompt:"查原文页码"});
  assert.deepEqual(explicit.capabilities.entries.map(e=>e.name),["adapter.codex","pdf.read","evidence.prepare"]);
  await writeFile(path.join(dir,"bridge-plugins-v1.json"),"invalid");
  assert.match((await route()).entries[0].gap,/配置损坏/);
  assert.match((await preview(task.id)).prompt,/核对引文/);
  assert.deepEqual(await service.store.jobs(),previous);
});

test("only explicit stage feedback reranks eligible skills and reset restores defaults",async t=>{
  const {act,create,ctx,dir,preview,take}=await setup(t);
  const stage="operator/baseline";
  const a=await create({workflowStage:stage}),b=await create({workflowStage:stage});
  const q={task:a.id,target:"agy",prompt:"调试 代码审查 验收 performance"};
  const byId=r=>r.skills.map(s=>s.id);
  const first=await act("recommend",q);
  assert.equal(first.skills.length,3);
  const {id,version}=first.skills.at(-1);
  const rate=rating=>act("rate_skill",{...q,expected:a.revision,stage,rating});
  await assert.rejects(rate({id,version:"000000000000",prefer:true}));
  const old=await preview(a.id);
  await rate({id,version,prefer:true});
  await assert.rejects(take(old));
  const next=await act("recommend",q);
  assert.equal(next.skills[0].id,id);
  assert.equal(next.skills[0].rank,1);
  assert.deepEqual(byId(await act("recommend",{...q,task:b.id})),byId(first));
  assert.ok(!byId(await act("recommend",{...q,prompt:"你好"})).includes(id));
  const file=path.join(ctx.folder,"skill-ratings.json");
  const saved=await readFile(file,"utf8");
  assert.ok(!saved.includes(q.prompt));
  await atomicJSON(file,JSON.parse(saved).map(r=>({...r,version:"000000000000"})));
  assert.deepEqual(byId(await act("recommend",q)),byId(first));
  await writeFile(file,saved);
  await rate(null);
  assert.deepEqual(byId(await act("recommend",q)),byId(first));
  await rate({id,version,prefer:false});
  assert.ok(!byId(await act("recommend",q)).includes(id));
  const {goal,purpose,constraints,decisions,next:step,targets,jobs,notes}=a;
  const move=(expected,workflowStage)=>act("save",{id:a.id,expected,
    fields:{goal,purpose,constraints,decisions,next:step,targets,jobs,notes,workflowStage}});
  const otherStage=await move(a.revision,"operator/score");
  assert.deepEqual(byId(await act("recommend",q)),byId(first));
  await assert.rejects(rate(null));
  const restored=await move(otherStage.revision,stage);
  assert.ok(!byId(await act("recommend",q)).includes(id));
  await configureHarness(dir,"pilot",{disabledSkills:[id]});
  assert.ok(!byId(await act("recommend",q)).includes(id));
  await assert.rejects(act("rate_skill",{...q,expected:restored.revision,stage,rating:{id,version,prefer:true}}));
});

test("workflow stages belong to one task and survive restart without adding instructions to the preview",async t=>{
  const {act,create,take,preview,registration,dir,service}=await setup(t);
  const catalog=await act("workflow_search",{query:"小论文"});
  assert.equal(catalog.total,2);
  const paper=await act("workflow_detail",{id:"paper"});
  const question=paper.stages[0].prompt;
  await assert.rejects(act("workflow_search",{registration:"old"}));
  await assert.rejects(act("workflow_detail",{id:"unknown"}));
  await assert.rejects(create({workflowStage:"paper/contribution"}),/用途/);
  await assert.rejects(create({workflowStage:"operator/feedback"}),/工作流/);
  const old=await create();
  assert.equal(old.workflowStage,undefined);
  const a=await create({workflowStage:"operator/score",jobs:["compute"]});
  const b=await create({purpose:"writing",workflowStage:"paper/contribution",jobs:["writing"]});
  const c=await create({purpose:"writing",workflowStage:"thesis/evidence"});
  const original=await preview(b.id);
  assert.doesNotMatch(original.prompt,/核心贡献|投稿|paper\/|compute/);
  const explicit=await preview(b.id,{prompt:question});
  assert.ok(explicit.prompt.endsWith(question));
  assert.doesNotMatch(explicit.prompt,/投稿要求|算子比赛|thesis/);
  assert.doesNotMatch((await preview(a.id)).prompt,/核心贡献|评分口径|writing/);
  const fields={goal:b.goal,targets:b.targets,constraints:b.constraints,decisions:b.decisions,
    purpose:b.purpose,next:b.next,jobs:b.jobs,notes:b.notes};
  const update=(v,edits={})=>act("save",{id:v.id,expected:v.revision,fields:{...fields,...edits}});
  const preserved=await update(b);
  assert.equal(preserved.workflowStage,b.workflowStage);
  const changed=await update(preserved,{workflowStage:"paper/controls"});
  await assert.rejects(update(preserved,{workflowStage:"paper/draft"}),/变化/);
  await assert.rejects(take(explicit),/变化/);
  const restarted=new JobService(dir,{autoStart:false});
  try {
    const {tasks}=await contextAction(restarted,"pilot",{op:"list"});
    assert.equal(tasks.find(s=>s.id===b.id).workflowStage,"paper/controls");
    assert.equal(tasks.find(s=>s.id===c.id).workflowStage,"thesis/evidence");
    assert.equal(tasks.find(s=>s.id===a.id).workflowStage,"operator/score");
    assert.ok(!JSON.stringify(tasks).includes(question));
  } finally {await restarted.dispose({abortActive:true});}
  const removed=await update(changed,{workflowStage:null});
  assert.equal(removed.workflowStage,undefined);
  const reselected=await update(removed,{workflowStage:"revision/feedback"});
  const legacy=await update(reselected,{purpose:"research"});
  assert.equal(legacy.workflowStage,undefined);
  await take(await preview(b.id));
  await assert.rejects(update({...legacy,revision:legacy.revision+1},{workflowStage:"operator/rules",purpose:"research"}),/核对/);
  assert.equal((await service.store.jobs()).length,2);
});

test("template skill filtering is limited to the current step, obeys project switches and is rechecked on handoff",async t=>{
  const {dir,act,create,preview,take}=await setup(t);
  await configureHarness(dir,"pilot",{skills:["paper-writing"]});
  const flow=await act("workflow_detail",{id:"paper"});
  const {prompt}=flow.stages.find(s=>s.key==="paper/abstract");
  const task=await create({purpose:"writing",workflowStage:"paper/abstract"});
  const recommend=q=>act("recommend",{task:task.id,target:"agy",prompt:q});
  const result=await recommend(prompt);
  assert.deepEqual(result.skills.map(s=>s.id),["paper-writing"]);
  assert.ok((await recommend("请审查代码")).skills.some(s=>s.id==="code-review"));
  const p=await preview(task.id,{prompt,selection:pickRoute(result)});
  assert.match(p.prompt,/paper-writing/);
  assert.doesNotMatch(p.prompt,/code-review|投稿前检查/);
  await configureHarness(dir,"pilot",{skills:[]});
  assert.deepEqual((await recommend(prompt)).skills,[]);
  await assert.rejects(take(p));
  const controls=await create({purpose:"writing",workflowStage:"paper/controls"});
  const response=await act("recommend",{task:controls.id,target:"agy",
    prompt:flow.stages.find(s=>s.key==="paper/controls").prompt});
  assert.deepEqual(response.skills.map(s=>s.id),["experiment-design"]);
});

test("goal design stays opt-in per question, respects the current stage and never starts work", async t => {
  const {act,create,preview,take,service,dir} = await setup(t);
  const jobs = await service.store.jobs();
  const listing = await act("workflow_search",{query:"ARIS"});
  assert.deepEqual(listing.entries.map(w=>w.id),["goal-design"]);
  const flow = await act("workflow_detail",{id:"goal-design"});
  const [challenge,check,proposal] = flow.stages;
  const expected = [["goal-design"],["goal-design","experiment-design"],["goal-design"]];
  for (const [i,stage] of [challenge,check,proposal].entries()) {
    const task = await create({workflowStage:stage.key,goal:"判断积分前选择规则是否值得验证"});
    const route = await act("recommend",{task:task.id,target:"agy",prompt:stage.prompt});
    assert.deepEqual(route.skills.map(g=>g.id),expected[i]);
    assert.ok(route.skills.every(g=>!g.excerpt && g.bytes>0));
    assert.doesNotMatch((await preview(task.id)).prompt,/goal-design|最强质疑|拟定一个 Goal/);
    if (i!==2) continue;
    const packet=await preview(task.id,{prompt:stage.prompt,selection:pickRoute(route)});
    assert.ok(packet.prompt.includes("goal-design") && packet.prompt.endsWith(stage.prompt));
    assert.doesNotMatch(packet.prompt,/^\/goal\s/iu);
    await configureHarness(dir,"pilot",{disabledSkills:["goal-design"]});
    assert.deepEqual((await act("recommend",{task:task.id,target:"agy",prompt:stage.prompt})).skills,[]);
    await assert.rejects(take(packet));
  }
  assert.deepEqual(await service.store.jobs(),jobs);
});

test("goal guidance matches choosing a goal and leaves delivery, execution and detection alone",async()=>{
  for (const text of ["帮我规划下一轮科研 Goal","给这个项目拟目标","设置一个目标","请起草 /goal","draft my next goal"])
    assert.equal((await selectedSkills(text))[0]?.id,"goal-design",text);
  for (const text of ["请核对论文证据","设置目标目录","优化目标函数","选择目标检测算法","/goal 修复边界","核对原始对照实验"])
    assert.ok(!(await selectedSkills(text)).some(g=>g.id==="goal-design"),text);
});

test("registry exposes actual costs and enforces dependencies, opt-in and per-project exclusions",async()=>{
  const registry=await skillRegistry();
  assert.equal(registry.length,new Set(registry.map(s=>s.id)).size);
  assert.ok(registry.every(s=>s.available && s.bytes>0 && s.version.length===12 && !s.guide));
  const writing=await selectedSkills("润色毕业论文摘要",["paper-writing"]);
  assert.deepEqual(writing.map(s=>s.id),["paper-writing","literature-evidence"]);
  assert.equal(writing[0].bytes,Buffer.byteLength(writing[0].guide));
  assert.deepEqual(await selectedSkills("润色毕业论文摘要",[],["literature-evidence"]),[]);
  assert.deepEqual(await selectedSkills("CUDA",["cuda-optimization"],["performance-analysis"]),[]);
  assert.deepEqual((await selectedSkills("仅审查代码")).map(s=>s.id),["code-review"]);
  assert.deepEqual((await selectedSkills("ＣＵＤＡ 精度",["cuda-optimization","numerical-validation"])).map(s=>s.id),
    ["cuda-optimization","performance-analysis","numerical-validation"]);
  assert.ok(queryTerms("请核查非相干功率求和").includes("非相干功率"));
  assert.ok(!queryTerms("非相干功率求和").includes("相干"));
  assert.ok(queryTerms("修订毕业论文中 RaySimGPU 的 CUDA 误差上界，引用 TiamiTwin 原页").includes("tiamitwin"));
});

test("route only the current question, exclude private, pinned, stale and unconfirmed records, revalidate at dispatch",async t=>{
  const {dir,service,act,create,preview,take,root}=await setup(t);
  await configureHarness(dir,"pilot",{skills:["numerical-validation"]});
  const ctx=await localContext(service,"pilot");
  const input={kind:"decision",title:"非相干功率误差上界",body:"不可外推至 RMS 时延扩展",source:"原页 12",
    files:["input.txt"],confirmed:true};
  const usable=await saveMemory(ctx,input);
  const other=await saveMemory(ctx,{...input,body:"另一个任务"});
  await saveMemory(ctx,input,{privateOnly:true});
  await saveMemory(ctx,input,{owner:"owner"});
  await saveMemory(ctx,{...input,confirmed:false});
  await saveMemory(ctx,{...input,files:[]});
  const task=await create({goal:"旧问题是 CUDA 性能优化"});
  await create({notes:[other.id]});
  const request={task:task.id,target:"agy",prompt:"论文的非相干功率误差上界是否成立？"};
  const route=()=>act("recommend",request);
  const result=await route();
  assert.deepEqual(result.skills.map(s=>s.id),["numerical-validation","literature-evidence"]);
  assert.deepEqual(result.notes.map(n=>n.id),[usable.id]);
  const fallback=await act("recommend",{...request,prompt:"unknown-fixture 功率"});
  assert.deepEqual(fallback.notes.map(n=>n.id),[usable.id]);
  assert.ok(!result.notes[0].body && !result.skills[0].guide);
  assert.deepEqual(await act("recommend",{...request,prompt:"你好"}),{skills:[],notes:[]});
  assert.equal((await act("recommend",{...request,omitNotes:true})).notes.length,0);
  const selection=pickRoute(result);
  assert.doesNotMatch((await act("preview",request)).prompt,/不可外推|numerical-validation/);
  const packet=await act("preview",{...request,selection});
  assert.match(packet.prompt,/数值验证/);
  assert.match(packet.prompt,/不可外推.*原页 12/);
  assert.doesNotMatch(packet.prompt,/另一个任务|performance-analysis/);
  assert.ok(packet.bytes<=8192);
  await assert.rejects(act("preview",{...request,selection,omitNotes:true}),/推荐项/);
  await assert.rejects(act("preview",{...request,selection:{...selection,notes:[{id:other.id,revision:1}]}}),/推荐项/);
  await assert.rejects(preview(task.id,{selection}),/推荐项/);
  await assert.rejects(act("preview",{...request,selection:{skills:[{id:"code-review",version:"deadbeefdead"}],notes:[]}}),/推荐项/);
  await saveMemory(ctx,{...input,source:"修订页"},{id:usable.id,expected:1});
  await assert.rejects(take(packet),/推荐项/);
  const next=await act("preview",{...request,selection:pickRoute(await route())});
  await writeFile(path.join(root,"input.txt"),"changed");
  await assert.rejects(take(next),/推荐项/);
  assert.deepEqual((await route()).notes,[]);
  assert.equal((await service.store.jobs()).length,2);
});

test("a recommendation cannot bypass missing dependencies, the byte ceiling or revocation",async t=>{
  const {dir,act,create,take}=await setup(t);
  await configureHarness(dir,"pilot",{skills:["cuda-optimization"]});
  const task=await create({goal:"验".repeat(400),constraints:"限".repeat(600),decisions:"旧".repeat(600),next:"新".repeat(600)});
  const req={target:"codex",task:task.id,prompt:"CUDA"};
  const selection=pickRoute(await act("recommend",req));
  await assert.rejects(act("preview",{...req,selection:{skills:selection.skills.slice(0,1),notes:[]}}),/依赖/);
  await act("temporary",{task:task.id,target:"codex",text:"临".repeat(160),rounds:1});
  const limited=await act("preview",{...req,selection});
  assert.ok(limited.bytes<=8192 && limited.omitted.some(s=>s.includes("8 KiB")));
  assert.doesNotMatch(limited.prompt,/cuda-optimization|performance-analysis/);
  await act("temporary",{task:task.id,target:"codex",text:"",rounds:1});
  const packet=await act("preview",{...req,selection});
  assert.match(packet.prompt,/cuda-optimization/);
  await configureHarness(dir,"pilot",{disabledSkills:["performance-analysis"]});
  await assert.rejects(take(packet),/推荐项/);
});

test("web routing respects memory sharing and rechecks the selected evidence before a click",async t=>{
  const {dir,service,act,create,root}=await setup(t);
  await service.store.updateSettings({activeController:"gemini"});
  await configureHarness(dir,"pilot",{enabled:true,shareRelay:true,callers:["owner"]});
  await new WebAuthStore(dir).issueToken({callerId:"owner",allowedProjects:["pilot"]});
  const task=await create();
  const request={task:task.id,target:"gemini",caller:"owner",session:webSessionKey("fixture","chat"),prompt:"TiamiTwin"};
  const route=()=>act("recommend",request);
  const sample={kind:"experiment",title:"TiamiTwin",confirmed:true,files:["input.txt"],
    body:"样例数据",source:"test",experiment:{name:"power",code_version:"v1",input_version:"fixture",
      environment:{device:"cpu"},parameters:{n:1},metrics:[{name:"power",value:1,unit:"mW"}],outcome:"failed",evidence:"trial-A"}};
  await saveMemory(await localContext(service,"pilot"),sample);
  assert.deepEqual((await route()).notes,[]);
  await configureHarness(dir,"pilot",{shareMemory:true});
  assert.deepEqual((await route()).notes,[]);
  const study=await saveMemory(await localContext(service,"pilot"),sample);
  const selection=pickRoute(await route());
  assert.equal(selection.notes[0].id,study.id);
  const packet=await act("preview",{...request,selection});
  assert.match(packet.prompt,/failed.*trial-A/);
  const {intent}=await claimContext(service,"pilot",packet.ticket,"gemini",request.session,packet.prompt);
  await recheckWebContext(service,"pilot",intent,packet.prompt);
  await writeFile(path.join(root,"input.txt"),"changed while preparing");
  await assert.rejects(recheckWebContext(service,"pilot",intent,packet.prompt),/推荐项/);
});

test("local-only failure receipts stay private after sharing changes and edits",async t=>{
  const {dir,ctx,service}=await setup(t);
  const order={changeRequest:{hypothesis:"待核验"},title:"样例",scopeFiles:["input.txt"]};
  const row={job_id:"one",evidence_id:"v1",checks:[],status:"failed",category:"code"};
  await recordFailure(ctx,order,row);
  assert.equal((await searchMemory(ctx,{local:true})).length,0);
  await configureHarness(dir,"pilot",{saveFailures:true});
  const local=await localContext(service,"pilot","owner");
  await recordFailure(local,order,row);
  const [note]=await searchMemory(local,{local:true});
  assert.equal(note.privateOnly,true);
  await saveMemory(local,{title:"修订",kind:"failure",source:"v1",confirmed:true,files:["input.txt"],body:"first"},
    {id:note.id,expected:note.revision});
  await configureHarness(dir,"pilot",{enabled:true,shareMemory:true,callers:["owner"],saveFailures:false});
  const remote=await accessProject(service,{id:"owner",allowedProjects:["pilot"]},"pilot");
  await recordFailure(remote,order,{...row,evidence_id:"v2"});
  assert.equal((await searchMemory(remote)).length,0);
  assert.equal((await searchMemory(remote,{query:"first"})).length,0);
  assert.equal((await searchMemory(remote,{local:true})).length,1);
  assert.deepEqual((await contextAction(service,"pilot",{op:"list"})).notes,[]);
});

test("two tasks, session-scoped rules, confirmed rounds only, retries, explicit overrides and restart",async t=>{
  const {dir,service,act,create,preview,take,confirm,registration}=await setup(t);
  const a=await create({jobs:["compute"]});
  const b=await create({goal:"撰写结论",jobs:["writing"],purpose:"writing",constraints:"标明条件"});
  await act("preference",{scope:"user",purpose:"writing",expected:0,text:"措辞克制",targets:["agy"]});
  const p=await preview(a.id);
  assert.match(p.prompt,/compute/);
  assert.doesNotMatch(p.prompt,/writing|措辞克制/);
  await act("temporary",{task:b.id,target:"agy",text:"仅英文",rounds:2});
  assert.equal((await preview(b.id)).remaining,2);
  const first=await preview(b.id);
  assert.match(first.prompt,/仅英文/);
  assert.doesNotMatch(first.prompt,/compute/);
  const {intent}=await take(first);
  await assert.rejects(take(first));
  await assert.rejects(preview(b.id),/待核对/);
  assert.equal(await confirm(intent,"session-B"),true);
  assert.equal(await confirm(intent,"session-B"),false);
  await assert.rejects(preview(a.id,{session:"session-B"}));
  assert.doesNotMatch((await preview(b.id)).prompt,/仅英文/);
  const second=await preview(b.id,{session:"session-B"});
  assert.equal(second.remaining,1);
  await confirm((await take(second)).intent,"session-B");
  const third=await preview(b.id,{session:"session-B"});
  assert.match(third.prompt,/措辞克制/);
  assert.doesNotMatch(third.prompt,/仅英文/);
  await act("temporary",{task:b.id,session:"session-B",target:"agy",text:"临时",rounds:1});
  const reboot=new JobService(dir,{autoStart:false});
  try {
    const after=await contextAction(reboot,"pilot",{op:"preview",task:b.id,registration,target:"agy",session:"session-B",prompt:"继续"});
    assert.equal(after.remaining,0);
    assert.match(after.prompt,/措辞克制/);
    assert.doesNotMatch(await readFile(path.join(dir,"user-preferences.json"),"utf8"),/临时|仅英文/);
  } finally {await reboot.dispose({abortActive:true});}
  await act("preference",{scope:"user",purpose:"writing",expected:1,text:"",targets:[]});
  assert.doesNotMatch((await preview(b.id)).prompt,/措辞克制/);
  await assert.rejects(act("preference",{scope:"user",purpose:"writing",expected:1,text:"old",targets:["agy"]}));
  assert.equal((await service.store.jobs()).length,2);
});

test("recheck the original job, scientific evidence, registration and file version before releasing any preview",async t=>{
  const {ctx,service,jobs,root,create,preview,take,act}=await setup(t);
  const note=await saveMemory(ctx,{kind:"decision",title:"数学依据",files:["input.txt"],source:"v1",confirmed:true,
    body:"0.086 dB 不可外推至 RMS 时延扩展"});
  const task=await create({jobs:["compute"],notes:[note.id]});
  const p=await preview(task.id);
  assert.match(p.prompt,/0.086 dB/);
  await assert.rejects(preview(task.id,{target:"codex"}),/原任务/);
  await writeFile(path.join(root,"input.txt"),"changed input version");
  await assert.rejects(take(p),/变化/);
  const before=await preview(task.id);
  assert.doesNotMatch(before.prompt,/0.086 dB/);
  assert.deepEqual(before.omitted,[note.id]);
  jobs[0].status="failed";jobs[0].changeRequest={callerId:"owner"};
  await atomicJSON(service.store.file("jobs.json"),jobs);
  await atomicJSON(path.join(ctx.folder,"evidence","compute.w0","latest.json"),{id:"check-id",status:"failed"});
  await assert.rejects(take(before));
  const packet=await preview(task.id);
  assert.match(packet.prompt,/failed.*check-id/);
  assert.ok((await act("list")).tasks[0].events.some(e=>e.kind==="receipts"));
  await service.projects.remove("pilot");await service.projects.register({id:"pilot",rootDir:root});
  await assert.rejects(take(packet));
  const next=await act("list");
  assert.deepEqual(next.tasks,[]);
  assert.deepEqual(next.jobs,[]);
});

test("disabled adapters reject before claiming the preview, changing its pending state or writing an order",async t=>{
  const {dir,service,create,act,preview,root}=await setup(t);
  const {createDesktopPlugins}=await import("../../src/desktop/desktop-plugins.mjs");
  const plugins=createDesktopPlugins(dir);
  t.after(()=>plugins.close());
  const workOrders=new WorkOrderStore(dir);
  let sent=0;
  const app=createAppService({desktop:true,store:service.store,jobService:service,workOrders,
    overseer:{send:async()=>({id:"thread-"+(++sent)})},engine:{dispatch:async()=>({jobId:"job-"+(++sent)})}});
  const task=await create();
  const packet=await preview(task.id);
  const deliver=()=>app.invokeAppTool("app_project_relay",{project_id:"pilot",context:{op:"deliver",ticket:packet.ticket}});
  const toggle=(id,enabled,expected)=>plugins.manage({op:"set",id:"bridge."+id,enabled,expected});
  await toggle("agy",false,0);
  await assert.rejects(deliver(),/AGY 主控已关闭/);
  const pending=(await act("list")).tasks[0];
  assert.equal(pending.pending,undefined);
  assert.equal(pending.revision,task.revision);
  await toggle("codex",false,1);
  await assert.rejects(app.invokeAppTool("app_dispatch_task",{prompt:"fixture",cwd:root}),/Codex 执行器已关闭/);
  assert.equal((await workOrders.list({scope:"all"})).length,0);
  assert.equal(sent,0);
  await toggle("agy",true,2);
  assert.equal((await deliver()).thread,"thread-1");
  assert.equal(sent,1);
});

test("desktop-only AGY handoff and explicit read-only Codex dispatch retain the execution chain, unknown delivery never retries",async t=>{
  const {dir,service,create,preview}=await setup(t);
  const sent=[],jobs=[];
  const options={store:service.store,jobService:service,workOrders:new WorkOrderStore(dir),
    engine:{dispatch:async a=>{jobs.push(a);return {jobId:"newjob",threadId:"native"};}},
    overseer:{send:async a=>{sent.push(a);return {id:"agy-thread"};}}};
  const app=createAppService({...options,desktop:true});
  const run=(app,ticket)=>app.invokeAppTool("app_project_relay",{project_id:"pilot",context:{op:"deliver",ticket}});
  const task=await create();
  const packet=await preview(task.id);
  await assert.rejects(run(createAppService(options),packet.ticket),/本机/);
  const both=await Promise.allSettled([run(app,packet.ticket),run(app,packet.ticket)]);
  assert.equal(both.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(sent.length,1);assert.equal(sent[0].relayReadOnly,true);
  assert.equal(sent[0].prompt,packet.prompt);
  assert.equal(jobs.length,0);
  const codex=await preview(task.id,{target:"codex"});
  assert.equal((await run(app,codex.ticket)).job,"newjob");
  assert.equal(jobs[0].sandbox,"read-only");
  assert.ok(jobs[0].prompt.includes(codex.prompt));
  await assert.rejects(run(app,codex.ticket));
  assert.equal(jobs.length,1);
});

test("web context requires the actual destination, a live grant and matching receipt; other chats keep their own dispatch keys",async t=>{
  const {dir,service,create,preview,relay}=await setup(t);
  const session=webSessionKey("profile","url");
  const opts={session,caller:"owner",target:"gemini"};
  const task=await create({jobs:["compute"],workflowStage:"operator/baseline"});
  const other=await create({jobs:["writing"]});
  const original=await preview(task.id);
  await settleContext(service,"pilot",(await claimContext(service,"pilot",original.ticket,"local")).intent,{session:"agy-old"});
  await service.store.updateSettings({activeController:"gemini"});
  await assert.rejects(preview(task.id,opts));
  await configureHarness(dir,"pilot",{enabled:true,shareRelay:true,callers:["owner"]});
  const auth=new WebAuthStore(dir);
  await auth.issueToken({callerId:"owner",allowedProjects:["pilot"],canReadCrossEntryProjects:[]});
  await assert.rejects(preview(task.id,opts));
  await auth.revokeAll();
  await auth.issueToken({callerId:"owner",allowedProjects:["pilot"]});
  const p=await preview(task.id,opts);
  assert.match(p.prompt,/get_task_status/);
  assert.doesNotMatch(p.prompt,/writing/);
  const web=await accessProject(service,{id:"owner",allowedProjects:["pilot"]},"pilot");
  const claim=s=>claimContext(service,"pilot",p.ticket,"gemini",s,p.prompt);
  await assert.rejects(claim("wrong"));
  const {intent}=await claim(session);
  const same=await preview(other.id,opts);
  await assert.rejects(claimContext(service,"pilot",same.ticket,"gemini",session,same.prompt),/关联其他任务/);
  const b=webSessionKey("profile","other");
  const separate=await preview(other.id,{...opts,session:b});
  const parallel=await claimContext(service,"pilot",separate.ticket,"gemini",b,separate.prompt);
  await settleContext(service,"pilot",parallel.intent,{session:b});
  assert.deepEqual((await readWebTask(web,other.id,separate.ticket)).jobs.map(j=>j.job_id),["writing"]);
  await recheckWebContext(service,"pilot",intent,p.prompt);
  await assert.rejects(readWebTask(web,task.id,p.ticket));
  await settleContext(service,"pilot",intent,{session});
  await assert.rejects(readWebTask(web,task.id,"other"));
  await assert.rejects(readWebTask({...web,principal:{id:"other"}},task.id,p.ticket));
  assert.equal((await readWebTask(web,task.id,p.ticket)).task_id,task.id);
  assert.doesNotMatch(JSON.stringify(await readWebTask(web,task.id,p.ticket)),/workflowStage|baseline|固定基线/);
  assert.deepEqual((await readWebTask(web,task.id,p.ticket)).jobs.map(j=>j.job_id),["compute"]);
  await relay.markQuery("pilot",p.ticket,true,true);
  await assert.rejects(ProjectRelay.allowNewWebJob(dir,"pilot",p.ticket));
  await assert.rejects(ProjectRelay.allowNewWebJob(dir,"pilot","another","forged"));
  await service.reserveWebTarget("pilot",{request_id:"another",dispatch_key:"actual",mode:"new",chat_key:"a".repeat(64)});
  await ProjectRelay.allowNewWebJob(dir,"pilot","another","actual");
  await relay.markQuery("pilot",p.ticket,false,true);
  await assert.rejects(ProjectRelay.allowNewWebJob(dir,"pilot",p.ticket));
  const next=await preview(task.id,opts);
  const second=await claimContext(service,"pilot",next.ticket,"gemini",session,next.prompt);
  await auth.revokeAll();
  await assert.rejects(recheckWebContext(service,"pilot",second.intent,next.prompt));
  await auth.issueToken({callerId:"owner",allowedProjects:["pilot"]});
  await assert.rejects(recheckWebContext(service,"pilot",second.intent,next.prompt));
});

test("interrupted delivery remains pending after restart, manual review invalidates both previews without replay",async t=>{
  const {dir,registration,act,create,preview,take}=await setup(t);
  const task=await create({jobs:["compute"]});
  const [first,second]=await Promise.all([preview(task.id),preview(task.id)]);
  const {intent}=await take(first);
  const reboot=new JobService(dir,{autoStart:false});
  try {
    const list=await contextAction(reboot,"pilot",{op:"list"});
    assert.equal(list.tasks[0].pending.request,first.ticket);
    await assert.rejects(contextAction(reboot,"pilot",{op:"preview",task:task.id,registration,target:"agy",prompt:"继续"}),/待核对/);
    await assert.rejects(act("review",{task:task.id,request:second.ticket}));
    await contextAction(reboot,"pilot",{op:"review",task:task.id,registration,request:first.ticket});
    assert.equal(await settleContext(reboot,"pilot",intent,{session:"too-late"}),false);
    await assert.rejects(take(second));
    assert.equal((await reboot.store.jobs()).length,2);
    assert.match((await preview(task.id)).prompt,/compute/);
  } finally {await reboot.dispose({abortActive:true});}
});

test("changing project preferences, pending ownership, late native session and mandatory byte budget",async t=>{
  const {service,act,create,preview,take,confirm,jobs}=await setup(t);
  const task=await create({jobs:["writing"]});
  const stale=await preview(task.id);
  await act("preference",{scope:"project",purpose:"research",text:"保留原始单位",expected:0,targets:["agy"]});
  await assert.rejects(take(stale));
  const p=await preview(task.id);
  assert.match(p.prompt,/保留原始单位/);
  assert.doesNotMatch((await preview(task.id,{omitPreferences:true})).prompt,/保留原始单位/);
  await confirm((await take(p)).intent,"original");
  jobs[1].threadId="native-late";
  await atomicJSON(service.store.file("jobs.json"),jobs);
  const [persisted]=(await act("list")).tasks;
  assert.ok(persisted.bindings.some(b=>b.session==="native-late"));
  const big=await create({goal:"实".repeat(500),constraints:"算".repeat(600),decisions:"核".repeat(600),next:"修".repeat(600)});
  await act("temporary",{task:big.id,target:"agy",text:"验".repeat(600),rounds:2});
  await assert.rejects(preview(big.id),/8 KiB/);
  await act("temporary",{task:big.id,target:"agy",text:"",rounds:1});
  assert.ok((await preview(big.id)).bytes<=8192);
});
