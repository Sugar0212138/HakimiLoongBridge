import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs/promises";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {build} from "esbuild";
import {boardRepository} from "../fixtures/board-repository.mjs";
import {objectives} from "../fixtures/objectives.mjs";
import {atomicJSON,readJSON} from "../../src/backend/storage.mjs";
import {stateFile} from "../../src/backend/workspace-node.mjs";
import {workflowSample} from "../fixtures/objective-samples.mjs";
import {registerNode} from "../fixtures/workspace-node.mjs";
import {configureHarness} from "../../src/backend/harness-profile.mjs";
import {startWorkspaceNode} from "../../src/backend/workspace-service.mjs";
import {openBrowser,canInspect} from "../fixtures/board-browser.mjs";

async function openBoard(t,mode,host,onCall) {
  const bundle=await build({entryPoints:["src/ui/mock-snapshot.ts"],bundle:true,format:"iife",globalName:"data",write:false});
  const scope=vm.createContext({});
  vm.runInContext(bundle.outputFiles[0].text,scope);
  const snapshot=scope.data.MOCK_SNAPSHOT;
  snapshot.registeredProjects=["pilot"];
  snapshot.overseerThreads=[];
  const invoke=(name,args)=>{
    onCall?.(args?.collaboration?.action);
    return host.app.invokeAppTool(name,args);
  };
  const {evaluate,wait}=await openBrowser(t,{mode,width:880,height:820,invoke,snapshot});
  const click=async label=>{
    const ref="findButton("+JSON.stringify(label)+")";
    await wait(ref+' && !q(".cb-frame").inert');
    await evaluate(ref+".click()");
  };
  const selector='document.querySelector("#'+mode+'-shell [data-collaboration-open]")';
  await wait(selector+'?.getClientRects().length');
  await evaluate(selector+'.click()');
  await wait('q(".cb-card")');
  return {evaluate,wait,click};
}

for(const mode of ["classic","studio"])test(mode+" N07 placement is opt-in, explicitly pinned, and reversible without arming",
  {skip:!canInspect&&"requires isolated browser",timeout:120000},async t=>{
    const {host}=await boardRepository(t);
    const source={id:randomUUID(),node:randomUUID(),available:true,location:"server",alias:"host",paths:[],commit:"a".repeat(40)};
    const goal={id:randomUUID(),goal:"test",purpose:"other",requirements:["pass"],history:[],revision:randomUUID(),
      sources:[source],pending:[],controller:"agy"};
    const other=randomUUID(),space=randomUUID(),ops=[];
    const simulated={app:{invokeAppTool(name,args){
      const a=args?.collaboration?.action;
      if(args?.collaboration?.op!=="objective")return host.app.invokeAppTool(name,args);
      ops.push(a.kind);
      if(a.kind==="list")return [goal];
      if(a.kind==="view")return goal;
      if(a.kind==="recommend")return {chosen:other,rows:[{source:other,alias:"fast",space,instance:randomUUID(),
        cores:4,memoryMiB:4096,duration:120,queue:20,reason:"recent runs"}]};
      throw Error(a.kind);
    }}};
    const {evaluate,wait,click}=await openBoard(t,mode,simulated);
    await click("工作空间");
    await wait('findButton("核对候选节点")');
    assert.ok(!ops.includes("recommend"));
    await evaluate('setValue(q(\'select[aria-label="动作"]\'),"diff")');
    await click("核对候选节点");
    await click("固定到此副本");
    const value='q(\'input[placeholder="已创建的节点副本编号"]\').value';
    assert.equal(await evaluate(value),space);
    await click("恢复原来源手选");
    assert.equal(await evaluate(value),"");
    assert.ok(!ops.includes("arm"));
    assert.deepEqual(await evaluate("window.testErrors"),[]);
  });

test("the board resumes a split UTF-8 log by byte, reports gaps and marks an offline source",
  {skip:!canInspect && "requires isolated browser",timeout:120000},async t=>{
    const f=await objectives(t);
    const {host,card,attach}=f;
    await host.write("move",{card:card.id,version:1,action:"claim"});
    await host.bind();
    const {dir,a,create,space,connect,config}=await registerNode(f,host);
    const branch="bridge/verified";
    host.git("switch","-c",branch);
    await fs.writeFile(path.join(host.root,"code.txt"),"checked\n");
    host.git("commit","-am","sample");
    const commit=host.git("rev-parse","HEAD");
    host.git("push","origin",branch);
    host.git("switch","main");
    const {instance}=await a.request({...create,branch,commit});
    const id=randomUUID(),file=path.join(dir,id+".log"),data="x".repeat(16383)+"汉字尾段";
    const state=await readJSON(stateFile(dir));
    state.jobs.push({space,id,commit,node:config.node,ended:Date.now(),request:randomUUID(),status:"passed",check:"test",seconds:30,exit:0,
      bytes:Buffer.byteLength(data),totalBytes:Buffer.byteLength(data)+99,truncated:true,unchanged:true,device:a.id,epoch:1});
    await fs.writeFile(file,data);
    await atomicJSON(stateFile(dir),state);
    const reads=[];
    const {evaluate,wait,click}=await openBoard(t,"studio",host,p=>{
      if(p?.op==="node" && p.action?.kind==="read") reads.push(p.action);
    });
    const node=await startWorkspaceNode(dir);
    try {
      await connect(node.port,host,a);
      await attach(host.id,"sample",{location:"server",board:{binding:host.binding,card:card.id}});
      await evaluate('q(".cb-card").click()');
      await click("代码 · 核对本机仓库");
      await wait('q(\'select[aria-label="执行位置"]\')');
      await evaluate('const where=q(\'select[aria-label="执行位置"]\');where.value="server";where.dispatchEvent(new Event("change"));');
      await click("核对服务器");
      await click("读取后续日志");
      await wait('q(".cb-task").textContent.includes("已读至 16383")');
      await click("核对服务器");
      await click("读取后续日志");
      await wait('q(".cb-task").textContent.includes("汉字尾段")');
      assert.doesNotMatch(await evaluate('q(".cb-task").textContent'),/�|x{10}/);
      assert.match(await evaluate('q(".cb-task").textContent'),/未保存 99 B/);
      assert.doesNotMatch(await evaluate('localStorage.getItem("bridge.workspace.logPositions.v1")'),/汉字尾段|x{10}/);
      await click("填入交付预览");
      await evaluate('setValue(\'textarea[placeholder="要分享的改动概况"]\',"checked")');
      await click("预览发布");
      await wait('findButton("确认发布交付")');
      const report=await evaluate('findButton("确认发布交付").parentElement.textContent');
      assert.match(report,/发布端核对节点 · test · passed · 退出码 0/);
      assert.ok(report.includes(id) && report.includes(commit) && !report.includes(instance));
      await click("移除节点回执");
      assert.equal(await evaluate('!!findButton("确认发布交付")'),false);
      assert.equal((await host.code("inspect")).code.deliveries.length,0);
      await fs.truncate(file,4);
      await click("从头读取日志");
      await wait('q(".cb-task").textContent.includes("日志文件与回执不符")');
      assert.deepEqual(reads.map(p=>p.offset),[0,16383,0]);
      assert.ok(reads.every(p=>p.instance===instance && p.job===id));
    } finally {await node.close();}
    await click("工作空间");
    await wait('q(".cb-main").textContent.includes("节点离线 · 上次已知")');
    assert.deepEqual(await evaluate("window.testErrors"),[]);
  });

test("card reports whitespace from the first delivery even when the trial tree merges",
  {skip:!canInspect && "requires isolated browser",timeout:120000},async t=>{
    const {host,card}=await boardRepository(t);
    await host.write("move",{card:card.id,version:1,action:"claim"});
    const baseline=(await host.bind()).code.baseline;
    for(const [name,file,text] of [["left","code.txt","extra   "],["right","other.txt","clean"]]) {
      const branch="bridge/"+name;
      host.git("switch","-c",branch,"main");
      await fs.writeFile(path.join(host.root,file),text+"\n");
      host.git("commit","-am",name);
      host.git("push","origin",branch);
      const request=randomUUID();
      const plan={kind:"publish",remote:"origin",branch,commit:host.git("rev-parse","HEAD"),summary:name,tests:"none"};
      const {confirm}=await host.code("preview",{plan,request});
      await host.code("apply",{plan,request,confirm});
    }
    host.git("switch","main");
    const {evaluate,wait,click}=await openBoard(t,"studio",host);
    await evaluate('q(".cb-card").click()');
    await click("代码 · 核对本机仓库");
    await click("预览试合并");
    await click("确认试合并");
    await wait('q(".cb-task").textContent.includes("可合并，空白检查未通过，尚未写回")');
    assert.equal(host.git("rev-parse","HEAD"),baseline);
    assert.deepEqual(await evaluate("window.testErrors"),[]);
  });

for(const mode of ["classic","studio"]) test(mode+" card code panel previews real selected contents and does not push on commit",
  {skip:!canInspect && "requires isolated browser",timeout:90000},async t=>{
    const repo=await boardRepository(t);
    const {host,card}=repo;
    await host.write("move",{card:card.id,version:1,action:"claim"});
    const {evaluate,wait,click}=await openBoard(t,mode,host);
    await evaluate('q(".cb-card").click()');
    await click("代码 · 核对本机仓库");
    await click("确认设置基线");
    await wait('findButton("预览提交") && !q(".cb-frame").inert');
    const fixture=await registerNode(repo,host);
    await fs.mkdir(path.join(fixture.dir,"trees",fixture.space),{recursive:true});
    await assert.rejects(fixture.a.request(fixture.create),/EEXIST/);
    const server=await startWorkspaceNode(fixture.dir);
    try {
      await fixture.connect(server.port,host,fixture.a);
      await evaluate('const where=q(\'select[aria-label="执行位置"]\');where.value="server";where.dispatchEvent(new Event("change"));');
      await click("核对服务器");
      await wait('findButton("同步到独立副本")');
      assert.match(await evaluate('q(".cb-task").textContent'),/simulation/);
      assert.match(await evaluate('q(".cb-task").textContent'),/recover-creation/);
      await evaluate('where.value="local";where.dispatchEvent(new Event("change"))');
    } finally {await server.close();}
    await fs.writeFile(path.join(host.root,"code.txt"),"one change\n");
    await evaluate('q(".cb-task details").open=true; setValue(q(".cb-task details textarea"),"code.txt"); setValue(q(".cb-task details input"),"new change")');
    await click("预览提交");
    await wait('findButton("确认提交到新分支")');
    assert.match(await evaluate('q(".cb-task").textContent'),/one change/);
    await click("确认提交到新分支");
    await wait('q(".cb-task").textContent.includes("已在本机提交")');
    assert.equal(host.git("ls-remote","--heads","origin","refs/heads/bridge/*"),"");
    await configureHarness(host.dir,host.id,{workspace:true});
    await click("工作空间");
    await wait('findButton("创建工作空间") && !q(".cb-frame").inert');
    await evaluate('setValue(\'input[placeholder="本机目标"]\',"career fixture");setValue(\'textarea[placeholder="每行一项验收要求"]\',"CUDA")');
    await click("创建工作空间");
    await click("核对来源与缺口");
    await wait('q(".cb-main").textContent.includes("缺少证据")');
    assert.deepEqual(await evaluate("window.testErrors"),[]);
    await click("关闭");
  });

for(const [mode,purpose] of [["classic","career"],["studio","research"]]) test(mode+" "+purpose+
  " traces each original version on demand and replaces revoked details",
  {skip:!canInspect && "requires isolated browser",timeout:90000},async t=>{
    const {host,act,specs,approve,change}=await workflowSample(t,purpose);
    const refs=[];
    for(const spec of specs) refs.push((await approve(spec)).reference);
    if(purpose==="research") {
      const preview=await act("paper",change(refs));
      await act("adopt",{...change(refs),confirm:preview.confirm});
    }
    const traces=[];
    const {evaluate,wait,click}=await openBoard(t,mode,host,a=>{
      if(a?.kind==="trace") traces.push(a.reference);
    });
    await click("工作空间");
    await click("核对来源与缺口");
    if(purpose==="career") {
      const button="确认归属与范围并生成草稿";
      await wait('findButton("'+button+'") && !q(".cb-frame").inert');
      await evaluate('findButton("'+button+'").closest("section").querySelectorAll("input[type=checkbox]").forEach(c=>c.click())');
      await click(button);
    } else {
      await click("查看写入与交付记录");
    }
    await wait('findButton("核对结论依据") && !q(".cb-frame").inert');
    assert.deepEqual(traces,[]);
    const trail='findButton("核对结论依据").parentElement.textContent';
    const lookup=async()=>{
      await click("核对结论依据");
      await wait('!q(".cb-frame").inert');
      return evaluate(trail);
    };
    const first=await lookup();
    assert.deepEqual(traces,refs.slice(0,2));
    const original=await act("trace",{reference:refs[0]});
    assert.ok(first.includes(original.version) && first.includes(original.commit));
    assert.match(first,/L1–1/);
    assert.match(first,purpose==="career"?/review 3/:/回执 log-1/);
    if(purpose==="research") {
      assert.ok(first.includes(original.measurement.input));
      assert.match(first,/test compiler · median · 退出码 0/);
    }
    await act("revoke",{reference:refs[0]});
    const second=await lookup();
    assert.match(second,/已撤销/);
    assert.ok(!second.includes(original.version) && !second.includes(original.commit));
    assert.doesNotMatch(second,/review 3|回执 log-1/);
    assert.match(second,purpose==="career"?/Article/:/回执 log-2/);
    assert.deepEqual(traces,refs.slice(0,2).concat(refs.slice(0,2)));
    assert.deepEqual(await evaluate("window.testErrors"),[]);
    await click("关闭");
  });
