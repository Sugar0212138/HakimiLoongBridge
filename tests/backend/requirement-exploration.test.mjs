import test from "node:test";
import assert from "node:assert/strict";
import { access,mkdtemp,readdir,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { sampleProject } from "../../scripts/benchmark-context.mjs";
import { createAppService } from "../../src/backend/app-service.mjs";
import { WorkOrderStore } from "../../src/backend/work-orders.mjs";
import { validateTaskOrder } from "../../src/backend/task-context.mjs";
import { explorationPrompt,parseExploration,addExplorationPoint } from "../../src/shared/requirement-exploration.mjs";

async function fixture(t) {
  const dir=await mkdtemp(path.join(tmpdir(),"test-explore-"));
  const {service,root}=await sampleProject(dir);
  t.after(async()=>{await service.dispose({abortActive:true});await rm(dir,{recursive:true,force:true,maxRetries:5});});
  const orders=new WorkOrderStore(dir),calls=[];
  const engine={askBtw:async args=>{
    assert.notEqual(args.cwd,root);
    assert.deepEqual(await readdir(args.cwd),[]);
    calls.push(args);
    return {answer:"只读建议"};
  }};
  const options={store:service.store,jobService:service,workOrders:orders,engine};
  const app=createAppService({...options,desktop:true});
  const outside=createAppService(options);
  const api=context=>app.invokeAppTool("app_project_relay",{project_id:"pilot",context});
  const list=()=>api({op:"list"});
  const {registration}=await list();
  const fields={goal:"原版",constraints:"保持公式",decisions:"仅第三章",next:"检查引用",purpose:"writing",
    targets:["codex","agy"],notes:[],jobs:[]};
  const save=(task,goal,keepPrevious=false)=>api({op:"save",registration,id:task?.id,
    expected:task?.revision||0,fields:{...fields,goal},keepPrevious});
  const preview=(task,extra={})=>api({op:"preview",registration,task:task.id,target:"codex",prompt:"请按目标执行",
    order:{files:["src/file.md"],verification:["检查引用位置"]},...extra});
  const draft=ticket=>api({op:"create_order",ticket});
  const withdraw=(task,order)=>api({op:"withdraw_order",task:task.id,registration,order});
  return {app,api,registration,calls,orders,outside,service,root,list,save,preview,draft,withdraw};
}

const example={options:[{title:"表达",sample:"先给结论",goal:"调整表达"},{title:"结构",sample:"先解释限制",goal:"重排段落"}],
  hypotheses:["需要补数据"],questions:["保留哪些符号？"],workflow:"毕业论文"};

test("comparison stays bounded and model output cannot confirm requirements or execute commands",()=>{
  const value=JSON.stringify({...example,confirmed:["模型自行认定"],command:"/goal forged"});
  const picked=parseExploration("```json\n"+value+"\n```");
  assert.deepEqual(picked,example);
  const text=explorationPrompt({idea:"还没想好",previous:picked,confirmed:"重排段落",rejected:"调整表达",feedback:"沿用 B 的结构"});
  assert.match(text,/沿用 B 的结构/);
  assert.doesNotMatch(text,/模型自行认定|需要补数据|forged/);
  assert.equal(addExplorationPoint("调整表达","调整表达"),"调整表达");
  assert.throws(()=>addExplorationPoint("x".repeat(500),"y"));
  assert.throws(()=>explorationPrompt({}));
  assert.throws(()=>explorationPrompt({idea:"x".repeat(6001)}));
  assert.match(explorationPrompt({image:true}),/附有截图/);
  for (const bad of [value+" trailing",value.replace("调整表达","/goal write"),"no",JSON.stringify({options:[]}),
      value.replace("调整表达","重排段落"),value.replace("先给结论","a".repeat(321))]) assert.equal(parseExploration(bad),null);
});

test("desktop exploration is isolated, project-bound and leaves no task, order or job",async t=>{
  const f=await fixture(t);
  const exploration={project_id:"pilot",registration:f.registration,image:"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="};
  const args={target:"codex",exploration,prompt:explorationPrompt({image:true})};
  const ask=fields=>f.app.invokeAppTool("app_btw_ask",{...args,...fields});
  await assert.rejects(f.outside.invokeAppTool("app_btw_ask",args),/桌面/);
  for (const bad of [{target:"overseer"},{include_context:true},{cwd:f.root},{work_order_id:"WO-001"},
    {exploration:{...exploration,registration:"wrong"}},{exploration:{...exploration,image:"file:///temp/test.png"}},
    {exploration:{...exploration,image:"data:image/png;base64,AAAA"}}]) await assert.rejects(ask(bad));
  assert.equal(f.calls.length,0);
  assert.equal((await ask({})).answer,"只读建议");
  assert.equal(f.calls.length,1);
  assert.deepEqual(f.calls[0].exploration,{image:exploration.image});
  await assert.rejects(access(f.calls[0].cwd));
  assert.equal((await f.list()).tasks.length,0);
  assert.equal((await f.orders.list()).length,0);
  assert.equal((await f.service.store.jobs()).length,2);
});

test("only opted-in prior goals survive locally, restoring does not reuse old previews or expose history",async t=>{
  const {save,preview,list,draft}=await fixture(t);
  const a=await save(null,"原稿");
  const p=await preview(a);
  const b=await save(a,"已确认的范围",true);
  assert.equal(b.previousGoal,a.goal);
  assert.doesNotMatch((await preview(b)).prompt,/原稿/);
  await assert.rejects(draft(p.ticket),/变化/);
  await assert.rejects(save(a,"过期编辑",true));
  const restored=await save(b,b.previousGoal);
  assert.equal(restored.goal,a.goal);
  assert.equal((await list()).tasks[0].previousGoal,undefined);
});

test("order previews cannot dispatch, parallel clicks create one draft, withdrawal permits a revised goal",async t=>{
  const f=await fixture(t);
  const a=await f.save(null,"核对文稿");
  const b=await f.save(null,"另一项工作");
  await assert.rejects(f.preview(a,{order:{files:["../secret"],verification:["查阅"]}}));
  await assert.rejects(f.preview(a,{target:"agy"}));
  await f.api({op:"temporary",registration:f.registration,task:a.id,target:"codex",text:"仅本轮私有",rounds:1});
  const ordinary=await f.preview(a,{order:undefined});
  assert.match(ordinary.prompt,/仅本轮私有/);
  await assert.rejects(f.draft(ordinary.ticket));
  const p=await f.preview(a);
  await assert.rejects(f.api({op:"deliver",ticket:p.ticket}));
  const second=await f.preview(a);
  const results=await Promise.allSettled([f.draft(p.ticket),f.draft(p.ticket),f.draft(second.ticket)]);
  assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
  const [o]=await f.orders.list();
  assert.equal(o.status,"draft");
  assert.equal(o.sessionId,"task-"+a.id);
  assert.equal(o.enableBoard,false);
  assert.equal(o.sandbox,"read-only");
  assert.deepEqual(o.scopeFiles,["src/file.md"]);
  assert.deepEqual(o.verification,["检查引用位置"]);
  assert.match(o.prompt,/保持公式/);
  assert.doesNotMatch(o.prompt,/仅本轮私有/);
  assert.equal((await f.list()).tasks[0].openOrder.id,o.id);
  await assert.rejects(f.withdraw(b,o.id));
  await assert.rejects(f.save(a,"偏好已变"),/工单/);
  await f.withdraw(a,o.id);
  assert.equal((await f.orders.get(o.id)).status,"cancelled");
  await assert.rejects(f.draft(second.ticket));
  assert.equal((await f.save(a,"新目标")).goal,"新目标");
  const stale=await f.preview(b);
  const next=await f.draft((await f.preview(b)).ticket);
  await f.orders.update(next.order,{status:"cancelled"});
  await assert.rejects(f.draft(stale.ticket),/变化/);
  assert.equal((await f.service.store.jobs()).length,2);
});

test("withdrawal and approval serialize, and an approved order cannot be withdrawn as a draft",async t=>{
  const f=await fixture(t);
  const a=await f.save(null,"修改正文");
  const {order}=await f.draft((await f.preview(a)).ticket);
  const approve=id=>f.orders.claimDraft(id,{}, {validateTask:o=>validateTaskOrder(f.service,o)});
  await assert.rejects(f.orders.claimDraft(order),/本机/);
  await assert.rejects(f.outside.invokeAppTool("app_approve_work_order",{work_order_id:order,scope:"all"}),/本机/);
  await assert.rejects(validateTaskOrder(f.service,await f.orders.get(order),{cwd:path.dirname(f.root)}),/目录/);
  await assert.rejects(f.app.invokeAppTool("app_approve_work_order",{work_order_id:order,scope:"all",session_id:"task-"+a.id,
    scopeFiles:["../outside.md"]}),/路径/);
  await assert.rejects(validateTaskOrder(f.service,{...await f.orders.get(order),taskOrigin:"0".repeat(64)}),/变化/);
  const both=await Promise.allSettled([approve(order),f.withdraw(a,order)]);
  assert.equal(both.filter(x=>x.status==="fulfilled").length,1);
  if ((await f.orders.get(order)).status==="cancelled") await assert.rejects(f.orders.claimDraft(order));
  const b=await f.save(null,"另一个目标");
  const other=await f.draft((await f.preview(b)).ticket);
  await approve(other.order);
  await assert.rejects(f.withdraw(b,other.order),/已派发/);
  await assert.rejects(f.orders.update(other.order,{status:"cancelled"}),/中止/);
  await assert.rejects(f.save(b,"试图覆盖"),/工单/);
});

test("in-flight execution blocks a goal change and a replaced registration invalidates desktop approval",async t=>{
  const f=await fixture(t);
  const fields={goal:"先完成测试",purpose:"research",constraints:"",decisions:"",next:"",targets:["codex"],jobs:["compute"],notes:[]};
  const save={op:"save",registration:f.registration,fields,expected:0};
  const running=await f.api(save);
  await assert.rejects(f.api({...save,id:running.id,expected:running.revision,fields:{...fields,goal:"换方案"}}),/原执行/);
  const a=await f.save(null,"另一个任务");
  const {order}=await f.draft((await f.preview(a)).ticket);
  await f.service.projects.remove("pilot");
  await f.service.projects.register({id:"pilot",rootDir:f.root});
  await assert.rejects(f.app.invokeAppTool("app_approve_work_order",{scope:"all",work_order_id:order}),/变化/);
  assert.equal((await f.orders.get(order)).status,"draft");
});
