// Opt-in same-host acceptance with three temporary Bridge stores and a WSL worker.
// The only executable fixture is checked in here. No real repo, model or account.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import path from "node:path";
import {createInterface} from "node:readline";
import {setTimeout as delay} from "node:timers/promises";
import {boardRepository} from "../tests/fixtures/board-repository.mjs";
import {objectives} from "../tests/fixtures/objectives.mjs";
import {registerNode} from "../tests/fixtures/workspace-node.mjs";
import {roomId} from "../src/backend/collaboration-room.mjs";
import {configureHarness} from "../src/backend/harness-profile.mjs";
import {atomicJSON} from "../src/backend/storage.mjs";
import {startWorkspaceNode} from "../src/backend/workspace-service.mjs";

const cleanup=[];
const t={after:fn=>cleanup.push(fn)};
const repository={testScript:[
  'import test from "node:test";',
  'import assert from "node:assert/strict";',
  'import {readFile} from "node:fs/promises";',
  'test("team fixture", async()=>{',
  '  console.log("team-start");',
  '  await new Promise(resolve=>setTimeout(resolve,12000));',
  '  assert.equal((await readFile("code.txt","utf8")).trim(),"base");',
  '  console.log("team-end");',
  '});','',
].join("\n")};

async function serve() {
  if(process.platform!=="linux" || process.stdout.isTTY || process.stdin.isTTY) throw Error("fixture pipe required");
  const input=createInterface({input:process.stdin});
  const lines=input[Symbol.asyncIterator]();
  const request=JSON.parse((await lines.next()).value);
  const {room,member,device,second,card,project}=request;
  for(const id of [room,member,device,second,card,project]) roomId.parse(id);
  const f=await boardRepository(t,repository);
  const baseline=f.host.git("rev-parse","HEAD");
  assert.equal(baseline,request.baseline);
  const view={room,me:member,device,code:{repository:project,baseline}};
  const {dir,config,write,a,others:[b],create}=await registerNode({...f,card:{id:card}},{code:()=>view},[second]);
  let server=await startWorkspaceNode(dir);
  cleanup.push(()=>server.close());
  const reply=data=>process.stdout.write(JSON.stringify(data)+"\n");
  // Temporary credentials go only through this child's anonymous pipe.
  reply({port:server.port,node:config.node,first:a.key,second:b.key,create});
  for(;;) {
    const {value,done}=await lines.next();
    if(done || value==="exit") break;
    if(value==="restart") {
      const port=server.port;
      await server.close();
      server=await startWorkspaceNode(dir,port);
    } else if(value==="withdraw") {
      config.grants=config.grants.filter(g=>g.device!==device);
      await write();
    } else throw Error("unexpected fixture command");
    reply({ok:true});
  }
  input.close();
}

async function link(host,laptop,view) {
  const child=spawn("wsl.exe",["-d","Ubuntu-24.04","--","node","scripts/verify-workspace-team.mjs","--node"],
    {stdio:["pipe","pipe","inherit"],windowsHide:true});
  const exited=once(child,"close");
  cleanup.push(async()=>{child.stdin.end("exit\n");assert.equal((await exited)[0],0);});
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const send=async command=>{
    child.stdin.write(command+"\n");
    const packet=await lines.next();
    if(packet.done) throw Error("Linux fixture stopped");
    return JSON.parse(packet.value);
  };
  const {port,node,first,second,create}=await send(JSON.stringify({room:view.room,member:view.me,card:view.card,
    device:view.device,second:laptop.board.device,project:view.code.repository,baseline:view.code.baseline}));
  for(const [user,key] of [[host,first],[laptop,second]]) {
    await atomicJSON(path.join(user.dir,"workspace-nodes",user.board.device+".json"),{port,node,key});
  }
  await delay(1200);
  return {node,create,control:async action=>assert.ok((await send(action)).ok)};
}

async function publishFixture(peer,card) {
  // Model a separate, explicit manual publication. Evidence approval alone
  // only covers the member's local objective, never the entire room.
  await configureHarness(peer.dir,peer.id,{workspace:true});
  const call=action=>peer.app.invokeAppTool("app_project_relay",{project_id:peer.id,
    collaboration:{op:"objective",registration:peer.registration,action}});
  const {id,revision}=await call({kind:"new",id:randomUUID(),purpose:"career",goal:"private-peer-goal",requirements:["test"]});
  const act=(kind,args)=>call({kind,id,revision,...args});
  const spec={alias:"private-peer-source",project:peer.id,location:"local",input:"git",paths:["code.txt"],
    board:{binding:peer.binding,card}};
  const source=await act("bind",{...spec,confirm:(await act("preview",spec)).confirm});
  const fields={source:source.id,requirement:"test",question:"private-peer-question",path:"code.txt",start:1,
    type:"code",claim:"Confirmed the fixture input",limit:"No GPU measurement",shareQuote:false,expires:Date.now()+600000};
  const {reference}=await act("approve",{...fields,confirm:(await act("offer",fields)).confirm});
  const evidence=await act("trace",{reference});
  assert.equal(evidence.status,"active");
  assert.equal(evidence.quote,undefined);
  assert.doesNotMatch(JSON.stringify(await peer.act("sync")),/Confirmed the fixture/);
  const text=evidence.claim+" · "+evidence.limit;
  assert.equal(text,"Confirmed the fixture input · No GPU measurement");
  const request=randomUUID();
  const post=()=>peer.write("post",{request,card,kind:"result",source:"human",text});
  await post();
  await post();
  return text;
}

async function verify() {
  if(process.platform!=="win32") throw Error("请在装有 Ubuntu-24.04 WSL 的 Windows 运行");
  const {host,card,join,attach,citation,approve,act}=await objectives(t,"career",repository);
  const peer=await join(),laptop=await join("laptop");
  assert.notEqual(peer.board.me,host.board.me);
  assert.equal(laptop.board.me,host.board.me);
  await host.write("move",{card:card.id,action:"claim",version:1});
  await peer.write("move",{card:card.id,action:"participate",version:2,text:"verify fixture"});
  await host.bind();
  await peer.bind();
  await laptop.bind();
  const view=await host.code("inspect");
  const {node,control,create}=await link(host,laptop,view);
  const invoke=user=>action=>user.code("node",{action,expected:node});
  const a=invoke(host),c=invoke(laptop);
  const status=await a({kind:"status"});
  assert.equal(status.os,"linux");
  const {instance}=status;
  await attach(host.id,"linux-check",{location:"server",board:{binding:host.binding,card:card.id}});
  await attach("bridge","private-second-repo");
  const paper=await attach("paper","private-manifest");
  const {reference}=await approve(citation(paper,{claim:"private-career-draft",shareQuote:true}));
  assert.match((await act("trace",{reference})).quote,/GPU simulated/);
  const result=await publishFixture(peer,card.id);
  for(const user of [host,peer,laptop]) {
    const {board}=await user.act("sync");
    assert.equal(board.posts.filter(p=>p.text===result && p.author===peer.board.me).length,1);
    assert.doesNotMatch(JSON.stringify(board),/private-|GPU simulated/);
  }
  await assert.rejects(invoke(peer)({kind:"status"}),/未单独登记/);
  const {space}=await a(create);
  const run={kind:"run",space,commit:create.commit,request:randomUUID(),check:"test",seconds:30,instance};
  const {job}=await a(run);
  const watch={kind:"watch",instance,request:run.request};
  const read=offset=>({kind:"read",job:job.id,instance,offset});
  let start;
  for(let i=0;i<10;i++) {
    start=await a(read(0));
    if(start.job.status==="running" && start.next) break;
    await delay(250);
  }
  assert.equal(start.job.status,"running");
  assert.ok(start.next>0);
  await control("restart");
  const observed=await c(watch);
  assert.equal(observed.job.id,job.id);
  assert.equal(observed.job.here,false);
  const take=await c({kind:"take",job:job.id,epoch:job.epoch});
  assert.equal(take.job.epoch,job.epoch+1);
  assert.equal(take.job.here,true);
  await assert.rejects(a({kind:"cancel",job:job.id,epoch:job.epoch}),/控制权/);
  await control("withdraw");
  await assert.rejects(a(watch),/授权/);
  let final;
  for(let i=0;i<28;i++) {
    final=(await c(watch)).job;
    if(!["running","reserved"].includes(final.status)) break;
    await delay(600);
  }
  assert.equal(final.id,job.id);
  assert.equal(final.status,"passed");
  assert.equal(final.exit,0);
  const end=await c(read(start.next));
  assert.equal(end.incomplete,false);
  const log=Buffer.concat([start,end].map(r=>Buffer.from(r.log,"base64")));
  assert.equal(log.length,end.length);
  assert.match(log.toString(),/team-start[\s\S]+team-end/);
  const last=await c({kind:"status"});
  assert.equal(last.jobs.length,1);
  assert.equal(last.jobs[0].commit,create.commit);
  await host.write("remove",{member:peer.board.me});
  await laptop.write("post",{card:card.id,kind:"result",source:"human",text:"after-removal fixture passed"});
  assert.match(JSON.stringify(await host.act("sync")),/after-removal/);
  await assert.rejects(peer.act("sync"),/撤销/);
  await assert.rejects(peer.code("inspect"),/撤销/);
  for(const user of [host,peer,laptop]) assert.equal((await user.service.readJobs()).length,0);
  console.log(JSON.stringify({controller:process.platform,controllerVersion:process.version,worker:last.os,
    workerVersion:last.runtime,members:2,stores:3,publicResultsBeforeRemoval:1,privateContentOnBoard:false,
    commit:create.commit,job:job.id,jobs:1,epoch:final.epoch,elapsedMs:final.ended-final.started,
    offset:start.next,logBytes:end.length,exit:final.exit,modelCalls:0,gpu:false,listenerRestarted:true,
    oldControllerDenied:true,removedMemberDenied:true}));
}

try {
  if(process.argv[2]==="--node") await serve();
  else await verify();
} finally {
  for(const close of cleanup.reverse()) await close();
}
