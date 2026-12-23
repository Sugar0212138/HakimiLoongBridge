import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { LongTaskPolicySchema } from "../../src/shared/schemas.mjs";
import { startLongTask, executionTimeoutMs, longWaitSeconds, MINUTE_MS } from "../../src/shared/long-task.mjs";
import { createLongTaskMonitor } from "../../src/backend/long-task-monitor.mjs";
import { atomicJSON } from "../../src/backend/storage.mjs";
import { scan, waitOptions } from "../../scripts/wait-job.mjs";

async function store(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),"bridge-long-unit-"));
  t.after(() => fs.rm(dir,{recursive:true,force:true,maxRetries:5}));
  return dir;
}
const policy = {expectedMinutes:240,hardLimitMinutes:480};
const at = minutes => new Date(Date.UTC(2026,0,1) + minutes * MINUTE_MS).toISOString();

test("wait expiry, reminder and execution limit are independent", () => {
  assert.equal(executionTimeoutMs(),900000);
  assert.equal(executionTimeoutMs(undefined,82),82);
  assert.equal(executionTimeoutMs(policy),480 * MINUTE_MS);
  assert.ok(longWaitSeconds(policy) > 480 * 60);
  assert.equal(executionTimeoutMs({...policy, hardLimitMinutes:null}),0);
  assert.equal(startLongTask({...policy,hardLimitMinutes:null},at(0)).deadlineAt,null);
  assert.throws(() => executionTimeoutMs(policy,900000),/短于/);
  assert.throws(() => executionTimeoutMs({...policy,hardLimitMinutes:null},300),/短于/);
  for (const hardLimitMinutes of [0,240,239,481.2,10081]) {
    assert.throws(() => LongTaskPolicySchema.parse({...policy,hardLimitMinutes}));
  }
  const timing = startLongTask(policy,at(30));
  assert.deepEqual(timing,{startedAt:at(30),policy,remindAt:at(270),deadlineAt:at(510)});
});

test("local monitoring tolerates hours of silence and deduplicates across observers, restarts and rounds", async t => {
  const dir = await store(t);
  let minutes = 0, notices = 0, probes = 0, gone = false;
  const options = {clock:()=>Date.parse(at(minutes)),isExited:()=>{probes++;return gone;},onReminder:()=>{notices++;}};
  const monitor = createLongTaskMonitor(dir,options);
  const job = {projectId:"demo",jobId:"job_101",status:"running",ownerPid:17,longTask:startLongTask(policy,at(0))};
  for (minutes=0;minutes<240;minutes++) {
    const [row] = await monitor([job]);
    assert.ok(!row.overdue && !row.needsHumanAction);
    assert.equal(row.longTask.lastProgressAt,undefined);
  }
  assert.ok(probes < 60);
  assert.equal(notices,0);
  const second = createLongTaskMonitor(dir,options);
  await Promise.all([monitor([job]),second([job]),monitor([job])]);
  minutes = 300;
  const [row] = await createLongTaskMonitor(dir,options)([job]);
  assert.ok(row.overdue && row.lastAliveAt);
  assert.equal(notices,1);
  gone = true;
  minutes = 450;
  assert.ok((await monitor([job]))[0].needsHumanAction);
  assert.equal(job.status,"running");
  assert.equal(notices,1);
  gone = false;
  await monitor([{...job,whipCount:1,longTask:startLongTask(policy,at(200))}]);
  assert.equal(notices,2);
});

test("missed terminal signals fall back to the matching daemon job without inventing another round", async t => {
  const dir = await store(t);
  const opts = waitOptions(["--data-dir",dir,"--job","job_102","--timeout-seconds","0"]);
  const cache = new Map();
  const write = status => atomicJSON(path.join(dir,"service-jobs.json"),{jobs:[{jobId:"job_102",status,updatedAt:at(40)}]});
  await write("running");
  assert.equal(await scan(opts,cache),undefined);
  await write("interrupted");
  assert.equal((await scan(opts,cache)).signal.status,"failed");
  assert.equal(await scan({...opts,jobs:[{jobId:"job_102",whipCount:1}]}),undefined);
});

import { JobService } from "../../src/backend/job-service.mjs";
import { runCodexExec } from "../../src/backend/codex-runner.mjs";
import { spawn } from "node:child_process";

const capabilities = {found:true,flags:Object.fromEntries(["--json","-o","--config","--cd","--sandbox"].map(k=>["exec "+k,true]))};

test("an expired persisted deadline does not launch, and a near deadline uses the remaining time only", async t=>{
  const dir=await store(t);
  let launches=0;
  const run=deadlineAt=>runCodexExec({jobId:"local-deadline",cwd:dir,sandbox:"read-only",model:"",reasoningEffort:"high"},"fixture",{
    dir,cap:capabilities,env:{},deadlineAt,timeoutMs:480*MINUTE_MS,
    launch:()=>{
      launches++;
      return spawn(process.execPath,["-e","process.stdin.resume(); setTimeout(()=>{},30000)"],{
        cwd:dir,env:{},stdio:"pipe",windowsHide:true,shell:false});
    },
  });
  const timeout=e=>e.timedOut===true && e.cancelConfirmed===true;
  await assert.rejects(run(new Date(Date.now()-10000).toISOString()),timeout);
  assert.equal(launches,0);
  const start=performance.now();
  await assert.rejects(run(new Date(Date.now()+900).toISOString()),timeout);
  assert.equal(launches,1);
  assert.ok(performance.now()-start < 12000);
});

test("one AGY reservation survives host rejection and is consumed by only one concurrent dispatch",async t=>{
  const dir=await store(t),root=path.join(dir,"project");
  await fs.mkdir(root);
  const service=new JobService(dir,{autoStart:false,checkGitChanges:false,jobTimeoutMs:900000,env:{}});
  t.after(()=>service.dispose({abortActive:true}));
  await service.projects.register({id:"project",rootDir:root});
  const normal={expectedMinutes:30,hardLimitMinutes:60};
  await service.projects.setLongTask("project",normal);
  await service.projects.setNextAgyTask("project",policy);
  const task=goal=>service.submitTask({project_id:"project",goal,source:"agy",callerId:"local"});
  await assert.rejects(task("host rejected"),/短于/);
  assert.equal((await service.readJobs()).length,0);
  assert.deepEqual((await service.projects.get("project")).nextAgyLongTask,policy);
  service.options.jobTimeoutMs=0;
  const pair=await Promise.all([task("one"),task("two")]);
  const plans=pair.map(({job})=>job.longTask);
  assert.deepEqual(plans.map(v=>v.policy.expectedMinutes).sort((a,b)=>a-b),[30,240]);
  assert.ok(plans.every(v=>!v.startedAt && !v.deadlineAt));
  assert.equal((await service.projects.get("project")).nextAgyLongTask,undefined);
  await service.projects.setLongTask("project",null);
  assert.ok((await service.readJobs()).every(j=>j.longTask?.policy));
});

test("progress counts a real completed step once, never repeated events, text or activity",async t=>{
  const dir=await store(t);
  const item={id:"batch",type:"command_execution",command:"local test"};
  const events=[{type:"thread.started",thread_id:"local-thread"},{type:"item.started",item},
    ...Array(300).fill({type:"item.completed",item}),{type:"item.completed",item:{id:"result",type:"agent_message",text:"Done"}},
    {type:"turn.completed"}];
  await fs.writeFile(path.join(dir,"steps.ndjson"),events.map(e=>JSON.stringify(e)).join("\n"));
  let steps=0,total=0;
  const result=await runCodexExec({jobId:"local-busy",cwd:dir,sandbox:"read-only",model:"",reasoningEffort:"high"},"fixture",{
    dir,cap:capabilities,env:{},timeoutMs:0,
    onEvent:(_kind,_text,progress)=>{total++;if(progress) steps++;},
    launch:()=>spawn(process.execPath,["-e","process.stdin.resume();console.log(require('node:fs').readFileSync('steps.ndjson','utf8'))"],{
      cwd:dir,env:{},stdio:"pipe",windowsHide:true,shell:false}),
  });
  assert.equal(result.exitCode,0);
  assert.ok(total>=300);
  assert.equal(steps,1);
});
