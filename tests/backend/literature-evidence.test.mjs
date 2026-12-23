import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { JobService } from "../../src/backend/job-service.mjs";
import { configureHarness, accessProject } from "../../src/backend/harness-profile.mjs";
import { readProjectFile } from "../../src/backend/project-reader.mjs";
import { createWebMcpServer } from "../../src/backend/http-mcp.mjs";
import { compareLiterature } from "../../scripts/compare-literature.mjs";
import { indexPaper, prepareEvidence, parseEvidencePacket, readEvidencePage } from "../../src/backend/literature-evidence.mjs";
import { finishManualTurn, geminiPrompt, insertGeminiMention, manualTurn, prepareGeminiMessage } from "../../src/ui/gemini-turn.mjs";
import { geminiHandoffPrompt } from "../../src/shared/gemini-prompt.mjs";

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

function samplePdf() {
  // Minimal printable PDF with a real cross-reference table.
  const pageText = "BT /F1 12 Tf 10 80 Td (Original evidence) Tj ET";
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", `<< /Length ${pageText.length} >>\nstream\n${pageText}\nendstream`];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const [i, obj] of objects.entries()) { offsets.push(pdf.length); pdf += `${i+1} 0 obj\n${obj}\nendobj\n`; }
  const start = pdf.length;
  pdf += "xref\n0 6\n0000000000 65535 f \n" + offsets.slice(1).map(n => String(n).padStart(10,"0")+" 00000 n \n").join("") +
    `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return pdf;
}

test("versioned evidence cache supplies scoped text and original pages and rejects uninspected citations", async t => {
  const root = await temp(t), store = await temp(t);
  const name = "sample.pdf", pdf = samplePdf();
  const source = path.join(root,name);
  await fs.writeFile(source,pdf);
  await assert.rejects(indexPaper(store,root,"../sample.pdf"), /project-relative/);
  let index;
  try { index = await indexPaper(store,root,name); }
  catch (err) {
    if (!process.env.BRIDGE_PDF_PYTHON && /needs Python/.test(err.message)) { t.skip(err.message); return; }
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
  const page=await readProjectFile(ctx,{path:name,page:1});
  assert.equal(page.paper_version,index.version);
  assert.match(page.text,/Original evidence/);
  const original=await readProjectFile(ctx,{path:name,version:page.version,page:1,format:"image"});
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
    if (!process.env.BRIDGE_PDF_PYTHON && /needs Python/.test(err.message)) return t.skip(err.message);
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
  } finally {
    await client.close();
    await server.close();
    await svc.dispose({ abortActive: true });
  }
});
