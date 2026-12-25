import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createCodexServer } from "../../src/backend/codex-server.mjs";
import { createAgyServer } from "../../src/backend/agy-server.mjs";
import {createDesktopPlugins} from "../../src/desktop/desktop-plugins.mjs";
import { Storage } from "../../src/backend/storage.mjs";
import { APP_URI, APP_MIME_TYPE, APP_ONLY_META, SnapshotSchema, HealthReportSchema, LocalSessionDetailSchema,
  ReverseCallRecordSchema } from "../../src/shared/schemas.mjs";

test("adapter switches cover both stdio directions without blocking drafts or reading old receipts",async t=>{
  const forward=await connection(t);
  const control=createDesktopPlugins(forward.dir);
  await control.manage({op:"set",id:"bridge.codex",enabled:false,expected:0});
  await forward.store.updateSettings({workOrderMode:"auto"});
  const args={session_id:"test",prompt:"test",sandbox:"read-only"};
  await assert.rejects(forward.call("codex_dispatch",args),/Codex 执行器已关闭/);
  assert.equal((await forward.call("codex_list_work_orders")).count,0);
  assert.equal((await forward.call("codex_dispatch",{...args,draft_only:true})).status,"awaiting_user_approval");
  assert.equal((await forward.call("codex_list_work_orders")).count,1);
  await control.close();
  let probes=0;
  const reverse=await connection(t,options=>createAgyServer({...options,probe:async()=>{probes++;return {found:false};}}));
  const settings=createDesktopPlugins(reverse.dir);
  await settings.manage({op:"set",id:"bridge.agy",enabled:false,expected:0});
  const response=await reverse.call("agy_consult",{prompt:"test"});
  assert.equal(response.status,"error");
  assert.match(response.error,/AGY 主控已关闭/);
  await assert.rejects(reverse.call("agy_list_conversations"),/AGY 主控已关闭/);
  assert.equal(probes,0);
  await settings.close();
});

const agents = ["open_bridge_monitor","codex_dispatch","codex_list_work_orders","codex_update_work_order","codex_export_work_orders",
  "codex_whip","codex_status","codex_trace","codex_abort","codex_worktree_cleanup",
  "codex_list_local_sessions","codex_read_local_session","codex_queue_message","bridge_health",
  "codex_log_friction","codex_list_friction","codex_export_friction","board_read","board_post","board_pin","board_clear"];
const apps = ["app_get_snapshot","app_project_relay","app_update_settings","app_control_engine","app_abort_job","app_delete_job","app_clear_history",
  "app_board_post","app_board_pin","app_board_unpin","app_board_clear","app_list_local_sessions","app_read_local_session",
  "app_list_reverse_logs","app_run_health_check","app_open_terminal","app_dispatch_task","app_reply_work_order",
  "app_overseer_send","app_overseer_abort","app_overseer_delete","app_update_work_order","app_approve_work_order",
  "app_delete_work_order","app_assign_work_order_thread","app_export_work_orders","app_log_friction","app_update_friction","app_clear_friction","app_export_friction",
  "app_steer_job","app_compact_thread","app_btw_ask"];
async function connection(t, factory = createCodexServer) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-test-"));
  const store = new Storage(dir);
  const server = factory({ store, home: dir, pluginRoot: dir, env: {}, probe: async () => ({
    found: true, flags: { exec: true, "--mode": true, "--disable-slash-commands": true }, warnings: [], probedAt: "now" }),
    exec: async (_, prompt, ctx) => { await ctx.onThread("tracked"); ctx.onEvent("cmd", "git status"); return "result\n## Critique\nverify diff"; } });
  const client = new Client({ name: "test-client", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(a); await client.connect(b);
  t.after(async () => { await client.close(); await server.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content[0]?.text); return result.structuredContent;
  };
  return { client, call, dir, store };
}
test("MCP lists the contract tool names, resource metadata and two host entrypoints on the wire", async t => {
  const { client, dir } = await connection(t);
  const tools = (await client.listTools()).tools;
  assert.deepEqual(tools.map(v => v.name).sort(), [...agents,...apps].sort());
  for (const name of apps) assert.deepEqual(tools.find(v => v.name === name)._meta, APP_ONLY_META);
  assert.deepEqual(tools.find(v => v.name === agents[0])._meta, { ui: { resourceUri: APP_URI },
    "com.google.antigravity/ui": { entrypoints: [{ type: "aux_pane", title: "Codex Bridge" },{ type: "global", title: "Codex Bridge" }] } });
  const [r] = (await client.listResources()).resources;
  assert.equal(r.uri,APP_URI); assert.equal(r.mimeType,APP_MIME_TYPE); assert.deepEqual(r._meta, { ui: { prefersBorder: false } });
  const [empty] = (await client.readResource({ uri: APP_URI })).contents;
  assert.equal(empty.mimeType,APP_MIME_TYPE); assert.deepEqual(empty._meta,r._meta); assert.match(empty.text,/build:ui/);
  await fs.mkdir(path.join(dir,"dist")); await fs.writeFile(path.join(dir,"dist","monitor.html"),"<html>actual bundle</html>");
  assert.match((await client.readResource({ uri: APP_URI })).contents[0].text, /actual bundle/);
});
test("AGY project takeover can query status but cannot dispatch or resume a job through MCP", async t => {
  const {client, call, store} = await connection(t, options =>
    createCodexServer({...options, env: {...options.env, AGY_BRIDGE_RELAY_QUERY: "1"}}));
  const {jobs} = await call("codex_status");
  assert.deepEqual(jobs, []);
  for (const [name, args] of [
    ["codex_dispatch", {session_id:"receiver", prompt:"test"}],
    ["codex_whip", {session_id:"receiver", prompt:"test", job_id:"original"}],
  ]) {
    const result = await client.callTool({name, arguments:args});
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /接手/);
  }
  assert.deepEqual(await store.jobs(), []);
  assert.equal((await call("codex_list_work_orders")).workOrders.length, 0);
});

test("schema-validated snapshots reflect dispatch, whips, session isolation, board edits and history controls", async t => {
  const { client, call } = await connection(t);
  const snap = async (name, args) => {
    const data = await call(name,args); assert.deepEqual(SnapshotSchema.parse(data), data); return data;
  };
  let s = await snap("open_bridge_monitor", { tab: "board", session_id: "one" });
  assert.equal(s.requestedTab,"board"); assert.equal(s.board.seq,0); assert.equal(s.settings.sandbox,"read-only");
  s = await snap("app_update_settings", { engineMode: "exec", maxWaitSeconds: 10, workOrderMode: "auto" }); assert.equal(s.settings.revision,1);
  const job = await call("codex_dispatch", { prompt: "review", session_id: "one", sandbox: "workspace-write", resume_local_thread_id: "tracked" });
  assert.equal(job.status,"completed"); assert.equal(job.critiqueExcerpt,"verify diff"); assert.equal(job.workOrderId,"WO-001");
  assert.equal((await call("codex_whip",{ job_id: job.jobId, prompt:"again", session_id: "one" })).whipCount,1);
  assert.equal((await call("codex_status",{ job_id:job.jobId })).eventCount,2);
  assert.equal((await call("codex_trace",{ job_id:job.jobId, types:["cmd"] })).total,2);
  s = await snap("app_get_snapshot",{ session_id:"one", selected_job_id: job.jobId, include_diff: true });
  assert.equal(s.selectedJob.jobId,job.jobId); assert.equal(s.jobs.length,1);
  assert.equal((await snap("app_get_snapshot", { session_id: "two", selected_job_id: job.jobId })).selectedJob, null);
  s = await snap("app_board_post",{ session_id:"one", body:"hello" }); assert.equal(s.board.seq,1);
  s = await snap("app_board_pin",{ session_id:"one", key:"p",title:"plan",content:"text" }); assert.equal(s.board.pins.length,1);
  s = await snap("app_board_unpin",{ session_id:"one", key:"p" }); assert.equal(s.board.pins.length,0);
  s = await snap("app_board_clear",{ session_id:"one" }); assert.equal(s.board.messages.length,0);
  assert.equal((await call("board_read",{ session_id:"one",since_seq:0 })).gap,true);
  for (const name of ["app_board_clear","board_clear"]) {
    const error = await client.callTool({ name, arguments: { session_id:"  " } }); assert.ok(error.isError);
  }
  s = await snap("app_clear_history",{ session_id:"two", scope:"session" }); assert.equal(s.counts.all,1);
  s = await snap("app_delete_job",{ session_id:"one", job_id:job.jobId }); assert.equal(s.counts.all,0);
});
test("health and local history tools emit the frozen schemas through MCP", async t => {
  const { call } = await connection(t);
  for (const data of [await call("bridge_health"),(await call("app_run_health_check",{ refresh:true })).health]) {
    assert.deepEqual(data,HealthReportSchema.parse(data));
    assert.ok(data.localSessions.readable); assert.equal(data.reverseBridge.maxHopDepth,1);
  }
  for (const name of ["codex_read_local_session","app_read_local_session"]) {
    const detail = await call(name, { thread_id:"missing" });
    assert.deepEqual(detail,LocalSessionDetailSchema.parse(detail)); assert.equal(detail.lookupStatus,"missing_file");
  }
});
test("reverse server registers exactly three tools and blocked/missing-capability consults reach the audit log", async t => {
  const { client, call, store } = await connection(t, createAgyServer);
  assert.deepEqual((await client.listTools()).tools.map(v => v.name).sort(), ["agy_bridge_health","agy_consult","agy_list_conversations"]);
  const res = await call("agy_consult", { prompt:"review" }); assert.equal(res.status,"error");
  assert.deepEqual((await store.reverseLogs()).entries[0],ReverseCallRecordSchema.parse(res));
  assert.equal(HealthReportSchema.parse(await call("agy_bridge_health")).reverseBridge.logEntries,1);
});

