import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import vm from "node:vm";
import {build} from "esbuild";
import {openBrowser,canInspect} from "../fixtures/board-browser.mjs";
import {sampleProject} from "../../scripts/benchmark-context.mjs";
import {configureHarness} from "../../src/backend/harness-profile.mjs";
import {localContext} from "../../src/backend/harness-admin.mjs";
import {saveMemory} from "../../src/backend/project-memory.mjs";
import {contextAction,claimContext,settleContext} from "../../src/backend/task-context.mjs";
import {createAppService} from "../../src/backend/app-service.mjs";

test("desktop context preview, stage feedback and local evidence controls work without dispatch",
  {skip:!canInspect && "requires isolated browser",timeout:60000},async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),"bridge-context-ui-"));
  const {service}=await sampleProject(dir);
  t.after(async()=>{await service.dispose();await rm(dir,{recursive:true,force:true,maxRetries:4});});
  await configureHarness(dir,"pilot",{enabled:true,read:["input.txt"]});
  const ctx=await localContext(service,"pilot");
  const note={title:"test",body:"only once",source:"fixture",files:["input.txt"],confirmed:true};
  const {id}=await saveMemory(ctx,{...note,kind:"decision"});
  await saveMemory(ctx,{...note,kind:"failure"});
  const act=a=>contextAction(service,"pilot",a);
  const {registration}=await act({op:"list"});
  const task=await act({op:"save",registration,expected:0,fields:{goal:"审查",constraints:"仅本机",
    decisions:"",next:"核对",purpose:"research",targets:["agy"],workflowStage:"operator/baseline",notes:[id],jobs:[]}});
  const first=await act({op:"preview",registration,target:"agy",task:task.id,prompt:"test"});
  const {intent}=await claimContext(service,"pilot",first.ticket,"local");
  await settleContext(service,"pilot",intent,{session:"fixture",continuity:async()=>true});
  const app=createAppService({store:service.store,jobService:service,desktop:true,engine:{},overseer:{}});
  const bundle=await build({entryPoints:["src/ui/mock-snapshot.ts"],bundle:true,format:"iife",globalName:"data",write:false});
  const scope=vm.createContext({});
  vm.runInContext(bundle.outputFiles[0].text,scope);
  const snapshot=scope.data.MOCK_SNAPSHOT;
  snapshot.settings.activeController="agy";
  snapshot.registeredProjects=["pilot"];
  snapshot.overseerThreads=[];
  const calls=[];
  const {evaluate,wait,command}=await openBrowser(t,{mode:"classic",width:1100,height:850,snapshot,invoke:(name,args)=>{
    calls.push(args?.management?.op || args?.context?.op || name);
    return app.invokeAppTool(name,args);
  }});
  await evaluate(`
    window.codexBridgeDesktop.checkWebDispatch=async()=>({});
    localStorage.setItem("bridge.relay.project","pilot");
    window.h=()=>document.getElementById("bridge-harness");
    window.btn=s=>[...(h()||document).querySelectorAll("button")].find(b=>b.textContent===s);
    window.panel=s=>[...h().querySelectorAll("summary")].find(b=>b.textContent.includes(s)).parentElement;
    window.field=s=>[...h().querySelectorAll("label")].find(b=>b.textContent.includes(s)).lastElementChild;
    document.body.append(document.createElement("bridge-project-relay"));
  `);
  await wait('btn("任务与授权")');
  await evaluate('btn("任务与授权").click()');
  await wait('h()?.textContent.includes("RaySimGPU")');
  await evaluate('panel("记忆与实验").open=true');
  await wait('btn("核对失败条件")');
  await evaluate('btn("核对失败条件").click()');
  await wait('h().textContent.includes("证据不足，待核对")');
  await evaluate('panel("RaySimGPU").open=true;panel("RaySimGPU").querySelectorAll("input[type=checkbox]").forEach(e=>e.click());btn("核对上界和实验依据").click()');
  await wait('h().textContent.includes("RMS")');
  assert.match(await evaluate('panel("RaySimGPU").textContent'),/0\.086.*不覆盖未枚举路径/);
  await evaluate("h().close()");
  await wait('!h() && btn("任务上下文")');
  await evaluate('btn("任务上下文").click()');
  await wait('h()?.querySelector("select")');
  await evaluate('setValue(h().querySelector("select"),'+JSON.stringify(task.id)+')');
  await wait('btn("推荐 Skill 与资料")');
  await evaluate('setValue(field("本轮要求"),"调试 代码审查 验收 performance");field("原对话未压缩").click();btn("推荐 Skill 与资料").click()');
  await wait('btn("本阶段优先")');
  assert.match(await evaluate("h().textContent"),/本轮能力.*本轮接收方.*官方内置/);
  await evaluate('btn("本阶段优先").click()');
  await wait('h().textContent.includes(" · 本阶段优先")');
  await evaluate('btn("预览本轮内容").click()');
  await wait('h().textContent.includes("复用 1 条记录")');
  await evaluate("h().close()");
  await wait("!h()");
  // Opt-in retained heap comparison only. Never request GC in the desktop app.
  if(process.env.BRIDGE_CONTEXT_STRESS==="1") {
    for(let round=1;round<=20;round++) {
      for(const [button,marker] of [["任务与授权","RaySimGPU"],["任务上下文","独立会话"]]) {
        await evaluate("btn("+JSON.stringify(button)+").click()");
        await wait("h()?.textContent.includes("+JSON.stringify(marker)+")");
        await evaluate("h().close()");
        await wait("!h()");
      }
      if(round%5===0) {
        await command("HeapProfiler.collectGarbage");
        const {usedSize}=await command("Runtime.getHeapUsage");
        const {nodes,jsEventListeners}=await command("Memory.getDOMCounters");
        t.diagnostic(JSON.stringify({round,usedSize,nodes,jsEventListeners}));
      }
    }
  }
  assert.deepEqual(await evaluate("window.testErrors"),[]);
  assert.ok(!calls.includes("deliver") && !calls.includes("optimize"));
});
