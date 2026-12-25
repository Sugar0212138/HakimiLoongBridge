import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs/promises";
import {randomUUID} from "node:crypto";
import {centerDevices} from "../fixtures/center-devices.mjs";
import {createDesktopPlugins} from "../../src/desktop/desktop-plugins.mjs";
import {createProjectCenter} from "../../src/backend/project-center.mjs";
import {atomicJSON,readJSON} from "../../src/backend/storage.mjs";

async function location(t,rights) {
  const {node,local,call}=await centerDevices(t);
  const server=await node({rights:["view",...rights]});
  const {id}=await server.pair();
  const stateFile=path.join(server.dir,"state-v1.json");
  const state=await readJSON(stateFile,null);
  const job={id:randomUUID(),request:randomUUID(),space:randomUUID(),device:server.device,check:"diff",status:"running",
    commit:server.config.baseline,epoch:1,heartbeat:Date.now(),at:Date.now()-21600000,bytes:0};
  state.jobs.push(job);
  const write=()=>atomicJSON(stateFile,state);
  await write();
  const log=path.join(server.dir,job.id+".log");
  const observe=request=>call({op:"observe",link:id,request});
  const logs=fields=>observe({kind:"logs",job:job.id,...fields});
  return {local,call,observe,logs,log,write,job,server};
}

test("P05 observation switches on each side preserve the device, receipt and summary",async t=>{
  const {local,server,call,observe,logs,job}=await location(t,["metrics","logs"]);
  const set=async(dir,enabled)=>{
    const menu=createDesktopPlugins(dir);
    try {
      await menu.manage({op:"set",id:"bridge.observation",enabled,expected:(await menu.manage({op:"list"})).revision});
    } finally {await menu.close();}
  };
  const metrics=()=>observe({kind:"metrics"});
  assert.equal((await metrics()).kind,"metrics");
  await set(local,false);
  await assert.rejects(metrics(),/扩展已关闭/);
  await assert.rejects(logs(),/扩展已关闭/);
  assert.equal((await call({op:"devices"})).hosts.length,1);
  await set(local,true);
  await set(server.dir,false);
  await assert.rejects(metrics());
  await assert.rejects(logs());
  await call({op:"refreshLocations",force:true});
  assert.equal((await call({op:"devices"})).hosts.length,1);
  await set(server.dir,true);
  assert.equal((await logs()).job,job.id);
  assert.equal((await metrics()).kind,"metrics");
});

test("N04 metrics and logs require separate explicit grants and fresh authorization",async t=>{
  const {observe,logs}=await location(t,[]);
  await assert.rejects(observe({kind:"metrics"}));await assert.rejects(logs());
  const ok=await location(t,["metrics"]);
  const m=await ok.observe({kind:"metrics"});
  assert.ok(m.total>0);assert.ok(m.free<=m.total);assert.equal(m.utilization,null);
  await assert.rejects(ok.logs());
  ok.server.grant.directory=false;
  await ok.server.write();
  await assert.rejects(ok.observe({kind:"metrics"}));
});

test("N04 on-demand UTF-8 windows mask credentials, detect rotation and handle unfinished lines",async t=>{
  const {logs,log,observe}=await location(t,["logs"]);
  const before="中".repeat(5459)+"\n";
  await fs.writeFile(log,before+"后续中文内容\nBearer brg_"+"a".repeat(43)+"\n");
  const first=await logs();
  assert.equal(first.body,before);assert.equal(first.cursor.offset,Buffer.byteLength(before));
  const second=await logs({cursor:first.cursor});
  assert.match(second.body,/后续中文内容/);assert.doesNotMatch(second.body,/brg_|�/);
  await fs.appendFile(log,Buffer.from("测").subarray(0,2));
  const wait=await logs({cursor:second.cursor});assert.equal(wait.pending,true);
  await fs.appendFile(log,Buffer.concat([Buffer.from("测").subarray(2),Buffer.from("\n")]));
  assert.equal((await logs({cursor:wait.cursor})).body,"测\n");
  await fs.writeFile(log,"轮转\n");
  const rotated=await logs({cursor:second.cursor});
  assert.ok(rotated.rotated&&rotated.incomplete);assert.equal(rotated.body,"轮转\n");
  await fs.writeFile(log,"z".repeat(17000)+"\nvalid\n");
  const tail=await logs({tail:true});
  assert.equal(tail.incomplete,true);assert.equal(tail.body,"valid\n");
  await assert.rejects(observe({kind:"logs",job:randomUUID()}));
});

test("N04 six-hour clock fixture, alerts are opt-in, one per failure cycle across restart, recovery and mute",async t=>{
  const {local,job,write,server}=await location(t,[]);
  const notifications=[];
  const start=()=>createProjectCenter(local,{notify:n=>notifications.push(n)});
  let call=start();
  const sync=()=>call({op:"refreshLocations",force:true});
  await sync();assert.equal((await call({op:"overview"})).stats.running,1);
  job.status="failed";await write();await sync();
  assert.deepEqual(notifications,[]);
  await call({op:"alerts",enabled:true});
  await sync();await sync();call=start();await sync();
  assert.deepEqual(notifications,[1]);
  job.status="running";job.heartbeat=Date.now();await write();await sync();
  assert.equal((await call({op:"overview"})).stats.attention,0);
  job.heartbeat-=60000;await write();await sync();await sync();
  assert.deepEqual(notifications,[1,1]);
  await server.close();await sync();await sync();
  assert.deepEqual(notifications,[1,1,1]);
  await server.restart();await sync();
  assert.deepEqual(notifications,[1,1,1]);
  await call({op:"alerts",enabled:false});await server.close();await sync();
  assert.deepEqual(notifications,[1,1,1]);
});
