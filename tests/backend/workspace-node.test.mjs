import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {boardRepository} from "../fixtures/board-repository.mjs";
import {registerNode} from "../fixtures/workspace-node.mjs";
import {startWorkspaceNode} from "../../src/backend/workspace-service.mjs";
import {folder,stateFile} from "../../src/backend/workspace-node.mjs";
import {readJSON,atomicJSON} from "../../src/backend/storage.mjs";
import {digest} from "../../src/backend/harness-profile.mjs";

test("node pins registered build and model adapters, denies missing permission and reports actual node receipts",async t=>{
  const f=await setup(t);
  const {a,config,write,create,space}=await registerNode(f,f.host);
  const entry=path.join(f.temp,"fake.mjs");
  const body='let input="";for await(const data of process.stdin) input+=data;const job=JSON.parse(input);console.log(job.action);console.log("BRIDGE_USAGE 21");';
  await fs.writeFile(entry,body);
  const adapter={entry,sha256:digest(body),commits:[create.commit]};
  config.adapters={build:adapter,codex:adapter};
  config.gpu="simulated-gpu";
  await write();
  const view=await a.request(create);
  assert.equal(view.os,process.platform);
  assert.equal(view.free,1);
  assert.ok(!view.actions.includes("codex"));
  const plan={kind:"run",space,check:"codex",request:randomUUID(),commit:create.commit,seconds:20,task:"fixture",maxTokens:25};
  await assert.rejects(a.request(plan),/模型许可/);
  config.grants[0].rights.push("models");
  await write();
  await assert.rejects(a.request({...plan,check:"agy"}),/适配器许可/);
  const {job}=await a.request(plan);
  const result=await waitFor(a,job.id,["passed"]);
  assert.equal(result.node,config.node);
  assert.equal(result.tokens,21);
  assert.equal(result.task,undefined);
  await fs.writeFile(entry,body+"\n");
  await assert.rejects(a.request({...plan,check:"build",request:randomUUID()}),/版本待复核/);
});

async function setup(t,withTest=false) {
  const f=await boardRepository(t);
  if(withTest) {
    await fs.writeFile(path.join(f.host.root,"sample.test.mjs"),
      'import test from "node:test";test("sample",async()=>{console.log("marker");await new Promise(r=>setTimeout(r,12000));});\n');
    f.host.git("add","sample.test.mjs");
    f.host.git("commit","-qm","sample");
    f.host.git("push","origin","main");
  }
  await f.host.write("move",{card:f.card.id,version:1,action:"claim"});
  await f.host.bind();
  return f;
}
async function waitFor(a,id,states) {
  for(let i=0;i<150;i++) {
    const {job}=await a.request({kind:"read",job:id,offset:0});
    if(states.includes(job.status)) return job;
    await delay(100);
  }
  assert.fail(JSON.stringify((await a.request({kind:"status"})).jobs));
}

test("long adapter logs retain a bounded prefix and report the final usage separately",async t=>{
  const f=await setup(t);
  const {a,config,write,create,space,dir}=await registerNode(f,f.host);
  const entry=path.join(f.temp,"verbose.mjs");
  const body=[
    'let input="";for await(const data of process.stdin) input+=data;',
    'const task=JSON.parse(input).task;',
    'process.stdout.write("x".repeat(1024*1024+513)+"\\nBRIDGE_USAGE 21\\n");',
    'if(task==="extra") process.stdout.write("continued\\n");',
  ].join("\n");
  await fs.writeFile(entry,body);
  config.adapters={codex:{entry,sha256:digest(body),commits:[create.commit]}};
  config.grants[0].rights.push("models");
  await write();
  const {instance}=await a.request(create);
  for(const task of ["final","extra"]) {
    const request=randomUUID();
    const {job}=await a.request({kind:"run",space,instance,request,check:"codex",commit:create.commit,seconds:30,task,maxTokens:25});
    const end=await waitFor(a,job.id,["passed"]);
    assert.equal(end.truncated,true);
    assert.equal(end.tokens,task==="final"?21:null);
    const bytes=1024*1024;
    assert.equal(end.bytes,bytes);
    assert.equal(end.totalBytes,bytes+513+Buffer.byteLength("\nBRIDGE_USAGE 21\n"+(task==="extra"?"continued\n":"")));
    const file=path.join(dir,job.id+".log");
    assert.equal((await fs.stat(file)).size,bytes);
    const last=await a.request({kind:"read",instance,job:job.id,offset:bytes-2});
    assert.equal(Buffer.from(last.log,"base64").toString(),"xx");
    assert.equal(last.next,bytes);
    assert.equal(last.jobs,undefined);
    await fs.truncate(file,20);
    assert.equal((await a.request({kind:"read",instance,job:job.id,offset:0})).incomplete,true);
  }
});

test("a negotiated job lookup and log read return only the original request across a listener restart",async t=>{
  const f=await setup(t);
  const {a,create,space,dir,connect,config,write}=await registerNode(f,f.host);
  const {instance}=await a.request(create);
  const request=randomUUID();
  const {job}=await a.request({kind:"run",space,commit:create.commit,request,check:"diff",seconds:30,instance});
  await waitFor(a,job.id,["passed"]);
  const file=stateFile(dir),state=await readJSON(file);
  for(let i=0;i<100;i++) state.jobs.push({...state.jobs[0],id:randomUUID(),request:randomUUID()});
  await atomicJSON(file,state);
  const watch={kind:"watch",instance,request};
  const invoke=action=>f.host.code("node",{action});
  for(let i=0;i<2;i++) {
    const listener=await startWorkspaceNode(dir);
    try {
      await connect(listener.port,f.host,a);
      const all=await invoke({kind:"status"});
      assert.equal(all.jobs.length,101);
      assert.ok(all.features.includes("jobWatch"));
      const one=await invoke(watch);
      assert.equal(one.job.id,job.id);
      assert.equal(one.jobs,undefined);
      assert.equal(one.spaces,undefined);
      assert.ok(JSON.stringify(one).length<JSON.stringify(all).length/30);
      assert.equal((await invoke({...watch,request:randomUUID()})).job,null);
      const legacy=await invoke({kind:"read",job:job.id,offset:0});
      assert.equal(legacy.jobs.length,101);
      await assert.rejects(invoke({...watch,instance:randomUUID()}),/登记已变化/);
    } finally {await listener.close();}
  }
  config.grants=[];
  await write();
  await assert.rejects(a.request(watch),/授权/);
});

test("interrupted creation keeps files and quota until a local administrator confirms an empty slot",async t=>{
  const f=await setup(t);
  const {dir,create,space,a,config,write}=await registerNode(f,f.host);
  const script=fileURLToPath(new URL("../../scripts/workspace-node.mjs",import.meta.url));
  const recover=(...args)=>JSON.parse(execFileSync(process.execPath,[script,"recover-creation",dir,space,...args],
    {windowsHide:true,encoding:"utf8",stdio:"pipe"}));
  const root=folder(dir,space);
  await fs.mkdir(root,{recursive:true});
  await fs.writeFile(path.join(root,"keep.txt"),"keep");
  await assert.rejects(a.request(create),/EEXIST/);
  assert.equal((await a.request({kind:"status"})).spaces[0].status,"creating");
  await assert.rejects(a.request(create),/创建未确认/);
  const next={...create,request:randomUUID()};
  await assert.rejects(a.request(next),/上限/);
  await assert.rejects(a.request({kind:"recover-creation",space}));
  assert.throws(()=>recover(),/目录仍存在/);
  const backup=path.join(f.temp,"manual-backup");
  await fs.rename(root,backup);
  const preview=recover();
  assert.equal(preview.space,space);
  assert.equal(preview.commit,create.commit);
  assert.equal((await readJSON(stateFile(dir))).spaces[0].status,"creating");
  config.maxBytes++;
  await write();
  assert.throws(()=>recover("--confirm",preview.confirm),/预览已变化/);
  const {confirm}=recover();
  await fs.mkdir(root);
  assert.throws(()=>recover("--confirm",confirm),/目录仍存在/);
  await fs.rmdir(root);
  const snapshot=await readJSON(stateFile(dir));
  await atomicJSON(stateFile(dir),{...snapshot,jobs:[{space,status:"unknown"}]});
  assert.throws(()=>recover(),/作业/);
  await atomicJSON(stateFile(dir),snapshot);
  assert.equal(recover("--confirm",confirm).status,"closed");
  assert.equal((await readJSON(stateFile(dir))).audit.at(-1).kind,"recover-creation");
  assert.throws(()=>recover("--confirm",confirm),/创建中断/);
  await assert.rejects(a.request(create),/已关闭/);
  assert.equal((await a.request(next)).space,next.request);
  assert.equal(await fs.readFile(path.join(backup,"keep.txt"),"utf8"),"keep");
});

test("private node scope, independent Git copies, quota, clean archive, grant removal and branch delivery",async t=>{
  const f=await setup(t);
  const peer=await f.join();
  await peer.bind();
  const one=await registerNode(f,f.host),two=await registerNode(f,peer);
  const {a,config,write,create,space,dir}=one;
  await assert.rejects(a.request(create,{member:two.scope.member}),/授权/);
  await assert.rejects(a.request({...create,path:f.temp}));
  await assert.rejects(a.request({kind:"shell",command:"echo"}));
  const node=await startWorkspaceNode(dir);
  try {
    const invoke=action=>f.host.code("node",{action});
    await assert.rejects(invoke(create),/尚未/);
    await one.connect(node.port,f.host,a);
    await assert.rejects(f.host.code("node",{expected:randomUUID(),action:create}),/执行节点已变化/);
    assert.equal((await a.request({kind:"status"})).spaces.length,0);
    assert.equal((await invoke(create)).space,space);
    assert.equal((await invoke(create)).spaces.length,1);
    await assert.rejects(invoke({...create,request:randomUUID()}),/上限/);
    assert.equal((await two.a.request(two.create)).space,two.space);
    await assert.rejects(two.a.request({kind:"inspect",space}),/就绪/);
    const file=path.join(folder(dir,space),"code.txt");
    const inspect=async()=>(await a.request({kind:"inspect",space})).detail;
    const {confirm}=await inspect();
    await fs.writeFile(file,"private\n");
    assert.equal((await fs.readFile(path.join(folder(two.dir,two.space),"code.txt"),"utf8")).trim(),"base");
    await assert.rejects(a.request({kind:"archive",space,confirm}),/修改/);
    const root=folder(dir,space);
    f.run(root,"-c","user.name=test","-c","user.email=test@example.invalid","commit","-am","ready");
    const d=await inspect();
    await assert.rejects(a.request({kind:"archive",space,confirm:d.confirm}),/交付/);
    const out=await a.request({kind:"deliver",space,confirm:d.confirm,branch:"bridge/node"});
    assert.equal(out.spaces[0].delivered,f.run(f.remote,"rev-parse","bridge/node"));
    const archive={kind:"archive",space,confirm:(await inspect()).confirm};
    const reserved=path.join(dir,"archive",space);
    await fs.mkdir(reserved,{recursive:true});
    await assert.rejects(a.request(archive),/保留目录已存在/);
    assert.equal(await fs.readFile(file,"utf8"),"private\n");
    await fs.rmdir(reserved);
    await a.request(archive);
    await assert.rejects(a.request(create),/已关闭/);
    assert.equal(await fs.readFile(path.join(dir,"archive",space,"code.txt"),"utf8"),"private\n");
    config.grants=[];
    await write();
    await assert.rejects(invoke({kind:"status"}),/授权/);
    assert.equal((await f.host.code("inspect")).linked,true);
  } finally {await node.close();}
});

test("publishing a node check revalidates its exact commit and authority without sharing node metadata",{timeout:120000},async t=>{
  const f=await setup(t);
  const {host}=f;
  const {dir,a,connect,create,space,config,write}=await registerNode(f,host);
  const listener=await startWorkspaceNode(dir);
  try {
    await connect(listener.port,host,a);
    const {instance}=await a.request(create);
    const root=folder(dir,space);
    await fs.writeFile(path.join(root,"code.txt"),"tested\n");
    f.run(root,"-c","user.name=test","-c","user.email=test@example.invalid","commit","-m","fixture","--","code.txt");
    const {detail}=await a.request({kind:"inspect",space});
    assert.equal(f.run(root,"diff","--name-only",create.commit,"HEAD","--"),"code.txt");
    const commit=detail.head,branch="bridge/checked",request=randomUUID();
    const {job}=await a.request({kind:"run",instance,space,commit,check:"diff",request,seconds:30});
    const done=await waitFor(a,job.id,["passed","failed"]);
    assert.equal(done.exit,0);
    await a.request({kind:"deliver",space,confirm:detail.confirm,branch});
    host.git("fetch","origin","refs/heads/"+branch);
    const nodeReceipt={node:config.node,instance,job:job.id,request};
    const plan={kind:"publish",branch,commit,remote:"origin",summary:"review",tests:"manual note",nodeReceipt};
    const packet={plan,request:randomUUID()};
    const wrong=host.git("commit-tree",commit+"^{tree}","-p",create.commit,"-m","different commit");
    await assert.rejects(host.code("preview",{...packet,plan:{...plan,remote:undefined,commit:wrong}}),/回执/);
    const {confirm,details}=await host.code("preview",packet);
    assert.match(details.tests,/diff · passed · 退出码 0/);
    assert.ok(details.tests.includes(job.id) && details.tests.includes(commit));
    const grants=config.grants;
    config.grants=[];
    await write();
    await assert.rejects(host.code("apply",{...packet,confirm}),/授权/);
    assert.equal((await host.code("inspect")).code.deliveries.length,0);
    config.grants=grants;
    await write();
    const fresh=await host.code("preview",packet);
    await host.code("apply",{...packet,confirm:fresh.confirm});
    const deliveries=(await host.code("inspect")).code.deliveries;
    assert.equal(deliveries.length,1);
    assert.equal(deliveries[0].tests,details.tests);
    assert.match(deliveries[0].tests,/manual note/);
    for(const value of [config.node,instance,space,request,dir,a.key])
      assert.equal(JSON.stringify(deliveries).includes(value),false);
    assert.equal((await a.request({kind:"status"})).jobs.length,1);
  } finally {await listener.close();}
});

test("persisted server check survives lost receipt and service restart, one controller takes over and cancels",async t=>{
  const f=await setup(t,true);
  const {a,others:[b,c],space,create,dir,connect}=await registerNode(f,f.host,[randomUUID(),randomUUID()]);
  const invoke=action=>f.host.code("node",{action});
  await a.request(create);
  const plan={kind:"run",space,commit:create.commit,check:"test",request:randomUUID(),seconds:30};
  const node=await startWorkspaceNode(dir);
  let id;
  try {
    await connect(node.port,f.host,a);
    id=(await invoke(plan)).job.id;
  } finally {await node.close();}
  const next=await startWorkspaceNode(dir);
  try {
    await connect(next.port,f.host,a);
    assert.equal((await invoke(plan)).job.id,id);
    await assert.rejects(a.request({...plan,seconds:20}),/内容/);
    await waitFor(b,id,["running"]);
    const take={kind:"take",job:id,epoch:1};
    const results=await Promise.allSettled([b.request(take),c.request(take)]);
    assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
    const owner=results[0].status==="fulfilled"?b:c;
    const cancel={kind:"cancel",job:id,epoch:2};
    await assert.rejects(a.request({...cancel,epoch:1}),/控制权/);
    await assert.rejects(a.request(cancel),/接管/);
    await owner.request(cancel);
    assert.equal((await waitFor(b,id,["cancelled"])).epoch,2);
    const data=await readJSON(stateFile(dir));
    assert.equal(data.jobs.length,1);
    assert.equal(data.jobs[0].status,"cancelled");
  } finally {await next.close();}
});

test("fixed checks bind logs to tested revision and honor budgets and uncertain recovery",async t=>{
  const f=await setup(t);
  const {a,space,create,dir,config,write}=await registerNode(f,f.host);
  await a.request(create);
  const run={kind:"run",space,commit:create.commit,check:"diff",request:randomUUID(),seconds:20};
  await assert.rejects(a.request({...run,seconds:31}),/预算/);
  const {job}=await a.request(run);
  const done=await waitFor(a,job.id,["passed"]);
  assert.equal(done.exit,0);
  assert.equal(done.commit,create.commit);
  assert.equal(done.unchanged,true);
  const read=await a.request({kind:"read",job:job.id,offset:0});
  assert.equal(read.next,read.length);
  const state=await readJSON(stateFile(dir));
  state.jobs[0].status="running";
  state.jobs[0].heartbeat=0;
  await atomicJSON(stateFile(dir),state);
  assert.equal((await a.request(run)).job.status,"unknown");
  await assert.rejects(a.request({...run,request:randomUUID()}),/待核对/);
  config.grants[0].rights=["view"];
  await write();
  await assert.rejects(a.request(run),/授权/);
});

test("node streams bounded log increments and stops when a running device loses permission",async t=>{
  const f=await setup(t,true);
  const {a,space,create,config,write}=await registerNode(f,f.host);
  await a.request(create);
  const plan={kind:"run",space,commit:create.commit,check:"test",request:randomUUID(),seconds:30};
  const {job}=await a.request(plan);
  const read=offset=>a.request({kind:"read",job:job.id,offset});
  await waitFor(a,job.id,["running"]);
  let out=await read(0);
  for(let i=0;i<45 && !out.next;i++) {await delay(100);out=await read(0);}
  config.grants[0].rights=["view"];
  await write();
  const end=await waitFor(a,job.id,["revoked"]);
  assert.ok(out.next>0);
  assert.equal(Buffer.from(out.log,"base64").length,out.next);
  const tail=await read(out.next);
  assert.equal(tail.next,end.bytes);
  assert.equal(tail.next-out.next,Buffer.from(tail.log,"base64").length);
  await assert.rejects(read(end.bytes+1),/日志位置/);
});
