import type { TokenUsage } from "./types.js";

export interface BtwContext {
  key: string;
  target: "codex" | "overseer";
  title: string;
  workOrderId?: string;
  threadId?: string;
  overseerThreadId?: string;
  cwd?: string;
  supportsNativeFork?: boolean;
}

export interface BtwEntry {
  id: string;
  prompt: string;
  status: "running" | "completed" | "failed";
  answer?: string;
  error?: string;
  mode?: string;
  model?: string;
  tokenUsage?: TokenUsage;
  askedAt: string;
}

export interface BtwAskResponse {
  answer: string;
  mode?: string;
  model?: string;
  tokenUsage?: TokenUsage;
  askedAt?: string;
}

export interface BtwDrawerDeps {
  callServer: <T>(name: string, args: Record<string, unknown>) => Promise<T>;
  getActiveSessionId: () => string | undefined;
  getScope: () => "session" | "all";
  esc: (v: unknown) => string;
  fmtTokens: (n?: number) => string;
  renderMarkdown: (raw: string) => string;
  showToast: (msg: string, isError?: boolean) => void;
  onPromoteToNewThread: (ctx: BtwContext, entry: BtwEntry) => void;
}

const SLASH_BTW_RE = /^\/(?:btw|顺便)\s+([\s\S]+)$/i;

export function extractSlashBtw(rawPrompt: string): string | null {
  const m = SLASH_BTW_RE.exec(String(rawPrompt || "").trim());
  if (!m) return null;
  const q = (m[1] || "").trim();
  return q || null;
}

export function createBtwDrawerController(deps: BtwDrawerDeps) {
  const historyByKey = new Map<string, BtwEntry[]>();
  let drawerEl: HTMLElement | null = null;
  let openState = false;
  let currentCtx: BtwContext | null = null;
  let includeContext = true;
  let draftInput = "";
  let serial = 0;

  function ensureMounted(): HTMLElement {
    if (drawerEl && drawerEl.isConnected) return drawerEl;
    const el = document.createElement("aside");
    el.id = "bridge-btw-drawer";
    el.className = "btw-drawer hidden";
    el.setAttribute("aria-label", "/btw 临时侧栏");
    document.body.appendChild(el);
    drawerEl = el;
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && openState) {
        close();
      }
    });
    return el;
  }

  function modeBadge(ctx: BtwContext): string {
    if (ctx.target === "codex") {
      return ctx.threadId && ctx.supportsNativeFork !== false
        ? "Codex 原生 Fork · 复用缓存 · 不污染主线程"
        : "Codex 只读临时支线 · 不污染主线程";
    }
    return "Antigravity 只读速问 · 不污染主对话";
  }

  function render(): void {
    const el = ensureMounted();
    if (!openState || !currentCtx) {
      el.classList.add("hidden");
      return;
    }
    el.classList.remove("hidden");
    const ctx = currentCtx;
    const entries = historyByKey.get(ctx.key) || [];
    const busy = entries.some((e) => e.status === "running");

    const bodyHtml = entries.length
      ? entries
          .map((item) => {
            const metaParts = [
              item.mode === "codex-fork-ephemeral"
                ? "原生 Fork"
                : item.mode === "overseer-plan-ephemeral"
                  ? "主控只读"
                  : item.mode
                    ? "临时支线"
                    : "",
              item.model || "",
              item.tokenUsage ? `${deps.fmtTokens(item.tokenUsage.totalTokens)} tok` : "",
            ].filter(Boolean);
            return `
              <div class="btw-card" data-btw-entry="${deps.esc(item.id)}">
                <div class="btw-q">
                  <span class="btw-q-tag mono">/btw</span>
                  <span>${deps.esc(item.prompt)}</span>
                </div>
                ${
                  item.status === "running"
                    ? `<div class="btw-live">
                         <span class="st-think-dots" aria-hidden="true"><i></i><i></i><i></i></span>
                         <span class="st-shimmer-text">正在临时支线速答（不污染主对话）…</span>
                       </div>`
                    : item.status === "failed"
                      ? `<div class="btw-err">
                           <div>${deps.esc(item.error || "侧栏查询失败")}</div>
                           <button type="button" class="btw-mini-btn" data-btw-retry="${deps.esc(item.id)}">重试</button>
                         </div>`
                      : `<div class="btw-a st-prose">${deps.renderMarkdown(item.answer || "")}</div>
                         <div class="btw-card-foot">
                           <span class="mono truncate" style="color:var(--st-faint, var(--muted-foreground))">${deps.esc(metaParts.join(" · "))}</span>
                           <div class="row" style="gap:4px">
                             <button type="button" class="btw-mini-btn" data-btw-copy="${deps.esc(item.id)}">复制</button>
                             <button type="button" class="btw-mini-btn strong" data-btw-promote="${deps.esc(item.id)}">转为新对话</button>
                           </div>
                         </div>`
                }
              </div>
            `;
          })
          .join("")
      : `<div class="btw-empty">
           <div class="btw-empty-title">顺口一问，不打断主线</div>
           <div class="btw-empty-sub">在这里或主输入框打 <code>/btw 问题</code>，会在只读临时支线里直接回答，完全不写入主对话历史。</div>
         </div>`;

    const prevScroll = el.querySelector<HTMLElement>(".btw-body")?.scrollTop ?? -1;
    el.innerHTML = `
      <div class="btw-head">
        <div class="btw-head-left">
          <span class="btw-badge mono">/btw</span>
          <strong class="btw-title">临时侧栏速问</strong>
        </div>
        <div class="row" style="gap:4px">
          ${entries.length ? `<button type="button" id="btw-clear-btn" class="btw-head-btn" title="清空当前侧栏记录">清空</button>` : ""}
          <button type="button" id="btw-close-btn" class="btw-head-btn" title="关闭侧栏 (Esc)">×</button>
        </div>
      </div>
      <div class="btw-subbar">
        <div class="btw-sub-title truncate" title="${deps.esc(ctx.title)}">${deps.esc(ctx.title)}</div>
        <div class="btw-sub-mode">${deps.esc(modeBadge(ctx))}</div>
        ${
          ctx.target === "overseer"
            ? `<label class="btw-ctx-toggle"><input id="btw-inc-ctx" type="checkbox"${includeContext ? " checked" : ""} /> 带上主对话 2 行背景</label>`
            : ""
        }
      </div>
      <div class="btw-body" id="btw-body">${bodyHtml}</div>
      <div class="btw-composer">
        <textarea id="btw-input" class="btw-input" rows="2" placeholder="输入临时侧栏问题（Enter 发送，Shift+Enter 换行，Esc 关闭）…">${deps.esc(draftInput)}</textarea>
        <div class="btw-composer-bar">
          <span class="btw-hint">只读速答 · 不落盘</span>
          <button type="button" id="btw-send-btn" class="btw-send-btn"${busy ? " disabled" : ""}>${busy ? "速答中…" : "速问 ↵"}</button>
        </div>
      </div>
    `;

    const bodyEl = el.querySelector<HTMLElement>("#btw-body");
    if (bodyEl) {
      bodyEl.scrollTop = prevScroll < 0 || busy ? bodyEl.scrollHeight : prevScroll;
    }

    el.querySelector("#btw-close-btn")?.addEventListener("click", close);
    el.querySelector("#btw-clear-btn")?.addEventListener("click", () => {
      if (!currentCtx) return;
      historyByKey.delete(currentCtx.key);
      render();
    });
    el.querySelector("#btw-inc-ctx")?.addEventListener("change", (ev) => {
      includeContext = (ev.target as HTMLInputElement).checked;
    });

    const inp = el.querySelector<HTMLTextAreaElement>("#btw-input");
    if (inp) {
      inp.addEventListener("input", () => {
        draftInput = inp.value;
      });
      inp.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing && ev.keyCode !== 229) {
          ev.preventDefault();
          void sendQuestion(inp.value);
        }
      });
    }
    el.querySelector("#btw-send-btn")?.addEventListener("click", () => {
      void sendQuestion(inp?.value ?? draftInput);
    });

    el.querySelectorAll<HTMLElement>("[data-btw-retry]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.btwRetry;
        const hit = (historyByKey.get(ctx.key) || []).find((e) => e.id === id);
        if (hit) void sendQuestion(hit.prompt);
      });
    });
    el.querySelectorAll<HTMLElement>("[data-btw-copy]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.btwCopy;
        const hit = (historyByKey.get(ctx.key) || []).find((e) => e.id === id);
        if (!hit?.answer) return;
        try {
          await navigator.clipboard.writeText(hit.answer);
          deps.showToast("已复制侧栏回复");
        } catch {
          deps.showToast("复制失败，请手动选中复制", true);
        }
      });
    });
    el.querySelectorAll<HTMLElement>("[data-btw-promote]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.btwPromote;
        const hit = (historyByKey.get(ctx.key) || []).find((e) => e.id === id);
        if (!hit) return;
        close();
        deps.onPromoteToNewThread(ctx, hit);
      });
    });
  }

  async function sendQuestion(rawText: string): Promise<void> {
    if (!currentCtx) return;
    const prompt = String(rawText || "").trim();
    if (!prompt) return;
    const ctx = currentCtx;
    const list = historyByKey.get(ctx.key) || [];
    if (list.some((e) => e.status === "running")) return;

    draftInput = "";
    const entry: BtwEntry = {
      id: `btw-${++serial}`,
      prompt,
      status: "running",
      askedAt: new Date().toISOString(),
    };
    list.push(entry);
    historyByKey.set(ctx.key, list.slice(-20));
    render();

    try {
      const res = await deps.callServer<BtwAskResponse>("app_btw_ask", {
        session_id: deps.getActiveSessionId(),
        scope: deps.getScope(),
        target: ctx.target,
        prompt,
        ...(ctx.workOrderId ? { work_order_id: ctx.workOrderId } : {}),
        ...(ctx.threadId ? { thread_id: ctx.threadId } : {}),
        ...(ctx.overseerThreadId ? { overseer_thread_id: ctx.overseerThreadId } : {}),
        ...(ctx.cwd ? { cwd: ctx.cwd } : {}),
        include_context: includeContext,
      });
      entry.status = "completed";
      entry.answer = res.answer;
      entry.mode = res.mode;
      entry.model = res.model;
      entry.tokenUsage = res.tokenUsage;
      if (res.askedAt) entry.askedAt = res.askedAt;
    } catch (err) {
      entry.status = "failed";
      entry.error = String(err);
    }
    render();
  }

  function open(ctx: BtwContext, initialQuestion?: string, autoSend = false): void {
    currentCtx = { ...ctx };
    openState = true;
    if (initialQuestion && !autoSend) {
      draftInput = initialQuestion;
    }
    render();
    if (initialQuestion && autoSend) {
      void sendQuestion(initialQuestion);
    } else {
      window.setTimeout(() => {
        drawerEl?.querySelector<HTMLTextAreaElement>("#btw-input")?.focus();
      }, 20);
    }
  }

  function close(): void {
    openState = false;
    render();
  }

  function toggle(ctx: BtwContext): void {
    if (openState && currentCtx?.key === ctx.key) {
      close();
    } else {
      open(ctx);
    }
  }

  function isOpen(): boolean {
    return openState;
  }

  return { open, close, toggle, isOpen, sendQuestion };
}
