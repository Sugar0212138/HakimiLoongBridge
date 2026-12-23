import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp,rm,readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { sampleProject } from "../../scripts/benchmark-context.mjs";
import { createAppService } from "../../src/backend/app-service.mjs";
import { createWorkerRuntime } from "../../src/desktop/backend-worker.mjs";
import { WorkOrderStore } from "../../src/backend/work-orders.mjs";
import { closeBoardListeners } from "../../src/backend/collaboration.mjs";
import { startHub, contactHub, hubOrigin } from "../../src/backend/collaboration-hub.mjs";
import { issueKey } from "../../src/backend/collaboration-room.mjs";

async function desktop(t,name) {
  const dir=await mkdtemp(path.join(tmpdir(),"bridge-collaboration-"));
  const {service,ctx,root}=await sampleProject(dir);
  const workOrders=new WorkOrderStore(dir);
  t.after(async()=>{
    await closeBoardListeners(service.store);
    await service.dispose({abortActive:true});
    await rm(dir,{recursive:true,force:true,maxRetries:4});
  });
  const asked=[];
  const engine=target=>({askBtw:async args=>{
    asked.push({target,...args});
    return {answer:"私人草稿 "+name};
  }});
  const options={store:service.store,workOrders,jobService:service,engine:engine("codex"),overseer:engine("agy")};
  const app=createAppService({...options,desktop:true});
  const other=createAppService(options);
  const call=(action,client=app)=>client.invokeAppTool("app_project_relay",{project_id:"pilot",collaboration:action});
  const {registration}=await call({op:"list"});
  const invoke=(op,args={})=>call({op,registration,...args});
  const bind=async(op,args)=>{
    const result=await invoke(op,args);
    const {binding,board}=result;
    assert.ok(!JSON.stringify(result).includes("brg_"));
    const act=(op,fields={})=>invoke(op,{binding,...fields});
    const write=(op,fields={})=>act("write",{action:{op,request:randomUUID(),...fields}}).then(v=>v.board);
    const preview=(card,target,selected=[])=>act("preview",{card,target,selected,question:"我自己的问题"});
    const ask=({ticket,prompt},target,extra={})=>app.invokeAppTool("app_btw_ask",{prompt,board_ticket:ticket,target,...extra});
    return {call,app,other,invoke,act,write,board,binding,preview,ask,asked,dir,ctx,service,root,workOrders};
  };
  const create=()=>bind("create",{name,device:"主机",goal:"Bridge 双入口"});
  const join=(origin,invitation,device="个人电脑")=>bind("join",{origin,code:invitation.code,name,device});
  return {create,join,call,service,app,dir};
}
async function online(t) {
  const host=await (await desktop(t,"林")).create();
  const {room}=host.board;
  const hub=await startHub({dir:host.dir,room,port:0});
  t.after(()=>hub.close());
  const origin="http://127.0.0.1:"+hub.port;
  const {invitation}=await host.act("invite",{kind:"member"});
  const remote=await desktop(t,"韩");
  const peer=await remote.join(origin,invitation);
  return {host,peer,remote,hub,origin,room,invitation};
}

test("different installations share only board data and the same member may resume on another computer",async t=>{
  const {host,peer,origin,invitation,room}=await online(t);
  assert.notEqual(host.board.me,peer.board.me);
  const laptop=await desktop(t,"第二台");
  await assert.rejects(laptop.join(origin,invitation),/撤销/);
  await assert.rejects(peer.act("invite",{kind:"member"}),/权限/);
  const {invitation:pair}=await peer.act("invite",{kind:"device"});
  const third=await laptop.join(origin,pair,"新电脑");
  assert.equal(third.board.me,peer.board.me);
  assert.notEqual(third.board.device,peer.board.device);
  const {cards:[card]}=await host.write("card",{title:"刷新",criteria:"两处均可见"});
  await peer.write("move",{card:card.id,version:1,action:"claim"});
  const view=(await third.act("sync")).board;
  assert.equal(view.cards[0].assignee,view.me);
  assert.equal((await third.act("sync",{since:view.revision})).board.unchanged,true);
  await third.write("post",{card:card.id,kind:"suggestion",text:"先更新列表",source:"codex"});
  const current=(await host.act("sync")).board;
  assert.equal(current.posts[0].author,peer.board.me);
  const serialized=JSON.stringify(current);
  for(const value of ["brg_","keyHash",peer.dir,"input.txt","compute","writing","非相干","我自己的问题"]) {
    assert.ok(!serialized.includes(value));
  }
  const file=path.join(host.dir,"collaboration",room+".json");
  for(const code of [pair.code,invitation.code]) assert.ok(!(await readFile(file,"utf8")).includes(code.split(".").at(-1)));
  await peer.write("revoke",{device:third.board.device});
  await assert.rejects(third.act("sync"),/撤销/);
  assert.equal((await third.act("disconnect")).connections.length,0);
  assert.equal((await peer.act("sync")).board.cards.length,1);
  await assert.rejects(host.act("disconnect"),/权限/);
  assert.equal(host.asked.length+peer.asked.length,0);
});

test("a board question uses only approved material and my local agent, and cannot be replayed or published implicitly",async t=>{
  const {host,peer}=await online(t);
  const {cards:[c]}=await host.write("card",{title:"新入口",criteria:"双入口回归"});
  const first=await host.write("post",{card:c.id,kind:"understanding",text:"已同意共享",source:"human"});
  await host.write("post",{card:c.id,kind:"suggestion",text:"未勾选的内容",source:"agy"});
  await assert.rejects(peer.act("preview",{card:c.id,target:"codex",selected:[],question:issueKey()}),/凭据/);
  const packet=await peer.preview(c.id,"codex",[first.posts[0].id]);
  assert.match(packet.prompt,/已同意共享/);
  assert.doesNotMatch(packet.prompt,/未勾选|非相干|writing/);
  await assert.rejects(peer.other.invokeAppTool("app_btw_ask",
    {board_ticket:packet.ticket,prompt:packet.prompt,target:"codex"}),/本机/);
  const replies=await Promise.allSettled([peer.ask(packet,"codex",{cwd:host.root,work_order_id:"not-an-order"}),peer.ask(packet,"codex")]);
  assert.equal(replies.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(peer.asked.length,1);
  assert.equal(peer.asked[0].cwd,peer.root);
  assert.equal(peer.asked[0].threadId,undefined);
  assert.equal(peer.asked[0].prompt,packet.prompt);
  assert.equal(peer.asked[0].target,"codex");
  const agy=await peer.preview(c.id,"agy");
  const answer=await peer.ask(agy,"overseer",{overseer_thread_id:"sensitive",include_context:true});
  assert.equal(answer.answer,"私人草稿 韩");
  assert.equal(peer.asked[1].target,"agy");
  assert.equal(peer.asked[1].contextHint,undefined);
  assert.equal(peer.asked[1].cwd,peer.root);
  assert.equal(host.asked.length,0);
  assert.equal((await host.act("sync")).board.posts.length,2);
  const raw=await readFile(path.join(host.dir,"collaboration",host.board.room+".json"),"utf8");
  assert.doesNotMatch(raw,/私人草稿|我自己的问题/);
  const stale=await peer.preview(c.id,"codex");
  await host.write("post",{card:c.id,kind:"decision",text:"验收变化",source:"human"});
  await assert.rejects(peer.ask(stale,"codex"),/重新预览/);
  await assert.rejects(peer.ask({...await peer.preview(c.id,"agy"),prompt:"changed"},"overseer"),/变化/);
  await assert.rejects(peer.ask(await peer.preview(c.id,"agy"),"codex"),/预览/);
  const revoked=await peer.preview(c.id,"codex");
  await host.write("remove",{member:peer.board.me});
  await assert.rejects(peer.ask(revoked,"codex"),/撤销/);
  assert.equal(peer.asked.length,2);
});

test("only my claimed card can generate a local draft, never a job, and project re-registration severs the link",async t=>{
  const {host,peer}=await online(t);
  const {cards:[c]}=await peer.write("card",{title:"验收",criteria:"用例全部通过"});
  await assert.rejects(peer.preview(c.id,"work"),/认领/);
  await peer.write("move",{card:c.id,version:1,action:"claim"});
  await assert.rejects(host.preview(c.id,"work"),/认领/);
  const {ticket,prompt}=await peer.preview(c.id,"work");
  const {order}=await peer.act("draft",{ticket});
  const [record]=await peer.workOrders.list({scope:"all"});
  assert.equal(record.id,order);
  assert.equal(record.status,"draft");
  assert.equal(record.prompt,prompt);
  assert.equal(record.cwd,peer.root);
  assert.equal(record.sandbox,"read-only");
  assert.equal((await host.workOrders.list({scope:"all"})).length,0);
  assert.equal(peer.asked.length+host.asked.length,0);
  await assert.rejects(peer.act("draft",{ticket}),/预览/);
  await assert.rejects(peer.call({op:"list"},peer.other),/本机/);
  await assert.rejects(peer.write("invite",{kind:"member",keyHash:"e".repeat(64)}),/格式/);
  const preview=await peer.preview(c.id,"codex");
  await peer.service.projects.remove("pilot");
  await peer.service.projects.register({id:"pilot",rootDir:peer.root});
  assert.equal((await peer.call({op:"list"})).connections.length,0);
  await assert.rejects(peer.act("sync"),/登记/);
  await assert.rejects(peer.ask(preview,"codex"),/过期/);
});

test("rooms can coexist and an offline connection cannot silently fall back to another board",async t=>{
  const {peer,hub}=await online(t);
  const result=await peer.invoke("create",{goal:"本机独立计划",name:"韩",device:"本机"});
  assert.equal(result.connections.length,2);
  await hub.close();
  await assert.rejects(peer.act("sync"),/连接失败/);
  assert.equal((await peer.act("sync",{binding:result.binding})).board.goal,"本机独立计划");
  assert.equal((await peer.act("disconnect")).connections.length,1);
  await assert.rejects(peer.act("sync"),/本地连接/);
});

test("only the selected room is served; browser origins, oversized bodies, redirects and non-local HTTP fail closed",async t=>{
  const {host,room,origin}=await online(t);
  await assert.rejects(startHub({dir:host.dir,room,host:"0.0.0.0",port:0}),/HTTPS/);
  for(const target of ["http://192.0.2.10","https://test.invalid/path","https://user@example.invalid",
    "file:///tmp","https://example.invalid?secret","http://localhost:8796"]) assert.throws(()=>hubOrigin(target));
  assert.equal(hubOrigin("https://example.invalid:8788/"),"https://example.invalid:8788");
  const route="/bridge/board/v1/"+room;
  const post=(path,body="{}",headers={})=>fetch(origin+path,{method:"POST",
    headers:{"content-type":"application/json",...headers},body});
  assert.equal((await post(route)).status,403);
  assert.equal((await post(route,"{}",{origin:"https://example.invalid"})).status,404);
  assert.equal((await post("/bridge/board/v1/"+randomUUID())).status,404);
  assert.equal((await post("/api/jobs")).status,404);
  assert.equal((await post(route," ".repeat(33000),{authorization:"Bearer "+issueKey()})).status,400);
  assert.equal((await post(route,'{"op":"ask"}',{authorization:"Bearer "+issueKey()})).status,400);
  const received=[];
  const server=http.createServer((req,res)=>{
    received.push(req.url);
    res.writeHead(307,{location:origin+route,"content-type":"application/json"});
    res.end("{}");
  });
  t.after(()=>server.close());
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const fake="http://127.0.0.1:"+server.address().port;
  await assert.rejects(contactHub({origin:fake,room,key:issueKey()},{op:"sync"}),/连接失败/);
  assert.deepEqual(received,[route]);
});

test("the optional desktop listener supports start, stop, reconnect and worker shutdown",async t=>{
  const desktopHost=await desktop(t,"林");
  const {service}=desktopHost;
  const worker=createWorkerRuntime({store:service.store,desktop:true,gemini:{close(){}},
    engine:{live:new Map()},overseer:{live:new Map()}});
  const action=collaboration=>worker.handleMessage({kind:"invoke_tool",name:"app_project_relay",
    args:{project_id:"pilot",collaboration}});
  const {registration}=await action({op:"list"});
  const {binding}=await action({op:"create",registration,goal:"多人",name:"主机",device:"办公室"});
  const run=(op,args={})=>action({op,binding,registration,...args});
  const reserve=http.createServer();
  reserve.listen(0,"127.0.0.1");await once(reserve,"listening");
  const port=reserve.address().port;
  try {await assert.rejects(run("start",{port}),/占用/);}
  finally {await new Promise(resolve=>reserve.close(resolve));}
  assert.equal((await run("start",{port})).connections[0].port,port);
  const {invitation}=await run("invite",{kind:"member"});
  const client=await desktop(t,"同事");
  const remote=await client.join("http://127.0.0.1:"+port,invitation);
  await run("stop");
  await assert.rejects(remote.act("sync"),/连接失败/);
  await run("start",{port});
  assert.equal((await remote.act("sync")).board.members.length,2);
  await worker.handleMessage({kind:"shutdown",abortLocal:true});
  await assert.rejects(remote.act("sync"),/连接失败/);
});

test("first-time desktop registration only adds local read-only projects and never overwrites existing grants",async t=>{
  const {service,dir,app}=await desktop(t,"访客");
  const root=await mkdtemp(path.join(tmpdir(),"bridge-local-only-"));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4}));
  const register=(id,folder=root,client=app)=>client.invokeAppTool("app_project_relay",{
    project_id:id,collaboration:{op:"register",root:folder},
  });
  const before=await service.projects.get("pilot");
  await assert.rejects(register("pilot"),/已存在/);
  assert.deepEqual(await service.projects.get("pilot"),before);
  await assert.rejects(register("data",dir),/分开/);
  await assert.rejects(register("parent",path.dirname(dir)),/分开/);
  await assert.rejects(register("hidden",root,createAppService({store:service.store,engine:{}})),/本机/);
  const pair=await Promise.allSettled([register("local"),register("local")]);
  assert.equal(pair.filter(p=>p.status==="fulfilled").length,1);
  await assert.rejects(register("again"),/已登记/);
  const {project}=await service.projects.resolve("local");
  assert.deepEqual(project.allowedCallers,[]);
  assert.equal(project.allowCrossEntryRead,false);
  assert.deepEqual(project.allowedSandboxes,["read-only"]);
  await assert.rejects(service.projects.resolve("local",{callerId:"web"}),/not authorized/);
  await assert.rejects(service.projects.resolve("local",{requiredSandbox:"workspace-write"}),/not permitted/);
  const list=await app.invokeAppTool("app_project_relay",{project_id:"local",collaboration:{op:"list"}});
  assert.deepEqual(list.connections,[]);
});

test("two people can develop the same card with distinct local drafts while one lead submits the result",async t=>{
  const {host,peer}=await online(t);
  const {cards:[c]}=await host.write("card",{title:"一个任务"});
  const move=(client,version,action,text)=>client.write("move",{version,action,text,card:c.id});
  await move(host,1,"claim");
  await assert.rejects(move(host,2,"participate","重复"),/权限/);
  await assert.rejects(move(peer,2,"participate",""),/格式/);
  const work=await move(peer,2,"participate","在独立分支执行回归");
  assert.equal(work.cards[0].assignee,host.board.me);
  assert.deepEqual(work.cards[0].contributors,[{member:peer.board.me,scope:"在独立分支执行回归"}]);
  await assert.rejects(move(peer,3,"review","只能由负责人交付"),/权限/);
  const [lead,helper]=await Promise.all([host.preview(c.id,"work"),peer.preview(c.id,"work")]);
  assert.match(helper.prompt,/我的分工.*独立分支/);
  assert.doesNotMatch(lead.prompt,/我的分工/);
  await host.act("draft",{ticket:lead.ticket});
  await peer.act("draft",{ticket:helper.ticket});
  for(const person of [host,peer]) {
    const [order]=await person.workOrders.list({scope:"all"});
    assert.equal(order.cwd,person.root);
    assert.equal(order.status,"draft");
    assert.equal(person.asked.length,0);
  }
  const stale=await peer.preview(c.id,"work");
  await move(peer,3,"withdraw");
  await assert.rejects(peer.act("draft",{ticket:stale.ticket}),/加入协作/);
  await move(peer,4,"participate","修正文档");
  const removed=await host.write("remove",{member:peer.board.me});
  assert.deepEqual(removed.cards[0].contributors,[]);
  assert.equal(removed.cards[0].assignee,host.board.me);
  const outcome=await move(host,6,"review","已完成验证");
  assert.equal(outcome.posts.at(-1).stage,"review");
});

test("a lost join response is recovered by the saved device credential, never by replaying an invitation",async t=>{
  const {host,origin}=await online(t);
  const {invitation}=await host.act("invite",{kind:"member"});
  const client=await desktop(t,"测试成员");
  const ops=[];
  let firstReply;
  const proxy=http.createServer(async(req,res)=>{
    const chunks=[];
    for await(const part of req) chunks.push(part);
    const body=Buffer.concat(chunks);
    ops.push(JSON.parse(body).op);
    const result=await fetch(origin+req.url,{method:"POST",headers:{
      authorization:req.headers.authorization,"content-type":"application/json",
    },body});
    const payload=await result.text();
    if(!firstReply) {
      firstReply=JSON.parse(payload);
      res.destroy();
    } else {
      res.writeHead(result.status,{"content-type":"application/json","connection":"close"});
      res.end(payload);
    }
  });
  t.after(()=>proxy.close());
  proxy.listen(0,"127.0.0.1");await once(proxy,"listening");
  const address="http://127.0.0.1:"+proxy.address().port;
  await assert.rejects(client.join(address,invitation),/连接失败/);
  const next=await client.join(address,invitation);
  assert.deepEqual(ops,["join","sync"]);
  assert.equal(next.board.device,firstReply.device);
  assert.equal(next.board.revision,firstReply.revision);
  assert.equal((await host.act("sync")).board.members.length,3);
  const stranger=await desktop(t,"其他人");
  await assert.rejects(stranger.join(origin,invitation),/撤销/);
});
