import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp,rm,mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { JobService } from "../../src/backend/job-service.mjs";
import { closeBoardListeners } from "../../src/backend/collaboration.mjs";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";
import { build } from "esbuild";
import { sampleProject } from "../../scripts/benchmark-context.mjs";
import { createAppService } from "../../src/backend/app-service.mjs";
import { WorkOrderStore } from "../../src/backend/work-orders.mjs";
import { openBrowser,canInspect } from "../fixtures/board-browser.mjs";

for(const [mode,width] of [["studio",1100],["classic",420]]) {
  test("desktop "+mode+" opens the shared board, confirms a private answer and posts only the edited summary",
    {skip:!canInspect && "requires headless Chrome and native WebSocket",timeout:60_000},async t=>{
      const dir=await mkdtemp(path.join(tmpdir(),"bridge-board-ui-"));
      const {service}=await sampleProject(dir);
      t.after(async()=>{await service.dispose({abortActive:true});await rm(dir,{recursive:true,force:true,maxRetries:5});});
      const asked=[];
      const engine={askBtw:async a=>{asked.push(a);return {answer:"私人意见"};}};
      const workOrders=new WorkOrderStore(dir);
      const app=createAppService({store:service.store,engine,overseer:engine,jobService:service,desktop:true,workOrders});
      const bundle=await build({entryPoints:["src/ui/mock-snapshot.ts"],bundle:true,format:"iife",globalName:"data",write:false});
      const sandbox=vm.createContext({});
      vm.runInContext(bundle.outputFiles[0].text,sandbox);
      const snapshot=sandbox.data.MOCK_SNAPSHOT;
      snapshot.registeredProjects=["pilot"];
      snapshot.overseerThreads=[];
      let drop=mode==="studio";
      const invoke=async(name,args)=>{
        if(!["app_project_relay","app_btw_ask"].includes(name)) throw Error("unexpected call");
        const result=await app.invokeAppTool(name,args);
        if(drop && args.collaboration?.action?.op==="post") {
          drop=false;
          throw Error("模拟回执丢失");
        }
        return result;
      };
      const {evaluate,wait}=await openBrowser(t,{mode,width,height:760,invoke,snapshot});
      const click=async label=>{
        const ref='findButton('+JSON.stringify(label)+')';
        await wait(ref+' && !q(".cb-frame").inert');
        await evaluate(ref+".click()");
      };
      const fits=async()=>assert.equal(await evaluate('q(".cb-main").scrollWidth<=q(".cb-main").clientWidth+1'),true);
      const open=(mode==="studio"?"#studio-shell":"#classic-shell")+" [data-collaboration-open]";
      await wait('document.querySelector("'+open+'")?.getClientRects().length');
      await evaluate('document.querySelector("'+open+'").click()');
      await wait('window.findButton && findButton("创建本机看板")');
      await fits();
      await evaluate('["模型切换","小周","笔记本"].forEach((v,i)=>setValue(q(".cb-pane").querySelectorAll("input")[i],v))');
      await click("创建本机看板");
      await wait('q("[data-task-title]")');
      await evaluate('setValue("[data-task-title]","入口 <img>");setValue(".cb-pane textarea","两端验证")');
      await click("添加到待认领");
      await wait('q(".cb-card")');
      await fits();
      assert.equal(await evaluate('q(".cb-card img")===null'),true);
      await evaluate('q(".cb-card").click()');
      await click("认领任务");
      await wait('findButton("提交验收")');
      await fits();
      await click("预览材料 · 0 条意见");
      await wait('findButton("确认询问 Codex")');
      assert.equal(asked.length,0);
      await click("确认询问 Codex");
      await wait('findButton("填入发言框")');
      assert.equal(asked.length,1);
      assert.equal(await evaluate('q(".cb-post")===null'),true);
      await click("填入发言框");
      assert.equal(await evaluate('q("[data-board-comment]").value'),"私人意见");
      await evaluate('setValue("[data-board-comment]","可分享的摘要")');
      await click("发布到看板");
      if(mode==="studio") {
        await wait('q(".harness-message").textContent.includes("模拟回执丢失")');
        await click("刷新");
        await click("发布到看板");
      }
      await wait('q(".cb-post")');
      await click("各人理解");
      assert.match(await evaluate('q(".cb-post").textContent'),/参考 Codex.*可分享的摘要/);
      await evaluate('setValue("[data-board-comment]","保护草稿")');
      await click("刷新");
      await wait('!q(".cb-frame").inert');
      assert.equal(await evaluate('q("[data-board-comment]").value'),"保护草稿");
      await evaluate('setValue("[data-board-comment]","")');
      await click("成员与设备");
      await wait('findButton("邀请新成员")');
      await click("邀请新成员");
      await wait('findButton("复制一次性码")');
      await fits();
      await click("任务看板");
      await wait('q(".cb-card")');
      await click("＋ 新任务");
      await evaluate('setValue("[data-task-title]","尚未发布")');
      await click("新建或加入");
      await evaluate('["临时看板","周","便携"].forEach((v,i)=>setValue(q(".cb-pane").querySelectorAll("input")[i],v))');
      await click("创建本机看板");
      await wait('q(".cb-summary h2")?.textContent==="临时看板"');
      assert.equal(await evaluate('q("[data-task-title]").value'),"");
      await evaluate('setValue(q(".cb-top").querySelectorAll("select")[1],q(".cb-top").querySelectorAll("select")[1].options[0].value)');
      await wait('!q(".cb-frame").inert && q(".cb-card")');
      assert.equal(await evaluate('q("[data-task-title]").value'),"尚未发布");
      await evaluate('setValue("[data-task-title]","")');
      await click("关闭");
      const run=collaboration=>invoke("app_project_relay",{project_id:"pilot",collaboration});
      const {registration,connections:[{binding}]}=await run({op:"list"});
      const {board}=await run({op:"sync",registration,binding});
      assert.equal(board.posts.length,1);
      assert.equal(board.posts[0].text,"可分享的摘要");
      assert.equal(board.cards[0].status,"working");
      assert.equal(board.invites.length,1);
      assert.equal((await workOrders.list({scope:"all"})).length,0);
    });
}

test("two isolated desktop profiles register, join, keep a draft during sync and adopt a teammate's suggestion",
  {skip:!canInspect && "requires headless Chrome and native WebSocket",timeout:75000},async t=>{
    const base=await mkdtemp(path.join(tmpdir(),"bridge-two-desktops-"));
    const bundle=await build({entryPoints:["src/ui/mock-snapshot.ts"],bundle:true,format:"iife",globalName:"data",write:false});
    const sandbox=vm.createContext({});
    vm.runInContext(bundle.outputFiles[0].text,sandbox);
    const snapshot=sandbox.data.MOCK_SNAPSHOT;
    snapshot.registeredProjects=[];snapshot.overseerThreads=[];
    const services=[];
    t.after(async()=>{
      for(const svc of services) {
        await closeBoardListeners(svc.store);
        await svc.dispose({abortActive:true});
      }
      await rm(base,{recursive:true,force:true,maxRetries:5});
    });
    const open=async mode=>{
      const dir=path.join(base,mode+"-data"),pickPath=path.join(base,mode+"-project");
      await mkdir(pickPath);await mkdir(dir);
      const service=new JobService(dir,{autoStart:false});
      services.push(service);
      const app=createAppService({store:service.store,jobService:service,desktop:true,
        workOrders:new WorkOrderStore(dir),engine:{},overseer:{}});
      const invoke=(name,args)=>{
        assert.equal(name,"app_project_relay");
        return app.invokeAppTool(name,args);
      };
      const {evaluate,wait}=await openBrowser(t,{mode,width:800,height:720,snapshot,pickPath,invoke});
      const click=async label=>{
        const ref='findButton('+JSON.stringify(label)+')';
        await wait(ref+' && !q(".cb-frame").inert');
        await evaluate(ref+".click()");
        await wait('!q(".cb-frame").inert');
      };
      const button=(mode==="studio"?"#studio-shell":"#classic-shell")+" [data-collaboration-open]";
      await wait('document.querySelector("'+button+'")?.getClientRects().length');
      await evaluate('document.querySelector("'+button+'").click()');
      await click("选择目录");
      await evaluate('setValue(".cb-pane input","local-'+mode+'")');
      await click("仅在本机登记");
      await wait('findButton("创建本机看板")');
      return {evaluate,wait,click};
    };
    const host=await open("studio");
    await host.evaluate('["测试同步","赵","工作站"].forEach((v,i)=>setValue(q(".cb-pane").querySelectorAll("input")[i],v))');
    await host.click("创建本机看板");
    await host.evaluate('setValue("[data-task-title]","刷新看板")');
    await host.click("添加到待认领");
    await host.click("成员与设备");
    const temp=createServer();
    temp.listen(0,"127.0.0.1");await once(temp,"listening");
    const port=temp.address().port;
    await new Promise(resolve=>temp.close(resolve));
    await host.evaluate('setValue("input[type=number]","'+port+'")');
    await host.click("开启本机连接");
    await host.click("邀请新成员");
    const invite=await host.evaluate('q("textarea[readonly]").value');
    const peer=await open("classic");
    const values=["http://127.0.0.1:"+port,invite,"王","书房"];
    await peer.evaluate(JSON.stringify(values)+'.forEach((v,i)=>setValue(q(".cb-pane:nth-child(2)").querySelectorAll("input")[i],v))');
    await peer.click("连接已有看板");
    await peer.wait('q(".cb-card")');
    await host.click("任务看板");
    for(const browser of [host,peer]) {
      await browser.evaluate('q(".cb-card").click()');
      await browser.wait('q("[data-board-comment]")');
    }
    await host.evaluate('setValue("[data-board-comment]","正在输入");q("[data-board-comment]").focus()');
    await peer.evaluate('setValue(".cb-editors .select","suggestion");setValue("[data-board-comment]","换机测试")');
    await peer.click("发布到看板");
    await host.wait('q(".cb-sync").textContent.includes("有更新")');
    assert.equal(await host.evaluate('q("[data-board-comment]").value'),"正在输入");
    await host.click("刷新");
    assert.equal(await host.evaluate('q("[data-board-comment]").value'),"正在输入");
    await host.click("处理");
    await host.evaluate('setValue(".cb-post textarea","加入验收范围")');
    await host.click("采纳");
    await peer.click("刷新");
    await peer.click("决定");
    assert.match(await peer.evaluate('q(".cb-post").textContent'),/赵.*已采纳.*王.*换机测试.*加入验收范围/);
    await peer.click("‹ 看板");
    assert.match(await peer.evaluate('q(".cb-activity").textContent'),/加入验收范围/);
    await peer.click("待回应");
    assert.equal(await peer.evaluate('q(".cb-activity-item")'),null);
    await host.click("成员与设备");
    await host.evaluate('window.confirm=()=>true;void 0');
    await host.click("移除成员");
    await peer.click("刷新");
    assert.equal(await peer.evaluate('q(".cb-card")'),null);
    assert.match(await peer.evaluate('q(".harness-message").textContent'),/撤销/);
  });
