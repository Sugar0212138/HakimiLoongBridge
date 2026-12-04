import { EventEmitter } from "node:events";
import { createInterface } from "node:readline";
import { LIMITS } from "../shared/schemas.mjs";
import { launch, killTree } from "./capabilities.mjs";
import { eventType, windowsSandbox } from "./engine-exec.mjs";

export class AppServer extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
    this.setMaxListeners(0);
    this.models = [];
    this.pending = new Map();
    this.serial = 0;
  }
  async connect(cap) {
    if (!this.connecting) this.connecting = this.start(cap).catch(e => { this.stop(); throw e; });
    return this.connecting;
  }
  async start(cap) {
    if (!cap.flags["app-server"]) throw new Error("Codex app-server unavailable");
    const args = ["app-server"];
    if (cap.flags["--config"] || cap.flags["app-server --config"]) args.push("-c", "thread_unload_delay_secs=0");
    if (cap.flags["app-server --stdio"]) args.push("--stdio");
    else if (cap.flags["app-server --listen"] && cap.flags["app-server stdio://"]) args.push("--listen", "stdio://");
    const child = await (this.options.launch || launch)(cap, args, { env: this.options.env });
    this.child = child;
    this.stderr = "";
    child.stderr.setEncoding("utf8").on("data", s => { this.stderr = (this.stderr + s).slice(-4000); });
    const lost = e => { if (this.child === child) this.disconnect(e); };
    child.once("error", lost);
    child.once("close", code => lost(new Error("Codex app-server closed (" + code + ") " + this.stderr.trim())));
    child.stdin.on("error", lost);
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", line => {
      if (this.child !== child || !line.trim()) return;
      let msg;
      try { msg = JSON.parse(line); } catch { this.stop(new Error("Invalid app-server JSON")); return; }
      if (msg.method && msg.id !== undefined) {
        this.send({ id: msg.id, error: { code: -32601, message: "Interactive requests unavailable" } });
      } else if (msg.method) this.emit("notification", msg);
      else {
        const pending = this.pending.get(msg.id);
        if (!pending) return;
        this.pending.delete(msg.id);
        clearTimeout(pending.timer);
        if (msg.error) pending.reject(Object.assign(new Error(msg.error.message), { rpcRejected: true }));
        else pending.resolve(msg.result);
      }
    });
    await this.rpc("initialize", { clientInfo: { name: "agy_codex_bridge", title: "Codex Bridge", version: "0.1.1" }, capabilities: {} });
    this.send({ method: "initialized", params: {} });
    const models = [], seen = new Set();
    let cursor;
    do {
      const page = await this.rpc("model/list", cursor ? { cursor } : {});
      models.push(...(page?.data || []));
      cursor = page?.nextCursor;
      if (cursor && seen.has(cursor)) throw new Error("Repeated model/list cursor");
      seen.add(cursor);
    } while (cursor);
    this.models = models.map(m => ({ id: m.id, displayName: m.displayName || m.id,
      efforts: (m.supportedReasoningEfforts || []).map(e => e.reasoningEffort) }));
    return this;
  }
  send(msg) {
    if (!this.child?.stdin.writable) throw new Error("App-server is disconnected");
    this.child.stdin.write(JSON.stringify(msg) + "\n");
  }
  rpc(method, params, { timeout = this.options.rpcTimeout ?? 30000, stopOnTimeout = true } = {}) {
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = new Error("RPC timeout: " + method);
        if (stopOnTimeout) this.stop(error);
        else { this.pending.delete(id); reject(error); }
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try { this.send({ id, method, params }); } catch (e) {
        clearTimeout(timer); this.pending.delete(id); reject(e);
      }
    });
  }
  disconnect(error) {
    this.child = undefined; this.connecting = undefined;
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(error); }
    this.pending.clear(); this.emit("lost", error);
  }
  stop(error = new Error("App-server stopped")) {
    killTree(this.child);
    this.disconnect(error);
  }
  async releaseThread(threadId) {
    const timeout = this.options.threadReleaseTimeout ?? 3000;
    let finish, timer;
    const closed = new Promise(resolve => { finish = resolve; });
    const notification = ({ method, params }) => {
      if (method === "thread/closed" && params?.threadId === threadId) finish(true);
    };
    const lost = () => finish(false);
    this.on("notification", notification);
    this.on("lost", lost);
    try {
      const result = await this.rpc("thread/unsubscribe", { threadId }, { timeout, stopOnTimeout: false });
      if (result?.status === "notLoaded") return true;
      if (!["unsubscribed", "notSubscribed"].includes(result?.status)) return false;
      timer = setTimeout(() => finish(false), timeout);
      return await closed;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
      this.off("notification", notification);
      this.off("lost", lost);
    }
  }
  async run(job, prompt, ctx) {
    await this.connect(ctx.cap);
    const child = this.child;
    ctx.signal.throwIfAborted();
    const config = {};
    if ((ctx.platform || process.platform) === "win32") config.windows = { sandbox: windowsSandbox(ctx.env) };
    if (ctx.mcpServers) config.mcp_servers = ctx.mcpServers;
    const common = { cwd: job.executionCwd || job.cwd, sandbox: job.sandbox, approvalPolicy: "never", config,
      ...(job.model && { model: job.model }), ...(job.developerInstructions && { developerInstructions: job.developerInstructions }) };
    const info = job.threadId ? await this.rpc("thread/resume", { threadId: job.threadId, ...common })
      : await this.rpc("thread/start", common);
    const threadId = info?.thread?.id;
    let turnId, response = "", timer, early = [], registered = false;
    let resolveTurn, rejectTurn;
    const done = new Promise((resolve, reject) => { resolveTurn = resolve; rejectTurn = reject; });
    done.catch(() => {});
    const notification = ({ method, params }) => {
      if (params?.threadId !== threadId) return;
      if (!turnId) { early.push({ method, params }); return; }
      if ((params.turnId || params.turn?.id) !== turnId) return;
      const item = params.item;
      if (method === "item/started" && item && item.type !== "userMessage") {
        if (item.type === "commandExecution") {
          const cmd = Array.isArray(item.command) ? item.command.join(" ") : item.command || "";
          if (cmd) ctx.onEvent("cmd", `Running: $ ${cmd}`);
        } else if (item.type === "mcpToolCall" || item.type === "dynamicToolCall" || item.type === "collabAgentToolCall") {
          const name = [item.server || item.namespace, item.tool].filter(Boolean).join("/") || item.type;
          ctx.onEvent("tool", `Calling ${name}`);
        } else if (item.type === "webSearch" && item.query) {
          ctx.onEvent("search", item.query);
        }
      }
      if (method === "item/completed" && item) {
        if (item.type === "agentMessage") response = String(item.text || "").slice(0, LIMITS.maxStoredResponseChars);
        if (item.type !== "userMessage") {
          let summaryText;
          if (item.type === "commandExecution") {
            const cmd = Array.isArray(item.command) ? item.command.join(" ") : item.command || "";
            const exit = item.exitCode ?? item.exit_code;
            summaryText = `${exit !== undefined && exit !== null ? `[exit=${exit}] ` : ""}$ ${cmd}`;
          } else if (item.type === "reasoning") {
            summaryText = Array.isArray(item.summary) ? item.summary.join(" ") : (item.summary || item.text || "reasoning");
          } else if (item.type === "fileChange" && Array.isArray(item.changes)) {
            summaryText = item.changes.map(c => `${c.kind?.type || "edit"} ${c.path || c.file || ""}`.trim()).join(", ") || "file changes";
          } else {
            summaryText = item.command || item.text || JSON.stringify(item);
          }
          if (summaryText) ctx.onEvent(eventType(item), summaryText);
        }
      }
      if (method === "turn/completed") {
        if (params.turn.status === "completed") resolveTurn(response);
        else rejectTurn(new Error(params.turn.error?.message || "Turn " + params.turn.status));
      }
    };
    const interrupt = () => {
      if (turnId && !timer) {
        timer = setTimeout(() => this.stop(new Error("Timed out interrupting turn")), 15000);
        this.rpc("turn/interrupt", { threadId, turnId }).catch(e => this.stop(e));
      }
    };
    this.on("notification", notification); this.on("lost", rejectTurn);
    ctx.signal.addEventListener("abort", interrupt);
    try {
      await ctx.onThread(threadId);
      registered = true;
      ctx.signal.throwIfAborted();
      ctx.onSubmitted(true);
      let result;
      try {
        const sandboxPolicy = job.sandbox === "workspace-write" ? { type: "workspaceWrite", writableRoots: [common.cwd], networkAccess: false }
          : { type: job.sandbox === "danger-full-access" ? "dangerFullAccess" : "readOnly" };
        result = await this.rpc("turn/start", { threadId, input: [{ type: "text", text: prompt }], sandboxPolicy,
          effort: job.reasoningEffort, cwd: common.cwd, approvalPolicy: "never", ...(job.model && { model: job.model }) });
      } catch (e) { if (e.rpcRejected) ctx.onSubmitted(false); throw e; }
      turnId = result?.turn?.id;
      if (!turnId) throw new Error("Missing turn id in app-server acknowledgement");
      for (const msg of early) notification(msg);
      early = [];
      if (ctx.signal.aborted) interrupt();
      return await done;
    } finally {
      clearTimeout(timer);
      this.off("notification", notification); this.off("lost", rejectTurn);
      ctx.signal.removeEventListener("abort", interrupt);
      if (registered && child && child === this.child && !await this.releaseThread(threadId)) {
        ctx.onEvent("system", "Codex app-server did not confirm thread unload. A standalone resume may need the bridge engine to be stopped first.");
      }
    }
  }
}

