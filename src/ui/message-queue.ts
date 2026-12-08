import type { OverseerMode, SandboxLevel } from "./types.js";

export type QueueSendMode = "merge" | "serial";

export interface QueuedMessage {
  id: string;
  prompt: string;
  createdAt: number;
  mode?: OverseerMode;
  model?: string;
  sandbox?: SandboxLevel;
  reasoningEffort?: string;
}

interface StoredQueueState {
  queues: Record<string, QueuedMessage[]>;
  paused: Record<string, string>;
  sendMode: QueueSendMode;
}

const STORAGE_KEY = "bridge-msg-queue-v1";

function loadState(): StoredQueueState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { queues: {}, paused: {}, sendMode: "merge" };
    const parsed = JSON.parse(raw);
    return {
      queues: parsed && typeof parsed.queues === "object" && parsed.queues ? parsed.queues : {},
      paused: parsed && typeof parsed.paused === "object" && parsed.paused ? parsed.paused : {},
      sendMode: parsed?.sendMode === "serial" ? "serial" : "merge",
    };
  } catch {
    return { queues: {}, paused: {}, sendMode: "merge" };
  }
}

let state: StoredQueueState = loadState();

function persist(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage errors in restricted hosts.
  }
}

export function queueKeyForOverseer(threadId: string): string {
  return `OV:${threadId}`;
}

export function queueKeyForOrder(workOrderId: string): string {
  return `WO:${workOrderId}`;
}

export function getQueue(key: string): QueuedMessage[] {
  return state.queues[key] ? [...state.queues[key]] : [];
}

export function getAllQueuedKeys(): string[] {
  return Object.keys(state.queues).filter((k) => (state.queues[k]?.length || 0) > 0);
}

export function getQueuePauseReason(key: string): string | null {
  return state.paused[key] || null;
}

export function pauseQueue(key: string, reason: string): void {
  if (!state.queues[key]?.length) return;
  state.paused[key] = reason;
  persist();
}

export function resumeQueue(key: string): void {
  if (state.paused[key]) {
    delete state.paused[key];
    persist();
  }
}

export function enqueueMessage(key: string, item: Omit<QueuedMessage, "id" | "createdAt">): QueuedMessage {
  const created: QueuedMessage = {
    ...item,
    id: `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: Date.now(),
  };
  if (!state.queues[key]) state.queues[key] = [];
  state.queues[key].push(created);
  // Adding a fresh message clears any stale error pause so user intent flows smoothly when idle/completed.
  if (state.paused[key]) delete state.paused[key];
  persist();
  return created;
}

export function shiftQueue(key: string): QueuedMessage | null {
  const list = state.queues[key];
  if (!list || !list.length) return null;
  const head = list.shift() || null;
  if (!list.length) {
    delete state.queues[key];
    delete state.paused[key];
  }
  persist();
  return head;
}

export function unshiftQueue(key: string, item: QueuedMessage): void {
  if (!state.queues[key]) state.queues[key] = [];
  state.queues[key].unshift(item);
  persist();
}

export function removeQueuedMessage(key: string, id: string): QueuedMessage | null {
  const list = state.queues[key];
  if (!list) return null;
  const idx = list.findIndex((m) => m.id === id);
  if (idx < 0) return null;
  const [removed] = list.splice(idx, 1);
  if (!list.length) {
    delete state.queues[key];
    delete state.paused[key];
  }
  persist();
  return removed;
}

export function clearQueue(key: string): void {
  delete state.queues[key];
  delete state.paused[key];
  persist();
}

export function getQueueSendMode(): QueueSendMode {
  return state.sendMode || "merge";
}

export function setQueueSendMode(mode: QueueSendMode): void {
  state.sendMode = mode === "serial" ? "serial" : "merge";
  persist();
}

export function composeMergedPrompt(items: QueuedMessage[], kind: "overseer" | "codex"): string {
  if (!items.length) return "";
  if (items.length === 1) return items[0].prompt;
  const header =
    kind === "overseer"
      ? `[用户在等待期间连续补充了以下 ${items.length} 条想法，请合并为同一轮整体意图统一理解；若后一条修正或细化了前一条，请以后一条为准。动手前先用 2–3 行简明还原核心目标、约束与默认假设；若存在必须由用户拍板的关键歧义请先指出，切勿臆造未提供的数据或结论]`
      : `[用户在等待期间连续补充了以下 ${items.length} 条指令，请整合为同一轮整体要求执行；若后一条修正了前一条，请以后一条为准。执行前先简述整合后的要点与边界，避免遗漏或前后冲突]`;
  const body = items.map((item, idx) => `${idx + 1}. ${item.prompt}`).join("\n");
  return `${header}\n\n${body}`;
}

export function mergeQueuedItems(items: QueuedMessage[], kind: "overseer" | "codex"): QueuedMessage {
  const merged: QueuedMessage = {
    id: items.length === 1 ? items[0].id : `batch-${Date.now().toString(36)}`,
    prompt: composeMergedPrompt(items, kind),
    createdAt: items[items.length - 1]?.createdAt || Date.now(),
  };
  for (const it of items) {
    if (it.mode) merged.mode = it.mode;
    if (it.model !== undefined) merged.model = it.model;
    if (it.sandbox) merged.sandbox = it.sandbox;
    if (it.reasoningEffort) merged.reasoningEffort = it.reasoningEffort;
  }
  return merged;
}

export function drainAllQueue(key: string): QueuedMessage[] {
  const list = state.queues[key];
  if (!list || !list.length) return [];
  const all = [...list];
  delete state.queues[key];
  delete state.paused[key];
  persist();
  return all;
}

export function unshiftQueueBatch(key: string, items: QueuedMessage[]): void {
  if (!items.length) return;
  if (!state.queues[key]) state.queues[key] = [];
  state.queues[key].unshift(...items);
  persist();
}

export function takeNextDispatchBatch(
  key: string,
  kind: "overseer" | "codex"
): { dispatched: QueuedMessage; originalItems: QueuedMessage[] } | null {
  if (getQueueSendMode() === "merge") {
    const all = drainAllQueue(key);
    if (!all.length) return null;
    return { dispatched: mergeQueuedItems(all, kind), originalItems: all };
  }
  const head = shiftQueue(key);
  if (!head) return null;
  return { dispatched: head, originalItems: [head] };
}

export function queueSignature(key: string): string {
  const list = state.queues[key] || [];
  const pause = state.paused[key] || "";
  return `${state.sendMode}|${pause}|${list.map((m) => `${m.id}:${m.prompt.length}`).join(",")}`;
}
