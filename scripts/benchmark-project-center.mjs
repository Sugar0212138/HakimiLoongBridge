// Synthetic desktop workers. The reference runs the existing tray summary.
// No network, user store, participant or actual process is needed for a job.
import fs from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {randomUUID} from "node:crypto";
import {fileURLToPath} from "node:url";
import {execFileSync} from "node:child_process";
import {setTimeout as sleep} from "node:timers/promises";
import {projectFolder} from "../src/backend/harness-profile.mjs";
import {Storage,atomicJSON,isMain} from "../src/backend/storage.mjs";
import {createWorkerRuntime} from "../src/desktop/backend-worker.mjs";

export async function seed(dir,count) {
  const ts=new Date().toISOString();
  const projects=Array.from({length:count},(_,i)=>({
    id:"project-"+i,rootDir:join(dir,"sample-"+i),realRootDir:join(dir,"sample-"+i),
    registrationId:randomUUID(),createdAt:ts,updatedAt:ts,
  }));
  await atomicJSON(join(dir,"projects.json"),{projects});
  const jobs=[];
  for(const p of projects) {
    const task={id:randomUUID(),goal:"示例检查",revision:1,updated:ts,jobs:[]};
    for(let i=0;i<10;i++) {
      const jobId=randomUUID();
      jobs.push({jobId,title:p.id+" trial "+i,projectId:p.id,registrationId:p.registrationId,
        sessionId:"s-"+i,startedAt:ts,updatedAt:ts,finishedAt:ts,status:i===1?"failed":"completed"});
      if(i===0)task.jobs.push(jobId);
    }
    await atomicJSON(join(projectFolder(dir,p),"task-context.json"),{tasks:[task]});
  }
  await atomicJSON(join(dir,"jobs.json"),jobs);
}

if(isMain(import.meta.url)&&process.argv[2]==="--sample") {
  const [, , ,dir,mode]=process.argv;
  const store=new Storage(dir);
  const engine={live:new Map(),info:()=>({activeDriver:"none",state:"idle"})};
  const runtime=createWorkerRuntime({store,desktop:true,resourceMode:"fast",gemini:{},engine,overseer:{live:new Map()}});
  const call=payload=>runtime.handleMessage({kind:"project_center",payload});
  const read=mode==="home"?()=>call({op:"overview"}):()=>runtime.handleMessage({kind:"desktop_summary"});
  global.gc();
  const baseline=process.memoryUsage.rss();
  const start=performance.now(),first=await read(),coldMs=performance.now()-start;
  const times=[];
  let peak=process.memoryUsage.rss();
  for(let i=0;i<110;i++) {
    const start=performance.now();
    await read();
    if(i>=10)times.push(performance.now()-start);
    peak=Math.max(peak,process.memoryUsage.rss());
  }
  if(mode==="home")await call({op:"release"});
  await sleep(200);
  global.gc();
  await sleep(500);
  const idle=process.memoryUsage.rss();
  times.sort((a,b)=>a-b);
  console.log(JSON.stringify({mode,count:first.stats?.tasks??first.totalJobs,bytes:Buffer.byteLength(JSON.stringify(first)),
    coldMs,p50:times[49],p95:times[94],baseline,peak,idle}));
} else if(isMain(import.meta.url)) {
  for(const projects of [0,100,1000]) {
    const dir=await fs.mkdtemp(join(tmpdir(),"bridge-index-test-"));
    try {
      await seed(dir,projects);
      const [off,on]=["summary","home"].map(mode=>JSON.parse(execFileSync(process.execPath,
        ["--expose-gc",fileURLToPath(import.meta.url),"--sample",dir,mode],{encoding:"utf8",windowsHide:true})));
      if(off.count!==projects*10||on.count!==off.count)throw Error("unexpected task count");
      console.log(JSON.stringify({projects,off,on,idleDelta:on.idle-off.idle,peakDelta:on.peak-off.peak}));
    } finally {await fs.rm(dir,{recursive:true,force:true,maxRetries:5});}
  }
}
