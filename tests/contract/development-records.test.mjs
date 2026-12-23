import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { changedFiles, checkRecords, createRecord, indexRecord, traceRecord, worktreeBaseline } from "../../scripts/dev-record.mjs";

const root=fileURLToPath(new URL("../..",import.meta.url));

function fixtureGit(dir) {
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^GIT_/i.test(name)));
  return (...args)=>execFileSync("git",["-c","user.name=Fixture","-c","user.email=fixture@example.invalid",
    "-c","commit.gpgsign=false","-c","core.autocrlf=false","-c","core.hooksPath=.git/no-hooks",...args],
    {cwd:dir,encoding:"utf8",windowsHide:true,env}).trim();
}

test("development records include all eight sections, revision status and indexed, linked ADRs",async()=>{
  const report=await checkRecords(root);
  assert.ok(report.records>0 && report.decisions>0);
  assert.deepEqual(report.problems,[]);
  const rules=await fs.readFile(path.join(root,"AGENTS.md"),"utf8");
  assert.match(rules,/docs\/development\/records\//);
  assert.match(rules,/docs\/adr\//);
});

test("record writer never overwrites work and staged checks read the actual index, not later edits",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bridge-docs-test-"));
  const git=fixtureGit(dir);
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5}));
  git("init","-q");
  await fs.cp(path.join(root,"docs/development/templates"),path.join(dir,"docs/development/templates"),{recursive:true});
  await fs.mkdir(path.join(dir,"docs/adr"));
  const file=await createRecord(dir,"change","fix-load","首次加载","2026-12-15");
  await assert.rejects(createRecord(dir,"change","fix-load","覆盖","2026-12-15"),{code:"EEXIST"});
  await assert.rejects(createRecord(dir,"adr","../bad","invalid"),/短名/);
  await fs.writeFile(path.join(dir,"docs/development/README.md"),"[登记](records/2026-12-15-fix-load.md)");
  await fs.writeFile(path.join(dir,"package.json"),"{}");
  git("add","--","package.json","docs");
  const staged=changedFiles(dir,{staged:true});
  assert.ok(staged.includes(file));
  const filename=path.join(dir,file);
  const valid=(await fs.readFile(filename,"utf8")).replace(/\{\{[^{}]+\}\}/g,"未提交的测试记录");
  await fs.writeFile(filename,valid);
  assert.ok((await checkRecords(dir,staged,{staged:true})).problems.some(p=>p.includes("未填写")));
  assert.deepEqual((await checkRecords(dir,staged)).problems,[]);
  assert.ok((await checkRecords(dir,["src/ui/app.ts"])).problems.some(p=>p.includes("同步")));
  git("add","--",file);
  assert.deepEqual((await checkRecords(dir,staged,{staged:true})).problems,[]);
  await fs.appendFile(filename,"\n[开发约定](../../../AGENTS.md)\n");
  await fs.writeFile(path.join(dir,"AGENTS.md"),"# 本地开发");
  git("add","--",file);
  assert.deepEqual((await checkRecords(dir,staged)).problems,[]);
  assert.ok((await checkRecords(dir,staged,{staged:true})).problems.some(p=>p.includes("链接不存在 AGENTS.md")));
  git("add","--","AGENTS.md");
  assert.deepEqual((await checkRecords(dir,staged,{staged:true})).problems,[]);
  await fs.appendFile(filename,"\n[越界](../../../../outside.md)\n");
  assert.ok((await checkRecords(dir)).problems.some(p=>p.includes("超出仓库")));
  await fs.writeFile(filename,valid+"\n[实验条件](../evidence/experiment.json)\n");
  assert.ok((await checkRecords(dir)).problems.some(p=>p.includes("链接不存在 docs/development/evidence")));
  const evidence=path.join(dir,"docs/development/evidence/experiment.json");
  await fs.mkdir(path.dirname(evidence));
  await fs.writeFile(evidence,'{"runs":');
  git("add","--",file,"docs/development/evidence");
  await fs.writeFile(evidence,'{"runs":[]}');
  assert.ok((await checkRecords(dir,changedFiles(dir,{staged:true}),{staged:true})).problems.some(p=>p.includes("实验 JSON")));
  assert.deepEqual((await checkRecords(dir)).problems,[]);
  git("add","--","docs/development/evidence");
  assert.deepEqual((await checkRecords(dir,changedFiles(dir,{staged:true}),{staged:true})).problems,[]);
  await fs.writeFile(filename,valid.replace(/^## 4\..*$/m,""));
  assert.ok((await checkRecords(dir)).problems.some(p=>p.includes("章节")));
});

test("writing change and ADR links preserves hand-written index notes and detects stale or asymmetric references",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bridge-notes-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5}));
  fixtureGit(dir)("init","-q");
  await fs.cp(path.join(root,"docs/development/templates"),path.join(dir,"docs/development/templates"),{recursive:true});
  const catalog=path.join(dir,"docs/development/README.md");
  await fs.writeFile(catalog,"# 维护手记\r\n\r\n## 功能与修复\r\n\r\n手写说明\r\n\r\n## 架构决策\r\n");
  const name="2026-12-15-startup.md";
  const change=await createRecord(dir,"change","startup","初次加载","2026-12-15");
  const adr=await createRecord(dir,"adr","startup","界面初始化","2026-12-15");
  assert.match(await fs.readFile(path.join(dir,change),"utf8"),/基线无法确认/);
  const inserted=await Promise.all([change,adr,change].map(file=>indexRecord(dir,file,"加载 [窗口]")));
  assert.equal(inserted.filter(Boolean).length,2);
  for (const file of [change,adr]) {
    assert.equal(await indexRecord(dir,file,"二次登记"),false);
    const body=(await fs.readFile(path.join(dir,file),"utf8")).replace(/\{\{[^{}]+\}\}/g,"复核记录");
    await fs.writeFile(path.join(dir,file),body);
  }
  const index=await fs.readFile(catalog,"utf8");
  assert.ok(index.includes("手写说明\r\n"));
  assert.doesNotMatch(index,/(?<!\r)\n/);
  await fs.appendFile(path.join(dir,adr),"\n[交付](../development/records/"+name+")\n");
  const invalid=await checkRecords(dir);
  assert.ok(invalid.problems.some(msg=>msg.includes("反向链接")));
  await fs.appendFile(path.join(dir,change),"\n[架构](../../adr/"+name+")\n");
  assert.deepEqual((await checkRecords(dir)).problems,[]);
  await fs.appendFile(catalog,"[重复](records/"+name+")\n[缺失](../adr/lost.md)\n");
  const errors=(await checkRecords(dir)).problems;
  assert.ok(errors.some(p=>p.includes("重复登记")));
  assert.ok(errors.some(p=>p.includes("不存在的记录")));
});

test("record trace distinguishes implementation references, first inclusion and later edits",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bridge-history-fixture-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5}));
  const git=fixtureGit(dir);
  git("init","-q");
  git("commit","--allow-empty","-qm","seed");
  const base=git("rev-parse","HEAD");
  await fs.cp(path.join(root,"docs/development/templates"),path.join(dir,"docs/development/templates"),{recursive:true});
  const file=await createRecord(dir,"change","fixture","首次记录","2026-12-15");
  const untracked=await traceRecord(dir,"fixture");
  assert.equal(untracked.pending,true);
  assert.equal(untracked.introducedBy,null);
  assert.deepEqual(untracked.references,[{ref:base,commit:base}]);
  git("add","--",file);
  git("commit","-qm","record");
  const origin=git("rev-parse","HEAD");
  await fs.appendFile(path.join(dir,file),"\n重复验证。\n");
  const edited=await traceRecord(dir,"fixture");
  assert.equal(edited.introducedBy,origin);
  assert.equal(edited.pending,true);
  git("add","--",file);
  git("commit","-qm","follow-up");
  const latest=await traceRecord(dir,"2026-12-15-fixture.md");
  assert.equal(latest.introducedBy,origin);
  assert.equal(latest.latestRecordCommit,git("rev-parse","HEAD"));
  assert.equal(latest.pending,false);
  await createRecord(dir,"change","fixture","第二篇","2026-12-16");
  await assert.rejects(traceRecord(dir,"fixture"),/指定日期/);
  await assert.rejects(traceRecord(dir,"../fixture"),/短名/);
});

test("a worktree baseline catches new code hidden behind older uncommitted records",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bridge-delta-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5}));
  const git=fixtureGit(dir);
  git("init","-q");
  await fs.cp(path.join(root,"docs/development/templates"),path.join(dir,"docs/development/templates"),{recursive:true});
  await fs.mkdir(path.join(dir,"docs/adr"));
  await fs.mkdir(path.join(dir,"src"));
  await fs.writeFile(path.join(dir,"docs/development/README.md"),"## 功能与修复\n\n## 架构决策\n");
  const record=await createRecord(dir,"change","pending","已有修改","2026-12-15");
  await indexRecord(dir,record,"已有修改");
  const note=path.join(dir,record);
  const valid=(await fs.readFile(note,"utf8")).replace(/\{\{[^{}]+\}\}/g,"部分情况无法确认");
  await fs.writeFile(note,valid);
  const input=path.join(dir,"src/start.mjs");
  await fs.writeFile(input,"export const active=0;");
  git("add","--","src");
  await fs.writeFile(input,"export const active=1;");
  const oldStatus=git("status","--porcelain");
  const since=await worktreeBaseline(dir);
  assert.equal(git("status","--porcelain"),oldStatus);
  assert.match(since,/^v1\.[a-f0-9]{64}\.[a-f0-9]{64}$/);
  const check=async()=> (await checkRecords(dir,null,{since})).problems;
  assert.deepEqual(await check(),[]);
  await fs.writeFile(input,"export const active=2;");
  assert.equal(git("status","--porcelain"),oldStatus);
  assert.ok((await check()).some(p=>p.includes("本轮")));
  await fs.appendFile(path.join(dir,"docs/development/README.md"),"\n更新目录\n");
  assert.ok((await check()).some(p=>p.includes("本轮")));
  await fs.appendFile(note,"\n补记本次启动修正。\n");
  assert.deepEqual(await check(),[]);
  await fs.writeFile(note,valid);
  await fs.writeFile(input,"export const active=1;");
  assert.deepEqual(await check(),[]);
  const other=path.join(dir,"src/新文件.mjs");
  await fs.writeFile(other,"export {};");
  assert.ok((await check()).some(p=>p.includes("本轮")));
  await fs.rm(other);
  await fs.rm(input);
  assert.ok((await check()).some(p=>p.includes("本轮")));
  await assert.rejects(checkRecords(dir,null,{since:"not-a-baseline"}),/基线/);
});
