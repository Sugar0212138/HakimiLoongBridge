// Optional same-host acceptance. No user project, model, SSH or external listener.
import {spawn} from "node:child_process";
import assert from "node:assert/strict";
import path from "node:path";
import {createInterface} from "node:readline";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {atomicJSON} from "../src/backend/storage.mjs";
import {digest} from "../src/backend/harness-profile.mjs";
import {nodeAction} from "../src/backend/workspace-node.mjs";
import {contactWorkspace,startWorkspaceNode} from "../src/backend/workspace-service.mjs";
import {registerNode} from "../tests/fixtures/workspace-node.mjs";
import {objectives} from "../tests/fixtures/objectives.mjs";

const cleanup=[];
const t={after:fn=>cleanup.push(fn)};
async function serve() {
  if(process.platform!=="linux" || process.stdout.isTTY || process.stdin.isTTY) throw Error("fixture pipe required");
  const f=await objectives(t);
  await f.host.write("move",{card:f.card.id,version:1,action:"claim"});
  await f.host.bind();
  const {dir,scope,a,create}=await registerNode(f,f.host);
  const node=await startWorkspaceNode(dir);
  cleanup.push(()=>node.close());
  const idle=process.memoryUsage().rss;
  process.stdout.write(JSON.stringify({scope,device:a.id,port:node.port,key:a.key,create,idle})+"\n");
  const input=createInterface({input:process.stdin});
  for await(const line of input) {
    if(line==="exit") break;
    if(line==="rss") process.stdout.write(JSON.stringify({rss:process.memoryUsage().rss})+"\n");
  }
  input.close();
}
async function verify() {
  if(process.platform!=="win32") throw Error("请从 Windows 运行，需安装 Ubuntu-24.04 WSL");
  const f=await objectives(t);
  const child=spawn("wsl.exe",["-d","Ubuntu-24.04","--","bash","-lc","node scripts/verify-workspace-link.mjs --node"],
    {stdio:["pipe","pipe","inherit"],windowsHide:true});
  const exited=once(child,"close");
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  let first;
  try {
    const packet=await lines.next();
    if(packet.done) throw Error("Linux fixture closed");
    first=JSON.parse(packet.value);
    const {scope,device,port,key,create,idle}=first;
    const {room,member:me,card,repository,baseline}=scope;
    const {host,attach,citation,act}=f;
    const source=await attach("paper","docs");
    const spec=citation(source);
    const cold=await act("offer",spec),warm=await act("offer",spec);
    await atomicJSON(path.join(host.dir,"workspace-nodes",device+".json"),{key,port,node:scope.node});
    let bytes=0;
    const send=async action=>{
      const out=await contactWorkspace(host.dir,{device,room,me,card,code:{repository,baseline}},action);
      bytes+=Buffer.byteLength(JSON.stringify(action))+Buffer.byteLength(JSON.stringify(out));
      return out;
    };
    await delay(1200);
    const status=await send({kind:"status"});
    assert.equal(status.os,"linux");
    assert.ok(status.features.includes("cancelPending"));
    assert.ok(status.features.includes("jobWatch"));
    assert.ok(status.instance);
    const {space}=await send(create);
    const run=nodeAction.parse({kind:"run",space,request:randomUUID(),check:"diff",commit:baseline,seconds:30,instance:status.instance});
    const closeIntent=action=>send({kind:"cancelPending",space,request:action.request,
      instance:status.instance,inputHash:digest(action)});
    // Simulate a missing receipt and a delayed copy of a never-started run.
    const delayed={...run,request:randomUUID()};
    await closeIntent(delayed);
    const closed=await closeIntent(delayed);
    assert.deepEqual(closed.closed,{device,space,instance:status.instance,request:delayed.request,inputHash:digest(delayed)});
    await assert.rejects(send(delayed),/原请求已取消/);
    assert.equal((await send({kind:"status"})).jobs.length,0);
    const beforeRunBytes=bytes;
    const started=Date.now();
    const receipt=await send(run);
    child.stdin.write("rss\n");
    const running=JSON.parse((await lines.next()).value).rss;
    const retry=await send(run);
    assert.equal(retry.job.id,receipt.job.id);
    const watch={kind:"watch",request:run.request,instance:status.instance};
    const observed=await send(watch);
    assert.equal(observed.job.id,receipt.job.id);
    assert.equal(observed.jobs,undefined);
    let result=observed.job;
    for(let i=0;i<20 && ["reserved","running"].includes(result.status);i++) {
      await delay(500);
      result=(await send(watch)).job;
    }
    assert.equal(result.status,"passed");
    assert.equal(result.exit,0);
    assert.equal(result.commit,baseline);
    const log=await send({kind:"read",job:result.id,offset:0,instance:status.instance});
    assert.equal(log.job.id,result.id);
    assert.equal(log.incomplete,false);
    assert.equal(log.jobs,undefined);
    const last=await send({kind:"status"});
    assert.equal(last.jobs.length,1);
    const elapsedMs=Date.now()-started;
    const runBytes=bytes-beforeRunBytes;
    const registered=await closeIntent(run);
    assert.equal(registered.closed,undefined);
    assert.equal(registered.job.id,receipt.job.id);
    console.log(JSON.stringify({controller:process.platform,node:status.os,platform:status.architecture,
      nodeVersion:status.runtime,elapsedMs,durationMs:result.ended-result.started,
      recovery:{closedOnRetry:true,lateRunRejected:true,registeredJobRecovered:true},runBytes,
      watchReplyBytes:Buffer.byteLength(JSON.stringify(observed)),logBytes:log.length,
      jobs:1,exit:result.exit,modelCalls:0,reportedTokens:null,actionAndReplyBytes:bytes,
      serviceIdleRss:idle,serviceAfterDispatchRss:running,sourceReadBytes:[cold.bytesRead,warm.bytesRead],
      excerptReads:[cold.reads,warm.reads],cacheHits:[cold.cached,warm.cached]}));
  } finally {
    if(first) child.stdin.end("exit\n");
    else child.stdin.end();
    await exited;
  }
}
try {
  if(process.argv[2]==="--node") await serve();
  else await verify();
} finally {
  for(const fn of cleanup.reverse()) await fn();
}
