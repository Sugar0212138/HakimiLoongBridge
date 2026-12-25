// Isolated local measurements only. No model, browser, hardware or real job.
import { mkdtemp, mkdir, open, rm, writeFile, readdir, stat } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { JobService } from "../src/backend/job-service.mjs";
import { ProjectRelay } from "../src/backend/project-relay.mjs";
import { localContext } from "../src/backend/harness-admin.mjs";
import { configureHarness, digest } from "../src/backend/harness-profile.mjs";
import { saveMemory } from "../src/backend/project-memory.mjs";
import { atomicJSON, isMain } from "../src/backend/storage.mjs";
import { contextAction,claimContext,settleContext } from "../src/backend/task-context.mjs";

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

// Simulate a large, authorized paper and its receipt. The file contains no
// actual text. Only this isolated process samples memory during verification.
async function measureReview({service,root},mode) {
  const {reviewRayStudy}=await import("../src/backend/ray-review.mjs");
  const {indexPaper}=await import("../src/backend/literature-evidence.mjs");
  const pdf="sample.pdf",block=Buffer.alloc(64*1024,49),hash=createHash("sha256");
  block.write("%PDF-1.4\n");
  const file=await open(path.join(root,pdf),"wx");
  try {
    for(let i=0;i<512;i++) {await file.writeFile(block);hash.update(block);}
  } finally {await file.close();}
  await configureHarness(service.dir,"pilot",{enabled:true,workspace:mode==="manifest",read:[pdf,"input.txt"]});
  const ctx=await localContext(service,"pilot");
  const job={jobId:"sample",status:"succeeded",projectId:"pilot",cwd:ctx.root,registrationId:ctx.project.registrationId,
    literature:{pdf},paperVersion:hash.digest("hex"),evidencePages:[1],
    evidencePacket:{citations:[{page:1,locator:"fixture"}],cannot_support:"synthetic"}};
  const scoped={...ctx,service:{...service,readJobs:async()=>[job]},recheck:async()=>{}};
  const ask={keep:1,omit:0.02,samePaths:true,incoherent:true,literature_job:"sample"};
  let verify;
  if(mode==="manifest") {
    const {objectiveAction}=await import("../src/backend/objectives.mjs");
    const scope={service,id:"pilot",registration:path.basename(ctx.folder)};
    const {id,revision}=await objectiveAction(scope,{kind:"new",id:randomUUID(),purpose:"research",
      goal:"sample",requirements:["version"]});
    const expected=digest([undefined,[[pdf,job.paperVersion]]]);
    verify=async()=>expected===(await objectiveAction(scope,{kind:"preview",id,revision,project:"pilot",
      alias:"article",location:"local",input:"files",paths:[pdf]})).version;
  } else if(mode==="cache") {
    await atomicJSON(path.join(service.dir,"literature-cache","v1",job.paperVersion,"index.json"),
      {pages:["sample"],sections:[]});
    verify=async()=>(await indexPaper(service.dir,root,pdf,{BRIDGE_PDF_PYTHON:path.join(root,"disabled")})).version===job.paperVersion;
  } else {
    verify=async()=>(await reviewRayStudy(scoped,ask)).literature.status==="reference";
  }
  globalThis.gc?.();
  const base=process.memoryUsage();
  let peakRss=base.rss,peakBuffers=base.arrayBuffers;
  const sample=()=>{
    const {rss,arrayBuffers}=process.memoryUsage();
    peakRss=Math.max(peakRss,rss);
    peakBuffers=Math.max(peakBuffers,arrayBuffers);
  };
  const durations=[];
  const timer=setInterval(sample,2);
  try {
    for(let i=0;i<3;i++) {
      const start=performance.now();
      if(!await verify()) throw Error("文献核对失败");
      durations.push(+(performance.now()-start).toFixed(2));
      sample();
    }
  } finally {clearInterval(timer);}
  console.log(JSON.stringify({label:"paper-"+mode,fileBytes:512*block.length,durationsMs:durations,
    baseRss:base.rss,peakRss,extraRss:peakRss-base.rss,extraArrayBuffers:peakBuffers-base.arrayBuffers}));
}

if (isMain(import.meta.url)) {
  const dir=await mkdtemp(path.join(tmpdir(),"bridge-context-"));
  let fixture;
  try {
    fixture=await sampleProject(dir);
    if(process.argv.includes("--memory")) await measureReview(fixture,
      process.argv.includes("--manifest")?"manifest":process.argv.includes("--cached")?"cache":"recheck");
    else await measureContext(fixture);
  } finally {
    await fixture?.service.dispose({abortActive:true});
    await rm(dir,{recursive:true,force:true,maxRetries:4});
  }
}

async function measureContext({ctx,service,relay,notes}) {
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
    const pinned=[];
    for(let i=0;i<3;i++) pinned.push((await saveMemory(ctx,{kind:"decision",title:"fixture "+i,
      source:"fixture",body:"repeat-data ".repeat(50),files:["input.txt"],confirmed:true})).id);
    const {id:task}=await act({op:"save",registration,id,expected:1,fields:{goal:notes.goal,constraints:"fixed input",
      decisions:"",next:"verify",jobs:["compute"],notes:pinned,purpose:"research",targets:["agy"]}});
    for(const incremental of [false,true]) {
      const bytes=[];
      const session="fixture-"+incremental;
      for(let i=0;i<3;i++) {
        const packet=await act({op:"preview",registration,task,target:"agy",session:i?session:"",incremental,prompt:"check"});
        if(!packet.prompt.includes("fixed input") || !packet.prompt.includes("job_id compute")) throw Error("遗漏约束或作业");
        bytes.push(packet.bytes);
        const {intent}=await claimContext(service,"pilot",packet.ticket,"local");
        await settleContext(service,"pilot",intent,{session,continuity:async()=>true});
      }
      console.log(JSON.stringify({label:"repeated-notes",incremental,bytes,modelCalls:0,reportedTokens:null}));
    }
}
