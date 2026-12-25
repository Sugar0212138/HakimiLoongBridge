import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {boardRepository} from "../fixtures/board-repository.mjs";
import {requiresDangerConfirmation} from "../../src/desktop/desktop-security.mjs";
import {trial} from "../../src/backend/board-delivery.mjs";

async function preview(person,plan) {
  const packet={plan,request:randomUUID()};
  const {confirm,details}=await person.code("preview",packet);
  return {details,apply:()=>person.code("apply",{...packet,confirm})};
}
async function execute(person,plan) {return (await preview(person,plan)).apply();}
async function ready(t) {
  const f=await boardRepository(t);
  const {host,join,card}=f;
  const peer=await join();
  await host.write("move",{card:card.id,version:1,action:"claim"});
  await peer.write("move",{card:card.id,version:2,action:"participate",text:"Tests"});
  await host.bind();
  await peer.bind();
  return {...f,peer};
}

test("a clean isolated merge binds a whitespace check to the precise tree",async t=>{
  const {host}=await boardRepository(t);
  const before=host.git("rev-parse","HEAD");
  await fs.writeFile(path.join(host.root,"code.txt"),"clean\n");
  host.git("commit","-am","new");
  const after=host.git("rev-parse","HEAD");
  const report=await trial(host.root,before,after,before);
  assert.equal(report.status,"mergeable");
  assert.equal(report.tree,host.git("rev-parse","HEAD^{tree}"));
  assert.equal(report.check.tree,report.tree);
  assert.equal(report.check.exit,0);
});

test("trial checks both deliveries against the card baseline in either order",{timeout:120000},async t=>{
  const {host,peer}=await ready(t);
  const baseline=host.git("rev-parse","HEAD");
  const a=await deliver(host,"origin","left   ");
  await fs.writeFile(path.join(peer.root,"other.txt"),"clean\n");
  peer.git("commit","-am","right");
  const commit=peer.git("rev-parse","HEAD"),branch="bridge/right";
  peer.git("push","mirror","HEAD:refs/heads/"+branch);
  const b=await execute(peer,{kind:"publish",remote:"mirror",branch,commit,summary:"clean",tests:"none"});
  await execute(host,{kind:"fetch",remote:"origin",id:b.id});
  const trees=new Set();
  for(const [left,right] of [[a.id,b.id],[b.id,a.id]]) {
    const report=await execute(host,{kind:"trial",remote:"origin",left,right});
    assert.equal(report.status,"mergeable");
    assert.notEqual(report.check.exit,0);
    assert.equal(report.check.before,baseline);
    assert.equal(report.check.tree,report.tree);
    trees.add(report.tree);
  }
  assert.equal(trees.size,1);
  assert.equal(host.git("rev-parse","HEAD"),baseline);
});

test("receiver refuses a shared commit outside the baseline before verification or claim",{timeout:120000},async t=>{
  const {host,peer,card}=await ready(t);
  const d=await deliver(host,"origin","valid");
  const {id}=await execute(host,{kind:"handoff",delivery:d.id,decisions:"keep",blocked:"none",next:"test",execution:"settled"});
  // Simulate a peer reporting an existing object with an unrelated history.
  const commit=host.git("commit-tree",d.commit+"^{tree}","-m","unrelated");
  const branch="bridge/unrelated";
  host.git("push","origin",commit+":refs/heads/"+branch);
  const file=path.join(host.dir,"collaboration",host.board.room+".json");
  const data=JSON.parse(await fs.readFile(file,"utf8"));
  Object.assign(data.codeV1[card.id].deliveries[0],{commit,branch});
  await fs.writeFile(file,JSON.stringify(data));
  await assert.rejects(execute(peer,{kind:"fetch",remote:"mirror",id:d.id}),/祖先/);
  await assert.rejects(execute(peer,{kind:"pinned",remote:"mirror",id}),/祖先/);
  await assert.rejects(execute(peer,{kind:"take",agent:"AGY",id}),/祖先/);
  assert.equal((await host.code("inspect")).code.handoffs[0].claimed,undefined);
});
async function deliver(member,remote,text) {
  await fs.writeFile(path.join(member.root,"code.txt"),text+"\n");
  const {branch,commit}=await execute(member,{kind:"commit",paths:["code.txt"],message:text});
  const push={kind:"push",remote,branch,commit};
  assert.equal((await execute(member,push)).status,"pushed");
  assert.equal((await preview(member,push)).details.observed,true);
  const published=await execute(member,{kind:"publish",remote,branch,commit,summary:text,tests:"manual"});
  return {id:published.id,branch,commit};
}

test("two members push exact commits, verify receiver objects, detect overlap and trial merge away from dirty indexes",{timeout:180000},async t=>{
  const {host,peer,temp,run}=await ready(t);
  const before=host.git("rev-parse","HEAD");
  await fs.writeFile(path.join(host.root,"other.txt"),"staged secret");
  host.git("add","other.txt");
  const index=await fs.readFile(path.join(host.root,".git/index"));
  const a=await deliver(host,"origin","first");
  const b=await deliver(peer,"mirror","second");
  assert.equal(host.git("show",a.commit+":other.txt"),"start");
  assert.equal(host.git("rev-parse","HEAD"),before);
  const spec={kind:"trial",left:a.id,right:b.id,remote:"origin"};
  await assert.rejects(preview(host,spec),/资料不足/);
  await execute(host,{kind:"fetch",remote:"origin",id:b.id});
  const merge=await preview(host,spec);
  assert.deepEqual(merge.details.overlap,["code.txt"]);
  const result=await merge.apply();
  assert.equal(result.status,"conflict");
  assert.deepEqual(result.conflicts,["code.txt"]);
  assert.equal(result.left,a.commit);
  assert.equal(result.right,b.commit);
  const resolution=path.join(temp,"integration");
  host.git("worktree","add","--detach",resolution,a.commit);
  assert.throws(()=>run(resolution,"merge","--no-commit",b.commit));
  assert.equal(run(resolution,"diff","--name-only","--diff-filter=U"),"code.txt");
  await fs.writeFile(path.join(resolution,"code.txt"),"first\nsecond\n");
  run(resolution,"add","code.txt");
  run(resolution,"commit","-qm","fixture manual decision");
  const fixed=run(resolution,"rev-parse","HEAD");
  const verified=await trial(host.root,a.commit,fixed,before);
  assert.equal(verified.status,"mergeable");
  assert.equal(verified.check.exit,0);
  assert.equal(verified.tree,run(resolution,"rev-parse","HEAD^{tree}"));
  assert.deepEqual(await fs.readFile(path.join(host.root,".git/index")),index);
  assert.equal(await fs.readFile(path.join(host.root,"other.txt"),"utf8"),"staged secret");
  const moved=peer.git("commit-tree",b.commit+"^{tree}","-p",b.commit,"-m","moved");
  peer.git("push","mirror",moved+":refs/heads/"+b.branch);
  await assert.rejects(merge.apply(),/移动/);
  await assert.rejects(preview(host,{kind:"fetch",id:b.id,remote:"origin"}),/远端已变化/);
});

test("selected-file preview expires and private branches and independent worktrees leave HEAD intact",{timeout:90000},async t=>{
  const {host,card}=await boardRepository(t);
  await host.write("move",{card:card.id,version:1,action:"claim"});
  const linked=await host.bind();
  const commit={kind:"commit",paths:["code.txt"],message:"demo"};
  const p=await preview(host,commit);
  await fs.writeFile(path.join(host.root,"code.txt"),"changed");
  await assert.rejects(p.apply(),/变化/);
  await assert.rejects(preview(host,{...commit,paths:["../outside"]}));
  const tree=await execute(host,{kind:"tree"});
  assert.equal(await fs.readFile(path.join(tree.workDir,"code.txt"),"utf8"),"base\n");
  assert.equal(host.git("rev-parse","HEAD"),linked.git.head);
  assert.equal(host.git("branch","--show-current"),"main");
  const plan={kind:"push",remote:"origin",branch:"main",commit:linked.git.head};
  await assert.rejects(preview(host,plan));
  assert.ok(requiresDangerConfirmation("app_project_relay",{collaboration:{op:"code",action:{op:"apply",plan}}}));
});

test("two devices race to continue one pinned handoff, only one draft survives reconnect",{timeout:180000},async t=>{
  const {host,peer,join,restart,card}=await ready(t);
  const laptop=await join("laptop");
  await laptop.bind();
  assert.equal(laptop.board.me,host.board.me);
  const d=await deliver(host,"origin","verified");
  const handoff={kind:"handoff",delivery:d.id,decisions:"keep",blocked:"none",next:"test",execution:"settled"};
  const unknown=await execute(host,{...handoff,execution:"unknown"});
  await assert.rejects(preview(peer,{kind:"take",agent:"AGY",id:unknown.id}),/原回执/);
  const {id}=await execute(host,handoff);
  await restart(async()=>{
    await assert.rejects(laptop.code("inspect"),/连接失败/);
    assert.equal((await host.code("inspect")).code.handoffs.length,2);
  });
  await peer.write("post",{card:card.id,kind:"progress",text:"ordinary update",source:"human"});
  assert.equal((await laptop.code("inspect")).code.handoffs.length,2);
  const moved=host.git("commit-tree",d.commit+"^{tree}","-p",d.commit,"-m","branch advanced");
  host.git("push","origin",moved+":refs/heads/"+d.branch);
  const take={kind:"take",agent:"AGY",id};
  await assert.rejects(preview(laptop,take),/缺少交接/);
  const devices=[peer,laptop];
  const requests=await Promise.all(devices.map(async client=>{
    await fs.writeFile(path.join(client.root,"code.txt"),"dirty");
    await execute(client,{kind:"pinned",id,remote:"mirror"});
    return preview(client,take);
  }));
  const outcomes=await Promise.allSettled(requests.map(r=>r.apply()));
  assert.equal(outcomes.filter(o=>o.status==="fulfilled").length,1,JSON.stringify(outcomes));
  const winner=outcomes.findIndex(o=>o.status==="fulfilled");
  const draft=outcomes[winner].value.draft;
  assert.equal(draft.agent,"AGY");
  assert.equal(draft.commit,d.commit);
  assert.equal(await fs.readFile(path.join(draft.workDir,"code.txt"),"utf8"),"verified\n");
  assert.equal(await fs.readFile(path.join(devices[winner].root,"code.txt"),"utf8"),"dirty");
  const again=await devices[winner].code("inspect");
  assert.deepEqual(again.drafts,[draft]);
  assert.deepEqual((await devices[winner].bind()).drafts,[draft]);
  assert.equal((await devices[1-winner].code("inspect")).drafts.length,0);
  assert.equal((await host.code("inspect")).drafts.length,0);
  assert.ok(!JSON.stringify(again.code).includes("board-trees"));
});
