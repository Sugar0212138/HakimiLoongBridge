import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { consult } from "../../src/backend/agy-server.mjs";
import { Storage } from "../../src/backend/storage.mjs";
import { ReverseCallRecordSchema } from "../../src/shared/schemas.mjs";

async function storeFor(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return new Storage(dir);
}
const flags = Object.fromEntries(["--mode","plan","--disable-slash-commands","--print","--output-format","-r"].map(s => [s,true]));
test("hop guard records malformed and nested calls before any probe or launch", async t => {
  const store = await storeFor(t);
  for (const depth of ["1","2","invalid","-1",".5","9007199254740993"]) {
    let probes = 0;
    const result = await consult({ prompt: "x" }, { store, env: { AGY_CODEX_HOP: depth },
      probe: () => { probes++; throw new Error("unexpected"); } });
    assert.equal(probes, 0); assert.equal(ReverseCallRecordSchema.parse(result).status,"blocked_hop");
  }
  const logs = await store.reverseLogs(2); assert.equal(logs.total, 6); assert.equal(logs.entries.length, 2);
  assert.ok(logs.entries.every(v => ReverseCallRecordSchema.parse(v).hopDepth >= 1));
});
test("reverse consult binds arbitrary prompt as one argv entry, resumes with -r, and persists bounded previews", async t => {
  const store = await storeFor(t), prompt = 'hi "&\n%PATH%!; |';
  const result = await consult({ prompt, conversation_id: "existing", model: "model", effort: "high", timeout_seconds: 7 }, {
    store, env: {}, probe: async () => ({ found: true, flags }),
    run: async (_cap, argv, options) => {
      assert.equal(options.caller, "codex"); assert.equal(options.timeout, 7000);
      assert.deepEqual(argv, ["--mode","plan","--disable-slash-commands","--output-format","json","-r","existing","--model","model","--effort","high","--print",prompt]);
      return { stdout: JSON.stringify({ result: "R".repeat(1500), conversation_id: "existing" }) };
    } });
  assert.equal(result.reply.length, 1500); assert.equal(result.status,"ok");
  const [record] = (await store.reverseLogs()).entries;
  assert.equal(ReverseCallRecordSchema.parse(record).replyPreview.length,1000);
  assert.equal(record.promptPreview,prompt); assert.equal(record.conversationId,"existing");
});
test("reverse call refuses missing capabilities and logs invalid CLI output", async t => {
  const store = await storeFor(t);
  for (const key of ["plan","--mode","--disable-slash-commands"]) {
    let launches = 0;
    const result = await consult({ prompt: "x" }, { store, env: {},
      probe: async () => ({ found: true, flags: { ...flags, [key]: false } }), run: () => { launches++; } });
    assert.equal(result.status,"error"); assert.equal(launches,0);
  }
  const result = await consult({ prompt: "x" }, { store, env: {}, probe: async () => ({ found: true, flags }),
    run: async () => ({ stdout: "damaged" }) });
  assert.equal(result.status,"error"); assert.equal((await store.reverseLogs()).total,4);
});

