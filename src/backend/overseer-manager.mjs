import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import {
  BRIDGE_CALLER_ENV_VAR,
  HOP_ENV_VAR,
  LIMITS,
  normalizeTokenUsage,
  OVERSEER_MODE_ENUM,
  OverseerThreadSchema,
  parseHopDepth,
} from "../shared/schemas.mjs";
import { applyProxyEnv, killTree, probe, resolveExecutable } from "./capabilities.mjs";
import { atomicJSON, now, ownerExited, readJSON, withLock } from "./storage.mjs";

const MAX_OVERSEER_THREADS = 60;
const MAX_STEPS_PER_TURN = 30;
const OVERSEER_EFFORTS = Object.freeze(["low", "medium", "high", "xhigh", "max"]);
const MODEL_CACHE_TTL_MS = 15 * 60 * 1000;
const MODEL_DISCOVERY_TIMEOUT_MS = 20_000;
const QUOTA_CACHE_TTL_MS = 3 * 60 * 1000;
const CONVERSATIONS_CACHE_TTL_MS = 60 * 1000;

export function parseAgyModelsOutput(stdout) {
  const models = [];
  const seen = new Set();
  for (const rawLine of String(stdout || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^fetching\b/i.test(line)) continue;
    const parts = line.split(/\t+/);
    if (parts.length < 2) continue;
    const id = parts[0].trim();
    const displayName = parts.slice(1).join(" ").trim() || id;
    if (!id || /\s/.test(id) || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, displayName, efforts: [...OVERSEER_EFFORTS] });
  }
  return models;
}

export function parseAgyUsageOutput(stdout) {
  const rows = [];
  const seen = new Set();
  const groupOrder = new Map();
  for (const rawLine of String(stdout || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^fetching\b/i.test(line)) continue;
    const parts = line.split(/\t+/).map((p) => p.trim()).filter(Boolean);
    if (parts.length < 3) continue;
    const [rawGroup, rawWindow, rawPct, rawReset] = parts;
    const pctMatch = rawPct.match(/(-?\d+(?:\.\d+)?)\s*%/);
    if (!pctMatch) continue;
    const pct = Number(pctMatch[1]);
    if (!Number.isFinite(pct)) continue;
    const remainingPercent = Math.max(0, Math.min(100, Math.round(pct)));

    let groupName = rawGroup.replace(/\s*models$/i, "").trim() || rawGroup;
    if (/^gemini\b/i.test(rawGroup)) groupName = "Gemini";
    else if (/claude/i.test(rawGroup) && /gpt/i.test(rawGroup)) groupName = "Claude / GPT";

    let windowName = rawWindow.replace(/\s*limit\s*remaining$/i, "").trim();
    let windowRank = 2;
    if (/five\s*hour|5\s*h/i.test(rawWindow)) {
      windowName = "5小时限额";
      windowRank = 0;
    } else if (/daily|24\s*h/i.test(rawWindow)) {
      windowName = "日限额";
      windowRank = 1;
    } else if (/weekly|week/i.test(rawWindow)) {
      windowName = "周限额";
      windowRank = 2;
    }

    const label = windowName ? `${groupName} · ${windowName}` : groupName;
    if (seen.has(label)) continue;
    seen.add(label);
    if (!groupOrder.has(groupName)) groupOrder.set(groupName, groupOrder.size);

    let resetAt;
    if (rawReset) {
      const ms = Date.parse(rawReset);
      if (Number.isFinite(ms) && ms > 86_400_000) {
        resetAt = new Date(ms).toISOString();
      }
    }

    rows.push({
      groupRank: groupOrder.get(groupName),
      windowRank,
      item: {
        label,
        remainingPercent,
        ...(resetAt ? { resetAt } : {}),
      },
    });
  }
  rows.sort((a, b) => a.groupRank - b.groupRank || a.windowRank - b.windowRank);
  return rows.map((r) => r.item);
}

const AGY_CONV_LINE_RE =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s+([\d.]+\s*[KMGTP]?B)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s+(\S+)(?:\s+(.*))?$/i;

export function parseAgyConversationsOutput(stdout) {
  const items = [];
  const seen = new Set();
  for (const rawLine of String(stdout || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = AGY_CONV_LINE_RE.exec(line);
    if (!match) continue;
    const id = match[1].toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    const size = match[2].trim();
    const modifiedAt = match[3].trim();
    const status = match[4].trim();
    const title = String(match[5] || "").trim() || "(untitled)";
    items.push({ id, title, size, modifiedAt, status });
  }
  items.sort((a, b) => (b.modifiedAt || "").localeCompare(a.modifiedAt || ""));
  return items;
}
const USAGE_COUNTERS = [
  "inputTokens",
  "cachedInputTokens",
  "cacheWriteInputTokens",
  "outputTokens",
  "reasoningOutputTokens",
  "totalTokens",
];

function addUsage(base, delta) {
  if (!delta) return base;
  if (!base) return { ...delta };
  const merged = { ...base, ...delta };
  for (const key of USAGE_COUNTERS) {
    merged[key] = (base[key] || 0) + (delta[key] || 0);
  }
  return merged;
}

function formatStepLabel(u) {
  if (!u || typeof u !== "object") return null;
  const type = String(u.step_type || u.type || "").trim();
  if (!type || type === "user_input" || type === "agent_response") return null;
  const tool = u.tool_name || u.name || u.tool || u.command || "";
  const state = u.state ? ` (${String(u.state).toLowerCase()})` : "";
  const label = tool ? `${type}: ${String(tool).slice(0, 80)}${state}` : `${type}${state}`;
  return label.slice(0, 140);
}

function buildOverseerPrompt(thread, rawPrompt, isFirstConversationTurn) {
  if (!isFirstConversationTurn) return rawPrompt;
  return [
    "[Bridge 主控会话上下文]",
    "用户正在 Bridge 桌面浮窗中直接向你（Antigravity 主控）下达指令。",
    `- 当前工作目录：${thread.cwd}`,
    `- 如需派发或协同 Codex（评审/改代码/跑测试），请使用 agy-codex-bridge 的 codex_dispatch / codex_whip / codex_status / codex_trace / board_* 工具，并务必传入 session_id="${thread.sessionId}"，这样生成的工单（WO-xxx）会自动关联在当前主控对话中。`,
    "- 请勿调用 open_bridge_monitor（用户已在 Bridge 桌面浮窗中）。",
    "- 长任务可设 wait_seconds=0。收到 job_id 后可用返回的 waitCommand 在本地等待一次。等待超时由 Bridge 接收原任务回执，不要轮询模型、查询额度或重复派单。",
    "- 若可写工单在审批模式下生成草稿，请明确写出工单号（WO-xxx），提示用户在下方一键审核放行。",
    "- 若新提问明显跑题或对话过长宜另开，在回复末另起一行附 `[SUGGEST_NEW_THREAD: 标题 | 原因]`（其余情况勿输出）。",
    "",
    "用户指令：",
    rawPrompt,
  ].join("\n");
}

function defaultSpawnAgy(binary, argv, { cwd, env }) {
  return resolveExecutable(binary).then(({ command, prefixArgs }) => {
    const child = spawn(command, [...prefixArgs, ...argv], {
      cwd,
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env,
    });
    child.stdin?.on("error", () => {});
    return child;
  });
}

export class OverseerManager {
  constructor(dir, options = {}) {
    this.dir = path.resolve(dir);
    this.file = path.join(this.dir, "overseer-threads.json");
    this.options = options;
    this.live = new Map();
    this.btwChildren = new Set();
    this.modelsCache = { models: [], fetchedAt: 0, retryAfter: 0, proxyUrl: null, inFlight: null, child: null, timer: null };
    this.quotaCache = { windows: [], fetchedAt: 0, retryAfter: 0, proxyUrl: null, inFlight: null, child: null, timer: null };
    this.conversationsCache = { items: [], fetchedAt: 0, inFlight: null, child: null, timer: null };
  }

  getCachedModels({ proxyUrl = "", allowProbe = false } = {}) {
    const cleanProxy = String(proxyUrl || "").trim();
    const stale =
      !this.modelsCache.fetchedAt ||
      this.modelsCache.proxyUrl !== cleanProxy ||
      Date.now() - this.modelsCache.fetchedAt > MODEL_CACHE_TTL_MS;
    if (allowProbe && stale && !this.modelsCache.inFlight &&
        (this.modelsCache.proxyUrl !== cleanProxy || Date.now() >= this.modelsCache.retryAfter)) {
      this.refreshModels({ proxyUrl: cleanProxy }).catch(() => {});
    }
    return this.modelsCache.models;
  }

  async refreshModels({ proxyUrl = "" } = {}) {
    const cleanProxy = String(proxyUrl || "").trim();
    const cache = this.modelsCache;
    if (cache.inFlight) {
      if (cache.proxyUrl === cleanProxy) return cache.inFlight;
      await cache.inFlight.catch(() => {});
      return this.refreshModels({proxyUrl:cleanProxy});
    }
    cache.proxyUrl = cleanProxy;
    cache.inFlight = this.readModels(cleanProxy).then(list => {
      if (!Array.isArray(list) || !list.length) throw Error("Empty model list");
      cache.models = list;
      cache.fetchedAt = Date.now();
      cache.retryAfter = 0;
      return list;
    }).catch(() => {
      cache.retryAfter = Date.now() + 30_000;
      cache.fetchedAt = 0;
      throw Error("无法刷新 AGY 模型，已保留原列表。请检查登录和代理，或在终端运行 agy models。");
    }).finally(() => {
      cache.child = null;
      clearTimeout(cache.timer);
      cache.timer = null;
      cache.inFlight = null;
    });
    return cache.inFlight;
  }

  async readModels(cleanProxy) {
    if (typeof this.options.listModels === "function") return this.options.listModels({ proxyUrl: cleanProxy });
    const env = this.options.env || process.env;
    const hop = parseHopDepth(env[HOP_ENV_VAR]);
    if (!hop.ok || hop.depth > 0) return [];
    const cap = await (this.options.probe || probe)("agy", { env, caller: "antigravity" });
    if (!cap.found) return [];
    const modelEnv = applyProxyEnv({ ...env, [HOP_ENV_VAR]: "0" }, cleanProxy);
    delete modelEnv[BRIDGE_CALLER_ENV_VAR];
    const child = await (this.options.spawnAgy || defaultSpawnAgy)(cap, ["models"], {
      cwd: this.dir,
      env: modelEnv,
    });
    this.modelsCache.child = child;
    child.stderr?.resume();
    const stdout = await new Promise((resolve, reject) => {
      let out = "";
      const timer = setTimeout(() => {
        killTree(child);
        reject(new Error("agy models timed out"));
      }, MODEL_DISCOVERY_TIMEOUT_MS);
      timer.unref?.();
      this.modelsCache.timer = timer;
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk) => {
        if (out.length < 128_000) out += chunk;
      });
      child.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve(out);
        else reject(new Error(`agy models exited ${code}`));
      });
      child.stdin?.end();
    });
    return parseAgyModelsOutput(stdout);
  }

  getCachedQuota({ proxyUrl = "", allowProbe = false } = {}) {
    const cleanProxy = String(proxyUrl || "").trim();
    const stale =
      !this.quotaCache.fetchedAt ||
      this.quotaCache.proxyUrl !== cleanProxy ||
      Date.now() - this.quotaCache.fetchedAt > QUOTA_CACHE_TTL_MS;
    if (allowProbe && stale && !this.quotaCache.inFlight && Date.now()>=this.quotaCache.retryAfter) {
      this.refreshQuota({ proxyUrl: cleanProxy }).catch(() => {});
    }
    return {
      windows: this.quotaCache.windows,
      fetchedAt: this.quotaCache.fetchedAt,
    };
  }

  async refreshQuota({ proxyUrl = "" } = {}) {
    const cleanProxy = String(proxyUrl || "").trim();
    if (this.quotaCache.inFlight) {
      return this.quotaCache.inFlight;
    }
    this.quotaCache.proxyUrl = cleanProxy;
    // Store the in-flight promise before any synchronous failure or early
    // return. Only successful observations can change the sample timestamp.
    const task = Promise.resolve().then(async () => {
      const previous=this.quotaCache.fetchedAt;
      try {
        if (typeof this.options.fetchUsage === "function") {
          const raw = await this.options.fetchUsage({ proxyUrl: cleanProxy });
          const parsed = typeof raw === "string" ? parseAgyUsageOutput(raw) : Array.isArray(raw) ? raw : [];
          if (parsed.length) {
            this.quotaCache.windows = parsed;
            this.quotaCache.fetchedAt = Date.now();
          }
          return this.quotaCache.windows;
        }
        const env = this.options.env || process.env;
        const hop = parseHopDepth(env[HOP_ENV_VAR]);
        if (!hop.ok || hop.depth > 0) return this.quotaCache.windows;
        const cap = await (this.options.probe || probe)("agy", { env, caller: "antigravity" });
        if (!cap.found) return this.quotaCache.windows;
        const usageEnv = applyProxyEnv({ ...env, [HOP_ENV_VAR]: "0" }, cleanProxy);
        delete usageEnv[BRIDGE_CALLER_ENV_VAR];
        const child = await (this.options.spawnAgy || defaultSpawnAgy)(cap, ["usage"], {
          cwd: this.dir,
          env: usageEnv,
        });
        this.quotaCache.child = child;
        const stdout = await new Promise((resolve, reject) => {
          let out = "";
          const timer = setTimeout(() => {
            killTree(child);
            reject(new Error("agy usage timed out"));
          }, 8000);
          timer.unref?.();
          this.quotaCache.timer = timer;
          child.stdout?.setEncoding("utf8");
          child.stdout?.on("data", (chunk) => {
            if (out.length < 64_000) out += chunk;
          });
          child.once("error", (err) => {
            clearTimeout(timer);
            reject(err);
          });
          child.once("close", (code) => {
            clearTimeout(timer);
            if (code === 0) resolve(out);
            else reject(new Error(`agy usage exited ${code}`));
          });
          child.stdin?.end();
        });
        const parsed = parseAgyUsageOutput(stdout);
        if (parsed.length) {
          this.quotaCache.windows = parsed;
          this.quotaCache.fetchedAt = Date.now();
        }
      } catch {
        // Failed queries leave the previous sample and its original date intact.
      } finally {
        this.quotaCache.retryAfter=this.quotaCache.fetchedAt===previous ? Date.now()+45_000 : 0;
        this.quotaCache.child = null;
        if (this.quotaCache.timer) {
          clearTimeout(this.quotaCache.timer);
          this.quotaCache.timer = null;
        }
        this.quotaCache.inFlight = null;
      }
      return this.quotaCache.windows;
    });
    this.quotaCache.inFlight = task;
    return task;
  }

  getCachedConversations({ allowProbe = false } = {}) {
    const stale =
      !this.conversationsCache.fetchedAt ||
      Date.now() - this.conversationsCache.fetchedAt > CONVERSATIONS_CACHE_TTL_MS;
    if (allowProbe && stale && !this.conversationsCache.inFlight) {
      this.refreshConversations().catch(() => {});
    }
    return this.conversationsCache.items;
  }

  async refreshConversations() {
    if (this.conversationsCache.inFlight) {
      return this.conversationsCache.inFlight;
    }
    const task = (async () => {
      try {
        if (typeof this.options.listConversations === "function") {
          const raw = await this.options.listConversations();
          const parsed = typeof raw === "string" ? parseAgyConversationsOutput(raw) : Array.isArray(raw) ? raw : [];
          this.conversationsCache.items = parsed;
          this.conversationsCache.fetchedAt = Date.now();
          return this.conversationsCache.items;
        }
        const env = this.options.env || process.env;
        const hop = parseHopDepth(env[HOP_ENV_VAR]);
        if (!hop.ok || hop.depth > 0) return this.conversationsCache.items;
        const cap = await (this.options.probe || probe)("agy", { env, caller: "antigravity" });
        if (!cap.found) return this.conversationsCache.items;
        const convEnv = { ...env, [HOP_ENV_VAR]: "0" };
        delete convEnv[BRIDGE_CALLER_ENV_VAR];
        const child = await (this.options.spawnAgy || defaultSpawnAgy)(cap, ["conversations", "list", "--limit", "0"], {
          cwd: this.dir,
          env: convEnv,
        });
        this.conversationsCache.child = child;
        const stdout = await new Promise((resolve, reject) => {
          let out = "";
          const timer = setTimeout(() => {
            killTree(child);
            reject(new Error("agy conversations list timed out"));
          }, 8000);
          timer.unref?.();
          this.conversationsCache.timer = timer;
          child.stdout?.setEncoding("utf8");
          child.stdout?.on("data", (chunk) => {
            if (out.length < 256_000) out += chunk;
          });
          child.once("error", (err) => {
            clearTimeout(timer);
            reject(err);
          });
          child.once("close", (code) => {
            clearTimeout(timer);
            if (code === 0) resolve(out);
            else reject(new Error(`agy conversations list exited ${code}`));
          });
          child.stdin?.end();
        });
        this.conversationsCache.items = parseAgyConversationsOutput(stdout);
        this.conversationsCache.fetchedAt = Date.now();
      } catch {
        this.conversationsCache.fetchedAt = Date.now() - CONVERSATIONS_CACHE_TTL_MS + 30_000;
      } finally {
        this.conversationsCache.child = null;
        if (this.conversationsCache.timer) {
          clearTimeout(this.conversationsCache.timer);
          this.conversationsCache.timer = null;
        }
        this.conversationsCache.inFlight = null;
      }
      return this.conversationsCache.items;
    })();
    this.conversationsCache.inFlight = task;
    return task;
  }

  activeCount() {
    return this.live.size;
  }

  async readState() {
    const raw = await readJSON(this.file, { nextSeq: 1, threads: [] });
    return {
      nextSeq: Number.isSafeInteger(raw?.nextSeq) && raw.nextSeq >= 1 ? raw.nextSeq : 1,
      threads: Array.isArray(raw?.threads) ? raw.threads : [],
    };
  }

  async mutate(fn) {
    return withLock(this.file, async () => {
      const state = await this.readState();
      const result = await fn(state);
      await atomicJSON(this.file, state);
      return result;
    });
  }

  async recoverInterrupted() {
    const state = await this.readState();
    const dead = state.threads.some(
      (t) => t.status === "running" && t.ownerPid && ownerExited(t.ownerPid) && !this.live.has(t.id)
    );
    if (!dead) return;
    await this.mutate((st) => {
      const stamp = now();
      for (const t of st.threads) {
        if (t.status === "running" && t.ownerPid && ownerExited(t.ownerPid) && !this.live.has(t.id)) {
          t.status = "failed";
          t.updatedAt = stamp;
          const lastTurn = t.turns?.[t.turns.length - 1];
          if (lastTurn && lastTurn.status === "running") {
            lastTurn.status = "failed";
            lastTurn.finishedAt = stamp;
            lastTurn.error = "Bridge 进程在主控执行期间退出，请重试。";
          }
        }
      }
    });
  }

  async list() {
    await this.recoverInterrupted();
    const { threads } = await this.readState();
    return threads.map((t) => OverseerThreadSchema.parse(t));
  }

  async get(id) {
    const threads = await this.list();
    const hit = threads.find((t) => t.id === id);
    if (!hit) throw new Error(`Overseer thread not found: ${id}`);
    return hit;
  }

  async delete(id) {
    if (this.live.has(id)) throw new Error("请先中断正在运行的主控对话再删除");
    return this.mutate((state) => {
      const idx = state.threads.findIndex((t) => t.id === id);
      if (idx < 0) throw new Error(`Overseer thread not found: ${id}`);
      if (state.threads[idx].status === "running") throw new Error("请先中断正在运行的主控对话再删除");
      state.threads.splice(idx, 1);
      return { deleted: id };
    });
  }

  async cleanLocalConversation(conversationId) {
    const cleanId = String(conversationId || "").trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanId)) {
      return { ok: false, reason: "invalid_conversation_id" };
    }
    if ((await this.list()).some(t=>t.conversationId===cleanId && (t.status==="running" || this.live.has(t.id))))
      throw Error("AGY 对话正在运行，请先中断后再删除");
    const invalidate = () => {
      this.conversationsCache.items=this.conversationsCache.items.filter(c=>c.id!==cleanId);
      this.conversationsCache.fetchedAt=0;
    };
    if (typeof this.options.cleanConversation === "function") {
      await this.options.cleanConversation(cleanId);
      invalidate();
      return { ok: true };
    }
    const env = this.options.env || process.env;
    const hop = parseHopDepth(env[HOP_ENV_VAR]);
    if (!hop.ok || hop.depth > 0) return { ok: false, reason: "hop_blocked" };
    const cap = await (this.options.probe || probe)("agy", { env, caller: "antigravity" });
    if (!cap.found) return { ok: false, reason: "agy_not_found" };
    const cleanEnv = { ...env, [HOP_ENV_VAR]: "0" };
    delete cleanEnv[BRIDGE_CALLER_ENV_VAR];
    const child = await (this.options.spawnAgy || defaultSpawnAgy)(cap, ["conversations", "clean", "--yes", cleanId], {
      cwd: this.dir,
      env: cleanEnv,
    });
    const ok = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        killTree(child);
        resolve(false);
      }, 8000);
      timer.unref?.();
      child.once("error", () => {
        clearTimeout(timer);
        resolve(false);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        resolve(code === 0);
      });
      child.stdin?.end();
    });
    if (ok) invalidate();
    return { ok };
  }

  async abort(id, reason = "已由用户中断主控执行") {
    const entry = this.live.get(id);
    if (entry) {
      entry.abortReason = reason;
      entry.aborted = true;
      killTree(entry.child);
      await entry.done.catch(() => {});
      return this.get(id);
    }
    return this.mutate((state) => {
      const t = state.threads.find((item) => item.id === id);
      if (!t) throw new Error(`Overseer thread not found: ${id}`);
      if (t.status !== "running") return OverseerThreadSchema.parse(t);
      if (t.ownerPid && !ownerExited(t.ownerPid) && t.ownerPid !== process.pid) {
        throw new Error(`主控对话正由其他 Bridge 进程 (PID ${t.ownerPid}) 执行`);
      }
      const stamp = now();
      t.status = "aborted";
      t.updatedAt = stamp;
      const last = t.turns?.[t.turns.length - 1];
      if (last && last.status === "running") {
        last.status = "aborted";
        last.finishedAt = stamp;
        last.error = reason;
      }
      return OverseerThreadSchema.parse(t);
    });
  }

  async dispose() {
    if (this.modelsCache.timer) {
      clearTimeout(this.modelsCache.timer);
      this.modelsCache.timer = null;
    }
    if (this.modelsCache.child) {
      killTree(this.modelsCache.child);
      this.modelsCache.child = null;
    }
    if (this.quotaCache.timer) {
      clearTimeout(this.quotaCache.timer);
      this.quotaCache.timer = null;
    }
    if (this.quotaCache.child) {
      killTree(this.quotaCache.child);
      this.quotaCache.child = null;
    }
    if (this.conversationsCache.timer) {
      clearTimeout(this.conversationsCache.timer);
      this.conversationsCache.timer = null;
    }
    if (this.conversationsCache.child) {
      killTree(this.conversationsCache.child);
      this.conversationsCache.child = null;
    }
    for (const child of this.btwChildren) {
      killTree(child);
    }
    this.btwChildren.clear();
    const entries = [...this.live.values()];
    for (const entry of entries) {
      entry.aborted = true;
      entry.abortReason = "Bridge 浮窗已关闭";
      killTree(entry.child);
    }
    if (entries.length) {
      await Promise.allSettled(entries.map((e) => e.done));
    }
  }

  async send(args) {
    const env = this.options.env || process.env;
    const hop = parseHopDepth(env[HOP_ENV_VAR]);
    if (!hop.ok || hop.depth > 0) {
      throw new Error(hop.error || "Overseer dispatch is only allowed from a top-level human host (hop=0)");
    }

    const promptText = String(args.prompt || "").trim();
    if (!promptText) throw new Error("请输入要发给 Antigravity 主控的指令");

    const cap = await (this.options.probe || probe)("agy", { env, caller: "antigravity" });
    if (!cap.found || !cap.flags["--print"] || !cap.flags["--output-format"]) {
      throw new Error("未检测到支持 --print / --output-format 的本地 agy CLI，请在健康页检查环境");
    }

    const requestedMode = args.mode ? OVERSEER_MODE_ENUM.parse(args.mode) : undefined;
    let thread;
    let turnRound;
    let isFirstConversationTurn = false;
    let baseThreadUsage;

    await this.mutate((state) => {
      const stamp = now();
      if (args.thread_id) {
        const existing = state.threads.find((t) => t.id === args.thread_id);
        if (!existing) throw new Error(`未找到主控对话: ${args.thread_id}`);
        if (existing.status === "running" || this.live.has(existing.id)) {
          throw new Error("当前主控仍在思考/编排中，请先等待完成或点击中断");
        }
        if (requestedMode) existing.mode = requestedMode;
        if (args.model !== undefined) existing.model = args.model || undefined;
        if (args.effort !== undefined) existing.effort = args.effort || undefined;
        isFirstConversationTurn = !existing.conversationId;
        baseThreadUsage = existing.tokenUsage;
        turnRound = existing.turns.length;
        existing.status = "running";
        existing.ownerPid = process.pid;
        existing.updatedAt = stamp;
        existing.turns.push({
          round: turnRound,
          prompt: promptText.slice(0, LIMITS.maxStoredPromptChars),
          startedAt: stamp,
          status: "running",
          steps: [],
        });
        existing.turns = existing.turns.slice(-LIMITS.maxPromptsPerJob);
        thread = OverseerThreadSchema.parse(existing);
      } else {
        if (!args.cwd || !String(args.cwd).trim()) {
          throw new Error("新建主控对话请先指定工作目录");
        }
        const seq = state.nextSeq++;
        const id = `OV-${String(seq).padStart(3, "0")}`;
        isFirstConversationTurn = !args.conversation_id;
        turnRound = 0;
        const created = OverseerThreadSchema.parse({
          id,
          sessionId: `overseer-${randomUUID().slice(0, 8)}`,
          ...(args.conversation_id ? { conversationId: args.conversation_id } : {}),
          title: String(args.title || promptText).split(/\r?\n/)[0].slice(0, 96),
          cwd: path.resolve(args.cwd),
          mode: requestedMode || "auto",
          ...(args.model ? { model: args.model } : {}),
          ...(args.effort ? { effort: args.effort } : {}),
          status: "running",
          ownerPid: process.pid,
          createdAt: stamp,
          updatedAt: stamp,
          turns: [
            {
              round: 0,
              prompt: promptText.slice(0, LIMITS.maxStoredPromptChars),
              startedAt: stamp,
              status: "running",
              steps: [],
            },
          ],
        });
        state.threads.unshift(created);
        for (let i = state.threads.length - 1; i >= MAX_OVERSEER_THREADS; i--) {
          if (state.threads[i].status !== "running") state.threads.splice(i, 1);
        }
        thread = created;
      }
    });

    const argv = ["--mode", thread.mode, "--output-format", "stream-json"];
    if (thread.conversationId && cap.flags["-r"]) {
      argv.push("-r", thread.conversationId);
    }
    if (thread.model) argv.push("--model", thread.model);
    if (thread.effort) argv.push("--effort", thread.effort);
    const fullPrompt = args.relayReadOnly ? promptText : buildOverseerPrompt(thread, promptText, isFirstConversationTurn);
    argv.push("--print", fullPrompt);

    // Explicitly pin hop=0 for the human-launched Overseer so it can dispatch Codex (hop=1),
    // while Codex remains blocked from recursing back to Antigravity (hop=1 >= maxHopDepth).
    const configuredProxy = args.proxy_url ?? (await this.options.store?.settings?.().catch(() => null))?.proxyUrl ?? "";
    const overseerEnv = applyProxyEnv({ ...env, [HOP_ENV_VAR]: "0" }, configuredProxy);
    if (args.relayReadOnly) overseerEnv.AGY_BRIDGE_RELAY_QUERY = "1";
    delete overseerEnv[BRIDGE_CALLER_ENV_VAR];

    let child;
    try {
      child = await (this.options.spawnAgy || defaultSpawnAgy)(cap, argv, { cwd: thread.cwd, env: overseerEnv });
    } catch (err) {
      await this.commitTurnFinish(thread.id, turnRound, {
        status: "failed",
        error: `拉起 agy CLI 失败: ${err.message}`,
      });
      throw err;
    }

    const entry = { child, aborted: false, abortReason: "", done: null };
    entry.done = this.runChild(thread, turnRound, baseThreadUsage, child, entry).finally(() => {
      if (this.live.get(thread.id) === entry) this.live.delete(thread.id);
    });
    entry.done.catch(() => {});
    this.live.set(thread.id, entry);

    return thread;
  }

  async commitTurnFinish(threadId, round, patch) {
    await this.mutate((state) => {
      const t = state.threads.find((item) => item.id === threadId);
      if (!t) return;
      const stamp = now();
      if (patch.conversationId) t.conversationId = patch.conversationId;
      t.status = patch.status;
      t.updatedAt = stamp;
      if (patch.threadTokenUsage) t.tokenUsage = patch.threadTokenUsage;
      const turn = t.turns.find((item) => item.round === round);
      if (turn) {
        turn.status = patch.status;
        turn.finishedAt = stamp;
        if (patch.response !== undefined) turn.response = patch.response.slice(0, LIMITS.maxStoredResponseChars);
        if (patch.error !== undefined) turn.error = String(patch.error).slice(0, 4000);
        if (Array.isArray(patch.steps)) turn.steps = patch.steps.slice(-MAX_STEPS_PER_TURN);
        if (patch.turnTokenUsage) turn.tokenUsage = patch.turnTokenUsage;
      }
    });
    if (patch.status === "completed") {
      this.conversationsCache.fetchedAt = 0;
    }
  }

  async runChild(thread, round, baseThreadUsage, child, entry) {
    let buf = "";
    let stderr = "";
    let liveText = "";
    let finalResponse;
    let conversationId = thread.conversationId;
    let turnUsage;
    let resultError;
    const steps = [];
    let dirty = false;
    let flushing = Promise.resolve();
    let timer;

    const pushStep = (label) => {
      if (!label) return;
      if (steps[steps.length - 1] === label) return;
      steps.push(label);
      if (steps.length > MAX_STEPS_PER_TURN) steps.shift();
      dirty = true;
    };

    const flush = () => {
      if (!dirty) return;
      dirty = false;
      const snapText = liveText.slice(0, LIMITS.maxStoredResponseChars);
      const snapSteps = [...steps];
      const snapConv = conversationId;
      const snapUsage = turnUsage;
      flushing = flushing
        .then(() =>
          this.mutate((state) => {
            const t = state.threads.find((item) => item.id === thread.id);
            if (!t || t.status !== "running") return;
            if (snapConv) t.conversationId = snapConv;
            t.updatedAt = now();
            if (snapUsage) t.tokenUsage = addUsage(baseThreadUsage, snapUsage);
            const turn = t.turns.find((item) => item.round === round);
            if (turn && turn.status === "running") {
              if (snapText) turn.response = snapText;
              turn.steps = snapSteps;
              if (snapUsage) turn.tokenUsage = snapUsage;
            }
          })
        )
        .catch(() => {});
    };

    const scheduleFlush = () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        flush();
      }, 200).unref();
    };

    const handleLine = (rawLine) => {
      const line = rawLine.trim();
      if (!line || !line.startsWith("{")) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") return;

      const conv =
        msg.conversation_id ||
        msg.conversationId ||
        msg.init?.conversation_id ||
        msg.step_update?.conversation_id ||
        msg.result?.conversation_id;
      if (typeof conv === "string" && conv.trim() && conv !== conversationId) {
        conversationId = conv.trim();
        dirty = true;
      }

      if (msg.event === "init") {
        pushStep("主控已就绪，开始分析上下文");
        scheduleFlush();
        return;
      }

      if (msg.event === "step_update" && msg.step_update) {
        const u = msg.step_update;
        if (u.step_type === "agent_response" && typeof u.text_delta === "string") {
          liveText += u.text_delta;
          dirty = true;
        } else {
          const stepLabel = formatStepLabel(u);
          if (stepLabel) pushStep(stepLabel);
        }
        if (u.usage) {
          const parsed = normalizeTokenUsage(u.usage, { model: thread.model, source: "agy", updatedAt: now() });
          if (parsed) {
            turnUsage = parsed;
            dirty = true;
          }
        }
        scheduleFlush();
        return;
      }

      if (msg.event === "result" && msg.result) {
        const r = msg.result;
        if (typeof r.response === "string") finalResponse = r.response;
        else if (typeof r.result === "string") finalResponse = r.result;
        else if (typeof r.text === "string") finalResponse = r.text;
        if (r.usage || r.token_usage) {
          const parsed = normalizeTokenUsage(r.usage || r.token_usage, { model: thread.model, source: "agy", updatedAt: now() });
          if (parsed) turnUsage = parsed;
        }
        if (r.is_error || r.error || (typeof r.status === "string" && /error|fail/i.test(r.status))) {
          resultError = String(r.error?.message || r.error || r.message || `agy status=${r.status}`);
        }
        dirty = true;
        scheduleFlush();
        return;
      }

      // Fallback for plain single-JSON agy response format
      if (msg.result !== undefined || msg.response !== undefined || msg.error !== undefined) {
        if (msg.is_error || msg.error) {
          resultError = String(msg.error?.message || msg.error || msg.result || "agy failed");
        } else {
          const reply = msg.response ?? msg.result ?? msg.text;
          finalResponse = typeof reply === "string" ? reply : JSON.stringify(reply);
        }
        if (msg.usage || msg.token_usage) {
          const parsed = normalizeTokenUsage(msg.usage || msg.token_usage, { model: thread.model, source: "agy", updatedAt: now() });
          if (parsed) turnUsage = parsed;
        }
        dirty = true;
      }
    };

    const exitResult = await new Promise((resolve) => {
      child.stdout?.setEncoding("utf8").on("data", (chunk) => {
        buf += chunk;
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() ?? "";
        for (const l of lines) handleLine(l);
      });
      child.stderr?.setEncoding("utf8").on("data", (chunk) => {
        stderr = (stderr + chunk).slice(-32000);
      });
      child.once("error", (err) => resolve({ code: 1, err }));
      child.once("close", (code, sig) => resolve({ code, sig }));
      try {
        child.stdin?.end();
      } catch {
        // ignore
      }
    });

    if (buf.trim()) handleLine(buf);
    clearTimeout(timer);
    flush();
    await flushing;

    const responseText = (finalResponse !== undefined ? finalResponse : liveText).trim();
    const threadTokenUsage = turnUsage ? addUsage(baseThreadUsage, turnUsage) : baseThreadUsage;

    if (entry.aborted) {
      await this.commitTurnFinish(thread.id, round, {
        status: "aborted",
        conversationId,
        response: responseText || undefined,
        error: entry.abortReason || "已由用户中断",
        steps,
        turnTokenUsage: turnUsage,
        threadTokenUsage,
      });
      return;
    }

    if (exitResult.err || resultError || exitResult.code !== 0) {
      const errMsg =
        exitResult.err?.message ||
        resultError ||
        stderr.trim() ||
        `agy 进程异常退出 (code=${exitResult.code ?? exitResult.sig ?? "unknown"})`;
      await this.commitTurnFinish(thread.id, round, {
        status: "failed",
        conversationId,
        response: responseText || undefined,
        error: errMsg,
        steps,
        turnTokenUsage: turnUsage,
        threadTokenUsage,
      });
      return;
    }

    await this.commitTurnFinish(thread.id, round, {
      status: "completed",
      conversationId,
      response: responseText || "(主控已完成执行，未返回额外文本)",
      steps,
      turnTokenUsage: turnUsage,
      threadTokenUsage,
    });
  }

  async askBtw({ prompt, cwd, contextHint, model, effort, proxyUrl } = {}) {
    const env = this.options.env || process.env;
    const hop = parseHopDepth(env[HOP_ENV_VAR]);
    if (!hop.ok || hop.depth > 0) {
      throw new Error(hop.error || "Overseer /btw is only allowed from a top-level human host (hop=0)");
    }
    const cleanPrompt = String(prompt || "").trim();
    if (!cleanPrompt) throw new Error("请输入 /btw 侧栏问题");

    const cap = await (this.options.probe || probe)("agy", { env, caller: "antigravity" });
    if (!cap.found || !cap.flags["--print"] || !cap.flags["--output-format"]) {
      throw new Error("未检测到支持 --print / --output-format 的本地 agy CLI");
    }

    const argv = ["--mode", "plan", "--output-format", "stream-json"];
    if (cap.flags["--disable-slash-commands"]) argv.push("--disable-slash-commands");
    if (model) argv.push("--model", model);
    if (effort) argv.push("--effort", effort);
    const fullPrompt = [
      "[Bridge /btw 侧栏临时速问 — 仅作只读简答，不要修改任何文件，也不要派发 Codex]",
      ...(contextHint ? [`背景参考：${String(contextHint).slice(0, 600)}`] : []),
      "",
      cleanPrompt,
    ].join("\n");
    argv.push("--print", fullPrompt);

    const configuredProxy = proxyUrl ?? (await this.options.store?.settings?.().catch(() => null))?.proxyUrl ?? "";
    const btwEnv = applyProxyEnv({ ...env, [HOP_ENV_VAR]: "0" }, configuredProxy);
    delete btwEnv[BRIDGE_CALLER_ENV_VAR];

    const child = await (this.options.spawnAgy || defaultSpawnAgy)(cap, argv, {
      cwd: cwd ? path.resolve(cwd) : this.dir,
      env: btwEnv,
    });
    this.btwChildren.add(child);

    let buf = "", stderr = "", liveText = "", finalResponse, resultError, tokenUsage;
    const handleLine = (raw) => {
      const line = raw.trim();
      if (!line) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.event === "update" && msg.update) {
        const u = msg.update;
        if (typeof u.text === "string" && u.text && (u.step_type === "agent_response" || u.type === "agent_response" || u.role === "assistant")) {
          liveText = u.text;
        }
      } else if (msg.event === "result" && msg.result) {
        const r = msg.result;
        if (typeof r.response === "string") finalResponse = r.response;
        if (r.status && String(r.status).toUpperCase() !== "SUCCESS" && r.error) resultError = String(r.error);
        const u = normalizeTokenUsage(r.usage || r.token_usage || msg.usage, { model, source: "agy", updatedAt: now() });
        if (u) tokenUsage = u;
      } else if (msg.event === "error") {
        resultError = String(msg.error?.message || msg.message || msg.error || "agy error");
      }
    };

    try {
      const exitResult = await new Promise((resolve) => {
        const timer = setTimeout(() => {
          killTree(child);
          resolve({ code: 1, err: new Error("/btw 侧栏查询超时（120s）") });
        }, 120000);
        timer.unref?.();
        child.stdout?.setEncoding("utf8").on("data", (chunk) => {
          buf += chunk;
          const lines = buf.split(/\r?\n/);
          buf = lines.pop() ?? "";
          for (const l of lines) handleLine(l);
        });
        child.stderr?.setEncoding("utf8").on("data", (chunk) => {
          stderr = (stderr + chunk).slice(-16000);
        });
        child.once("error", (err) => { clearTimeout(timer); resolve({ code: 1, err }); });
        child.once("close", (code, sig) => { clearTimeout(timer); resolve({ code, sig }); });
        if (child.exitCode !== null || child.signalCode !== null) {
          clearTimeout(timer);
          resolve({ code: child.exitCode ?? 1, sig: child.signalCode });
          return;
        }
        try { child.stdin?.end(); } catch { /* ignore */ }
      });
      if (buf.trim()) handleLine(buf);
      if (exitResult.err || resultError || exitResult.code !== 0) {
        throw new Error(exitResult.err?.message || resultError || stderr.trim() || `agy /btw exited ${exitResult.code}`);
      }
      return {
        answer: (finalResponse !== undefined ? finalResponse : liveText).trim() || "(无文本回复)",
        mode: "overseer-plan-ephemeral",
        model: model || undefined,
        tokenUsage,
      };
    } finally {
      this.btwChildren.delete(child);
    }
  }
}
