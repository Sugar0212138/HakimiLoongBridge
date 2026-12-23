import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp,rm,readFile,readdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { digest } from "../../src/backend/harness-profile.mjs";
import { createRoom,roomAction,issueKey,roomView } from "../../src/backend/collaboration-room.mjs";

async function setup(t) {
  const dir=await mkdtemp(path.join(tmpdir(),"bridge-room-"));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:4}));
  const {key,board}=await createRoom(dir,{name:"林",device:"工作站",goal:"修正模型列表"});
  let time=Date.now();
  const {room}=board;
  const request=(key,args)=>roomAction(dir,room,key,args,{clock:()=>time});
  const connect=token=>(op,opts={})=>request(token,{op,...(!["sync","join"].includes(op)&&{request:randomUUID()}),...opts});
  const host=connect(key);
  async function invite(actor=host,kind="member") {
    const code=issueKey(),newKey=issueKey();
    const view=await actor("invite",{kind,keyHash:digest(code)});
    const grant=view.invites.at(-1);
    const enter=(device="笔记本",name="朱",token=newKey)=>connect(code)("join",{
      kind,device,...(kind==="member" && {name}),keyHash:digest(token),
    });
    return {grant,enter,peer:connect(newKey),code,newKey};
  }
  return {host,invite,dir,board,key,request,advance:ms=>time+=ms};
}

test("solo rooms are durable, private by default and isolated from unknown rooms and actor overrides",async t=>{
  const {host,dir,board,key,request}=await setup(t);
  const id=randomUUID();
  const first=await host("card",{request:id,title:"入口一",criteria:"打开下拉能看到新模型"});
  const again=await host("card",{request:id,title:"入口一",criteria:"打开下拉能看到新模型"});
  assert.equal(first.cards.length,1);
  assert.deepEqual(again.cards,first.cards);
  assert.equal(again.revision,first.revision);
  await assert.rejects(host("card",{request:id,title:"篡改"}),/变化/);
  await assert.rejects(host("card",{title:"入口二",author:board.me}),/格式/);
  await assert.rejects(host("card",{title:"入口二",criteria:"复制 "+issueKey()}),/凭据/);
  await assert.rejects(host("card",{title:"入口二",criteria:"C:\\Users\\demo\\private"}),/路径/);
  await assert.rejects(request(issueKey(),{op:"sync"}),/撤销/);
  await assert.rejects(roomAction(dir,randomUUID(),key,{op:"card",request:id,title:"伪造"}),/撤销/);
  await assert.rejects(roomAction(dir,"../jobs",key,{op:"sync"}),/格式/);
  await assert.rejects(host("run",{prompt:"run"}),/格式/);
  assert.deepEqual(await host("sync",{since:first.revision}),{room:board.room,revision:first.revision,unchanged:true});
  const folder=path.join(dir,"collaboration");
  assert.deepEqual(await readdir(folder),[board.room+".json",board.room+".json.locks"]);
  const raw=await readFile(path.join(folder,board.room+".json"),"utf8");
  assert.ok(!raw.includes(key));
  assert.ok(!JSON.stringify(first).includes(digest(key)));
  assert.equal(roomView.parse(first).cards[0].title,"入口一");
});

test("only one simultaneous claim wins, a paired device continues the same task and the owner reviews",async t=>{
  const {host,invite}=await setup(t);
  const alice=await invite();
  const bob=await invite();
  const a=await alice.enter(),b=await bob.enter("电脑","韩");
  const {cards:[c]}=await host("card",{title:"入口一"});
  const claim={action:"claim",version:c.version,card:c.id};
  const results=await Promise.allSettled([alice.peer("move",claim),bob.peer("move",claim)]);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  const [winner,other,memberId]=results[0].status==="fulfilled"?[alice,bob,a.me]:[bob,alice,b.me];
  const next=await invite(winner.peer,"device");
  const same=await next.enter("家里");
  assert.equal(same.me,memberId);
  assert.equal(same.devices.length,2);
  assert.equal(same.cards[0].assignee,memberId);
  const act=(action,version,text)=>({card:c.id,action,version,text});
  await assert.rejects(other.peer("move",act("review",2,"冒领")),/权限/);
  await assert.rejects(next.peer("move",act("review",2)),/验证/);
  const v=await next.peer("move",act("review",2,"分支 A，回归通过"));
  assert.equal(v.cards[0].status,"review");
  await assert.rejects(next.peer("move",act("accept",3,"擅自验收")),/权限/);
  await host("move",act("return",3,"还缺另一个入口"));
  await winner.peer("move",act("review",4,"补测通过"));
  const done=await host("move",act("accept",5,"已复核两个入口"));
  assert.equal(done.cards[0].status,"done");
  assert.deepEqual(done.posts.map(p=>p.author),[memberId,done.me,memberId,done.me]);
  assert.equal((await host("move",act("reopen",6,"新需求"))).cards[0].assignee,null);
});

test("one-time invites expire, are cancellable and never let a member issue another person's device",async t=>{
  const {host,invite,advance,request}=await setup(t);
  const first=await invite();
  const a=await first.enter();
  await assert.rejects(first.enter(),/撤销/);
  assert.equal((await first.peer("sync")).device,a.device);
  await assert.rejects(first.enter("其他","王",issueKey()),/撤销/);
  await assert.rejects(invite(first.peer),/权限/);
  const pair=await invite(first.peer,"device");
  await assert.rejects(request(pair.code,{op:"join",kind:"member",device:"其他",name:"新用户",keyHash:digest(issueKey())}),/撤销/);
  await assert.rejects(request(pair.code,{op:"join",kind:"device",device:"其他",member:a.owner,keyHash:digest(issueKey())}),/格式/);
  const cancelled=await invite();
  await host("cancel",{invite:cancelled.grant.id});
  await assert.rejects(cancelled.enter(),/撤销/);
  const conflict=await invite();
  await assert.rejects(conflict.enter(),/名称/);
  advance(1_800_000);
  await assert.rejects(pair.enter("其他"),/撤销/);
  assert.equal((await host("sync")).invites.length,0);
  const fresh=await invite(first.peer,"device");
  const extra=await fresh.enter("第二台");
  const dangling=await invite(fresh.peer,"device");
  await assert.rejects(first.peer("revoke",{device:a.hostDevice}),/权限/);
  await first.peer("revoke",{device:extra.device});
  await assert.rejects(fresh.peer("sync",{since:extra.revision}),/撤销/);
  await assert.rejects(dangling.enter("第三台"),/撤销/);
  const {cards:[card]}=await host("card",{title:"检查入口"});
  await first.peer("move",{card:card.id,version:1,action:"claim"});
  const off=await host("remove",{member:a.me});
  assert.equal(off.cards[0].status,"todo");
  await assert.rejects(first.peer("post",{card:card.id,kind:"progress",text:"进展",source:"human"}),/撤销/);
});

test("independent views and linked decisions survive concurrent publication and member removal",async t=>{
  const {host,invite}=await setup(t);
  const {peer,enter}=await invite();
  const a=await enter();
  await host("card",{title:"新入口"});
  const {cards:[one,two]}=await host("card",{title:"已有入口"});
  const msg=(kind,text,source,card=one.id)=>({card,kind,text,source});
  await Promise.all([
    peer("post",msg("understanding","两个入口需要一致","agy")),
    host("post",msg("understanding","还需支持刷新","human")),
    peer("post",msg("suggestion","添加刷新后回归用例","codex")),
  ]);
  const {posts}=await host("sync");
  assert.equal(posts.length,3);
  const p=posts.find(p=>p.kind==="suggestion");
  assert.equal(p.author,a.me);
  assert.equal(p.source,"codex");
  await assert.rejects(peer("post",msg("decision","通过","human")),/权限/);
  await assert.rejects(host("post",{...msg("question","依据","human",two.id),reply:p.id}),/变化/);
  const decision={card:one.id,post:p.id,text:"覆盖两个入口",outcome:"accepted"};
  await assert.rejects(peer("resolve",decision),/权限/);
  await host("resolve",decision);
  await assert.rejects(host("resolve",{...decision,outcome:"declined"}),/变化/);
  const {posts:approved}=await peer("sync");
  assert.equal(approved.at(-1).reply,p.id);
  assert.equal(approved.at(-1).outcome,"accepted");
  assert.equal((await host("remove",{member:a.me})).posts.length,4);
});
