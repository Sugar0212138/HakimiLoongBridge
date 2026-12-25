import {createRoom} from "../../src/backend/collaboration-room.mjs";
import {ProjectRegistry} from "../../src/backend/project-registry.mjs";
import {projectFolder} from "../../src/backend/harness-profile.mjs";
import {atomicJSON} from "../../src/backend/storage.mjs";
import {randomUUID} from "node:crypto";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {build} from "esbuild";
import {openBrowser,canInspect} from "../fixtures/board-browser.mjs";
import {centerDevices} from "../fixtures/center-devices.mjs";

for(const mode of ["studio","classic"])test("N06 "+mode+" team publication and withdrawal through the home page",
 {skip:!canInspect&&"requires isolated browser",timeout:65000},async t=>{
  const {local,call,root}=await centerDevices(t);
  const project=await new ProjectRegistry(local).register({id:"sample",rootDir:root});
  const {key,board}=await createRoom(local,{name:"host",device:"desk",goal:"fixture"});
  const link={id:randomUUID(),goal:board.goal,device:board.device,room:board.room,key};
  await atomicJSON(path.join(projectFolder(local,project),"collaboration.json"),{links:[link]});
  const bundle=await build({entryPoints:["src/ui/mock-snapshot.ts"],bundle:true,format:"iife",globalName:"data",write:false});
  const scope=vm.createContext({});
  vm.runInContext(bundle.outputFiles[0].text,scope);
  const snapshot=scope.data.MOCK_SNAPSHOT;
  snapshot.settings.activeController="agy";
  const actions=[];
  const {evaluate,wait}=await openBrowser(t,{mode,width:mode==="classic"?440:1140,height:830,center:true,snapshot,invoke:(name,args)=>{
    if(name!=="fixture_center")throw Error(name);
    actions.push(args.op);return call(args);
  }});
  await wait('document.querySelector("#project-center .pc-metrics")');
  await evaluate(`
    window.home=document.querySelector("#project-center");
    window.find=s=>[...home.querySelectorAll("button")].find(b=>b.textContent===s);
    window.confirm=()=>true;
    find("团队项目").click();
  `);
  await wait('home.querySelector("select[aria-label=协作看板]")?.options.length===2');
  await evaluate('const board=home.querySelector("select[aria-label=协作看板]"); board.selectedIndex=1;board.dispatchEvent(new Event("change"))');
  await wait('find("确认发布")');
  await evaluate('setValue(home.querySelector("dialog input"),"shared");setValue(home.querySelector("dialog textarea"),"approved");find("确认发布").click()');
  await wait('find("撤回发布")');
  assert.ok(await evaluate('home.querySelector("dialog").innerText.includes("shared")'));
  assert.ok(!await evaluate('home.querySelector("dialog").innerText.includes("brg_")'));
  await evaluate('find("撤回发布").click()');
  await wait('!find("撤回发布")&&find("确认发布")');
  await evaluate('find("返回个人项目").click()');
  await wait('!home.querySelector("dialog")');
  assert.deepEqual(await evaluate("window.testErrors"),[]);
});
