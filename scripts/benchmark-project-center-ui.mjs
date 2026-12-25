// Run after build:ui. Browser and backend data are both temporary.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {openBrowser,canInspect} from "../tests/fixtures/board-browser.mjs";
import {Storage} from "../src/backend/storage.mjs";
import {createWorkerRuntime} from "../src/desktop/backend-worker.mjs";
import {seed} from "./benchmark-project-center.mjs";

for(const mode of ["classic","studio"]) for(const count of [0,100,1000]) {
  test(mode+" "+count,{skip:!canInspect&&"requires an isolated browser",timeout:120000},async t=>{
    const dir=await mkdtemp(join(tmpdir(),"bridge-center-browser-"));
    t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}));
    await seed(dir,count);
    const runtime=createWorkerRuntime({store:new Storage(dir),desktop:true,resourceMode:"fast",engine:{},overseer:{},gemini:{}});
    const actions=[];
    const {evaluate,wait}=await openBrowser(t,{mode,width:mode==="classic"?440:1080,height:780,center:true,
      snapshot:{settings:{activeController:"agy"}},invoke:(name,args)=>{
        if(name!=="fixture_center")throw Error("Unexpected tool request");
        actions.push(args.op);
        return runtime.handleMessage({kind:"project_center",payload:args});
      }});
    await wait('document.querySelector("#project-center [data-view=all] strong")');
    const packet=await evaluate(`(async()=>{
      const home=document.querySelector("#project-center");
      const value=Number(home.querySelector("[data-view=all] strong").textContent);
      const item=home.querySelector("[data-view=running]");
      item.click();
      while(item.isConnected&&performance.now()<20000)await new Promise(r=>requestAnimationFrame(r));
      if(item.isConnected)throw Error("Timed out waiting for the first filter");
      return {value,ms:performance.now(),snapshotCalls:window.snapshotCalls,
        resources:performance.getEntriesByType("resource").filter(e=>/^https?:/.test(e.name)).length,
        overflow:home.scrollWidth>home.clientWidth};
    })()`);
    assert.equal(packet.value,count);
    assert.equal(packet.snapshotCalls,0);
    assert.equal(packet.resources,0);
    assert.equal(packet.overflow,false);
    assert.ok(actions.every(k=>k==="overview"));
    t.diagnostic(JSON.stringify({mode,count,...packet,requests:actions.length}));
  });
}
