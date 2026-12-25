import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {boardRepository} from "../fixtures/board-repository.mjs";
import {inspectGit} from "../../src/backend/board-git.mjs";
import {roomView} from "../../src/backend/collaboration-room.mjs";
import {createServer} from "node:http";
import {once} from "node:events";
import {contactHub,contactCodeHub} from "../../src/backend/collaboration-hub.mjs";
import {issueKey} from "../../src/backend/collaboration-room.mjs";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {startHub} from "../../src/backend/collaboration-hub.mjs";

test("offline backup preserves versioned references while a no-Git process keeps the board readable",async t=>{
  const {host,temp,card}=await boardRepository(t);
  const {code}=await host.bind();
  const room=host.board.room,copy=path.join(temp,"backup");
  await fs.cp(path.join(host.dir,"collaboration"),path.join(copy,"collaboration"),{recursive:true});
  const hub=await startHub({dir:copy,room,port:0});
  try {
    const {stdout}=await promisify(execFile)(process.execPath,["--input-type=module","-e",`
      import {inspectGit} from "./src/backend/board-git.mjs";
      import {contactCodeHub} from "./src/backend/collaboration-hub.mjs";
      import fs from "node:fs/promises";
      import path from "node:path";
      const [root,room,card,port,file]=process.argv.slice(1);
      try {await inspectGit(root);throw Error("expected missing git");}
      catch(e){if(!/未找到 Git/.test(e.message))throw e;}
      const [link]=JSON.parse(await fs.readFile(file,"utf8")).links;
      const res=await contactCodeHub({...link,origin:"http://127.0.0.1:"+port},{protocol:1,card,op:"read"});
      console.log(res.code.repository);
    `,host.root,room,card.id,String(hub.port),path.join(host.dir,"harness",host.registration,"collaboration.json")],
      {env:{...process.env,PATH:""},windowsHide:true});
    assert.equal(stdout.trim(),code.repository);
    const backed=JSON.parse(await fs.readFile(path.join(copy,"collaboration",room+".json"),"utf8"));
    assert.equal(backed.codeV1[card.id].repository,code.repository);
    assert.deepEqual((await host.act("sync")).board.cards[0].id,card.id);
  } finally {await hub.close();}
});

test("board repository needs explicit binding even for identical commits and preserves dirty work",async t=>{
  const {host,join,remote}=await boardRepository(t);
  const peer=await join();
  await assert.rejects(peer.bind(),/权限/);
  await fs.writeFile(path.join(host.root,"code.txt"),"private change\n");
  host.git("add","code.txt");
  const index=path.join(host.root,".git/index");
  const bytes=await fs.readFile(index);
  const info=await host.bind();
  assert.equal(info.git.dirty,true);
  assert.equal(info.linked,true);
  assert.equal(info.code.baseline,host.git("rev-parse","HEAD"));
  assert.deepEqual(await fs.readFile(index),bytes);
  const before=await peer.code("inspect");
  assert.equal(before.linked,false);
  assert.equal(before.code.repository,info.code.repository);
  assert.equal((await peer.bind()).linked,true);
  const {board}=await peer.act("sync");
  assert.ok(roomView.safeParse(board).success);
  const shared=await fs.readFile(path.join(host.dir,"collaboration",board.room+".json"),"utf8");
  for(const value of [host.root,peer.root,remote,"private change","mirror","origin/"]) assert.ok(!shared.includes(JSON.stringify(value).slice(1,-1)));
  assert.ok(!JSON.stringify(board).includes(info.code.baseline));
  const next=(await host.write("card",{title:"two"})).cards.at(-1);
  const code=action=>host.act("code",{card:next.id,action});
  const peek=await code({op:"inspect"});
  const second=await code({op:"associate",confirm:peek.confirm,request:randomUUID(),target:"next"});
  assert.equal(second.code.repository,info.code.repository);
  assert.equal(second.code.target,"next");
  await host.write("revoke",{device:peer.board.device});
  await assert.rejects(peer.code("inspect"),/撤销/);
});

test("an older hub refuses only the optional versioned code endpoint",async t=>{
  const {host,card}=await boardRepository(t);
  const server=createServer((req,res)=>{
    const legacy=!req.url.endsWith("/code/v1");
    res.writeHead(legacy?200:404,{"content-type":"application/json"});
    res.end(JSON.stringify(legacy?host.board:{error:"denied"}));
  }).listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>server.close());
  const link={origin:"http://127.0.0.1:"+server.address().port,room:host.board.room,key:issueKey()};
  await assert.rejects(contactCodeHub(link,{protocol:1,op:"read",card:card.id}),{code:"unsupported"});
  assert.equal((await contactHub(link,{op:"sync"})).room,host.board.room);
});

test("stale board, changed project registration and moving HEAD block association",async t=>{
  const {host,card,temp,run}=await boardRepository(t);
  const args=async()=>({confirm:(await host.code("inspect")).confirm,target:"main",request:randomUUID()});
  const initial=await args();
  await host.write("move",{action:"claim",card:card.id,version:card.version});
  await assert.rejects(host.code("associate",initial),/变化/);
  const preview=await args();
  host.git("switch","--detach","HEAD");
  await assert.rejects(host.code("associate",preview),/变化/);
  assert.equal((await host.code("inspect")).git.branch,null);
  const unregistered=path.join(temp,"new");
  run(temp,"init","-q",unregistered);
  await assert.rejects(inspectGit(unregistered),/空仓库/);
  await assert.rejects(inspectGit(temp),/根目录/);
  await host.service.projects.register({id:host.id,rootDir:unregistered});
  await assert.rejects(host.code("inspect"),/登记已变化/);
});

test("absent baseline in a shallow clone never auto-fetches",async t=>{
  const {host,join}=await boardRepository(t);
  const peer=await join();
  await fs.writeFile(path.join(host.root,"code.txt"),"new\n");
  host.git("commit","-am","new");
  const first=await host.bind();
  const head=peer.git("rev-parse","HEAD");
  await fs.writeFile(path.join(peer.root,".git/shallow"),head+"\n");
  const info=await peer.code("inspect");
  assert.equal(info.git.shallow,true);
  assert.equal(info.git.available,false);
  assert.notEqual(info.git.head,first.code.baseline);
  await assert.rejects(peer.bind(),/缺少指定基线/);
  assert.equal(peer.git("rev-parse","HEAD"),head);
});
