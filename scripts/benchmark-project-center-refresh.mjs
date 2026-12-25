// Exercise the real retry/coalescing code on a synthetic clock. No external
// service, model, filesystem data, or real long-running job is required.
import assert from "node:assert/strict";
import {setTimeout as delay} from "node:timers/promises";
import {createLocations} from "../src/backend/center-locations.mjs";
import {snapshotInterval,summaryInterval,resourceModes} from "../src/shared/runtime-policy.mjs";

const original=Date.now;
const horizon=6*3600000;
async function sample(resourceMode,scenario) {
  let now=original(),calls=0,bytes=0,last=0,alerts=0;
  Date.now=()=>now;
  const link={id:"one",host:"host",slot:"slot",expires:now+horizon+1000};
  const hidden=scenario.startsWith("hidden");
  const state={links:[link],hosts:[{id:"host",name:"sample"}]};
  if(scenario==="hiddenOptIn")state.alerts={enabled:true,open:{}};
  const api=createLocations("synthetic",{read:async()=>state,update:async fn=>fn(state),notify:n=>{alerts+=n;},
    probe:async(_slot,_prior,summary)=>{
      assert.equal(summary,true);
      calls++;
      if(scenario==="offline")throw Object.assign(Error("disconnected"),{code:"NODE_OFFLINE"});
      const report={expires:link.expires,details:{at:now,jobs:[{id:"task",status:"running",heartbeat:now}]}};
      bytes+=Buffer.byteLength(JSON.stringify(report));
      return report;
    }});
  const desktop={resourceMode,visible:!hidden,collapsed:false};
  const tick=hidden?summaryInterval(desktop,false,false):snapshotInterval(desktop,false);
  for(let elapsed=0;elapsed<horizon;elapsed+=tick) {
    now=originalStart+elapsed;
    if(hidden) {
      assert.equal(snapshotInterval(desktop,false),0);
      if(!state.alerts||now-last<30000)continue;
      last=now;
    }
    await api.run({op:"refreshLocations"});
    const view=await api.valid();
    if(!hidden)assert.equal(view.entries.length,scenario==="offline"?0:1);
  }
  assert.equal(alerts,0);
  api.reset();
  assert.equal((await api.valid()).entries.length,0);
  return {resourceMode,scenario,tickMs:tick,requests:calls,simulatedBodyBytes:bytes};
}
const originalStart=original();
const results=[];
try {
  for(const mode of Object.keys(resourceModes)) {
    for(const condition of ["active","offline","hidden","hiddenOptIn"])results.push(await sample(mode,condition));
  }
} finally {Date.now=original;}
for(const row of results) {
  if(row.scenario==="hidden")assert.equal(row.requests,0);
  if(row.scenario==="offline")assert.ok(row.requests<400);
  if(row.scenario==="hiddenOptIn")assert.ok(row.requests<=720);
}
let probes=0;
const state={hosts:[{id:"host"}],links:[{id:"one",host:"host",expires:Date.now()+100000}]};
const locations=createLocations("synthetic",{read:async()=>state,probe:async()=>{
  probes++;await delay(200);
  return {expires:state.links[0].expires,details:{jobs:[],at:Date.now()}};
}});
const started=performance.now();
const network=Promise.all(Array.from({length:10},()=>locations.run({op:"refreshLocations"})));
const interim=await locations.valid();
const localMs=performance.now()-started;
assert.equal(interim.unavailable[0].status,"pending");
await network;
assert.equal(probes,1);
console.log(JSON.stringify({version:1,synthetic:true,durationMs:horizon,conditions:"one location, remote job, no busy local job",
  delayMs:200,concurrentReaders:10,probes,localMs,completeMs:performance.now()-started,results},null,2));
