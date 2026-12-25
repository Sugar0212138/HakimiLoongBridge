import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {objectives} from "../fixtures/objectives.mjs";
import {digest} from "../../src/backend/harness-profile.mjs";
import {randomUUID} from "node:crypto";

test("two repositories publish independently, failing paper remote preserves code receipt and can resume",{timeout:180000},async t=>{
  const {act,attach,host,card,paper,temp,run}=await objectives(t,"research");
  run(temp,"init","-q","-b","main",paper);
  run(paper,"add","paper.md");
  const commit=(dir,name)=>run(dir,"-c","user.name=fixture","-c","user.email=test@example.invalid","commit","-qam",name);
  commit(paper,"paper");
  const remote=path.join(temp,"paper-only.git");
  run(temp,"clone","--bare","--no-hardlinks",paper,remote);
  run(paper,"remote","add","origin",remote);
  const call=collaboration=>host.app.invokeAppTool("app_project_relay",{project_id:"paper",collaboration});
  const {registration}=await call({op:"list"});
  const {binding}=await call({op:"create",registration,goal:"paper",device:"test",name:"writer"});
  const write=action=>call({op:"write",registration,binding,action:{...action,request:randomUUID()}});
  const id=(await write({op:"card",title:"paper"})).board.cards[0].id;
  await write({op:"move",card:id,action:"claim",version:1});
  const code=(op,args={})=>call({op:"code",card:id,registration,binding,action:{op,...args}});
  const v=await code("inspect");
  await code("associate",{target:"main",request:randomUUID(),confirm:v.confirm});
  await host.write("move",{card:card.id,action:"claim",version:1});
  await host.bind();
  const a=await attach(host.id,"A",{board:{binding:host.binding,card:card.id}});
  const b=await attach("paper","B",{input:"git",board:{binding,card:id}});
  const make=async(root,p,branch)=>{
    run(root,"switch","-c",branch);
    await fs.appendFile(path.join(root,p),"next\n");
    commit(root,"ready");
    run(root,"push","origin",branch);
    return {kind:"publish",branch,commit:run(root,"rev-parse","HEAD"),summary:"ready",tests:"fixture",remote:"origin"};
  };
  const publish=async(invoke,plan,s)=>{
    const request=randomUUID();
    const {confirm}=await invoke("preview",{plan,request});
    const {id:delivery}=await invoke("apply",{plan,request,confirm});
    return act("linkDelivery",{source:s.id,delivery});
  };
  const first=await make(host.root,"code.txt","bridge/code");
  await publish(host.code,first,a);
  const second=await make(paper,"paper.md","bridge/article");
  run(paper,"remote","set-url","origin",path.join(temp,"unavailable.git"));
  await assert.rejects(publish(code,second,b),/远端/);
  const before=await act("outputs");
  assert.equal(before.deliveries[a.id].commit,first.commit);
  assert.equal(before.deliveries[b.id],undefined);
  run(paper,"remote","set-url","origin",remote);
  await publish(code,second,b);
  const after=await act("outputs");
  assert.deepEqual(before.deliveries[a.id],after.deliveries[a.id]);
  assert.equal(after.deliveries[b.id].commit,second.commit);
  assert.equal(run(remote,"rev-parse","main"),b.commit);
});

test("career dossier counts the experiment once, requires a personal basis and never invents missing experience",async t=>{
  const {act,attach,approve,citation,host}=await objectives(t);
  const gpu=await attach(host.id,"GPU"),paper=await attach("paper","article"),bridge=await attach("bridge","Bridge");
  const input=citation(gpu,{contribution:"implemented counter",basis:"review 3"});
  const a=await approve(input),b=await approve(citation(paper)),c=await approve(citation(bridge,{requirement:"delivery",
    contribution:"integrated tests",basis:"review 4",experiment:"build",value:"passing"}));
  const request={confirmed:true,publicScope:"resume",references:[a.reference,b.reference,c.reference]};
  await assert.rejects(act("career",{...request,confirmed:false}));
  await assert.rejects(act("career",{...request,references:[b.reference]}),/贡献/);
  const result=await act("career",request);
  assert.equal(result.items.length,2);
  assert.equal(result.items[0].refs.length,2);
  assert.match(result.items[0].bullet,/团队指标/);
  assert.deepEqual(result.gaps,["distributed"]);
  await act("revoke",{reference:a.reference});
  await assert.rejects(act("career",request));
});

test("research comparison requires equivalent settings, writes one reviewed paper line, and invalidates later conclusions",async t=>{
  const {act,attach,approve,citation,paper,host,other}=await objectives(t,"research");
  const gpu=await attach(host.id,"code"),doc=await attach("paper","article"),baseline=await attach("bridge","base");
  const measurement={input:digest("data"),device:"GPU fixture",toolchain:"test compiler",statistic:"median",
    metric:"latency",amount:20,unit:"ms",exit:0,mode:"simulated",direction:"lower",receipt:"log-1"};
  const ref=async(source,version,options)=> (await approve(citation(source,{value:undefined,experimentVersion:version,
    measurement:{...measurement,...options}}))).reference;
  const control=await ref(baseline,"a",{}),candidate=await ref(gpu,"b",{receipt:"log-2",amount:10});
  const otherRef=await ref(gpu,"c",{receipt:"log-3",mode:"measured",device:"different"});
  const mismatch=await act("compare",{control,candidate:otherRef});
  assert.deepEqual(mismatch.different,["mode","device"]);
  assert.equal(mismatch.sentence,undefined);
  const change={control,candidate,paper:doc.id,path:"paper.md",line:1,approved:true};
  await assert.rejects(act("paper",{...change,candidate:otherRef}),/不一致/);
  const preview=await act("paper",change);
  assert.match(preview.diff.after,/模拟数据/);
  assert.match(preview.diff.after,/20 ms.*10 ms/);
  await assert.rejects(act("adopt",{...change,confirm:"0".repeat(64)}),/变化/);
  const dest=path.join(paper,"paper.md");
  assert.match(await fs.readFile(dest,"utf8"),/^GPU/);
  const result=await act("adopt",{...change,confirm:preview.confirm});
  assert.equal(result.status,"adopted");
  assert.equal(await fs.readFile(dest,"utf8"),preview.diff.after+"\nmaterial\n");
  assert.equal(host.git("status","--porcelain"),"");
  assert.equal((await act("outputs")).drafts[0].needsReview,false);
  await fs.writeFile(path.join(other,"code.txt"),"new version");
  assert.equal((await act("outputs")).drafts[0].needsReview,true);
  await assert.rejects(act("adopt",{...change,confirm:preview.confirm}));
});
