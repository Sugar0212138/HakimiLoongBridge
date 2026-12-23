// Wall-clock acceptance test. No external CLI, model, account or Chrome profile.
import { spawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { createAppService } from "../src/backend/app-service.mjs";
import { createWorkerRuntime } from "../src/desktop/backend-worker.mjs";
import { GeminiChannel } from "../src/desktop/gemini-channel.mjs";
import { unpackSnapshot } from "../src/shared/runtime-policy.mjs";
import { JobService } from "../src/backend/job-service.mjs";
import { ProjectRegistry } from "../src/backend/project-registry.mjs";
import { Storage, signalFile, readJSON } from "../src/backend/storage.mjs";
import { waitJob, waitOptions } from "./wait-job.mjs";

const {values} = parseArgs({options: { seconds: { type:"string", default:"14400" },
  "desktop-worker": {type:"boolean",default:false}, "web-receipt": {type:"boolean",default:false} }});
const webReceipt=values["web-receipt"];
const desktop=values["desktop-worker"] || webReceipt;
const seconds = Number(values.seconds);
assert.ok(Number.isInteger(seconds) && seconds >= 4 && seconds <= 14400);
const full = seconds === 14400;
const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-long-run-"));
const project = path.join(dir, "synthetic");
const store = new Storage(dir), projects = new ProjectRegistry(dir);
const counts = { launches:0, snapshots:0, tray:0, windows:0, reminders:0, model:0, webpage:desktop?0:null, quota:0, controller:0 };
if (webReceipt) Object.assign(counts,{receiptReads:0,finalChecks:0});
const blocked = name => () => { counts[name]++; throw Error("Unexpected external operation from monitor: " + name); };
const empty = async () => [];
const env = { HOME:dir, USERPROFILE:dir, CODEX_HOME:dir, SystemRoot:process.env.SystemRoot || "" };
const input = {project_id:"synthetic",goal:"Long test",callerId:"test-runner",source:"gemini-web",
  request_id:"turn-"+randomUUID(),dispatch_key:"exec-"+randomUUID(),principal:{id:"test-runner",allowedProjects:["synthetic"]}};
const binding={profile:randomUUID(),url:"https://gemini.google.com/app/synthetic"};
// Drive the same SQLite, receipt, and optional review logic as the desktop.
// Replace only the native transport. There is never an actual browser peer.
class OfflineChannel extends GeminiChannel {
  listen() {}
  send(frame) {
    if (frame.type==="check_final" && frame.request_id===input.request_id && frame.url===binding.url) {
      counts.finalChecks++;
      return;
    }
    blocked(frame.type==="quota"?"quota":"webpage")();
  }
}
async function offlineChannel() {
  const channel=new OfflineChannel(store,{env,exe:path.join(dir,"never-launch")});
  await channel.ready;
  assert.ok(channel.db,channel.error);
  if (!channel.saved) {
    assert.equal(counts.windows,1,"binding was lost on restart");
    channel.db.bind(binding);
    channel.db.touch(binding.profile,binding.url,"Synthetic test");
    channel.saved=binding;
    const at=Date.now();
    channel.save({request_id:input.request_id,dispatchKey:input.dispatch_key,profile:binding.profile,
      conversation:binding.url,project:input.project_id,createdAt:at,confirmedAt:at,completedAt:at,status:"completed",
      prompt:input.goal,reply:"Task submitted",bookmark:{count:0},endEvidence:"footer",
      anchor:{id:"synthetic-user",index:0,responseId:"synthetic-answer",
        displayDigest:createHash("sha256").update(input.goal).digest("hex")}});
  }
  assert.deepEqual(channel.saved,binding);
  Object.assign(channel,{child:{kill(){}},online:binding,peer:binding.profile,supportsReview:true,supportsFinalCheck:true});
  assert.ok(channel.canReview(channel.db.get(input.request_id)),"original turn cannot be resolved");
  return channel;
}
const windows=new Set();
const createWindow = async () => {
  counts.windows++;
  const options={
    store, home:dir, env, desktop:true, projects,
    boards:{ sessions:empty }, workOrders:{ list:empty }, friction:{ list:empty },
    engine:{ live:new Map(),app:{child:null, models:[], rpc:blocked("model")}, dispatch:blocked("model"),
      readCodexQuota:blocked("quota"), info:(configuredMode,runningJobs) => ({configuredMode, runningJobs, activeDriver:"none", state:"idle"}) },
    overseer:{ live:new Map(),list:empty, send:blocked("controller"), refreshQuota:blocked("quota"),
      getCachedQuota:({allowProbe}) => { if (allowProbe) blocked("quota")(); return {windows:[],fetchedAt:0}; } },
    gemini:webReceipt ? await offlineChannel() : {command:blocked("webpage"),async resources(){return null;},close(){}},
    health:async () => ({status:"ok", codex:{found:true,warnings:[]},agy:{found:true,warnings:[]},
      reverseBridge:{logEntries:0},localSessions:{}}),
    onLongTaskReminder:() => {counts.reminders++;},
  };
  if (!desktop) return createAppService(options);
  const runtime=createWorkerRuntime(options);
  windows.add(runtime);
  let token,previous;
  return {
    async snapshot() {
      const packet=await runtime.handleMessage({kind:"desktop_poll",args:{scope:"all"},token});
      previous=unpackSnapshot(JSON.parse(JSON.stringify(packet)),previous);
      token=packet.token;
      return previous;
    },
    getDesktopSummary:()=>runtime.handleMessage({kind:"desktop_summary"}),
    async receipt() {
      const state=await runtime.handleMessage({kind:"gemini_web",action:"status"});
      assert.equal(state.receiptError,undefined);
      assert.equal(state.turns.length,1);
      assert.equal(state.turns[0].request_id,input.request_id);
      counts.receiptReads++;
      return state.turns[0].receipt;
    },
    async close() {
      await runtime.handleMessage({kind:"shutdown",abortLocal:true});
      windows.delete(runtime);
    }
  };
};
const cap = { found:true, flags:Object.fromEntries(["--json","-o","--config","--cd","--sandbox"].map(key=>["exec "+key,true])) };
let launchedAt, exitTime;
const service = new JobService(dir,{
  env, store, projects, checkGitChanges:false, probe:async () => cap,
  launch:() => {
    counts.launches++;
    assert.equal(counts.launches,1);
    launchedAt = performance.now();
    const child = spawn(process.execPath, ["-e", [
      'process.stdin.resume()',
      'const log = event => console.log(JSON.stringify(event))',
      'log({type:"thread.started",thread_id:"thr-bridge-soak"})',
      'const item = {type:"command_execution",id:"batch1",command:"simulated benchmark"}',
      'log({type:"item.started",item})',
      'setTimeout(() => {',
      '  log({type:"item.completed",item})',
      '  log({type:"item.completed",item:{type:"agent_message",text:"local simulation finished"}})',
      '  log({type:"turn.completed"})',
      '}, ' + seconds * 1000 + ')',
    ].join("\n")], {env, cwd:project, windowsHide:true, shell:false,stdio:"pipe"});
    child.once("exit", () => {exitTime = performance.now();});
    return child;
  },
});
let finished = false;
try {
  await fs.mkdir(project);
  await projects.register({id:"synthetic",rootDir:project});
  const policy = {expectedMinutes:60,hardLimitMinutes:480};
  await projects.setLongTask("synthetic",policy);
  if (webReceipt) {
    await store.updateSettings({activeController:"gemini"});
    await service.reserveWebTarget(input.project_id,{mode:"new",request_id:input.request_id,dispatch_key:input.dispatch_key});
  }
  const {job:{jobId}} = await service.submitTask(input);
  const waiting = waitJob(waitOptions(["--job",jobId,"--data-dir",dir,"--timeout-seconds", String(seconds + 60)]));
  const start = performance.now();
  let job;
  do {
    await delay(50);
    job = await service.getJob(jobId);
    assert.equal(job.needsHumanAction, false, job.error);
    if (!["queued","running"].includes(job.status)) throw Error(job.error || job.status);
    assert.ok(performance.now() - start < 20000,"startup timeout");
  } while (!job.logStatus.lastEventAt || !job.childPid);
  const {startedAt,deadlineAt} = job.longTask;
  assert.equal(Date.parse(deadlineAt)-Date.parse(startedAt),480*60000);
  let foreground = await createWindow();
  let switched = false, restored = false, reportAt = 0, lastQuiet = 0;
  const snapshot = async app => {counts.snapshots++;return app.snapshot();};
  const tray = async app => {counts.tray++;return app.getDesktopSummary();};
  while (true) {
    const now = performance.now();
    const elapsed = (now - launchedAt) / 1000;
    if (!switched && elapsed >= seconds / 2) {
      await store.updateSettings({activeController:webReceipt?"agy":"gemini"});
      await projects.setLongTask("synthetic",null);
      const retry = await service.submitTask(input);
      assert.equal(retry.job.jobId,jobId);
      assert.equal(retry.deduplicated,true);
      await foreground.close?.();
      foreground = await createWindow();
      switched = true;
    }
    const views = await Promise.all([snapshot(foreground),tray(foreground)]);
    if (webReceipt) {
      assert.equal((await foreground.receipt())?.job_id,jobId);
      if (switched && elapsed>=seconds*0.75 && !restored) {
        await store.updateSettings({activeController:"gemini"});
        restored=true;
      }
    }
    for (const view of views) {
      const row = view.longTasks.find(j => j.jobId === jobId);
      assert.ok(row);
      assert.equal(row.longTask.startedAt,startedAt);
      assert.equal(row.longTask.deadlineAt,deadlineAt);
      if (row.status === "running") {
        assert.equal(view.engine?.runningJobs ?? view.runningJobs,1);
        if (elapsed < seconds - 1) assert.ok(row.lastAliveAt && !row.needsHumanAction);
        if (row.lastEventAt === job.logStatus.lastEventAt) lastQuiet = elapsed;
      }
    }
    if (now >= reportAt) {
      console.log(JSON.stringify({at:new Date(),desktop,jobId,seconds,elapsed,...counts}));
      reportAt = now + 900000;
    }
    if (elapsed >= seconds || exitTime) break;
    await delay(Math.min(seconds>=600 ? 30000 : 200, Math.max(10,(seconds - elapsed) * 1000)));
  }
  const receipt = await waiting;
  const result = await service.waitForJob(jobId, 10000);
  assert.equal(result.status,"succeeded",result.error);
  assert.equal(result.executionCount,1);
  assert.ok(result.longTask.lastProgressAt);
  assert.equal(receipt.signal.jobId,jobId);
  assert.equal(receipt.signal.status,"completed");
  assert.equal((await readJSON(signalFile(dir,jobId,0))).status,"completed");
  assert.equal((await fs.readdir(path.join(dir,"signals"))).filter(s => s.startsWith(jobId+".w")).length,1);
  assert.equal((await snapshot(foreground)).longTasks[0].status,"succeeded");
  assert.equal((await tray(foreground)).runningJobs,0);
  if (webReceipt) {
    assert.ok(restored);
    for (let i=0;i<3;i++) {
      const receipt=await foreground.receipt();
      assert.equal(receipt.job_id,jobId);
      assert.equal(receipt.status,"succeeded");
      assert.equal(receipt.pending_review,true);
    }
    assert.equal(counts.finalChecks,1,"expected only the anchored read of the original reply");
  }
  assert.ok(switched);
  if (seconds===3600) assert.ok(counts.reminders<=1);
  else assert.equal(counts.reminders,seconds > 3600 ? 1 : 0);
  assert.equal(counts.quota + counts.controller + counts.model + (counts.webpage ?? 0),0);
  assert.ok(exitTime - launchedAt >= seconds * 1000);
  if (full) assert.ok(lastQuiet > 7200);
  console.log(JSON.stringify({passed:true,full,desktop,webReceipt,jobId,startedAt,finishedAt:result.finishedAt,
    elapsedSeconds:(exitTime-launchedAt)/1000,quietSeconds:lastQuiet,signals:1,...counts}));
  finished = true;
} finally {
  for (const worker of windows) await worker.handleMessage({kind:"shutdown",abortLocal:true});
  await service.dispose({abortActive:true});
  if (finished) await fs.rm(dir,{recursive:true,force:true,maxRetries:4});
  else console.warn("Local synthetic test store retained in " + dir);
}
