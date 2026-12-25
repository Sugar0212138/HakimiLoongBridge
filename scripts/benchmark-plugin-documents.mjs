// Synthetic PDF and real, local reader. Report only counts, timings and sizes.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {subscribe} from "node:diagnostics_channel";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {registerHooks} from "node:module";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {fileURLToPath} from "node:url";
import {samplePdf} from "../tests/fixtures/sample-pdf.mjs";

const rounded=v=>Math.round(v*100)/100;
const rss=()=>rounded(process.memoryUsage.rss()/1048576);

async function measure(dir,enabled) {
  const modules=[];
  let children=0;
  subscribe("child_process",()=>children++);
  const hooks=registerHooks({load(url,ctx,next) {
    if(/\/backend\/(pdf-pages|pdf-runtime|evidence-pack|application-materials)\.mjs$/.test(url))
      modules.push(url.split("/").pop());
    return next(url,ctx);
  }});
  const {createDesktopPlugins}=await import("../src/desktop/desktop-plugins.mjs");
  const {indexPaper,prepareEvidence,readEvidencePage}=await import("../src/backend/literature-evidence.mjs");
  const manager=createDesktopPlugins(dir);
  await manager.manage({op:"set",expected:0,id:"bridge.pdf",enabled});
  const relative="sample.pdf";
  await writeFile(join(dir,relative),samplePdf(true));
  global.gc();
  const baselineMiB=rss();
  const job={cwd:dir,literature:{pdf:relative,section:"Details"},goal:"sample",prompt:"sample"};
  const start=performance.now();
  let coldMs=null,hotP95=null,peakMiB=baselineMiB;
  if(!enabled) {
    await assert.rejects(indexPaper(dir,dir,relative),{code:"PLUGIN_OFF"});
    await assert.rejects(prepareEvidence(dir,job),{code:"PLUGIN_OFF"});
    assert.deepEqual(modules,[]);
    assert.equal(children,0);
  } else {
    const packet=await prepareEvidence(dir,job);
    coldMs=rounded(performance.now()-start);
    assert.deepEqual(packet.pages,[2]);
    assert.equal(children,2);
    peakMiB=Math.max(peakMiB,rss());
    const times=[];
    for(let i=0;i<30;i++) {
      const t=performance.now();
      const page=await readEvidencePage(dir,packet.version,{page:2,format:"image"});
      if(i>=10)times.push(performance.now()-t);
      assert.equal(page.meta.page,2);
      assert.equal(page.content.mimeType,"image/png");
      peakMiB=Math.max(peakMiB,rss());
    }
    hotP95=rounded(times.sort((a,b)=>a-b)[18]);
    assert.equal(children,2);
    assert.deepEqual(modules.sort(),["evidence-pack.mjs","pdf-pages.mjs","pdf-runtime.mjs"]);
  }
  await manager.close();
  hooks.deregister();
  await sleep(200);
  global.gc();
  await sleep(500);
  const active=process.getActiveResourcesInfo().filter(type=>/ProcessWrap|ChildProcess/i.test(type)).length;
  assert.equal(active,0);
  return {enabled,baselineMiB,coldMs,hotP95,peakMiB,idleMiB:rss(),modules,children,active};
}

if(process.argv[2]==="--sample") {
  const dir=await mkdtemp(join(tmpdir(),"bridge-document-test-"));
  try {console.log(JSON.stringify(await measure(dir,process.argv[3]==="enabled")));}
  finally {await rm(dir,{recursive:true,force:true,maxRetries:5});}
} else {
  const child=mode=>JSON.parse(execFileSync(process.execPath,["--expose-gc",
    fileURLToPath(import.meta.url),"--sample",mode],{encoding:"utf8",timeout:150000,windowsHide:true}));
  const runs=[];
  for(let i=0;i<3;i++) {
    const off=child("disabled"),on=child("enabled");
    runs.push({off,on,idleDeltaMiB:rounded(on.idleMiB-off.idleMiB)});
  }
  console.log(JSON.stringify({platform:process.platform,node:process.version,runs},null,2));
}
