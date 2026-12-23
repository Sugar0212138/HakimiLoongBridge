import test, { before } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { Storage, atomicJSON } from "../../src/backend/storage.mjs";
import { frame, onFrames } from "../../src/desktop/gemini-wire.mjs";
import { GeminiChannel } from "../../src/desktop/gemini-channel.mjs";

const nativeExe = fileURLToPath(new URL("../../dist/gemini-native/GeminiPipe.exe", import.meta.url));
before(() => {
  if (process.platform !== "win32") return;
  const manifest = fileURLToPath(new URL("../../scripts/install-gemini-native.ps1", import.meta.url));
  execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", manifest, "-BuildOnly"], { windowsHide: true });
});

test("Windows worker and native host transport Chrome frames in both directions", { skip: process.platform !== "win32", timeout: 20000 }, async t => {
  // Isolated named pipe so this test can run while the user's Bridge owns the production pipe.
  const suffix = "test-" + process.pid;
  const launch = args => {
    const p = spawn(nativeExe, args, { windowsHide: true, env: { ...process.env, ACBRIDGE_PIPE_TEST: suffix } });
    t.after(() => p.kill());
    return p;
  };
  const listener = launch(["--worker-listen"]);
  const ready = await once(listener.stderr, "data");
  assert.match(ready[0].toString(), /LISTENING/);
  const rejected = launch(["chrome-extension://unauthorized/"]);
  assert.equal((await once(rejected, "exit"))[0], 2);
  const extension = JSON.parse(await fs.readFile(new URL("../../chrome/gemini/manifest.json", import.meta.url), "utf8"));
  const id = createHash("sha256").update(Buffer.from(extension.key, "base64")).digest("hex").slice(0, 32)
    .replace(/./g, d => String.fromCharCode(97 + parseInt(d, 16)));
  const host = launch(["chrome-extension://" + id + "/"]);
  await new Promise((resolve, reject) => {
    host.on("exit", code => reject(new Error("Native host exited " + code)));
    onFrames(listener.stdout, msg => listener.stdin.write(frame({ type: "pong", nonce: msg.nonce })), reject);
    onFrames(host.stdout, msg => {
      try { assert.deepEqual(msg, { type: "pong", nonce: "桥" }); resolve(); } catch (e) { reject(e); }
    }, reject);
    host.stdin.write(frame({ type: "ping", nonce: "桥" }));
  });
});


test("kill the actual backend worker mid-generation; a fresh worker and native host recover only the same turn", {
  skip: process.platform !== "win32", timeout: 25000,
}, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-native-worker-"));
  const env = { ...process.env, ACBRIDGE_PIPE_TEST: "test-" + process.pid };
  const store = new Storage(dir);
  await store.updateSettings({ activeController: "gemini" });
  const origin = JSON.parse(await fs.readFile(new URL("../../dist/gemini-native/com.acbridge.gemini.json", import.meta.url))).allowed_origins[0];
  const url = "https://gemini.google.com/app/fixture", profile = crypto.randomUUID();
  const bookmark = { count: 1, lastId: "previous", document: crypto.randomUUID(), node: crypto.randomUUID(), digest: "0".repeat(64) };
  const anchor = { id: "user-2", index: 1, responseId: "model-2" };
  const request_id = "turn-" + crypto.randomUUID(), dispatchKey = "exec-" + crypto.randomUUID();
  let clicks = 0, worker, host, serial = 0;
  async function stop() {
    const exits = [worker, host].filter(p => p && p.exitCode === null && p.signalCode === null).map(p => once(p, "exit"));
    worker?.kill();
    await Promise.all(exits); // Native host sees EOF after the worker dies.
  }
  t.after(async () => { await stop(); await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); });
  function invoke(action, data) {
    const id = ++serial;
    return new Promise((resolve, reject) => {
      function handle(msg) {
        if (msg.id !== id) return;
        worker.off("message", handle);
        if (msg.ok) resolve(msg.result); else reject(Error(msg.error));
      }
      worker.on("message", handle); worker.send({ id, kind: "gemini_web", action, data });
    });
  }
  async function run(restart) {
    worker = fork(fileURLToPath(new URL("../../src/desktop/backend-worker.mjs", import.meta.url)), ["--data-dir", dir], {
      env, silent: true, windowsHide: true, execArgv: [],
    });
    await once(worker, "message");
    host = spawn(nativeExe, [origin], { env, windowsHide: true });
    const send = (type, fields) => host.stdin.write(frame({ type, version: 5, url, profile, request_id, ...fields }));
    await new Promise((resolve, reject) => {
      worker.on("message", msg => {
        if (msg.event !== "gemini_web") return;
        if (!restart && msg.state.bound && !msg.state.turns.length && !serial)
          invoke("send", { selection: url, request_id, dispatchKey, text: "native fixture", project: "bridge-smoke" }).catch(reject);
        if (msg.state.turns.at(-1)?.status === (restart ? "completed" : "generating")) resolve();
      });
      host.on("exit", c => reject(Error("Host exited " + c)));
      onFrames(host.stdout, m => {
        if (m.type === "ping") {
          if (!m.url) { assert.equal(restart, false); send("bind"); }
          else send("pong", { nonce: m.nonce });
        } else if (m.type === "prepare") {
          assert.equal(restart, false); send("click_intent", { challenge: m.challenge, bookmark });
        } else if (m.type === "click_granted") {
          assert.equal(restart, false); clicks++; send("clicked", { permit: m.permit });
          send("generating", { anchor, text: "partial", streamObserved: true });
        } else if (m.type === "recover") {
          assert.equal(restart, true); assert.equal(m.text, "native fixture"); assert.equal(m.sawGenerating, true);
          assert.deepEqual(m.bookmark, bookmark); assert.deepEqual(m.anchor, anchor);
          send("final", { anchor, endEvidence: "generation-ended", text: "Web reply, job_fake" });
        }
      }, reject);
      send("hello");
    });
  }
  await run(false);
  assert.equal((await invoke("status")).turns.at(-1).preview, "partial");
  await stop(); await run(true);
  assert.equal(clicks, 1);
  assert.equal((await invoke("status")).turns.at(-1).receipt, undefined);
  await atomicJSON(path.join(dir, "service-jobs.json"), { jobs: [{ source: "gemini-web", callerId: "web-fixture", projectId: "bridge-smoke",
    requestId: request_id, dispatchKey, jobId: "job_from_service", status: "succeeded" }] });
  const turn = (await invoke("status")).turns.at(-1);
  assert.equal(turn.reply, "Web reply, job_fake"); assert.equal(turn.receipt.job_id, "job_from_service");
});

test("Windows channel distinguishes missing host, listener failure, waiting and connected after repair", {
  skip: process.platform !== "win32", timeout: 20000,
}, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-host-diagnostics-"));
  const exe = path.join(dir, "GeminiPipe.exe");
  const env = {...process.env, ACBRIDGE_PIPE_TEST:"test-" + process.pid};
  const channel = new GeminiChannel(new Storage(dir), {exe, env});
  let host;
  t.after(async () => {
    channel.close(); host?.kill();
    await fs.rm(dir, {recursive:true, force:true, maxRetries:12, retryDelay:100});
  });
  async function expectStatus(status) {
    const deadline = Date.now() + 6000;
    while ((await channel.command("status")).nativeStatus !== status) {
      assert.ok(Date.now() < deadline, "Expected " + status + ", got " + channel.state().nativeStatus);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }
  await expectStatus("missing");
  await fs.writeFile(exe, "invalid executable");
  await expectStatus("failed");
  await fs.copyFile(nativeExe, exe);
  await expectStatus("waiting");
  host = spawn(exe, ["chrome-extension://ijkpkjedecjhhlcgmaghlmfkfoekchpa/"], {env, windowsHide:true});
  host.stdin.write(frame({type:"hello", version:5, profile:crypto.randomUUID()}));
  await expectStatus("connected");
  assert.equal(channel.state().error, "");
});
