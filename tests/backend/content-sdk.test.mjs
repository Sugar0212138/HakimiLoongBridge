import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {inspectContent} from "../../src/desktop/content-viewer.mjs";
import {createDesktopPlugins} from "../../src/desktop/desktop-plugins.mjs";
import {createWorkerRuntime} from "../../src/desktop/backend-worker.mjs";
import {Storage} from "../../src/backend/storage.mjs";

const text=await fs.readFile(new URL("../../packages/examples/paper.checklist.json",import.meta.url),"utf8");
const card=JSON.parse(text);
async function fixture(t) {
  const dir=await fs.mkdtemp(join(tmpdir(),"content-sdk-"));
  const manager=createDesktopPlugins(dir);
  t.after(async()=>{await manager.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:4});});
  const call=(input,expected=0)=>manager.manage({op:"content",input,expected});
  return {dir,manager,call,file:join(dir,"bridge-checklists-v1.json")};
}

test("declarative v1 rejects every executable entry, unrecognized permission, untrusted markup and resource overflow",async()=>{
  for(const fields of [{id:"bridge.feedback"},{id:"local.a/path"},{entry:"./demo.js"},{execute:"test"},
    {format:"bridge.official/1"},{format:"bridge.javascript/1"},{permissions:["feedback.local"]},
    {platform:"win32",isolation:true},{title:"a\u202Eb"},{title:"<script>"},{steps:["javascript:void(0)"]},
    {steps:["file:///sample"]},{steps:Array(13).fill("item")},{steps:["a\nb"]},{steps:["x".repeat(241)]}])
    assert.throws(()=>inspectContent(JSON.stringify({...card,...fields})),/无权限/);
  assert.throws(()=>inspectContent("字".repeat(5500)),/16 KiB/);
  assert.equal(inspectContent(text).card.steps.length,3);
});

test("preview, concurrent confirmation, replacement, disable and removal keep external data out of other modules",async t=>{
  const {manager,dir,call,file}=await fixture(t);
  const preview=await call({action:"preview",text,revision:0});
  await assert.rejects(fs.access(file),{code:"ENOENT"});
  const save={action:"save",revision:0,text,confirm:preview.digest};
  await assert.rejects(call({...save,text:JSON.stringify({...card,title:"changed"})}),/已变化/);
  const pair=await Promise.allSettled([call(save),call(save)]);
  assert.equal(pair.filter(p=>p.status==="fulfilled").length,1);
  const state=await call({action:"list"});
  assert.deepEqual(state.entries,[preview]);
  assert.equal(JSON.stringify(await manager.manage({op:"list"})).includes(card.title),false);
  await assert.rejects(call({...save,revision:1}),/更高版本/);
  const update=JSON.stringify({...card,version:2,title:"updated"});
  const next=await call({action:"preview",revision:1,text:update});
  const disabled=await manager.manage({op:"set",id:"bridge.checklists",expected:0,enabled:false});
  await assert.rejects(call({...save,revision:1,text:update,confirm:next.digest}),/刷新/);
  await assert.rejects(call({action:"list"},disabled.revision),{code:"PLUGIN_OFF"});
  const restart=createDesktopPlugins(dir);
  const enabled=await restart.manage({op:"set",id:"bridge.checklists",enabled:true,expected:disabled.revision});
  assert.deepEqual(await restart.manage({op:"content",expected:enabled.revision,input:{action:"list"}}),state);
  await restart.close();
  const shelf=await call({...save,revision:1,text:update,confirm:next.digest},enabled.revision);
  assert.equal(shelf.entries.length,1);
  const remove={action:"remove",revision:2,id:card.id,confirm:next.digest};
  await assert.rejects(call({...remove,confirm:preview.digest},enabled.revision),/已变化/);
  assert.equal((await call(remove,enabled.revision)).entries.length,0);
  assert.ok(!(await fs.readdir(dir)).some(name=>/jobs|feedback|memory|tasks/.test(name)));
});

test("damaged content affects only its viewer and core-only startup and headless calls do not load it",async t=>{
  const {manager,dir,call,file}=await fixture(t);
  await fs.writeFile(file,"bad data");
  await assert.rejects(call({action:"list"}),/清单库损坏/);
  assert.ok((await manager.manage({op:"list"})).items.some(e=>e.id==="bridge.feedback"&&e.enabled));
  assert.equal(await fs.readFile(file,"utf8"),"bad data");
  const safe=createDesktopPlugins(dir,{coreOnly:true});
  const payload={op:"content",expected:0,input:{action:"list"}};
  await assert.rejects(safe.manage(payload),{code:"PLUGIN_OFF"});
  await safe.close();
  const runtime=createWorkerRuntime({desktop:false,store:new Storage(dir),engine:{live:new Map()},overseer:{live:new Map()}});
  try {await assert.rejects(runtime.handleMessage({kind:"extensions",payload}));}
  finally {await runtime.handleMessage({kind:"shutdown"});}
});
