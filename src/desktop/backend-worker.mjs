import { APP_TOOL_NAMES } from "../shared/schemas.mjs";
import { Storage, isMain } from "../backend/storage.mjs";
import { BoardStore } from "../backend/board-store.mjs";
import { WorkOrderStore } from "../backend/work-orders.mjs";
import { FrictionStore } from "../backend/friction-store.mjs";
import { EngineManager } from "../backend/engine-manager.mjs";
import { OverseerManager } from "../backend/overseer-manager.mjs";
import { launchJobTerminal } from "../backend/terminal-launcher.mjs";
import { createAppService } from "../backend/app-service.mjs";
import { GeminiChannel } from "./gemini-channel.mjs";
import { createConversationRemoval } from "./conversation-removal.mjs";
import { createSnapshotStream, createIdleReclaimer, DetailCache, codexWorkingSet } from "./runtime-resources.mjs";
import { policy, resourceModes } from "../shared/runtime-policy.mjs";
import { DaemonClient } from "../backend/job-daemon.mjs";

const ALLOWED_TOOLS = new Set(APP_TOOL_NAMES);

export function createWorkerRuntime(options = {}) {
  const store = options.store || new Storage();
  // The first view and recovery use the same read. Keep no snapshot after it
  // resolves, since another process may publish a job before the next poll.
  let recovered=!options.desktop || !store.recoverInterrupted, starting;
  function jobsForDisplay() {
    if (recovered) return store.jobs();
    return starting ??= (async()=>{
      const jobs=await store.jobs();
      const changed=await store.recoverInterrupted({managedOnly:true,jobs});
      const latest=changed ? await store.jobs() : jobs;
      recovered=true;
      return latest;
    })().catch(error=>{
      options.onRecoveryError?.(error);
      throw error;
    }).finally(()=>{starting=undefined;});
  }
  const boards = options.boards || new BoardStore(store.dir);
  const workOrders = options.workOrders || new WorkOrderStore(store.dir);
  const friction = options.friction || new FrictionStore(store.dir);
  const openTerminal = options.openTerminal || launchJobTerminal;
  const engine = options.engine || new EngineManager(store, { workOrders, openTerminal, friction });
  const overseer = options.overseer || new OverseerManager(store.dir, { ...options, store });
  let mode = options.resourceMode || "balanced", usingEngine = 0, timer;
  const stream = createSnapshotStream(), detailCache = new DetailCache(mode);
  const reclaim = createIdleReclaimer(engine);
  const observed = new WeakSet();
  function onSummary(summary) {
    options.onDesktopSummary?.(summary);
    if (!options.onTurnSettled) return;
    for (const live of [engine.live,overseer.live]) {
      for (const {done} of live.values()) {
        if (!done || observed.has(done)) continue;
        observed.add(done);
        done.then(options.onTurnSettled,options.onTurnSettled).catch(()=>{});
      }
    }
  }
  const appService = createAppService({ store, boards, workOrders, friction, engine, overseer, openTerminal,
    home:options.home,health:options.health,desktop:options.desktop,detailCache,onDesktopSummary:onSummary,
    jobsForDisplay,onLongTaskReminder:options.onLongTaskReminder });
  engine.startTurnControl?.();
  const gemini = options.desktop ? options.gemini ?? new GeminiChannel(store, { notify: options.notifyGemini }) : null;
  const removal = options.desktop && createConversationRemoval({store,workOrders,overseer,gemini,leases:engine.threadLeases});

  function configure(next) {
    if (!Object.hasOwn(resourceModes,next)) throw Error("未知资源模式");
    mode = next;
    detailCache.resize(mode);
    clearInterval(timer);
    if (options.desktop && policy(mode).idleMs) timer = setInterval(() => {
      reclaim(mode,false,usingEngine>0);
      void gemini.resources("auto",policy(mode).idleMs).catch(()=>{});
    },30000).unref();
  }
  configure(mode);

  async function resources(release) {
    const cacheCount = detailCache.entries.size;
    if (release) { detailCache.clear(); stream.clear(); }
    const codex = release ? reclaim(mode,true,usingEngine>0) : engine.app.child ? "warm" : "offline";
    const sampledPid=engine.app.child?.pid;
    const [tabs,service,bytes] = await Promise.all([
      gemini.resources(release ? "release" : "inspect",policy(mode).idleMs).catch(()=>null),
      DaemonClient.connect(store.dir,{timeoutMs:650}).then(c=>c?.health({timeoutMs:650})).catch(()=>null),
      codexWorkingSet(sampledPid),
    ]);
    return {mode, pid:process.pid,rss:process.memoryUsage.rss(),codex,codexPid:engine.app.child?.pid,
      codexBytes:sampledPid===engine.app.child?.pid ? bytes : undefined,
      cached:detailCache.entries.size,cleared:release ? cacheCount : 0,tabs,
      service:service?.ok ? {pid:service.pid,rss:service.rss,webMcpEnabled:service.webMcpEnabled} : null};
  }

  async function handleMessage(msg) {
    if (!msg || typeof msg !== "object") {
      throw new Error("Invalid worker IPC message");
    }
    if (msg.kind === "resource_mode" && options.desktop) { configure(msg.mode); return {mode}; }
    if (msg.kind === "resources" && options.desktop) return resources(msg.release===true);
    if (msg.kind === "desktop_poll") {
      const snapshot=await appService.invokeAppTool("app_get_snapshot",msg.args || {});
      return stream.pack(snapshot,msg.token);
    }
    if (msg.kind === "invoke_tool") {
      if (typeof msg.name !== "string" || !ALLOWED_TOOLS.has(msg.name)) {
        throw new Error(`Disallowed desktop tool: ${String(msg.name)}`);
      }
      if (!recovered && msg.name!=="app_get_snapshot") await jobsForDisplay();
      usingEngine++;
      try { return await appService.invokeAppTool(msg.name, msg.args || {}); }
      finally { usingEngine--; }
    }
    if (!recovered && ["gemini_web","preview_removal","remove_conversation"].includes(msg.kind)) await jobsForDisplay();
    if (msg.kind === "gemini_web" && gemini) return gemini.command(msg.action, msg.data);
    if (msg.kind === "preview_removal" && removal) return removal.inspect(msg.target);
    if (msg.kind === "remove_conversation" && removal) return removal.execute(msg.target,msg.selection);
    if (msg.kind === "desktop_summary") {
      return appService.getDesktopSummary();
    }
    if (msg.kind === "active_local_turns") {
      const parallel=appService.parallelIds();
      return {
        count: engine.live.size + overseer.activeCount()+parallel.length,
        jobIds: [...engine.live.keys(),...parallel],
        overseerIds: [...overseer.live.keys()],
      };
    }
    if (msg.kind === "shutdown") {
      clearInterval(timer);
      detailCache.clear();
      stream.clear();
      gemini?.close();
      if (options.desktop) {
        const {closeBoardListeners}=await import("../backend/collaboration.mjs");
        await Promise.all([closeBoardListeners(store),appService.closeParallel(msg.abortLocal)]);
      }
      if (msg.abortLocal) {
        await Promise.allSettled([engine.dispose?.(), overseer.dispose?.()]);
      } else {
        const entries = [...engine.live.values(), ...overseer.live.values()];
        if (entries.length) await Promise.allSettled(entries.map((entry) => entry.done));
        await Promise.allSettled([engine.dispose?.(), overseer.dispose?.()]);
      }
      return { ok: true };
    }
    throw new Error(`Unknown worker IPC command: ${String(msg.kind)}`);
  }

  return { store, engine, overseer, appService, handleMessage };
}

if (isMain(import.meta.url)) {
  const send = (payload) => {
    if (typeof process.send === "function") process.send(payload);
  };
  const runtime = createWorkerRuntime({ desktop: true, resourceMode:process.env.ACBRIDGE_DESKTOP_MODE,
    onDesktopSummary:summary=>send({event:"desktop_summary",summary}),
    onLongTaskReminder:job=>send({event:"long_task_reminder",job}),
    onTurnSettled:()=>send({event:"turn_settled"}),
    notifyGemini: state => send({ event: "gemini_web", state }) });

  process.on("message", async (msg) => {
    const id = msg?.id;
    try {
      const result = await runtime.handleMessage(msg);
      send({ id, ok: true, result });
      if (msg?.kind === "shutdown") {
        setTimeout(() => process.exit(0), 20).unref();
      }
    } catch (err) {
      send({ id, ok: false, error: err?.message || String(err) });
    }
  });

  process.on("disconnect", () => {
    void runtime
      .handleMessage({ kind: "shutdown", abortLocal: true })
      .catch(() => {})
      .finally(() => process.exit(0));
  });

  send({ ready: true, pid: process.pid, dataDir: runtime.store.dir });
}
