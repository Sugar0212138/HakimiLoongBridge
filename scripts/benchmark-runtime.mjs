// Synthetic data only. No user history, live service, browser or CLI required.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { DEFAULT_SETTINGS, SnapshotSchema } from "../src/shared/schemas.mjs";
import { createSnapshotStream } from "../src/desktop/runtime-resources.mjs";
import { unpackSnapshot, snapshotInterval } from "../src/shared/runtime-policy.mjs";

const date="2026-12-13T00:00:00.000Z";
const threads=Array.from({length:12},(_,i)=>({
  id:"OV-"+String(i+1).padStart(3,"0"), sessionId:"session-"+i, title:"样例 "+i,
  cwd:"D:\\example",createdAt:date,updatedAt:date,status:"completed",
  turns:Array.from({length:12},(_,round)=>({
    round,prompt:"请检查样例 "+i+" 第 "+round+" 轮",startedAt:date,status:"completed",
    response:"分块读取历史记录，核对任务结果。".repeat(50),steps:["读取","检查"],
  })),
}));
const full=SnapshotSchema.parse({
  settings:DEFAULT_SETTINGS,scope:"all",models:[],engine:{configuredMode:"auto",activeDriver:"none",state:"idle",runningJobs:0},
  counts:{all:0,session:0,reverseCalls:0},healthSummary:{status:"ok",warningCount:0},
  overseerThreads:threads,jobs:[],selectedJob:null,sessions:[],board:null,boardAgentNames:[],
});
const edit=structuredClone(full);
edit.overseerThreads[0].turns.at(-1).response+="本轮完成";
const wire=v=>JSON.parse(JSON.stringify(v));
const size=v=>Buffer.byteLength(JSON.stringify(v));
const stream=createSnapshotStream();
const first=wire(stream.pack(full));
const base=unpackSnapshot(first);
const same=wire(stream.pack(full,first.token));
const oneEdit=wire(stream.pack(edit,same.token));
assert.deepEqual(unpackSnapshot(same,base),wire(full));
assert.deepEqual(unpackSnapshot(oneEdit,base),wire(edit));

function median(run) {
  for (let i=0;i<8;i++) run();
  const times=[];
  for (let i=0;i<51;i++) {
    const start=performance.now();
    run();
    times.push(performance.now()-start);
  }
  return Number(times.sort((a,b)=>a-b)[25].toFixed(3));
}
let token=oneEdit.token;
const fullTime=median(()=>wire(full));
const deltaTime=median(()=>{
  const packet=wire(stream.pack(full,token));
  unpackSnapshot(packet,base);
  token=packet.token;
});
console.log(JSON.stringify({
  sample:{threads:threads.length,turnsPerThread:12},
  jsonBytes:{full:size(full),first:size(first),unchanged:size(same),singleThreadEdit:size(oneEdit)},
  medianMs:{fullJsonRoundTrip:fullTime,unchangedHashAndJsonRoundTrip:deltaTime},
  idleSnapshotPollsPerMinute:{previous:24,balanced:60000/snapshotInterval({visible:true},false)},
},null,2));

if (process.argv.includes("--stress")) {
  // Keep the current renderer snapshot, just as the UI does. Do not force GC.
  const rssMiB=[];
  let current;
  for (let n=0;n<1000;n++) {
    const snapshot=n%10===0 ? edit : full;
    if (n%97===0) stream.clear();
    const packet=wire(stream.pack(snapshot,token));
    current=unpackSnapshot(packet,current);
    token=packet.token;
    assert.equal(current.overseerThreads[0].turns.at(-1).response,
      snapshot.overseerThreads[0].turns.at(-1).response);
    if (n%100===99) rssMiB.push(Number((process.memoryUsage.rss()/1048576).toFixed(1)));
  }
  assert.deepEqual(current,wire(full));
  console.log(JSON.stringify({iterations:1000,syntheticNodeRssMiBPer100:rssMiB}));
}
