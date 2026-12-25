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

  let plugins,profile;
  async function desktopPlugins() {
    const {createDesktopPlugins}=await import("./desktop-plugins.mjs");
    return plugins??=createDesktopPlugins(store.dir,{coreOnly:options.coreOnly,activity:()=>({
      "bridge.codex":engine.live.size,"bridge.agy":overseer.live.size,"bridge.gemini":gemini?.activeCount?.(),
    })});
  }
  async function localProfile() {
    if(profile) return profile;
    const {createProfile}=await import("../backend/capability-profile.mjs");
    const {JobService}=await import("../backend/job-service.mjs");
    return profile??=createProfile({service:new JobService(store.dir,{store,autoStart:false}),workOrders,coreOnly:options.coreOnly});
  }
  async function observeDecision(name,args,result) {
    const action=args?.collaboration?.action;
    let event;
    if(name==="app_update_work_order"&&args?.status==="approved")
      event={kind:"order",id:args.work_order_id};
    if(name==="app_project_relay"&&args?.context?.op==="writing"&&args.context.action?.kind==="complete"&&
        result?.accepted&&!result.repeated)
      event={kind:"writing",id:args.context.action.task,project:args.project_id};
    if(name==="app_project_relay"&&args?.collaboration?.op==="objective"&&action?.kind==="linkDelivery"&&result?.delivery)
      event={kind:"delivery",id:result.delivery,project:args.project_id};
    if(event) {
      const {existsSync}=await import("node:fs");
      const {join}=await import("node:path");
      if(profile||existsSync(join(store.dir,"capability-profile-v1.sqlite"))) await (await localProfile()).observe(event);
    }
  }
  let center,lastCenterCheck=0;
  async function projectCenter(payload) {
    const {createProjectCenter}=await import("../backend/project-center.mjs");
    center??=createProjectCenter(store.dir,{notify:options.onCenterAlert});
    return center(payload);
  }
  async function checkSubscriptions() {
    if(!options.desktop||!options.onCenterAlert||Date.now()-lastCenterCheck<30000)return;
    lastCenterCheck=Date.now();
    const {readJSON}=await import("../backend/storage.mjs");
    if((await readJSON(store.file("center-devices-v1.json"),null))?.alerts?.enabled)
      await projectCenter({op:"refreshLocations"});
  }
  async function handleMessage(msg) {
    if (!msg || typeof msg !== "object") {
      throw new Error("Invalid worker IPC message");
    }
    if (msg.kind === "import_device_file" && options.desktop) {
      const {importDeviceLink}=await import("../backend/center-devices.mjs");
      return importDeviceLink(store.dir,msg.file);
    }
    if (msg.kind === "project_center" && options.desktop) {
      if (!recovered) await jobsForDisplay();
      return projectCenter(msg.payload);
    }
    if (msg.kind === "capability_profile" && options.desktop) return (await localProfile()).run(msg.payload);
    if (options.desktop) {
      if(msg.kind==="extensions")return (await desktopPlugins()).manage(msg.payload);
      if(msg.kind==="product_feedback")return (await desktopPlugins()).feedback(msg.payload);
      if(msg.kind==="feedback_share")return (await desktopPlugins()).share(msg.idToShare,msg.expected);
      if(msg.kind==="feedback_history") {
        const {feedbackStorage}=await import("./feedback-storage.mjs");
        return feedbackStorage(store.dir,msg.payload);
      }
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
      try {
        const result=await appService.invokeAppTool(msg.name, msg.args || {});
        if(options.desktop&&(msg.name==="app_project_relay"||msg.name==="app_update_work_order"))
          void observeDecision(msg.name,msg.args,result).catch(()=>{}); // Optional. Recover via explicit history import.
        return result;
      }
      finally { usingEngine--; }
    }
    if (!recovered && ["gemini_web","preview_removal","remove_conversation"].includes(msg.kind)) await jobsForDisplay();
    if (msg.kind === "gemini_web" && gemini) return gemini.command(msg.action, msg.data);
    if (msg.kind === "preview_removal" && removal) return removal.inspect(msg.target);
    if (msg.kind === "remove_conversation" && removal) return removal.execute(msg.target,msg.selection);
    if (msg.kind === "desktop_summary") {
      void checkSubscriptions().catch(()=>{});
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
      await plugins?.close();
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
    onCenterAlert:()=>send({event:"center_alert"}),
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
