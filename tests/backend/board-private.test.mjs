import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {boardRepository} from "../fixtures/board-repository.mjs";
import {readJSON,atomicJSON} from "../../src/backend/storage.mjs";

const session=person=>(kind,more={})=>person.code("private",{action:{kind,...more}});
async function paired(t) {
  const {host,join,card}=await boardRepository(t);
  const second=await join("laptop");
  const v=await host.bind();
  await second.bind();
  const a=session(host),b=session(second);
  await assert.rejects(a("list"),/启用/);
  const source=await a("enable");
  const dest=await b("enable");
  const draft={id:randomUUID(),to:second.board.device,fingerprint:dest.fingerprint,expires:Date.now()+600000,
    mode:"summary",source:"AGY",text:"only-laptop Bearer abcdefg0000",paths:[]};
  const receive={id:draft.id,fingerprint:source.fingerprint};
  const store=path.join(host.dir,"device-mail-v1",v.room,v.me,card.id+".json");
  return {a,b,draft,receive,host,second,store,join,card};
}

test("private handoff is sealed, pinned to own device, reviewed, deduplicated and tried outside existing checkout",async t=>{
  const {a,b,host,second,draft,receive,store,join}=await paired(t);
  const peer=await join();
  await peer.bind();
  const extra=await join("other-device");
  await extra.bind();
  const other=session(extra);
  await other("enable");
  assert.deepEqual((await session(peer)("enable")).peers,[]);
  await assert.rejects(a("preview",{...draft,to:peer.board.device}),/指纹/);
  await assert.rejects(a("preview",{...draft,paths:["../code.txt"]}));
  await assert.rejects(a("preview",{...draft,paths:[".env"]}));
  const file=path.join(host.root,"code.txt");
  await fs.writeFile(file,"scratch\n");
  draft.paths=["code.txt"];
  const {confirm,redacted,content}=await a("preview",draft);
  assert.ok(redacted);
  assert.doesNotMatch(content.text,/abcdefg/);
  await assert.rejects(a("send",{...draft,text:"changed",confirm}),/变化/);
  await a("send",{...draft,confirm});
  assert.deepEqual((await other("list")).items,[]);
  await assert.rejects(other("receive",receive),/未授权/);
  const raw=await fs.readFile(store,"utf8");
  assert.doesNotMatch(raw,/only-laptop|scratch|abcdefg/);
  assert.doesNotMatch(JSON.stringify(await peer.act("sync")),/only-laptop|scratch|abcdefg|sealed/);
  assert.deepEqual((await session(peer)("list")).items,[]);
  await assert.rejects(b("receive",{...receive,fingerprint:"0".repeat(24)}),/指纹/);
  const original=JSON.parse(raw),broken=structuredClone(original);
  broken.items[0].sealed=broken.items[0].sealed.slice(0,-6)+"aaaaaa";
  await atomicJSON(store,broken);
  await assert.rejects(b("receive",receive),/签名/);
  await atomicJSON(store,original);
  assert.deepEqual((await b("receive",receive)).content,content);
  await assert.rejects(b("receive",receive),/重复/);
  const dest=path.join(second.root,"code.txt");
  await fs.writeFile(dest,"keep\n");
  const preview=await b("trial",{id:draft.id});
  assert.equal(preview.files[0].conflict,true);
  assert.match(preview.files[0].diff,/\+scratch/);
  assert.match(preview.files[0].localDiff,/\+keep/);
  assert.doesNotMatch(preview.files[0].localDiff,/scratch/);
  assert.deepEqual((await fs.readdir(preview.workDir)).sort(),["base","draft"]);
  assert.equal(await fs.readFile(dest,"utf8"),"keep\n");
  await a("revoke",{id:draft.id});
  assert.equal((await b("history",{id:draft.id})).content.text,content.text);
});

test("a changed local edit, withdrawn write permission or revoked device aborts the trial without leaving private copies",async t=>{
  const {a,b,host,second,draft,receive}=await paired(t);
  await fs.writeFile(path.join(host.root,"code.txt"),"sent\n");
  draft.paths=["code.txt"];
  const {confirm}=await a("preview",draft);
  await a("send",{...draft,confirm});
  await b("receive",receive);
  const local=path.join(second.root,"code.txt");
  await fs.writeFile(local,"edit one\n");
  let interrupt,trialDir;
  const write=fs.writeFile;
  t.mock.method(fs,"writeFile",async(file,...args)=>{
    await write(file,...args);
    if(typeof file==="string" && file.endsWith(path.join("draft","code.txt")) && interrupt) {
      trialDir=path.dirname(path.dirname(file));
      const change=interrupt;
      interrupt=null;
      await change();
    }
  });
  async function check(change,reason) {
    interrupt=change;
    await assert.rejects(b("trial",{id:draft.id}),reason);
    assert.equal(interrupt,null);
    await assert.rejects(fs.stat(trialDir),{code:"ENOENT"});
    assert.equal(await fs.readFile(local,"utf8"),"edit two\n");
  }
  await check(()=>write(local,"edit two\n"),/变化/);
  await check(()=>second.service.store.updateSettings({sandbox:"read-only"}),/授权/);
  await second.service.store.updateSettings({sandbox:"workspace-write"});
  await check(()=>host.write("revoke",{device:second.board.device}),/撤销/);
});

test("expired, withdrawn and revoked private handoffs cannot be received",async t=>{
  const {a,b,host,second,draft,receive,store}=await paired(t);
  await assert.rejects(a("preview",{...draft,expires:Date.now()-1}),/有效期/);
  async function send() {
    draft.id=receive.id=randomUUID();
    const {confirm}=await a("preview",draft);
    await a("send",{...draft,confirm});
  }
  await send();
  await a("revoke",{id:draft.id});
  await assert.rejects(b("receive",receive),/过期/);
  await send();
  const data=await readJSON(store);
  data.items[0].expires=1;
  await atomicJSON(store,data);
  await assert.rejects(b("receive",receive),/过期/);
  await send();
  await host.write("revoke",{device:second.board.device});
  await assert.rejects(b("receive",receive),/撤销/);
  assert.equal((await a("list")).items.length,0);
});
