import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,readFile,readdir,rm,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {setTimeout as sleep} from "node:timers/promises";
import {z} from "zod";
import {compilePlugins,createPluginHost} from "../../src/backend/plugin-runtime.mjs";

const one="test.read",two="test.report";
function gate() {
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {resolve,promise};
}
function definition(name,{requires={},handle=(_,n)=>n,activate}={}) {
  return {
    manifest:{id:"bridge."+name,title:name,version:"1.0.0",coreApi:1,dataVersion:1,
      activation:"on-demand",platforms:["linux","win32","darwin"],permissions:["test.local"],
      provides:{[name]:1},requires,impact:"测试",projectScoped:true},
    contracts:{[name]:{input:z.number().int().min(0),output:z.number().int()}},
    activate:activate??(()=>({handle})),
  };
}
async function setup(t,definitions,options={}) {
  const dir=await mkdtemp(join(tmpdir(),"bridge-plugin-host-"));
  const hosts=[];
  const make=(extra={})=>{
    const host=createPluginHost({dir,definitions,authorize:()=>true,coreOnly:false,...options,...extra});
    hosts.push(host);
    return host;
  };
  t.after(async()=>{for(const host of hosts)await host.close();
    await rm(dir,{recursive:true,force:true,maxRetries:5});});
  const host=make();
  const change=async(name,enabled,registration)=>host.configure({id:"bridge."+name,
    expected:(await host.describe()).revision,enabled,registration});
  return {host,dir,make,change};
}
const rejects=(promise,code)=>assert.rejects(promise,e=>e.code===code);

test("catalog rejects ambiguous, incompatible or executable manifest inputs and cycles before activation",()=>{
  const a=definition(one),b=definition(two,{requires:{[one]:1}});
  const alter=patch=>({...a,manifest:{...a.manifest,...patch}});
  assert.throws(()=>compilePlugins([a,a]),/重复/);
  assert.throws(()=>compilePlugins([a,alter({id:"other.same"})]),/冲突/);
  assert.throws(()=>compilePlugins([b]),/缺少/);
  assert.throws(()=>compilePlugins([alter({provides:{[one]:2}}),b]),/兼容/);
  assert.throws(()=>compilePlugins([alter({requires:{[two]:1}}),b]),/循环/);
  assert.throws(()=>compilePlugins([alter({coreApi:2})]));
  assert.throws(()=>compilePlugins([alter({entry:"arbitrary.mjs"})]));
  assert.throws(()=>compilePlugins([{...a,contracts:{}}]),/契约/);
  assert.deepEqual(compilePlugins([b,a]).order.map(d=>d.meta.title),[one,two]);
});

test("only selected handlers activate once across concurrent demand, with no full catalog in context",async t=>{
  let loads=0,released=0;
  const reads=definition(one,{activate:async()=>{
    loads++;await sleep(15);
    return {handle:(_,n,ctx)=>{
      assert.deepEqual(Object.keys(ctx).sort(),["check","requestId","require","signal"]);
      return n+1;
    },dispose(){released++;}};
  }});
  const unused=Array.from({length:498},(_,i)=>definition("test.unused"+i,{activate(){throw Error("unrelated");}}));
  const reports=definition(two,{requires:{[one]:1},handle:(_,n,ctx)=>ctx.require(one,n)});
  const {host,dir}=await setup(t,[reports,reads,...unused]);
  const info=await host.describe();
  assert.equal(info.items.length,500);
  info.items[0].permissions.length=0;
  assert.equal((await host.describe()).items[0].permissions.length,1);
  assert.deepEqual(await readdir(dir),[]);
  assert.equal(loads,0);
  const values=await Promise.all(Array.from({length:20},(_,i)=>host.invoke(two,i)));
  assert.deepEqual(values,Array.from({length:20},(_,i)=>i+1));
  assert.equal(loads,1);
  assert.equal((await host.describe()).items.filter(i=>i.status==="active").length,2);
  assert.deepEqual(await readdir(dir),[]);
  await host.close();
  assert.equal(released,1);
  await rejects(host.invoke(one,1),"PLUGIN_OFF");
});

test("per-store switch survives restart, rejects stale edits, narrows by registration and invalidates dependencies",async t=>{
  const {host,dir,make,change}=await setup(t,[definition(one),definition(two,{requires:{[one]:1}})]);
  const other=make();
  const call=(registration,actor=host)=>actor.invoke(two,1,{scope:{registration}});
  assert.equal(await call("p1",other),1);
  await change(one,false,"p1");
  await rejects(call("p1",other),"PLUGIN_OFF");
  assert.equal(await call("p2"),1);
  assert.equal((await other.describe("p1")).items[1].status,"dependency");
  await rejects(host.configure({expected:0,id:"bridge."+one,enabled:true}),"PLUGIN_STALE");
  await change(one,false);
  await change(one,true,"p1");
  await rejects(call("p1",make()),"PLUGIN_OFF");
  await rejects(call("p2"),"PLUGIN_OFF");
  const safe=make({coreOnly:true});
  const file=join(dir,"bridge-plugins-v1.json");
  const saved=await readFile(file);
  await rejects(safe.configure({expected:0,id:"bridge."+one,enabled:true}),"PLUGIN_OFF");
  await rejects(safe.invoke(one,1),"PLUGIN_OFF");
  assert.deepEqual(await readFile(file),saved);
  await change(one,true);
  assert.equal(await call("p1",make()),1);
  await writeFile(file,'{"schema":2}');
  await rejects(host.invoke(one,1),"PLUGIN_SETTINGS");
  assert.equal((await safe.describe()).items[0].status,"safe");
  assert.equal(await readFile(file,"utf8"),'{"schema":2}');
});

test("permission is checked before activation, use, privileged operations and delivery; caller cannot request extra capabilities",async t=>{
  let used=0,allow=false;
  const phases=[];
  const {host,make}=await setup(t,[definition(one,{handle:async(_,n,ctx)=>{
    used++;
    if(n===2)return ctx.require(two,3);
    await ctx.check();
    allow=false;
    return n;
  }}),definition(two)],{authorize:({permissions,scope,phase})=>{
    assert.deepEqual(permissions,["test.local"]);
    assert.equal(scope.source,"desktop");
    phases.push(phase);
    return allow;
  }});
  const options={scope:{source:"desktop"}};
  await rejects(host.invoke(one,-1,options),"PLUGIN_INPUT");
  await rejects(host.invoke(one,0,{...options,version:2}),"PLUGIN_VERSION");
  await rejects(host.invoke(one,0,options),"PLUGIN_DENIED");
  await rejects(make({authorize:undefined}).invoke(one,0,options),"PLUGIN_DENIED");
  assert.equal(used,0);
  allow=true;
  await rejects(host.invoke(one,2,options),"PLUGIN_DENIED");
  await rejects(host.invoke(one,3,options),"PLUGIN_DENIED");
  assert.deepEqual(phases.slice(-4),["activate","invoke","operation","deliver"]);
  await rejects(make({platform:"unsupported"}).invoke(one,1),"PLUGIN_OFF");
});

test("disable drains one existing handler, refuses new calls and never delivers stale data after re-enable",async t=>{
  const entered=gate(),finish=gate();
  let stopped=0,calls=0;
  const {host,change}=await setup(t,[definition(one,{activate:()=>({
    async handle(){calls++;entered.resolve();return finish.promise;},dispose(){stopped++;}
  })})]);
  const running=host.invoke(one,5);
  await entered.promise;
  const view=await change(one,false);
  assert.deepEqual([view.items[0].status,view.items[0].pending,stopped],["draining",1,0]);
  await rejects(host.invoke(one,5),"PLUGIN_OFF");
  await change(one,true);
  await rejects(host.invoke(one,5),"PLUGIN_STALE");
  finish.resolve(1);
  await rejects(running,"PLUGIN_STALE");
  assert.equal(stopped,1);
  assert.equal(calls,1);
  assert.equal((await host.describe()).items[0].status,"ready");
});

test("withdrawal interrupts a blocked provider; timeout quarantines only the failed capability and never retries",async t=>{
  const started=gate();
  let calls=0;
  const {host,change}=await setup(t,[definition(one,{handle:async(_,n,ctx)=>{
    calls++;started.resolve();
    await new Promise(resolve=>ctx.signal.addEventListener("abort",resolve,{once:true}));
    return n;
  }}),definition(two)]);
  const running=host.invoke(one,7);
  await started.promise;
  const cancelled=rejects(running,"PLUGIN_DENIED");
  await host.revoke();
  await cancelled;
  await rejects(host.invoke(one,7,{timeoutMs:200}),"PLUGIN_TIMEOUT");
  await rejects(host.invoke(one,7),"PLUGIN_FAILED");
  assert.equal(calls,2);
  assert.equal(await host.invoke(two,4),4);
  assert.equal((await change(one,true)).items[0].status,"ready");
});

test("provider startup failure and invalid output remain isolated and require explicit retry",async t=>{
  let starts=0;
  const {host,change}=await setup(t,[definition(one,{activate(){
    if(++starts===1)throw Error("private data");
    return {handle:()=>({bad:true})};
  }}),definition(two)]);
  await rejects(host.invoke(one,1),"PLUGIN_LOAD");
  await rejects(host.invoke(one,1),"PLUGIN_FAILED");
  assert.equal(starts,1);
  await change(one,true);
  await rejects(host.invoke(one,1),"PLUGIN_OUTPUT");
  assert.equal((await host.describe()).items[0].status,"failed");
  assert.equal(await host.invoke(two,2),2);
});

test("escaped context expires on return and a crashing dependency blocks its callers",async t=>{
  let leaked;
  const {host}=await setup(t,[
    definition(one,{handle:()=>{throw new TypeError("private crash detail");}}),
    definition(two,{requires:{[one]:1},handle:(_,n,ctx)=>{leaked=ctx;return n;}}),
  ]);
  await host.invoke(two,0);
  await rejects(leaked.require(one,1),"PLUGIN_STALE");
  await rejects(host.invoke(one,2),"PLUGIN_CRASH");
  await rejects(host.invoke(two,1),"PLUGIN_OFF");
  assert.deepEqual((await host.describe()).items.map(x=>x.status),["failed","dependency"]);
});
