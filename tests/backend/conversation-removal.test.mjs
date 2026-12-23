import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import vm from "node:vm";
import {createConversationRemoval} from "../../src/desktop/conversation-removal.mjs";
import {openGeminiDB} from "../../src/desktop/gemini-db.mjs";
import {ThreadLeaseStore} from "../../src/backend/thread-leases.mjs";

async function setup(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bridge-remove-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const calls=[], jobs=[], orders=[];
  const a=crypto.randomUUID(), b=crypto.randomUUID(), agy=crypto.randomUUID(), local=crypto.randomUUID();
  const threads=[{id:"ov",sessionId:"s",title:"owner",conversationId:agy}];
  const leases=new ThreadLeaseStore(dir);
  const ctx={dir,calls,jobs,orders,threads,leases,a,b,agy,local,
    web:rows=>fs.writeFile(path.join(dir,"service-jobs.json"),JSON.stringify({jobs:rows}))};
  ctx.service=createConversationRemoval({
    store:{dir,jobs:async()=>jobs}, workOrders:{list:async()=>orders},leases,
    overseer:{list:async()=>threads,getCachedConversations:()=>[{id:local,title:"local"}],
      cleanLocalConversation:async id=>{calls.push(["agy",id]);return {ok:!ctx.fail};},
      delete:async id=>calls.push(["overseer",id])},
    gemini:{removalInfo:()=>({title:"fixture",linked:true,canDelete:true,
      dispatches:ctx.refs || [{request_id:"r",project:"p",dispatchKey:"k"}]}),
      removeConversation:async ({url},original)=>calls.push(["gemini",url,original])},
    sessionCwd:async id=>[a,b].includes(id) ? dir : undefined,
    binary:async()=>"fake",run:async(_,args)=>{
      assert.ok(await leases.findConflict(args[2]));
      calls.push(args);
      if (ctx.fail) throw Error("CLI failed");
    }
  });
  return ctx;
}
test("desktop removal uses exact dispatch ownership, refuses shared, stale and leased choices",async t=>{
  const {a,b,service,web,leases,calls}=await setup(t);
  const job={source:"gemini-web",projectId:"p",dispatchKey:"k",requestId:"r",codexSessionId:a,status:"succeeded"};
  const target={kind:"gemini",id:"https://gemini.google.com/app/example",profile:"p"};
  await web([job,{...job,dispatchKey:"k2",codexSessionId:b}]);
  const plan=await service.inspect(target);
  assert.deepEqual(plan.linked,[{id:a,blocked:""}]);
  await assert.rejects(service.execute(plan,{codex:[b]}),/关联/);
  await web([job,{...job,requestId:"another"}]);
  await assert.rejects(service.execute(plan,{codex:[a]}),/共用/);
  await web([job]);
  const lease=await leases.acquire({kind:"terminal_tui",threadId:a});
  await assert.rejects(service.execute(plan,{codex:[a]}),/占用/);
  assert.deepEqual(calls,[]);
  await leases.release({leaseId:lease.leaseId});
  await service.execute(plan,{});
  assert.deepEqual(calls,[["gemini",target.id,false]]);
  calls.length=0;
  await service.execute(plan,{original:true,codex:[a]});
  assert.deepEqual(calls,[["gemini",target.id,true],["delete","--force",a]]);
  assert.equal(await leases.findConflict(a),null);
});
test("an idempotent retry in another chat protects the original session even with only one job",async t=>{
  const ctx=await setup(t);
  const db=await openGeminiDB(ctx.dir);
  const binding={profile:"p",url:"https://gemini.google.com/app/first"};
  const row={profile:"p",conversation:binding.url,request_id:"r",project:"p",dispatchKey:"k"};
  try {
    db.save(row);
    db.save({...row,request_id:"same-chat"});
    assert.equal(db.dispatches(binding)[0].shared,0);
    db.save({...row,request_id:"retry",conversation:binding.url+"-other"});
    ctx.refs=db.dispatches(binding);
  } finally { db.close(); }
  await ctx.web([{source:"gemini-web",projectId:"p",dispatchKey:"k",requestId:"r",codexSessionId:ctx.a,status:"succeeded"}]);
  const plan=await ctx.service.inspect({kind:"gemini",id:binding.url,profile:binding.profile});
  assert.match(plan.linked[0].blocked,/其他对话/);
  await assert.rejects(ctx.service.execute(plan,{codex:[ctx.a]}),/共用/);
  assert.deepEqual(ctx.calls,[]);
});
test("AGY cleanup needs explicit opt in, unchanged identity and a successful CLI response",async t=>{
  const ctx=await setup(t);
  const {service,threads,calls,agy,a,jobs,local}=ctx;
  jobs.push({sessionId:"s",threadId:a,status:"succeeded"});
  const plan=await service.inspect({kind:"overseer",id:"ov"});
  assert.deepEqual(plan.linked,[{id:a,blocked:""}]);
  await service.execute(plan,{});
  assert.deepEqual(calls,[["overseer","ov"]]); calls.length=0;
  threads[0].status="running";
  await assert.rejects(service.execute(plan,{original:true}),/正在运行/);
  threads[0].status="idle"; threads[0].conversationId=local;
  await assert.rejects(service.execute(plan,{original:true}),/变化/);
  assert.deepEqual(calls,[]);
  threads[0].conversationId=agy;
  ctx.fail=true;
  await assert.rejects(service.execute(plan,{original:true,codex:[a]}),/AGY 未确认/);
  assert.deepEqual(calls,[["agy",agy]]);
  ctx.fail=false; calls.length=0;
  const unmounted=await service.inspect({kind:"agy",id:local});
  await assert.rejects(service.execute(unmounted,{}),/变化/);
  await service.execute(unmounted,{original:true});
  assert.deepEqual(calls,[["agy",local]]);
});
test("Codex direct deletion requires an existing UUID and releases its lease on CLI failure",async t=>{
  const ctx=await setup(t);
  const {service,leases,a,calls}=ctx;
  for (const id of ["--all","last","../file",crypto.randomUUID()]) {
    await assert.rejects(service.inspect({kind:"codex",id}),/本机 Codex/);
  }
  const plan=await service.inspect({kind:"codex",id:a});
  await assert.rejects(service.execute(plan,{}),/变化/);
  ctx.fail=true;
  await assert.rejects(service.execute(plan,{original:true}),/CLI failed/);
  assert.deepEqual(calls,[["delete","--force",a]]);
  assert.equal(await leases.findConflict(a),null);
});

test("Gemini deletion clicks the exact sidebar row only and needs a new success notice",async()=>{
  const source=await fs.readFile(new URL("../../chrome/gemini/deletions.js",import.meta.url),"utf8");
  const url="https://gemini.google.com/app/the-one";
  const window={}; window.top=window;
  const visible={getClientRects:()=>[1],closest:()=>null,getAttribute:()=>null};
  let handler,links=[],menus=[],dialogs=[],notices=[],calls=[],interfere=false,location=new URL(url);
  const button=(innerText,click)=>({...visible,innerText,click:()=>{calls.push(innerText);click();}});
  const confirm=button("删除",()=>{dialog.isConnected=false;links=[];notices=[{...visible,innerText:"对话已删除"}];});
  const dialog={...visible,innerText:"删除此对话？",querySelector:()=>null,querySelectorAll:()=>[confirm]};
  const del=button("Delete",()=>{menus=[];dialogs=[dialog];if(interfere)location.pathname="/app/another";});
  const menu={...visible,id:"m",querySelectorAll:()=>[del]};
  const more=button("More",()=>{menus=[menu];});
  const item={querySelectorAll:s=>s==="a[href]" ? [link] : [more],contains:obj=>obj===link||obj===more};
  const link={...visible,href:url,closest:s=>s.startsWith("li,") ? item : null};
  const list={...visible,querySelectorAll:()=>links};
  const document={addEventListener(){},removeEventListener(){},querySelectorAll:s=>
    s.startsWith("nav,")?[list]:s.startsWith('[role="menu"]')?menus:s.startsWith('[role="dialog"]')?dialogs:
      s.startsWith('[role="alert"]')?notices:[]};
  vm.runInNewContext(source,{window,document,location,URL,setTimeout,clearTimeout,chrome:{runtime:{
    id:"self",getManifest:()=>({version:"test"}),onMessage:{addListener(fn){handler=fn;}}}}});
  const send=dest=>new Promise(resolve=>handler({op:"delete_chat",version:"test",url:dest,expires:Date.now()+8000},{id:"self"},resolve));
  links=[link];
  assert.ok((await send(url+"-other")).error);
  assert.deepEqual(calls,[]);
  interfere=true;
  assert.ok((await send(url)).error);
  assert.deepEqual(calls,["More","Delete"]);
  interfere=false;location.href=url;dialogs=[];calls=[];
  const result=await send(url);
  assert.equal(result.deleted,true,JSON.stringify({result,calls}));
  assert.equal(result.url,url);
  assert.deepEqual(calls,["More","Delete","删除"]);
});

// Simulate a collapsed Material sidebar. Opening the confirmation makes the
// application root inert. The conversation ID lives on a sibling of the menu.
async function sidebarFixture({outcome="toast",draft=false,duplicate=false,replaceLink=false,otherDialog=false}={}) {
  const source=await fs.readFile(new URL("../../chrome/gemini/deletions.js",import.meta.url),"utf8");
  const url="https://gemini.google.com/u/1/app/selected",location=new URL(url);
  const window={};window.top=window;
  const calls=[],observers=new Set(),events=new Map();
  let handler,expanded=false,modal=false,opened=false,deleted=false;
  const node={closest:()=>null,querySelector:()=>null,getAttribute:()=>null,getClientRects:()=>[1]};
  const click=(innerText,fn)=>({...node,innerText,click(){calls.push(innerText);fn();}});
  const peer={...node,href:url+"-other",innerText:"同名"};
  const link={...node,href:url+"?authuser=1",innerText:"同名",isConnected:true,querySelectorAll:()=>[],
    closest:s=>s.startsWith("nav,")?list:s.startsWith("li,")?link:null,parentElement:{closest:()=>item}};
  const toggle=click("展开菜单",()=>{expanded=true;});
  const more=click("更多选项",()=>{opened=true;});
  const item={contains:el=>el===link||el===more,querySelectorAll:s=>s==="a[href]"?[link]:[more]};
  const list={...node,isConnected:true,contains:el=>el===item||el===link,
    closest:s=>modal && s.includes("inert")?list:null,
    querySelectorAll:()=>deleted?[peer]:duplicate?[peer,link,{...link}]:[peer,link]};
  const del=click("delete_outline 删除",()=>{
    modal=true;opened=false;
    if (replaceLink) link.href=peer.href;
  });
  const menu={...node,querySelectorAll:()=>[del]};
  const confirm=click("删除",()=>{
    // The toast precedes dialog teardown and the list update.
    if (outcome==="toast") notices.push({...node,innerText:"已删除这段对话 撤销"});
    queueMicrotask(()=>{
      modal=false;dialog.isConnected=false;deleted=true;
      if (outcome==="landing") location.pathname="/u/1/app";
      if (outcome==="account-change") location.pathname="/u/0/app";
      for (const o of observers) o.cb();
    });
  });
  const dialog={...node,isConnected:true,innerText:otherDialog?"删除所有对话？":"要删除这段对话吗？",querySelectorAll:()=>[confirm]};
  const notices=[{...node,innerText:"对话已删除"}];
  const document={body:{},addEventListener:(key,fn)=>events.set(key,fn),removeEventListener:key=>events.delete(key),
    querySelectorAll(s){
      if (s.startsWith("nav,")) return expanded?[list]:[];
      if (s.startsWith("button[aria-label]")) return expanded?[]:[toggle];
      if (s.startsWith('[role="menu"]')) return opened?[menu]:[];
      if (s.startsWith('[role="dialog"]')) return modal?[dialog]:[];
      if (s.startsWith('[role="alert"]')) return notices;
      if (s.startsWith("rich-textarea") && draft) return [{...node,textContent:"未发送"}];
      return [];
    }};
  class Observer {
    constructor(cb){this.cb=cb;}
    observe(){observers.add(this);}
    disconnect(){observers.delete(this);}
  }
  vm.runInNewContext(source,{window,document,location,URL,MutationObserver:Observer,
    setTimeout:fn=>setTimeout(fn,15),clearTimeout,
    chrome:{runtime:{id:"self",getManifest:()=>({version:"test"}),onMessage:{addListener(fn){handler=fn;}}}}});
  const result=await new Promise(resolve=>handler({op:"delete_chat",version:"test",url,expires:Date.now()+8000},{id:"self"},resolve));
  assert.equal(observers.size,0);
  assert.equal(events.has("pointerdown"),false);
  return {result,calls,url};
}
test("Gemini expands the sidebar and checks the pinned row behind an inert confirmation dialog",async()=>{
  for (const outcome of ["toast","landing"]) {
    const {result,calls,url}=await sidebarFixture({outcome});
    assert.deepEqual(calls,["展开菜单","更多选项","delete_outline 删除","删除"]);
    assert.equal(result.deleted,true,result.error);
    assert.equal(result.url,url);
  }
});
test("Gemini refuses drafts, duplicate URLs, a replaced anchor and a bulk-delete prompt",async()=>{
  for (const options of [{draft:true},{duplicate:true},{replaceLink:true},{otherDialog:true}]) {
    const {result,calls}=await sidebarFixture(options);
    assert.ok(result.error);
    assert.ok(!calls.includes("删除"));
    if (options.draft) assert.deepEqual(calls,[]);
  }
});
test("a stale toast or account change after confirmation never counts as a successful deletion",async()=>{
  for (const outcome of ["missing","account-change"]) {
    const {result,calls}=await sidebarFixture({outcome});
    assert.match(result.error,/无法核实删除结果/);
    assert.equal(calls.filter(label=>label==="删除").length,1);
    assert.ok(!result.deleted);
  }
});
