import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {randomUUID} from "node:crypto";
import {createPluginHost} from "../../src/backend/plugin-runtime.mjs";
import {desktopDefinitions,createDesktopPlugins} from "../../src/desktop/desktop-plugins.mjs";
import {query} from "../../src/backend/query-plugins.mjs";
import {specialistHost} from "../../src/backend/specialist-plugins.mjs";

const load=async(name,minor)=>({action:"import",text:await fs.readFile(new URL(
  "../../packages/official/"+name+"-1."+minor+".0.bridge.json",import.meta.url),"utf8")});
const pack=(view,id)=>view.items.find(item=>item.id===id).pack;
async function setup(t,options={}) {
  const dir=await fs.mkdtemp(join(tmpdir(),"bridge-official-"));
  const make=()=>createPluginHost({dir,definitions:desktopDefinitions(dir),...options});
  const host=make();
  t.after(async()=>{await host.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:4});});
  const apply=async request=>{
    const expected=(await host.describe()).revision;
    const operation={op:"package",request,expected};
    const {confirm}=await host.packages(operation);
    return host.packages({...operation,confirm});
  };
  return {dir,host,make,apply,file:join(dir,"bridge-plugins-v1.json")};
}

for(const [platform,arch] of [["win32","x64"],["darwin","arm64"],["linux","x64"]]) {
  test("offline release selection, upgrade, corruption and restoration on "+platform+"-"+arch+" (simulated)",async t=>{
    const {host,make,apply,file,dir}=await setup(t,{platform,arch});
    const id="bridge.materials";
    const data=join(dir,"untouched.json");
    await fs.writeFile(data,'{"draft":"unsent"}');
    const minimal=await apply({action:"preset",name:"minimal"});
    assert.ok(minimal.items.every(i=>!i.enabled));
    const imported=await apply(await load("materials",1));
    assert.equal(imported.items.find(i=>i.id===id).enabled,false);
    assert.equal(pack(imported,id).version,"1.1.0");
    const full=await apply({action:"preset",name:"full"});
    assert.ok(full.items.every(i=>i.enabled));
    const next=await apply(await load("materials",2));
    assert.equal(pack(next,id).rollback,"1.1.0");
    const reverted=await apply({action:"rollback",id});
    assert.equal(pack(reverted,id).version,"1.1.0");
    await apply(await load("materials",2));
    const settings=JSON.parse(await fs.readFile(file,"utf8"));
    settings.packs[id].current.rules.question="replace data";
    await fs.writeFile(file,JSON.stringify(settings));
    const restart=make();
    const recovered=pack(await restart.describe(),id);
    assert.equal(recovered.recovered,true);
    assert.equal(recovered.version,"1.1.0");
    settings.packs[id].previous.rules={};
    await fs.writeFile(file,JSON.stringify(settings));
    assert.equal(pack(await restart.describe(),id).version,undefined);
    await restart.close();
    assert.equal(pack(await apply({action:"remove",id}),id),undefined);
    assert.equal(pack(await apply(await load("materials",1)),id).version,"1.1.0");
    assert.equal(await fs.readFile(data,"utf8"),'{"draft":"unsent"}');
  });
}

test("only pinned offline JSON is accepted, stale previews do not expand permissions",async t=>{
  const {host,apply,dir}=await setup(t);
  const request=await load("placement",1);
  for(const change of [{rules:{tie:"memory"}},{entry:"../any.js"},{permissions:["profile.approved"]},
    {coreApi:2},{requires:{"nodes.recommend":1}},{dataVersion:3},{id:"bridge.pdf"}])
    await assert.rejects(apply({...request,text:JSON.stringify({...JSON.parse(request.text),...change})}));
  await assert.rejects(apply({...request,text:"{"}));
  const incompatible=createPluginHost({dir,definitions:desktopDefinitions(dir),platform:"linux",arch:"mips"});
  await assert.rejects(incompatible.packages({op:"package",expected:0,request}),/不兼容/);
  await incompatible.close();
  const view=await host.packages({op:"package",expected:0,request});
  assert.equal((await host.describe()).revision,0);
  await assert.rejects(host.packages({op:"package",expected:0,request:await load("placement",2),confirm:view.confirm}),
    {code:"PLUGIN_STALE"});
  await host.configure({id:"bridge.pdf",enabled:false,registration:"pilot",expected:0});
  await assert.rejects(host.packages({op:"package",expected:0,request,confirm:view.confirm}),{code:"PLUGIN_STALE"});
  await apply({action:"preset",name:"development"});
  await apply({action:"preset",name:"research"});
  assert.equal((await host.describe("pilot")).items.find(i=>i.id==="bridge.pdf").status,"restricted");
});

test("a failed atomic swap or interrupted staging leaves the active release intact",async t=>{
  const {dir,apply,file,make}=await setup(t);
  await apply(await load("placement",1));
  const original=fs.rename;
  const rename=t.mock.method(fs,"rename",async(src,dest)=>{
    if(dest===file)throw Object.assign(Error("no space"),{code:"ENOSPC"});
    return original(src,dest);
  });
  try {await assert.rejects(apply(await load("placement",2)),{code:"ENOSPC"});}
  finally {rename.mock.restore();}
  assert.ok(!(await fs.readdir(dir)).some(file=>file.endsWith(".tmp")));
  await fs.writeFile(file+".interrupted.tmp","{");
  const restart=make();
  assert.equal(pack(await restart.describe(),"bridge.placement").version,"1.1.0");
  await restart.close();
});

test("changing a rule invalidates the outstanding suggestion without issuing a second query",async t=>{
  const {dir,apply}=await setup(t);
  const started=Promise.withResolvers(),released=Promise.withResolvers();
  let count=0;
  const original=query(dir,"nodes.recommend",{},{candidates:async()=>{
    count++;started.resolve();await released.promise;return [];
  }});
  await started.promise;
  await apply(await load("placement",1));
  released.resolve();
  await assert.rejects(original,{code:"PLUGIN_STALE"});
  assert.equal(count,1);
});

test("managed package versions actually change the isolated tie rule and the profile template",async t=>{
  const {dir}=await setup(t);
  const manager=createDesktopPlugins(dir);
  t.after(()=>manager.close());
  const install=async request=>{
    const op={op:"package",expected:(await manager.manage({op:"list"})).revision,request};
    const preview=await manager.manage(op);
    await manager.manage({...op,confirm:preview.confirm});
  };
  const base={source:randomUUID(),alias:"a",reason:"",node:randomUUID(),instance:randomUUID(),
    space:randomUUID(),commit:"a".repeat(40),cores:8,memoryMiB:512,duration:10,queue:0,estimate:10,bytes:0};
  const other={...base,source:randomUUID(),cores:4,memoryMiB:1024};
  const pick=()=>query(dir,"nodes.recommend",{},{candidates:async()=>[base,other]});
  assert.equal((await pick()).chosen,base.source);
  await install(await load("placement",1));
  assert.equal((await pick()).chosen,other.source);
  await install(await load("placement",2));
  assert.equal((await pick()).chosen,base.source);
  const host=specialistHost(dir,{source:"profile"});
  t.after(()=>host.close());
  const render=()=>host.invoke("materials.compose",{target:{direction:"hpc",requirements:[]},items:[{
    id:"id",revision:"1",identity:"fixture",entry:{date:"today",skills:[],role:"test",action:"measure",
      alias:"",authors:"",status:"none",result:"a",basis:"ref",reason:"",limit:""},
    choice:{showAuthors:false,showMetrics:false,showResult:true}}]});
  const original=await render();
  await install(await load("materials",2));
  assert.match((await render()).body,/上述条件/);
  await install({action:"remove",id:"bridge.materials"});
  assert.deepEqual(await render(),original);
});
