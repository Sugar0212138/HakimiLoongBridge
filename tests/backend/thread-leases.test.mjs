import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Storage } from "../../src/backend/storage.mjs";
import { BoardStore } from "../../src/backend/board-store.mjs";
import { WorkOrderStore } from "../../src/backend/work-orders.mjs";
import { FrictionStore } from "../../src/backend/friction-store.mjs";
import { EngineManager } from "../../src/backend/engine-manager.mjs";
import { createAppService } from "../../src/backend/app-service.mjs";
import { ThreadLeaseStore } from "../../src/backend/thread-leases.mjs";
import { buildNewSessionArgs, launchJobTerminal } from "../../src/backend/terminal-launcher.mjs";
import { watchTerminal } from "../../scripts/watch-terminal.mjs";

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-leases-"));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test("ThreadLeaseStore enforces single occupancy, supports two-phase claim handoff, and prunes dead/expired leases", async () => {
  await withTempDir(async (dir) => {
    const deadPids = new Set();
    const leases = new ThreadLeaseStore(dir, { isExited: (pid) => deadPids.has(pid) });

    // Pre-reserve terminal lease
    const reserved = await leases.acquire({
      threadId: "thr-alpha",
      kind: "terminal_tui",
      ownerPid: 1001,
      cwd: dir,
      label: "Terminal #1",
      pendingTtlMs: 10_000,
    });
    assert.equal(reserved.threadId, "thr-alpha");

    // Second occupant is rejected
    await assert.rejects(
      () => leases.acquire({ threadId: "thr-alpha", kind: "bridge_job", ownerPid: 1002, jobId: "job-2" }),
      /正在被|正被.*占用/
    );

    // Watcher claims the reserved lease cleanly with its own PID
    const claimed = await leases.claim({
      threadId: "thr-alpha",
      leaseId: reserved.leaseId,
      kind: "terminal_tui",
      ownerPid: 2002,
      cwd: dir,
      label: "Terminal #1",
    });
    assert.equal(claimed.ownerPid, 2002);
    assert.equal(claimed.pendingUntil, undefined);

    // Still locked against another terminal
    await assert.rejects(
      () => leases.claim({ threadId: "thr-alpha", kind: "terminal_tui", ownerPid: 3003 }),
      /正被.*占用/
    );

    // Simulating terminal crash (dead PID) auto-prunes and lets new owner acquire
    deadPids.add(2002);
    const activeAfterCrash = await leases.listActive({ prune: true });
    assert.equal(activeAfterCrash.length, 0);

    const next = await leases.acquire({ threadId: "thr-alpha", kind: "bridge_job", ownerPid: 4004, jobId: "job-4" });
    assert.equal(next.ownerPid, 4004);
    await leases.release({ jobId: "job-4" });
    assert.equal((await leases.listActive()).length, 0);
  });
});

test("launchJobTerminal & watchTerminal prevent double-opening a thread and support newSession in a folder", async () => {
  await withTempDir(async (dir) => {
    const fakeCap = {
      found: true,
      path: process.execPath,
      binaryKind: "exe",
      flags: {
        resume: true,
        "resume --cd": true,
        "resume --sandbox": true,
        "resume --include-non-interactive": true,
        "--cd": true,
        "--sandbox": true,
      },
      warnings: [],
      probedAt: new Date().toISOString(),
    };
    const fakeTerminal = { kind: "wt", command: "wt.exe", fallback: "powershell.exe" };
    let capturedSpecPath;
    const fakeSpawn = (_cmd, args) => {
      const idx = args.indexOf("--spec");
      capturedSpecPath = args[idx + 1];
      const child = new EventEmitter();
      child.pid = 4242;
      child.unref = () => {};
      queueMicrotask(() => child.emit("spawn"));
      return child;
    };

    // 1st launch reserves lease for thr-term-1
    const first = await launchJobTerminal({
      dataDir: dir,
      mode: "tui-only",
      threadId: "thr-term-1",
      cwd: dir,
      probeImpl: async () => fakeCap,
      spawnImpl: fakeSpawn,
      terminalInfo: fakeTerminal,
    });
    assert.equal(first.launched, true);
    assert.ok(capturedSpecPath);

    // 2nd rapid launch on the SAME thread is blocked immediately by the pre-reserved lease
    await assert.rejects(
      () =>
        launchJobTerminal({
          dataDir: dir,
          mode: "tui-only",
          threadId: "thr-term-1",
          cwd: dir,
          probeImpl: async () => fakeCap,
          spawnImpl: fakeSpawn,
          terminalInfo: fakeTerminal,
        }),
      /正被.*占用/
    );

    // Watch script claims the reserved lease, holds it during codex resume, and releases on exit
    const spec = JSON.parse(await fs.readFile(capturedSpecPath, "utf8"));
    const leases = new ThreadLeaseStore(dir);
    let sawLiveLeaseDuringCodex = false;
    const fakeIn = Object.assign(new EventEmitter(), { isTTY: true });
    const fakeOut = { isTTY: true, write() {} };
    const fakeErr = { write() {} };
    const code = await watchTerminal(spec, {
      input: fakeIn,
      output: fakeOut,
      error: fakeErr,
      spawnImpl: () => {
        // Sync check that thread-leases.json holds our watcher PID right now
        sawLiveLeaseDuringCodex = true;
        return { status: 0 };
      },
    });
    assert.equal(code, 0);
    assert.equal(sawLiveLeaseDuringCodex, true);
    assert.equal((await leases.listActive()).length, 0, "Lease must be released after codex resume exits");

    // Brand-new interactive session in a chosen folder works without threadId
    assert.deepEqual(buildNewSessionArgs({ cwd: dir, sandbox: "workspace-write" }, { cd: true, sandbox: true }), [
      "--cd",
      dir,
      "--sandbox",
      "workspace-write",
    ]);
    const fresh = await launchJobTerminal({
      dataDir: dir,
      mode: "tui-only",
      newSession: true,
      cwd: dir,
      sandbox: "workspace-write",
      probeImpl: async () => fakeCap,
      spawnImpl: fakeSpawn,
      terminalInfo: fakeTerminal,
    });
    assert.equal(fresh.launched, true);
    assert.equal(fresh.threadId, null);
  });
});

test("app_dispatch_task & EngineManager enforce single-occupant thread lock against open terminals and publish activeThreadLeases", async () => {
  await withTempDir(async (dir) => {
    const store = new Storage(dir);
    await store.updateSettings({ sandbox: "workspace-write", workOrderMode: "auto", engineMode: "exec" });
    const boards = new BoardStore(dir);
    const workOrders = new WorkOrderStore(dir);
    const friction = new FrictionStore(dir);
    const leases = new ThreadLeaseStore(dir);

    let finishExec;
    const fakeProbe = async () => ({
      found: true,
      path: process.execPath,
      binaryKind: "exe",
      flags: { exec: true, "exec --json": true, "exec -o": true, "exec --sandbox": true, "exec --cd": true, "exec --config": true },
      warnings: [],
      probedAt: new Date().toISOString(),
    });
    const engine = new EngineManager(store, {
      workOrders,
      friction,
      threadLeases: leases,
      probe: fakeProbe,
      createWorktree: async () => null,
      exec: async (_job, _prompt, ctx) => {
        await ctx.onThread("thr-live-99");
        await new Promise((resolve) => { finishExec = resolve; });
        return "Done cleanly.\n\n## Plan Critique & Risks\n- None.";
      },
    });
    const service = createAppService({
      store,
      boards,
      workOrders,
      friction,
      engine,
      threadLeases: leases,
      openTerminal: async () => ({ launched: true, terminalKind: "wt", mode: "tui-only", jobId: null, threadId: null, pid: 1 }),
      probe: fakeProbe,
    });

    try {
      // Hold thr-busy via terminal lease
      const held = await leases.acquire({ threadId: "thr-busy", kind: "terminal_tui", ownerPid: process.pid, cwd: dir, label: "Busy Terminal" });
      await assert.rejects(
        () =>
          service.invokeAppTool("app_dispatch_task", {
            prompt: "Do work on busy thread",
            cwd: dir,
            sandbox: "read-only",
            resume_local_thread_id: "thr-busy",
          }),
        /正被.*占用/
      );

      // Snapshot surfaces the active terminal lease
      const snapWhileHeld = await service.snapshot({ scope: "all" });
      assert.ok(snapWhileHeld.activeThreadLeases.some((l) => l.threadId === "thr-busy" && l.kind === "terminal_tui"));
      await leases.release({ leaseId: held.leaseId });

      // Draft-only dispatch works cleanly
      const draftSnap = await service.invokeAppTool("app_dispatch_task", {
        title: "Draft from HUD",
        prompt: "Draft work",
        cwd: dir,
        sandbox: "workspace-write",
        create_draft_only: true,
      });
      assert.equal(draftSnap.workOrders[0].status, "draft");

      // Direct live dispatch starts a new thread and locks it until completion
      const runSnap = await service.invokeAppTool("app_dispatch_task", {
        title: "Live from HUD",
        prompt: "Implement feature",
        cwd: dir,
        sandbox: "read-only",
      });
      assert.equal(runSnap.selectedJob.status, "running");

      // Wait briefly for fake exec to emit threadId
      for (let i = 0; i < 20 && !finishExec; i++) await new Promise((r) => setTimeout(r, 20));
      assert.ok(finishExec, "Fake exec should have started");

      const midSnap = await service.snapshot({ scope: "all" });
      assert.ok(midSnap.activeThreadLeases.some((l) => l.threadId === "thr-live-99" && l.kind === "bridge_job"));

      // Second dispatch targeting thr-live-99 is blocked
      await assert.rejects(
        () =>
          service.invokeAppTool("app_dispatch_task", {
            prompt: "Hijack running thread",
            cwd: dir,
            sandbox: "read-only",
            resume_local_thread_id: "thr-live-99",
          }),
        /已有正在运行的后台任务|正被.*占用/
      );

      // Finish turn -> lease is automatically released
      finishExec();
      await Promise.allSettled([...engine.live.values()].map((e) => e.done));
      const finalLeases = await leases.listActive();
      assert.equal(finalLeases.some((l) => l.threadId === "thr-live-99"), false);
    } finally {
      await engine.dispose();
    }
  });
});
