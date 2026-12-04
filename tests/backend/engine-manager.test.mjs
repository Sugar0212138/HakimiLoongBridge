import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { EngineManager, critiqueExcerpt } from "../../src/backend/engine-manager.mjs";
import { Storage, readJSON, signalFile } from "../../src/backend/storage.mjs";
import { JobSignalSchema } from "../../src/shared/schemas.mjs";

async function fixture(t, options) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "engine-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new Storage(dir);
  return new EngineManager(store, { env: {}, probe: async () => ({ flags: {} }), ...options });
}
test("auto fallback before submission resumes the requested local thread under the sidebar ceiling", async t => {
  let calls = 0;
  const engine = await fixture(t, {
    app: { run: async () => { throw new Error("unsupported initialize"); } },
    exec: async (job, prompt, ctx) => {
      calls++; assert.equal(job.sandbox, "read-only"); assert.equal(job.threadId, "existing");
      assert.deepEqual(ctx.mcpServers.antigravity.env, { AGY_CODEX_HOP: "1", AGY_CODEX_CALLER: "antigravity" });
      assert.match(prompt, /Plan Critique/); await ctx.onThread("existing"); ctx.onEvent("cmd", "git status");
      return "Review\n## Plan Critique & Risks\nRisk one\n### Detail\nMore\n## Next\nIgnored";
    } });
  const job = await engine.dispatch({ prompt: "review", session_id: "s", sandbox: "workspace-write", resume_local_thread_id: "existing" });
  assert.equal(calls, 1); assert.equal(job.status, "completed"); assert.equal(job.driver, "exec"); assert.ok(job.sandboxDowngraded);
  assert.equal(job.resumedFromLocalThreadId, "existing"); assert.equal(job.critiqueExcerpt, "Risk one\n### Detail\nMore");
  assert.equal(job.events.at(-1).type, "cmd");
  assert.equal(JobSignalSchema.parse(await readJSON(signalFile(engine.store.dir, job.jobId, 0))).status, "completed");
  assert.equal(critiqueExcerpt("## Critique\r\nSome risk\r\n## Done\r\nx"), "Some risk");
});
for (const sandbox of ["workspace-write","read-only"]) test("transport loss after submission is never replayed under " + sandbox, async t => {
  let replay = 0;
  const engine = await fixture(t, { app: { run: async (_j,_p,ctx) => {
    await ctx.onThread("bound"); ctx.onSubmitted(true); throw new Error("connection closed before ack");
  } }, exec: async () => { replay++; } });
  await engine.store.updateSettings({ sandbox });
  const job = await engine.dispatch({ prompt: "execute", worktree: false });
  assert.equal(job.status, "failed"); assert.equal(replay, 0);
  assert.equal(!!job.indeterminateMutation, sandbox === "workspace-write");
  const sig = JobSignalSchema.parse(await readJSON(signalFile(engine.store.dir, job.jobId, 0)));
  assert.equal(sig.indeterminateMutation, job.indeterminateMutation);
  if (job.indeterminateMutation) assert.match(sig.error, /diff/);
});
test("explicit rejection permits auto fallback while forced app-server never switches", async t => {
  let replay = 0;
  const engine = await fixture(t, { app: { run: async (_j,_p,ctx) => {
    await ctx.onThread("empty-new-thread"); ctx.onSubmitted(true); ctx.onSubmitted(false); throw new Error("rejected request");
  } }, exec: async job => { replay++; assert.equal(job.threadId, undefined); return "ok"; } });
  assert.equal((await engine.dispatch({ prompt: "x" })).status, "completed");
  assert.equal((await engine.dispatch({ prompt: "x", engine: "app-server" })).status, "failed");
  assert.equal(replay, 1);
});
test("whip reserves round and thread across manager instances and enforces a lowered ceiling", async t => {
  const engine = await fixture(t, { exec: async (job, _, ctx) => {
    await ctx.onThread("shared");
    if (!job.whipCount) return "first";
    assert.equal(job.sandbox, "read-only");
    return new Promise((_, reject) => {
      const abort = () => reject(ctx.signal.reason);
      if (ctx.signal.aborted) abort(); else ctx.signal.addEventListener("abort", abort, { once: true });
    });
  } });
  await engine.store.updateSettings({ sandbox: "workspace-write" });
  const start = await engine.dispatch({ prompt: "start", session_id: "s", engine: "exec", worktree: false });
  const other = new EngineManager(engine.store, engine.options);
  await engine.store.updateSettings({ sandbox: "read-only" });
  const args = { job_id: start.jobId, session_id: "s", prompt: "again", wait_seconds: 0 };
  await assert.rejects(engine.whip({ ...args, session_id: "different" }), /not found/);
  const results = await Promise.allSettled([engine.whip(args), other.whip(args)]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  const winner = results[0].status === "fulfilled" ? engine : other;
  await assert.rejects(other.dispatch({ prompt: "collision", resume_local_thread_id: "shared" }), /running turn/);
  const end = await winner.abort(start.jobId, "s");
  assert.equal(end.status, "aborted"); assert.equal(end.whipCount, 1); assert.equal(end.prompts.length, 2);
  assert.equal(end.sandbox, "read-only"); assert.equal(end.sandboxDowngraded, true);
});

