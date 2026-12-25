// Node 24 development probe. Use only synthetic projects, no desktop profile,
// no real controller, and native dialogs that never open the browser.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {subscribe} from "node:diagnostics_channel";
import {mkdtemp,readFile,rm,stat} from "node:fs/promises";
import {registerHooks} from "node:module";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {fileURLToPath} from "node:url";

const now=()=>performance.now();
const rounded=n=>Math.round(n*100)/100;
const rss=()=>process.memoryUsage.rss();
const mib=bytes=>rounded(bytes/1048576);
const median=a=>[...a].sort((a,b)=>a-b)[Math.floor(a.length/2)];

async function sample(dir,mode,count,exercise) {
  const loaded=[],traffic=[];
  for(const topic of ["child_process","net.client.socket","http.client.request.start","undici:request:create"])
    subscribe(topic,()=>traffic.push(topic));
  const hooks=registerHooks({load(url,context,next) {
    assert.doesNotMatch(url,/\/desktop\/content-viewer\.mjs$/);
    assert.doesNotMatch(url,/\/backend\/(pdf-pages|pdf-runtime|evidence-pack|application-materials|node-recommendation|observation-reader|agy-adapter|gemini-adapter|codex-adapter)\.mjs$/);
    if(/\/desktop\/(product-feedback|feedback-sharing)\.mjs$/.test(url)) loaded.push(url.split("/").pop());
    return next(url,context);
  }});
  const start=now();
  const {createWorkerRuntime}=await import("../src/desktop/backend-worker.mjs");
  const {Storage}=await import("../src/backend/storage.mjs");
  const runtime=createWorkerRuntime({store:new Storage(dir),desktop:true,resourceMode:mode,
    engine:{live:new Map()},overseer:{live:new Map()},gemini:{close(){}}});
  const invoke=runtime.handleMessage;
  const bootMs=rounded(now()-start);
  global.gc();
  const baseline=rss();
  const overview=()=>invoke({kind:"project_center",payload:{op:"overview"}});
  const before=now();
  assert.equal((await overview()).stats.tasks,count*10);
  const coldMs=rounded(now()-before);
  const times=[];
  let peak=rss();
  for(let i=0;i<110;i++) {
    const t=now();
    await overview();
    if(i>=10)times.push(now()-t);
    peak=Math.max(peak,rss());
  }
  times.sort((a,b)=>a-b);
  await invoke({kind:"project_center",payload:{op:"release"}});
  assert.deepEqual(loaded,[]);
  const report={mode,projects:count,bootMs,coldMs,p95:rounded(times[94]),baselineMiB:mib(baseline)};
  if(exercise) {
    const filePath=join(dir,"sample.json");
    const db=join(dir,"product-feedback-v1.sqlite");
    let cancel=true,external=0;
    const dialog={showSaveDialog:async()=>({canceled:cancel,filePath}),
      showMessageBox:async()=>({response:cancel?0:1})};
    const shell={openExternal:async()=>{external++;}};
    const request=payload=>invoke({kind:"product_feedback",payload});
    const open=now();
    const {handleFeedback}=await import("../src/desktop/feedback-sharing.mjs");
    const call=input=>handleFeedback(input,{dialog,shell,request});
    assert.deepEqual(await call({op:"list"}),[]);
    report.firstListMs=rounded(now()-open);
    const preview=await call({op:"preview",draft:{category:"experience",area:"handoff",
      impact:"workaround",setup:"multi",diagnostics:false,description:"sample"}});
    await assert.rejects(stat(db),{code:"ENOENT"});
    const id=preview.report_id;
    await call({op:"save",id});
    report.dbBytes=(await stat(db)).size;
    for(const op of ["issue","export"]) assert.equal((await call({op,id})).cancelled,true);
    assert.equal(external,0);
    await assert.rejects(stat(filePath),{code:"ENOENT"});
    cancel=false;
    await call({op:"export",id});
    assert.deepEqual(JSON.parse(await readFile(filePath,"utf8")),preview);
    await call({op:"issue",id});
    assert.equal(external,1);
    const again=now();
    assert.equal((await call({op:"list"}))[0].id,id);
    report.nextListMs=rounded(now()-again);
    assert.deepEqual(loaded,["feedback-sharing.mjs","product-feedback.mjs"]);
    peak=Math.max(peak,rss());
  }
  hooks.deregister();
  await sleep(200);
  global.gc();
  await sleep(500);
  report.peakMiB=mib(peak);
  report.idleMiB=mib(rss());
  assert.equal((await invoke({kind:"shutdown"})).ok,true);
  assert.deepEqual(traffic,[]);
  return {...report,feedbackModules:loaded.length,traffic:traffic.length};
}

async function matrix() {
  const {seed}=await import("./benchmark-project-center.mjs");
  const runs=[];
  for(const [index,count] of [0,100,1000].entries()) {
    for(let round=0;round<3;round++) {
      const dir=await mkdtemp(join(tmpdir(),"bridge-plugin-probe-"));
      try {
        await seed(dir,count);
        const mode=["eco","balanced","fast"][(round+index)%3];
        const child=exercise=>JSON.parse(execFileSync(process.execPath,
          ["--expose-gc",fileURLToPath(import.meta.url),"--sample",dir,mode,String(count),exercise],
          {encoding:"utf8",windowsHide:true,timeout:120000,stdio:["ignore","pipe","inherit"]}));
        const off=child("control"),on=child("exercise");
        runs.push({off,on,idleDeltaMiB:rounded(on.idleMiB-off.idleMiB)});
      } finally {await rm(dir,{recursive:true,force:true,maxRetries:5});}
    }
  }
  const screens=[];
  for(let i=0;i<3;i++) {
    const out=execFileSync(process.execPath,["--test","--test-reporter=spec",
      fileURLToPath(new URL("benchmark-project-center-ui.mjs",import.meta.url))],
      {encoding:"utf8",windowsHide:true,timeout:240000});
    const results=out.split(/\r?\n/).flatMap(line=>{
      const raw=line.match(/\{"mode":"(?:classic|studio)".*?\}/)?.[0];
      if(!raw)return [];
      const {mode,count,ms}=JSON.parse(raw);
      return [{mode,count,ms:rounded(ms)}];
    });
    assert.equal(results.length,6,"requires isolated Chrome and a built monitor");
    screens.push(...results);
  }
  const firstInteraction=[];
  for(const mode of ["classic","studio"])for(const count of [0,100,1000]) {
    const samples=screens.filter(s=>s.mode===mode&&s.count===count).map(s=>s.ms);
    assert.equal(samples.length,3);
    firstInteraction.push({mode,count,samples,medianMs:median(samples)});
  }
  return {node:process.version,platform:process.platform,arch:process.arch,
    monitorBytes:(await stat(new URL("../dist/monitor.html",import.meta.url))).size,runs,firstInteraction};
}

if(process.argv[2]==="--sample") {
  const [dir,mode,count,exercise]=process.argv.slice(3);
  // Do not let a manual child invocation write feedback to a caller-supplied store.
  assert.ok(dir.startsWith(join(tmpdir(),"bridge-plugin-probe-"))&&!/[\\/]/.test(dir.slice(join(tmpdir(),"bridge-plugin-probe-").length)));
  console.log(JSON.stringify(await sample(dir,mode,Number(count),exercise==="exercise")));
} else {
  console.log(JSON.stringify(await matrix(),null,2));
}
