// Local synthetic data only. Seed outside the measured process, then compare
// registry-only reads with one page of contributions. Never open user data.
import {mkdtemp,rm,stat} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {fileURLToPath} from "node:url";
import {execFileSync} from "node:child_process";
import {randomUUID} from "node:crypto";
import {setTimeout as sleep} from "node:timers/promises";
import {sampleProject} from "./benchmark-context.mjs";
import {configureHarness,digest} from "../src/backend/harness-profile.mjs";
import {JobService} from "../src/backend/job-service.mjs";

if(process.argv[2]==="--sample") {
  const [, , ,dir,reg,mode]=process.argv;
  const service=new JobService(dir,{autoStart:false});
  const enabled=mode==="profile";
  const before=process.memoryUsage.rss();
  const start=performance.now();
  const profile=enabled?(await import("../src/backend/capability-profile.mjs")).createProfile({service}):null;
  const read=()=>enabled?profile.run({op:"list",regs:[reg]}):service.projects.list();
  const first=await read();
  const coldMs=performance.now()-start;
  const times=[];
  let bytes=0,peak=0;
  for(let i=-10;i<100;i++) {
    const begin=performance.now();
    const result=await read();
    const ms=performance.now()-begin;
    if(i>=0) {
      times.push(ms);
      bytes+=Buffer.byteLength(JSON.stringify(result));
    }
    peak=Math.max(peak,process.memoryUsage.rss());
  }
  times.sort((a,b)=>a-b);
  global.gc();
  await sleep(500);
  const idle=process.memoryUsage.rss();
  await service.dispose();
  console.log(JSON.stringify({mode,rows:first.length,coldMs,p50:times[49],p95:times[94],bytesPerPage:bytes/100,
    peakRss:peak,idleRss:idle,baselineRss:before}));
} else {
  const {createProfile}=await import("../src/backend/capability-profile.mjs");
  const {putItem,transaction,profileFile}=await import("../src/backend/profile-store.mjs");
  for(const count of [0,1000,10000]) {
    const dir=await mkdtemp(join(tmpdir(),"bridge-profile-bench-"));
    const {service}=await sampleProject(dir);
    try {
      await configureHarness(dir,"pilot",{workspace:true,enabled:true});
      const profile=createProfile({service});
      const [{reg}]=await profile.run({op:"projects"});
      await profile.run({op:"configure",reg,enabled:true,expected:null,events:[]});
      transaction(dir,db=>{
        for(let i=0;i<count;i++) {
          const revision=digest(String(i));
          putItem(db,{id:randomUUID(),reg,revision,active:true,identity:revision,
            entry:{title:"合成实验 "+i,date:"2026-12",action:"核对实验",basis:"合成设计记录",skills:["实验设计","可靠性设计"],
              status:"none",uses:["resume"]},proofs:[{ref:{kind:"file",path:"input.txt",start:1},version:revision}]});
        }
      });
      const [off,on]=["registry","profile"].map(mode=>JSON.parse(execFileSync(process.execPath,
        ["--expose-gc",fileURLToPath(import.meta.url),"--sample",dir,reg,mode],{encoding:"utf8"})));
      const row={count,diskBytes:(await stat(profileFile(dir))).size,off,on,peakDelta: on.peakRss-off.peakRss,idleDelta:on.idleRss-off.idleRss};
      console.log(JSON.stringify(row));
    } finally {
      await service.dispose();
      await rm(dir,{recursive:true,force:true,maxRetries:5});
    }
  }
}
