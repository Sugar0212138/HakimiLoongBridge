import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {configureHarness,digest} from "../../src/backend/harness-profile.mjs";
import {objectives} from "../fixtures/objectives.mjs";

test("large objective manifests hash in bounded blocks and retain their original version",async t=>{
  const {paper,attach}=await objectives(t);
  const name="sample.pdf",file=path.join(paper,name);
  const bytes=Buffer.alloc(600000,32);
  bytes.write("%PDF-1.4");
  await fs.writeFile(file,bytes);
  const open=fs.open;
  let total=0;
  t.mock.method(fs,"open",async(target,...args)=>{
    const fd=await open(target,...args);
    if(path.basename(target)===name) {
      const read=fd.read.bind(fd);
      fd.readFile=()=>assert.fail("unbounded manifest read");
      fd.read=async(buffer,offset,length,pos)=>{
        assert.ok(buffer.length<=256*1024);
        const result=await read(buffer,offset,Math.min(length,16384),pos);
        total+=result.bytesRead;
        return result;
      };
    }
    return fd;
  });
  const source=await attach("paper","sample",{paths:[name]});
  assert.equal(source.version,digest([undefined,[[name,digest(bytes)]]]));
  assert.equal(total,2*bytes.length);
});

test("Windows source paths resolve against the normalized manifest entry",async t=>{
  const {paper,attach,citation,approve,act}=await objectives(t);
  await fs.mkdir(path.join(paper,"notes"));
  await fs.writeFile(path.join(paper,"notes","paper.md"),"nested evidence\n");
  const b=await attach("paper","nested",{paths:["notes\\paper.md"]});
  const {reference}=await approve(citation(b,{shareQuote:true}));
  assert.equal((await act("trace",{reference})).quote,"nested evidence");
});

test("a source change while reading a cached excerpt prevents approval",async t=>{
  const {paper,attach,citation,act}=await objectives(t);
  const spec=citation(await attach("paper","paper"),{shareQuote:true});
  const {confirm}=await act("offer",spec);
  const read=fs.readFile;
  let changed=false;
  t.mock.method(fs,"readFile",async(file,...args)=>{
    const result=await read(file,...args);
    if(!changed && path.basename(path.dirname(file))==="objective-cache") {
      changed=true;
      await fs.writeFile(path.join(paper,spec.path),"different contents");
    }
    return result;
  });
  await assert.rejects(act("approve",{...spec,confirm}),/变化/);
  assert.equal(changed,true);
  assert.equal((await act("matrix")).unavailable.length,0);
});

test("multiple registered sources stay distinct, require preview and survive goal revision without reviving stale registrations",async t=>{
  const {host,attach,act,call,input,goal,paper}=await objectives(t);
  assert.deepEqual(await call(input),goal);
  const a=await attach(host.id,"gpu"),b=await attach("bridge","engineering"),c=await attach("paper","paper");
  assert.notEqual(a.id,b.id);
  assert.notEqual(a.commit,b.commit);
  assert.equal(c.commit,undefined);
  assert.equal((await act("view")).sources.filter(s=>s.available).length,3);
  assert.equal((await attach("paper","paper")).id,c.id);
  await assert.rejects(attach("paper","gpu"),/别名/);
  await act("unbind",{source:b.id});
  assert.equal((await act("view")).sources.length,2);
  await host.service.projects.register({id:"paper",rootDir:paper,allowedSandboxes:["read-only"]});
  assert.equal((await act("view")).sources[1].available,false);
  const changed=await act("revise",{goal:"another",requirements:["test"],purpose:"research"});
  assert.notEqual(changed.revision,goal.revision);
  await assert.rejects(act("view"),/修订/);
  assert.equal((await act("view",{revision:changed.revision})).history.length,2);
});

test("career evidence deduplicates an experiment, keeps two references and flags conflicts, missing proof and independent invalidation",async t=>{
  const {attach,act,approve,citation,paper,host}=await objectives(t);
  const a=await attach(host.id,"A"),b=await attach("paper","B"),c=await attach("bridge","C");
  const spec=citation(a);
  const {preview,reference}=await approve(spec);
  assert.equal(preview.cached,false);
  assert.equal((await act("offer",spec)).cached,true);
  assert.equal((await act("offer",spec)).bytesRead,0);
  await assert.rejects(act("approve",{...spec,claim:"change",confirm:preview.confirm}),/预览/);
  const second=await approve(citation(b,{shareQuote:true,value:"43"}));
  const third=await approve(citation(c,{requirement:"delivery",experiment:"delivery",value:"pass"}));
  const {rows}=await act("matrix");
  assert.equal(rows[0].count,1);
  assert.equal(rows[0].evidence[0].references.length,2);
  assert.equal(rows[0].status,"conflict");
  assert.equal(rows[2].status,"gap");
  assert.equal((await act("trace",{reference})).quote,undefined);
  assert.match((await act("trace",{reference:second.reference})).quote,/GPU/);
  await fs.writeFile(path.join(paper,"paper.md"),"changed");
  assert.equal((await act("trace",{reference:second.reference})).status,"changed");
  await act("revoke",{reference});
  assert.equal((await act("matrix")).rows[0].status,"gap");
  assert.equal((await act("trace",{reference:third.reference})).status,"active");
  await configureHarness(host.dir,"bridge",{workspace:false});
  await configureHarness(host.dir,"bridge",{workspace:true});
  assert.equal((await act("trace",{reference:third.reference})).status,"changed");
});

test("evidence is limited to the approved manifest, purpose, revision and visibility",async t=>{
  const {act,attach,approve,citation}=await objectives(t);
  const b=await attach("paper","B");
  await assert.rejects(act("offer",citation(b,{path:"../code.txt"})));
  await assert.rejects(act("offer",citation(b,{path:"other.md"})));
  await assert.rejects(act("offer",citation(b,{expires:1})),/过期/);
  await assert.rejects(act("offer",citation(b,{contribution:"team result"})));
  const {reference}=await approve(citation(b));
  const v=await act("revise",{purpose:"research",goal:"updated",requirements:["CUDA"]});
  assert.deepEqual(v.recheck,[reference]);
  assert.equal((await act("trace",{reference,revision:v.revision})).status,"scope");
});
