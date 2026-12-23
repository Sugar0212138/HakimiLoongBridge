// Isolated local measurements only. No model, browser, hardware or real job.
import { mkdtemp, mkdir, rm, writeFile, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { JobService } from "../src/backend/job-service.mjs";
import { ProjectRelay } from "../src/backend/project-relay.mjs";
import { localContext } from "../src/backend/harness-admin.mjs";
import { configureHarness } from "../src/backend/harness-profile.mjs";
import { saveMemory } from "../src/backend/project-memory.mjs";
import { atomicJSON, isMain } from "../src/backend/storage.mjs";
import { contextAction } from "../src/backend/task-context.mjs";

export async function sampleProject(dir) {
  const service = new JobService(dir, {autoStart:false});
  const root = path.join(dir,"project");
  await mkdir(root);
  await writeFile(path.join(root,"input.txt"),"fixture v1");
  await service.projects.register({id:"pilot",rootDir:root});
  await configureHarness(dir,"pilot",{read:["input.txt"]});
  const ctx = await localContext(service,"pilot");
  const relay = new ProjectRelay(service.store, service.projects);
  const notes = {goal:"检查省略功率上界",decisions:"仅同一批已枚举路径，非相干功率求和",next:"核对数值误差",revision:0};
  await relay.save("pilot",notes);
  const jobs = ["compute","writing"].map(jobId=>({jobId,registrationId:ctx.project.registrationId,
    projectId:"pilot",cwd:root,status:"running",whipCount:0,title:jobId}));
  await atomicJSON(service.store.file("jobs.json"),jobs);
  return {ctx,service,relay,notes,jobs,root};
}

async function measure(label,read,ctx) {
  const times=[];
  let peak=0, bytes, reads=0, serviceReads=0, totalBytes=0;
  const distinct=new Set();
  const original=ctx.service.store.jobs;
  const remote=ctx.service.readJobs;
  ctx.service.store.jobs=function(){ reads++; return original.call(this); };
  ctx.service.readJobs=function(){ serviceReads++; return remote.call(this); };
  try {
    for(let i=0;i<40;i++) {
      const start=performance.now();
      const text=await read();
      times.push(performance.now()-start);
      peak=Math.max(peak,process.memoryUsage.rss());
      bytes=Buffer.byteLength(text);
      totalBytes+=bytes;
      distinct.add(text);
    }
  } finally {ctx.service.store.jobs=original;ctx.service.readJobs=remote;}
  times.sort((a,b)=>a-b);
  let disk=0;
  for(const file of await readdir(ctx.folder)) {
    const info=await stat(path.join(ctx.folder,file));
    if(info.isFile()) disk+=info.size;
  }
  await new Promise(resolve=>setTimeout(resolve,300));
  console.log(JSON.stringify({label,n:times.length,localJobReads:reads,serviceMethodCalls:serviceReads,bytes,totalBytes,
    distinctPackets:distinct.size,
    p50Ms:+times[19].toFixed(2),p95Ms:+times[37].toFixed(2),peakRss:peak,
    endRss:process.memoryUsage.rss(),projectIndexAndMetadata:disk}));
}

if (isMain(import.meta.url)) {
  const dir=await mkdtemp(path.join(tmpdir(),"bridge-context-"));
  let fixture;
  try {
    fixture=await sampleProject(dir);
    const {ctx,service,relay,notes}=fixture;
    for(let i=0;i<50;i++) await saveMemory(ctx,{kind:"decision",source:"fixture",confirmed:true,
      title:"实验 "+i,body:"数值样本 "+i,files:["input.txt"]});
    const settings={activeController:"agy",projectRelay:await relay.capture("pilot","agy")};
    await measure("project-card",async()=> (await relay.prepare(settings,"pilot","agy")).text,ctx);
    const act=a=>contextAction(service,"pilot",a);
    const {registration}=await act({op:"list"});
    const {id}=await act({op:"save",registration,expected:0,fields:{goal:notes.goal,constraints:notes.decisions,
      decisions:"",next:notes.next,jobs:["compute"],notes:[],purpose:"research",targets:["agy"]}});
    await measure("task-preview",async()=>{
      const packet=await act({op:"preview",registration,task:id,target:"agy",prompt:"核对进度"});
      if (packet.prompt.includes("writing") || !packet.prompt.includes("compute")) throw Error("错误关联");
      return packet.prompt.slice(0,packet.prompt.indexOf("\n\n本轮要求"));
    },ctx);
  } finally {
    await fixture?.service.dispose({abortActive:true});
    await rm(dir,{recursive:true,force:true,maxRetries:4});
  }
}
