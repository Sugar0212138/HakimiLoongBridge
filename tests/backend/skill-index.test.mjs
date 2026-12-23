import test from "node:test";
import assert from "node:assert/strict";
import { link,mkdir,mkdtemp,rm,utimes,writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { sampleProject } from "../../scripts/benchmark-context.mjs";
import { adminAction,localContext } from "../../src/backend/harness-admin.mjs";
import { selectedSkills,skillNames } from "../../src/backend/harness-skills.mjs";
import { parseSkill } from "../../src/backend/skill-documents.mjs";
import { searchSkillIndex,syncSkillIndex } from "../../src/backend/skill-index.mjs";
import { routeQuestion } from "../../src/backend/context-router.mjs";
import { claimContext,contextAction,recheckWebContext,webSessionKey } from "../../src/backend/task-context.mjs";
import { WebAuthStore } from "../../src/backend/web-auth.mjs";
import { configureHarness } from "../../src/backend/harness-profile.mjs";
import { JobService } from "../../src/backend/job-service.mjs";

const id="optics-extra";
const question="波前畸变 Zernike";
const document=(name,body)=>"---\nname: "+name+"\ndescription: >-\n  光学\n  实验流程\nallowed-tools: arbitrary\n---\n# 合成示例\n"+body;
const content=document(id,"背景资料".repeat(400)+"\n## 像差拟合\n按波前畸变提取 Zernike 系数");
async function fixture(t) {
  const dir=await mkdtemp(path.join(os.tmpdir(),"skill-test-"));
  const {ctx,service}=await sampleProject(dir);
  t.after(async()=>{
    await service.dispose({abortActive:true});
    await rm(dir,{recursive:true,force:true,maxRetries:5});
  });
  const folder=path.join(dir,"skills");
  const file=path.join(folder,id,"SKILL.md");
  await mkdir(path.dirname(file),{recursive:true});
  await writeFile(file,content);
  const admin=a=>adminAction(service,"pilot",a);
  const catalog=()=>admin({op:"skill_catalog"});
  const refresh=()=>syncSkillIndex(dir,skillNames,{force:true});
  const skills=()=>selectedSkills(question,[],[],{ctx,external:true});
  const authorize=async()=>{
    const {scope,entries}=await catalog();
    const ref={scope,id,hash:entries.find(x=>x.id===id).hash};
    await admin({op:"skill_access",...ref,enabled:true});
    return ref;
  };
  return {dir,folder,file,admin,ctx,service,catalog,refresh,skills,authorize};
}

test("bounded Markdown parser handles blocks, fences, multiline fields and overlapping windows",()=>{
  const raw=document(id,"~~~js\n## fake\n~~~\n## 真的标题\n"+"a".repeat(2000));
  const parsed=parseSkill("\uFEFF"+raw.replaceAll("\n","\r\n"),id);
  assert.equal(parsed.description,"光学 实验流程");
  assert.equal(parsed.hash.length,64);
  assert.equal(parsed.sections.length,5);
  assert.equal(parsed.sections[0].heading,"合成示例");
  assert.ok(parsed.sections.slice(1).every(x=>x.heading==="真的标题" && x.text.length<=640));
  assert.throws(()=>parseSkill(raw,"other"));
  assert.throws(()=>parseSkill(raw.replace("name:","name: bad\nname:"),id));
  assert.throws(()=>parseSkill(raw+"\n## split\n".repeat(520),id));
  assert.throws(()=>parseSkill(document("../outside","x"),"../outside"));
});

test("trusted discovery ignores shadowed, oversized, invalid and hard-linked files",async t=>{
  const {folder,dir,catalog,refresh}=await fixture(t);
  const extra=async(name,data)=>{
    const target=path.join(folder,name,"SKILL.md");
    await mkdir(path.dirname(target));
    await writeFile(target,data);
  };
  await extra("code-review",document("code-review","shadowed"));
  await extra("codex-collab",document("codex-collab","private"));
  await extra("oversize",document("oversize","a".repeat(131072)));
  await extra("broken","bad");
  await extra("invalid-utf",Buffer.concat([Buffer.from(document("invalid-utf","test")),Buffer.of(0xff)]));
  await mkdir(path.join(folder,"linked"));
  await writeFile(path.join(dir,"outside"),document("linked","unrelated"));
  await link(path.join(dir,"outside"),path.join(folder,"linked","SKILL.md"));
  const result=await refresh();
  assert.equal(result.invalid,4);
  assert.equal(result.indexed,skillNames.length+1);
  assert.deepEqual((await catalog()).entries.map(g=>g.id),[id]);
  assert.equal((await refresh()).indexed,0);
});

test("body hits select the right section, respect project scope, builtin opt-outs and generic MCP isolation",async t=>{
  const {ctx,admin,catalog,skills,authorize,service,dir}=await fixture(t);
  assert.deepEqual(await skills(),[]);
  assert.equal((await catalog()).entries[0].enabled,false);
  const ref=await authorize();
  assert.match((await admin({op:"skill_preview",...ref})).guide,/背景资料/);
  assert.deepEqual(await searchSkillIndex(ctx,question,{mode:"metadata",external:true}),[]);
  for (const mode of ["body","hybrid"])
    assert.equal((await searchSkillIndex(ctx,question,{mode,external:true}))[0].id,id);
  const [item]=await skills();
  assert.ok(item.excerpt && item.external && item.bytes<1024);
  assert.equal(item.section,"像差拟合");
  assert.match(item.reason,/正文/);
  assert.match(item.guide,/Zernike/);
  assert.doesNotMatch(item.guide,/背景资料/);
  assert.equal((await admin({op:"guidance",query:question}))[0].id,id);
  assert.deepEqual((await routeQuestion(ctx,question)).skills,[]);
  assert.equal((await routeQuestion(ctx,question,{task:true})).skills[0].id,id);
  const other=path.join(dir,"other");
  await mkdir(other);
  await service.projects.register({id:"other",rootDir:other});
  const ctx2=await localContext(service,"other");
  assert.deepEqual(await selectedSkills(question,[],[],{ctx:ctx2,external:true}),[]);
  await assert.rejects(adminAction(service,"other",{op:"skill_access",...ref,enabled:true}),/项目/);
  assert.equal((await selectedSkills("计时范围",[],[],{ctx}))[0].id,"performance-analysis");
  assert.deepEqual(await selectedSkills("计时范围",[],["performance-analysis"],{ctx}),[]);
  await admin({op:"skill_access",...ref,enabled:false});
  assert.deepEqual(await skills(),[]);
  assert.equal((await catalog()).entries[0].enabled,false);
});

test("repeated sections cannot monopolize the shortlist and the end of a long request is searchable",async t=>{
  const {folder,admin,catalog,ctx}=await fixture(t);
  for (const name of ["first","second","third","fourth"]) {
    await mkdir(path.join(folder,name));
    const body=["first","second"].includes(name) ? "\n## Zernike\nZernike\n".repeat(380) : "识别波前的 Zernike 系数。";
    await writeFile(path.join(folder,name,"SKILL.md"),document(name,body));
  }
  const {scope,entries}=await catalog();
  for (const {id,hash} of entries)
    await admin({op:"skill_access",scope,id,hash,enabled:true});
  const prompt=Array.from({length:90},(_,i)=>"term"+i).join(" ")+" Zernike";
  const results=await selectedSkills(prompt,[],[],{ctx,external:true});
  assert.equal(new Set(results.map(g=>g.id)).size,3);
  assert.ok(results.every(g=>g.guide.includes("Zernike")));
  assert.deepEqual(await selectedSkills("谢谢",[],[],{ctx,external:true}),[]);
});

test("a timestamp touch keeps consent, replacement, deletion and restoration require fresh consent",async t=>{
  const {file,refresh,skills,catalog,admin,authorize}=await fixture(t);
  const ref=await authorize();
  await utimes(file,new Date(0),new Date(0));
  assert.equal((await refresh()).indexed,0);
  assert.equal((await skills())[0].version,ref.hash.slice(0,12));
  await writeFile(file,content.replace("系数","权重"));
  await assert.rejects(admin({op:"skill_access",...ref,enabled:true}),/已变化/);
  assert.deepEqual(await skills(),[]);
  assert.equal((await refresh()).indexed,1);
  assert.equal((await catalog()).entries[0].enabled,false);
  await authorize();
  await rm(file);
  assert.equal((await refresh()).removed,1);
  assert.equal((await catalog()).entries.length,0);
  await writeFile(file,content);
  assert.equal((await catalog()).entries[0].enabled,false);
});

test("reopening the service preserves grants but a fresh registration cannot inherit them",async t=>{
  const {dir,authorize,ctx}=await fixture(t);
  const ref=await authorize();
  const reopened=new JobService(dir,{autoStart:false});
  try {
    const read=()=>adminAction(reopened,"pilot",{op:"skill_catalog"});
    assert.equal((await read()).entries[0].enabled,true);
    await reopened.projects.remove("pilot");
    await reopened.projects.register({id:"pilot",rootDir:ctx.root});
    const next=await read();
    assert.notEqual(next.scope,ref.scope);
    assert.equal(next.entries[0].enabled,false);
    await assert.rejects(adminAction(reopened,"pilot",{op:"skill_access",...ref,enabled:true}),/项目/);
  } finally {await reopened.dispose({abortActive:true});}
});

test("Gemini handoff rechecks the approved file at click time, with no automatic attachment",async t=>{
  const {dir,service,file,authorize}=await fixture(t);
  await service.store.updateSettings({activeController:"gemini"});
  await configureHarness(dir,"pilot",{enabled:true,shareRelay:true,callers:["owner"]});
  await new WebAuthStore(dir).issueToken({callerId:"owner",allowedProjects:["pilot"]});
  await authorize();
  const act=a=>contextAction(service,"pilot",a);
  const {registration}=await act({op:"list"});
  const task=await act({op:"save",registration,expected:0,fields:{purpose:"research",targets:["gemini"],
    goal:"光学",constraints:"",decisions:"",next:"",jobs:[],notes:[]}});
  const req={registration,task:task.id,prompt:question,target:"gemini",session:webSessionKey("test","chat"),caller:"owner"};
  assert.doesNotMatch((await act({op:"preview",...req})).prompt,/像差拟合/);
  const {skills}=await act({op:"recommend",...req});
  const selection={skills:skills.map(({id,version})=>({id,version})),notes:[]};
  const packet=await act({op:"preview",...req,selection});
  assert.match(packet.prompt,/像差拟合/);
  const {intent}=await claimContext(service,"pilot",packet.ticket,"gemini",req.session,packet.prompt);
  await recheckWebContext(service,"pilot",intent,packet.prompt);
  await writeFile(file,content+" 新版");
  await assert.rejects(recheckWebContext(service,"pilot",intent,packet.prompt),/推荐项/);
});

test("local task extras require explicit selection and revalidate the source and grant at delivery",async t=>{
  const {service,authorize,admin,file}=await fixture(t);
  const ref=await authorize();
  const act=a=>contextAction(service,"pilot",a);
  const {registration}=await act({op:"list"});
  const task=await act({op:"save",registration,expected:0,fields:{purpose:"research",targets:["agy"],
    goal:"测量",constraints:"",decisions:"",next:"",jobs:[],notes:[]}});
  const req={registration,task:task.id,prompt:question,target:"agy"};
  const {skills}=await act({op:"recommend",...req});
  assert.equal(skills.length,1);
  assert.ok(skills[0].external && !skills[0].guide);
  const selection={skills:skills.map(({id,version})=>({id,version})),notes:[]};
  const preview=()=>act({op:"preview",...req,selection});
  assert.doesNotMatch((await act({op:"preview",...req})).prompt,/像差拟合/);
  const packet=await preview();
  assert.match(packet.prompt,/外部资料/);
  assert.match(packet.prompt,/像差拟合/);
  assert.ok(packet.bytes<=8192);
  await admin({op:"skill_access",...ref,enabled:false});
  await assert.rejects(claimContext(service,"pilot",packet.ticket,"local"),/推荐项/);
  await authorize();
  const next=await preview();
  await writeFile(file,content+" 变更");
  await assert.rejects(claimContext(service,"pilot",next.ticket,"local"),/推荐项/);
  await assert.rejects(preview(),/推荐项/);
});
