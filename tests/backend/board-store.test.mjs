import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { BoardStore, boardHash } from "../../src/backend/board-store.mjs";
import { readJSON, atomicJSON, Storage, signalFile } from "../../src/backend/storage.mjs";
import { BoardSignalSchema, JobSignalSchema, LIMITS } from "../../src/shared/schemas.mjs";

async function directory(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "board-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true })); return dir;
}
test("independent board writers serialize increments and persist a schema-valid signal", async t => {
  const dir = await directory(t);
  const stores = [new BoardStore(dir), new BoardStore(dir)], id = "../session/one";
  await Promise.all(Array.from({ length: 12 }, (_, n) => stores[n%2].post(id, { body: "m" + n })));
  const board = stores[0];
  assert.equal((await board.read(id)).seq, 12);
  assert.deepEqual((await board.read(id, { since_seq: 8, limit: 2 })).messages.map(m => m.seq), [9,10]);
  const signal = BoardSignalSchema.parse(await readJSON(path.join(dir,"signals","board."+boardHash(id)+".json")));
  assert.equal(signal.seq, 12); assert.equal(signal.sessionId, id);
  await board.pin(id, { key: "k", title: "Plan", content: "x" });
  await board.clear(id);
  assert.deepEqual(await board.read(id, { since_seq: 11 }), { sessionId: id, seq: 12, gap: true, messages: [], pins: [] });
  assert.equal((await board.post(id, { body: "restored" })).seq, 13);
  assert.equal((await board.read(id, { since_seq: 12 })).gap, false);
  assert.throws(() => board.clear("  ")); assert.throws(() => board.clear("<session_id>"));
});
test("board reports gaps after bounded retention and pin upserts stay session-scoped", async t => {
  const board = new BoardStore(await directory(t));
  const messages = Array.from({ length: LIMITS.maxBoardMessages }, (_, i) => ({ id: String(i), seq: i+1, body: "x", from: "a", to: "b", type: "note", ts: "" }));
  await atomicJSON(board.file("s"), { sessionId: "s", seq: messages.length, pins: [], messages });
  await board.post("s", { body: "next" });
  assert.ok((await board.read("s", { since_seq: 0 })).gap);
  assert.equal((await board.read("s", { since_seq: 1 })).gap, false);
  await board.pin("s", { key: "k", title: "a", content: "b" }); await board.pin("s", { key: "k", title: "c", content: "b" });
  assert.equal((await board.read("s")).pins.length, 1); assert.equal((await board.read("t")).pins.length, 0);
});
test("separate MCP processes retain every concurrent board post", async t => {
  const dir = await directory(t);
  const program = 'const { BoardStore } = await import(process.argv[1]); const board = new BoardStore(process.argv[2]); for (let i=0; i<8; i++) await board.post("shared", { body: String(i) });';
  const moduleUrl = new URL("../../src/backend/board-store.mjs", import.meta.url).href;
  await Promise.all(Array.from({ length: 4 }, () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module","-e",program,moduleUrl,dir], { stdio: ["ignore","ignore","inherit"], windowsHide: true });
    child.once("error", reject); child.once("close", code => code === 0 ? resolve() : reject(new Error("Writer exited " + code)));
  })));
  const board = await new BoardStore(dir).read("shared");
  assert.deepEqual(board.messages.map(m => m.seq), Array.from({ length: 32 }, (_, i) => i + 1));
});
test("a failed signal write leaves terminal job state durably readable", async t => {
  const store = new Storage(await directory(t));
  const job = { jobId: "j", whipCount: 0, driver: "exec", status: "running" };
  await store.mutateJobs(jobs => jobs.push(job));
  await fs.writeFile(store.file("signals"), "blocks signal directory creation");
  await assert.rejects(store.finish(job, { status: "completed" }));
  assert.equal((await store.jobs())[0].status, "completed");
  await fs.rm(store.file("signals"));
  await store.mutateJobs(jobs => jobs.push({ ...job, jobId: "b" }));
  await store.finish({ ...job, jobId: "b" }, { status: "failed", error: "test" });
  const signal = JobSignalSchema.parse(await readJSON(signalFile(store.dir, "b", 0)));
  assert.equal(signal.error, "test");
});
test("startup recovers a dead owner's reservation and lock without replaying a writable turn", async t => {
  const store = new Storage(await directory(t));
  const owner = spawnSync(process.execPath, ["-e", ""], { stdio: "ignore", windowsHide: true });
  assert.equal(owner.status, 0);
  const ticketDir = store.file("jobs.json.locks");
  await fs.mkdir(ticketDir);
  await fs.writeFile(path.join(ticketDir, owner.pid + "-" + randomUUID()), "1");
  await store.mutateJobs(jobs => jobs.push({ ownerPid: owner.pid, jobId: "j", sandbox: "workspace-write",
    status: "running", whipCount: 1, driver: "app-server" }));
  await store.recoverInterrupted();
  const sig = JobSignalSchema.parse(await readJSON(signalFile(store.dir, "j", 1)));
  assert.equal(sig.status, "failed"); assert.equal(sig.indeterminateMutation, true);
});

