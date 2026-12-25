import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs,{readFile,writeFile} from "node:fs/promises";
import {parallelProject} from "../fixtures/parallel-project.mjs";
import {requiresDangerConfirmation} from "../../src/desktop/desktop-security.mjs";
import {createAppService} from "../../src/backend/app-service.mjs";
import {configureHarness} from "../../src/backend/harness-profile.mjs";
import {localContext} from "../../src/backend/harness-admin.mjs";
import {treeDir} from "../../src/backend/team-worktree.mjs";

test("two real process intervals overlap, keep uncommitted input, run a separate test and reviewer, then accept once",async t=>{
  const f=await parallelProject(t,{check:true});
  const req=await f.prepare(),id=req.id;
  assert.equal(f.calls.length,0);
  await Promise.all([f.call("start",req),f.call("start",req)]);
  const run=await f.wait(id);
  assert.equal(run.state,"completed",JSON.stringify(run));
  assert.equal(f.calls.length,3);
  assert.equal(new Set(f.calls.map(c=>c.cwd)).size,3);
  for(const {args} of f.calls) for(const flag of ["--ignore-user-config","--ephemeral","sandbox_workspace_write.exclude_slash_tmp=true"])
    assert.ok(args.includes(flag));
  const [a,b,c]=f.calls;
  assert.ok(Math.min(a.end,b.end)>Math.max(a.at,b.at));
  assert.ok(c.at>=Math.max(a.end,b.end));
  assert.equal(new Set(run.tasks.map(t=>t.thread).filter(Boolean)).size,3);
  assert.equal(run.tasks[2].evidence[0].checks[0].status,"passed");
  assert.equal((await f.call("list")).budget.jobs,3);
  assert.equal(await f.read("src/a.mjs"),"export const a=1;\n");
  const {options:[choice]}=await f.call("diff",{id});
  assert.ok(choice.confirm);
  assert.deepEqual(choice.diff.map(h=>h.path),["src/a.mjs","src/b.mjs"]);
  const adopt={id,choice:"AB",confirm:choice.confirm};
  await assert.rejects(f.call("adopt",{...adopt,confirm:"0".repeat(64)}));
  const lock=await f.service.workspaceLocks.acquire({workspaceDir:f.root,jobId:"other"});
  await assert.rejects(f.call("adopt",adopt),{code:"WORKSPACE_LOCKED"});
  assert.equal(await f.read("src/a.mjs"),"export const a=1;\n");
  await f.service.workspaceLocks.release({lockId:lock.lockId});
  const outcome=await Promise.allSettled([f.call("adopt",adopt),f.call("adopt",adopt)]);
  assert.equal(outcome.filter(o=>o.status==="fulfilled").length,1);
  assert.equal(await f.read("src/a.mjs"),"export const a=2;\n");
  assert.equal(await f.read("src/b.mjs"),"export const b=2;\n");
  assert.equal((await f.call("start",req)).state,"adopted");
  assert.equal(f.calls.length,3);
});

test("competing variants show overlaps and a failed independent test overrides the reviewer's pass",async t=>{
  const f=await parallelProject(t,{check:true}),req=await f.prepare("race"),{id}=req;
  await f.call("start",req);
  const run=await f.wait(id);
  assert.deepEqual(run.conflicts,["src/a.mjs"],JSON.stringify(run));
  assert.deepEqual(run.tasks[2].evidence.map(v=>v.verdict),["pass","fail"]);
  const {options:[a,b]}=await f.call("diff",{id});
  assert.equal(b.confirm,null);
  await assert.rejects(f.call("adopt",{id,choice:"B",confirm:a.confirm}));
  await f.write("src/a.mjs","user edit");
  await assert.rejects(f.call("adopt",{id,choice:"A",confirm:a.confirm}),/变化/);
  assert.equal(await f.read("src/a.mjs"),"user edit");
});

test("a paused pipeline withholds B and review, then B uses A's output",async t=>{
  const f=await parallelProject(t),req=await f.prepare("pipeline"),{id}=req;
  await f.call("start",req);
  await f.wait(id,r=>!!r.tasks[0].thread);
  await f.call("pause",{id});
  await f.wait(id,r=>r.tasks[0].status==="completed");
  assert.equal(f.calls.length,1);
  await f.call("resume",{id});
  const done=await f.wait(id);
  assert.equal(done.state,"completed",JSON.stringify(done));
  const {options:[choice]}=await f.call("diff",{id});
  assert.deepEqual(choice.diff[0].added,["export const a=3;"]);
  assert.equal(done.conflicts.length,0);
});

test("desktop-only requests reject changed payload, scope conflicts and grants before sending",async t=>{
  const f=await parallelProject(t);
  for(const op of ["start","adopt"]) assert.ok(requiresDangerConfirmation("app_project_relay",{parallel:{op}}));
  const service=createAppService({store:f.service.store,engine:{},overseer:{}});
  await assert.rejects(service.invokeAppTool("app_project_relay",{project_id:"pilot",parallel:{op:"list"}}),/桌面/);
  await assert.rejects(f.prepare("split",{b:{goal:"also",write:["src/a.mjs"]}}),/重叠/);
  await assert.rejects(f.prepare("split",{read:["../outside.txt"]}));
  const req=await f.prepare();
  await assert.rejects(f.call("start",{...req,plan:{...req.plan,goal:"changed"}}),/变化/);
  await f.write("src/b.mjs","changed");
  await assert.rejects(f.call("start",req),/变化/);
  await configureHarness(f.dir,"pilot",{write:[]});
  await assert.rejects(f.call("start",req),/授权|授予/);
  assert.equal(f.calls.length,0);
});

test("stopping an active CLI never resumes or replays it, even after recovery",async t=>{
  const f=await parallelProject(t);
  const req=await f.prepare("pipeline",{a:{goal:"wait",write:["src/a.mjs"]}}),{id}=req;
  await f.call("start",req);
  await f.wait(id,r=>!!r.tasks[0].thread);
  await f.call("cancel",{id});
  const done=await f.wait(id);
  assert.equal(done.state,"cancelled",JSON.stringify(done));
  await f.call("recover",{id});
  await f.call("start",req);
  await assert.rejects(f.call("start",{...req,plan:{...req.plan,goal:"different"}}),/已使用/);
  assert.equal(f.calls.length,1);
});

test("scope violation blocks dependencies, uncertain owner is never auto-retried",async t=>{
  const f=await parallelProject(t),req=await f.prepare("pipeline",{a:{goal:"extra",write:["src/a.mjs"]}}),{id}=req;
  await f.call("start",req);
  const result=await f.wait(id);
  assert.equal(result.state,"stopped");
  assert.match(result.tasks[0].error,/范围外/);
  assert.equal(f.calls.length,1);
  const file=path.join(f.dir,"team-queue.json");
  const rows=JSON.parse(await readFile(file,"utf8"));
  rows[0].status="running";
  rows[0].ownerPid=2147483647;
  rows[0].tasks[0].status="running";
  rows[0].tasks[0].childPid=process.pid;
  await writeFile(file,JSON.stringify(rows));
  assert.equal((await f.call("status",{id})).state,"uncertain");
  assert.equal((await f.call("recover",{id})).state,"uncertain");
  await assert.rejects(f.call("resume",{id}));
  rows[0].tasks[0].childPid=2147483647;
  await writeFile(file,JSON.stringify(rows));
  assert.equal((await f.call("recover",{id})).state,"stopped");
  await f.call("start",req);
  assert.equal(f.calls.length,1);
});

test("one failed competitor does not erase a verified survivor, changing its copy voids acceptance",async t=>{
  const f=await parallelProject(t);
  const req=await f.prepare("race",{a:{goal:"fail",write:["src/a.mjs"]}}),{id}=req;
  await f.call("start",req);
  const result=await f.wait(id);
  assert.equal(result.state,"stopped");
  assert.equal(result.tasks[2].evidence[0].id,"B");
  const {options}=await f.call("diff",{id});
  assert.equal(options.length,1);
  assert.ok(options[0].confirm);
  const ctx=await localContext(f.service,"pilot");
  const [run]=JSON.parse(await readFile(path.join(f.dir,"team-queue.json"),"utf8"));
  await writeFile(path.join(treeDir(ctx,run,"B"),"src/a.mjs"),"unverified");
  await assert.rejects(f.call("adopt",{id,choice:"B",confirm:options[0].confirm}),/candidate changed|候选/);
  assert.equal(await f.read("src/a.mjs"),"export const a=1;\n");
});

test("a model-only rejection cannot be adopted and insufficient budgets are detected before dispatch",async t=>{
  const f=await parallelProject(t);
  const req=await f.prepare("split",{goal:"reject",a:{goal:"update",write:["src/a.mjs"]}}),{id}=req;
  await f.call("start",req);
  const result=await f.wait(id);
  assert.equal(result.tasks[2].evidence[0].verdict,"fail");
  assert.equal((await f.call("diff",{id})).options[0].confirm,null);
  await configureHarness(f.dir,"pilot",{budget:{maxJobs:5}});
  await assert.rejects(f.prepare(),/任务预算/);
  assert.equal(f.calls.length,3);
  const g=await parallelProject(t,{check:true});
  await configureHarness(g.dir,"pilot",{budget:{maxVerifications:1}});
  await assert.rejects(g.prepare("race"),/独立检查预算/);
  assert.equal(g.calls.length,0);
});

test("local quality limits veto a positive reviewer without running generated code",async t=>{
  const f=await parallelProject(t,{check:true});
  await configureHarness(f.dir,"pilot",{quality:{mode:"block",maxAdded:0}});
  const req=await f.prepare("split",{a:{goal:"update",write:["src/a.mjs"]}}),{id}=req;
  await f.call("start",req);
  const verdict=(await f.wait(id)).tasks[2].evidence[0];
  assert.equal(verdict.quality.status,"blocked");
  assert.equal(verdict.verdict,"fail");
  assert.equal((await f.call("list")).budget.verifications,0);
  assert.equal((await f.call("diff",{id})).options[0].confirm,null);
});

test("reopening a completed batch never replays work, a failed second install restores dirty originals",async t=>{
  const f=await parallelProject(t);
  const req=await f.prepare("split",{a:{goal:"update",write:["src/a.mjs"]}}),{id}=req;
  await f.call("start",req);
  assert.equal((await f.wait(id)).state,"completed");
  await f.app.closeParallel(false);
  const app=createAppService({store:f.service.store,jobService:f.service,desktop:true,engine:{},overseer:{}});
  const again=(op,extra={})=>app.invokeAppTool("app_project_relay",
    {project_id:"pilot",parallel:{registration:f.registration,id,op,...extra}});
  assert.equal((await again("start",req)).state,"completed");
  const {options:[{confirm}]}=await again("diff");
  const orig=fs.link;
  let interrupted=false;
  t.mock.method(fs,"link",async(src,dest)=>{
    if(dest===path.join(f.root,"src/b.mjs") && !src.endsWith(".original")) {
      interrupted=true;
      assert.equal(await f.read("src/a.mjs"),"export const a=2;\n");
      throw Error("test disk fault");
    }
    return orig(src,dest);
  });
  await assert.rejects(again("adopt",{choice:"AB",confirm}),/test disk fault/);
  assert.ok(interrupted);
  assert.equal(await f.read("src/a.mjs"),"export const a=1;\n");
  assert.equal(await f.read("src/b.mjs"),"export const b=1;\n");
  assert.equal((await again("status")).state,"check_files");
  assert.equal((await f.service.workspaceLocks.listActive()).length,0);
  assert.equal(f.calls.length,3);
});
