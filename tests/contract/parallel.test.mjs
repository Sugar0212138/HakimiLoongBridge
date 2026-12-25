import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {build} from "esbuild";
import {parallelProject} from "../fixtures/parallel-project.mjs";
import {openBrowser,canInspect} from "../fixtures/board-browser.mjs";

for(const [mode,width] of [["studio",1100],["classic",420]]) {
  test(mode+" board previews parallel tasks, displays verified diffs and adopts one result",
    {skip:!canInspect && "requires headless browser",timeout:90000},async t=>{
    const f=await parallelProject(t,{check:true});
    const bundle=await build({entryPoints:["src/ui/mock-snapshot.ts"],bundle:true,format:"iife",globalName:"data",write:false});
    const scope=vm.createContext({});
    vm.runInContext(bundle.outputFiles[0].text,scope);
    const snapshot=scope.data.MOCK_SNAPSHOT;
    snapshot.registeredProjects=["pilot"];
    snapshot.overseerThreads=[];
    const controller=mode==="studio"?"agy":"gemini";
    snapshot.settings.activeController=controller;
    await f.service.store.updateSettings({activeController:controller});
    const binding={url:"https://gemini.google.com/app/1234567890abcdef",profile:"test"};
    const web={bound:true,connected:true,binding,turns:[],revision:1};
    let sent=0;
    const invoked=[];
    let runId;
    const invoke=async (name,args)=>{
      if(name==="fixture_gemini") {
        if(args.action==="send") {
          sent++;
          const msg=args.payload;
          assert.equal(msg.selection,binding.url);
          assert.ok(!msg.dispatchKey && !msg.project);
          assert.doesNotMatch(msg.text,/src\/a\.mjs/);
          const turn={request_id:msg.request_id,profile:binding.profile,conversation:binding.url,status:"completed",text:msg.text};
          web.turns=[{...turn,reply:'{"a":"slow","b":"update"}'},
            {...turn,request_id:"unrelated",reply:'{"a":"wrong","b":"wrong"}'}];
          web.revision++;
        }
        return web;
      }
      if(name==="app_btw_ask") {
        assert.equal(args.target,"overseer");
        assert.equal(args.include_context,false);
        return {answer:JSON.stringify({a:"slow",b:"update"})};
      }
      assert.equal(name,"app_project_relay");
      if(args.parallel) invoked.push(args.parallel.op);
      if(args.parallel?.op==="start") runId=args.parallel.id;
      return f.app.invokeAppTool(name,args);
    };
    const {evaluate,wait}=await openBrowser(t,{mode,width,height:740,invoke,snapshot});
    const click=async label=>{
      const ref="findButton("+JSON.stringify(label)+")";
      await wait(ref+' && !q(".cb-frame").inert');
      await evaluate(ref+".click()");
    };
    const fits=async()=>assert.equal(await evaluate('q(".cb-main").scrollWidth<=q(".cb-main").clientWidth+1'),true);
    const open=(mode==="studio"?"#studio-shell":"#classic-shell")+" [data-collaboration-open]";
    await wait('document.querySelector("'+open+'")?.getClientRects().length');
    await evaluate('window.confirm=()=>true;document.querySelector("'+open+'").click()');
    await click("并行开发");
    await wait('q("[data-parallel=goal]")');
    await fits();
    await evaluate('for(const [k,v] of Object.entries({goal:"目标",criteria:"检查",left:"src/a.mjs",right:"src/b.mjs"}))setValue("[data-parallel="+k+"]",v)');
    if(controller==="gemini") await evaluate("window.geminiUpdate("+JSON.stringify(web)+")");
    await click(controller==="agy"?"请 AGY 拟分工":"请 Gemini 网页 拟分工");
    await wait('q("[data-parallel=a]").value==="slow"');
    await click("预览并行任务");
    await wait('findButton("启动并行开发")');
    assert.equal(f.calls.length,0);
    await click("启动并行开发");
    await wait('findButton("刷新进度")');
    // Budget the real process time separately from the UI's five-second
    // visible-panel polling interval. Do not click refresh to force a pass.
    assert.equal((await f.wait(runId)).state,"completed");
    await wait('findButton("对比改动")');
    await click("对比改动");
    await wait('findButton("采纳合并结果")');
    assert.match(await evaluate('q(".px-add").textContent'),/a=2/);
    await fits();
    assert.equal(await f.read("src/a.mjs"),"export const a=1;\n");
    await click("采纳合并结果");
    await wait('q(".px-state").textContent==="已采纳"');
    assert.equal(await f.read("src/a.mjs"),"export const a=2;\n");
    assert.equal(invoked.filter(x=>x==="start").length,1);
    assert.equal(f.calls.length,3);
    assert.equal(sent,controller==="gemini"?1:0);
    assert.deepEqual(await evaluate("window.testErrors"),[]);
    await click("关闭");
  });
}
