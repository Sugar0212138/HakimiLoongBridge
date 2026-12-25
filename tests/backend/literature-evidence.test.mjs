import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { JobService } from "../../src/backend/job-service.mjs";
import { configureHarness, accessProject } from "../../src/backend/harness-profile.mjs";
import { adminAction } from "../../src/backend/harness-admin.mjs";
import { managedPdf, pdfRuntime } from "../../src/backend/pdf-runtime.mjs";
import { readProjectFile } from "../../src/backend/project-reader.mjs";
import { createWebMcpServer } from "../../src/backend/http-mcp.mjs";
import { compareLiterature } from "../../scripts/compare-literature.mjs";
import { indexPaper, prepareEvidence, parseEvidencePacket, readEvidencePage } from "../../src/backend/literature-evidence.mjs";
import {createDesktopPlugins} from "../../src/desktop/desktop-plugins.mjs";
import {samplePdf} from "../fixtures/sample-pdf.mjs";
import { finishManualTurn, geminiPrompt, insertGeminiMention, manualTurn, prepareGeminiMessage } from "../../src/ui/gemini-turn.mjs";
import { geminiHandoffPrompt } from "../../src/shared/gemini-prompt.mjs";
import { objectives } from "../fixtures/objectives.mjs";

test("manual copy and reload preserve independent turn and execution identifiers until explicitly finished", async () => {
  const values = new Map();
  const storage = { getItem: k => values.get(k), setItem: (k,v) => values.set(k,v), removeItem: k => values.delete(k) };
  const task = "/paper sample.pdf\nCompare the bounds";
  await assert.rejects(manualTurn(storage, "p", "/paper missing-question"));
  assert.equal(values.size, 0);
  const first = await manualTurn(storage, "p", task);
  const retry = await manualTurn(storage, "p", task);
  assert.deepEqual(first, retry);
  assert.notEqual(first.request_id, first.dispatch_key);
  assert.match(geminiPrompt(task, "p", retry), /"literature":\{"pdf":"sample.pdf"\}/);
  const paper = await prepareGeminiMessage(storage, "p", task);
  assert.doesNotMatch(paper.text, /@ACBridge Web/);
  assert.equal(paper.optionalDispatch, false);
  assert.equal(paper.dispatchKey, first.dispatch_key);
  assert.match(geminiPrompt("/paper sample.pdf#page=3,4\nQ", "p", retry), /"pages":\[3,4\]/);
  await assert.rejects(manualTurn(storage, "p", "Changed task"));
  finishManualTurn(storage);
  assert.notEqual((await manualTurn(storage, "p", task)).dispatch_key, first.dispatch_key);
});

test("Gemini project messages and handoffs only include a leading mention when requested", async () => {
  const values = new Map();
  const storage = {getItem:k => values.get(k), setItem:(k,v) => values.set(k,v), removeItem:k => values.delete(k)};
  await assert.rejects(prepareGeminiMessage(storage, "p", "x".repeat(32000)), /长度/);
  await assert.rejects(prepareGeminiMessage(storage, "", "/paper sample.pdf\nQ"), /选择项目/);
  assert.equal(values.size, 0);
  const chat = await prepareGeminiMessage(storage, "", "hello");
  assert.equal(chat.text, "hello"); assert.equal(chat.dispatchKey, undefined);
  finishManualTurn(storage, chat.request_id);
  const draft = "请只查原任务";
  const plain = await prepareGeminiMessage(storage, "p", draft);
  const handoff = {hasJobs:true, text:"查询已有任务"};
  assert.doesNotMatch(plain.text, /@ACBridge Web/);
  assert.doesNotMatch(geminiHandoffPrompt(plain.text, draft, plain.request_id, handoff), /@ACBridge Web/);
  finishManualTurn(storage, plain.request_id);
  const addressed = await prepareGeminiMessage(storage, "p", "@ACBridge Web 请只查原任务");
  assert.equal(addressed.text.match(/@ACBridge Web/g).length, 1);
  assert.equal(geminiHandoffPrompt(addressed.text, addressed.draft, addressed.request_id, handoff),
    "@ACBridge Web 查询已有任务\n本轮查询标识 " + addressed.request_id + "\n\n" + draft);
  assert.equal(addressed.optionalDispatch, true);
  assert.ok(addressed.text.startsWith("@ACBridge Web 请只查原任务\n\nACBridge "));
  assert.doesNotMatch(addressed.text, /你是项目主控|已有任务按原 job_id/);
});

test("reopening a legacy copied turn preserves its original addressed message and identifiers", async () => {
  const values = new Map();
  const storage = {getItem:k => values.get(k), setItem:(k,v) => values.set(k,v)};
  const original = await manualTurn(storage, "p", "继续");
  const {addressed, promptVersion, ...legacy} = original;
  assert.equal(addressed, false);
  values.set("bridge.gemini.manual-turn.v1", JSON.stringify({...legacy, copied:true}));
  const restored = await prepareGeminiMessage(storage, "p", "继续");
  assert.match(restored.text, /^@ACBridge Web /);
  assert.match(restored.text, /同一执行重试/);
  assert.equal(restored.request_id, original.request_id);
  assert.equal(restored.dispatchKey, original.dispatch_key);
  assert.equal(restored.copied, true);
});

test("the mention button prepends once and preserves the body, selection and draft input event", () => {
  const draft = {
    value:"第一行\n第二行", selectionStart:1, selectionEnd:3, selectionDirection:"backward", events:[],
    focus() {},
    setRangeText(text, start, end) { this.value = this.value.slice(0, start) + text + this.value.slice(end); },
    setSelectionRange(start, end, dir) { this.selectionStart = start; this.selectionEnd = end; this.selectionDirection = dir; },
    dispatchEvent(event) { this.events.push(event.type); },
  };
  const prefix = "@ACBridge Web ";
  insertGeminiMention(draft);
  insertGeminiMention(draft);
  assert.equal(draft.value, prefix + "第一行\n第二行");
  assert.deepEqual([draft.selectionStart, draft.selectionEnd, draft.selectionDirection], [prefix.length + 1, prefix.length + 3, "backward"]);
  assert.deepEqual(draft.events, ["input"]);
});

async function temp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-paper-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test("dispatch retries collide under the same file lock and survive job retention and restart", async t => {
  const root = await temp(t);
  const svc = new JobService(root, { autoStart: false });
  await svc.projects.register({ id: "p", rootDir: root });
  const input = { callerId: "alice", project_id: "p", goal: "check", request_id: "web-1", dispatch_key: "exec-1" };
  const submits = await Promise.all([svc.submitTask(input), svc.submitTask(input)]);
  assert.equal(submits.filter(r => !r.deduplicated).length, 1);
  const id = submits[0].job.jobId;
  const newTurn = { ...input, request_id: "turn-22345678-1234-1234-1234-123456789abc" };
  await assert.rejects(svc.submitTask({ ...newTurn, dispatch_key: undefined }), /required/);
  await assert.rejects(svc.submitTask({ ...newTurn, dispatch_key: "next-key" }), { code: "SESSION_BUSY" });
  await assert.rejects(svc.submitTask({ ...input, callerId: "bob" }), { code: "FORBIDDEN" });
  await svc.mutateJobs(jobs => {
    jobs[0].status = "succeeded";
    for (let i = 0; i < 200; i++) jobs.unshift({ ...jobs.at(-1), jobId: "other" + i, dedupKey: undefined, dispatchKey: undefined, requestId: undefined });
  });
  const restarted = new JobService(root, { autoStart: false });
  assert.equal(await restarted.getJob(id), null);
  assert.equal((await restarted.submitTask({ ...input, request_id: "web-2" })).job.jobId, id);
  await assert.rejects(restarted.submitTask({ ...input, request_id: "web-2", dispatch_key: "new" }), { code: "DISPATCH_KEY_CONFLICT" });
  await assert.rejects(restarted.submitTask({ ...input, goal: "changed" }), { code: "DISPATCH_KEY_CONFLICT" });
  await assert.rejects(restarted.submitTask({ ...input, dispatch_key: "changed" }), { code: "DISPATCH_KEY_CONFLICT" });
});

test("PDF runtime respects explicit choices and only discovers a complete per-user install", async t => {
  const isolated=await temp(t);
  const script=fileURLToPath(new URL("../../scripts/setup-pdf.mjs",import.meta.url));
  for (const args of [[],["--check"]]) {
    const result=spawnSync(process.execPath,[script,...args],{cwd:isolated,windowsHide:true,timeout:10000,encoding:"utf8",
      env:{...process.env,HOME:isolated,USERPROFILE:isolated,BRIDGE_PDF_PYTHON:path.join(isolated,"missing")}});
    assert.equal(result.status,1);
    assert.match(result.stderr,/BRIDGE_PDF_PYTHON/);
    assert.deepEqual(await fs.readdir(isolated),[]);
  }
  for (const win of [false,true]) {
    const home=await temp(t);
    const managed=managedPdf(home,win);
    const bundled=path.join(home,".cache/codex-runtimes/codex-primary-runtime/dependencies/python",win?"python.exe":"bin/python3");
    const resolve=()=>pdfRuntime({},home,win);
    assert.deepEqual(await resolve(),{python:win?"python":"python3",source:"system"});
    assert.deepEqual(await fs.readdir(home),[]);
    await fs.mkdir(path.dirname(bundled),{recursive:true});
    await fs.writeFile(bundled,"");
    await fs.mkdir(path.dirname(managed.python),{recursive:true});
    await fs.writeFile(managed.python,"");
    assert.deepEqual(await resolve(),{python:bundled,source:"codex"});
    await fs.writeFile(managed.ready,"");
    assert.deepEqual(await resolve(),{python:managed.python,source:"managed"});
    assert.equal((await pdfRuntime({BRIDGE_PDF_PYTHON:"chosen"},home,win)).python,"chosen");
    await fs.unlink(managed.python);
    assert.equal((await resolve()).source,"codex");
  }
});

async function optionalReader(err) {
  if (!/needs Python/.test(err.message)) return false;
  const {source}=await pdfRuntime(process.env);
  return source==="system" || source==="codex";
}

test("streamed PDF pages and multiple bookmarks preserve the v1 index and physical page mapping",async t=>{
  const root=await temp(t),store=await temp(t);
  await fs.writeFile(path.join(root,"sections.pdf"),samplePdf(true));
  let index;
  try {index=await indexPaper(store,root,"sections.pdf");}
  catch(err) {if(await optionalReader(err)) return t.skip(err.message); throw err;}
  assert.equal(index.pages.length,2);
  assert.deepEqual(index.sections.map(s=>[s.title,s.page]),[["Overview",1],["Details",2]]);
  const {meta,content}=await readEvidencePage(store,index.version,{section:"Details"});
  assert.equal(meta.page,2);
  assert.match(content.text,/Original evidence/);
});

test("a research objective quotes a real PDF page only by approval and invalidates it independently",async t=>{
  const {paper,host,attach,citation,approve,act}=await objectives(t,"research");
  const name="sample.pdf",file=path.join(paper,name);
  await fs.writeFile(file,samplePdf());
  const source=await attach("paper","article",{paths:[name]});
  const spec=citation(source);
  const code=await approve(citation(await attach("bridge","project"),{requirement:"delivery"}));
  let first;
  try {first=await approve(spec);}
  catch(err) {
    if(await optionalReader(err)) return t.skip(err.message);
    throw err;
  }
  assert.match(first.preview.localPreview,/Original evidence/);
  assert.equal(first.preview.locator,"p.1");
  assert.equal(first.preview.reads,1);
  assert.equal((await act("trace",{reference:first.reference})).quote,undefined);
  const shared=await approve({...spec,shareQuote:true});
  assert.equal(shared.preview.cached,true);
  assert.equal(shared.preview.bytesRead,0);
  assert.equal(shared.preview.reads,0);
  assert.match((await act("trace",{reference:shared.reference})).quote,/Original evidence/);
  await assert.rejects(act("offer",{...spec,start:2}),/outside/);
  await fs.writeFile(file,samplePdf().replace("Original","Modified"));
  const result=await act("trace",{reference:shared.reference});
  assert.equal(result.status,"changed");
  assert.equal(result.quote,undefined);
  assert.equal((await act("trace",{reference:code.reference})).status,"active");
  assert.equal((await host.service.readJobs()).length,0);
});

test("PDF indexing bounds source reads, rejects a changed copy and reuses the original index format",async t=>{
  const root=await fs.realpath(await temp(t)),store=await temp(t);
  const name="large.pdf",source=path.join(root,name);
  const bytes=Buffer.concat([Buffer.from(samplePdf()),Buffer.alloc(600000,32)]);
  const version=createHash("sha256").update(bytes).digest("hex");
  const folder=path.join(store,"literature-cache","v1",version);
  const open=fs.open;
  let interrupt=true,reads=0;
  t.mock.method(fs,"open",async(file,...args)=>{
    const fd=await open(file,...args);
    if(file===source) {
      const read=fd.read.bind(fd);
      fd.readFile=()=>assert.fail("unbounded PDF read");
      fd.read=async(buffer,offset,length,pos)=>{
        assert.ok(buffer.length<=256*1024);
        reads++;
        return read(buffer,offset,Math.min(length,16384),pos);
      };
    } else if(interrupt && file.startsWith(path.join(folder,"source.pdf."))) {
      interrupt=false;
      await fs.appendFile(source,"changed");
    }
    return fd;
  });
  const disabled={...process.env,BRIDGE_PDF_PYTHON:path.join(root,"no-reader")};
  await fs.writeFile(source,bytes);
  await assert.rejects(indexPaper(store,root,name,disabled),/changed/);
  assert.deepEqual((await fs.readdir(folder)).filter(x=>!x.endsWith(".locks")),[]);
  await fs.writeFile(source,bytes);
  await assert.rejects(indexPaper(store,root,name,disabled),/PDF reader needs Python/);
  assert.deepEqual(await fs.readFile(path.join(folder,"source.pdf")),bytes);
  const index={pages:["fixture"],sections:[]};
  await fs.writeFile(path.join(folder,"index.json"),JSON.stringify(index));
  const before=reads;
  assert.deepEqual(await indexPaper(store,root,name,disabled),{...index,version});
  assert.ok(reads>before+2);
  await fs.writeFile(source,"invalid");
  await assert.rejects(indexPaper(store,root,name,disabled),/Invalid PDF/);
});

test("PDF and evidence switches cover cache hits, preserve accepted versions and idempotent receipts",async t=>{
  const root=await temp(t),store=await temp(t),name="sample.pdf";
  const bytes=Buffer.from(samplePdf()),version=createHash("sha256").update(bytes).digest("hex");
  const cache=path.join(store,"literature-cache","v1",version);
  await fs.mkdir(cache,{recursive:true});
  await fs.writeFile(path.join(root,name),bytes);
  await fs.writeFile(path.join(root,"readme.txt"),"example");
  await fs.writeFile(path.join(cache,"index.json"),JSON.stringify({pages:["Original evidence"],sections:[]}));
  await fs.writeFile(path.join(cache,"page-1.png"),Buffer.from([137,80,78,71]));
  const env={...process.env,BRIDGE_PDF_PYTHON:path.join(root,"unavailable")};
  const svc=new JobService(store,{autoStart:false,env});
  const manager=createDesktopPlugins(store);
  t.after(async()=>{await manager.close();await svc.dispose();});
  const list=()=>manager.manage({op:"list"});
  const set=async(id,enabled)=>manager.manage({op:"set",id:"bridge."+id,enabled,expected:(await list()).revision});
  await svc.projects.register({id:"papers",rootDir:root});
  await configureHarness(store,"papers",{enabled:true,callers:["reader"],read:[name,"readme.txt"]});
  const ctx=await accessProject(svc,{id:"reader",allowedProjects:["papers"]},"papers");
  const task={project_id:"papers",callerId:"reader",goal:"check",request_id:"paper",dispatch_key:"paper-one",
    literature:{pdf:name,pages:[1]}};
  const {job}=await svc.submitTask(task);
  assert.deepEqual(job.evidenceProviders,{"bridge.pdf":"1.0.0","bridge.evidence":"1.0.0"});
  const [project]=await manager.manage({op:"projects"});
  assert.deepEqual(project,{id:"papers",registration:ctx.project.registrationId});
  const forProject=await manager.manage({op:"list",project,details:true});
  assert.equal(forProject.items.find(item=>item.id==="bridge.pdf").evidenceJobs,1);
  const restrict=async(enabled,id="bridge.pdf")=>manager.manage({op:"set",project,id,enabled,expected:(await list()).revision});
  await assert.rejects(restrict(false,"bridge.feedback"));
  await assert.rejects(manager.manage({op:"list",project:{...project,id:"old"}}),/登记已变化/);
  const original=await readProjectFile(ctx,{path:name,page:1});
  await restrict(false);
  await assert.rejects(readProjectFile(ctx,{path:name,page:1}),/扩展已关闭/);
  await assert.rejects(prepareEvidence(store,job,env),/扩展已关闭/);
  assert.equal((await list()).items.find(i=>i.id==="bridge.pdf").enabled,true);
  await restrict(true);
  await set("evidence",false);
  assert.equal((await svc.submitTask(task)).job.jobId,job.jobId);
  await assert.rejects(svc.submitTask({...task,goal:"changed"}),{code:"DISPATCH_KEY_CONFLICT"});
  await assert.rejects(svc.submitTask({...task,dispatch_key:"paper-two",request_id:"second"}),/扩展已关闭/);
  assert.deepEqual(await readProjectFile(ctx,{path:name,page:1}),original);
  await set("evidence",true);
  await set("pdf",false);
  assert.equal((await list()).items.find(i=>i.id==="bridge.evidence").status,"dependency");
  await assert.rejects(readProjectFile(ctx,{path:name,page:1}),/扩展已关闭/);
  await assert.rejects(readEvidencePage(store,version,{page:1},env),/扩展已关闭/);
  await assert.rejects(prepareEvidence(store,{...job,evidenceProviders:undefined},env),/扩展已关闭/);
  const packet=await prepareEvidence(store,job,env);
  assert.equal(packet.version,version);
  assert.deepEqual(packet.pages,[1]);
  await assert.rejects(prepareEvidence(store,{...job,evidenceProviders:{...job.evidenceProviders,"bridge.pdf":"9.0.0"}},env),/扩展已关闭/);
  await assert.rejects(prepareEvidence(store,job,env,{recheck:async()=>{throw Error("withdrawn");}}),/withdrawn/);
  assert.equal((await readProjectFile(ctx,{path:"readme.txt",start_line:1})).text,"example");
  assert.equal((await svc.readJobs()).length,1);
  await set("pdf",true);
  assert.deepEqual(await readProjectFile(ctx,{path:name,page:1}),original);
  assert.deepEqual(await prepareEvidence(store,job,env),packet);
});

test("versioned evidence cache supplies scoped text and original pages and rejects uninspected citations", async t => {
  const root = await temp(t), store = await temp(t);
  const name = "sample.pdf", pdf = samplePdf();
  const source = path.join(root,name);
  await fs.writeFile(source,pdf);
  await assert.rejects(indexPaper(store,root,"../sample.pdf"), /project-relative/);
  let index;
  try { index = await indexPaper(store,root,name); }
  catch (err) {
    if (await optionalReader(err)) { t.skip(err.message); return; }
    throw err;
  }
  assert.match(index.pages[0], /Original evidence/);
  const withoutReader = { ...process.env, BRIDGE_PDF_PYTHON: path.join(root,"unavailable") };
  assert.deepEqual(await indexPaper(store,root,name,withoutReader), index);
  const job = { cwd: root, goal: "question", prompt: "question", literature: { pdf: name, pages: [1] } };
  const data = await prepareEvidence(store, job, process.env);
  assert.match(data.prompt,/Original evidence/);
  const orig = await readEvidencePage(store,index.version,{page:1,format:"image"},withoutReader);
  const service=new JobService(store,{autoStart:false,env:withoutReader});
  await service.projects.register({id:"papers",rootDir:root});
  await configureHarness(store,"papers",{enabled:true,callers:["reader"],read:[name]});
  const ctx=await accessProject(service,{id:"reader",allowedProjects:["papers"]},"papers");
  const read=fs.readFile,cache=path.join(store,"literature-cache","v1",index.version,"index.json");
  let loads=0;
  t.mock.method(fs,"readFile",async (file,...args)=>{
    if(file===cache) loads++;
    return read(file,...args);
  });
  const page=await readProjectFile(ctx,{path:name,page:1});
  assert.equal(loads,1);
  assert.equal(page.paper_version,index.version);
  assert.match(page.text,/Original evidence/);
  const original=await readProjectFile(ctx,{path:name,version:page.version,page:1,format:"image"});
  assert.equal(loads,2);
  const section=await readProjectFile(ctx,{path:name,section:"Original evidence"});
  assert.equal(section.text,page.text);
  assert.equal(loads,3);
  assert.equal(original.image.data,orig.content.data);
  assert.equal((await service.readJobs()).length,0);
  await assert.rejects(readProjectFile(ctx,{path:name,page:2}),/outside/i);
  assert.deepEqual(Buffer.from(orig.content.data,"base64").subarray(1,4).toString(),"PNG");
  await fs.writeFile(source,pdf.replace("Original","Modified"));
  const changed = await indexPaper(store,root,name);
  assert.notEqual(changed.version,index.version);
  const oldPage = await readEvidencePage(store,index.version,{section:"Original evidence", format:"text"},withoutReader);
  assert.match(oldPage.content.text,/Original evidence/);
  await assert.rejects(readEvidencePage(store,index.version,{page:2,format:"image"}), /outside/);
  const packet = { conclusion:"Limited", citations:[{page:1,locator:"p1",excerpt:"Original evidence"}], cannot_support:"Other claims" };
  assert.deepEqual(parseEvidencePacket(JSON.stringify(packet),data),packet);
  packet.citations[0].page=2;
  assert.throws(()=>parseEvidencePacket(JSON.stringify(packet),data), /outside/);
});

test("MCP evidence delivery meters actual payloads, scopes re-reads, and compares only matching experiments", async t => {
  const root = await temp(t), store = await temp(t);
  const pdf = path.join(root, "paper.pdf");
  await fs.writeFile(pdf, samplePdf());
  try { await indexPaper(store, root, "paper.pdf"); }
  catch (err) {
    if (await optionalReader(err)) return t.skip(err.message);
    throw err;
  }
  let runs = 0;
  const svc = new JobService(store, {
    checkGitChanges: false, probe: async () => ({}),
    runner: async (job, prompt) => {
      runs++;
      assert.match(prompt, /Original evidence/);
      assert.equal(job.images.length, 1);
      assert.equal((await fs.readFile(job.images[0])).readUInt32BE(0), 0x89504e47);
      return { response: JSON.stringify({ conclusion: "Synthetic test", cannot_support: "Other papers",
        citations: [{ page: 1, locator: "p1", excerpt: "Original evidence" }] }),
        codexInputTokens: 101 };
    },
  });
  await svc.projects.register({ id: "p", rootDir: root });
  await svc.store.updateSettings({ activeController: "gemini" });
  const principal = { id: "alice", allowedProjects: ["p"] };
  const server = createWebMcpServer({ jobService: svc, principal });
  const client = new Client({ name: "pilot-test", version: "1" });
  const [left, right] = InMemoryTransport.createLinkedPair();
  await server.connect(left);
  await client.connect(right);
  try {
    const ids = [];
    const expected = [];
    for (const full of [true, false]) {
      const args = { project_id: "p", request_id: "turn-" + full, dispatch_key: "key-" + full,
        goal: "Check evidence", literature: { pdf: "paper.pdf", ...(full && { full_paper_baseline: true }) } };
      let bytes = 0;
      const call = async (name, args) => {
        const result = await client.callTool({ name, arguments: args });
        assert.ok(!result.isError, JSON.stringify(result.content));
        bytes += Buffer.byteLength(JSON.stringify(result));
        return result;
      };
      const jobId = (await call("submit_task", args)).structuredContent.job_id;
      assert.equal((await call("submit_task", args)).structuredContent.job_id, jobId);
      const done = await svc.waitForJob(jobId, 10000);
      assert.equal(done.status, "succeeded", done.error);
      const result = (await call("get_task_result", { job_id: jobId })).structuredContent;
      assert.equal(result.evidence.codex_input_tokens, 101);
      if (!full) {
        const page = await call("get_task_result", { job_id: jobId, read: { page: 1, format: "image" } });
        assert.equal(page.content[1].type, "image");
        await assert.rejects(svc.readPaperForRemote(jobId, { ...principal, id: "bob" }, { page: 1 }), { code: "FORBIDDEN" });
      }
      ids.push(jobId);
      expected.push(bytes);
    }
    assert.equal(runs, 2);
    const totals = await compareLiterature(store, ...ids, pdf);
    assert.equal(totals.baseline.successful_tool_result_bytes, expected[0]);
    assert.equal(totals.packet.successful_tool_result_bytes, expected[1]);
    assert.equal(totals.baseline.supplementary_page_reads, 0);
    assert.equal(totals.packet.supplementary_page_reads, 1);
    assert.equal(totals.baseline.user_confirmed_attachment_bytes, (await fs.stat(pdf)).size);
    await assert.rejects(compareLiterature(store, ids[1], ids[0]), /Expected full-paper/);
    // Reuse a persisted MCP receipt with an actual PDF and page render.
    // Only the model output is synthetic. Review must not dispatch again.
    const audit=()=>adminAction(svc,"p",{op:"ray_review",literature_job:ids[1],
      keep:1,omit:0.02,samePaths:true,incoherent:true});
    await configureHarness(store,"p",{enabled:true,read:["paper.pdf"]});
    const review=await audit();
    assert.equal(review.literature.status,"reference");
    assert.deepEqual(review.literature.citations,[{page:1,locator:"p1"}]);
    assert.equal(review.math.boundDb.toFixed(3),"0.086");
    assert.equal(review.experiment.status,"unverified");
    await configureHarness(store,"p",{enabled:true,read:["elsewhere"]});
    assert.deepEqual((await audit()).literature,{status:"unverified"});
    await configureHarness(store,"p",{enabled:true,read:["paper.pdf"]});
    await fs.appendFile(pdf,"updated");
    assert.deepEqual((await audit()).literature,{status:"unverified"});
    assert.deepEqual((await svc.readJobs()).map(j=>j.jobId).sort(),ids.slice().sort());
    assert.equal(runs,2);
  } finally {
    await client.close();
    await server.close();
    await svc.dispose({ abortActive: true });
  }
});
