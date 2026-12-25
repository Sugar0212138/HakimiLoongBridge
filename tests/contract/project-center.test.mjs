import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import vm from "node:vm";
import {build} from "esbuild";
import {openBrowser,canInspect} from "../fixtures/board-browser.mjs";
import {sampleProject} from "../../scripts/benchmark-context.mjs";
import {createWorkerRuntime} from "../../src/desktop/backend-worker.mjs";
import {atomicJSON} from "../../src/backend/storage.mjs";

for(const mode of ["classic","studio"])test("N03a "+mode+" first page, inbox and project navigation preserve composer, filter, controls and recovery",
  {skip:!canInspect&&"requires isolated browser",timeout:90000},async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),"bridge-center-ui-"));
  const {service,jobs,ctx}=await sampleProject(dir);
  t.after(async()=>{await service.dispose();await rm(dir,{recursive:true,force:true,maxRetries:5});});
  const bundle=await build({entryPoints:["src/ui/mock-snapshot.ts"],bundle:true,format:"iife",globalName:"data",write:false});
  const scope=vm.createContext({});
  vm.runInContext(bundle.outputFiles[0].text,scope);
  const snapshot=scope.data.MOCK_SNAPSHOT;
  snapshot.settings.activeController="agy";snapshot.registeredProjects=["pilot"];snapshot.overseerThreads=[];
  const order=snapshot.workOrders[0];
  order.changeRequest=undefined;
  await atomicJSON(service.store.file("work-orders.json"),{orders:[{...order,jobId:"compute",status:"reviewing"}]});
  await atomicJSON(service.store.file("jobs.json"),[
    {...jobs[0],status:"completed",finishedAt:new Date().toISOString(),lastResponse:"review only",workOrderId:order.id},
    {...jobs[1],status:"running",startedAt:new Date().toISOString(),ownerPid:process.pid},
  ]);
  const runtime=createWorkerRuntime({store:service.store,engine:{},overseer:{},desktop:true,resourceMode:"fast",gemini:{}});
  const actions=[];
  let fail=false;
  const {evaluate,wait,command}=await openBrowser(t,{mode,width:mode==="classic"?440:1100,height:770,snapshot,center:true,invoke:(name,args)=>{
    if(name==="fixture_center") {
      actions.push(args.op);
      if(fail&&args.op==="overview")throw Error("read failed");
      return runtime.handleMessage({kind:"project_center",payload:args});
    }
    if(name==="app_project_relay"&&args.context?.op==="list")return {registration:path.basename(ctx.folder),tasks:[],jobs:[]};
    throw Error("unexpected call "+name);
  }});
  await evaluate(`
    window.home=document.getElementById("project-center");
    window.button=label=>[...home.querySelectorAll("button")].find(b=>b.textContent===label);
    window.reopen=()=>[...document.querySelectorAll("[data-project-center-open]")].find(b=>b.offsetWidth).click();
    window.composer=()=>document.querySelector("${mode==="classic"?"#ov-new-prompt":"#st-new-input"}");
  `);
  await wait('!home.hidden&&button("查看工单")&&button("查看项目")');
  assert.equal(await evaluate("window.snapshotCalls"),0);
  assert.equal(await evaluate('home.querySelector("[data-view=running] strong").textContent'),"1");
  assert.equal(await evaluate("home.scrollWidth<=home.clientWidth"),true);
  if(process.env.BRIDGE_CENTER_CAPTURE) {
    const {data}=await command("Page.captureScreenshot",{format:"png"});
    await writeFile(path.join(process.env.BRIDGE_CENTER_CAPTURE,"center-"+mode+".png"),Buffer.from(data,"base64"));
  }
  await evaluate('button("进入工作台").click()');
  await wait("composer()");
  await evaluate('setValue(composer(),"preserve me");reopen()');
  await wait('button("查看项目")&&!home.hidden');
  await evaluate('setValue(home.querySelector("input[type=search]"),"pilot")');
  await wait('home.querySelector("input[type=search]").value==="pilot"');
  await new Promise(resolve=>setTimeout(resolve,300));
  await evaluate('button("查看项目").click()');
  await wait('button("进入项目工作区")');
  await evaluate('home.querySelector("details").open=true;button("查看回执").click()');
  await wait('home.querySelector("pre")?.textContent==="review only"');
  await evaluate('button("进入项目工作区").click()');
  await wait('home.hidden&&document.querySelector("#bridge-harness[open]")');
  assert.equal(await evaluate('localStorage.getItem("bridge.relay.project")'),"pilot");
  await evaluate('document.querySelector("#bridge-harness").close();reopen()');
  await wait('button("进入项目工作区")');
  await evaluate('button("← 全部项目").click()');
  await wait('button("查看工单")');
  assert.equal(await evaluate('home.querySelector("input[type=search]").value'),"pilot");
  assert.equal(await evaluate("composer().value"),"preserve me");
  await evaluate('button("查看工单").click()');
  await wait('home.hidden');
  await wait(mode==="studio"?'document.querySelector("[data-st-nav=orders]").classList.contains("active")':'document.querySelector("[data-tab=orders]").getAttribute("aria-selected")==="true"');
  fail=true;
  await evaluate('reopen()');
  await wait('home.textContent.includes("read failed")');
  await evaluate('button("进入工作台").click()');
  fail=false;
  await evaluate('reopen()');
  await wait('button("查看项目")');
  await evaluate('windowState({visible:true,collapsed:true})');
  assert.equal(await evaluate('home.offsetHeight'),0);
  await evaluate('windowState({visible:true,collapsed:false})');
  await wait('home.offsetHeight');
  await evaluate('home.querySelector("input[type=checkbox]").click();navigateTab("orders")');
  assert.equal(await evaluate("home.hidden"),true);
  assert.equal(await evaluate('localStorage.getItem("bridge.start-page")'),"work");
  assert.deepEqual(await evaluate("window.testErrors"),[]);
  await command("Page.reload");
  await wait('document.querySelector("#project-center")?.hidden&&document.readyState==="complete"');
  assert.deepEqual(await evaluate("window.testErrors"),[]);
  assert.ok(actions.includes("release"));
});
