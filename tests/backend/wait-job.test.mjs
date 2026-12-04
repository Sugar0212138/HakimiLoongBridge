import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { waitJob, waitOptions } from "../../scripts/wait-job.mjs";
import { BoardStore } from "../../src/backend/board-store.mjs";
import { Storage, atomicJSON, signalFile } from "../../src/backend/storage.mjs";
import { JobSignalSchema, BoardMessageSchema } from "../../src/shared/schemas.mjs";

const signal = (jobId, whipCount = 0) => JobSignalSchema.parse({ jobId, sessionId: "s", whipCount, driver: "exec", status: "completed", finishedAt: "now", error: null });
async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wait-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return { dir, opts: args => waitOptions(["--data-dir", dir, ...args]) };
}
test("single and multi-job wait recover persisted rounds, including a missing signal file", async t => {
  const { dir, opts } = await setup(t);
  await atomicJSON(signalFile(dir,"a",1), signal("a",1));
  await new Storage(dir).mutateJobs(jobs => jobs.push(signal("b")));
  assert.deepEqual(await waitJob(opts(["--job","a","--whip-count","1"])), { trigger: "job_done", signal: signal("a",1) });
  assert.deepEqual(await waitJob(opts(["--jobs","a:1,b:0,c:0","--mode","any"])), { trigger: "jobs_done", mode: "any",
    completed: [signal("a",1), signal("b")], pending: [{ jobId: "c", whipCount: 0 }] });
  const done = waitJob(opts(["--jobs","a:1,b:0,c:0","--mode","all","--timeout","3"]));
  await atomicJSON(signalFile(dir,"c",0), signal("c")); assert.equal((await done).completed.length, 3);
});
test("wait reads board history even if the latest signal is for an unrelated message", async t => {
  const { dir, opts } = await setup(t), board = new BoardStore(dir);
  await board.post("s", { body: "cleared" }); await board.clear("s");
  const alert = await board.post("s", { type: "blocker", to: "teammate", body: "need answer" });
  await board.post("s", { to: "teammate", body: "after blocker" });
  await fs.rm(path.join(dir,"signals"), { recursive: true });
  const result = await waitJob(opts(["--job","pending","--session-id","s","--board-since","0","--timeout","0"]));
  assert.equal(result.trigger,"board_alert"); assert.equal(result.gap, true); assert.equal(result.seq, 3);
  assert.deepEqual(BoardMessageSchema.parse(result.lastMessage), alert);
  assert.equal(await waitJob(opts(["--job","pending","--session-id","s","--board-since","2","--timeout","0"])), null);
});
test("watch wakes for a board post published after startup", async t => {
  const { dir, opts } = await setup(t);
  const waiting = waitJob(opts(["--job","pending","--session","s","--timeout","3"]));
  await new Promise(resolve => setTimeout(resolve, 100));
  await new BoardStore(dir).post("s", { to: "overseer", body: "wake" });
  assert.equal((await waiting).lastMessage.body, "wake");
});
test("wait arguments reject invalid selectors, modes, cursors and timeouts", () => {
  for (const args of [[], ["--job","../a"],["--job","a","--mode","invalid"],["--jobs","[]"],["--job","a","--timeout","-1"],
    ["--job","a","--board-since","0"],["--job","a","--jobs","b"]]) assert.throws(() => waitOptions(args));
});
test("five-second rescan sees terminal state committed without a signals-directory event", async t => {
  const { dir, opts } = await setup(t);
  const waiting = waitJob(opts(["--job","quiet","--timeout","9"]));
  await new Promise(resolve => setTimeout(resolve, 200));
  await new Storage(dir).mutateJobs(jobs => jobs.push(signal("quiet")));
  assert.deepEqual(await waiting, { trigger: "job_done", signal: signal("quiet") });
});
test("wait CLI returns contract exit codes for completion, timeout and invalid arguments", async t => {
  const { dir } = await setup(t);
  const script = fileURLToPath(new URL("../../scripts/wait-job.mjs", import.meta.url));
  const cli = args => spawnSync(process.execPath, [script, "--data-dir", dir, ...args], { stdio: "ignore", windowsHide: true, timeout: 4000 }).status;
  assert.equal(cli(["--job", "pending", "--timeout", "0"]), 2);
  assert.equal(cli(["--job", "../bad"]), 1);
  await atomicJSON(signalFile(dir, "ready", 0), signal("ready"));
  assert.equal(cli(["--job", "ready", "--timeout", "0"]), 0);
});

