import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import {workflowSample} from "../fixtures/objective-samples.mjs";

// Observe only reads of these three synthetic inputs in this isolated test.
// Exclude the ledger, excerpt cache, Git subprocess and fixture setup.
function countReads(t,files) {
  const open=fs.open;
  const reads=[];
  t.mock.method(fs,"open",async function(file,...args) {
    const handle=await open(file,...args);
    const index=files.indexOf(file);
    if(index!==-1) {
      const read=handle.read.bind(handle);
      handle.read=async(...fields)=>{
        const result=await read(...fields);
        reads.push({index,bytes:result.bytesRead});
        return result;
      };
      const readFile=handle.readFile.bind(handle);
      handle.readFile=async(...fields)=>{
        const result=await readFile(...fields);
        reads.push({index,bytes:Buffer.byteLength(result)});
        return result;
      };
    }
    return handle;
  });
  return reads;
}

const size=data=>Buffer.byteLength(JSON.stringify(data));
for(const purpose of ["career","research"]) test(purpose+" replay retains traceable results and avoids repeat excerpt reads",async t=>{
  const {host,goal,specs,files,change,act}=await workflowSample(t,purpose);
  const reads=countReads(t,await Promise.all(files.map(p=>fs.realpath(p))));
  const career=purpose==="career";
  const replay=async()=>{
    reads.length=0;
    const sample={requestBytes:0,responseBytes:0,excerptReads:0,excerptBytes:0,cacheHits:0,reportedTokens:null};
    // Measure the JSON exchanged at the desktop tool boundary, without
    // estimating network overhead or translating byte counts into tokens.
    const invoke=async(kind,fields={})=>{
      const args={project_id:host.id,collaboration:{op:"objective",registration:host.registration,
        action:{kind,id:goal.id,revision:goal.revision,...fields}}};
      const result=await host.app.invokeAppTool("app_project_relay",args);
      sample.requestBytes+=size(args);
      sample.responseBytes+=size(result);
      return result;
    };
    const references=[];
    for(const spec of specs) {
      const offer=await invoke("offer",spec);
      sample.excerptReads+=offer.reads;
      sample.excerptBytes+=offer.bytesRead;
      sample.cacheHits+=Number(offer.cached);
      const approved=await invoke("approve",{...spec,confirm:offer.confirm});
      references.push(approved.reference);
    }
    const {rows,unavailable}=await invoke("matrix");
    assert.deepEqual(unavailable,[]);
    let conclusion,used;
    if(career) {
      assert.equal(rows[0].count,1);
      conclusion=await invoke("career",{references,confirmed:true,publicScope:"resume"});
      assert.equal(conclusion.items.length,2);
      assert.deepEqual(conclusion.gaps,["distributed"]);
      used=conclusion.items.flatMap(item=>item.refs);
    } else {
      const [control,candidate]=references;
      const comparison=await invoke("compare",{control,candidate});
      assert.equal(comparison.trend,"better");
      const preview=await invoke("paper",change(references));
      assert.equal(preview.diff.after,comparison.sentence);
      conclusion={comparison,preview};
      used=[comparison.control,comparison.candidate];
    }
    assert.deepEqual(used,references);
    const versions=[];
    for(const reference of used) {
      const detail=await invoke("trace",{reference});
      assert.equal(detail.status,"active");
      assert.equal(detail.locator,"L1–1");
      assert.equal(detail.quote,undefined);
      versions.push(detail.version);
    }
    sample.inputBytes=reads.reduce((sum,r)=>sum+r.bytes,0);
    sample.paperPreviewBytes=career?0:reads.filter(r=>r.index===2).reduce((sum,r)=>sum+r.bytes,0);
    assert.equal(sample.inputBytes,sample.excerptBytes+sample.paperPreviewBytes);
    return {conclusion,used,versions,sample};
  };
  const first=await replay(),second=await replay();
  assert.deepEqual(first.conclusion,second.conclusion);
  assert.deepEqual(first.used,second.used);
  assert.deepEqual(first.versions,second.versions);
  assert.equal(first.sample.cacheHits,0);
  assert.equal(first.sample.excerptReads,specs.length);
  assert.ok(first.sample.excerptBytes>0);
  assert.equal(second.sample.cacheHits,specs.length);
  assert.equal(second.sample.excerptReads,0);
  assert.equal(second.sample.excerptBytes,0);
  assert.equal(second.sample.paperPreviewBytes,first.sample.paperPreviewBytes);
  if(!career) assert.ok(second.sample.paperPreviewBytes>0);
  assert.equal((await host.service.store.jobs()).length,0);
  t.diagnostic(JSON.stringify({purpose,first:first.sample,repeat:second.sample}));
  await act("revoke",{reference:first.used[0]});
  assert.deepEqual(await act("trace",{reference:first.used[0]}),{reference:first.used[0],status:"revoked"});
  assert.equal((await act("trace",{reference:first.used[1]})).status,"active");
});
