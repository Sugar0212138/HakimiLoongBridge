import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {build} from "esbuild";
import {openBrowser,canInspect} from "../fixtures/board-browser.mjs";
import {centerDevices} from "../fixtures/center-devices.mjs";

for(const mode of ["studio","classic"])test("N01 "+mode+" device pairing and scoped revocation through the home page",
 {skip:!canInspect&&"requires isolated browser",timeout:65000},async t=>{
  const {node,call,list}=await centerDevices(t);
  const server=await node({project:"auth-scope"});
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
  await evaluate(`window.findDevice=s=>[...document.querySelectorAll("#center-devices button,#project-center button")].find(b=>b.textContent===s);
    window.panel=()=>document.querySelector("#center-devices");
    window.confirm=()=>true;
    findDevice("设备").click()`);
  await wait('findDevice("核对节点身份")');
  assert.ok(!actions.includes("previewDevice"));
  assert.equal(await evaluate('panel().textContent.includes("auth-scope")'),false);
  await evaluate('findDevice("核对节点身份").click()');
  await wait('findDevice("确认登记")');
  assert.equal(await evaluate('panel().textContent.includes("auth-scope")'),true);
  assert.equal(await evaluate('panel().textContent.includes("brg_")'),false);
  assert.equal(await evaluate('panel().scrollWidth<=panel().clientWidth'),true);
  await evaluate('setValue(panel().querySelector("input"),"lab");findDevice("确认登记").click()');
  await wait('findDevice("重新核对")');
  assert.equal((await list()).hosts[0].name,"lab");
  await evaluate('findDevice("重新核对").click()');
  await wait('panel().textContent.includes("已核对原节点")');
  await evaluate('findDevice("撤销目录授权").click()');
  await wait('panel().textContent.includes("节点已确认撤销")');
  assert.equal((await list()).hosts.length,0);
  await assert.rejects(server.preview());
  assert.deepEqual(await evaluate("window.testErrors"),[]);
});
