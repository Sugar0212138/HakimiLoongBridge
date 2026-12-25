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
import {createProfile} from "../../src/backend/capability-profile.mjs";
import {profileDialog} from "../../src/desktop/profile-sharing.mjs";

for(const mode of ["classic","studio"])test("A17/A19 "+mode+" records, traces, cancels export and stops use without sharing",
 {skip:!canInspect&&"requires isolated browser",timeout:120000},async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),"bridge-profile-ui-"));
  const {service}=await sampleProject(dir);
  t.after(async()=>{await service.dispose();await rm(dir,{recursive:true,force:true,maxRetries:5});});
  await configureHarness(dir,"pilot",{enabled:true,workspace:true,read:["input.txt"]});
  const run=createProfile({service,workOrders:{list:async()=>[]}}).run;
  const bundle=await build({entryPoints:["src/ui/mock-snapshot.ts"],bundle:true,format:"iife",globalName:"data",write:false});
  const scope=vm.createContext({});
  vm.runInContext(bundle.outputFiles[0].text,scope);
  const snapshot=scope.data.MOCK_SNAPSHOT;
  snapshot.settings.activeController="agy";
  snapshot.registeredProjects=["pilot"];
  snapshot.overseerThreads=[];
  const actions=[];
  const {evaluate,wait,command}=await openBrowser(t,{mode,width:mode==="classic"?440:1140,height:850,snapshot,invoke:(name,args)=>{
    if(name!=="fixture_profile")throw Error("unexpected call "+name);
    actions.push(args.op);
    return profileDialog(args,{request:run,dialog:{showSaveDialog:async()=>({canceled:true})}});
  }});
  await evaluate(`
    window.codexBridgeDesktop.capabilityProfile=args=>window.codexBridgeDesktop.invokeTool("fixture_profile",args);
    localStorage.setItem("bridge.relay.project","pilot");
    window.h=()=>document.getElementById("bridge-profile");
    window.btn=s=>[...(h()||document).querySelectorAll("button")].find(b=>b.textContent===s);
    window.click=s=>btn(s).click();
    window.label=s=>[...h().querySelectorAll("label")].find(b=>b.textContent.includes(s));
    window.field=s=>label(s).lastElementChild;
    window.confirm=()=>true;
    document.body.append(document.createElement("bridge-project-relay"));
  `);
  await wait('btn("个人能力档案")');
  assert.deepEqual(actions,[]);
  await evaluate('click("个人能力档案")');
  await wait('btn("启用这个项目")?.disabled===false');
  await evaluate('click("启用这个项目")');
  await wait('h()?.textContent.includes("暂无验收线索")');
  await evaluate('click("登记个人贡献")');
  await wait('btn("核对依据与范围")');
  await evaluate(`
    for(const [k,v] of Object.entries({"成果简称":"一次恢复","本人行动":"设计断线恢复规则","归属依据":"原始评审记录",
      "协作边界":"Agent 负责实现","限制与反例":"本机模拟","能力标签":"可靠性设计","关联理由":"恢复规则","文件":"input.txt"}))
      setValue(field(k),v);
    label("简历").querySelector("input").click();
    click("核对依据与范围");
  `);
  await wait('btn("确认归属并保存")');
  assert.match(await evaluate('h().textContent'),/fixture v1/);
  await evaluate('click("确认归属并保存")');
  await wait('btn("核对与修订")');
  await evaluate('click("跨项目能力")');
  await wait('btn("查看相关贡献")');
  assert.match(await evaluate('h().textContent'),/1 项独立成果/);
  await evaluate('click("申请材料")');
  await wait('btn("新建申请目标") && !btn("申请材料").disabled');
  await evaluate('click("新建申请目标")');
  await wait('btn("按要求推荐")');
  await evaluate('setValue(field("申请方向"),"agent");click("按要求推荐")');
  await wait('btn("选用 一次恢复 · pilot")');
  await evaluate('click("选用 一次恢复 · pilot")');
  await wait('btn("查看原始依据")');
  await evaluate('click("保存目标并预览")');
  await wait('btn("导出 Markdown")');
  assert.doesNotMatch(await evaluate('h().querySelector("pre").textContent'),/评审记录|input.txt/);
  await evaluate('label("已逐句核对").querySelector("input").click();click("导出 Markdown")');
  await wait('h().textContent.includes("已取消导出")');
  await evaluate('click("核对本句依据")');
  await wait('h().textContent.includes("fixture v1")');
  assert.equal(await evaluate("h().scrollWidth<=h().clientWidth"),true);
  await evaluate('click("个人贡献")');
  await wait('btn("核对与修订")');
  await evaluate('click("核对与修订")');
  await wait('btn("停用贡献")');
  await evaluate('click("停用贡献")');
  await wait('h().textContent.includes("已停用")');
  await evaluate('click("申请材料")');
  await wait('btn("打开目标")');
  await evaluate('click("打开目标")');
  await wait('h().textContent.includes("版本、依据或用途失效")');
  await evaluate('click("关闭 Esc")');
  await wait('!h()');
  assert.equal(actions.includes("release"),false);
  if(process.env.BRIDGE_PROFILE_STRESS==="1") {
    for(let i=1;i<=50;i++) {
      await evaluate('click("个人能力档案")');
      await wait('h()?.textContent.includes("暂无验收线索")');
      await evaluate('click("关闭 Esc")');
      await wait('!h()');
      if(i%10===0) {
        await command("HeapProfiler.collectGarbage");
        const {nodes,jsEventListeners}=await command("Memory.getDOMCounters");
        const {usedSize}=await command("Runtime.getHeapUsage");
        t.diagnostic(JSON.stringify({mode,i,nodes,jsEventListeners,usedSize}));
      }
    }
  }
  assert.deepEqual(await evaluate("window.testErrors"),[]);
});
