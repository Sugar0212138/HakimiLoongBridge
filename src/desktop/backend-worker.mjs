import { APP_TOOL_NAMES } from "../shared/schemas.mjs";
import { Storage, isMain } from "../backend/storage.mjs";
import { BoardStore } from "../backend/board-store.mjs";
import { WorkOrderStore } from "../backend/work-orders.mjs";
import { FrictionStore } from "../backend/friction-store.mjs";
import { EngineManager } from "../backend/engine-manager.mjs";
import { OverseerManager } from "../backend/overseer-manager.mjs";
import { launchJobTerminal } from "../backend/terminal-launcher.mjs";
import { createAppService } from "../backend/app-service.mjs";

const ALLOWED_TOOLS = new Set(APP_TOOL_NAMES);

export function createWorkerRuntime(options = {}) {
  const store = options.store || new Storage();
  // Intentionally skip store.recoverInterrupted() on HUD startup so live CLI turns are never disturbed.
  const boards = options.boards || new BoardStore(store.dir);
  const workOrders = options.workOrders || new WorkOrderStore(store.dir);
  const friction = options.friction || new FrictionStore(store.dir);
  const openTerminal = options.openTerminal || launchJobTerminal;
  const engine = options.engine || new EngineManager(store, { workOrders, openTerminal, friction });
  const overseer = options.overseer || new OverseerManager(store.dir, { ...options, store });
  const appService = createAppService({ store, boards, workOrders, friction, engine, overseer, openTerminal });
  engine.startTurnControl?.();

  async function handleMessage(msg) {
    if (!msg || typeof msg !== "object") {
      throw new Error("Invalid worker IPC message");
    }
    if (msg.kind === "invoke_tool") {
      if (typeof msg.name !== "string" || !ALLOWED_TOOLS.has(msg.name)) {
        throw new Error(`Disallowed desktop tool: ${String(msg.name)}`);
      }
      return appService.invokeAppTool(msg.name, msg.args || {});
    }
    if (msg.kind === "desktop_summary") {
      return appService.getDesktopSummary();
    }
    if (msg.kind === "active_local_turns") {
      return {
        count: engine.live.size + overseer.activeCount(),
        jobIds: [...engine.live.keys()],
        overseerIds: [...overseer.live.keys()],
      };
    }
    if (msg.kind === "shutdown") {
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
  const runtime = createWorkerRuntime();
  const send = (payload) => {
    if (typeof process.send === "function") process.send(payload);
  };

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
