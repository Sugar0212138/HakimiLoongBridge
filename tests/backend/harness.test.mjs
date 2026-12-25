import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { JobService,readWebDispatchReceipts } from "../../src/backend/job-service.mjs";
import { startHttpMcpServer } from "../../src/backend/http-mcp.mjs";
import { WebAuthStore } from "../../src/backend/web-auth.mjs";
import { configureHarness,accessProject } from "../../src/backend/harness-profile.mjs";
import { readLedger,planView,validatePlan,checkStep,updateStep,savePlan,resetBudget,
  startOperation,reserveOperation,settleOperation,budgetView,assertBudget } from "../../src/backend/harness-budget.mjs";

const zeroCheck={id:"unit",label:"zero",executable:process.execPath,args:["--test","test/edge.mjs"],format:"node-test",remote:true,inputs:["test/edge.mjs"]};
async function setup(t,options={}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),"bridge-harness-"));
  const root = path.join(dir,"project");
  const service = new JobService(dir,{autoStart:false,checkGitChanges:false,env:{}});
  const authStore = new WebAuthStore(dir);
  let http;
  const clients = [];
  t.after(async ()=>{
    for (const c of clients) await c.close().catch(()=>{});
    await http?.close();
    await service.dispose({abortActive:true});
    await fs.rm(dir,{recursive:true,force:true,maxRetries:5});
  });
  await fs.mkdir(path.join(root,"src"),{recursive:true});
  await fs.mkdir(path.join(root,"test"));
  await fs.writeFile(path.join(root,"src","double.mjs"),"// sample\nexport const double = value => value + 2\n");
  await fs.writeFile(path.join(root,"test","edge.mjs"),"import { test } from 'node:test'; import assert from 'node:assert/strict'; import { double } from '../src/double.mjs'; test('zero input',t=>{const value=double(0);t.diagnostic('bridge-entry src/double.mjs#double');assert.equal(value,0)});");
  const register = () => service.projects.register({id:"smoke",rootDir:root,allowedSandboxes:["read-only","workspace-write"]});
  await register();
  await service.store.updateSettings({activeController:"gemini"});
  const config = {enabled:true,callers:["alice"],read:["src","test"],write:["src"],
    checks:[{...zeroCheck,entry:{path:"src/double.mjs",operation:"double",scenario:"public API",caseName:"zero input"}}],
    ...options};
  const policy = await configureHarness(dir,"smoke",config);
  const connect = async callerId => {
    http ??= await startHttpMcpServer({dataDir:dir,jobService:service,authStore,host:"127.0.0.1",port:0});
    const {token,record} = await authStore.issueToken({callerId,allowedProjects:["smoke"]});
    const client = new Client({name:"local-test",version:"1.0.0"});
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(http.url),{requestInit:{headers:{Authorization:"Bearer "+token}}}));
    const call = (name,args) => client.callTool({name,arguments:args});
    const scoped = (name,args) => ["get_task_status","get_task_result"].includes(name) ? args : {project_id:"smoke",...args};
    const ok = async (name,args={})=>{
      const reply = await call(name,scoped(name,args));
      assert.ok(!reply.isError,reply.content[0].text);
      return reply.structuredContent;
    };
    const no = async (name,args={},pattern) =>{
      const reply = await call(name,scoped(name,args));
      assert.equal(reply.isError,true,JSON.stringify(reply).slice(0,600));
      if (pattern) assert.match(reply.content[0].text,pattern);
    };
    return {call,ok,no,record,list:async ()=>(await client.listTools()).tools.map(x=>x.name)};
  };
  const principal = {id:"alice",allowedProjects:["smoke"]};
  return {dir,root,service,register,authStore,connect,principal,policy,ctx:await accessProject(service,principal,"smoke")};
}

test("search pagination resumes inside one file without skipped hits and checks the cursor version", async t=>{
  const {root,connect,service,ctx}=await setup(t);
  const a=await connect("alice");
  const file=path.join(root,"src","sample.txt");
  await fs.writeFile(file,"match\nx\nmatch\nmatch\n");
  const search={query:"match",limit:1,pattern:"*.txt"};
  const first=await a.ok("search_code",search);
  const second=await a.ok("search_code",{...search,...first.next});
  const third=await a.ok("search_code",{...search,...second.next});
  assert.deepEqual([first,second,third].map(v=>v.matches[0].line),[1,3,4]);
  assert.equal(third.next,undefined);
  await fs.writeFile(file,"changed contents");
  await a.no("search_code",{...search,...first.next},/版本/);
  await service.projects.register({id:"sub",rootDir:path.join(root,"src")});
  await assert.rejects(ctx.recheck(),/授权/);
  await a.no("read_file",{path:"src/sample.txt"});
});

test("opt-in MCP reads only named roots and a specific version, with no Codex executions", async t=>{
  const {root,service,dir,connect,ctx} = await setup(t);
  const other = await connect("bob");
  assert.deepEqual((await other.list()).sort(),["get_task_result","get_task_status","submit_task"]);
  const a = await connect("alice");
  for (const tool of ["find_files","read_file","search_code","get_project_context"]) assert.ok((await a.list()).includes(tool));
  const file = (name,content="hidden")=>fs.writeFile(path.join(root,name),content);
  for (const name of [".env","src/settings.json","src/credentials.json","src/.secret.txt","src/private.pem","src/not-supported.exe"]) await file(name);
  await file("outside.md");
  await file("src/another.txt","first line\nsecond line\nthird line");
  await fs.mkdir(path.join(root,"src","nested"));
  await file("src/nested/privateProject.txt");
  await service.projects.register({id:"nested",rootDir:path.join(root,"src","nested")});
  const first = await a.ok("find_files",{limit:1});
  assert.equal(first.files.length,1);
  assert.equal(first.next_offset,1);
  const rest = await a.ok("find_files",{offset:1});
  assert.deepEqual([...first.files,...rest.files].map(f=>f.path),["src/another.txt","src/double.mjs","test/edge.mjs"]);
  const hit = (await a.ok("search_code",{query:"DOuBLE",pattern:"d*.mjs"})).matches[0];
  assert.equal(hit.line,2);
  const part = await a.ok("read_file",{path:hit.path,version:hit.version,start_line:2,end_line:2});
  assert.equal(part.text,"export const double = value => value + 2");
  assert.equal(part.start_line,2);
  assert.equal(part.truncated,false);
  await file(hit.path,"changed");
  await a.no("read_file",{path:hit.path,version:hit.version},/版本/);
  for (const p of ["..\\outside.md","src/../outside.md","src/./double.mjs","outside.md","src/settings.json","src/credentials.json","src/.env","src/nested/privateProject.txt","C:/x.txt","src/abc.txt:stream","src/COM1.txt","src/not-supported.exe"]) {
    await a.no("read_file",{path:p});
  }
  await a.no("read_file",{path:hit.path,project_id:"nested"});
  await a.no("read_file",{path:hit.path,command:"invalid"});
  assert.equal((await a.ok("get_project_context")).project_id,"smoke");
  assert.equal((await service.readJobs()).length,0);
  assert.ok((await readLedger(ctx)).bytes>0);
  await configureHarness(dir,"smoke",{enabled:false});
  assert.equal((await a.list()).length,3);
  await a.no("read_file",{path:hit.path});
});

test("get_project_context reads only the confirmed task in its original grant", async t=>{
  const {contextAction,claimContext,settleContext,webSessionKey}=await import("../../src/backend/task-context.mjs");
  const {service,connect,authStore}=await setup(t,{shareRelay:true});
  const alice=await connect("alice");
  const act=a=>contextAction(service,"smoke",a);
  const {registration}=await act({op:"list"});
  const {id}=await act({op:"save",registration,expected:0,fields:{goal:"精度核验",constraints:"不可放宽",decisions:"",
    next:"核对结果",jobs:[],notes:[],purpose:"research",targets:["gemini"]}});
  const session=webSessionKey("fixture","chat");
  const p=await act({op:"preview",registration,task:id,session,target:"gemini",caller:"alice",prompt:"检查"});
  const query={task_id:id,request_id:p.ticket};
  const {intent}=await claimContext(service,"smoke",p.ticket,"gemini",session,p.prompt);
  await alice.no("get_project_context",query);
  await settleContext(service,"smoke",intent,{session});
  const data=await alice.ok("get_project_context",query);
  assert.equal(data.goal,"精度核验");
  assert.equal(data.preferences,undefined);
  await alice.no("get_project_context",{task_id:id});
  await authStore.revokeAll();
  const fresh=await connect("alice");
  await fresh.no("get_project_context",query);
  assert.equal((await fresh.ok("get_project_context")).project_id,"smoke");
});

test("project grants exclude links and do not survive replacement registrations", async t=>{
  const {root,dir,service,register,connect} = await setup(t);
  const a = await connect("alice");
  await fs.writeFile(path.join(dir,"outside.txt"),"anonymous");
  await fs.link(path.join(dir,"outside.txt"),path.join(root,"src","linked.txt"));
  await a.no("read_file",{path:"src/linked.txt"});
  await fs.mkdir(path.join(dir,"other"));
  await fs.symlink(path.join(dir,"other"),path.join(root,"src","link"),"junction");
  await fs.writeFile(path.join(dir,"other","x.md"),"anonymous");
  await a.no("read_file",{path:"src/link/x.md"});
  assert.equal((await a.ok("find_files",{pattern:"*.txt"})).files.length,0);
  await service.projects.remove("smoke");
  await register();
  assert.equal((await a.list()).length,3);
});

test("plan dependencies reject cycles and prevent a dependent or overlapping claim before acceptance",async t=>{
  const {ctx} = await setup(t);
  const step = {goal:"check",completion:["passes"],scope_files:["src/double.mjs"]};
  const plan = {id:"study",goal:"investigate",steps:[{...step,id:"a"},{...step,id:"b",depends_on:["a"]}]};
  assert.throws(()=>validatePlan({...plan,steps:[{...step,id:"a",depends_on:["b"]},plan.steps[1]]},ctx.policy),/循环/);
  assert.throws(()=>validatePlan({...plan,steps:[plan.steps[1]]},ctx.policy),/不存在/);
  const entry = await savePlan(ctx,plan);
  assert.equal(planView(entry).steps[1].ready,false);
  const claim = {planId:"study",stepId:"a",orderId:"WO-003",paths:step.scope_files};
  await updateStep(ctx,claim);
  await assert.rejects(updateStep(ctx,{...claim,orderId:"WO-004"}),/就绪/);
  const data = await readLedger(ctx);
  assert.throws(()=>checkStep(data,ctx,"study","b",step.scope_files),/就绪/);
  const view = await updateStep(ctx,{...claim,decision:"accepted"});
  assert.equal(view.steps[1].ready,true);
  assert.throws(()=>checkStep({plans:[entry]},ctx,"study","a",["test/edge.mjs"]),/范围/);
});

test("the project budget blocks a new execution but preserves duplicate receipts and queries",async t=>{
  const {service,ctx,principal} = await setup(t,{budget:{maxJobs:1}});
  const input = {principal,callerId:"alice",source:"gemini-web",project_id:"smoke",goal:"inspect",request_id:"one",dispatch_key:"first"};
  const {job} = await service.submitTask(input);
  const again = await service.submitTask(input);
  assert.equal(again.job.jobId,job.jobId);
  await assert.rejects(service.submitTask({...input,request_id:"two",dispatch_key:"second"}),/预算/);
  assert.equal((await service.getTaskStatusForRemote(job.jobId,principal)).status,"queued");
  assert.equal((await readLedger(ctx)).jobs,1);
  const {since}=await readLedger(ctx);
  await assert.rejects(resetBudget(ctx,since),/未结束/);
  await service.cancelJob(job.jobId,{isLocalAdmin:true});
  assert.equal((await service.submitTask(input)).job.status,"cancelled");
  assert.equal((await readLedger(ctx)).unknownTokens,0);
  await assert.rejects(resetBudget(ctx,""),/刷新/);
  await resetBudget(ctx,since);
  assert.equal((await readLedger(ctx)).jobs,0);
  assert.equal((await service.submitTask(input)).job.jobId,job.jobId);
});

test("queue and approval waiting remain outside the execution budget, including queued cancellations",async t=>{
  const {ctx}=await setup(t,{budget:{maxExecutionMinutes:3}});
  const then=new Date(Date.now()-4*60*60*1000).toISOString();
  const start=new Date(Date.parse(then)+3*60*60*1000).toISOString();
  const end=new Date(Date.parse(start)+60000).toISOString();
  await reserveOperation(ctx,"job","delayed",{requestedAt:then});
  const queued=budgetView(ctx,await readLedger(ctx),Date.parse(start));
  assert.equal(queued.waitMs,3*60*60*1000);
  assert.equal(queued.executionMs,0);
  await startOperation(ctx,"job","delayed",start);
  const running=budgetView(ctx,await readLedger(ctx),Date.parse(end));
  assert.equal(running.waitMs,queued.waitMs);
  assert.equal(running.executionMs,60000);
  await settleOperation(ctx,"job","delayed",{finishedAt:end,tokens:1});
  await reserveOperation(ctx,"job","cancelled",{requestedAt:then});
  await settleOperation(ctx,"job","cancelled",{finishedAt:start});
  const ledger=await readLedger(ctx);
  assert.equal(budgetView(ctx,ledger).executionMs,60000);
  assert.equal(budgetView(ctx,ledger).waitMs,2*queued.waitMs);
  assert.doesNotThrow(()=>assertBudget(ctx,ledger,"job"));
});

test("interrupted execution cannot count missing usage or duration as zero and a preflight failure releases its reservation",async t=>{
  const {service,ctx,principal}=await setup(t,{budget:{maxExecutionMinutes:5,maxTokens:1000}});
  await reserveOperation(ctx,"job","unreported");
  await startOperation(ctx,"job","unreported");
  await settleOperation(ctx,"job","unreported",{uncertainEnd:true});
  const state=await readLedger(ctx);
  assert.equal(budgetView(ctx,state).unknownDurations,1);
  assert.equal(budgetView(ctx,state).unknownTokenJobs,1);
  assert.throws(()=>assertBudget(ctx,state,"job"),/Token/);
  await resetBudget(ctx,state.since);
  service.options.probe=async()=>{throw Error("test probe failure");};
  const {job}=await service.submitTask({principal,callerId:"alice",source:"gemini-web",project_id:"smoke",
    goal:"inspect",request_id:"one",dispatch_key:"first"});
  await service.pumpQueue();
  assert.equal((await service.waitForJob(job.jobId,5000)).status,"failed");
  const after=await readLedger(ctx);
  assert.ok(Object.values(after.operations)[0].finishedAt);
  assert.equal(after.unknownTokens,0);
  await resetBudget(ctx,after.since);
});

import { workspaceVersion,evaluateCheck,runCheck,checkDefinition } from "../../src/backend/harness-checks.mjs";

test("independent checks see the real failing case, then a changed uncommitted version passes",async t=>{
  const {ctx,root,policy} = await setup(t);
  const version = await workspaceVersion(ctx);
  const check = policy.checks[0];
  const definition = await checkDefinition(ctx,check);
  const fails = await runCheck(ctx,check);
  assert.equal(fails.status,"failed",fails.log);
  assert.equal(fails.category,"code",fails.log);
  assert.equal(fails.cases.failed,1);
  assert.ok(fails.failures.some(s=>s.includes("zero input")));
  await fs.writeFile(path.join(root,"src/double.mjs"),"export const double = value => value * 2");
  assert.notEqual((await workspaceVersion(ctx)).version,version.version);
  assert.equal(await checkDefinition(ctx,check),definition);
  const passes = await runCheck(ctx,check);
  assert.equal(passes.status,"passed",passes.log);
  assert.equal(passes.cases.passed,1);
  const result = {code:0,started:true,output:""};
  assert.equal(evaluateCheck(check,result).status,"insufficient");
  assert.equal(evaluateCheck(check,{...result,output:"# tests 0\n# pass 0\n# fail 0"}).status,"insufficient");
  assert.equal(evaluateCheck(check,{...result,output:"# tests 1\n# pass 1\n# fail 0\n# skipped 1\n# cancelled 0\n# todo 0"}).status,"insufficient");
  assert.equal(evaluateCheck(check,{...result,started:false}).status,"not_run");
});

import { EngineManager } from "../../src/backend/engine-manager.mjs";
import { WorkOrderStore } from "../../src/backend/work-orders.mjs";
import { createAppService } from "../../src/backend/app-service.mjs";
import { setTimeout as delay } from "node:timers/promises";

const proposal = {proposal_id:"fix-zero",goal:"double zero correctly",scope_files:["src/double.mjs"],
  acceptance_criteria:["zero remains zero"],check_ids:["unit"]};
async function execution(t,fixture,run) {
  const {dir,service,root} = fixture;
  const {store} = service;
  const workOrders = new WorkOrderStore(dir);
  let calls=0;
  const engine = new EngineManager(store,{workOrders,env:{},home:dir,
    probe:async ()=>({found:true}),exec:async(job,prompt,ctx)=>{
      calls++;
      assert.equal(job.sandbox,"workspace-write");
      assert.equal(job.cwd,root);
      assert.equal(ctx.mcpServers.antigravity,undefined);
      await ctx.onThread("thr-smoke-verified");
      await run?.(job,calls,ctx);
      return "Everything passed, including zero";
    }});
  t.after(async()=>{await engine.dispose();});
  await store.updateSettings({sandbox:"workspace-write",engineMode:"exec",autoOpenTerminal:false});
  const deps = {store,workOrders,engine,home:dir,jobService:service,desktop:true,
    boards:{sessions:async()=>[]},friction:{list:async()=>[],recordSafe:async()=>{}},overseer:{list:async()=>[]},
    health:async()=>({status:"ok",codex:{found:false,warnings:[]},agy:{found:false,warnings:[]},reverseBridge:{logEntries:0},localSessions:{}})};
  const app=createAppService(deps);
  const approve=async (id,extra={})=>{
    const wo=await workOrders.get(id);
    return app.invokeAppTool("app_approve_work_order",{work_order_id:id,confirm_change:wo.changeRequest.fingerprint,...extra});
  };
  const finish=async id=>{
    const wo=await workOrders.get(id);
    const live=engine.live.get(wo.jobId);
    if (live) await live.done;
    return (await store.jobs()).find(j=>j.jobId===wo.jobId);
  };
  const decide=(id,evidence_id,manual_reviews)=>app.invokeAppTool("app_update_work_order",{work_order_id:id,
    status:"approved",decisionNote:"Checked all criteria",evidence_id,manual_reviews});
  return {approve,finish,decide,workOrders,app,engine,deps,calls:()=>calls};
}

async function desktopHarness(flow) {
  const {build}=await import("esbuild");
  const {runInNewContext}=await import("node:vm");
  const {fileURLToPath}=await import("node:url");
  const {assertValidDesktopToolCall}=await import("../../src/desktop/desktop-security.mjs");
  const compiled=await build({entryPoints:[fileURLToPath(new URL("../../src/ui/harness.ts",import.meta.url))],
    bundle:true,format:"iife",globalName:"ui",write:false});
  // Deliberately small DOM double. The service, schema, editor handlers,
  // workspace, Node test runner and SQLite store are the real implementations.
  class Element {
    constructor(tag) {Object.assign(this,{tag,dataset:{},children:[],value:"",textContent:""});}
    get all() {return [this,...this.children.flatMap(child=>child instanceof Element ? child.all : [])];}
    get text() {return this.all.map(child=>child.textContent).join(" ");}
    get valueAsNumber() {return Number(this.value);}
    append(...children){this.children.push(...children);}
    replaceChildren(...children){this.children=children;}
    contains(node){return this.all.includes(node);}
    setAttribute(name,value){this[name]=value;}
    add(item){this.append(item);}
    cloneNode(){return new Element(this.tag);}
    showModal(){this.open=true;}
    close(){this.open=false;this.onclose();}
    remove(){body.children=body.children.filter(el=>el!==this);}
    querySelector(selector){return this.all.find(el=>el.className?.split(" ").includes(selector.slice(1)));}
    button(text) {
      const el=this.all.find(item=>item.tag==="button" && item.textContent===text);
      assert.ok(el,text);
      return el.onclick();
    }
  }
  const body=new Element("body"),host=new Element("main");
  const realm={document:{body,createElement:t=>new Element(t),createDocumentFragment:()=>new Element("fragment"),
    getElementById:id=>body.all.find(el=>el.id===id),querySelectorAll:()=>[]},
    Option:class {constructor(text,value){Object.assign(this,{text,value});}},window:{confirm:()=>true},Event};
  runInNewContext(compiled.outputFiles[0].text,realm);
  const invoke=(name,args)=>{
    const call=assertValidDesktopToolCall({name,args});
    return flow.app.invokeAppTool(call.name,structuredClone(call.args));
  };
  return {body,realm,host,invoke,build,runInNewContext,fileURLToPath};
}

test("project dialog and order controls round-trip actual desktop snapshots, deadlines and approval evidence",async t=>{
  const f=await setup(t);
  const a=await f.connect("alice");
  const flow=await execution(t,f,()=>fs.writeFile(path.join(f.root,"src/double.mjs"),"export const double=x=>x*2"));
  const {body,realm,host,invoke,build,runInNewContext,fileURLToPath}=await desktopHarness(flow);
  const timing={expectedMinutes:240,hardLimitMinutes:480};
  await f.service.projects.setLongTask("smoke",timing);
  let snap=await flow.app.snapshot();
  const binding={profile:"profile",url:"new:dialog"};
  const open=()=>realm.ui.showHarness("smoke",()=>snap,invoke,binding);
  await open();
  const first=body.children[0];
  assert.ok(first.open);
  assert.match(first.text,/项目 Skill 注册表/);
  assert.match(first.text,/论文写作/);
  assert.match(first.text,/依赖 性能分析/);
  const extra=path.join(f.dir,"skills","optics-extra");
  await fs.mkdir(extra,{recursive:true});
  await fs.writeFile(path.join(extra,"SKILL.md"),"---\nname: optics-extra\ndescription: optics\n---\n# Optics\nfixture wavefront");
  await first.button("刷新 Skill 目录");
  assert.match(first.text,/待核对 · optics-extra/);
  assert.doesNotMatch(first.text,/fixture wavefront/);
  await first.button("查看完整正文");
  assert.match(first.text,/fixture wavefront/);
  await first.button("确认此版本并启用");
  assert.match(first.text,/已启用 · optics-extra/);
  assert.deepEqual((await a.ok("get_project_context",{query:"wavefront"})).skills,[]);
  assert.equal((await a.ok("get_project_context",{query:"计时范围"})).skills[0].id,"performance-analysis");
  await first.button("停用");
  assert.match(first.text,/待核对 · optics-extra/);
  assert.equal(flow.calls(),0);
  assert.match(first.text,/4 小时后提醒/);
  const locals=await Promise.all([100,85].map(value=>saveMemory(f.ctx,{kind:"experiment",title:"run",body:"fixture",
    source:"test",confirmed:true,experiment:{name:"time",code_version:"v"+value,input_version:"input",environment:{device:"cpu"},
      parameters:{loops:10},metrics:[{name:"耗时",value,unit:"ms"}],outcome:"passed",evidence:"trial-"+value}})));
  const workspace=first.all.find(el=>el.tag==="details" && el.text.includes("成果与引用"));
  await workspace.button("查询工作空间");
  assert.match(workspace.text,/跨项目共享已关闭/);
  assert.match(workspace.text,/算子比赛/);
  assert.ok(workspace.text.includes(locals[0].id));
  assert.equal(flow.calls(),0);
  const panel=first.all.find(el=>el.tag==="details" && el.text.includes("记忆与实验"));
  await panel.button("查找");
  const selects=panel.all.filter(el=>el.tag==="select");
  selects[0].value=locals[0].id;
  selects[1].value=locals[1].id;
  await panel.button("比较两次实验");
  assert.match(panel.text,/对照减基线 -15 ms/);
  assert.match(panel.text,/请回查原始证据/);
  selects[1].onchange();
  assert.doesNotMatch(panel.text,/对照减基线/);
  const editor=first.querySelector(".harness-timing");
  editor.all.find(el=>el.type==="number").value="600";
  await first.button("保存为项目默认");
  assert.match(first.text,/硬截止需晚于/);
  assert.deepEqual((await f.service.projects.get("smoke")).longTask,timing);
  editor.all.find(el=>el.tag==="select").value="default";
  await first.button("仅用于当前对话下一次派单");
  assert.equal(realm.ui.webOnce("smoke",binding).long_task,null);
  await first.button("关闭");
  await open();
  assert.equal(body.children[0].querySelector(".harness-timing").all.find(el=>el.tag==="select").value,"default");
  await body.children[0].button("关闭");
  const contextModule=await build({entryPoints:[fileURLToPath(new URL("../../src/ui/task-context.ts",import.meta.url))],
    bundle:true,format:"iife",globalName:"handoff",write:false});
  Object.assign(realm,{crypto,TextEncoder});
  runInNewContext(contextModule.outputFiles[0].text,realm);
  let received;
  await realm.handoff.showTaskContext("smoke",true,binding,invoke,(project,target,packet)=>{received={project,target,packet};});
  const dialog=body.children[0];
  assert.match(dialog.text,/原输入框/);
  const picker=dialog.all.find(el=>el.tag==="select");
  picker.value="new";picker.onchange();
  await dialog.button("查找工作流");
  await dialog.button("选用小论文写作");
  const selectOption=value=>dialog.all.find(el=>el.tag==="select" && el.children.some(c=>c.value===value));
  const selectValue=value=>{
    const select=selectOption(value);
    assert.ok(select,value);
    select.value=value;
    return select.onchange();
  };
  assert.equal(selectOption("writing").value,"writing");
  assert.equal(selectOption("writing").disabled,true);
  assert.match(dialog.text,/选题与定位 · 聚焦核心贡献/);
  selectValue("论证与验证");
  selectValue("paper/figures");
  assert.match(dialog.text,/组织关键图表/);
  assert.equal(received,undefined);
  dialog.all.find(el=>el.tag==="textarea").value="受控复核";
  dialog.all.filter(el=>el.type==="checkbox")[2].checked=true;
  await dialog.button("保存任务");
  assert.match(dialog.text,/任务已保存/);
  assert.equal(selectOption("paper/figures").value,"paper/figures");
  const draft=()=>dialog.all.filter(el=>el.tag==="textarea").at(-1);
  assert.doesNotMatch(draft().value,/图表/);
  selectValue("codex");
  await dialog.button("预览本轮内容");
  assert.match(dialog.text,/确认新建只读执行/);
  draft().value="保留自己写的草稿";
  realm.window.confirm=()=>false;
  await dialog.button("填入本阶段要求");
  assert.equal(draft().value,"保留自己写的草稿");
  realm.window.confirm=()=>true;
  await dialog.button("填入本阶段要求");
  assert.match(draft().value,/关键图表或公式/);
  assert.doesNotMatch(dialog.text,/确认新建只读执行/);
  await dialog.button("预览本轮内容");
  assert.match(dialog.text,/关键图表或公式/);
  assert.equal(received,undefined);
  selectValue("成稿与精修");
  await dialog.button("保存任务");
  assert.doesNotMatch(draft().value,/关键图表或公式/);
  selectValue("论证与验证");
  selectValue("paper/figures");
  await dialog.button("保存任务");
  assert.match(draft().value,/关键图表或公式/);
  await dialog.button("解除工作流");
  await dialog.button("保存任务");
  assert.doesNotMatch(dialog.text,/填入本阶段要求/);
  assert.doesNotMatch(draft().value,/关键图表或公式/);
  const destination=dialog.all.find(el=>el.tag==="select" && el.children.some(c=>c.value==="codex"));
  destination.value="codex";destination.onchange();
  const question=dialog.all.filter(el=>el.tag==="textarea").at(-1);
  const sending=dialog.all.find(el=>el.tag==="details" && el.text.includes("推荐 Skill 与资料"));
  question.value="核对论文页码";
  await dialog.button("推荐 Skill 与资料");
  assert.match(dialog.text,/命中「论文」/);
  question.value="仅审查代码";
  sending.oninput({target:question});
  assert.doesNotMatch(dialog.text,/命中「论文」/);
  await dialog.button("推荐 Skill 与资料");
  await dialog.button("预览本轮内容");
  assert.match(dialog.text,/code-review/);
  const pick=dialog.all.filter(el=>el.type==="checkbox").at(-1);
  pick.checked=false;
  sending.oninput({target:pick});
  assert.doesNotMatch(dialog.text,/确认新建只读执行/);
  await dialog.button("预览本轮内容");
  assert.doesNotMatch(dialog.text,/code-review/);
  assert.match(dialog.text,/目标　受控复核/);
  assert.equal(received,undefined);
  await dialog.button("确认新建只读执行");
  assert.equal(received.target,"codex");
  assert.equal(received.project,"smoke");
  assert.match(received.packet.ticket,/^turn-/);
  assert.doesNotMatch(received.packet.prompt,/文献核对|code-review/);
  assert.equal(flow.calls(),0);
  const target={request_id:"turn-"+crypto.randomUUID(),dispatch_key:"exec-"+crypto.randomUUID()};
  await f.service.reserveWebTarget("smoke",{...target,mode:"new",long_task:null,reasoning_effort:"medium"});
  const {work_order_id:id}=await a.ok("propose_change",{...target,...proposal,acceptance_criteria:["zero","negative input"],
    criterion_checks:[["unit"],[]]});
  const apply=next=>{snap=next;};
  const refresh=async()=>{
    snap=await flow.app.snapshot();
    realm.ui.renderChangeOrder(host,snap.workOrders.find(o=>o.id===id),snap,invoke,apply);
  };
  const wait=async text=>{
    for (let i=0;i<100 && !host.text.includes(text);i++) await delay(20);
    assert.ok(host.text.includes(text),host.text);
  };
  await refresh();
  await wait("限时");
  assert.match(host.text,/medium/);
  assert.equal(host.querySelector(".harness-timing").all.find(el=>el.tag==="select").value,"default");
  await host.button("批准并派发一次");
  assert.match(host.text,/勾选/);
  assert.equal(flow.calls(),0);
  host.querySelector(".harness-check").all.find(el=>el.type==="checkbox").checked=true;
  await host.button("批准并派发一次");
  const job=await flow.finish(id);
  assert.equal(job.longTask,undefined);
  await refresh();
  await wait("待人工复核");
  assert.match(host.text,/zero input/);
  assert.ok(host.text.includes(job.verificationId));
  assert.match(host.text,/src\/double\.mjs#double/);
  const notes=host.all.filter(el=>el.tag==="textarea");
  assert.equal(notes.length,2);
  notes[0].value="negative input checked";
  notes[1].value="accepted";
  await refresh();
  assert.equal(host.all.filter(el=>el.tag==="textarea")[0].value,notes[0].value);
  await host.button("确认验收");
  await refresh();
  await wait(notes[0].value);
  assert.match(host.text,/已验收/);
  assert.equal(flow.calls(),1);
});

test("distinct desktop-bound read-only conversations can coexist without weakening retry or legacy guards",async t=>{
  const f=await setup(t),a=await f.connect("alice");
  const flow=await execution(t,f);
  const identifiers=()=>({request_id:"turn-"+crypto.randomUUID(),dispatch_key:"exec-"+crypto.randomUUID()});
  const reserve=async letter=>{
    const key=identifiers();
    const args={project_id:"smoke",codex_target:{...key,mode:"new",chat_key:letter.repeat(64)}};
    await assert.rejects(createAppService({...flow.deps,desktop:false}).invokeAppTool("app_project_relay",args),/本机/);
    await flow.app.invokeAppTool("app_project_relay",args);
    return key;
  };
  const [one,two,repeat]=await Promise.all([reserve("a"),reserve("b"),reserve("a")]);
  const input=key=>({project_id:"smoke",goal:"read file",...key});
  const first=await a.ok("submit_task",input(one));
  const second=await a.ok("submit_task",input(two));
  assert.notEqual(first.job_id,second.job_id);
  assert.equal((await a.ok("submit_task",input(two))).job_id,second.job_id);
  await a.no("submit_task",input(repeat));
  await a.no("submit_task",input(identifiers()));
  await a.no("submit_task",{...input(identifiers()),chat_key:"c".repeat(64)});
  assert.equal((await f.service.readJobs()).length,2);
});

test("a desktop reservation can bind a change proposal or one read-only task, never both",async t=>{
  const f=await setup(t);
  const {service,connect,dir,principal}=f;
  const flow=await execution(t,f);
  const a=await connect("alice");
  const identifiers={request_id:"turn-"+crypto.randomUUID(),dispatch_key:"exec-"+crypto.randomUUID()};
  const turn={project:"smoke",dispatchKey:identifiers.dispatch_key,request_id:identifiers.request_id,status:"completed"};
  const receipt=async()=>(await readWebDispatchReceipts(dir,[turn])).get(turn.request_id);
  await service.reserveWebTarget("smoke",{...identifiers,mode:"new"});
  const original=await a.ok("propose_change",{...proposal,...identifiers});
  assert.equal((await receipt()).status,"awaiting_approval");
  assert.equal((await receipt()).work_order_id,original.work_order_id);
  await a.no("propose_change",{...proposal,...identifiers,proposal_id:"new-key"},/绑定/);
  await assert.rejects(service.submitTask({...identifiers,principal,callerId:"alice",source:"gemini-web",
    project_id:"smoke",goal:"different execution"}),/绑定/);
  await flow.approve(original.work_order_id);
  const job=await flow.finish(original.work_order_id);
  assert.equal((await receipt()).job_id,job.jobId);
  assert.equal((await receipt()).pending_review,true);
  assert.equal((await a.call("get_task_result",{job_id:job.jobId})).structuredContent.completed,true);
  assert.ok((await receipt()).result_read_at);
  assert.equal(flow.calls(),1);
  assert.equal((await flow.engine.steer(job.jobId,"replace previously approved instructions")).steered,false);
  await assert.rejects(service.submitTask({source:"agy",callerId:"local",project_id:"smoke",goal:"take over",
    resumeSessionId:job.threadId}),/接管/);
});

test("approved Web change, failing independent evidence, bounded same-thread rework, acceptance and stale check",async t=>{
  const fixture=await setup(t,{saveFailures:true});
  const {root,connect,service}=fixture;
  const a=await connect("alice");
  const flow=await execution(t,fixture,async(job,n)=>{
    if (n===2) {
      assert.equal(job.resumedFromLocalThreadId,"thr-smoke-verified");
      await fs.writeFile(path.join(root,"src/double.mjs"),"export const double = value => value * 2\n");
    }
  });
  const submit=()=>a.ok("propose_change",proposal);
  const [initial,retry]=await Promise.all([submit(),submit()]);
  assert.equal(initial.work_order_id,retry.work_order_id);
  assert.equal(initial.status,"draft");
  const id=initial.work_order_id;
  assert.equal(flow.calls(),0);
  assert.equal((await service.store.jobs()).length,0);
  await a.no("propose_change",{...proposal,goal:"a different task"},/不同内容/);
  await a.no("propose_change",{...proposal,proposal_id:"scope",scope_files:["test/edge.mjs"]},/范围/);
  await a.no("propose_change",{...proposal,proposal_id:"unknown",check_ids:["unapproved"]},/授权/);
  await assert.rejects(flow.workOrders.claimDraft(id),/本机/);
  await assert.rejects(flow.app.invokeAppTool("app_approve_work_order",{work_order_id:id}),/核对/);
  await assert.rejects(createAppService({...flow.deps,desktop:false}).invokeAppTool("app_approve_work_order",{work_order_id:id}),/本机/);
  await flow.approve(id);
  const first=await flow.finish(id);
  assert.equal(first.status,"completed",first.error);
  assert.equal(first.verificationStatus,"failed",first.humanActionReason);
  assert.equal((await a.ok("propose_change",{proposal_id:proposal.proposal_id})).job_id,first.jobId);
  await flow.approve(id);
  assert.equal(flow.calls(),1);
  const receipt=await a.call("get_task_result",{job_id:first.jobId});
  assert.ok(!receipt.isError,receipt.content[0].text);
  assert.equal(receipt.structuredContent.work_order_id,id);
  assert.equal(receipt.structuredContent.completed,true);
  assert.equal(receipt.structuredContent.verification_status,"failed");
  assert.equal(receipt.structuredContent.exit_code,first.exitCode ?? null);
  const failed=await a.ok("get_task_evidence",{job_id:first.jobId,round:0});
  assert.equal(failed.can_accept,false);
  assert.equal(failed.checks[0].cases.failed,1);
  assert.equal(failed.checks[0].log,undefined);
  assert.equal(failed.category,"code");
  const {adminAction}=await import("../../src/backend/harness-admin.mjs");
  const local=a=>adminAction(service,"smoke",a);
  const note=(await local({op:"memory"})).records.find(n=>n.kind==="failure");
  assert.equal(note.privateOnly,true);
  const review=()=>local({op:"failure_review",id:note.id,expected:note.revision});
  const exact=await review();
  assert.equal(exact.status,"same",JSON.stringify(exact));
  assert.deepEqual(exact.checks,["unit"]);
  assert.equal(exact.evidence,failed.evidence_id);
  assert.equal(flow.calls(),1);
  const manual=await local({op:"save",item:{kind:"failure",title:"summary",source:note.source,body:"old report"}});
  assert.equal((await local({op:"failure_review",id:manual.id,expected:manual.revision})).status,"unknown");
  await assert.rejects(local({op:"failure_review",id:note.id,expected:999}),/变化/);
  await assert.rejects(flow.decide(id,failed.evidence_id),/未通过/);
  await assert.rejects(flow.engine.whip({job_id:first.jobId,prompt:"bypass"}),/返工/);
  const other=await connect("bob");
  assert.equal((await other.call("get_task_status",{job_id:first.jobId})).isError,true);
  const rework={...proposal,proposal_id:"rework",parent_job_id:first.jobId,evidence_id:failed.evidence_id};
  await a.no("propose_change",rework,/假设/);
  const next=await a.ok("propose_change",{...rework,hypothesis:"addition is wrong for zero, multiply by two"});
  assert.equal(next.depth,1);
  assert.equal(flow.calls(),1);
  await flow.approve(next.work_order_id);
  const fixed=await flow.finish(next.work_order_id);
  assert.equal(flow.calls(),2);
  assert.equal(fixed.status,"completed",fixed.error);
  assert.equal(fixed.verificationStatus,"passed",fixed.humanActionReason);
  const old=await a.ok("get_task_evidence",{job_id:first.jobId});
  assert.equal(old.status,"stale");
  const changed=await review();
  assert.equal(changed.status,"changed");
  assert.ok(changed.differences.includes("工作区内容已变化"));
  assert.equal(flow.calls(),2);
  const good=await a.ok("get_task_evidence",{job_id:fixed.jobId,include_diff:true,include_log:true});
  assert.ok(good.can_accept,JSON.stringify(good));
  assert.deepEqual(good.changed_files,proposal.scope_files);
  assert.match(good.diff.files[0].added,/value \* 2/);
  await assert.rejects(flow.decide(next.work_order_id,failed.evidence_id),/未通过/);
  const check={job_id:fixed.jobId,request_id:"once",check_ids:["unit"]};
  await a.no("run_verification",{...check,command:"never"});
  await a.no("run_verification",{...check,check_ids:["unknown"]},/未获准/);
  const verification=await a.ok("run_verification",check);
  const duplicate=await a.ok("run_verification",check);
  assert.equal(verification.evidence_id,duplicate.evidence_id);
  let latest;
  for (let i=0;i<80;i++){
    latest=await a.ok("get_task_evidence",{job_id:fixed.jobId});
    if(latest.status!=="running") break;
    await delay(50);
  }
  assert.equal(latest.status,"passed");
  for (const method of ["get_task_status","get_task_result"]) {
    const snapshot=await a.ok(method,{job_id:fixed.jobId});
    assert.equal(snapshot.verification_id,latest.evidence_id);
    assert.equal(snapshot.verification_status,"passed");
    assert.equal(snapshot.verification_finished_at,latest.finished_at);
    assert.match(snapshot.verification_note,/get_task_evidence/);
  }
  await flow.decide(next.work_order_id,latest.evidence_id);
  assert.equal((await flow.workOrders.get(next.work_order_id)).status,"approved");
  assert.equal((await readLedger(fixture.ctx)).verifications,3);
  assert.equal(flow.calls(),2);
});

test("controller switch, revoked credentials, modified check inputs and missing manual decisions fail closed",async t=>{
  const fixture=await setup(t);
  const {root,connect,service,authStore}=fixture;
  const a=await connect("alice");
  const flow=await execution(t,fixture,()=>fs.writeFile(path.join(root,"src/double.mjs"),"export const double=x=>2*x\n"));
  const {work_order_id:id}=await a.ok("propose_change",{...proposal,manual_checks:["independently reviewed behavior"]});
  await service.store.updateSettings({activeController:"agy"});
  await assert.rejects(flow.approve(id),/主控/);
  await service.store.updateSettings({activeController:"gemini"});
  await flow.approve(id);
  const job=await flow.finish(id);
  assert.equal(job.verificationStatus,"pending_manual",job.error || job.humanActionReason);
  await assert.rejects(flow.decide(id,job.verificationId),/人工/);
  await flow.decide(id,job.verificationId,["reviewed"]);
  const b=await a.ok("propose_change",{...proposal,proposal_id:"b"});
  await fs.appendFile(path.join(root,"test/edge.mjs"),"\n// changed input\n");
  await assert.rejects(flow.approve(b.work_order_id),/变化/);
  const c=await a.ok("propose_change",{...proposal,proposal_id:"c"});
  await authStore.revokeToken(a.record.id);
  await assert.rejects(flow.approve(c.work_order_id),/失效/);
  assert.equal(flow.calls(),1);
});

import { compareExperiments,saveMemory,deleteMemory,searchMemory } from "../../src/backend/project-memory.mjs";
import { selectedSkills,skillNames } from "../../src/backend/harness-skills.mjs";

test("skill guidance is task specific, bounded, versioned and absent from ordinary chat",async t=>{
  assert.deepEqual(await selectedSkills("你好，今天怎么样？"),[]);
  assert.deepEqual((await selectedSkills("修复这个零输入 bug")).map(s=>s.id),["systematic-debugging"]);
  assert.deepEqual((await selectedSkills("请评审代码")).map(s=>s.id),["code-review"]);
  assert.deepEqual((await selectedSkills("核对论文中的误差上界")).map(s=>s.id),["literature-evidence"]);
  const list=await selectedSkills("请做 CUDA 性能对照实验并验收",["cuda-optimization"]);
  assert.equal(list.length,3);
  assert.equal(list[0].id,"cuda-optimization");
  for (const name of skillNames) {
    assert.match(name,/^[a-z0-9-]{1,64}$/);
    const content=await fs.readFile(new URL("../../skills/"+name+"/SKILL.md",import.meta.url),"utf8");
    const header=content.match(/^---\r?\nname: ([a-z-]+)\r?\ndescription: ([^:\n]+)\r?\n---\r?\n/);
    assert.equal(header?.[1],name);
    assert.ok(header[2].length<1024);
    assert.ok(!/TODO|FIXME/.test(content));
  }
  const {connect}=await setup(t);
  const a=await connect("alice");
  const r=await a.ok("get_project_context",{query:"复现问题后核对测试结果"});
  assert.deepEqual(r.skills.map(s=>s.id),["systematic-debugging","result-verification"]);
  assert.ok(r.skills.every(s=>s.guide.length<=750 && s.version.length===12));
});

test("project registry choices reach the local router and the authorized MCP after reopening settings",async t=>{
  const {adminAction,localContext}=await import("../../src/backend/harness-admin.mjs");
  const {service,connect}=await setup(t);
  const a=await connect("alice");
  const admin=command=>adminAction(service,"smoke",command);
  const before=await admin({op:"status"});
  const {enabled,callers,read,write,shareMemory,shareRelay}=before.policy;
  assert.ok(before.skillRegistry.some(s=>s.optIn && s.id==="paper-writing"));
  const query="润色 TiamiTwin 论文摘要";
  const ask=()=>a.ok("get_project_context",{query});
  assert.deepEqual((await ask()).skills.map(s=>s.id),["literature-evidence"]);
  const policy={enabled,callers,read,write,shareMemory:true,shareRelay,skills:["paper-writing"],disabledSkills:["literature-evidence"]};
  await admin({op:"policy",expected:before.policyVersion,policy});
  assert.deepEqual((await admin({op:"status"})).policy.disabledSkills,policy.disabledSkills);
  assert.deepEqual((await admin({op:"guidance",query})).map(s=>s.id),["paper-writing"]);
  const current=await localContext(service,"smoke");
  const input={kind:"decision",title:"TiamiTwin",body:"case A",source:"page 12",confirmed:true,files:["src/double.mjs"]};
  const visible=await saveMemory(current,input);
  await saveMemory(current,{...input,body:"private"},{privateOnly:true});
  await saveMemory(current,{...input,body:"other"},{owner:"bob"});
  const reply=await ask();
  assert.deepEqual(reply.skills.map(s=>s.id),["paper-writing"]);
  assert.deepEqual(reply.memory.map(n=>n.id),[visible.id]);
  assert.deepEqual((await service.readJobs()),[]);
});

test("only ended service jobs recover a missed budget settlement, even after repeated project inspection",async t=>{
  const {service,ctx,principal}=await setup(t);
  const {adminAction}=await import("../../src/backend/harness-admin.mjs");
  const {job}=await service.submitTask({principal,callerId:"alice",source:"gemini-web",project_id:"smoke",
    goal:"read",request_id:"missed",dispatch_key:"missed"});
  await startOperation(ctx,"job",job.jobId);
  const original=service.settleBudget;
  service.settleBudget=async()=>{throw Error("simulated crash before budget write");};
  await service.mutateJobs(rows=>Object.assign(rows[0],{status:"interrupted",finishedAt:new Date().toISOString(),
    childPid:process.pid,needsHumanAction:true,cancelRequested:true,cancelConfirmed:false}));
  service.settleBudget=original;
  const status=()=>adminAction(service,"smoke",{op:"status"});
  const before=await status();
  assert.equal(before.budget.unknownDurations,0);
  await assert.rejects(adminAction(service,"smoke",{op:"reset_budget",since:before.budget.since}),/未结束/);
  service.isExited=pid=>pid===process.pid;
  const after=await status();
  assert.equal(after.budget.unknownDurations,1);
  assert.equal(after.budget.unknownTokenJobs,1);
  assert.deepEqual((await status()).budget,after.budget);
  assert.equal((await service.readJobs()).length,1);
  assert.equal((await service.readJobs())[0].executionCount,0);
  await adminAction(service,"smoke",{op:"reset_budget",since:after.budget.since});
  assert.equal((await status()).budget.jobs,0);
});

test("desktop recovery leaves live children and other CLI jobs alone, then relinks without usage or replay",async t=>{
  const f=await setup(t);
  const {store}=f.service;
  const {spawnSync}=await import("node:child_process");
  const {readJSON,atomicJSON}=await import("../../src/backend/storage.mjs");
  const {adminAction}=await import("../../src/backend/harness-admin.mjs");
  const {loadEvidence}=await import("../../src/backend/harness-evidence.mjs");
  const dead=spawnSync(process.execPath,["-e",""],{windowsHide:true,stdio:"ignore"});
  assert.equal(dead.status,0);
  const flow=await execution(t,f);
  const client=await f.connect("alice");
  const {work_order_id:id}=await client.ok("propose_change",proposal);
  await flow.approve(id);
  const job=await flow.finish(id);
  const oldJob=structuredClone(job);
  const orders=await readJSON(flow.workOrders.file);
  const order=orders.orders.find(o=>o.id===id);
  delete order.jobId;
  order.status="dispatched";
  await atomicJSON(flow.workOrders.file,orders);
  const receipt=await loadEvidence(f.ctx,job);
  const checkPath=path.join(f.ctx.folder,"evidence",job.jobId+".w0",receipt.evidence_id+".json");
  await atomicJSON(checkPath,{...receipt,status:"running",finished_at:undefined,worker_pid:dead.pid});
  const budget=await readLedger(f.ctx);
  for (const op of Object.values(budget.operations)) {op.ownerPid=dead.pid;delete op.finishedAt;}
  await atomicJSON(path.join(f.ctx.folder,"budget.json"),{...budget,executionMs:0,unknownTokens:0});
  await store.mutateJobs(rows=>{
    const managed=rows.find(r=>r.jobId===job.jobId);
    Object.assign(managed,{status:"running",finishedAt:undefined,ownerPid:dead.pid,childPid:process.pid,tokenUsage:undefined});
    rows.push({...managed,jobId:"cli-test",changeRequest:undefined,workOrderId:undefined,childPid:undefined});
  });
  const lock=await f.service.workspaceLocks.acquire({workspaceDir:f.root,jobId:job.jobId,ownerPid:dead.pid,childPid:process.pid});
  await store.recoverInterrupted({managedOnly:true});
  const pending=(await store.jobs())[0];
  assert.equal(pending.status,"running");
  assert.equal(pending.cancelConfirmed,false);
  assert.ok(pending.needsHumanAction);
  assert.equal((await store.jobs())[1].needsHumanAction,undefined);
  const status=()=>adminAction(f.service,"smoke",{op:"status"});
  const before=await status();
  assert.equal(before.budget.unknownDurations,0);
  assert.equal((await loadEvidence(f.ctx,oldJob)).status,"running");
  await f.service.workspaceLocks.update(lock.lockId,{childPid:dead.pid});
  await store.mutateJobs(rows=>{rows[0].childPid=dead.pid;});
  await store.recoverInterrupted({managedOnly:true});
  const snap=await flow.app.snapshot();
  const linked=snap.workOrders.find(o=>o.id===id);
  assert.equal(linked.jobId,job.jobId);
  assert.equal(linked.status,"reviewing");
  assert.equal((await store.jobs())[1].status,"running");
  const after=await status();
  assert.equal(after.budget.unknownDurations,2);
  assert.equal(after.budget.unknownTokenJobs,1);
  assert.equal((await loadEvidence(f.ctx,oldJob)).status,"insufficient");
  assert.equal(flow.calls(),1);
});

test("proposal text cannot truncate approved conditions or consume a reservation on validation failure",async t=>{
  const f=await setup(t),client=await f.connect("alice");
  const ids={request_id:"turn-"+crypto.randomUUID(),dispatch_key:"exec-"+crypto.randomUUID()};
  await f.service.reserveWebTarget("smoke",{...ids,mode:"new"});
  const many=Array.from({length:24},()=>"a".repeat(600));
  await client.no("propose_change",{...proposal,...ids,constraints:many,acceptance_criteria:many,goal:"b".repeat(3000)},/不能截断/);
  const actual=await client.ok("propose_change",{...proposal,...ids});
  assert.equal(actual.status,"draft");
  const {composeDispatchedPrompt}=await import("../../src/backend/work-orders.mjs");
  const order=await new WorkOrderStore(f.dir).get(actual.work_order_id);
  const text=composeDispatchedPrompt({...order,prompt:"## Approved Work Order ("+actual.work_order_id+")"});
  assert.match(text,/Allowed Scope: src\/double.mjs/);
  assert.match(text,/zero remains zero/);
});

test("confirmed project memory, FTS Chinese retrieval, edit/delete and unavailable evidence stay isolated",async t=>{
  const f=await setup(t,{shareMemory:true});
  const a=await f.connect("alice");
  const input={kind:"decision",title:"power bound",body:"同一批已枚举路径，非相干功率求和。",source:"local derivation",files:["src/double.mjs"],confirmed:true};
  const saved=await saveMemory(f.ctx,input);
  const result=await a.ok("get_project_memory",{query:"已枚举路径"});
  assert.equal(result.records[0].validity,"current");
  assert.equal(result.records[0].confirmed,true);
  const context=await a.ok("get_project_context",{query:"功率"});
  assert.equal(context.memory[0].id,saved.id);
  await fs.appendFile(path.join(f.root,"src/double.mjs"),"\n// change");
  assert.equal((await a.ok("get_project_memory",{query:"power"})).records[0].validity,"stale");
  assert.deepEqual((await a.ok("get_project_context",{query:"功率"})).memory,[]);
  await assert.rejects(saveMemory(f.ctx,input,{id:saved.id,expected:99}),/变化/);
  const edit=await saveMemory(f.ctx,{...input,body:"新的决定",confirmed:false},{id:saved.id,expected:1});
  assert.equal(edit.revision,2);
  assert.equal((await searchMemory(f.ctx,{query:"新的决定"}))[0].usable,false);
  assert.equal((await searchMemory(f.ctx,{query:"已枚举路径"})).length,0);
  const second=await setup(t,{shareMemory:true});
  assert.deepEqual(await searchMemory(second.ctx,{query:"新的决定"}),[]);
  await deleteMemory(f.ctx,saved.id,2);
  assert.deepEqual(await searchMemory(f.ctx,{}),[]);
  await configureHarness(f.dir,"smoke",{shareMemory:false});
  await a.no("get_project_memory",{query:"power"});
});

test("experiment comparison requires matching units and conditions, preserves failures and version filters",async t=>{
  const {ctx,connect}=await setup(t,{shareMemory:true});
  const a=await connect("alice");
  const add=async (v,delta={})=>saveMemory(ctx,{kind:"experiment",title:"benchmark",body:"test",source:"lab",confirmed:true,
    experiment:{name:"timing",code_version:v,input_version:"base",environment:{device:"local"},parameters:{iterations:2},
      metrics:[{name:"runtime",value:v==="1"?100:85,unit:"ms"}],outcome:"passed",evidence:"trial-"+v,...delta}});
  const left=await add("1"),right=await add("2");
  const pair={left_id:left.id,right_id:right.id};
  const comparisonByReport=await a.ok("compare_experiments",pair);
  assert.equal(comparisonByReport.metrics[0].delta,-15);
  assert.deepEqual(comparisonByReport.validity,["unknown","unknown"]);
  assert.equal(comparisonByReport.comparison_basis,"recorded_conditions");
  assert.match(comparisonByReport.warning,/回查/);
  await assert.rejects(saveMemory(ctx,{kind:"experiment",title:"benchmark",body:"test",source:"lab",
    version:"wrong",experiment:left.experiment}),/代码版本/);
  assert.equal((await a.ok("get_experiment_history",{version:"1"})).runs[0].id,left.id);
  const different=await add("3",{metrics:[{name:"runtime",value:5,unit:"s"}]});
  const mismatch=await compareExperiments(ctx,{...pair,right_id:different.id});
  assert.equal(mismatch.metrics[0].mismatch,"unit");
  assert.equal(mismatch.metrics[0].delta,undefined);
  const fail=await add("4",{outcome:"timeout",environment:{device:"remote"}});
  const comparison=await a.ok("compare_experiments",{...pair,right_id:fail.id});
  assert.equal(comparison.comparable,false);
  assert.ok(comparison.differences.includes("environment.device"));
  assert.ok(comparison.differences.includes("incomplete_or_failed"));
  const linked=await saveMemory(ctx,{kind:"experiment",title:"linked",body:"test",source:"lab",confirmed:true,
    files:["src/double.mjs"],experiment:left.experiment});
  await fs.appendFile(path.join(ctx.root,"src","double.mjs"),"\n// changed\n");
  const stale=await a.ok("compare_experiments",{left_id:linked.id,right_id:right.id});
  assert.equal(stale.validity[0],"stale");
  assert.equal(stale.metrics[0].delta,undefined);
  assert.equal(stale.comparable,false);
  await a.no("compare_experiments",{...pair,right_id:"not-in-project"});
});

test("each acceptance criterion needs mapped checks or human evidence, and only the desktop sees full notes",async t=>{
  const f=await setup(t);
  const a=await f.connect("alice");
  const flow=await execution(t,f,()=>fs.writeFile(path.join(f.root,"src/double.mjs"),"export const double=x=>x*2\n"));
  const criteria=["zero","negative examples were reviewed"];
  const draft={...proposal,acceptance_criteria:criteria};
  await a.no("propose_change",{...draft,criterion_checks:[["unit"]]},/逐项/);
  await a.no("propose_change",{...draft,criterion_checks:[["unit"],["other"]]},/逐项/);
  const implicit=await a.ok("propose_change",{...draft,proposal_id:"implicit"});
  assert.deepEqual(implicit.manual_checks,criteria);
  const {work_order_id:id}=await a.ok("propose_change",{...draft,criterion_checks:[["unit"],[]]});
  await flow.approve(id);
  const job=await flow.finish(id);
  const read=()=>a.ok("get_task_evidence",{job_id:job.jobId});
  const row=await read();
  assert.equal(row.status,"pending_manual");
  assert.deepEqual(row.assessment.map(i=>[i.status,i.source]),[["passed","bridge"],["pending_manual","human"]]);
  assert.ok(row.checks[0].case_results.some(c=>c.status==="passed" && c.name==="zero input"));
  await assert.rejects(flow.decide(id,row.evidence_id,["  "]),/复核/);
  const update=flow.workOrders.update;
  flow.workOrders.update=async()=>{throw Error("simulated save failure");};
  await assert.rejects(flow.decide(id,row.evidence_id,["uncommitted"]),/simulated save failure/);
  flow.workOrders.update=update;
  const pending=await read();
  assert.equal(pending.status,"pending_manual");
  assert.equal(pending.assessment[1].status,"pending_manual");
  assert.ok(!JSON.stringify(pending).includes("uncommitted"));
  assert.equal((await a.ok("get_task_status",{job_id:job.jobId})).verification_status,"pending_manual");
  const sensitive="notes on "+f.root+" password=demo123456";
  await flow.decide(id,row.evidence_id,[sensitive]);
  const accepted=await read();
  assert.equal(accepted.status,"passed");
  assert.equal((await a.ok("get_task_result",{job_id:job.jobId})).verification_status,"passed");
  assert.equal(accepted.assessment[1].status,"passed");
  assert.doesNotMatch(accepted.review.results[0].note,/demo123456|bridge-harness-/);
  const {adminAction}=await import("../../src/backend/harness-admin.mjs");
  const local=await adminAction(f.service,"smoke",{op:"evidence",job:job.jobId,caller:"alice",round:0});
  assert.equal(local.review.results[0].note,sensitive);
  await a.no("run_verification",{job_id:job.jobId,request_id:"too-late",check_ids:["unit"]},/复验/);
  await configureHarness(f.dir,"smoke",{write:[],read:["test"]});
  await a.no("get_task_evidence",{job_id:job.jobId},/access denied|授权/);
});

test("concurrent rework proposals share one parent and the next identical failure must stop",async t=>{
  const f=await setup(t);
  const a=await f.connect("alice");
  const flow=await execution(t,f);
  const original=await a.ok("propose_change",proposal);
  await flow.approve(original.work_order_id);
  const first=await flow.finish(original.work_order_id);
  const repeat={...proposal,proposal_id:"one",parent_job_id:first.jobId,evidence_id:first.verificationId,hypothesis:"test boundary case"};
  const left=await a.ok("propose_change",repeat);
  const right=await a.ok("propose_change",{...repeat,proposal_id:"two",hypothesis:"inspect input path"});
  await flow.approve(left.work_order_id);
  const second=await flow.finish(left.work_order_id);
  assert.equal(second.verificationStatus,"failed");
  await assert.rejects(flow.approve(right.work_order_id),/已派发返工/);
  const again={...repeat,parent_job_id:second.jobId,evidence_id:second.verificationId,proposal_id:"three"};
  await a.no("propose_change",{...again,hypothesis:"Test Boundary CASE."},/新的假设/);
  await a.no("propose_change",{...again,hypothesis:"consider runtime types"},/上限/);
  assert.equal(flow.calls(),2);
  assert.equal((await readLedger(f.ctx)).reworks,1);
});

test("out-of-scope change suspends verification, including retries, without publishing the path or contents",async t=>{
  const f=await setup(t),a=await f.connect("alice");
  const flow=await execution(t,f,()=>fs.writeFile(path.join(f.root,"external.txt"),"outside draft"));
  const {work_order_id:id}=await a.ok("propose_change",proposal);
  await flow.approve(id);
  const job=await flow.finish(id);
  const row=await a.ok("get_task_evidence",{job_id:job.jobId,include_diff:true,include_log:true});
  assert.equal(row.outside_scope,1);
  assert.equal(row.category,"permission");
  assert.deepEqual(row.checks,[]);
  assert.doesNotMatch(JSON.stringify(row),/external\.txt|outside draft/);
  await a.no("run_verification",{job_id:job.jobId,request_id:"verify",check_ids:["unit"]},/复验/);
  await assert.rejects(flow.decide(id,row.evidence_id),/未通过/);
});

test("a failed ownership update, cancellation or timeout can never certify a passing check",async t=>{
  const f=await setup(t);
  const check=f.policy.checks[0];
  await fs.writeFile(path.join(f.root,"src/double.mjs"),"export const double=x=>x*2");
  const lost=await runCheck(f.ctx,check,{onSpawn:async()=>{await delay(250);throw Error("lock unavailable");}});
  assert.equal(lost.status,"insufficient",lost.log);
  const wait={...check,format:"marker",marker:"OK",args:["-e","console.log('OK');setTimeout(()=>{},60000)"]};
  const ac=new AbortController();
  const stopped=await runCheck(f.ctx,wait,{signal:ac.signal,onSpawn:()=>ac.abort()});
  assert.equal(stopped.status,"insufficient",stopped.log);
  assert.equal(stopped.signal,"cancelled");
  const timedOut=await runCheck(f.ctx,{...wait,timeoutSeconds:1});
  assert.equal(timedOut.status,"insufficient",timedOut.log);
  assert.equal(timedOut.timed_out,true);
  assert.equal(timedOut.category,"environment");
});

test("the history cap and bulk cleanup retain a completed job until its approval is final",async t=>{
  const f=await setup(t);
  const {LIMITS}=await import("../../src/shared/schemas.mjs");
  const {removableHistory}=await import("../../src/backend/work-orders.mjs");
  const a=await f.connect("alice");
  const flow=await execution(t,f,()=>fs.writeFile(path.join(f.root,"src/double.mjs"),"export const double=x=>x*2\n"));
  const {store}=f.service;
  const {work_order_id:id}=await a.ok("propose_change",proposal);
  await flow.approve(id);
  const job=await flow.finish(id);
  assert.equal(job.verificationStatus,"passed");
  assert.equal((await removableHistory([job],{list:async()=>{throw Error("unavailable");}})).size,0);
  const {workOrderId,changeRequest,verificationStatus,verificationId,threadId,...plain}=job;
  await store.mutateJobs(jobs=>{
    for(let i=0;i<LIMITS.maxHistoryJobs;i++) jobs.unshift({...plain,jobId:"earlier-"+i});
  });
  const next=await a.ok("propose_change",{...proposal,proposal_id:"next"});
  await flow.approve(next.work_order_id);
  await flow.finish(next.work_order_id);
  const history=await store.jobs();
  assert.equal(history.length,LIMITS.maxHistoryJobs+1);
  assert.ok(history.some(j=>j.jobId===job.jobId));
  await assert.rejects(flow.app.invokeAppTool("app_delete_job",{job_id:job.jobId}),/验收或关闭/);
  await assert.rejects(flow.app.invokeAppTool("app_delete_work_order",{work_order_id:id}),/验收或关闭/);
  const cli=createAppService({...flow.deps,desktop:false});
  await cli.invokeAppTool("app_clear_history",{scope:"all"});
  assert.equal((await store.jobs()).length,2);
  await flow.app.invokeAppTool("app_clear_history",{scope:"all"});
  assert.equal((await store.jobs()).length,2);
  const row=await a.ok("get_task_evidence",{job_id:job.jobId});
  assert.equal(row.status,"passed");
  await flow.decide(id,row.evidence_id);
  await cli.invokeAppTool("app_clear_history",{scope:"all"});
  assert.equal((await store.jobs()).length,2);
  await flow.app.invokeAppTool("app_clear_history",{scope:"all"});
  assert.equal((await store.jobs()).length,1);
  assert.equal((await store.jobs())[0].workOrderId,next.work_order_id);
});

test("re-registering a project never hands a previous chat, selection or service receipt to its replacement",async t=>{
  const f=await setup(t,{shareRelay:true});
  const {ProjectRelay}=await import("../../src/backend/project-relay.mjs");
  const {service,principal,root,ctx}=f;
  const relay=new ProjectRelay(service.store,service.projects);
  const a=await f.connect("alice");
  const target={mode:"new",request_id:"turn-old",dispatch_key:"job-old"};
  const input={project_id:"smoke",callerId:"alice",source:"gemini-web",goal:"read",principal};
  await service.reserveWebTarget("smoke",target);
  const {job}=await service.submitTask({...input,request_id:"original",dispatch_key:"original"});
  const {job:agy}=await service.submitTask({source:"agy",cwd:root,goal:"check other entry"});
  assert.equal((await service.getTaskStatusForRemote(agy.jobId,principal)).project_id,"smoke");
  await relay.save("smoke",{goal:"old experiment",decisions:"original",next:"read",revision:0});
  const card=await relay.capture("smoke","gemini");
  assert.equal(card.jobIds.length,2);
  await service.store.updateSettings({projectRelay:card,activeController:"gemini"});
  assert.equal((await a.ok("get_project_context")).handoff.goal,"old experiment");
  await service.projects.remove("smoke");
  await assert.rejects(service.getTaskStatusForRemote(agy.jobId,principal),/access denied/);
  await f.register();
  await configureHarness(f.dir,"smoke",ctx.policy);
  assert.notEqual((await service.projects.get("smoke")).registrationId,ctx.project.registrationId);
  const current=await relay.read("smoke","gemini");
  assert.equal(current.goal,"");
  assert.deepEqual(current.jobs,[]);
  assert.equal((await a.ok("get_project_context")).handoff,undefined);
  await assert.rejects(relay.prepare(await service.store.settings(),"smoke","gemini"),/重新登记/);
  await assert.rejects(service.submitTask({...input,...target}),/不一致|其他/);
  await assert.rejects(service.submitTask({...input,request_id:"original",dispatch_key:"original"}),/caller/);
  for(const id of [job.jobId,agy.jobId]) {
    await assert.rejects(service.getTaskResultForRemote(id,principal),/access denied/);
  }
  const flow=await execution(t,f);
  assert.equal((await flow.app.snapshot()).settings.projectRelay,null);
  assert.equal((await flow.app.invokeAppTool("app_project_relay",{project_id:"smoke"})).handoffText,undefined);
  assert.equal((await service.readJobs()).length,2);
  assert.equal(flow.calls(),0);
});

test("linked plan decisions recover only the original accepted evidence and keep cancelled dependencies blocked",async t=>{
  const f=await setup(t,{callers:["alice","bob"]});
  const {adminAction}=await import("../../src/backend/harness-admin.mjs");
  const {readJSON,atomicJSON}=await import("../../src/backend/storage.mjs");
  const flow=await execution(t,f,()=>fs.writeFile(path.join(f.root,"src/double.mjs"),"export const double=x=>x*2"));
  const a=await f.connect("alice"),b=await f.connect("bob");
  const spec={goal:"fix zero",scope_files:proposal.scope_files,completion:["zero remains zero"]};
  const plan={id:"edges",goal:"verify boundaries",steps:[
    {...spec,id:"a",completion:[...spec.completion,"review negative values"]},
    {...spec,id:"b",depends_on:["a"]},{...spec,id:"c",depends_on:["b"]}]};
  const status=()=>adminAction(f.service,"smoke",{op:"status"});
  const context=async c=>(await c.ok("get_project_context",{plan_id:plan.id})).plans[0].steps;
  const change=step_id=>({...proposal,plan_id:plan.id,step_id,proposal_id:"fix-"+step_id});
  await a.ok("propose_plan",{plan});
  await b.ok("propose_plan",{plan});
  await a.no("propose_change",change("b"),/就绪/);
  const first=await a.ok("propose_change",change("a"));
  assert.deepEqual(first.manual_checks,["review negative values"]);
  assert.deepEqual(first.criterion_checks,[["unit"],[]]);
  const id=first.work_order_id;
  assert.deepEqual((await flow.workOrders.get(id)).verification,plan.steps[0].completion);
  await flow.approve(id);
  const original=await flow.finish(id);
  const receipt=await a.ok("get_task_evidence",{job_id:original.jobId});
  assert.equal(receipt.status,"pending_manual");
  await assert.rejects(flow.decide(id,receipt.evidence_id),/人工/);
  const before=await readLedger(f.ctx);
  const ledger=path.join(f.ctx.folder,"budget.json");
  const file=path.join(f.ctx.folder,"evidence",original.jobId+".w0",receipt.evidence_id+".json");
  const raw=await readJSON(file);
  await flow.app.invokeAppTool("app_update_work_order",{work_order_id:id,status:"approved",evidence_id:receipt.evidence_id,
    manual_reviews:["negative input checked"],decisionNote:"checks passed in "+f.root});
  const accepted=await readJSON(file);
  // Reproduce an exit after committing a decision, before updating the plan.
  await atomicJSON(ledger,before);
  await atomicJSON(file,raw);
  await status();
  assert.equal((await context(a))[1].ready,false,"an approval without a review record is insufficient");
  await atomicJSON(file,{...raw,reviewCandidate:accepted.review});
  await flow.app.snapshot();
  assert.equal((await context(a))[1].ready,false,"polling cannot advance a plan");
  const after=await status();
  assert.equal(after.plans.find(p=>p.owner==="alice").steps[0].status,"accepted");
  assert.equal((await context(b))[0].status,"pending");
  const ready=await context(a);
  assert.equal(ready[1].ready,true);
  assert.equal(ready[0].note.includes(f.root),false);
  assert.equal((await a.ok("propose_plan",{plan})).steps[0].note.includes(f.root),false);
  assert.equal((await status()).budget.verifications,1);
  const second=(await a.ok("propose_change",change("b"))).work_order_id;
  const alternative=(await a.ok("propose_change",{...change("b"),proposal_id:"alternative"})).work_order_id;
  await flow.approve(second);
  await flow.finish(second);
  const cancel=work_order_id=>flow.app.invokeAppTool("app_update_work_order",{work_order_id,status:"cancelled"});
  await cancel(alternative);
  assert.equal((await context(a))[1].status,"reviewing","rejecting a draft must not cancel an active plan step");
  const reviewing=await readLedger(f.ctx);
  await cancel(second);
  assert.equal((await context(a))[1].status,"cancelled");
  await atomicJSON(ledger,reviewing);
  await status();
  const closed=await context(a);
  assert.equal(closed[1].status,"cancelled");
  assert.deepEqual(closed[2].blockers,["b"]);
  await a.no("propose_change",change("c"),/就绪/);
  await updateStep(f.ctx,{planId:plan.id,stepId:"b",orderId:second,decision:"reviewing"});
  assert.equal((await context(a))[1].status,"cancelled","a late verification cannot reopen a closed step");
  assert.equal(flow.calls(),2);
});

test("entry evidence binds a stale open picker failure to the same repaired requirement",async t=>{
  const entry={path:"src/picker.mjs",operation:"refresh",scenario:"AGY list changes while open",
    caseName:"mounted menu",expectedFailure:"stale open model selector"};
  const check={id:"catalog",label:"Selector",executable:process.execPath,args:["--test","test/picker.mjs"],
    format:"node-test",remote:true,inputs:["test/picker.mjs"],entry};
  const f=await setup(t,{checks:[check]});
  const a=await f.connect("alice");
  const src=path.join(f.root,entry.path),input=path.join(f.root,check.inputs[0]);
  await fs.writeFile(src,"export const refresh=(menu,rows)=>menu");
  await fs.writeFile(input,`import {test} from "node:test";import assert from "node:assert/strict";
    import {refresh} from "../src/picker.mjs";
    test("mounted menu",t=>{
      const catalog=["Neon","Helium"], shown=refresh(["Neon"],catalog);
      t.diagnostic("bridge-entry src/picker.mjs#refresh");
      assert.ok(shown.includes(catalog[1]),"stale open model selector");
    });`);
  const flow=await execution(t,f,(_,n)=>n===2 && fs.writeFile(src,"export const refresh=(menu,rows)=>[...rows]"));
  const request={proposal_id:"picker",goal:"Refresh AGY",scope_files:[entry.path],check_ids:["catalog"],
    acceptance_criteria:["Helium appears"],requirement_keys:["open-picker"]};
  await a.no("propose_change",{...request,task_id:"unbound",handoff_id:"unknown"});
  const draft=await a.ok("propose_change",request);
  assert.equal(draft.requirements[0].entries[0].operation,"refresh");
  await flow.approve(draft.work_order_id);
  const first=await flow.finish(draft.work_order_id);
  const red=await a.ok("get_task_evidence",{job_id:first.jobId});
  assert.equal(red.status,"failed");
  const req=red.assessment[0];
  assert.equal(req.expected,"Helium appears");
  assert.equal(req.requirement_id,draft.requirements[0].requirement_id);
  assert.equal(req.task_id,null);
  assert.deepEqual(red.checks[0].requirement_ids,[req.requirement_id]);
  assert.equal(red.checks[0].observation,"expected_failure");
  const repair={...request,proposal_id:"picker-rework",parent_job_id:first.jobId,evidence_id:red.evidence_id,
    hypothesis:"replace the mounted options"};
  const changed=await a.ok("propose_change",{...repair,proposal_id:"new-goal",acceptance_criteria:["Different"]});
  assert.equal(changed.requirements[0].requirement_id,req.requirement_id);
  assert.notEqual(changed.requirements[0].revision_id,req.revision_id);
  const next=await a.ok("propose_change",repair);
  await flow.approve(next.work_order_id);
  const job=await flow.finish(next.work_order_id);
  const read=()=>a.ok("get_task_evidence",{job_id:job.jobId});
  const green=await read();
  assert.equal(green.status,"passed",JSON.stringify(green));
  assert.equal(green.assessment[0].revision_id,req.revision_id);
  assert.equal(green.checks[0].observation,"verified");
  assert.equal(green.checks[0].before.evidence_id,red.evidence_id);
  assert.equal(green.checks[0].before.version,red.version);
  assert.equal(green.checks[0].before.job_id,first.jobId);
  assert.equal(green.assessment[0].evidence_id,green.evidence_id);
  assert.equal((await a.ok("get_task_evidence",{job_id:first.jobId})).status,"stale");
  await fs.appendFile(input,"\n// new verification input");
  assert.equal((await read()).status,"stale");
  await assert.rejects(flow.decide(next.work_order_id,green.evidence_id),/过期/);
});

test("a helper suite alone requires manual entry evidence",async t=>{
  const f=await setup(t,{checks:[zeroCheck]});
  const a=await f.connect("alice");
  const flow=await execution(t,f,()=>fs.writeFile(path.join(f.root,"src/double.mjs"),"export const double=x=>x*2"));
  const draft=await a.ok("propose_change",proposal);
  await flow.approve(draft.work_order_id);
  const job=await flow.finish(draft.work_order_id);
  const result=await a.ok("get_task_evidence",{job_id:job.jobId});
  assert.equal(result.checks[0].status,"passed");
  assert.equal(result.status,"pending_manual");
  assert.equal(result.can_accept,false);
  assert.deepEqual(result.assessment[0].entries,[]);
  assert.equal(result.assessment[0].status,"pending_manual");
  await assert.rejects(flow.decide(draft.work_order_id,result.evidence_id),/人工/);
});

test("entry evidence rejects missing observations, skips, ambiguous cases and unrelated failures",()=>{
  const check={id:"picker",format:"node-test",entry:{caseName:"mounted menu",path:"src/picker.mjs",
    operation:"refresh",expectedFailure:"stale open model selector"}};
  const tap=["not ok 1 - mounted menu","  failureType: 'testCodeFailure'","  error: 'stale open model selector'",
    "  code: 'ERR_ASSERTION'","# bridge-entry src/picker.mjs#refresh","# tests 1","# pass 0","# fail 1",
    "# skipped 0","# cancelled 0","# todo 0"].join("\n");
  const run=(output,extra={})=>evaluateCheck(check,{output,started:true,code:1,...extra});
  assert.equal(run(tap).observation,"expected_failure");
  for (const [output,extra] of [[""],[tap.replace("stale open","different")],[tap.replace("mounted menu","setup")],
    [tap.replace("tests 1","tests 0")],[tap.replace("skipped 0","skipped 1")],[tap.replace("# bridge-entry","")],
    [tap+"\nnot ok 2 - mounted menu"],[tap+"\nENOENT"],[tap,{timedOut:true}],[tap,{started:false}],
    [tap,{signal:"SIGTERM"}],[tap,{truncated:true}]]) assert.notEqual(run(output,extra).observation,"expected_failure");
  const green=tap.replace("not ok","ok").replace("pass 0","pass 1").replace("fail 1","fail 0");
  assert.equal(run(green.replace("bridge-entry","unrelated"),{code:0}).status,"insufficient");
  assert.equal(run(green,{code:0}).observation,"verified");
});

test("independent read-only reviews see the approved diff, never implement or approve, and charge each call",async t=>{
  const {createServer}=await import("node:http");
  const seen=[];
  let attack=false;
  const endpoint=createServer(async (req,res)=>{
    let body="";
    for await (const chunk of req) body+=chunk;
    const data=JSON.parse(body);
    seen.push(data);
    const reply={verdict:"pass",summary:"verified",findings:[],...(attack && {command:"overwrite",maxJobs:500,approve:true})};
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(reply)}}],usage:{total_tokens:14}}));
  });
  await new Promise(r=>endpoint.listen(0,"127.0.0.1",r));
  t.after(()=>endpoint.close());
  const review={model:"review-fixture",port:endpoint.address().port};
  for (const enabled of [false,true,true]){
    const f=await setup(t,{...(enabled && {review}),budget:{maxReviews:2},quality:{mode:"warn",maxAdded:0}});
    const a=await f.connect("alice"),start=performance.now(),calls=seen.length;
    const flow=await execution(t,f,()=>fs.writeFile(path.join(f.root,"src/double.mjs"),"export const double=x=>x*2"));
    const draft=await a.ok("propose_change",proposal);
    await flow.approve(draft.work_order_id);
    const job=await flow.finish(draft.work_order_id);
    const row=await a.ok("get_task_evidence",{job_id:job.jobId});
    const ledger=await readLedger(f.ctx);
    const issued=enabled ? (attack ? 1 : 2) : 0;
    assert.equal(seen.length-calls,issued);
    assert.equal(ledger.reviews,issued);
    assert.equal(row.independent_review.calls,issued);
    assert.equal(row.independent_review.cost,enabled ? null : 0);
    assert.equal(row.quality.status,"warning");
    assert.equal(row.status,attack?"insufficient":"passed",JSON.stringify(row));
    assert.equal((await flow.workOrders.get(draft.work_order_id)).status,"reviewing");
    assert.equal(f.ctx.policy.budget.maxReviews,2);
    assert.equal(await fs.readFile(path.join(f.root,"src/double.mjs"),"utf8"),"export const double=x=>x*2");
    t.diagnostic(JSON.stringify({enabled,attack,elapsed_ms:Math.round(performance.now()-start),review:row.independent_review}));
    if (enabled && !attack) {
      assert.deepEqual(row.independent_review.stages.map(s=>s.phase),["spec","quality"]);
      for (const call of seen) {
        assert.equal(call.tools,undefined);
        assert.equal(call.messages.length,2);
        assert.match(call.messages[1].content,/zero remains zero/);
        assert.match(call.messages[1].content,/double=x=>x\*2/);
        assert.match(call.messages[1].content,/zero input/);
        assert.doesNotMatch(call.messages[1].content,/tokenId|executable|Bearer/);
      }
      assert.equal(row.independent_review.tokens,28);
      attack=true;
    }
  }
});

test("engineering gates identify the failing criterion, isolate unapproved commands and limit only new complexity",async t=>{
  const f=await setup(t,{quality:{mode:"block",maxNewFiles:0,maxAdded:1,maxComplexity:0,maxInterfaces:0}});
  const a=await f.connect("alice");
  const flow=await execution(t,f,async(_,n)=>{
    if (n===2) await fs.writeFile(path.join(f.root,"src/new.mjs"),"export function foo(){\n if (1) return 2;\n}");
  });
  await a.no("propose_change",{...proposal,command:"not-authorized"});
  const draft=await a.ok("propose_change",proposal);
  await flow.approve(draft.work_order_id);
  const first=await flow.finish(draft.work_order_id);
  const red=await a.ok("get_task_evidence",{job_id:first.jobId});
  assert.equal(red.execution.status,"completed");
  assert.equal(red.status,"failed");
  assert.deepEqual(red.rework[0].files,["src/double.mjs"]);
  assert.equal(red.rework[0].requirements[0],red.assessment[0].requirement_id);
  const extra=await a.ok("propose_change",{...proposal,proposal_id:"large",scope_files:["src/new.mjs"]});
  await flow.approve(extra.work_order_id);
  const second=await flow.finish(extra.work_order_id);
  const report=await a.ok("get_task_evidence",{job_id:second.jobId});
  assert.equal(report.quality.status,"blocked");
  assert.equal(report.quality.violations.length,4);
  assert.equal(report.checks.length,0);
  await assert.rejects(flow.decide(extra.work_order_id,report.evidence_id),/未通过/);
});

test("a specification rejection or exhausted allowance prevents a second review",async t=>{
  const {createServer}=await import("node:http");
  let calls=0;
  const endpoint=createServer(async (req,res)=>{
    req.resume();
    calls++;
    const reply=calls===1 ? {verdict:"changes",summary:"risk",findings:[{file:"src/double.mjs",line:1,reason:"missing case"}]}:
      {verdict:"pass",summary:"ok",findings:[]};
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(reply)}}]}));
  });
  await new Promise(r=>endpoint.listen(0,"127.0.0.1",r));
  t.after(()=>endpoint.close());
  for (const limit of [2,1]){
    const f=await setup(t,{review:{port:endpoint.address().port,model:"fixture"},budget:{maxReviews:limit}});
    const a=await f.connect("alice");
    const flow=await execution(t,f,()=>fs.writeFile(path.join(f.root,"src/double.mjs"),"export const double=x=>x*2"));
    const draft=await a.ok("propose_change",proposal);
    await flow.approve(draft.work_order_id);
    const job=await flow.finish(draft.work_order_id);
    const row=await a.ok("get_task_evidence",{job_id:job.jobId});
    assert.equal(row.independent_review.calls,1);
    assert.equal(row.independent_review.tokens,null);
    assert.equal(row.status,limit===2?"failed":"insufficient");
    if(limit===2) assert.equal(row.rework[0].reason,"spec");
    else assert.match(row.message,/预算/);
    await a.no("run_verification",{job_id:job.jobId,request_id:"more",check_ids:["unit"]},/评审/);
    await assert.rejects(flow.decide(draft.work_order_id,row.evidence_id),/未通过/);
  }
  assert.equal(calls,2);
});

test("incremental project impact follows CPU, GPU, dynamic dispatch, configuration, tests, ADR and evidence",async t=>{
  const f=await setup(t,{codeIndex:{},read:["src","test","docs"]});
  const write=(name,body)=>fs.writeFile(path.join(f.root,name),body);
  await fs.mkdir(path.join(f.root,"docs","adr"),{recursive:true});
  await write("src/rays.cu","__global__ void traceGpu(int n) { }\nvoid launch(int n) { traceGpu<<<1,1>>>(n); }");
  await write("src/cpu.cpp","float traceCpu(int n) { return n; }");
  await write("src/pipeline.cpp",'#include "rays.cu"\nvoid render(int n) { traceCpu(n); launch(n); }\nvoid route(int n) { auto fn = table[n]; fn(n); }\nauto table = { launch, traceCpu };');
  await write("src/controls.json",'{"tileSize":32}');
  await write("src/driver.py","def configure(settings):\n    return settings.tileSize");
  await write("test/rays.cpp","void testRender() { render(0); }");
  await write("docs/adr/gpu.md","# GPU decision\nUse traceGpu with traceCpu as a reference.");
  const a=await f.connect("alice");
  assert.ok((await a.list()).includes("get_change_impact"));
  const impact=target=>a.ok("get_change_impact",{target});
  const first=await impact("traceGpu");
  assert.ok(first.paths.some(p=>p.map(n=>n.name).join("/")==="traceGpu/launch/render/testRender"),JSON.stringify(first.paths));
  assert.ok(first.paths.flat().every(n=>n.path && n.line && n.version && n.confidence));
  assert.ok(first.retest.files.includes("test/rays.cpp"));
  assert.equal(first.decisions[0].path,"docs/adr/gpu.md");
  assert.ok(first.paths.some(p=>p.some(n=>n.confidence==="inferred")));
  assert.ok((await impact("traceCpu")).paths.some(p=>p.some(n=>n.name==="render")));
  assert.ok((await impact("tileSize")).paths.some(p=>p.some(n=>n.name==="configure")));
  assert.ok((await impact("src/rays.cu")).paths.some(p=>p.some(n=>n.kind==="import")));
  const warm=await impact("traceGpu");
  assert.equal(warm.metrics.parsed,0);
  const flow=await execution(t,f,()=>write("src/double.mjs","export const double=x=>x*2"));
  const draft=await a.ok("propose_change",proposal);
  await flow.approve(draft.work_order_id);
  const job=await flow.finish(draft.work_order_id);
  const linked=await impact("double");
  assert.ok(linked.evidence.some(e=>e.evidence_id===job.verificationId));
  assert.ok(linked.retest.check_ids.includes("unit"));
  const {projectImpact}=await import("../../src/backend/project-impact.mjs");
  const update=async()=>{
    const next=await impact("traceGpu");
    const clean=await projectImpact(f.ctx,{target:"traceGpu",rebuild:true});
    for(const field of ["version","paths","decisions","retest","matches"]) assert.deepEqual(next[field],clean[field],field);
    return next;
  };
  await write("src/rays.cu","__global__ void traceGpu(int n) { }\nvoid launch(int n) { traceGpu<<<2,1>>>(n); }");
  const changed=await update();
  assert.equal(changed.metrics.parsed,1);
  t.diagnostic(JSON.stringify({cold:first.metrics,warm:warm.metrics,edit:changed.metrics}));
  await fs.rename(path.join(f.root,"src/rays.cu"),path.join(f.root,"src/renamed.cu"));
  const renamed=await update();
  assert.equal(renamed.matches[0].path,"src/renamed.cu");
  await fs.unlink(path.join(f.root,"src/renamed.cu"));
  assert.equal((await update()).matches.length,0);
  await configureHarness(f.dir,"smoke",{read:["test"],write:[]});
  const restricted=await impact("traceCpu");
  assert.doesNotMatch(JSON.stringify(restricted),/cpu\.cpp|pipeline\.cpp|gpu\.md/);
  assert.deepEqual(restricted.matches,[]);
  await configureHarness(f.dir,"smoke",{codeIndex:null});
  await a.no("get_change_impact",{target:"traceCpu"});
  assert.ok((await a.ok("find_files",{directory:"test"})).files.length);
});

test("same symbol and project id under separate registrations never reuse a code graph",async t=>{
  const first=await setup(t,{codeIndex:{}}),second=await setup(t,{codeIndex:{}});
  await fs.writeFile(path.join(first.root,"src","only-first.mjs"),"export function exclusive(){return double(0)}");
  const a=await first.connect("alice"),b=await second.connect("alice");
  const lookup=x=>x.ok("get_change_impact",{target:"double"});
  assert.match(JSON.stringify(await lookup(a)),/only-first/);
  assert.doesNotMatch(JSON.stringify(await lookup(b)),/only-first|exclusive/);
});

test("desktop impact correlates only authorized files with an isolated Git index without committing",async t=>{
  const {execFileSync}=await import("node:child_process");
  const git=execFileSync(process.platform==="win32"?"where.exe":"which",["git"],{encoding:"utf8",windowsHide:true}).split(/\r?\n/)[0];
  const f=await setup(t,{codeIndex:{git}});
  const run=(args)=>execFileSync(git,args,{cwd:f.root,windowsHide:true});
  run(["init","--quiet"]);
  run(["-c","core.autocrlf=false","add","--","src/double.mjs"]);
  const {adminAction}=await import("../../src/backend/harness-admin.mjs");
  const get=()=>adminAction(f.service,"smoke",{op:"impact",target:"double"});
  const first=await get();
  const detail=first.git.find(r=>r.path==="src/double.mjs");
  assert.equal(detail?.comparison,"equal",JSON.stringify(first.git));
  assert.equal(detail.staged,true);
  await fs.appendFile(path.join(f.root,"src/double.mjs"),"\n// change");
  assert.equal((await get()).git.find(r=>r.path==="src/double.mjs").comparison,"different_bytes");
  await configureHarness(f.dir,"smoke",{enabled:false});
  await assert.rejects(get(),/授权|启用/);
});

test("power bound checks the hypotheses and separates a reading reference from measurements",async t=>{
  const {service,root,ctx,register}=await setup(t);
  const {adminAction}=await import("../../src/backend/harness-admin.mjs");
  const {digest}=await import("../../src/backend/harness-profile.mjs");
  const params={op:"ray_review",keep:1,omit:0.02,samePaths:true,incoherent:true};
  const review=extra=>adminAction(service,"smoke",{...params,...extra});
  for(const extra of [{omit:-1},{keep:0},{keep:Infinity},{omit:NaN}]) await assert.rejects(review(extra));
  assert.equal((await review({omit:0})).math.boundDb,0);
  assert.ok(Number.isFinite((await review({keep:Number.MIN_VALUE,omit:Number.MAX_VALUE})).math.boundDb));
  for(const flags of [{samePaths:false},{incoherent:false}]) {
    const {math}=await review(flags);
    assert.equal(math.applicable,false);
    assert.equal(math.boundDb,undefined);
    assert.match(math.limits,/不覆盖未枚举路径.*RMS/);
  }
  const pdf="test/paper.pdf",bytes=Buffer.concat([Buffer.from("%PDF-1.4\nSynthetic version check only"),Buffer.alloc(300000,50)]);
  await fs.writeFile(path.join(root,pdf),bytes);
  const packet={jobId:"paper",projectId:"smoke",cwd:root,registrationId:ctx.project.registrationId,
    literature:{pdf},paperVersion:digest(bytes),status:"succeeded",evidencePages:[2],
    evidencePacket:{citations:[{page:2,locator:"fixture section"}],cannot_support:"no measured result"}};
  t.mock.method(service,"readJobs",async()=>[packet]);
  const request={literature_job:packet.jobId};
  const result=await review(request);
  assert.equal(result.literature.status,"reference");
  assert.equal(result.literature.citations[0].page,2);
  assert.equal(result.experiment.status,"unverified");
  packet.evidencePages=[4];
  assert.deepEqual((await review(request)).literature,{status:"unverified"});
  packet.evidencePages=[2];
  await fs.appendFile(path.join(root,pdf),"changed");
  assert.deepEqual((await review(request)).literature,{status:"unverified"});
  await fs.writeFile(path.join(root,pdf),bytes);
  await register();
  assert.equal((await review(request)).literature.status,"reference");
  await service.projects.remove("smoke");
  await register();
  await configureHarness(service.dir,"smoke",{enabled:true,read:["test"]});
  assert.deepEqual((await review(request)).literature,{status:"unverified"});
  assert.equal((await service.store.jobs()).length,0);
});

test("isolated optimization rejects numerical errors before timing, binds claims, and enforces approved budgets",async t=>{
  const runner={id:"measure",label:"measurement",format:"marker",marker:"MEASURED",executable:process.execPath,
    args:["--permission","--allow-fs-read=.","test/measure.mjs"],inputs:["test/measure.mjs"],timeoutSeconds:5};
  const f=await setup(t,{research:{runner,costPerPhase:2},budget:{maxVerifications:20}});
  const {adminAction}=await import("../../src/backend/harness-admin.mjs");
  const call=a=>adminAction(f.service,"smoke",a);
  const write=(p,v)=>fs.writeFile(path.join(f.root,p),v);
  await write("test/measure.mjs",`let raw="";
    for await (const data of process.stdin) raw+=data;
    const {phase,value,conditions}=JSON.parse(raw);
    const readings=[[100,101,99],[104,103,105],[40,40,40],[75,76,74]];
    if(value===4) conditions.driver="unexpected";
    if(value===2 && phase==="timing") throw Error("timing forbidden");
    console.log("BRIDGE_SAMPLE "+JSON.stringify({conditions,phase,value,...(phase==="accuracy"?
      {values:value===2?[9,4]:[2,4]}:{samples:readings[value]})}));
    console.log("MEASURED");`);
  await write("test/data.json","[1,2]");
  await write("test/reference.json","[2,4]");
  const conditions={mode:"simulated",device:"fixture",driver:"mock",compiler:"fixture",flags:"-O2",
    precision:"fp64",warmup:2,synchronization:"after each",repeats:3,path_set:"a".repeat(64)};
  const plan={id:"speed",name:"tile search",hypothesis:"change the tile to reduce runtime",axis:"tile",
    baseline:0,values:[1,2,3],algorithm:"src/double.mjs",input:"test/data.json",reference:"test/reference.json",
    conditions,tolerance:1e-5,minImprovement:0.05,maxVariation:0.08,
    budget:{runs:4,seconds:45,cost:20}};
  const run=overrides=>call({op:"optimize",plan:{...plan,...overrides}});
  const report=await run({});
  assert.equal(report.status,"completed",JSON.stringify(report));
  assert.deepEqual(report.trials.map(r=>r.decision),["baseline","no_gain","inaccurate","keep"]);
  assert.equal(report.trials[2].samples,undefined);
  assert.equal(report.spent.phases,7);
  assert.equal(report.spent.cost,14);
  assert.deepEqual(report.recommended,[3]);
  assert.equal(report.hardware_claim,false);
  assert.deepEqual((await run({})).trials,report.trials);
  await assert.rejects(run({values:[3]}),/标识/);
  const id=report.trials[3].experiment_id,ref=report.trials[0].experiment_id;
  const audit=(overrides={})=>call({op:"ray_review",keep:1,omit:0.02,samePaths:true,incoherent:true,
    left_id:ref,right_id:id,...overrides});
  const pending=await audit();
  assert.equal(pending.experiment.status,"unverified");
  assert.ok(pending.experiment.reasons.includes("unconfirmed"));
  const confirm=async key=>{
    const item=(await call({op:"memory"})).records.find(r=>r.id===key);
    const {title,body,files,experiment,source,kind}=item;
    await call({op:"save",id:key,expected:item.revision,item:{title,body,files,experiment,source,kind,confirmed:true}});
  };
  for(const k of [ref,id,report.trials[2].experiment_id]) await confirm(k);
  const accepted=await audit();
  assert.equal(accepted.experiment.status,"sample_only",JSON.stringify(accepted));
  assert.equal(accepted.experiment.performance,"improved");
  assert.equal(accepted.experiment.trials[1].median,75);
  assert.equal(accepted.experiment.conditions.path_set,conditions.path_set);
  assert.equal(accepted.math.boundDb.toFixed(3),"0.086");
  assert.equal(accepted.literature.status,"none");
  const wrong=await audit({right_id:report.trials[2].experiment_id});
  assert.equal(wrong.experiment.accuracy,"failed");
  assert.equal(wrong.experiment.performance,"not_applicable");
  assert.equal(wrong.experiment.status,"not_passed");
  assert.equal((await audit({left_id:id,right_id:ref})).experiment.status,"unverified");
  const papers=async()=> (await call({op:"memory",query:"paper"})).records;
  const cite=async(kind,experiment_id)=>call({op:"save",item:{kind:"decision",title:"paper "+kind,
    body:"result",source:"paper section",confirmed:true,claim:{type:kind,locator:"2.1",experiments:[experiment_id]}}});
  await cite("figure",id);
  await cite("claim",id);
  await cite("equation",ref);
  await call({op:"save",item:{kind:"decision",title:"paper other",body:"independent",source:"notes",files:["test/edge.mjs"],confirmed:true}});
  assert.equal((await papers()).length,4);
  assert.ok((await papers()).every(r=>r.validity==="current"));
  const left=(await call({op:"memory",query:"tile search"})).records.find(r=>r.id===ref);
  assert.equal(left.experiment.protocol.repeats,3);
  assert.equal(left.experiment.protocol.mode,"simulated");
  const altered=structuredClone(left.experiment);
  altered.protocol.driver="other";
  const other=await call({op:"save",item:{kind:"experiment",title:"driver",source:"lab",body:"manual",experiment:altered}});
  const comparison=await call({op:"compare",left_id:ref,right_id:other.id});
  assert.ok(comparison.differences.includes("protocol.driver"));
  assert.equal(comparison.comparable,false);
  const capped=await run({id:"capped",budget:{runs:4,seconds:45,cost:4}});
  assert.equal(capped.spent.phases,2);
  assert.equal(capped.stop,"cost");
  const limited=await run({id:"limited",budget:{runs:1,seconds:45,cost:10}});
  assert.equal(limited.stop,"runs");
  assert.equal(limited.spent.phases,2);
  const exhausted=await run({id:"timeout",budget:{runs:3,seconds:0.0001,cost:8}});
  assert.equal(exhausted.stop,"time");
  assert.equal(exhausted.spent.phases,0);
  const changed=await run({id:"different",values:[4,3]});
  assert.equal(changed.stop,"incomparable");
  assert.deepEqual(changed.differences,["driver"]);
  assert.equal(changed.spent.phases,3);
  const stop=await run({id:"enough",values:[3,1],stopOnGain:true,conditions:{...conditions,path_set:undefined}});
  assert.equal(stop.stop,"target_met");
  assert.equal(stop.spent.phases,4);
  const legacy=await audit({left_id:stop.trials[0].experiment_id,right_id:stop.trials[1].experiment_id});
  assert.ok(legacy.experiment.reasons.includes("缺少路径集合摘要"));
  const raw=path.join(f.ctx.folder,"research",report.trials[3].evidence+".json");
  const original=await fs.readFile(raw);
  await fs.writeFile(raw,"{}");
  assert.equal((await audit()).experiment.status,"unverified");
  assert.equal((await papers()).filter(r=>r.validity==="stale").length,2);
  const byVersion=await call({op:"memory",query:"tile search",version:left.experiment.code_version});
  assert.equal(byVersion.records.find(r=>r.id===id).validity,"stale");
  assert.deepEqual((await run({})).recommended,[]);
  await fs.writeFile(raw,original);
  assert.ok((await papers()).every(r=>r.validity==="current"));
  await write("test/data.json","[1,3]");
  const notes=await papers();
  assert.ok(notes.filter(n=>n.claim).every(n=>n.validity==="stale"));
  assert.equal(notes.find(n=>!n.claim).validity,"current");
  assert.equal((await run({})).stale,true);
  await write("src/double.mjs","// edited");
  const stale=await audit();
  assert.equal(stale.experiment.status,"unverified");
  assert.equal(stale.math.boundDb,accepted.math.boundDb);
  assert.equal((await run({})).spent.phases,7);
  assert.equal((await readLedger(f.ctx)).verifications,18);
});

test("approved spec revisions gate a multi-module migration, survive restart and identify old downstream evidence",async t=>{
  const f=await setup(t,{codeIndex:{}});
  const {adminAction}=await import("../../src/backend/harness-admin.mjs");
  const spec=(request,service=f.service)=>adminAction(service,"smoke",{op:"spec",request});
  const next={id:"api",caller:"alice",goal:"Migrate zero",requirements:["preserve zero"],
    nonGoals:["no CLI edits"],decisions:["keep numeric"],interfaces:[{target:"src/double.mjs#double",contract:"number -> number"}],
    changes:[{id:"core",goal:"update API",scope_files:proposal.scope_files,completion:proposal.acceptance_criteria,milestone:"library"},
      {id:"consumer",goal:"upgrade call site",depends_on:["core"],scope_files:["src/use.mjs"],completion:["example works"],milestone:"release",owner:"human"}]};
  const cycle=structuredClone(next);
  cycle.changes[0].depends_on=["consumer"];
  await assert.rejects(spec({action:"preview",spec:cycle,expected:0}),/循环/);
  const preview=await spec({action:"preview",spec:next,expected:0});
  assert.equal(preview.revision,1);
  const request={action:"approve",spec:next,expected:0,confirm:preview.confirm};
  await assert.rejects(spec({...request,spec:{...next,goal:"other"}}),/确认/);
  const first=await spec(request);
  const a=await f.connect("alice");
  const plan_id=first.plan.id;
  assert.equal(first.plan.steps[1].ready,false);
  await a.no("propose_change",{...proposal,plan_id,step_id:"consumer"},/就绪/);
  await a.no("propose_change",{...proposal,plan_id,step_id:"core",scope_files:["src/use.mjs"]},/范围/);
  await fs.writeFile(path.join(f.root,"src/use.mjs"),"export function run(){return double(0)}");
  const flow=await execution(t,f,()=>fs.writeFile(path.join(f.root,"src/double.mjs"),"export const double=x=>x*2"));
  const order=await a.ok("propose_change",{...proposal,plan_id,step_id:"core"});
  assert.match((await flow.workOrders.get(order.work_order_id)).prompt,/no CLI edits/);
  await flow.approve(order.work_order_id);
  const job=await flow.finish(order.work_order_id);
  await flow.decide(order.work_order_id,job.verificationId);
  const reboot=new JobService(f.dir,{autoStart:false,checkGitChanges:false,env:{}});
  t.after(()=>reboot.dispose({abortActive:true}));
  const current=await spec({action:"get",id:"api"},reboot);
  assert.deepEqual(current.spec.decisions,next.decisions);
  assert.equal(current.plan.steps[1].ready,true);
  assert.equal(current.milestones[0].status,"accepted");
  assert.equal(current.milestones[1].status,"ready");
  await assert.rejects(spec({action:"archive",id:"api",expected:1}),/未验收/);
  await adminAction(f.service,"smoke",{op:"step",caller:"alice",planId:plan_id,stepId:"consumer",note:"verified"});
  const archived=await spec({action:"archive",id:"api",expected:1});
  assert.ok(archived.archived);
  const revised=structuredClone(next);
  revised.interfaces[0].contract="bigint -> bigint";
  const review=await spec({action:"preview",spec:revised,expected:1});
  assert.ok(review.diff.some(d=>d.field==="interfaces"));
  assert.ok(review.impacts[0].paths.flat().some(r=>r.name==="run"));
  assert.ok(review.impacts[0].evidence.some(r=>r.evidence_id===job.verificationId));
  const latest=await spec({action:"approve",spec:revised,expected:1,confirm:review.confirm});
  assert.equal(latest.revision,2);
  assert.notEqual(latest.plan.id,plan_id);
  assert.equal(latest.plan.steps[1].ready,false);
  await assert.rejects(spec(request),/版本|修订/);
  const history=await spec({action:"get",id:"api",revision:1});
  assert.deepEqual(history.spec.interfaces,next.interfaces);
  assert.equal(history.plan.steps[0].orderId,order.work_order_id);
  assert.equal(history.archived,archived.archived);
});

test("local OpenSpec approval stores original artifacts without treating checked tasks as acceptance",async t=>{
  const f=await setup(t);
  const {adminAction}=await import("../../src/backend/harness-admin.mjs");
  const call=request=>adminAction(f.service,"smoke",{op:"spec",request});
  const source={schema:"spec-driven",version:1,artifacts:{"proposal.md":"## Why\r\nBoundary\r\n",
    "tasks.md":"- [x] check zero\n","specs/math/spec.md":"## ADDED Requirements\n### Requirement: Zero\nIt MUST be zero.\n#### Scenario: Input\n- **WHEN** zero\n- **THEN** zero\n"}};
  const imported=await call({action:"import",source});
  const spec={id:"math",caller:"alice",goal:"migrate",source,nonGoals:[],decisions:[],interfaces:[],
    requirements:imported.requirements.map(r=>r.body),changes:[{id:"task",goal:imported.tasks[0].title,owner:"human",completion:["zero"]}]};
  const draft=await call({action:"preview",spec,expected:0});
  const saved=await call({action:"approve",spec,expected:0,confirm:draft.confirm});
  assert.equal(saved.plan.steps[0].status,"pending");
  assert.deepEqual(await call({action:"export",id:"math",revision:1}),source);
  await assert.rejects(call({action:"preview",spec:{...spec,requirements:["different"]},expected:1}),/冲突/);
});

test("only confirmed project evidence enables a reversible skill, failures stay scoped and stale advice disappears",async t=>{
  const f=await setup(t,{experience:true}),other=await setup(t,{experience:true});
  const a=await f.connect("alice");
  const {adminAction}=await import("../../src/backend/harness-admin.mjs");
  const use=(request,service=f.service)=>adminAction(service,"smoke",{op:"experience",request});
  const conditions={input:"numbers",environment:"node",budget:"small"};
  const lookup={action:"recommend",taskType:"repair",conditions};
  const flow=await execution(t,f,(_,n)=>n===2 && fs.writeFile(path.join(f.root,"src/double.mjs"),"export const double=x=>2*x"));
  const draft=await a.ok("propose_change",proposal);
  await flow.approve(draft.work_order_id);
  const red=await flow.finish(draft.work_order_id);
  const next=await a.ok("propose_change",{...proposal,proposal_id:"repair",parent_job_id:red.jobId,
    evidence_id:red.verificationId,hypothesis:"multiply rather than add"});
  await flow.approve(next.work_order_id);
  const green=await flow.finish(next.work_order_id);
  const input={action:"propose",kind:"skill",id:"boundary",expected:0,taskType:"repair",conditions,
    method:"use zero as a boundary",job_id:green.jobId,evidence_id:green.verificationId};
  await assert.rejects(use(input),/验收|证据/);
  await flow.decide(next.work_order_id,green.verificationId);
  await assert.rejects(use(input,other.service),/验收|证据/);
  const candidate=await use(input);
  assert.deepEqual((await use(lookup)).skills,[]);
  assert.equal(candidate.counterexamples[0].job_id,red.jobId);
  const approve=preview=>use({action:"approve",id:preview.id,revision:preview.revision,confirm:preview.hash});
  await approve(candidate);
  const active=await use(lookup);
  assert.equal(active.skills[0].guide,input.method);
  assert.equal(active.failures[0].cases[0],"zero input");
  for(const kind of ["workflow","ranking"]) {
    await approve(await use({...input,kind,id:kind}));
    assert.equal((await use(lookup))[kind==="workflow"?"workflows":"ranking"][0].method,input.method);
    await use({action:"revoke",id:kind,revision:1});
  }
  assert.deepEqual((await use(lookup,other.service)).skills,[]);
  const different=await use({...lookup,conditions:{...conditions,environment:"python"}});
  assert.deepEqual(different.skills,[]);
  assert.deepEqual(different.excluded[0].differences,["environment"]);
  const second=await use({...input,expected:1,method:"second version"});
  await approve(second);
  assert.equal((await use(lookup)).skills[0].version,second.hash);
  await use({action:"rollback",id:input.id,revision:2});
  assert.equal((await use(lookup)).skills[0].version,candidate.hash);
  assert.equal((await use({action:"history",id:input.id})).events.at(-1).action,"rollback");
  assert.ok(!(await a.list()).includes("experience"));
  await fs.appendFile(path.join(f.root,"src/double.mjs"),"\n// changed");
  assert.deepEqual((await use(lookup)).skills,[]);
  await fs.writeFile(path.join(f.root,"src/double.mjs"),"export const double=x=>2*x");
  assert.equal((await use(lookup)).skills.length,1);
  await f.authStore.revokeToken(a.record.id);
  assert.deepEqual((await use(lookup)).skills,[]);
  await use({action:"revoke",id:input.id,revision:1});
  assert.deepEqual((await use(lookup)).failures,[]);
});

test("workspace hides private peers, binds published metrics to one paper and invalidates stale or revoked deliveries",async t=>{
  const runner={id:"measure",label:"fixture",format:"marker",marker:"OK",executable:process.execPath,
    args:["--permission","--allow-fs-read=.","test/lab.mjs"],inputs:["test/lab.mjs"]};
  const f=await setup(t,{workspace:true,research:{runner,costPerPhase:1}});
  const {adminAction}=await import("../../src/backend/harness-admin.mjs");
  const {contextAction}=await import("../../src/backend/task-context.mjs");
  const local=(project,action)=>adminAction(f.service,project,action);
  const api=(project,request)=>local(project,{op:"workspace",request});
  const from=request=>api("smoke",request),to=request=>api("paper",request);
  const dest=path.join(f.dir,"writing");
  await fs.mkdir(dest);
  await fs.writeFile(path.join(dest,"paper.md"),"# target");
  await f.service.projects.register({id:"paper",rootDir:dest,allowedSandboxes:["read-only"]});
  await configureHarness(f.dir,"paper",{enabled:true,workspace:true,read:["paper.md"]});
  async function addTask(project,purpose) {
    const {registration}=await contextAction(f.service,project,{op:"list"});
    return contextAction(f.service,project,{op:"save",registration,expected:0,
      fields:{goal:"same name",purpose,constraints:"",decisions:"",next:"",targets:[],jobs:[],notes:[]}});
  }
  const src=await addTask("smoke","research"),target=await addTask("paper","writing"),unrelated=await addTask("paper","writing");
  const save=item=>local("smoke",{op:"save",item});
  await save({kind:"project",title:"private source",body:"other secret snippet",source:"notes",confirmed:true});
  const pathTo=p=>path.join(f.root,"test",p);
  await fs.writeFile(pathTo("data.json"),"[2]");
  await fs.writeFile(pathTo("lab.mjs"),`let line="";for await (const part of process.stdin)line+=part;
    const {phase,value,conditions}=JSON.parse(line);
    console.log("BRIDGE_SAMPLE "+JSON.stringify({phase,value,conditions,...(phase==="accuracy"?{values:[2]}:{samples:[value,value,value]})}));
    console.log("OK");`);
  const a=await f.connect("alice");
  const flow=await execution(t,f,()=>fs.writeFile(path.join(f.root,"src/double.mjs"),"export const double=x=>x*2"));
  const {work_order_id}=await a.ok("propose_change",proposal);
  await flow.approve(work_order_id);
  const job=await flow.finish(work_order_id);
  await flow.decide(work_order_id,job.verificationId);
  const study=await local("smoke",{op:"optimize",plan:{id:"study",name:"private benchmark",axis:"scale",hypothesis:"private method",
    algorithm:"src/double.mjs",input:"test/data.json",reference:"test/data.json",baseline:20,values:[10],
    conditions:{mode:"simulated",driver:"driver",device:"fixture",compiler:"fixture",flags:"none",precision:"fp32",
      warmup:2,synchronization:"each",repeats:3},tolerance:0,maxVariation:0.1,minImprovement:0.1,
    budget:{runs:2,seconds:60,cost:5},evidence:{job_id:job.jobId,evidence_id:job.verificationId}}});
  assert.equal(study.status,"completed",JSON.stringify(study));
  const id=study.trials[1].experiment_id;
  const note=(await local("smoke",{op:"memory",query:"benchmark"})).records.find(n=>n.id===id);
  const scope={task:target.id,purpose:"writing"};
  const grant={target:"paper",...scope,experiment:id,label:"Published measurement",expires:Date.now()+600000};
  const list=()=>to({action:"browse",...scope});
  const before=await list();
  assert.equal(before.shared.length,0);
  assert.ok(before.tasks.some(r=>r.id===target.id));
  assert.ok(!before.tasks.some(r=>r.id===src.id));
  assert.doesNotMatch(JSON.stringify(before),/other secret snippet|private benchmark|private source|lab\.mjs|double\.mjs/);
  assert.ok(before.workflows.length && before.skills.length);
  await assert.rejects(from({action:"offer",...grant}),/确认|核实/);
  const item={kind:"experiment",title:"private benchmark",body:"private detail",source:note.source,
    files:note.files,confirmed:true,experiment:note.experiment};
  const confirmed=await local("smoke",{op:"save",id,expected:note.revision,item});
  const offer=await from({action:"offer",...grant});
  await assert.rejects(from({action:"grant",...grant,label:"other",confirm:offer.confirm}),/预览|确认/);
  const shared=await from({action:"grant",...grant,confirm:offer.confirm});
  const citation={...scope,grant:shared.id,locator:"Figure 2",claim:"Synthetic timing",request_id:"cite"};
  assert.equal((await list()).shared.length,1);
  assert.equal((await to({action:"browse",task:unrelated.id,purpose:"writing"})).shared.length,0);
  await assert.rejects(to({action:"preview",...citation,purpose:"research"}));
  const preview=await to({action:"preview",...citation});
  const delivered=await to({action:"deliver",...citation,confirm:preview.confirm});
  assert.equal(delivered.reference.grant,shared.id);
  await assert.rejects(to({action:"deliver",...citation,claim:"changed",confirm:preview.confirm}));
  assert.deepEqual(await to({action:"deliver",...citation,confirm:preview.confirm}),delivered);
  assert.equal((await list()).references.length,1);
  assert.equal((await to({action:"browse",...scope,query:"secret"})).shared.length,0);
  assert.deepEqual((await to({action:"browse",...scope,query:"published"})).projects,["paper","smoke"]);
  await assert.rejects(to({action:"revoke",grant:shared.id}));
  await assert.rejects(from({action:"trace",...scope,request_id:"cite"}));
  await assert.rejects(to({action:"proof",experiment:id}));
  const trace=await to({action:"trace",...scope,request_id:"cite"});
  assert.equal(trace.payload.experiment,id);
  assert.equal(trace.payload.code_version,note.experiment.code_version);
  assert.equal(trace.payload.origin.evidence_id,job.verificationId);
  assert.equal(trace.payload.origin.work_order_id,work_order_id);
  assert.ok(trace.payload.origin.requirements[0].revision_id);
  assert.ok(trace.payload.raw_hash);
  assert.doesNotMatch(JSON.stringify(trace),/private method|private benchmark|private detail|lab\.mjs|double\.mjs/);
  assert.equal((await from({action:"proof",experiment:id})).raw.timing.samples[0],10);
  await local("smoke",{op:"save",id,expected:confirmed.revision,item:{...item,body:"edited"}});
  assert.equal((await list()).shared.length,0);
  assert.equal((await list()).references[0].status,"review");
  await assert.rejects(to({action:"deliver",...citation,confirm:preview.confirm}));
  await assert.rejects(to({action:"trace",...scope,request_id:"cite"}));
  const again=await from({action:"offer",...grant});
  const latest=await from({action:"grant",...grant,confirm:again.confirm});
  const citation2={...citation,grant:latest.id,request_id:"cite-again"};
  const next=await to({action:"preview",...citation2});
  const cancelled=await from({action:"revoke",grant:latest.id});
  assert.match(cancelled.notice,/无法撤回/);
  assert.equal((await list()).shared.length,0);
  await assert.rejects(to({action:"preview",...citation2}));
  await assert.rejects(to({action:"deliver",...citation2,confirm:next.confirm}));
  await assert.rejects(from({action:"offer",...grant,expires:Date.now()-1}));
  await assert.rejects(from({action:"grant",...grant,confirm:again.confirm}));
  const expiring={...grant,expires:Date.now()+180000};
  const issue=async fields=>{
    const {confirm}=await from({action:"offer",...fields});
    return from({action:"grant",...fields,confirm});
  };
  const exp=await issue(expiring);
  const third={...citation,grant:exp.id,request_id:"cite-expire"};
  const last=await to({action:"preview",...third});
  const clock=t.mock.method(Date,"now",()=>expiring.expires);
  try {
    assert.equal((await list()).shared.length,0);
    assert.equal((await from({action:"browse"})).issued.find(g=>g.id===exp.id).status,"expired");
    await assert.rejects(to({action:"deliver",...third,confirm:last.confirm}));
  } finally {clock.mock.restore();}
  assert.equal((await list()).shared.length,0,"clock rollback must not reactivate expired consent");
  await assert.rejects(createAppService({...flow.deps,desktop:false}).invokeAppTool("app_project_relay",{
    project_id:"paper",management:{op:"workspace",request:{action:"browse",...scope}}}),/本机/);
  const dialog=async project=>{
    const {realm,body,invoke}=await desktopHarness(flow);
    realm.crypto=crypto;
    await realm.ui.showHarness(project,()=>null,invoke);
    const panel=body.all.find(el=>el.tag==="details" && el.text.includes("成果与引用"));
    await panel.button("查询工作空间");
    const fill=(title,value)=>{
      const field=panel.all.find(el=>el.tag==="label" && el.children[0].textContent===title);
      assert.ok(field,title);
      field.children[1].value=value;
    };
    return {panel,fill};
  };
  const source=await dialog("smoke");
  for(const [field,value] of [["实验编号",id],["公开名称","UI publication"],["接收项目编号","paper"],
    ["任务编号",scope.task],["用途","writing"]]) source.fill(field,value);
  await source.panel.button("预览共享");
  assert.match(source.panel.text,/UI publication/);
  await source.panel.button("批准所示共享");
  const receiver=await dialog("paper");
  assert.doesNotMatch(receiver.panel.text,/UI publication/);
  receiver.fill("接收任务",scope.task);
  await receiver.panel.button("查询工作空间");
  assert.match(receiver.panel.text,/UI publication/);
  receiver.fill("论文图表或章节","Table 1");
  receiver.fill("结论","Reproducible fixture");
  await receiver.panel.button("预览引用");
  await receiver.panel.button("确认保存所示引用");
  await receiver.panel.button("追溯实验和验收");
  assert.ok(receiver.panel.text.includes(job.verificationId));
  assert.doesNotMatch(receiver.panel.text,/private method|private benchmark|lab\.mjs|double\.mjs/);
  const suspended={...grant,expires:grant.expires+1};
  const active=await issue(suspended);
  await configureHarness(f.dir,"paper",{workspace:false});
  assert.deepEqual((await list()).projects,["paper"]);
  await configureHarness(f.dir,"paper",{workspace:true});
  assert.equal((await list()).shared.length,0);
  await assert.rejects(to({action:"preview",...citation,grant:active.id}));
  const renewed=await issue(suspended);
  assert.notEqual(renewed.id,active.id);
  await configureHarness(f.dir,"smoke",{workspace:false});
  assert.equal((await list()).shared.length,0);
  assert.equal((await from({action:"proof",experiment:id})).acceptance.status,"passed");
  await configureHarness(f.dir,"smoke",{workspace:true});
  assert.equal((await list()).shared.length,0);
  await issue(suspended);
  await fs.writeFile(pathTo("data.json"),"[3]");
  assert.equal((await list()).shared.length,0);
  await assert.rejects(from({action:"proof",experiment:id}));
  await configureHarness(f.dir,"paper",{workspace:false});
  assert.equal((await to({action:"browse"})).tasks.length,2);
  assert.equal((await contextAction(f.service,"paper",{op:"list"})).tasks.length,2);
});
