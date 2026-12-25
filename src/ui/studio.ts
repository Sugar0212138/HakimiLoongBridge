import { geminiWorkspaceStart, geminiWorkspaceEnd } from "./gemini-layout.js";
import { renderChangeOrder } from "./harness.js";
import { openHelp } from "./help.js";
import { readAgySelection, saveAgySelection } from "./agy-selection.js";
import { geminiMentionButtonHtml } from "./gemini-turn.mjs";
import type {
  ActiveController,
  DesktopWindowState,
  JobDetail,
  JobTurn,
  LocalSessionDetail,
  LocalSessionSummary,
  OverseerMode,
  OverseerThread,
  SandboxLevel,
  Snapshot,
  TokenUsage,
  WorkOrder,
} from "./types.js";
import {
  cacheLocalOverseerPrefs,
  getCodexEfforts,
  getCodexModels,
  getOverseerModels,
  getSavedOverseerModel,
  groupOverseerModels,
  handleOverseerFamilyChange,
  syncOverseerFamilySelects,
  renderEffortOptionsHtml,
  renderModelOptionsHtml,
  resolveOverseerSelection,
} from "./model-presets.js";
import {
  clearQueue,
  enqueueMessage,
  getQueue,
  getQueuePauseReason,
  getQueueSendMode,
  queueKeyForOrder,
  queueKeyForOverseer,
  queueSignature,
  removeQueuedMessage,
  setQueueSendMode,
  type QueuedMessage,
} from "./message-queue.js";
import {
  clearGoal,
  extractSlashGoal,
  getGoal,
  goalKeyForOrder,
  goalKeyForOverseer,
  goalSignature,
  isGoalEnabled,
  saveGoal,
  toggleGoalEnabled,
  wrapPromptWithGoal,
} from "./goal-store.js";
import { openDeleteOverseerModal, openDeleteWorkOrderModal } from "./delete-order-modal.js";
import { removalButton } from "./conversation-removal.js";
import {
  assignSharedThreadOwner,
  bindSharedThreadBanner,
  findOrdersUsingThread,
  getSharedThreadForOrder,
  openSharedThreadChooserModal,
  renderSharedThreadBannerHtml,
  renderSharedThreadSidebarBadgeHtml,
  setLocalThreadOwner,
  sharedThreadSignature,
} from "./shared-thread.js";
import { mountOrUpdateTurnRail, type TurnOutlineItem } from "./turn-rail.js";
import {
  cancelResetRetry,
  dismissQuotaWarning,
  renderQuotaBannerHtml,
  scheduledRetrySignature,
  scheduleResetRetry,
} from "./quota-guard.js";
import {
  buildCarryNewPrompt,
  dismissThreadAdvice,
  evaluateThreadSwitchAdvice,
  getThreadAdviceBadge,
  isThreadAdviceExpanded,
  renderThreadAdviceHtml,
  setThreadAdviceExpanded,
  stripThreadSuggestionMarker,
  type SiblingThreadCandidate,
} from "./thread-advisor.js";
import { bindGoalPlanner } from "./goal-planner.js";
import { extractSlashBtw, type BtwContext } from "./btw-drawer.js";
import {
  attachSlashMenu,
  extractSlashSteer,
  fillSlashCommandText,
  type SlashCommandItem,
} from "./slash-menu.js";
import { diagnoseQuota } from "./quota-guard.js";
import {
  executeLinkedHandoff,
  extractSwitchIntent,
  filterUnmountedAgyConversations,
  handoffLinksSignature,
  renderHandoffLinksBarHtml,
  renderInlineHandoffCardHtml,
  type HandoffDraftState,
} from "./handoff-card.js";

export interface StudioHostBridge {
  getSnapshot: () => Snapshot | null;
  getDesktopState: () => DesktopWindowState | null;
  isDesktop: () => boolean;
  getSelectedOverseerId: () => string | null;
  setSelectedOverseerId: (id: string | null) => void;
  getSelectedOrderId: () => string | null;
  setSelectedOrderId: (id: string | null) => void;
  getSelectedJobId: () => string | null;
  setSelectedJobId: (id: string | null) => void;
  getActiveSessionId: () => string | undefined;
  getScope: () => "session" | "all";
  callServer: <T>(name: string, args?: Record<string, unknown>) => Promise<T>;
  applySnapshot: (snap: Snapshot, silent?: boolean) => void;
  refreshSnapshot: (silent?: boolean, opts?: { refreshQuota?: boolean }) => Promise<void>;
  openTerminal: (params: { job_id?: string; thread_id?: string; new_session?: boolean; cwd?: string; sandbox?: SandboxLevel; mode?: "watch-then-tui" | "log-only" | "tui-only" }) => Promise<void>;
  exportWorkOrder: (id: string) => Promise<void>;
  pickDirectory: (cur?: string) => Promise<{ canceled: boolean; path: string | null }>;
  toggleTheme: () => void;
  switchFrontend: () => void;
  togglePin: () => Promise<void>;
  collapsePill: () => Promise<void>;
  hideToTray: () => Promise<void>;
  quitApp: () => Promise<void>;
  showToast: (msg: string, isError?: boolean) => void;
  // Formatting & shared helpers from app.ts
  esc: (v: unknown) => string;
  fmtRelTime: (iso?: string) => string;
  fmtDurationMs: (ms: number) => string;
  fmtTokens: (n?: number) => string;
  fmtCacheRate: (u?: { inputTokens?: number; cachedInputTokens?: number }) => string;
  fmtUsageTooltip: (u?: TokenUsage) => string;
  renderMarkdown: (raw: string) => string;
  renderDiffHtml: (diffText: string) => string;
  renderTraceTimelineHtml: (job: JobDetail) => string;
  stripCritiqueSection: (raw: string) => string;
  extractCritiqueHighlights: (raw: string) => string[];
  extractLeadSentence: (raw: string, max?: number) => string;
  splitMarkdownSections: (raw: string) => { lead: string; sections: Array<{ title: string; tldr: string; body: string }> };
  buildWorkOrderTurns: (wo: WorkOrder, linkedJob: JobDetail | null, fallbackTok?: TokenUsage) => JobTurn[];
  getPairedWorkOrderUsage: (wo: WorkOrder, linkedJob?: { status?: string; tokenUsage?: TokenUsage } | null, linkedSummary?: { status?: string; tokenUsage?: TokenUsage } | null) => TokenUsage | undefined;
  getThreadLease: (threadId?: string) => { kind: string; ownerPid: number; jobId?: string; label?: string } | undefined;
  formatLeaseTag: (lease: { kind: string; ownerPid: number }) => string;
  collectRecentDirectories: (snap: Snapshot | null) => string[];
  steerQueue: (qKey: string, opts: { itemId?: string; mergeAll?: boolean; draft?: Omit<QueuedMessage, "id" | "createdAt"> }) => Promise<void>;
  resumeQueueAndDrain: (qKey: string) => Promise<void>;
  resumeGoalNow: (gKey: string) => Promise<void>;
  openBtwDrawer: (btwCtx: BtwContext, initialQuestion?: string, autoSend?: boolean) => void;
  toggleBtwDrawer: (btwCtx: BtwContext) => void;
  compactWorkOrder: (workOrderId: string) => Promise<void>;
  openGeminiWeb: () => Promise<void>;
  copyGeminiTaskPrompt: (rawTask: string, projectId?: string) => Promise<boolean>;
  geminiCanSend: () => boolean;
  geminiConversationCount: () => number;
  chooseGemini: (url: string) => Promise<void>;
  sendGeminiWeb: (rawTask: string, projectId?: string) => Promise<void>;
  switchActiveController: (next: ActiveController) => Promise<Snapshot | null>;
}

type StudioNav = "overseer" | "orders" | "history";
type OrderSubtab = "chat" | "diff" | "trace" | "spec";
type NewTarget = "overseer" | "codex";

const ICO = {
  plus: `<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M12 5v14"/><path d="M5 12h14"/></svg>`,
  chat: `<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`,
  orders: `<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>`,
  history: `<svg class="ico ico-sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 15"/></svg>`,
  folder: `<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/></svg>`,
  send: `<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>`,
  spinner: `<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>`,
  stop: `<svg class="ico ico-sm" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/></svg>`,
  refresh: `<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>`,
  pin: `<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>`,
  pill: `<svg class="ico ico-sm" viewBox="0 0 24 24"><rect width="18" height="8" x="3" y="8" rx="4"/><circle cx="8" cy="12" r="1.2" fill="currentColor" stroke="none"/></svg>`,
  tray: `<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M5 12h14"/></svg>`,
  close: `<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`,
  sun: `<svg class="ico ico-sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>`,
  globe: `<svg class="ico ico-sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M2 12h20"/><path d="M12 3a14 14 0 0 1 0 18"/><path d="M12 3a14 14 0 0 0 0 18"/></svg>`,
  branch: `<svg class="ico ico-sm" viewBox="0 0 24 24"><circle cx="6" cy="6" r="3"/><circle cx="18" cy="18" r="3"/><path d="M6 9v6a6 6 0 0 0 6 6h3"/></svg>`,
  target: `<svg class="ico ico-sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/></svg>`,
};

interface FolderBucket<T> {
  key: string;
  path: string;
  name: string;
  latestMs: number;
  items: T[];
}

function normFolder(cwd?: string): string {
  const clean = (cwd || "").trim().replace(/[\\/]+$/, "");
  return clean ? clean.replaceAll("/", "\\").toLowerCase() : "__unknown__";
}

function baseFolder(cwd?: string): string {
  const clean = (cwd || "").trim().replace(/[\\/]+$/, "");
  if (!clean) return "未记录目录";
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || clean;
}

function bucketByFolder<T>(items: T[], getCwd: (x: T) => string | undefined, getTs: (x: T) => string | undefined): FolderBucket<T>[] {
  const map = new Map<string, FolderBucket<T>>();
  for (const item of items) {
    const raw = (getCwd(item) || "").trim();
    const key = normFolder(raw);
    const ms = getTs(item) ? Date.parse(getTs(item)!) || 0 : 0;
    let b = map.get(key);
    if (!b) {
      b = { key, path: raw || "未记录目录", name: baseFolder(raw), latestMs: ms, items: [] };
      map.set(key, b);
    }
    b.items.push(item);
    if (ms > b.latestMs) b.latestMs = ms;
  }
  return [...map.values()].sort((a, b) => {
    if (a.key === "__unknown__" && b.key !== "__unknown__") return 1;
    if (b.key === "__unknown__" && a.key !== "__unknown__") return -1;
    return b.latestMs - a.latestMs;
  });
}

function dotTone(status: string): string {
  if (status === "running" || status === "dispatched" || status === "rework") return "running";
  if (status === "completed" || status === "approved" || status === "ok") return "ok";
  if (status === "draft" || status === "aborted" || status === "reviewing") return "warn";
  return "err";
}

function woStatusShort(status: string): string {
  const map: Record<string, string> = {
    draft: "待审",
    dispatched: "运行中",
    reviewing: "待验收",
    rework: "返工中",
    approved: "已验收",
    cancelled: "已取消",
  };
  return map[status] || status;
}

export function createStudioFrontend(root: HTMLElement, ctx: StudioHostBridge) {
  let nav: StudioNav = "overseer";
  const agyChoice = readAgySelection("studio");
  if (agyChoice.threadId) ctx.setSelectedOverseerId(agyChoice.threadId);
  let creatingNew = !!agyChoice.creating;
  let orderSubtab: OrderSubtab = "chat";
  let newTarget: NewTarget = "overseer";
  let newCwd = "";
  let newOvMode: OverseerMode = "auto";
  let newOvModel: string | null = null;
  let newCodexPolicy: "read-only" | "write-worktree" | "write-inplace" = "read-only";
  let newCodexModel: string | null = null;
  let newCodexEffort: string | null = null;
  let newCodexTargetOv = "__none__";
  let switchingController = false;
  let newResumeThread: LocalSessionSummary | null = null;
  let newResumeAgyConv: { id: string; title: string } | null = agyChoice.resume || null;
  let newGoalOn = false;
  let newGoalText = "";
  let openPopover: "folder" | "resume" | "ov-resume" | "proxy" | "token" | "codex" | "overseer" | null = null;
  let busySending = false;

  let tokenPopPinned = false;
  let tokenHoverTimer: number | null = null;

  let historyItems: LocalSessionSummary[] = [];
  let historyQuery = "";
  let localAgyQuery = "";
  let localAgyShowAll = false;
  let historySelectedId: string | null = null;
  let historyDetail: LocalSessionDetail | null = null;
  let historyLoaded = false;

  const FOLDER_STATE_STORAGE_KEY = "bridge-studio-folders-v1";
  const folderState = new Map<string, boolean>();
  try {
    const rawFs = localStorage.getItem(FOLDER_STATE_STORAGE_KEY);
    if (rawFs) {
      const parsed = JSON.parse(rawFs);
      if (parsed && typeof parsed === "object") {
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === "boolean") folderState.set(k, v);
        }
      }
    }
  } catch {
    // ignore storage errors
  }
  const persistFolderState = () => {
    try {
      const obj: Record<string, boolean> = {};
      for (const [k, v] of folderState.entries()) obj[k] = v;
      localStorage.setItem(FOLDER_STATE_STORAGE_KEY, JSON.stringify(obj));
    } catch {
      // ignore storage errors
    }
  };
  let lastRailListSig = "";
  const draftTexts = new Map<string, string>();
  const ovModeMap = new Map<string, OverseerMode>();
  const ovModelMap = new Map<string, string>();
  const replySandboxMap = new Map<string, SandboxLevel>();
  const replyModelMap = new Map<string, string>();
  const replyEffortMap = new Map<string, string>();
  let lastNewCatalogKey = "";
  let mountedStageKey = "";
  let lastStageContentKey = "";

  async function persistSettingsQuietly(patch: Record<string, unknown>, toastMsg?: string): Promise<void> {
    try {
      const next = await ctx.callServer<Snapshot>("app_update_settings", {
        session_id: ctx.getActiveSessionId(),
        scope: ctx.getScope(),
        selected_job_id: ctx.getSelectedJobId() || undefined,
        ...patch,
      });
      ctx.applySnapshot(next, true);
      if (toastMsg) ctx.showToast(toastMsg);
    } catch (err) {
      ctx.showToast(String(err), true);
    }
  }

  function renderGoalDockHtml(enabled: boolean, goalText: string, inputId: string, closeAttr: string): string {
    if (!enabled) return "";
    return `
      <div class="st-goal-dock">
        <span class="st-goal-dock-tag">/goal</span>
        <input id="${ctx.esc(inputId)}" type="text" class="st-goal-dock-input" value="${ctx.esc(goalText)}" placeholder="可选：补充固定目标；留空则自动汇总你说的话以 /goal 派给 Codex" />
        <button type="button" class="st-q-btn danger" ${closeAttr} title="关闭 Goal 模式">×</button>
      </div>
    `;
  }

  function formatOverseerCfgChip(snap: Snapshot, modelId: string, mode: OverseerMode): string {
    const families = groupOverseerModels(snap, modelId);
    const sel = resolveOverseerSelection(families, modelId);
    const modelPart = sel.family
      ? sel.tier && sel.tier !== "默认"
        ? `${sel.family} · ${sel.tier}`
        : sel.family
      : "默认模型";
    return mode === "auto" ? `主控 · ${modelPart}` : `主控 · ${modelPart} · ${mode}`;
  }

  function bindOverseerConfigPopover(opts: {
    triggerBtn: HTMLElement | null;
    popEl: HTMLElement | null;
    closeOthers: () => void;
    getModel: () => string;
    getMode: () => OverseerMode;
    onChangeModel: (modelId: string, label: string) => void;
    onChangeMode: (mode: OverseerMode) => void;
  }): void {
    const { triggerBtn, popEl, closeOthers } = opts;
    if (!triggerBtn || !popEl) return;
    triggerBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = openPopover !== "overseer";
      closeOthers();
      openPopover = willOpen ? "overseer" : null;
      if (!willOpen) return;
      const latest = ctx.getSnapshot();
      if (!latest) return;
      const curModel = opts.getModel();
      const curMode = opts.getMode();
      popEl.classList.remove("hidden");
      popEl.innerHTML = `
        <div class="st-pop-head">
          <span>Antigravity 主控配置</span>
          <button type="button" class="st-text-action" data-refresh-agy-models>刷新模型</button>
        </div>
        <div class="st-pop-grid">
          <div class="st-pop-field">
            <label class="st-pop-label" for="st-pop-ov-family">主控模型</label>
            <select id="st-pop-ov-family" data-agy-tiers="st-pop-ov-tier" class="st-pop-select"></select>
          </div>
          <div class="st-pop-field">
            <label class="st-pop-label" for="st-pop-ov-tier">推理强度 / 档位</label>
            <select id="st-pop-ov-tier" class="st-pop-select"></select>
          </div>
          <div class="st-pop-field">
            <label class="st-pop-label" for="st-pop-ov-mode">主控执行权限</label>
            <select id="st-pop-ov-mode" class="st-pop-select">
              <option value="auto"${curMode === "auto" ? " selected" : ""}>auto（完整主控编排）</option>
              <option value="accept-edits"${curMode === "accept-edits" ? " selected" : ""}>accept-edits（自动确认编辑）</option>
              <option value="plan"${curMode === "plan" ? " selected" : ""}>plan（仅只读规划）</option>
            </select>
          </div>
        </div>
      `;
      const famSel = popEl.querySelector("#st-pop-ov-family") as HTMLSelectElement;
      const tierSel = popEl.querySelector("#st-pop-ov-tier") as HTMLSelectElement;
      const modeSel = popEl.querySelector("#st-pop-ov-mode") as HTMLSelectElement;

      syncOverseerFamilySelects(latest, famSel, tierSel, curModel, "主控默认模型");
      const changeModel = () => {
        const id = tierSel.value;
        const label = `${famSel.value} · ${tierSel.options[tierSel.selectedIndex]?.textContent || ""}`.trim();
        opts.onChangeModel(id, id ? label : "默认模型");
      };
      famSel.addEventListener("change", () => {
        handleOverseerFamilyChange(ctx.getSnapshot(), famSel, tierSel);
        changeModel();
      });
      tierSel.addEventListener("change", changeModel);

      modeSel.addEventListener("change", () => {
        opts.onChangeMode(modeSel.value as OverseerMode);
      });
    });
  }

  function formatCodexCfgChip(snap: Snapshot): string {
    const models = getCodexModels(snap, snap.settings.model);
    const m = snap.settings.model
      ? models.find((x) => x.id === snap.settings.model)?.displayName || snap.settings.model
      : "默认模型";
    const eff = snap.settings.reasoningEffort || "high";
    return `Codex · ${m} · ${eff}`;
  }

  function bindCodexConfigPopover(
    triggerBtn: HTMLElement | null,
    popEl: HTMLElement | null,
    closeOthers: () => void
  ): void {
    if (!triggerBtn || !popEl) return;
    triggerBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = openPopover !== "codex";
      closeOthers();
      openPopover = willOpen ? "codex" : null;
      if (!willOpen) return;
      const latest = ctx.getSnapshot();
      if (!latest) return;
      const curModel = latest.settings.model || "";
      const curEffort = latest.settings.reasoningEffort || "high";
      const curSandbox = latest.settings.sandbox || "read-only";
      const cxModels = getCodexModels(latest, curModel);
      const cxEfforts = getCodexEfforts(latest, curModel, curEffort);
      popEl.classList.remove("hidden");
      popEl.innerHTML = `
        <div class="st-pop-head">
          <span>Codex 被控端配置</span>
          <span style="font-size:11px; font-weight:400; color:var(--st-faint)">主控派发时生效</span>
        </div>
        <div class="st-pop-grid">
          <div class="st-pop-field">
            <label class="st-pop-label" for="st-pop-cx-model">Codex 模型</label>
            <select id="st-pop-cx-model" class="st-pop-select">
              ${renderModelOptionsHtml(cxModels, curModel, "Codex 默认模型", ctx.esc)}
            </select>
          </div>
          <div class="st-pop-field">
            <label class="st-pop-label" for="st-pop-cx-effort">推理强度</label>
            <select id="st-pop-cx-effort" class="st-pop-select">
              ${cxEfforts.map((ef) => `<option value="${ctx.esc(ef)}"${ef === curEffort ? " selected" : ""}>${ctx.esc(ef)}</option>`).join("")}
            </select>
          </div>
          <div class="st-pop-field">
            <label class="st-pop-label" for="st-pop-cx-sb">沙箱权限上限</label>
            <select id="st-pop-cx-sb" class="st-pop-select">
              <option value="read-only"${curSandbox === "read-only" ? " selected" : ""}>read-only（只读）</option>
              <option value="workspace-write"${curSandbox === "workspace-write" ? " selected" : ""}>workspace-write（工作区可写）</option>
              <option value="danger-full-access"${curSandbox === "danger-full-access" ? " selected" : ""}>danger-full-access（完全访问）</option>
            </select>
          </div>
        </div>
      `;
      const modelSel = popEl.querySelector("#st-pop-cx-model") as HTMLSelectElement;
      const effortSel = popEl.querySelector("#st-pop-cx-effort") as HTMLSelectElement;
      const sbSel = popEl.querySelector("#st-pop-cx-sb") as HTMLSelectElement;

      modelSel.addEventListener("change", () => {
        const s = ctx.getSnapshot() || latest;
        const m = modelSel.value;
        const effList = getCodexEfforts(s, m, effortSel.value);
        const nextEff = effList.includes(effortSel.value) ? effortSel.value : effList.includes("high") ? "high" : effList[0] || "high";
        effortSel.innerHTML = effList.map((ef) => `<option value="${ctx.esc(ef)}"${ef === nextEff ? " selected" : ""}>${ctx.esc(ef)}</option>`).join("");
        newCodexModel = m;
        newCodexEffort = nextEff;
        const label = m ? (getCodexModels(s, m).find((x) => x.id === m)?.displayName || m) : "默认模型";
        void persistSettingsQuietly({ model: m, reasoningEffort: nextEff }, `Codex 被控端已设为 ${label} · ${nextEff}`);
      });
      effortSel.addEventListener("change", () => {
        const ef = effortSel.value;
        newCodexEffort = ef;
        void persistSettingsQuietly({ reasoningEffort: ef }, `Codex 推理强度已设为 ${ef}`);
      });
      sbSel.addEventListener("change", () => {
        const sb = sbSel.value as SandboxLevel;
        void persistSettingsQuietly({ sandbox: sb }, `Codex 沙箱上限已设为 ${sb}`);
      });
    });
  }

  function isFolderOpen(scope: string, key: string, idx: number, defaultOpen = false, forceSearchOpen = false): boolean {
    if (forceSearchOpen) return true;
    const k = `${scope}::${key}`;
    if (folderState.has(k)) return Boolean(folderState.get(k));
    return defaultOpen || idx < 3;
  }

  function bindFolders(el: HTMLElement, scope: string): void {
    el.querySelectorAll<HTMLElement>(".st-folder[data-fk]").forEach((folder) => {
      const fk = folder.dataset.fk;
      if (!fk) return;
      const head = folder.querySelector<HTMLElement>(".st-folder-head");
      if (folder.tagName === "DETAILS") {
        folder.addEventListener("toggle", () => {
          folderState.set(`${scope}::${fk}`, (folder as HTMLDetailsElement).open);
          persistFolderState();
        });
      } else {
        head?.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const next = folder.dataset.open !== "true";
          folder.dataset.open = next ? "true" : "false";
          head.setAttribute("aria-expanded", next ? "true" : "false");
          folderState.set(`${scope}::${fk}`, next);
          persistFolderState();
        });
      }
    });
  }

  function ensureShellMounted(): void {
    if (root.querySelector(".st-rail")) return;
    root.innerHTML = `
      <aside class="st-rail">
        <div class="st-rail-head">
          <div class="st-brand">
            <span id="st-engine-dot" class="st-dot"></span>
            <span>Bridge</span>
          </div>
          <button id="st-btn-new" class="st-new-btn" type="button" title="新建主控或 Codex 对话">${ICO.plus}<span>新建</span></button>
        </div>
        <nav class="st-nav" aria-label="Studio Navigation">
          <button type="button" class="st-nav-item" data-project-center-open>
            <span class="st-nav-left"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 4h7v6H3zM14 4h7v6h-7zM3 14h7v6H3zM14 14h7v6h-7z"/></svg><span>项目中心</span></span>
          </button>
          <button class="st-nav-item" data-st-nav="overseer" type="button">
            <span class="st-nav-left">${ICO.chat}<span>主控</span></span>
            <span id="st-cnt-ov" class="st-nav-meta"></span>
          </button>
          <button class="st-nav-item" data-st-nav="orders" type="button">
            <span class="st-nav-left">${ICO.orders}<span>工单</span></span>
            <span id="st-cnt-wo" class="st-nav-meta"></span>
          </button>
          <button class="st-nav-item" type="button" data-collaboration-open>
            <span class="st-nav-left"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16m6-16v16M6 8v6m6-6v3m6-3v8"/></svg><span>协作看板</span></span>
          </button>
          <button class="st-nav-item" data-st-nav="history" type="button">
            <span class="st-nav-left">${ICO.history}<span>历史</span></span>
            <span id="st-cnt-hist" class="st-nav-meta"></span>
          </button>
        </nav>
        <div class="st-rail-divider"></div>
        <div id="st-rail-search-wrap" class="st-rail-search hidden">
          <input id="st-rail-search" class="st-search-input" placeholder="搜索本地会话…" />
        </div>
        <div id="st-rail-list" class="st-rail-list"></div>
        <div class="row" style="padding-right:10px;justify-content:space-between">
          <button type="button" class="st-foot-btn bridge-resource-entry" data-bridge-resources>资源与性能</button>
          <button id="st-help" type="button" class="st-foot-btn" title="帮助中心 (F1)" aria-keyshortcuts="F1">帮助 F1</button>
        </div>
        <div class="st-rail-foot">
          <div id="st-token-pop" class="st-popover st-popover-foot hidden"></div>
          <button id="st-foot-tok" class="st-foot-btn mono" type="button" title="Token 消耗明细">0 tok</button>
          <div class="row" style="gap:2px">
            <button id="st-foot-classic" class="st-foot-btn mono" type="button" title="切换到完整监控版 (F2)">完整版 F2</button>
            <button id="st-foot-theme" class="st-icon-btn" type="button" title="切换浅色 / 深色">${ICO.sun}</button>
          </div>
        </div>
      </aside>
      <section class="st-stage">
        <header id="st-stage-head" class="st-stage-head">
          <div id="st-stage-left" class="st-stage-left"></div>
          <div class="st-win-actions">
            <div id="st-head-ctrl" class="st-ctrl-switch" role="group" aria-label="切换当前主控" title="服务端确认的当前主控（切换后立即生效，仅选中主控可派新 Codex 任务）">
              <button type="button" class="st-ctrl-btn" data-st-switch-ctrl="agy">主控: AGY</button>
              <button type="button" class="st-ctrl-btn" data-st-switch-ctrl="gemini">Gemini 网页</button>
            </div>
            <bridge-gemini-notice hidden></bridge-gemini-notice>
            <div class="st-head-quota-wrap">
              <button id="st-head-quota" class="st-head-quota-btn" type="button" title="鼠标划过或点击查看额度与用量">额度</button>
              <div id="st-head-quota-pop" class="st-popover st-popover-top hidden"></div>
            </div>
            <button id="st-win-refresh" class="st-icon-btn" type="button" title="刷新">${ICO.refresh}</button>
            <button id="st-win-pin" class="st-icon-btn desktop-only-btn" type="button" title="置顶">${ICO.pin}</button>
            <button id="st-win-pill" class="st-icon-btn desktop-only-btn" type="button" title="折叠悬浮条">${ICO.pill}</button>
            <button id="st-win-tray" class="st-icon-btn desktop-only-btn" type="button" title="最小化到托盘">${ICO.tray}</button>
            <button id="st-win-close" class="st-icon-btn close desktop-only-btn" type="button" title="关闭退出">${ICO.close}</button>
          </div>
        </header>
        <div id="st-stage-main" style="flex:1 1 auto; min-height:0; display:flex; flex-direction:column;"></div>
      </section>
    `;

    root.querySelectorAll<HTMLButtonElement>("[data-st-nav]").forEach((btn) => {
      btn.addEventListener("click", () => {
        nav = btn.dataset.stNav as StudioNav;
        if (nav !== "overseer") creatingNew = false;
        openPopover = null;
        mountedStageKey = "";
        lastStageContentKey = "";
        if (nav === "history" && !historyLoaded) void loadHistory();
        const snap = ctx.getSnapshot();
        if (snap) render(snap, false);
      });
    });

    root.querySelector("#st-btn-new")?.addEventListener("click", () => {
      nav = "overseer";
      if (ctx.getSnapshot()?.settings.activeController === "gemini") {
        newTarget = "overseer";
        void ctx.chooseGemini("new");
      } else {
        creatingNew = true;
        newResumeAgyConv = null;
      }
      openPopover = null;
      mountedStageKey = "";
      lastStageContentKey = "";
      const snap = ctx.getSnapshot();
      if (snap) render(snap, false);
    });

    root.querySelector("#st-rail-search")?.addEventListener("input", (e) => {
      historyQuery = (e.target as HTMLInputElement).value.trim();
      const snap = ctx.getSnapshot();
      if (snap) renderRail(snap);
    });

    const tokBtn = root.querySelector("#st-foot-tok") as HTMLElement | null;
    const tokPop = root.querySelector("#st-token-pop") as HTMLElement | null;
    const headQuotaBtn = root.querySelector("#st-head-quota") as HTMLElement | null;
    const headQuotaPop = root.querySelector("#st-head-quota-pop") as HTMLElement | null;
    let activeQuotaAnchor: "foot" | "head" = "foot";
    const cancelTokHide = () => {
      if (tokenHoverTimer !== null) {
        window.clearTimeout(tokenHoverTimer);
        tokenHoverTimer = null;
      }
    };
    const scheduleTokHide = () => {
      if (tokenPopPinned) return;
      cancelTokHide();
      tokenHoverTimer = window.setTimeout(() => {
        tokenHoverTimer = null;
        if (!tokenPopPinned && openPopover === "token") {
          openPopover = null;
          tokPop?.classList.add("hidden");
          headQuotaPop?.classList.add("hidden");
        }
      }, 220);
    };
    const bindQuotaTrigger = (btn: HTMLElement | null, pop: HTMLElement | null, anchor: "foot" | "head") => {
      btn?.addEventListener("mouseenter", () => {
        cancelTokHide();
        activeQuotaAnchor = anchor;
        openPopover = "token";
        (anchor === "head" ? tokPop : headQuotaPop)?.classList.add("hidden");
        const snap = ctx.getSnapshot();
        if (snap) renderTokenPopover(snap, anchor);
      });
      btn?.addEventListener("mouseleave", scheduleTokHide);
      pop?.addEventListener("mouseenter", cancelTokHide);
      pop?.addEventListener("mouseleave", scheduleTokHide);
      btn?.addEventListener("click", (e) => {
        e.stopPropagation();
        cancelTokHide();
        if (openPopover === "token" && tokenPopPinned && activeQuotaAnchor === anchor) {
          tokenPopPinned = false;
          openPopover = null;
        } else {
          activeQuotaAnchor = anchor;
          tokenPopPinned = true;
          openPopover = "token";
          (anchor === "head" ? tokPop : headQuotaPop)?.classList.add("hidden");
        }
        const snap = ctx.getSnapshot();
        if (snap) renderTokenPopover(snap, activeQuotaAnchor);
      });
    };
    bindQuotaTrigger(tokBtn, tokPop, "foot");
    bindQuotaTrigger(headQuotaBtn, headQuotaPop, "head");

    root.querySelectorAll<HTMLButtonElement>("[data-st-switch-ctrl]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (switchingController) return;
        const next = btn.dataset.stSwitchCtrl as ActiveController | undefined;
        const cur = ctx.getSnapshot()?.settings?.activeController || "agy";
        if (!next || next === cur) return;
        switchingController = true;
        root.querySelectorAll<HTMLButtonElement>("[data-st-switch-ctrl]").forEach((b) => { b.disabled = true; });
        try {
          const updated = await ctx.switchActiveController(next);
          if (updated) {
            if (next === "gemini" && nav === "overseer") newTarget = "overseer";
            mountedStageKey = "";
            lastStageContentKey = "";
            render(updated, false);
          }
        } finally {
          switchingController = false;
          root.querySelectorAll<HTMLButtonElement>("[data-st-switch-ctrl]").forEach((b) => { b.disabled = false; });
        }
      });
    });

    root.querySelector("#st-foot-classic")?.addEventListener("click", () => ctx.switchFrontend());
    root.querySelector("#st-help")?.addEventListener("click", openHelp);
    root.querySelector("#st-foot-theme")?.addEventListener("click", () => ctx.toggleTheme());
    root.querySelector("#st-win-refresh")?.addEventListener("click", (e) => {
      if ((e as MouseEvent).shiftKey) {
        window.location.reload();
        return;
      }
      const btn = e.currentTarget as HTMLElement;
      btn.classList.remove("is-spinning");
      void btn.offsetWidth;
      btn.classList.add("is-spinning");
      window.setTimeout(() => btn.classList.remove("is-spinning"), 560);
      void ctx.refreshSnapshot(false);
    });
    root.querySelector("#st-win-pin")?.addEventListener("click", () => void ctx.togglePin());
    root.querySelector("#st-win-pill")?.addEventListener("click", () => void ctx.collapsePill());
    root.querySelector("#st-win-tray")?.addEventListener("click", () => void ctx.hideToTray());
    root.querySelector("#st-win-close")?.addEventListener("click", () => void ctx.quitApp());

    document.addEventListener("click", (e) => {
      if (!openPopover) return;
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(".st-popover") ||
        target?.closest("[data-st-pop-trigger]") ||
        target?.closest("#st-foot-tok") ||
        target?.closest("#st-head-quota")
      ) return;
      tokenPopPinned = false;
      openPopover = null;
      root.querySelectorAll(".st-popover").forEach((p) => p.classList.add("hidden"));
    });
  }

  async function loadHistory(): Promise<void> {
    historyLoaded = true;
    try {
      const res = await ctx.callServer<{ sessions: LocalSessionSummary[] }>("app_list_local_sessions", { limit: 100 });
      historyItems = res.sessions || [];
      const snap = ctx.getSnapshot();
      if (snap) renderRail(snap);
    } catch (err) {
      ctx.showToast(`读取本地会话失败: ${String(err)}`, true);
    }
  }

  async function openHistoryDetail(id: string): Promise<void> {
    historySelectedId = id;
    mountedStageKey = "";
    lastStageContentKey = "";
    const snap = ctx.getSnapshot();
    if (snap) renderRail(snap);
    const main = root.querySelector("#st-stage-main") as HTMLElement;
    if (main) main.innerHTML = `<div class="st-stage-body"><div class="st-measure"><div class="st-rail-empty">正在读取会话记录…</div></div></div>`;
    try {
      historyDetail = await ctx.callServer<LocalSessionDetail>("app_read_local_session", {
        thread_id: id,
        tail_turns: 16,
        include_tools: false,
      });
      const latest = ctx.getSnapshot();
      if (latest) renderStage(latest, false);
    } catch (err) {
      if (main) main.innerHTML = `<div class="st-stage-body"><div class="st-measure"><div class="st-err">${ctx.esc(String(err))}</div></div></div>`;
    }
  }

  function fmtResetCountdown(iso?: string): string {
    if (!iso) return "";
    const diff = Date.parse(iso) - Date.now();
    if (!Number.isFinite(diff) || diff <= 0) return "";
    if (diff < 60_000) return "即将重置";
    const mins = Math.floor(diff / 60_000);
    if (mins < 60) return `${mins}m后重置`;
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    if (hrs < 24) return remMins > 0 ? `${hrs}h${remMins}m后重置` : `${hrs}h后重置`;
    const days = Math.floor(hrs / 24);
    const remHrs = hrs % 24;
    return remHrs > 0 ? `${days}天${remHrs}h后重置` : `${days}天后重置`;
  }

  let lastQuotaAnchor: "foot" | "head" = "foot";

  function renderTokenPopover(snap: Snapshot, anchor?: "foot" | "head"): void {
    if (anchor) lastQuotaAnchor = anchor;
    const pop = root.querySelector(lastQuotaAnchor === "head" ? "#st-head-quota-pop" : "#st-token-pop") as HTMLElement | null;
    const otherPop = root.querySelector(lastQuotaAnchor === "head" ? "#st-token-pop" : "#st-head-quota-pop") as HTMLElement | null;
    otherPop?.classList.add("hidden");
    if (!pop) return;
    if (openPopover !== "token") {
      pop.classList.add("hidden");
      return;
    }
    const u = snap.usageSummary;
    const byWo = u?.byWorkOrder || [];
    const byModel = u?.byModel || [];
    const ovTotalTok = (snap.overseerThreads || []).reduce((sum, t) => sum + (t.tokenUsage?.totalTokens || 0), 0);
    const ctxInfo = u?.latestContext;
    const ctxTone = ctxInfo ? (ctxInfo.percent >= 88 ? "err" : ctxInfo.percent >= 70 ? "warn" : "ok") : "";
    const q = snap.quotaSummary;
    const renderQuotaRow = (w: { label: string; remainingPercent: number; resetAt?: string }) => {
      const pct = Math.max(0, Math.min(100, Math.round(w.remainingPercent)));
      const tone = pct <= 15 ? "err" : pct <= 35 ? "warn" : "ok";
      const countdown = fmtResetCountdown(w.resetAt);
      const resetNote = countdown ? ` · ${countdown}` : "";
      return `
        <div class="st-quota-row">
          <div class="st-quota-line">
            <span class="truncate">${ctx.esc(w.label)}</span>
            <span class="mono" style="flex:0 0 auto; color:var(--st-muted)">剩余 ${pct}%${ctx.esc(resetNote)}</span>
          </div>
          <div class="st-meter"><div class="st-meter-fill ${tone}" style="width:${pct}%"></div></div>
        </div>
      `;
    };

    pop.classList.remove("hidden");
    pop.innerHTML = `
      <div class="st-pop-head">
        <span>额度与用量</span>
        <span class="mono" style="font-size:11px; color:var(--st-faint)">${tokenPopPinned ? "已固定 · 点外关闭" : "划过预览 · 点击固定"}</span>
      </div>
      ${snap.settings.activeController === "gemini" ? "<bridge-gemini-quota></bridge-gemini-quota>" : ""}
      <div class="st-usage-kv">
        <div class="st-usage-cell">
          <span class="st-usage-k">Codex 今日 / 累计</span>
          <span class="st-usage-v mono">${u ? `${ctx.fmtTokens(u.todayTotal.totalTokens)} / ${ctx.fmtTokens(u.allTotal.totalTokens)}` : "0"}</span>
        </div>
        <div class="st-usage-cell">
          <span class="st-usage-k">主控累计 · 缓存命中</span>
          <span class="st-usage-v mono">${ctx.fmtTokens(ovTotalTok)} · ${u ? ctx.fmtCacheRate(u.allTotal) : "--"}</span>
        </div>
      </div>
      ${
        ctxInfo
          ? `<div class="st-quota-section">
              <div class="st-quota-subhead">
                <span>当前上下文窗口</span>
                <span class="mono">${ctxInfo.percent.toFixed(1)}% · ${ctx.fmtTokens(ctxInfo.lastTotalTokens)} / ${ctx.fmtTokens(ctxInfo.contextWindow)}</span>
              </div>
              <div class="st-meter"><div class="st-meter-fill ${ctxTone}" style="width:${Math.min(100, ctxInfo.percent)}%"></div></div>
             </div>`
          : ""
      }
      <div class="st-quota-section">
        <div class="st-quota-subhead">
          <span>账号剩余额度</span>
          <span class="row" style="gap:6px; align-items:center">
            <span class="mono">${q?.updatedAt ? [q.agyUpdatedAt && "AGY "+ctx.fmtRelTime(q.agyUpdatedAt),q.codexUpdatedAt && "Codex "+ctx.fmtRelTime(q.codexUpdatedAt)].filter(Boolean).join(" · ") || ctx.fmtRelTime(q.updatedAt) : "暂无采样"}</span>
            <button type="button" data-st-refresh-quota="1" class="st-text-action" title="立即向本地 Codex / Antigravity 拉取实时剩余额度">↻ 刷新</button>
          </span>
        </div>
        ${
          q && ((q.agy && q.agy.length) || (q.codex && q.codex.length))
            ? `${(q.agy || []).map(renderQuotaRow).join("")}${(q.codex || []).map(renderQuotaRow).join("")}`
            : `<div style="font-size:11.5px; color:var(--st-faint)">正在采集本地额度（agy 5h/周限额 + Codex 周限额），重启新版后端或完成一轮对话后自动显示进度条。</div>`
        }
      </div>
      ${
        byModel.length
          ? `<div class="st-quota-section">
              <div class="st-quota-subhead"><span>按模型消耗</span><span>Token</span></div>
              ${byModel
                .slice(0, 4)
                .map(
                  (m) => `<div class="st-quota-line" style="font-size:11.5px">
                    <span class="truncate mono">${ctx.esc(m.model)}</span>
                    <span class="mono" style="color:var(--st-muted)">${ctx.fmtTokens(m.totalTokens)}</span>
                  </div>`
                )
                .join("")}
             </div>`
          : ""
      }
      ${
        byWo.length
          ? `<div class="st-quota-section">
              <div class="st-quota-subhead"><span>按工单消耗（点击跳转）</span><span>Token</span></div>
              ${byWo
                .slice(0, 6)
                .map(
                  (w) => `
                <button type="button" class="st-pop-row" data-st-jump-wo="${ctx.esc(w.workOrderId)}">
                  <span class="truncate"><span class="mono" style="color:var(--st-muted)">${ctx.esc(w.workOrderId)}</span> ${ctx.esc(w.title)}</span>
                  <span class="mono" style="flex:0 0 auto; color:var(--st-muted)">${ctx.fmtTokens(w.totalTokens)}</span>
                </button>`
                )
                .join("")}
             </div>`
          : ""
      }
    `;
    pop.querySelector<HTMLElement>("[data-st-refresh-quota]")?.addEventListener("click", async (e) => {
      e.stopPropagation();
      const btn = e.currentTarget as HTMLButtonElement;
      if (btn.disabled) return;
      btn.disabled = true;
      btn.textContent = "刷新中…";
      try {
        await ctx.refreshSnapshot(false, { refreshQuota: true });
      } finally {
        const latest = ctx.getSnapshot();
        if (latest && openPopover === "token") renderTokenPopover(latest, lastQuotaAnchor);
      }
    });
    pop.querySelectorAll<HTMLElement>("[data-st-jump-wo]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.stJumpWo;
        if (!id) return;
        tokenPopPinned = false;
        openPopover = null;
        pop.classList.add("hidden");
        jumpToOrder(id);
      });
    });
  }

  function jumpToOrder(id: string): void {
    nav = "orders";
    creatingNew = false;
    orderSubtab = "chat";
    ctx.setSelectedOrderId(id);
    const snap = ctx.getSnapshot();
    const wo = snap?.workOrders?.find((o) => o.id === id);
    if (wo?.jobId && wo.jobId !== ctx.getSelectedJobId()) {
      ctx.setSelectedJobId(wo.jobId);
      void ctx.refreshSnapshot(true);
    }
    mountedStageKey = "";
    lastStageContentKey = "";
    if (snap) render(snap, false);
  }

  function renderRail(snap: Snapshot): void {
    const dot = root.querySelector("#st-engine-dot");
    const runningAny = snap.engine.runningJobs > 0 || (snap.counts.overseerRunning || 0) > 0;
    if (dot) {
      dot.className = `st-dot ${runningAny ? "running" : snap.counts.draftWorkOrders > 0 ? "warn" : snap.engine.state === "error" ? "err" : "ok"}`;
    }

    root.querySelectorAll<HTMLButtonElement>("[data-st-nav]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.stNav === nav);
    });

    const ovCnt = root.querySelector("#st-cnt-ov");
    if (ovCnt) {
      const gemini = snap.settings.activeController === "gemini";
      ovCnt.toggleAttribute("data-gemini-count", gemini);
      const count = gemini ? ctx.geminiConversationCount() : (snap.overseerThreads || []).length;
      ovCnt.textContent = count ? String(count) : "";
    }

    const woCnt = root.querySelector("#st-cnt-wo");
    if (woCnt) {
      const drafts = snap.counts.draftWorkOrders || 0;
      woCnt.textContent = drafts > 0 ? `${drafts} 待审` : (snap.workOrders || []).length ? String(snap.workOrders.length) : "";
      woCnt.className = drafts > 0 ? "st-nav-meta warn" : "st-nav-meta";
    }

    const histCnt = root.querySelector("#st-cnt-hist");
    if (histCnt) histCnt.textContent = historyItems.length ? String(historyItems.length) : "";

    const searchWrap = root.querySelector("#st-rail-search-wrap");
    searchWrap?.classList.toggle("hidden", nav !== "history");

    const tokBtn = root.querySelector("#st-foot-tok") as HTMLElement | null;
    const headQuota = root.querySelector("#st-head-quota") as HTMLElement | null;
    const total = snap.usageSummary
      ? snap.usageSummary.todayTotal.totalTokens || snap.usageSummary.allTotal.totalTokens
      : 0;
    const pct = snap.usageSummary?.latestContext?.percent;
    const qAgy = snap.quotaSummary?.agy?.[0];
    const qCx = snap.quotaSummary?.codex?.[0];
    const footLabel =
      qAgy && qCx
        ? `额度 · ${Math.round(qAgy.remainingPercent)}% / ${Math.round(qCx.remainingPercent)}%`
        : qAgy
          ? `额度 · 主控 ${Math.round(qAgy.remainingPercent)}%`
          : qCx
            ? `额度 · Codex ${Math.round(qCx.remainingPercent)}%`
            : pct !== undefined
              ? `额度 · ${ctx.fmtTokens(total)} · ${Math.round(pct)}%`
              : `额度 · ${ctx.fmtTokens(total)}`;
    const headLabel =
      qAgy && qCx
        ? `额度 · 主控 ${Math.round(qAgy.remainingPercent)}% · Codex ${Math.round(qCx.remainingPercent)}%`
        : qAgy
          ? `额度 · 主控 ${Math.round(qAgy.remainingPercent)}%`
          : qCx
            ? `额度 · Codex ${Math.round(qCx.remainingPercent)}%`
            : pct !== undefined
              ? `额度 · ${ctx.fmtTokens(total)} · ${Math.round(pct)}%`
              : `额度 · ${ctx.fmtTokens(total)}`;
    if (tokBtn) {
      tokBtn.textContent = footLabel;
      tokBtn.title = "鼠标划过预览，点击固定额度与用量面板";
    }
    if (headQuota) {
      headQuota.textContent = headLabel;
      headQuota.title = "鼠标划过预览，点击固定额度与用量面板";
    }

    const confirmedCtrl: ActiveController = snap.settings.activeController || "agy";
    root.querySelectorAll<HTMLButtonElement>("[data-st-switch-ctrl]").forEach((b) => {
      const val = b.dataset.stSwitchCtrl as ActiveController | undefined;
      b.classList.toggle("active", val === confirmedCtrl);
      b.setAttribute("aria-pressed", val === confirmedCtrl ? "true" : "false");
    });

    syncDesktopState();

    const listEl = root.querySelector("#st-rail-list") as HTMLElement;
    if (!listEl) return;

    if (nav === "overseer" && confirmedCtrl === "gemini") {
      if (listEl.dataset.railScope !== "gemini") {
        listEl.dataset.railScope = "gemini";
        listEl.innerHTML = "<bridge-gemini-list></bridge-gemini-list>";
      }
      return;
    }
    if (nav === "overseer") {
      const threads = snap.overseerThreads || [];
      const unmountedAgy = filterUnmountedAgyConversations(snap);
      const selId = creatingNew ? null : ctx.getSelectedOverseerId();
      const ovRailSig = [
        "st-ov",
        selId || "",
        creatingNew ? "1" : "0",
        localAgyQuery,
        localAgyShowAll ? "1" : "0",
        threads.map((t) => `${t.id}:${t.status}:${t.updatedAt}:${t.title}:${t.tokenUsage?.totalTokens || 0}`).join("|"),
        (snap.workOrders || []).map((o) => `${o.id}:${o.sessionId || ""}`).join(","),
        unmountedAgy.map((c) => `${c.id}:${c.modifiedAt || ""}:${c.title}`).join("|"),
      ].join("::");
      if (lastRailListSig === ovRailSig && listEl.dataset.railScope === "st-ov") {
        return;
      }
      const prevRailScroll = listEl.scrollTop;
      if (!threads.length && !unmountedAgy.length) {
        lastRailListSig = ovRailSig;
        listEl.dataset.railScope = "st-ov";
        listEl.innerHTML = `<div class="st-rail-empty">还没有主控对话。<br/>在右侧直接输入你想做的事即可开始。</div>`;
        return;
      }
      const buckets = bucketByFolder(threads, (t) => t.cwd, (t) => t.updatedAt);
      const mountedHtml = buckets
        .map((b, i) => {
          const defaultOpen = b.items.some((t) => t.id === selId);
          const open = isFolderOpen("st-ov", b.key, i, defaultOpen);
          return `
            <div class="st-folder" data-fk="${ctx.esc(b.key)}" data-open="${open ? "true" : "false"}">
              <button type="button" class="st-folder-head" aria-expanded="${open ? "true" : "false"}" title="${ctx.esc(b.path)}">
                <span class="st-folder-caret">▸</span>
                <span class="truncate">${ctx.esc(b.name)}</span>
                <span class="st-folder-count">${b.items.length}</span>
              </button>
              <div class="st-folder-items">
                ${b.items
                  .map((t) => {
                    const active = !creatingNew && t.id === selId;
                    const linkedCount = (snap.workOrders || []).filter((o) => o.sessionId === t.sessionId).length;
                    const meta = [
                      t.id,
                      linkedCount ? `${linkedCount} 工单` : "",
                      t.tokenUsage ? ctx.fmtTokens(t.tokenUsage.totalTokens) : "",
                      ctx.fmtRelTime(t.updatedAt),
                    ]
                      .filter(Boolean)
                      .join(" · ");
                    return `
                      <div class="rail-entry">
                      <button type="button" class="st-row${active ? " active" : ""}" data-st-ov="${ctx.esc(t.id)}">
                        <div class="st-row-top">
                          <span class="st-dot ${dotTone(t.status)}"></span>
                          <span class="st-row-title" title="${ctx.esc(t.title)}">${ctx.esc(t.title)}</span>
                        </div>
                        <div class="st-row-sub">${ctx.esc(meta)}</div>
                      </button>
                      ${ctx.isDesktop() ? removalButton("overseer",ctx.esc(t.id),ctx.esc(t.title || t.id)) : ""}
                      </div>
                    `;
                  })
                  .join("")}
              </div>
            </div>
          `;
        })
        .join("");
      const filterLocalAgy = (q: string) => {
        const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
        if (!terms.length) return unmountedAgy;
        return unmountedAgy.filter((c) => {
          const hay = `${c.title} ${c.id} ${c.modifiedAt || ""}`.toLowerCase();
          return terms.every((term) => hay.includes(term));
        });
      };
      const renderLocalAgyItemsHtml = (q: string) => {
        const matched = filterLocalAgy(q);
        if (!matched.length) {
          return `<div class="st-local-agy-empty">未找到匹配「${ctx.esc(q.trim())}」的本机对话</div>`;
        }
        const limit = q.trim() || localAgyShowAll ? matched.length : 8;
        const rows = matched
          .slice(0, limit)
          .map(
            (c) => `
            <div class="rail-entry">
            <button type="button" class="st-row" data-resume-agy-conv="${ctx.esc(c.id)}" data-resume-agy-title="${ctx.esc(c.title)}" title="点击在 Bridge 中接续：${ctx.esc(c.title)} (${ctx.esc(c.id)})">
              <div class="st-row-top">
                <span class="st-local-conv-badge">↗</span>
                <span class="st-row-title">${ctx.esc(c.title)}</span>
              </div>
              <div class="st-row-sub">${ctx.esc([c.modifiedAt || "", c.size || "", "点此接续"].filter(Boolean).join(" · "))}</div>
            </button>
            ${ctx.isDesktop() ? removalButton("agy",ctx.esc(c.id),ctx.esc(c.title || c.id)) : ""}
            </div>`
          )
          .join("");
        const moreBtn =
          !q.trim() && matched.length > 8
            ? `<button type="button" id="st-local-agy-more" class="st-local-agy-more">${
                localAgyShowAll ? "收起列表" : `展开全部 ${matched.length} 条对话 ▾`
              }</button>`
            : "";
        return `${rows}${moreBtn}`;
      };
      const existingLocalSearch = listEl.querySelector("#st-local-agy-search") as HTMLInputElement | null;
      const existingLocalItems = listEl.querySelector("#st-local-agy-items") as HTMLElement | null;
      const existingLocalCount = listEl.querySelector("#st-local-agy-count") as HTMLElement | null;
      if (existingLocalSearch && document.activeElement === existingLocalSearch && existingLocalItems) {
        const matched = filterLocalAgy(localAgyQuery);
        existingLocalItems.innerHTML = renderLocalAgyItemsHtml(localAgyQuery);
        if (existingLocalCount) {
          existingLocalCount.textContent = localAgyQuery.trim()
            ? `${matched.length}/${unmountedAgy.length}`
            : String(unmountedAgy.length);
        }
        existingLocalItems.querySelector("#st-local-agy-more")?.addEventListener("click", () => {
          localAgyShowAll = !localAgyShowAll;
          lastRailListSig = "";
          renderRail(ctx.getSnapshot() || snap);
        });
        lastRailListSig = ovRailSig;
        return;
      }

      const initialMatched = filterLocalAgy(localAgyQuery);
      const localAgyOpen = isFolderOpen("st-ov", "__local_agy__", 99, threads.length === 0, Boolean(localAgyQuery.trim()));
      const localAgyHtml = unmountedAgy.length
        ? `<div class="st-folder" data-fk="__local_agy__" data-open="${localAgyOpen ? "true" : "false"}">
            <button type="button" class="st-folder-head" aria-expanded="${localAgyOpen ? "true" : "false"}" title="本机 Antigravity CLI 中尚未挂载到 Bridge 的对话，点击展开/收起，支持按标题/日期/ID 搜索">
              <span class="st-folder-caret">▸</span>
              <span class="truncate">本机可接续对话</span>
              <span id="st-local-agy-count" class="st-folder-count">${
                localAgyQuery.trim() ? `${initialMatched.length}/${unmountedAgy.length}` : unmountedAgy.length
              }</span>
            </button>
            <div class="st-folder-items">
              <div class="st-local-agy-search-wrap">
                <input id="st-local-agy-search" type="text" class="st-local-agy-search" value="${ctx.esc(localAgyQuery)}" placeholder="搜索标题 / 日期 / ID…" autocomplete="off" />
                <button type="button" id="st-local-agy-clear" class="st-local-agy-clear${localAgyQuery ? "" : " hidden"}" title="清空搜索">×</button>
              </div>
              <div id="st-local-agy-items">${renderLocalAgyItemsHtml(localAgyQuery)}</div>
            </div>
          </div>`
        : "";
      lastRailListSig = ovRailSig;
      listEl.dataset.railScope = "st-ov";
      listEl.innerHTML = `${mountedHtml}${localAgyHtml}`;
      listEl.scrollTop = prevRailScroll;
      bindFolders(listEl, "st-ov");
      const bindLocalMore = () => {
        listEl.querySelector("#st-local-agy-more")?.addEventListener("click", () => {
          localAgyShowAll = !localAgyShowAll;
          const itemsBox = listEl.querySelector("#st-local-agy-items") as HTMLElement | null;
          if (itemsBox) {
            itemsBox.innerHTML = renderLocalAgyItemsHtml(localAgyQuery);
            bindLocalMore();
          }
        });
      };
      bindLocalMore();
      const searchInp = listEl.querySelector("#st-local-agy-search") as HTMLInputElement | null;
      const clearBtn = listEl.querySelector("#st-local-agy-clear") as HTMLElement | null;
      const syncLocalSearch = (nextQ: string) => {
        localAgyQuery = nextQ;
        clearBtn?.classList.toggle("hidden", !localAgyQuery);
        const itemsBox = listEl.querySelector("#st-local-agy-items") as HTMLElement | null;
        const cntEl = listEl.querySelector("#st-local-agy-count") as HTMLElement | null;
        const matched = filterLocalAgy(localAgyQuery);
        if (itemsBox) {
          itemsBox.innerHTML = renderLocalAgyItemsHtml(localAgyQuery);
          bindLocalMore();
        }
        if (cntEl) {
          cntEl.textContent = localAgyQuery.trim()
            ? `${matched.length}/${unmountedAgy.length}`
            : String(unmountedAgy.length);
        }
      };
      searchInp?.addEventListener("input", () => syncLocalSearch(searchInp.value));
      clearBtn?.addEventListener("click", () => {
        if (searchInp) {
          searchInp.value = "";
          searchInp.focus();
        }
        syncLocalSearch("");
      });
      listEl.querySelectorAll<HTMLElement>("[data-st-ov]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const id = btn.dataset.stOv || null;
          creatingNew = false;
          ctx.setSelectedOverseerId(id);
          mountedStageKey = "";
          lastStageContentKey = "";
          render(snap, false);
        });
      });
      return;
    }

    if (nav === "orders") {
      const orders = snap.workOrders || [];
      const selId = ctx.getSelectedOrderId() || orders[0]?.id || "";
      const woRailSig = [
        "st-wo",
        selId,
        JSON.stringify(snap.codexThreadOwners || {}),
        orders.map((o) => `${o.id}:${o.status}:${o.updatedAt}:${o.title}:${o.tokenUsage?.totalTokens || 0}`).join("|"),
      ].join("::");
      if (lastRailListSig === woRailSig && listEl.dataset.railScope === "st-wo") {
        return;
      }
      const prevRailScroll = listEl.scrollTop;
      if (!orders.length) {
        lastRailListSig = woRailSig;
        listEl.dataset.railScope = "st-wo";
        listEl.innerHTML = `<div class="st-rail-empty">暂无工单。点左上角 + 可新建主控任务或直连 Codex。</div>`;
        return;
      }
      const jobsById = new Map((snap.jobs || []).map((j) => [j.jobId, j]));
      const buckets = bucketByFolder(orders, (o) => o.cwd, (o) => o.updatedAt);
      lastRailListSig = woRailSig;
      listEl.dataset.railScope = "st-wo";
      listEl.innerHTML = buckets
        .map((b, i) => {
          const defaultOpen = b.items.some((o) => o.id === selId || o.status === "draft");
          const open = isFolderOpen("st-wo", b.key, i, defaultOpen);
          return `
            <div class="st-folder" data-fk="${ctx.esc(b.key)}" data-open="${open ? "true" : "false"}">
              <button type="button" class="st-folder-head" aria-expanded="${open ? "true" : "false"}" title="${ctx.esc(b.path)}">
                <span class="st-folder-caret">▸</span>
                <span class="truncate">${ctx.esc(b.name)}</span>
                <span class="st-folder-count">${b.items.length}</span>
              </button>
              <div class="st-folder-items">
                ${b.items
                  .map((wo) => {
                    const active = wo.id === selId;
                    const linked = wo.jobId ? jobsById.get(wo.jobId) : undefined;
                    const tok = ctx.getPairedWorkOrderUsage(wo, linked);
                    const meta = [
                      wo.id,
                      woStatusShort(wo.status),
                      tok ? ctx.fmtTokens(tok.totalTokens) : "",
                      ctx.fmtRelTime(wo.updatedAt),
                    ]
                      .filter(Boolean)
                      .join(" · ");
                    return `
                      <button type="button" class="st-row${active ? " active" : ""}" data-st-wo="${ctx.esc(wo.id)}">
                        <div class="st-row-top">
                          <span class="st-dot ${dotTone(wo.status)}"></span>
                          <span class="st-row-title" title="${ctx.esc(wo.title)}">${ctx.esc(wo.title)}</span>
                          ${renderSharedThreadSidebarBadgeHtml(snap, wo)}
                        </div>
                        <div class="st-row-sub">${ctx.esc(meta)}</div>
                      </button>
                    `;
                  })
                  .join("")}
              </div>
            </div>
          `;
        })
        .join("");
      listEl.scrollTop = prevRailScroll;
      bindFolders(listEl, "st-wo");
      listEl.querySelectorAll<HTMLElement>("[data-st-wo]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const id = btn.dataset.stWo;
          if (id) jumpToOrder(id);
        });
      });
      return;
    }

    // History view
    const q = historyQuery.toLowerCase();
    const filtered = historyItems.filter((s) => !q || [s.title, s.cwd, s.id].some((v) => (v || "").toLowerCase().includes(q)));
    const histRailSig = [
      "st-hist",
      historyLoaded ? "1" : "0",
      q,
      historySelectedId || "",
      filtered.map((s) => `${s.id}:${s.updatedAt}:${ctx.getThreadLease(s.id) ? 1 : 0}`).join("|"),
    ].join("::");
    if (lastRailListSig === histRailSig && listEl.dataset.railScope === "st-hist") {
      return;
    }
    const prevHistScroll = listEl.scrollTop;
    lastRailListSig = histRailSig;
    listEl.dataset.railScope = "st-hist";
    if (!filtered.length) {
      listEl.innerHTML = `<div class="st-rail-empty">${historyLoaded ? "未找到匹配的本地 Codex 会话" : "正在加载本地会话…"}</div>`;
      return;
    }
    const buckets = bucketByFolder(filtered, (s) => s.cwd, (s) => s.updatedAt);
    listEl.innerHTML = buckets
      .map((b, i) => {
        const defaultOpen = b.items.some((s) => s.id === historySelectedId);
        const open = isFolderOpen("st-hist", b.key, i, defaultOpen, Boolean(q));
        return `
          <div class="st-folder" data-fk="${ctx.esc(b.key)}" data-open="${open ? "true" : "false"}">
            <button type="button" class="st-folder-head" aria-expanded="${open ? "true" : "false"}" title="${ctx.esc(b.path)}">
              <span class="st-folder-caret">▸</span>
              <span class="truncate">${ctx.esc(b.name)}</span>
              <span class="st-folder-count">${b.items.length}</span>
            </button>
            <div class="st-folder-items">
              ${b.items
                .map((s) => {
                  const active = s.id === historySelectedId;
                  const lease = ctx.getThreadLease(s.id);
                  const meta = [lease ? "占用中" : "", ctx.fmtRelTime(s.updatedAt)].filter(Boolean).join(" · ");
                  return `
                    <div class="rail-entry">
                    <button type="button" class="st-row${active ? " active" : ""}" data-st-hist="${ctx.esc(s.id)}">
                      <div class="st-row-top">
                        <span class="st-dot ${lease ? "err" : s.available ? "ok" : "warn"}"></span>
                        <span class="st-row-title" title="${ctx.esc(s.title)}">${ctx.esc(s.title || s.id)}</span>
                      </div>
                      <div class="st-row-sub">${ctx.esc(meta)}</div>
                    </button>
                    ${ctx.isDesktop() ? removalButton("codex",ctx.esc(s.id),ctx.esc(s.title || s.id)) : ""}
                    </div>
                  `;
                })
                .join("")}
            </div>
          </div>
        `;
      })
      .join("");
    listEl.scrollTop = prevHistScroll;
    bindFolders(listEl, "st-hist");
    listEl.querySelectorAll<HTMLElement>("[data-st-hist]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.stHist;
        if (id) void openHistoryDetail(id);
      });
    });
  }

  function renderStage(snap: Snapshot, preserve: boolean): void {
    const headEl = root.querySelector("#st-stage-head") as HTMLElement;
    const leftEl = root.querySelector("#st-stage-left") as HTMLElement;
    const mainEl = root.querySelector("#st-stage-main") as HTMLElement;
    if (!headEl || !leftEl || !mainEl) return;

    if (nav === "history") {
      renderHistoryStage(headEl, leftEl, mainEl);
      return;
    }

    if (nav === "orders") {
      const orders = snap.workOrders || [];
      const wo = orders.find((o) => o.id === ctx.getSelectedOrderId()) || orders[0] || null;
      if (wo) {
        ctx.setSelectedOrderId(wo.id);
        renderOrderStage(snap, wo, headEl, leftEl, mainEl, preserve);
        return;
      }
      // Fall through to New Composer when there are no orders yet
      renderNewComposerStage(snap, headEl, leftEl, mainEl, preserve);
      return;
    }

    if (snap.settings.activeController === "gemini") {
      renderNewComposerStage(snap, headEl, leftEl, mainEl, preserve);
      return;
    }
    // Overseer view
    const threads = snap.overseerThreads || [];
    const activeThread = creatingNew ? null : threads.find((t) => t.id === ctx.getSelectedOverseerId()) || threads[0] || null;
    saveAgySelection("studio", {threadId: activeThread?.id, creating: creatingNew, resume: newResumeAgyConv});
    if (!activeThread) {
      renderNewComposerStage(snap, headEl, leftEl, mainEl, preserve);
      return;
    }
    ctx.setSelectedOverseerId(activeThread.id);
    renderOverseerStage(snap, activeThread, headEl, leftEl, mainEl, preserve);
  }

  function renderNewComposerStage(snap: Snapshot, headEl: HTMLElement, leftEl: HTMLElement, mainEl: HTMLElement, preserve: boolean): void {
    const activeCtrl: ActiveController = snap.settings.activeController || "agy";
    const isGeminiOverseer = newTarget === "overseer" && activeCtrl === "gemini";
    if (nav === "overseer" && newTarget === "overseer" && activeCtrl === "agy") {
      saveAgySelection("studio", {threadId: ctx.getSelectedOverseerId(), creating: creatingNew, resume: newResumeAgyConv});
    }
    const regProjects = snap.registeredProjects?.length ? snap.registeredProjects : ["bridge-smoke"];
    const stageKey = `NEW:${activeCtrl}:${newTarget}`;
    if (!newCwd) {
      newCwd = ctx.collectRecentDirectories(snap)[0] || "";
    }
    const activeOvModel = newOvModel ?? getSavedOverseerModel(snap);
    const activeCxModel = newCodexModel ?? (snap.settings.model || "");
    const activeCxEffort = newCodexEffort ?? (snap.settings.reasoningEffort || "high");
    const ovModels = getOverseerModels(snap, activeOvModel);
    const cxModels = getCodexModels(snap, activeCxModel);
    const cxEfforts = getCodexEfforts(snap, activeCxModel, activeCxEffort);
    const catalogKey = `${ovModels.map((m) => m.id).join(",")}|${cxModels.map((m) => m.id).join(",")}|${regProjects.join(",")}`;

    headEl.classList.add("bare");
    leftEl.innerHTML = "";
    if (preserve && mountedStageKey === stageKey && mainEl.querySelector("#st-new-input")) {
      if (catalogKey !== lastNewCatalogKey) {
        lastNewCatalogKey = catalogKey;
        const cxSel = mainEl.querySelector("#st-new-cx-model") as HTMLSelectElement | null;
        if (cxSel) cxSel.innerHTML = renderModelOptionsHtml(cxModels, cxSel.value, "Codex 默认模型", ctx.esc);
      }
      const ovChipText = mainEl.querySelector("#st-new-ov-cfg-label");
      if (ovChipText) ovChipText.textContent = formatOverseerCfgChip(snap, activeOvModel, newOvMode);
      const cxChipText = mainEl.querySelector("#st-new-ov-codex-label");
      if (cxChipText) cxChipText.textContent = formatCodexCfgChip(snap);
      return;
    }
    mountedStageKey = stageKey;
    lastStageContentKey = stageKey;
    lastNewCatalogKey = catalogKey;

    const recentDirs = ctx.collectRecentDirectories(snap);
    const proxySet = Boolean(snap.settings.proxyUrl);
    const savedText = isGeminiOverseer ? "" : draftTexts.get("__new__") || "";

    mainEl.innerHTML = `
      ${isGeminiOverseer ? geminiWorkspaceStart + '<div class="st-stage-body"><div class="st-measure"><bridge-gemini-replies></bridge-gemini-replies></div></div><div class="st-composer-dock"><div class="st-gemini-composer-wrap">' : '<div class="st-stage-body centered"><div class="st-new-wrap">'}
          <h1 class="st-new-heading"${isGeminiOverseer ? " hidden" : ""}>${
            isGeminiOverseer
              ? "Gemini 网页主控已启用"
              : newTarget === "overseer" && newResumeAgyConv
                ? "接续主控对话"
                : "今天想推进什么？"
          }</h1>
          <div class="st-composer">
            <div id="st-pop-folder" class="st-popover hidden"></div>
            <div id="st-pop-resume" class="st-popover hidden"></div>
            <div id="st-pop-ov-resume" class="st-popover hidden"></div>
            <div id="st-pop-proxy" class="st-popover hidden"></div>
            <div id="st-pop-ov-new" class="st-popover hidden"></div>
            <div id="st-pop-codex-new" class="st-popover hidden"></div>
            ${
              isGeminiOverseer
                ? ""
                : newTarget === "overseer" && newResumeAgyConv
                ? `<div class="st-resume-banner">
                    <span class="st-resume-banner-tag">续接本地主控</span>
                    <span class="truncate">${ctx.esc(newResumeAgyConv.title)}</span>
                    <span class="mono" style="opacity:.7">${ctx.esc(newResumeAgyConv.id.slice(0, 8))}</span>
                    <button type="button" id="st-clear-ov-resume-banner" class="st-text-action" style="margin-left:auto">切回全新</button>
                  </div>`
                : ""
            }
            <div id="st-new-goal-dock">${isGeminiOverseer ? "" : renderGoalDockHtml(newGoalOn, newGoalText, "st-new-goal-input", `data-st-new-goal-off="1"`)}</div>
            ${newTarget === "overseer" && !isGeminiOverseer ? "<bridge-project-relay></bridge-project-relay>" : ""}
            <textarea id="st-new-input" ${isGeminiOverseer ? "data-gemini-draft" : ""} class="st-composer-input" rows="3" placeholder="${
              isGeminiOverseer
                ? "告诉 Gemini 你想达成什么…"
                : newTarget === "overseer"
                ? newResumeAgyConv
                  ? `继续「${newResumeAgyConv.title}」，输入首条消息即可在 Bridge 中接续…`
                  : "给 Antigravity 主控下达目标，主控会自动拆解并编排 Codex…"
                : "直接向 Codex 下达任务指令…"
            }">${ctx.esc(savedText)}</textarea>
            <div class="st-composer-bar">
              <div class="st-composer-left">
                <div class="st-seg" role="group" aria-label="Target">
                  <button type="button" class="st-seg-btn${newTarget === "overseer" ? " active" : ""}" data-st-target="overseer">主控</button>
                  <button type="button" class="st-seg-btn${newTarget === "codex" ? " active" : ""}" data-st-target="codex">Codex</button>
                </div>
                ${
                  isGeminiOverseer
                    ? ``
                    : `<button type="button" id="st-btn-folder" class="st-chip-btn${newCwd ? " has-val" : ""}" data-st-pop-trigger="folder" title="${ctx.esc(newCwd || "选择目录")}">
                        ${ICO.folder}<span class="truncate">${ctx.esc(newCwd ? baseFolder(newCwd) : "选择目录")}</span>
                       </button>`
                }
                ${
                  isGeminiOverseer
                    ? ""
                    : newTarget === "overseer"
                    ? `<button type="button" id="st-new-ov-cfg" class="st-chip-btn has-val" data-st-pop-trigger="overseer" title="配置 Antigravity 主控模型、推理强度与权限">
                         <span id="st-new-ov-cfg-label" class="truncate">${ctx.esc(formatOverseerCfgChip(snap, activeOvModel, newOvMode))}</span>
                       </button>
                       <button type="button" id="st-new-ov-codex" class="st-chip-btn has-val" data-st-pop-trigger="codex" title="配置主控派发 Codex 被控端时使用的模型与推理强度">
                         <span id="st-new-ov-codex-label" class="truncate">${ctx.esc(formatCodexCfgChip(snap))}</span>
                       </button>`
                    : `<select id="st-new-cx-policy" class="st-inline-select" title="Codex 执行权限">
                        <option value="read-only"${newCodexPolicy === "read-only" ? " selected" : ""}>只读</option>
                        <option value="write-worktree"${newCodexPolicy === "write-worktree" ? " selected" : ""}>可写 · worktree</option>
                        <option value="write-inplace"${newCodexPolicy === "write-inplace" ? " selected" : ""}>可写 · 原地</option>
                       </select>
                       <select id="st-new-cx-model" class="st-inline-select" title="Codex 模型">
                        ${renderModelOptionsHtml(cxModels, activeCxModel, "Codex 默认模型", ctx.esc)}
                       </select>
                       <select id="st-new-cx-effort" class="st-inline-select" title="Codex 推理强度">
                        ${renderEffortOptionsHtml(cxEfforts, activeCxEffort, ctx.esc)}
                       </select>
                       <select id="st-new-cx-ov" class="st-inline-select" style="max-width:165px" title="指明该新工单归属的主控对话">
                        <option value="__none__"${newCodexTargetOv === "__none__" ? " selected" : ""}>独立工单</option>
                        <option value="__new__"${newCodexTargetOv === "__new__" ? " selected" : ""}>+ 建新主控并连接</option>
                        ${(snap.overseerThreads || [])
                          .slice(0, 15)
                          .map(
                            (t) =>
                              `<option value="${ctx.esc(t.id)}"${newCodexTargetOv === t.id ? " selected" : ""}>连 ${ctx.esc(t.id)} · ${ctx.esc(t.title.slice(0, 16))}</option>`
                          )
                          .join("")}
                       </select>
                       <button type="button" id="st-btn-resume" class="st-chip-btn${newResumeThread ? " has-val" : ""}" data-st-pop-trigger="resume" title="可选：续接已有本地 Codex 对话">
                         ${ICO.branch}<span class="truncate">${ctx.esc(newResumeThread ? newResumeThread.title : "新线程")}</span>
                       </button>`
                }
                ${newTarget === "overseer" && !isGeminiOverseer ? `<button type="button" id="st-btn-ov-resume" class="st-chip-btn" data-st-pop-trigger="ov-resume" aria-label="选择对话" title="选择对话">
                  ${ICO.branch}<span class="truncate">${ctx.esc(newResumeAgyConv ? newResumeAgyConv.title : "选择对话")}</span>
                </button>` : ""}
                ${
                  isGeminiOverseer
                    ? ""
                    : `<button type="button" id="st-btn-goal-new" class="st-goal-toggle${newGoalOn ? " active" : ""}" title="开关 Goal 模式：启用时主控会汇总你说的话并以 /goal 发给 Codex">
                         ${ICO.target}<span>Goal</span>
                       </button>
                       <button type="button" id="st-btn-proxy" class="st-chip-btn${proxySet ? " has-val" : ""}" data-st-pop-trigger="proxy" title="${ctx.esc(snap.settings.proxyUrl || "配置 HTTP/HTTPS 代理")}">
                         ${ICO.globe}<span>${proxySet ? "代理已设" : "代理"}</span>
                       </button>`
                }
              </div>
              ${
                isGeminiOverseer
                  ? `<div class="st-gemini-actions">
                       ${geminiMentionButtonHtml}
                       <button type="button" id="st-new-gemini-send" data-gemini-send${ctx.geminiCanSend() ? "" : " disabled"} class="st-gemini-btn primary">发送到 Gemini</button>
                     </div>`
                  : `<button type="button" id="st-btn-new-send" class="st-send-btn"${busySending ? " disabled" : ""} title="发送 (Enter)">${ICO.send}</button>`
              }
            </div>
          </div>
        </div>
      </div>
      ${isGeminiOverseer ? geminiWorkspaceEnd : ""}
    `;

    const syncNewGoalDock = () => {
      const slot = mainEl.querySelector("#st-new-goal-dock") as HTMLElement | null;
      if (slot) slot.innerHTML = renderGoalDockHtml(newGoalOn, newGoalText, "st-new-goal-input", `data-st-new-goal-off="1"`);
      mainEl.querySelector("#st-btn-goal-new")?.classList.toggle("active", newGoalOn);
      const gi = mainEl.querySelector("#st-new-goal-input") as HTMLInputElement | null;
      gi?.addEventListener("input", () => {
        newGoalText = gi.value;
      });
      mainEl.querySelector("[data-st-new-goal-off]")?.addEventListener("click", () => {
        newGoalOn = false;
        syncNewGoalDock();
      });
    };
    syncNewGoalDock();
    mainEl.querySelector("#st-btn-goal-new")?.addEventListener("click", () => {
      newGoalOn = !newGoalOn;
      syncNewGoalDock();
    });

    const inputEl = mainEl.querySelector("#st-new-input") as HTMLTextAreaElement;
    const autoResize = () => {
      inputEl.style.height = "auto";
      inputEl.style.height = `${Math.min(160, Math.max(52, inputEl.scrollHeight))}px`;
    };
    autoResize();
    bindGoalPlanner(mainEl.querySelector("#st-btn-goal-new"), inputEl, ctx, () => ({
      target: newTarget, cwd: newCwd.trim(),
      thread_id: newTarget === "codex" ? newResumeThread?.id : undefined,
      model: (newTarget === "codex" ? newCodexModel : newOvModel)?.trim() || undefined,
    }));
    attachSlashMenu(inputEl, () => {
      const latest = ctx.getSnapshot() || snap;
      const diag = diagnoseQuota(latest, newOvModel ?? getSavedOverseerModel(latest));
      const cmds: SlashCommandItem[] = [
        {
          id: "goal",
          command: "/goal",
          title: "启用 Goal 目标模式",
          desc: newTarget === "overseer" ? "让主控汇总意图并以 /goal 派发给 Codex（原生 thread/goal/set）" : "启用 Codex 原生 /goal 目标模式",
          badge: "填目标",
          keywords: ["目标", "objective"],
          onSelect: (ta) => {
            newGoalOn = true;
            syncNewGoalDock();
            fillSlashCommandText(ta, "/goal ");
          },
        },
        {
          id: "btw",
          command: "/btw",
          title: "临时侧栏速问",
          desc: "打开只读临时支线速问，不创建正式对话",
          badge: "不落盘",
          keywords: ["顺便", "侧栏", "side"],
          onSelect: (ta) => {
            fillSlashCommandText(ta, "");
            ctx.openBtwDrawer({
              key: `NEW:${newTarget}`,
              target: newTarget,
              title: newTarget === "overseer" ? "Antigravity 临时速问" : "Codex 临时速问",
              cwd: newCwd || undefined,
              supportsNativeFork: latest.codexCapabilities?.forkBtw,
            });
          },
        },
      ];
      if (newTarget === "codex") {
        cmds.push({
          id: "sol",
          command: "/sol",
          title: "临时切省额 GPT-6.2-Sol",
          desc: "仅本次任务用轻量模型 GPT-6.2-Sol · medium（不改全局 Astra）",
          badge: "仅本次",
          keywords: ["模型", "省额", "model"],
          onSelect: (ta) => {
            newCodexModel = "gpt-6.2-sol";
            newCodexEffort = "medium";
            const mSel = mainEl.querySelector("#st-new-cx-model") as HTMLSelectElement | null;
            const eSel = mainEl.querySelector("#st-new-cx-effort") as HTMLSelectElement | null;
            if (mSel) mSel.value = "gpt-6.2-sol";
            if (eSel) {
              const list = getCodexEfforts(latest, "gpt-6.2-sol", "medium");
              eSel.innerHTML = renderEffortOptionsHtml(list, "medium", ctx.esc);
              eSel.value = "medium";
            }
            fillSlashCommandText(ta, "");
            ctx.showToast("本次 Codex 任务已临时切至 GPT-6.2-Sol · medium");
          },
        });
      } else if (diag.fallbackOvModel) {
        const fb = diag.fallbackOvModel;
        const isToClaude = diag.altOvBucket === "claude_gpt";
        cmds.push({
          id: isToClaude ? "claude" : "gemini",
          command: isToClaude ? "/claude" : "/gemini",
          title: `主控切到 ${fb.label}`,
          desc: `切换主控到独立额度池（${isToClaude ? "Claude / GPT" : "Gemini"}）`,
          badge: diag.altOv.minPercent !== null ? `剩 ${diag.altOv.minPercent}%` : "独立池",
          keywords: ["切模型", "备用", "额度"],
          onSelect: (ta) => {
            newOvModel = fb.id;
            cacheLocalOverseerPrefs(fb.id, undefined);
            const el = mainEl.querySelector("#st-new-ov-cfg-label");
            if (el) el.textContent = formatOverseerCfgChip(latest, fb.id, newOvMode);
            void persistSettingsQuietly({ overseerModel: fb.id }, `主控已切至 ${fb.label}`);
            fillSlashCommandText(ta, "");
          },
        });
      }
      cmds.push({
        id: "quota",
        command: "/quota",
        title: "查看实时额度与 Token",
        desc: "展开主控 5h/周限额与 Codex 剩余额度面板",
        badge: "立即打开",
        keywords: ["额度", "token", "usage"],
        onSelect: (ta) => {
          fillSlashCommandText(ta, "");
          openPopover = "token";
          tokenPopPinned = true;
          renderTokenPopover(latest, "head");
        },
      });
      return cmds;
    });
    inputEl.addEventListener("input", () => {
      if (!isGeminiOverseer) draftTexts.set("__new__", inputEl.value);
      autoResize();
    });
    inputEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        void submitNewTask(snap);
      }
    });

    mainEl.querySelectorAll<HTMLButtonElement>("[data-st-target]").forEach((btn) => {
      btn.addEventListener("click", () => {
        newTarget = btn.dataset.stTarget as NewTarget;
        openPopover = null;
        mountedStageKey = "";
        renderNewComposerStage(snap, headEl, leftEl, mainEl, false);
      });
    });

    mainEl.querySelector("#st-new-gemini-send")?.addEventListener("click", () => {
      const input = mainEl.querySelector<HTMLTextAreaElement>("#st-new-input");
      void ctx.sendGeminiWeb(input?.value || "");
    });

    mainEl.querySelector("#st-new-cx-policy")?.addEventListener("change", (e) => {
      newCodexPolicy = (e.target as HTMLSelectElement).value as typeof newCodexPolicy;
    });
    mainEl.querySelector("#st-new-cx-model")?.addEventListener("change", (e) => {
      newCodexModel = (e.target as HTMLSelectElement).value;
      const effSel = mainEl.querySelector("#st-new-cx-effort") as HTMLSelectElement | null;
      const effList = getCodexEfforts(snap, newCodexModel, newCodexEffort ?? snap.settings.reasoningEffort);
      const nextEff = effList.includes(newCodexEffort ?? snap.settings.reasoningEffort)
        ? (newCodexEffort ?? snap.settings.reasoningEffort)
        : effList.includes("high")
          ? "high"
          : effList[0] || "high";
      newCodexEffort = nextEff;
      if (effSel) effSel.innerHTML = renderEffortOptionsHtml(effList, nextEff, ctx.esc);
    });
    mainEl.querySelector("#st-new-cx-effort")?.addEventListener("change", (e) => {
      newCodexEffort = (e.target as HTMLSelectElement).value;
    });
    mainEl.querySelector("#st-new-cx-ov")?.addEventListener("change", (e) => {
      newCodexTargetOv = (e.target as HTMLSelectElement).value;
    });

    const popFolder = mainEl.querySelector("#st-pop-folder") as HTMLElement;
    const popResume = mainEl.querySelector("#st-pop-resume") as HTMLElement;
    const popOvResume = mainEl.querySelector("#st-pop-ov-resume") as HTMLElement;
    const popProxy = mainEl.querySelector("#st-pop-proxy") as HTMLElement;
    const popOvNew = mainEl.querySelector("#st-pop-ov-new") as HTMLElement;
    const popCodexNew = mainEl.querySelector("#st-pop-codex-new") as HTMLElement;

    const closePops = () => {
      popFolder.classList.add("hidden");
      popResume.classList.add("hidden");
      popOvResume.classList.add("hidden");
      popProxy.classList.add("hidden");
      popOvNew.classList.add("hidden");
      popCodexNew.classList.add("hidden");
    };
    mainEl.querySelector("#st-clear-ov-resume-banner")?.addEventListener("click", () => {
      newResumeAgyConv = null;
      mountedStageKey = "";
      renderNewComposerStage(snap, headEl, leftEl, mainEl, false);
    });
    mainEl.querySelector("#st-btn-ov-resume")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = openPopover !== "ov-resume";
      closePops();
      openPopover = willOpen ? "ov-resume" : null;
      if (!willOpen) return;
      popOvResume.classList.remove("hidden");
      const latest = ctx.getSnapshot() || snap;
      const localConvs = latest.agyConversations || [];
      const mountedByConvId = new Map<string, OverseerThread>();
      for (const t of latest.overseerThreads || []) {
        if (t.conversationId) mountedByConvId.set(t.conversationId, t);
      }
      const renderOvResumeList = (q: string) => {
        const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
        const filtered = terms.length
          ? localConvs.filter((c) => {
              const hay = `${c.title} ${c.id} ${c.modifiedAt || ""}`.toLowerCase();
              return terms.every((term) => hay.includes(term));
            })
          : localConvs;
        const listEl = popOvResume.querySelector("#st-ov-resume-list") as HTMLElement | null;
        if (!listEl) return;
        if (!localConvs.length) {
          listEl.innerHTML = `<div style="font-size:11.5px; color:var(--st-faint); padding:6px 2px">重启 Bridge 后此处自动列出本机 agy 对话；当前可直接粘贴 ID 或点击对话中的「接续对话」按钮。</div>`;
          return;
        }
        if (!filtered.length) {
          listEl.innerHTML = `<div style="font-size:11.5px; color:var(--st-faint); padding:6px 2px">无匹配的本地 Antigravity 对话</div>`;
          return;
        }
        listEl.innerHTML = filtered
          .slice(0, 35)
          .map((c) => {
            const mounted = mountedByConvId.get(c.id);
            const activeCls = newResumeAgyConv?.id === c.id ? " active" : "";
            return `<button type="button" class="st-pop-row${activeCls}" data-st-ov-res-id="${ctx.esc(c.id)}" data-st-ov-res-title="${ctx.esc(c.title)}" title="${ctx.esc(c.id)}">
              <span class="truncate">${ctx.esc(c.title)}</span>
              <span style="font-size:11px; color:var(--st-faint); flex:0 0 auto">${
                mounted ? `已在 ${ctx.esc(mounted.id)}` : ctx.esc(c.modifiedAt || c.size || c.id.slice(0, 8))
              }</span>
            </button>`;
          })
          .join("");
        listEl.querySelectorAll<HTMLElement>("[data-st-ov-res-id]").forEach((row) => {
          row.addEventListener("click", () => {
            const cid = row.dataset.stOvResId || "";
            const title = row.dataset.stOvResTitle || cid.slice(0, 8);
            const mounted = mountedByConvId.get(cid);
            if (mounted) {
              openPopover = null;
              openOverseerThread(mounted.id);
              ctx.showToast(`已切换到关联主控对话 ${mounted.id} · ${mounted.title}`);
              return;
            }
            newResumeAgyConv = { id: cid, title };
            openPopover = null;
            mountedStageKey = "";
            renderNewComposerStage(latest, headEl, leftEl, mainEl, false);
          });
        });
      };
      popOvResume.innerHTML = `
        <div class="st-pop-head">
          <span>续接本机 Antigravity 对话</span>
          ${newResumeAgyConv ? `<button type="button" id="st-clear-ov-resume" class="st-text-action">切回全新</button>` : ""}
        </div>
        <div class="row" style="gap:6px; margin-bottom:6px">
          <input id="st-ov-resume-id-inp" class="st-search-input mono grow" value="${ctx.esc(newResumeAgyConv?.id || "")}" placeholder="粘贴 conversation ID（如 11111111-...）" />
          <button type="button" id="st-ov-resume-id-apply" class="st-outline-btn" style="padding:4px 9px; flex:0 0 auto">挂载</button>
        </div>
        ${localConvs.length ? `<input id="st-ov-resume-search" class="st-search-input" style="margin-bottom:6px" placeholder="搜索本机 Antigravity 对话标题 / 日期 / ID…" />` : ""}
        <div id="st-ov-resume-list" style="max-height:240px; overflow:auto"></div>
      `;
      renderOvResumeList("");
      popOvResume.querySelector("#st-clear-ov-resume")?.addEventListener("click", () => {
        newResumeAgyConv = null;
        openPopover = null;
        mountedStageKey = "";
        renderNewComposerStage(latest, headEl, leftEl, mainEl, false);
      });
      popOvResume.querySelector("#st-ov-resume-search")?.addEventListener("input", (ev) => {
        renderOvResumeList((ev.target as HTMLInputElement).value);
      });
      const applyManualId = () => {
        const cid = ((popOvResume.querySelector("#st-ov-resume-id-inp") as HTMLInputElement | null)?.value || "").trim();
        if (!cid) {
          newResumeAgyConv = null;
        } else {
          const mounted = mountedByConvId.get(cid);
          if (mounted) {
            openPopover = null;
            openOverseerThread(mounted.id);
            ctx.showToast(`已切换到关联主控对话 ${mounted.id} · ${mounted.title}`);
            return;
          }
          const matched = localConvs.find((c) => c.id === cid);
          newResumeAgyConv = { id: cid, title: matched?.title || cid.slice(0, 8) };
        }
        openPopover = null;
        mountedStageKey = "";
        renderNewComposerStage(latest, headEl, leftEl, mainEl, false);
      };
      popOvResume.querySelector("#st-ov-resume-id-apply")?.addEventListener("click", applyManualId);
      popOvResume.querySelector("#st-ov-resume-id-inp")?.addEventListener("keydown", (ev) => {
        if ((ev as KeyboardEvent).key === "Enter") {
          ev.preventDefault();
          applyManualId();
        }
      });
    });
    bindOverseerConfigPopover({
      triggerBtn: mainEl.querySelector("#st-new-ov-cfg") as HTMLElement | null,
      popEl: popOvNew,
      closeOthers: closePops,
      getModel: () => newOvModel ?? getSavedOverseerModel(ctx.getSnapshot() || snap),
      getMode: () => newOvMode,
      onChangeModel: (id, label) => {
        newOvModel = id;
        cacheLocalOverseerPrefs(id, undefined);
        const el = mainEl.querySelector("#st-new-ov-cfg-label");
        if (el) el.textContent = formatOverseerCfgChip(ctx.getSnapshot() || snap, id, newOvMode);
        void persistSettingsQuietly({ overseerModel: id }, `主控已设为 ${label}`);
      },
      onChangeMode: (m) => {
        newOvMode = m;
        const el = mainEl.querySelector("#st-new-ov-cfg-label");
        if (el) el.textContent = formatOverseerCfgChip(ctx.getSnapshot() || snap, newOvModel ?? getSavedOverseerModel(ctx.getSnapshot() || snap), m);
      },
    });
    bindCodexConfigPopover(mainEl.querySelector("#st-new-ov-codex") as HTMLElement | null, popCodexNew, closePops);

    mainEl.querySelector("#st-btn-folder")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = openPopover !== "folder";
      closePops();
      openPopover = willOpen ? "folder" : null;
      if (!willOpen) return;
      popFolder.classList.remove("hidden");
      popFolder.innerHTML = `
        <div class="st-pop-head">
          <span>工作目录</span>
          ${ctx.isDesktop() ? `<button type="button" id="st-pick-dir-native" class="st-text-action strong">浏览文件夹…</button>` : ""}
        </div>
        <input id="st-manual-dir" class="st-search-input mono" value="${ctx.esc(newCwd)}" placeholder="输入完整目录路径，回车确认" />
        ${recentDirs
          .map(
            (d) => `<button type="button" class="st-pop-row" data-st-dir="${ctx.esc(d)}" title="${ctx.esc(d)}">
              <span class="truncate">${ctx.esc(baseFolder(d))}</span>
              <span class="mono truncate" style="font-size:11px; color:var(--st-faint); max-width:200px">${ctx.esc(d)}</span>
            </button>`
          )
          .join("")}
      `;
      popFolder.querySelector("#st-pick-dir-native")?.addEventListener("click", async () => {
        const res = await ctx.pickDirectory(newCwd || undefined);
        if (!res.canceled && res.path) {
          newCwd = res.path;
          openPopover = null;
          mountedStageKey = "";
          renderNewComposerStage(snap, headEl, leftEl, mainEl, false);
        }
      });
      popFolder.querySelector("#st-manual-dir")?.addEventListener("keydown", (ev) => {
        const ke = ev as KeyboardEvent;
        if (ke.key === "Enter") {
          newCwd = (ke.target as HTMLInputElement).value.trim();
          openPopover = null;
          mountedStageKey = "";
          renderNewComposerStage(snap, headEl, leftEl, mainEl, false);
        }
      });
      popFolder.querySelectorAll<HTMLElement>("[data-st-dir]").forEach((row) => {
        row.addEventListener("click", () => {
          newCwd = row.dataset.stDir || "";
          openPopover = null;
          mountedStageKey = "";
          renderNewComposerStage(snap, headEl, leftEl, mainEl, false);
        });
      });
    });

    mainEl.querySelector("#st-btn-resume")?.addEventListener("click", async (e) => {
      e.stopPropagation();
      const willOpen = openPopover !== "resume";
      closePops();
      openPopover = willOpen ? "resume" : null;
      if (!willOpen) return;
      popResume.classList.remove("hidden");
      if (!historyLoaded) {
        popResume.innerHTML = `<div style="font-size:12px; color:var(--st-faint); padding:6px">加载本地会话…</div>`;
        await loadHistory();
      }
      const avail = historyItems.filter((s) => s.available);
      const buckets = bucketByFolder(avail, (s) => s.cwd, (s) => s.updatedAt);
      popResume.innerHTML = `
        <div class="st-pop-head">
          <span>续接本地 Codex 对话</span>
          ${newResumeThread ? `<button type="button" id="st-clear-resume" class="st-text-action">切回新线程</button>` : ""}
        </div>
        ${
          buckets.length
            ? buckets
                .map(
                  (b, i) => `
                <details class="st-folder" data-fk="res-${ctx.esc(b.key)}"${i < 2 || normFolder(newCwd) === b.key ? " open" : ""}>
                  <summary class="st-folder-head" title="${ctx.esc(b.path)}">
                    <span class="st-folder-caret">▸</span>
                    <span class="truncate">${ctx.esc(b.name)}</span>
                    <span class="st-folder-count">${b.items.length}</span>
                  </summary>
                  <div class="st-folder-items">
                    ${b.items
                      .map((s) => {
                        const lease = ctx.getThreadLease(s.id);
                        const boundOrders = findOrdersUsingThread(ctx.getSnapshot() || snap, s.id);
                        const boundTag = boundOrders.length ? `已绑 ${boundOrders.map((o) => o.id).slice(0, 2).join("/")}` : "";
                        return `<button type="button" class="st-pop-row" data-st-res="${ctx.esc(s.id)}"${lease ? " disabled" : ""}>
                          <span class="truncate">${ctx.esc(s.title || s.id)}</span>
                          <span style="font-size:11px; color:${boundTag ? "#d97706" : "var(--st-faint)"}; flex:0 0 auto">${lease ? "占用中" : boundTag || ctx.fmtRelTime(s.updatedAt)}</span>
                        </button>`;
                      })
                      .join("")}
                  </div>
                </details>`
                )
                .join("")
            : `<div style="font-size:12px; color:var(--st-faint); padding:6px">暂无可续接的本地对话</div>`
        }
      `;
      popResume.querySelector("#st-clear-resume")?.addEventListener("click", () => {
        newResumeThread = null;
        openPopover = null;
        mountedStageKey = "";
        renderNewComposerStage(snap, headEl, leftEl, mainEl, false);
      });
      popResume.querySelectorAll<HTMLElement>("[data-st-res]").forEach((row) => {
        row.addEventListener("click", () => {
          const hit = historyItems.find((s) => s.id === row.dataset.stRes) || null;
          newResumeThread = hit;
          if (hit?.cwd && !newCwd) newCwd = hit.cwd;
          openPopover = null;
          mountedStageKey = "";
          renderNewComposerStage(snap, headEl, leftEl, mainEl, false);
        });
      });
    });

    mainEl.querySelector("#st-btn-proxy")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = openPopover !== "proxy";
      closePops();
      openPopover = willOpen ? "proxy" : null;
      if (!willOpen) return;
      popProxy.classList.remove("hidden");
      popProxy.innerHTML = `
        <div class="st-pop-head">
          <span>HTTP / HTTPS 代理</span>
          <button type="button" id="st-proxy-preset" class="st-text-action strong mono">127.0.0.1:7890</button>
        </div>
        <div class="row" style="gap:6px">
          <input id="st-proxy-input" class="st-search-input mono grow" value="${ctx.esc(snap.settings.proxyUrl || "")}" placeholder="留空继承终端环境" />
          <button type="button" id="st-proxy-save" class="st-outline-btn" style="padding:4px 10px">保存</button>
        </div>
      `;
      const saveProxy = async (val: string) => {
        try {
          const next = await ctx.callServer<Snapshot>("app_update_settings", {
            session_id: ctx.getActiveSessionId(),
            scope: ctx.getScope(),
            selected_job_id: ctx.getSelectedJobId() || undefined,
            proxyUrl: val.trim(),
          });
          openPopover = null;
          mountedStageKey = "";
          ctx.applySnapshot(next);
          ctx.showToast(val.trim() ? `已保存代理 ${val.trim()}` : "已清空代理设置");
        } catch (err) {
          ctx.showToast(String(err), true);
        }
      };
      popProxy.querySelector("#st-proxy-preset")?.addEventListener("click", () => void saveProxy("http://127.0.0.1:7890"));
      popProxy.querySelector("#st-proxy-save")?.addEventListener("click", () => {
        const val = (popProxy.querySelector("#st-proxy-input") as HTMLInputElement).value;
        void saveProxy(val);
      });
    });

    mainEl.querySelector("#st-btn-new-send")?.addEventListener("click", () => void submitNewTask(snap));
  }

  async function submitNewTask(snap: Snapshot): Promise<void> {
    if (busySending) return;
    const inputEl = root.querySelector("#st-new-input") as HTMLTextAreaElement | null;
    const rawPrompt = (inputEl?.value ?? draftTexts.get("__new__") ?? "").trim();
    if (!rawPrompt) {
      ctx.showToast("请先输入指令", true);
      inputEl?.focus();
      return;
    }
    const confirmedCtrl: ActiveController = (ctx.getSnapshot() || snap).settings.activeController || "agy";
    if (newTarget === "overseer" && confirmedCtrl === "gemini") {
      await ctx.sendGeminiWeb(rawPrompt);
      return;
    }
    const slashGoal = extractSlashGoal(rawPrompt);
    const prompt = slashGoal ? slashGoal.prompt : rawPrompt;
    const effectiveGoalObj =
      slashGoal
        ? { goal: slashGoal.goalText, criteria: [] as string[] }
        : newGoalOn
          ? { goal: newGoalText.trim(), criteria: [] as string[] }
          : null;
    if (!newCwd.trim()) {
      ctx.showToast("请先选择工作目录", true);
      return;
    }
    busySending = true;
    const btn = root.querySelector("#st-btn-new-send") as HTMLButtonElement | null;
    if (btn) {
      btn.disabled = true;
      btn.classList.add("is-sending");
      btn.innerHTML = ICO.spinner;
    }
    try {
      if (newTarget === "overseer") {
        const chosenModel = (newOvModel ?? getSavedOverseerModel(snap)).trim();
        const effectivePrompt = wrapPromptWithGoal(prompt, effectiveGoalObj, "overseer");
        const resumeId = newResumeAgyConv?.id?.trim();
        const resumeTitle =
          newResumeAgyConv?.title && newResumeAgyConv.title !== resumeId?.slice(0, 8)
            ? newResumeAgyConv.title
            : undefined;
        const next = await ctx.callServer<Snapshot>("app_overseer_send", {
          session_id: ctx.getActiveSessionId(),
          scope: ctx.getScope(),
          selected_job_id: ctx.getSelectedJobId() || undefined,
          cwd: newCwd.trim(),
          prompt: effectivePrompt,
          mode: newOvMode,
          ...(resumeId ? { conversation_id: resumeId } : {}),
          ...(resumeTitle ? { title: resumeTitle } : {}),
          ...(chosenModel ? { model: chosenModel } : {}),
        });
        draftTexts.set("__new__", "");
        newGoalOn = false;
        newGoalText = "";
        newResumeAgyConv = null;
        creatingNew = false;
        mountedStageKey = "";
        lastStageContentKey = "";
        if (next.overseerThreads?.[0]) {
          const createdId = next.overseerThreads[0].id;
          ctx.setSelectedOverseerId(createdId);
          if (effectiveGoalObj) {
            saveGoal(goalKeyForOverseer(createdId), { goal: effectiveGoalObj.goal, criteria: [] });
          }
        }
        ctx.applySnapshot(next);
      } else {
        const latestSnap = ctx.getSnapshot() || snap;
        let resumeTid = newResumeThread?.id;
        let claimThreadOwner = false;
        if (resumeTid) {
          const competing = findOrdersUsingThread(latestSnap, resumeTid);
          if (competing.length > 0) {
            const existingOwner = latestSnap.codexThreadOwners?.[resumeTid] || null;
            const decision = await openSharedThreadChooserModal({
              mode: "dispatch",
              threadId: resumeTid,
              newOrderTitle: (effectiveGoalObj?.goal || prompt.split(/\r?\n/)[0]).slice(0, 72),
              competingOrders: competing,
              currentOwnerId: existingOwner,
              esc: ctx.esc,
            });
            if (decision.kind === "cancel") return;
            if (decision.kind === "use-other") {
              await assignSharedThreadOwner({
                threadId: resumeTid,
                workOrderId: decision.workOrderId,
                scope: ctx.getScope(),
                activeSessionId: ctx.getActiveSessionId(),
                selectedJobId: ctx.getSelectedJobId(),
                callServer: ctx.callServer,
                onApplied: (s) => {
                  if (s) ctx.applySnapshot(s);
                },
                showToast: ctx.showToast,
              });
              jumpToOrder(decision.workOrderId);
              return;
            }
            if (decision.kind === "use-fresh") {
              resumeTid = undefined;
            } else if (decision.kind === "use-current") {
              claimThreadOwner = true;
            }
          }
        }
        const sandbox: SandboxLevel = newCodexPolicy === "read-only" ? "read-only" : "workspace-write";
        const worktree = newCodexPolicy === "write-worktree";
        const chosenModel = (newCodexModel ?? snap.settings.model ?? "").trim();
        const chosenEffort = (newCodexEffort ?? snap.settings.reasoningEffort ?? "").trim();
        const effectivePrompt = wrapPromptWithGoal(prompt, effectiveGoalObj, "codex");
        let targetSid = ctx.getActiveSessionId();
        let createdOvId: string | undefined;
        if (newCodexTargetOv === "__new__") {
          const ovTitle = (effectiveGoalObj?.goal || prompt.split(/\r?\n/)[0]).slice(0, 96);
          const ovSnap = await ctx.callServer<Snapshot>("app_overseer_send", {
            scope: ctx.getScope(),
            cwd: newCwd.trim(),
            title: ovTitle,
            prompt: `[已同步提交关联 Codex 工单：${ovTitle}]\n${effectivePrompt}\n\n请先确认承接该议题，不要重复调用 codex_dispatch 建单，待关联工单完成后复核。`,
            mode: "auto",
            ...(getSavedOverseerModel(snap) ? { model: getSavedOverseerModel(snap) } : {}),
          });
          const created = ovSnap.overseerThreads?.[0];
          if (created) {
            targetSid = created.sessionId;
            createdOvId = created.id;
          }
        } else if (newCodexTargetOv && newCodexTargetOv !== "__none__") {
          const hitOv = (snap.overseerThreads || []).find((t) => t.id === newCodexTargetOv);
          if (hitOv) targetSid = hitOv.sessionId;
        }
        const next = await ctx.callServer<Snapshot>("app_dispatch_task", {
          session_id: targetSid,
          scope: ctx.getScope(),
          selected_job_id: ctx.getSelectedJobId() || undefined,
          prompt: effectivePrompt,
          cwd: newCwd.trim(),
          sandbox,
          worktree,
          ...(effectiveGoalObj?.goal ? { title: effectiveGoalObj.goal.slice(0, 100) } : {}),
          ...(chosenModel ? { model: chosenModel } : {}),
          ...(chosenEffort ? { reasoning_effort: chosenEffort } : {}),
          require_critique: true,
          resume_local_thread_id: resumeTid,
          ...(claimThreadOwner ? { claim_thread_owner: true } : {}),
          raiseCeilingIfNeeded: sandbox !== "read-only" && snap.settings.sandbox === "read-only",
        });
        if (resumeTid && claimThreadOwner && next.workOrders?.[0]) {
          setLocalThreadOwner(resumeTid, next.workOrders[0].id);
        }
        draftTexts.set("__new__", "");
        newGoalOn = false;
        newGoalText = "";
        newCodexModel = null;
        newCodexEffort = null;
        newCodexTargetOv = "__none__";
        newResumeThread = null;
        creatingNew = false;
        if (createdOvId) {
          nav = "overseer";
          ctx.setSelectedOverseerId(createdOvId);
        } else {
          nav = "orders";
          orderSubtab = "chat";
        }
        mountedStageKey = "";
        lastStageContentKey = "";
        if (next.workOrders?.[0]) {
          const woId = next.workOrders[0].id;
          ctx.setSelectedOrderId(woId);
          if (next.workOrders[0].jobId) ctx.setSelectedJobId(next.workOrders[0].jobId);
          if (effectiveGoalObj) {
            saveGoal(goalKeyForOrder(woId), { goal: effectiveGoalObj.goal, criteria: [] });
          }
        }
        ctx.applySnapshot(next);
      }
    } catch (err) {
      ctx.showToast(String(err), true);
    } finally {
      busySending = false;
      const latest = ctx.getSnapshot();
      if (latest) render(latest, false);
    }
  }

  function renderThinkingBarHtml(opts: {
    label: string;
    startedAt?: string;
    steps?: string[];
    abortAttr: string;
  }): string {
    const startMs = opts.startedAt ? Date.parse(opts.startedAt) : NaN;
    const hasTimer = Number.isFinite(startMs);
    const durText = hasTimer ? ctx.fmtDurationMs(Math.max(0, Date.now() - startMs)) : "";
    const trail = (opts.steps || []).filter(Boolean).slice(-3);
    return `
      <div class="st-live" data-st-live-box="1">
        <div class="st-live-row">
          <div class="st-live-main">
            <span class="st-think-dots" aria-hidden="true"><i></i><i></i><i></i></span>
            <span class="st-shimmer-text truncate">${ctx.esc(opts.label)}</span>
          </div>
          <div class="st-live-right">
            ${hasTimer ? `<span class="st-live-time mono" data-live-since="${startMs}">${ctx.esc(durText)}</span>` : ""}
            <button type="button" class="st-text-action danger" ${opts.abortAttr}>停止</button>
          </div>
        </div>
        ${
          trail.length > 1
            ? `<div class="st-live-steps">
                ${trail.map((line) => `<div class="st-live-step">${ctx.esc(line)}</div>`).join("")}
               </div>`
            : ""
        }
      </div>
    `;
  }

  function renderTurnMetaHtml(parts: Array<{ text: string; liveSince?: number }>): string {
    const valid = parts.filter((p) => p.text);
    if (!valid.length) return "";
    return `<span class="mono">${valid
      .map((p) =>
        p.liveSince !== undefined && Number.isFinite(p.liveSince)
          ? `<span data-live-since="${p.liveSince}">${ctx.esc(p.text)}</span>`
          : ctx.esc(p.text)
      )
      .join(" · ")}</span>`;
  }

  function renderQueueTrayHtml(qKey: string, isRunning: boolean): string {
    const list = getQueue(qKey);
    if (!list.length) return "";
    const paused = getQueuePauseReason(qKey);
    const mode = getQueueSendMode();
    const modeHint = mode === "merge" ? "结束后自动合并为 1 轮发送" : "结束后按顺序逐条发送";
    return `
      <div class="st-queue-tray">
        <div class="st-queue-head${paused ? " paused" : ""}">
          <span>${paused ? ctx.esc(paused) : `待发队列 (${list.length}) · ${modeHint}`}</span>
          <div class="row" style="gap:2px">
            <button type="button" class="st-q-btn" data-st-q-mode="1" title="切换续发模式：合并成一轮综合理解 vs 按顺序逐条发">${mode === "merge" ? "合并发" : "逐条发"}</button>
            ${list.length >= 2 ? `<button type="button" class="st-q-btn strong" data-st-q-steer-all="1" title="${isRunning ? "立即中断当前轮，并将全部排队想法合并成 1 轮引导" : "将全部排队想法合并成 1 轮立即发送"}">${isRunning ? "合并引导" : "合并发送"}</button>` : ""}
            ${paused ? `<button type="button" class="st-q-btn strong" data-st-q-resume="1">继续自动发送</button>` : ""}
            <button type="button" class="st-q-btn" data-st-q-clear="1">清空</button>
          </div>
        </div>
        ${list
          .map(
            (item, i) => `
          <div class="st-queue-item">
            <span class="st-queue-idx mono">${i + 1}</span>
            <span class="st-queue-text truncate" title="${ctx.esc(item.prompt)}">${ctx.esc(item.prompt)}</span>
            <div class="st-queue-acts">
              <button type="button" class="st-q-btn strong" data-st-q-steer="${ctx.esc(item.id)}" title="${isRunning ? "立即中断当前轮，并切入这条引导指令" : "立即发送这条消息"}">${isRunning ? "立即引导" : "立即发送"}</button>
              <button type="button" class="st-q-btn" data-st-q-edit="${ctx.esc(item.id)}">编辑</button>
              <button type="button" class="st-q-btn danger" data-st-q-del="${ctx.esc(item.id)}" title="移除">×</button>
            </div>
          </div>`
          )
          .join("")}
      </div>
    `;
  }

  function bindQueueTray(container: HTMLElement, qKey: string, inputSelector: string, draftKey: string): void {
    container.querySelector("[data-st-q-mode]")?.addEventListener("click", () => {
      const next = getQueueSendMode() === "merge" ? "serial" : "merge";
      setQueueSendMode(next);
      ctx.showToast(next === "merge" ? "已切回「合并发」：等待期间多条想法合为同一轮综合处理" : "已切换为「逐条发」：按顺序依次触发每一轮");
      lastStageContentKey = "";
      const latest = ctx.getSnapshot();
      if (latest) render(latest, true);
    });
    container.querySelector("[data-st-q-steer-all]")?.addEventListener("click", () => {
      void ctx.steerQueue(qKey, { mergeAll: true });
    });
    container.querySelector("[data-st-q-resume]")?.addEventListener("click", () => {
      void ctx.resumeQueueAndDrain(qKey);
    });
    container.querySelector("[data-st-q-clear]")?.addEventListener("click", () => {
      clearQueue(qKey);
      lastStageContentKey = "";
      const latest = ctx.getSnapshot();
      if (latest) render(latest, false);
    });
    container.querySelectorAll<HTMLElement>("[data-st-q-steer]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.dataset.stQSteer) void ctx.steerQueue(qKey, { itemId: btn.dataset.stQSteer });
      });
    });
    container.querySelectorAll<HTMLElement>("[data-st-q-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.stQEdit;
        if (!id) return;
        const removed = removeQueuedMessage(qKey, id);
        if (!removed) return;
        draftTexts.set(draftKey, removed.prompt);
        const inp = container.querySelector(inputSelector) as HTMLTextAreaElement | null;
        if (inp) {
          inp.value = removed.prompt;
          inp.style.height = "auto";
          inp.style.height = `${Math.min(140, Math.max(44, inp.scrollHeight))}px`;
          inp.focus();
        }
        lastStageContentKey = "";
        const latest = ctx.getSnapshot();
        if (latest) render(latest, true);
      });
    });
    container.querySelectorAll<HTMLElement>("[data-st-q-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.stQDel;
        if (!id) return;
        removeQueuedMessage(qKey, id);
        lastStageContentKey = "";
        const latest = ctx.getSnapshot();
        if (latest) render(latest, true);
      });
    });
  }

    let advisorTimer = 0;
    let activeHandoffDraft: HandoffDraftState | null = null;

    function bindStudioHandoffLinks(container: HTMLElement): void {
      container.querySelectorAll<HTMLElement>("[data-hoff-jump-id]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const targetId = btn.dataset.hoffJumpId || "";
          const kind = btn.dataset.hoffJumpKind;
          if (!targetId) return;
          const latest = ctx.getSnapshot();
          if (!latest) return;
          if (kind === "codex") {
            nav = "orders";
            creatingNew = false;
            orderSubtab = "chat";
            ctx.setSelectedOrderId(targetId);
            const hit = latest.workOrders.find((o) => o.id === targetId);
            if (hit?.jobId) ctx.setSelectedJobId(hit.jobId);
          } else {
            nav = "overseer";
            creatingNew = false;
            ctx.setSelectedOverseerId(targetId);
          }
          mountedStageKey = "";
          lastStageContentKey = "";
          render(latest, false);
        });
      });
    }

    function renderAndBindStudioHandoff(slotEl: HTMLElement | null, sourceKey: string, snap: Snapshot): void {
      if (!slotEl) return;
      const draft = activeHandoffDraft && activeHandoffDraft.sourceKey === sourceKey ? activeHandoffDraft : null;
      slotEl.innerHTML = renderInlineHandoffCardHtml(draft, snap, ctx.esc);
      if (!draft) return;

      slotEl.querySelector("[data-hoff-cancel]")?.addEventListener("click", () => {
        activeHandoffDraft = null;
        slotEl.innerHTML = "";
      });
      slotEl.querySelectorAll<HTMLElement>("[data-hoff-split-mode]").forEach((tab) => {
        tab.addEventListener("click", () => {
          if (!activeHandoffDraft || activeHandoffDraft.sourceKey !== sourceKey) return;
          activeHandoffDraft.splitMode = tab.dataset.hoffSplitMode === "with-work-order" ? "with-work-order" : "overseer-only";
          renderAndBindStudioHandoff(slotEl, sourceKey, ctx.getSnapshot() || snap);
        });
      });
      slotEl.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("[data-hoff-field]").forEach((el) => {
        const field = el.dataset.hoffField;
        const onChange = () => {
          if (!activeHandoffDraft || activeHandoffDraft.sourceKey !== sourceKey) return;
          if (field === "title") activeHandoffDraft.title = el.value;
          else if (field === "prompt") activeHandoffDraft.prompt = el.value;
          else if (field === "carryContext") activeHandoffDraft.carryContext = (el as HTMLInputElement).checked;
          else if (field === "resumeAgyConversationId") {
            activeHandoffDraft.resumeAgyConversationId = el.value;
            const hit = (ctx.getSnapshot()?.agyConversations || snap.agyConversations || []).find((c) => c.id === el.value);
            if (hit && !activeHandoffDraft.title.trim()) activeHandoffDraft.title = hit.title;
            renderAndBindStudioHandoff(slotEl, sourceKey, ctx.getSnapshot() || snap);
          } else if (field === "policy") activeHandoffDraft.policy = el.value as HandoffDraftState["policy"];
          else if (field === "model") {
            activeHandoffDraft.model = el.value;
            const effSel = slotEl.querySelector<HTMLSelectElement>('[data-hoff-field="effort"]');
            if (effSel) {
              const effList = getCodexEfforts(ctx.getSnapshot() || snap, el.value, activeHandoffDraft.effort);
              const nextEff = effList.includes(activeHandoffDraft.effort) ? activeHandoffDraft.effort : effList.includes("high") ? "high" : effList[0] || "high";
              activeHandoffDraft.effort = nextEff;
              effSel.innerHTML = renderEffortOptionsHtml(effList, nextEff, ctx.esc);
              effSel.value = nextEff;
            }
          } else if (field === "effort") activeHandoffDraft.effort = el.value;
          else if (field === "targetOverseer") activeHandoffDraft.targetOverseer = el.value;
          else if (field === "resumeThreadId") activeHandoffDraft.resumeThreadId = el.value;
        };
        el.addEventListener("input", onChange);
        el.addEventListener("change", onChange);
      });

      slotEl.querySelectorAll<HTMLElement>("[data-hoff-submit]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          if (!activeHandoffDraft || activeHandoffDraft.submitting) return;
          const rawMode = btn.dataset.hoffSubmit;
          const mode: "overseer" | "draft" | "dispatch" =
            rawMode === "overseer" ? "overseer" : rawMode === "dispatch" ? "dispatch" : "draft";
          activeHandoffDraft.submitting = true;
          renderAndBindStudioHandoff(slotEl, sourceKey, ctx.getSnapshot() || snap);
          try {
            const latestSnap = ctx.getSnapshot() || snap;
            const res = await executeLinkedHandoff({
              draft: activeHandoffDraft,
              mode,
              snap: latestSnap,
              scope: ctx.getScope(),
              callServer: ctx.callServer,
              overseerModel: getSavedOverseerModel(latestSnap) || undefined,
            });
            activeHandoffDraft = null;
            slotEl.innerHTML = "";
            if (res.newOverseerId) {
              nav = "overseer";
              creatingNew = false;
              ctx.setSelectedOverseerId(res.newOverseerId);
            } else if (res.newWorkOrderId) {
              nav = "orders";
              creatingNew = false;
              orderSubtab = "chat";
              ctx.setSelectedOrderId(res.newWorkOrderId);
            }
            mountedStageKey = "";
            lastStageContentKey = "";
            ctx.applySnapshot(res.snapshot);
            const parts = [res.newOverseerId ? `新对话 ${res.newOverseerId}` : "", res.newWorkOrderId ? `关联工单 ${res.newWorkOrderId}` : ""].filter(Boolean);
            ctx.showToast(`✨ 已分出并连接：${parts.join(" · ")}`);
          } catch (err) {
            if (activeHandoffDraft) activeHandoffDraft.submitting = false;
            ctx.showToast(String(err), true);
            renderAndBindStudioHandoff(slotEl, sourceKey, ctx.getSnapshot() || snap);
          }
        });
      });
    }

    function openStudioHandoffCard(opts: {
      slotEl: HTMLElement | null;
      sourceKey: string;
      sourceLabel: string;
      cwd: string;
      title?: string;
      prompt?: string;
      splitMode?: "overseer-only" | "with-work-order";
      targetOverseer?: string;
      resumeThreadId?: string;
      snap: Snapshot;
    }): void {
      activeHandoffDraft = {
        sourceKey: opts.sourceKey,
        sourceLabel: opts.sourceLabel,
        cwd: opts.cwd || newCwd || "",
        title: (opts.title || "").trim(),
        prompt: (opts.prompt || "").trim(),
        splitMode: opts.splitMode || (opts.sourceKey.startsWith("OV:") ? "overseer-only" : "with-work-order"),
        carryContext: true,
        resumeAgyConversationId: "",
        policy: opts.snap.settings.sandbox === "read-only" ? "read-only" : "write-worktree",
        model: opts.snap.settings.model || "",
        effort: opts.snap.settings.reasoningEffort || "high",
        targetOverseer: opts.targetOverseer || "__new__",
        resumeThreadId: opts.resumeThreadId || "",
        submitting: false,
      };
      renderAndBindStudioHandoff(opts.slotEl, opts.sourceKey, opts.snap);
      const focusEl =
        opts.slotEl?.querySelector<HTMLElement>(activeHandoffDraft.title ? '[data-hoff-field="prompt"]' : '[data-hoff-field="title"]');
      focusEl?.focus();
    }

    function buildStudioSiblings(snap: Snapshot, role: "overseer" | "codex"): SiblingThreadCandidate[] {
      if (role === "overseer") {
        return (snap.overseerThreads || []).map((t) => ({
          id: t.id,
          kind: "overseer" as const,
          title: t.title,
          cwd: t.cwd,
          corpusText: [t.turns[0]?.prompt || "", t.turns[t.turns.length - 1]?.prompt || ""].join("\n"),
        }));
      }
      return (snap.workOrders || [])
        .filter((o) => o.status !== "cancelled" && o.status !== "draft")
        .map((o) => ({
          id: o.id,
          kind: "codex" as const,
          title: o.title,
          cwd: o.cwd,
          corpusText: [o.goal || "", o.prompt.slice(0, 400)].join("\n"),
        }));
    }

    function updateStudioAdvisor(opts: {
      slotEl: HTMLElement | null;
      role: "overseer" | "codex";
      snap: Snapshot;
      currentId: string;
      currentTitle: string;
      currentCwd: string;
      currentCorpusText: string;
      turnCount: number;
      totalTokens?: number;
      contextPercent?: number;
      canCompact?: boolean;
      lastAssistantResponse?: string | null;
      draftText: string;
    }): void {
      const { slotEl } = opts;
      if (!slotEl) return;
      const advKey = `${opts.role}:${opts.currentId}`;
      const evalInput = {
        role: opts.role,
        currentId: opts.currentId,
        currentTitle: opts.currentTitle,
        currentCwd: opts.currentCwd,
        currentCorpusText: opts.currentCorpusText,
        turnCount: opts.turnCount,
        totalTokens: opts.totalTokens,
        contextPercent: opts.contextPercent,
        canCompact: opts.canCompact,
        lastAssistantResponse: opts.lastAssistantResponse,
        draftText: opts.draftText,
        siblings: buildStudioSiblings(opts.snap, opts.role),
      };
      const advice = evaluateThreadSwitchAdvice(evalInput, { manualOpen: isThreadAdviceExpanded(advKey) });
      const badge = getThreadAdviceBadge(evalInput);
      const toggleBtn = root.querySelector(opts.role === "overseer" ? "#st-ov-adv-btn" : "#st-wo-adv-btn") as HTMLButtonElement | null;
      if (toggleBtn) {
        toggleBtn.classList.toggle("has-notice", badge.hasNotice);
        toggleBtn.classList.toggle("active", Boolean(advice));
        toggleBtn.setAttribute("aria-expanded", advice ? "true" : "false");
        toggleBtn.title = badge.title;
        toggleBtn.innerHTML = `${badge.hasNotice ? `<span class="st-adv-dot" aria-hidden="true"></span>` : ""}<span>${ctx.esc(badge.label)}</span>`;
      }
      slotEl.innerHTML = renderThreadAdviceHtml(advice, ctx.esc);
      slotEl.querySelectorAll<HTMLElement>("[data-tadv-action]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const action = btn.dataset.tadvAction;
          const latestSnap = ctx.getSnapshot() || opts.snap;
          const liveInp = root.querySelector(opts.role === "overseer" ? "#st-ov-input" : "#st-wo-input") as HTMLTextAreaElement | null;
          const curDraft = (liveInp?.value ?? draftTexts.get(opts.currentId) ?? "").trim();
          if (action === "dismiss") {
            setThreadAdviceExpanded(advKey, false);
            if (btn.dataset.tadvDismiss) dismissThreadAdvice(btn.dataset.tadvDismiss);
            slotEl.innerHTML = "";
            if (toggleBtn) {
              toggleBtn.classList.remove("active");
              toggleBtn.setAttribute("aria-expanded", "false");
            }
          } else if (action === "ask-btw") {
            const q = extractSlashBtw(curDraft) || curDraft;
            if (!q) return;
            setThreadAdviceExpanded(advKey, false);
            if (toggleBtn) {
              toggleBtn.classList.remove("active");
              toggleBtn.setAttribute("aria-expanded", "false");
            }
            if (liveInp) {
              liveInp.value = "";
              liveInp.style.height = "44px";
            }
            draftTexts.set(opts.currentId, "");
            slotEl.innerHTML = "";
            if (opts.role === "overseer") {
              ctx.openBtwDrawer(
                {
                  key: `OV:${opts.currentId}`,
                  target: "overseer",
                  title: `${opts.currentId} · ${opts.currentTitle}`,
                  overseerThreadId: opts.currentId,
                  cwd: opts.currentCwd,
                },
                q,
                true
              );
            } else {
              const woHit = latestSnap.workOrders.find((o) => o.id === opts.currentId);
              const jobHit = woHit?.jobId ? latestSnap.jobs.find((j) => j.jobId === woHit.jobId) : undefined;
              ctx.openBtwDrawer(
                {
                  key: `WO:${opts.currentId}`,
                  target: "codex",
                  title: `${opts.currentId} · ${opts.currentTitle}`,
                  workOrderId: opts.currentId,
                  threadId: jobHit?.threadId || woHit?.resumeLocalThreadId,
                  cwd: opts.currentCwd,
                  supportsNativeFork: latestSnap.codexCapabilities?.forkBtw,
                },
                q,
                true
              );
            }
          } else if (action === "compact-thread") {
            if (opts.role === "codex") void ctx.compactWorkOrder(opts.currentId);
          } else if (action === "switch-existing") {
            const targetId = btn.dataset.tadvTarget || "";
            if (!targetId) return;
            if (curDraft) {
              draftTexts.set(opts.currentId, "");
              const prevTargetDraft = (draftTexts.get(targetId) || "").trim();
              draftTexts.set(targetId, prevTargetDraft ? `${prevTargetDraft}\n${curDraft}` : curDraft);
            }
            if (opts.role === "overseer") {
              nav = "overseer";
              creatingNew = false;
              ctx.setSelectedOverseerId(targetId);
            } else {
              nav = "orders";
              creatingNew = false;
              orderSubtab = "chat";
              ctx.setSelectedOrderId(targetId);
            }
            mountedStageKey = "";
            lastStageContentKey = "";
            render(latestSnap, false);
            ctx.showToast(curDraft ? `已带着草稿切换到 ${targetId}` : `已切换到 ${targetId}`);
          } else if (action === "open-new") {
            const carry = buildCarryNewPrompt({
              currentId: opts.currentId,
              currentTitle: opts.currentTitle,
              draftText: curDraft,
              suggestedTitle: btn.dataset.tadvTitle || undefined,
            });
            if (curDraft) {
              draftTexts.set(opts.currentId, "");
              if (liveInp) {
                liveInp.value = "";
                liveInp.style.height = "44px";
              }
            }
            const hSlot = root.querySelector(opts.role === "overseer" ? "#st-ov-handoff" : "#st-wo-handoff") as HTMLElement | null;
            openStudioHandoffCard({
              slotEl: hSlot,
              sourceKey: `${opts.role === "overseer" ? "OV" : "WO"}:${opts.currentId}`,
              sourceLabel: `${opts.currentId} · ${opts.currentTitle}`,
              cwd: opts.currentCwd,
              title: btn.dataset.tadvTitle || (curDraft ? curDraft.split(/\r?\n/)[0].slice(0, 72) : ""),
              prompt: curDraft || carry,
              snap: latestSnap,
            });
            setThreadAdviceExpanded(advKey, false);
            if (toggleBtn) {
              toggleBtn.classList.remove("active");
              toggleBtn.setAttribute("aria-expanded", "false");
            }
            slotEl.innerHTML = "";
          }
        });
      });
    }

  function renderOverseerStage(
    snap: Snapshot,
    thread: OverseerThread,
    headEl: HTMLElement,
    leftEl: HTMLElement,
    mainEl: HTMLElement,
    preserve: boolean
  ): void {
    const activeCtrl: ActiveController = snap.settings.activeController || "agy";
    const isGeminiCtrl = activeCtrl === "gemini";
    const regProjects = snap.registeredProjects?.length ? snap.registeredProjects : ["bridge-smoke"];
    const stageKey = `OV:${thread.id}:${activeCtrl}`;
    const qKey = queueKeyForOverseer(thread.id);
    const gKey = goalKeyForOverseer(thread.id);
    const activeGoal = getGoal(gKey);
    const linkedOrders = (snap.workOrders || []).filter((o) => o.sessionId === thread.sessionId);
    const lastTurn = thread.turns[thread.turns.length - 1];
    const contentKey = `${thread.id}:${thread.status}:${thread.updatedAt}:${thread.turns.length}:${lastTurn?.response?.length || 0}:${lastTurn?.steps?.length || 0}:${thread.tokenUsage?.totalTokens || 0}:${linkedOrders.map((o) => `${o.id}:${o.status}`).join(",")}:${queueSignature(qKey)}:${goalSignature(gKey)}:${scheduledRetrySignature(qKey)}:${handoffLinksSignature(stageKey, thread.id, "overseer")}:${snap.quotaSummary?.updatedAt || ""}:${snap.settings.model}:${snap.settings.reasoningEffort}:${snap.settings.sandbox}`;

    headEl.classList.remove("bare");
    leftEl.innerHTML = `
      <div class="st-crumb">
        <span class="st-crumb-folder">${ctx.esc(baseFolder(thread.cwd))} /</span>
        <span class="st-crumb-title" title="${ctx.esc(thread.title)}">${ctx.esc(thread.title)}</span>
      </div>
    `;

    if (preserve && mountedStageKey === stageKey && lastStageContentKey === contentKey) return;

    const jobsById = new Map((snap.jobs || []).map((j) => [j.jobId, j]));
    const isRunning = thread.status === "running";
    const reviewingOrders = linkedOrders.filter((o) => o.status === "reviewing");

    const linkedHtml = linkedOrders.length
      ? `<div class="st-linked-bar">
          <span>关联工单</span>
          ${linkedOrders
            .map((wo) => {
              const linked = wo.jobId ? jobsById.get(wo.jobId) : undefined;
              const tok = ctx.getPairedWorkOrderUsage(wo, linked);
              return `<button type="button" class="st-linked-item${wo.status === "draft" ? " draft" : ""}" data-st-jump-wo="${ctx.esc(wo.id)}">
                <span class="st-dot ${dotTone(wo.status)}"></span>
                <span class="mono">${ctx.esc(wo.id)}</span>
                <span>${ctx.esc(woStatusShort(wo.status))}</span>
                ${tok ? `<span class="mono" style="color:var(--st-faint)">${ctx.fmtTokens(tok.totalTokens)}</span>` : ""}
              </button>`;
            })
            .join("")}
          ${
            !isRunning && reviewingOrders.length
              ? `<button type="button" id="st-ov-review-btn" class="st-text-action strong" style="margin-left:auto">通知主控复核</button>`
              : ""
          }
        </div>`
      : "";

    const turnsHtml = thread.turns
      .map((turn, idx) => {
        const turnRunning = turn.status === "running";
        const startMs = Date.parse(turn.startedAt);
        const dur = turnRunning
          ? ctx.fmtDurationMs(Math.max(0, Date.now() - startMs))
          : turn.finishedAt
            ? ctx.fmtDurationMs(Math.max(0, Date.parse(turn.finishedAt) - startMs))
            : "";
        const metaHtml = renderTurnMetaHtml([
          { text: turn.tokenUsage ? `${ctx.fmtTokens(turn.tokenUsage.totalTokens)} tok` : "" },
          { text: dur, liveSince: turnRunning ? startMs : undefined },
          { text: turn.steps?.length ? `${turn.steps.length} 步` : "" },
        ]);
        const liveLabel = turn.steps?.[turn.steps.length - 1] || (turn.response ? "正在生成回复…" : "正在思考并编排…");
        return `
          <div class="st-turn" data-turn-anchor="${idx}">
            <div class="st-user-msg">${ctx.esc(turn.prompt)}</div>
            <div class="st-assistant">
              <div class="st-assistant-head">
                <span class="st-dot ${dotTone(turn.status)}"></span>
                <span class="st-assistant-name">Antigravity</span>
                ${metaHtml}
              </div>
              ${turn.error ? `<div class="st-err">${ctx.esc(turn.error)}</div>` : ""}
              ${
                turnRunning
                  ? renderThinkingBarHtml({
                      label: liveLabel,
                      startedAt: turn.startedAt,
                      steps: turn.steps,
                      abortAttr: `data-st-ov-abort="1"`,
                    })
                  : ""
              }
              ${turn.response ? `<div class="st-prose${turnRunning ? " is-streaming" : ""}">${ctx.renderMarkdown(stripThreadSuggestionMarker(turn.response))}</div>` : ""}
              ${
                !turnRunning && turn.steps?.length
                  ? `<details class="st-steps-toggle">
                      <summary>过程记录 (${turn.steps.length})</summary>
                      <div class="st-steps-body">${turn.steps.map((s) => `<div>${ctx.esc(s)}</div>`).join("")}</div>
                    </details>`
                  : ""
              }
            </div>
          </div>
        `;
      })
      .join("");

    const ovMetaParts = [
      thread.id,
      thread.mode,
      thread.model || "",
      thread.effort ? `effort:${thread.effort}` : "",
      thread.tokenUsage ? `${ctx.fmtTokens(thread.tokenUsage.totalTokens)} tok` : "",
    ].filter(Boolean);
    const bodyInner = isGeminiCtrl ? "<bridge-gemini-replies></bridge-gemini-replies>" : `
      <div class="st-meta-bar">
        <span class="mono">${ctx.esc(ovMetaParts.join(" · "))}</span>
        <div class="row" style="gap:6px">
          <button type="button" id="st-ov-split" class="st-text-action strong" title="从当前对话分出一个独立的新对话（可仅建新主控、接续本机对话，或同步提 Codex 工单）">↗ 分出新对话</button>
          <button type="button" id="st-ov-del" class="st-text-action danger"${isRunning ? " disabled title=\"运行中，请先中断再删除\"" : " title=\"删除主控对话（可选择是否保留关联工单与被控会话）\""}>删除</button>
        </div>
      </div>
      ${renderHandoffLinksBarHtml({ sourceKey: stageKey, targetId: thread.id, kind: "overseer", esc: ctx.esc })}
      ${linkedHtml}
      ${turnsHtml}
    `;

    const activeOvMode: OverseerMode = ovModeMap.get(thread.id) || thread.mode;
    const activeOvModel = ovModelMap.has(thread.id) ? ovModelMap.get(thread.id)! : (thread.model || getSavedOverseerModel(snap));
    const ovGoalOn = isGoalEnabled(gKey);
    const ovQueueHtml = renderQueueTrayHtml(qKey, isRunning);
    const ovQguardHtml = isRunning
      ? ""
      : renderQuotaBannerHtml({
          role: "overseer",
          targetKey: qKey,
          snap,
          activeOvModel,
          lastError: lastTurn?.status === "failed" ? lastTurn.error : null,
          canRetryLast: Boolean(lastTurn?.prompt),
          esc: ctx.esc,
        });
    const ovActionHtml = isGeminiCtrl
      ? `<div class="st-gemini-actions">
           ${geminiMentionButtonHtml}
           <button type="button" id="st-ov-gemini-send" data-gemini-send${ctx.geminiCanSend() ? "" : " disabled"} class="st-gemini-btn primary">发送到 Gemini</button>
         </div>`
      : isRunning
      ? `<div class="st-send-group">
           <button type="button" id="st-ov-stop" class="st-stop-mini" title="停止当前轮">${ICO.stop}</button>
           <button type="button" id="st-ov-send" class="st-send-btn" title="回车加入待发队列（Ctrl+Enter 立即打断并引导）">${ICO.send}</button>
         </div>`
      : `<button type="button" id="st-ov-send" class="st-send-btn${busySending ? " is-sending" : ""}"${busySending ? " disabled" : ""} title="发送">${busySending ? ICO.spinner : ICO.send}</button>`;

    const existingBody = mountedStageKey === stageKey ? (mainEl.querySelector(".st-stage-body") as HTMLElement | null) : null;
    if (existingBody) {
      const prevTop = existingBody.scrollTop;
      const nearBottom = existingBody.scrollHeight - existingBody.scrollTop - existingBody.clientHeight < 64;
      const measure = existingBody.querySelector(".st-measure") as HTMLElement;
      if (!isGeminiCtrl || !measure.querySelector("bridge-gemini-replies")) measure.innerHTML = bodyInner;
      existingBody.scrollTop = nearBottom && isRunning ? existingBody.scrollHeight : prevTop;
      const qSlot = mainEl.querySelector("#st-ov-queue-slot") as HTMLElement | null;
      if (qSlot) qSlot.innerHTML = ovQueueHtml;
      const qgSlot = mainEl.querySelector("#st-ov-qguard") as HTMLElement | null;
      if (qgSlot) qgSlot.innerHTML = ovQguardHtml;
      const ovLabel = mainEl.querySelector("#st-ov-cfg-label");
      if (ovLabel) ovLabel.textContent = formatOverseerCfgChip(snap, activeOvModel, activeOvMode);
      const cxLabel = mainEl.querySelector("#st-ov-codex-label");
      if (cxLabel) cxLabel.textContent = formatCodexCfgChip(snap);
      const gBtn = mainEl.querySelector("#st-ov-goal-btn");
      gBtn?.classList.toggle("active", ovGoalOn);
      const gSlot = mainEl.querySelector("#st-ov-goal-dock") as HTMLElement | null;
      if (gSlot && !(document.activeElement && gSlot.contains(document.activeElement))) {
        gSlot.innerHTML = renderGoalDockHtml(ovGoalOn, activeGoal?.goal || "", "st-ov-goal-input", `data-st-ov-goal-off="1"`);
      }
      const statusSlot = mainEl.querySelector("#st-ov-composer-status") as HTMLElement | null;
      if (statusSlot) {
        statusSlot.innerHTML = isRunning
          ? `<span class="st-composer-live"><span class="st-think-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="st-shimmer-text">Enter 排队 · Ctrl+Enter 引导</span></span>`
          : `<span style="font-size:12px; color:var(--st-faint)">Enter 发送</span>`;
      }
      const actSlot = mainEl.querySelector("#st-ov-send-slot") as HTMLElement | null;
      if (actSlot) actSlot.innerHTML = ovActionHtml;
    } else {
      mountedStageKey = stageKey;
      mainEl.innerHTML = `
        ${isGeminiCtrl ? geminiWorkspaceStart : ""}
        <div class="turn-stage-split">
          <div class="st-stage-body"><div class="st-measure">${bodyInner}</div></div>
          ${isGeminiCtrl ? "" : '<aside class="turn-rail" id="st-ov-turn-rail"></aside>'}
        </div>
        <div class="st-composer-dock">
          <div class="st-composer">
            <div id="st-pop-ov-thread" class="st-popover hidden"></div>
            <div id="st-pop-codex-ov" class="st-popover hidden"></div>
            <div id="st-ov-qguard" class="qguard-slot">${ovQguardHtml}</div>
            <div id="st-ov-handoff" class="hoff-slot"></div>
            <div id="st-ov-advisor" class="tadv-slot"></div>
            <div id="st-ov-queue-slot">${ovQueueHtml}</div>
            <div id="st-ov-goal-dock">${isGeminiCtrl ? "" : renderGoalDockHtml(ovGoalOn, activeGoal?.goal || "", "st-ov-goal-input", `data-st-ov-goal-off="1"`)}</div>
            ${isGeminiCtrl ? "" : "<bridge-project-relay></bridge-project-relay>"}
            <textarea id="st-ov-input" ${isGeminiCtrl ? "data-gemini-draft" : ""} class="st-composer-input" rows="2" placeholder="${
              isGeminiCtrl
                ? "告诉 Gemini 你想达成什么…"
                : "继续向主控发令（思考中按 Enter 自动排队，Ctrl+Enter 立即打断并引导）…"
            }">${ctx.esc(isGeminiCtrl ? "" : draftTexts.get(thread.id) || "")}</textarea>
            <div class="st-composer-bar">
              <div class="st-composer-left">
                ${
                  isGeminiCtrl
                    ? ""
                    : `<button type="button" id="st-ov-cfg-btn" class="st-chip-btn has-val" data-st-pop-trigger="overseer" title="配置 Antigravity 主控模型、推理强度与权限">
                  <span id="st-ov-cfg-label" class="truncate">${ctx.esc(formatOverseerCfgChip(snap, activeOvModel, activeOvMode))}</span>
                </button>
                <button type="button" id="st-ov-codex-cfg" class="st-chip-btn has-val" data-st-pop-trigger="codex" title="配置主控派发 Codex 被控端时使用的模型与推理强度">
                  <span id="st-ov-codex-label" class="truncate">${ctx.esc(formatCodexCfgChip(snap))}</span>
                </button>
                <button type="button" id="st-ov-goal-btn" class="st-goal-toggle${ovGoalOn ? " active" : ""}" title="开关 Goal 模式：启用时主控会汇总你说的话并以 /goal 发给 Codex">
                  ${ICO.target}<span>Goal</span>
                </button>
                <button type="button" id="st-ov-btw-btn" class="st-btw-btn" title="打开 /btw 临时侧栏速问（也可直接在输入框打 /btw 问题）">/btw</button>
                <button type="button" id="st-ov-switch-btn" class="st-btw-btn accent" title="从当前对话分出新对话（可仅建新主控、接续本机对话，或同时提 Codex 工单）">↗ 分出新对话</button>
                <button type="button" id="st-ov-adv-btn" class="st-adv-toggle" aria-expanded="false" title="点击调出或收起当前对话轮次与分话建议"><span>${thread.turns.length > 0 ? `${thread.turns.length}轮` : "状态"}</span></button>
                <span id="st-ov-composer-status">${
                  isRunning
                    ? `<span class="st-composer-live"><span class="st-think-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="st-shimmer-text">Enter 排队 · Ctrl+Enter 引导</span></span>`
                    : `<span style="font-size:12px; color:var(--st-faint)">Enter 发送</span>`
                }</span>`
                }
              </div>
              <div id="st-ov-send-slot">${ovActionHtml}</div>
            </div>
          </div>
        </div>
        ${isGeminiCtrl ? geminiWorkspaceEnd : ""}
      `;
      const popOvThread = mainEl.querySelector("#st-pop-ov-thread") as HTMLElement | null;
      const popCodexOv = mainEl.querySelector("#st-pop-codex-ov") as HTMLElement | null;
      const closeOvPops = () => {
        popOvThread?.classList.add("hidden");
        popCodexOv?.classList.add("hidden");
      };
      mainEl.querySelector("#st-ov-goal-btn")?.addEventListener("click", () => {
        const nowOn = toggleGoalEnabled(gKey);
        ctx.showToast(nowOn ? "Goal 模式已开启（发消息时将汇总并以 /goal 派发给 Codex）" : "Goal 模式已关闭");
        lastStageContentKey = "";
        const latest = ctx.getSnapshot();
        if (latest) render(latest, true);
      });
      mainEl.querySelector("#st-ov-btw-btn")?.addEventListener("click", () => {
        const cur = ctx.getSnapshot()?.overseerThreads?.find((t) => t.id === thread.id) || thread;
        ctx.toggleBtwDrawer({
          key: `OV:${cur.id}`,
          target: "overseer",
          title: `${cur.id} · ${cur.title}`,
          overseerThreadId: cur.id,
          cwd: cur.cwd,
        });
      });
      mainEl.querySelector("#st-ov-switch-btn")?.addEventListener("click", () => {
        const latest = ctx.getSnapshot() || snap;
        const cur = latest.overseerThreads?.find((t) => t.id === thread.id) || thread;
        const hSlot = mainEl.querySelector("#st-ov-handoff") as HTMLElement | null;
        if (activeHandoffDraft?.sourceKey === `OV:${cur.id}`) {
          activeHandoffDraft = null;
          if (hSlot) hSlot.innerHTML = "";
          return;
        }
        const curText = ((mainEl.querySelector("#st-ov-input") as HTMLTextAreaElement | null)?.value || "").trim();
        openStudioHandoffCard({
          slotEl: hSlot,
          sourceKey: `OV:${cur.id}`,
          sourceLabel: `${cur.id} · ${cur.title}`,
          cwd: cur.cwd,
          title: curText ? curText.split(/\r?\n/)[0].slice(0, 72) : "",
          prompt: curText,
          snap: latest,
        });
      });
      mainEl.querySelector("#st-ov-adv-btn")?.addEventListener("click", () => {
        const latest = ctx.getSnapshot() || snap;
        const cur = latest.overseerThreads?.find((t) => t.id === thread.id) || thread;
        const advSlot = mainEl.querySelector("#st-ov-advisor") as HTMLElement | null;
        const advKey = `overseer:${cur.id}`;
        const activeDismiss = advSlot?.querySelector<HTMLElement>("[data-tadv-dismiss]")?.dataset.tadvDismiss || "";
        if (isThreadAdviceExpanded(advKey)) {
          setThreadAdviceExpanded(advKey, false);
        } else if (advSlot?.querySelector(".tadv-banner")) {
          setThreadAdviceExpanded(advKey, false);
          if (activeDismiss) dismissThreadAdvice(activeDismiss);
        } else {
          setThreadAdviceExpanded(advKey, true);
        }
        const lt = cur.turns[cur.turns.length - 1];
        updateStudioAdvisor({
          slotEl: advSlot,
          role: "overseer",
          snap: latest,
          currentId: cur.id,
          currentTitle: cur.title,
          currentCwd: cur.cwd,
          currentCorpusText: [cur.title, ...cur.turns.slice(0, 2).map((t) => t.prompt), ...cur.turns.slice(-2).map((t) => t.prompt)].join("\n"),
          turnCount: cur.turns.length,
          totalTokens: cur.tokenUsage?.totalTokens,
          lastAssistantResponse: cur.status !== "running" && lt?.status === "completed" ? lt.response : null,
          draftText: (mainEl.querySelector("#st-ov-input") as HTMLTextAreaElement | null)?.value ?? draftTexts.get(cur.id) ?? "",
        });
      });
      bindOverseerConfigPopover({
        triggerBtn: mainEl.querySelector("#st-ov-cfg-btn") as HTMLElement | null,
        popEl: popOvThread,
        closeOthers: closeOvPops,
        getModel: () => ovModelMap.has(thread.id) ? ovModelMap.get(thread.id)! : (thread.model || getSavedOverseerModel(ctx.getSnapshot() || snap)),
        getMode: () => ovModeMap.get(thread.id) || thread.mode,
        onChangeModel: (id, label) => {
          ovModelMap.set(thread.id, id);
          cacheLocalOverseerPrefs(id, undefined);
          const curMode = ovModeMap.get(thread.id) || thread.mode;
          const el = mainEl.querySelector("#st-ov-cfg-label");
          if (el) el.textContent = formatOverseerCfgChip(ctx.getSnapshot() || snap, id, curMode);
          void persistSettingsQuietly({ overseerModel: id }, `主控已设为 ${label}`);
        },
        onChangeMode: (m) => {
          ovModeMap.set(thread.id, m);
          const curM = ovModelMap.has(thread.id) ? ovModelMap.get(thread.id)! : (thread.model || getSavedOverseerModel(ctx.getSnapshot() || snap));
          const el = mainEl.querySelector("#st-ov-cfg-label");
          if (el) el.textContent = formatOverseerCfgChip(ctx.getSnapshot() || snap, curM, m);
        },
      });
      bindCodexConfigPopover(mainEl.querySelector("#st-ov-codex-cfg") as HTMLElement | null, popCodexOv, closeOvPops);
      const inp = mainEl.querySelector("#st-ov-input") as HTMLTextAreaElement;
      const resize = () => {
        inp.style.height = "auto";
        inp.style.height = `${Math.min(140, Math.max(44, inp.scrollHeight))}px`;
      };
      resize();
      bindGoalPlanner(mainEl.querySelector("#st-ov-goal-btn"), inp, ctx, () => ({
        target: "overseer", cwd: thread.cwd, overseer_thread_id: thread.id,
        model: ovModelMap.get(thread.id) || thread.model || undefined,
      }));
      attachSlashMenu(inp, () => {
        const latest = ctx.getSnapshot() || snap;
        const cur = latest.overseerThreads?.find((t) => t.id === thread.id) || thread;
        const curOvModel = ovModelMap.has(cur.id) ? ovModelMap.get(cur.id)! : (cur.model || getSavedOverseerModel(latest));
        const diag = diagnoseQuota(latest, curOvModel);
        const goalOnNow = isGoalEnabled(goalKeyForOverseer(cur.id));
        const cmds: SlashCommandItem[] = [
          {
            id: "btw",
            command: "/btw",
            title: "临时侧栏速问",
            desc: "在右侧只读临时支线速答（不写入当前主对话历史）",
            badge: "输入问题回车",
            keywords: ["顺便", "侧栏", "side", "问"],
            onSelect: (ta) => fillSlashCommandText(ta, "/btw "),
          },
          {
            id: "goal",
            command: "/goal",
            title: "设定 Goal 目标模式",
            desc: "汇总零散意图并以 /goal 派发 Codex（启用原生 thread/goal/set）",
            badge: "输入目标回车",
            keywords: ["目标", "objective"],
            onSelect: (ta) => {
              if (!goalOnNow) saveGoal(goalKeyForOverseer(cur.id), { goal: "", criteria: [] });
              fillSlashCommandText(ta, "/goal ");
              lastStageContentKey = "";
              render(latest, true);
            },
          },
        ];
        if (goalOnNow) {
          cmds.push({
            id: "goal-off",
            command: "/goal-off",
            title: "关闭 Goal 模式",
            desc: "退出当前主控对话的 Goal 模式",
            badge: "立即执行",
            keywords: ["关闭目标", "退出"],
            onSelect: (ta) => {
              clearGoal(goalKeyForOverseer(cur.id));
              fillSlashCommandText(ta, "");
              ctx.showToast("Goal 模式已关闭");
              lastStageContentKey = "";
              render(latest, true);
            },
          });
        }
        if (cur.status === "running") {
          cmds.push({
            id: "steer",
            command: "/steer",
            title: "中途引导当前轮",
            desc: "立即中断当前思考并按新方向切入（等价于 Ctrl+Enter）",
            badge: "输入引导回车",
            keywords: ["引导", "打断", "改方向"],
            onSelect: (ta) => fillSlashCommandText(ta, "/steer "),
          });
        }
        cmds.push({
          id: "sol",
          command: "/sol",
          title: "指定本单用 GPT-6.2-Sol",
          desc: "在提示前插入「请用 gpt-6.2-sol 派发 Codex」省额度，不改全局默认",
          badge: "仅本单",
          keywords: ["省额", "模型", "codex"],
          onSelect: (ta) => fillSlashCommandText(ta, "这个任务用 gpt-6.2-sol（medium 推理）派给 Codex 就行："),
        });
        if (diag.fallbackOvModel) {
          const fb = diag.fallbackOvModel;
          const isToClaude = diag.altOvBucket === "claude_gpt";
          cmds.push({
            id: isToClaude ? "claude" : "gemini",
            command: isToClaude ? "/claude" : "/gemini",
            title: `切主控到 ${fb.label}`,
            desc: `切换到独立额度池（${isToClaude ? "Claude / GPT" : "Gemini"}），保留当前会话上下文`,
            badge: diag.altOv.minPercent !== null ? `剩 ${diag.altOv.minPercent}%` : "独立池",
            keywords: ["备用", "额度", "切池"],
            onSelect: (ta) => {
              ovModelMap.set(cur.id, fb.id);
              cacheLocalOverseerPrefs(fb.id, undefined);
              void persistSettingsQuietly({ overseerModel: fb.id }, `主控已切至 ${fb.label}`);
              fillSlashCommandText(ta, "");
              lastStageContentKey = "";
              render(latest, true);
            },
          });
        }
        cmds.push(
          {
            id: "switch",
            command: "/switch",
            title: "切换新对话并提新工单",
            desc: "在当前页直接填新工单，自动创建新对话并将新工单绑定连接过去",
            badge: "推荐 · 直连",
            keywords: ["切换对话", "新工单", "换对话", "handoff"],
            onSelect: (ta) => {
              fillSlashCommandText(ta, "");
              openStudioHandoffCard({
                slotEl: mainEl.querySelector("#st-ov-handoff"),
                sourceKey: `OV:${cur.id}`,
                sourceLabel: `${cur.id} · ${cur.title}`,
                cwd: cur.cwd,
                snap: latest,
              });
            },
          },
          {
            id: "new",
            command: "/new",
            title: "另开纯新对话",
            desc: "跳转到新建对话页面，另起干净主控对话",
            badge: "立即切换",
            keywords: ["新建", "新对话", "换话题"],
            onSelect: (ta) => {
              fillSlashCommandText(ta, "");
              creatingNew = true;
              newTarget = "overseer";
              newCwd = cur.cwd;
              mountedStageKey = "";
              lastStageContentKey = "";
              render(latest, false);
            },
          },
          {
            id: "quota",
            command: "/quota",
            title: "查看实时额度与 Token",
            desc: "展开主控 5h/周限额、Codex 周限额与重置倒计时",
            badge: "立即打开",
            keywords: ["额度", "余额", "token", "usage"],
            onSelect: (ta) => {
              fillSlashCommandText(ta, "");
              openPopover = "token";
              tokenPopPinned = true;
              renderTokenPopover(latest, "head");
            },
          }
        );
        return cmds;
      });
      inp.addEventListener("input", () => {
        if (!isGeminiCtrl) draftTexts.set(thread.id, inp.value);
        resize();
        window.clearTimeout(advisorTimer);
        advisorTimer = window.setTimeout(() => {
          const latest = ctx.getSnapshot() || snap;
          const cur = latest.overseerThreads?.find((t) => t.id === thread.id) || thread;
          const lt = cur.turns[cur.turns.length - 1];
          updateStudioAdvisor({
            slotEl: mainEl.querySelector("#st-ov-advisor"),
            role: "overseer",
            snap: latest,
            currentId: cur.id,
            currentTitle: cur.title,
            currentCwd: cur.cwd,
            currentCorpusText: [cur.title, ...cur.turns.slice(0, 2).map((t) => t.prompt), ...cur.turns.slice(-2).map((t) => t.prompt)].join("\n"),
            turnCount: cur.turns.length,
            totalTokens: cur.tokenUsage?.totalTokens,
            lastAssistantResponse: lt?.status === "completed" ? lt.response : null,
            draftText: inp.value,
          });
        }, 280);
      });
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          const cur = ctx.getSnapshot()?.overseerThreads?.find((t) => t.id === thread.id) || thread;
          void sendOverseerReply(cur, undefined, Boolean(e.ctrlKey || e.metaKey));
        }
      });
    }

    lastStageContentKey = contentKey;
    const ovOutlineItems: TurnOutlineItem[] = thread.turns.map((turn, idx) => ({
      index: idx,
      roundLabel: `#${idx + 1}`,
      prompt: turn.prompt,
      status: turn.status,
      meta: turn.tokenUsage ? ctx.fmtTokens(turn.tokenUsage.totalTokens) : ctx.fmtRelTime(turn.startedAt),
    }));
    mountOrUpdateTurnRail(
      mainEl.querySelector("#st-ov-turn-rail"),
      mainEl.querySelector(".st-stage-body"),
      ovOutlineItems,
      ctx.esc
    );
    bindStudioHandoffLinks(mainEl);
    renderAndBindStudioHandoff(mainEl.querySelector("#st-ov-handoff"), stageKey, snap);
    updateStudioAdvisor({
      slotEl: mainEl.querySelector("#st-ov-advisor"),
      role: "overseer",
      snap,
      currentId: thread.id,
      currentTitle: thread.title,
      currentCwd: thread.cwd,
      currentCorpusText: [thread.title, ...thread.turns.slice(0, 2).map((t) => t.prompt), ...thread.turns.slice(-2).map((t) => t.prompt)].join("\n"),
      turnCount: thread.turns.length,
      totalTokens: thread.tokenUsage?.totalTokens,
      lastAssistantResponse: !isRunning && lastTurn?.status === "completed" ? lastTurn.response : null,
      draftText: (mainEl.querySelector("#st-ov-input") as HTMLTextAreaElement | null)?.value ?? draftTexts.get(thread.id) ?? "",
    });
    const ovQgSlot = mainEl.querySelector("#st-ov-qguard") as HTMLElement | null;
    if (ovQgSlot) {
      ovQgSlot.querySelectorAll<HTMLElement>("[data-q-action]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const action = btn.dataset.qAction;
          const curThread = ctx.getSnapshot()?.overseerThreads?.find((t) => t.id === thread.id) || thread;
          const retryPrompt = curThread.turns[curThread.turns.length - 1]?.prompt;
          if (action === "switch-ov-fallback") {
            const nextModel = btn.dataset.qModel || "";
            if (!nextModel) return;
            cancelResetRetry(qKey);
            ovModelMap.set(thread.id, nextModel);
            cacheLocalOverseerPrefs(nextModel, undefined);
            const label = getOverseerModels(ctx.getSnapshot() || snap, nextModel).find((m) => m.id === nextModel)?.displayName || nextModel;
            void persistSettingsQuietly({ overseerModel: nextModel }, `主控已切换至备用池 ${label}`);
            lastStageContentKey = "";
            if (btn.dataset.qRetry === "1" && retryPrompt) {
              void sendOverseerReply(curThread, retryPrompt);
            } else {
              const latest = ctx.getSnapshot();
              if (latest) render(latest, true);
            }
          } else if (action === "retry-now") {
            cancelResetRetry(qKey);
            if (retryPrompt) void sendOverseerReply(curThread, retryPrompt);
          } else if (action === "schedule-retry") {
            const resetAt = btn.dataset.qReset || "";
            if (resetAt && retryPrompt) {
              scheduleResetRetry(qKey, resetAt, curThread.title, () => {
                const latestThread = ctx.getSnapshot()?.overseerThreads?.find((t) => t.id === thread.id) || curThread;
                void sendOverseerReply(latestThread, retryPrompt);
              });
              ctx.showToast("已定时：额度重置后自动重发上一条");
              lastStageContentKey = "";
              const latest = ctx.getSnapshot();
              if (latest) render(latest, true);
            }
          } else if (action === "cancel-schedule") {
            cancelResetRetry(qKey);
            ctx.showToast("已取消自动重试");
            lastStageContentKey = "";
            const latest = ctx.getSnapshot();
            if (latest) render(latest, true);
          } else if (action === "ov-direct-no-codex") {
            const inp = mainEl.querySelector("#st-ov-input") as HTMLTextAreaElement | null;
            const note = "Codex 额度已耗尽，请接下来由你（主控）直接读写文件、执行验证并汇报，不要再派发 Codex。";
            draftTexts.set(thread.id, note);
            if (inp) {
              inp.value = note;
              inp.focus();
            }
          } else if (action === "dismiss-warn") {
            if (btn.dataset.qDismiss) dismissQuotaWarning(btn.dataset.qDismiss);
            lastStageContentKey = "";
            const latest = ctx.getSnapshot();
            if (latest) render(latest, true);
          }
        });
      });
    }

    const doAbort = async () => {
      try {
        const next = await ctx.callServer<Snapshot>("app_overseer_abort", {
          session_id: ctx.getActiveSessionId(),
          scope: ctx.getScope(),
          selected_job_id: ctx.getSelectedJobId() || undefined,
          thread_id: thread.id,
        });
        lastStageContentKey = "";
        ctx.applySnapshot(next);
      } catch (err) {
        ctx.showToast(String(err), true);
      }
    };

    mainEl.querySelectorAll<HTMLElement>("[data-st-jump-wo]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.dataset.stJumpWo) jumpToOrder(btn.dataset.stJumpWo);
      });
    });
    mainEl.querySelector("#st-ov-review-btn")?.addEventListener("click", () => {
      const ids = reviewingOrders.map((o) => o.id).join("、");
      void sendOverseerReply(thread, `关联工单（${ids}）已完成，请独立核查 git diff、风险质疑与测试并向我汇报验收结论。`);
    });
    mainEl.querySelector("#st-ov-split")?.addEventListener("click", () => {
      const latestSnap = ctx.getSnapshot() || snap;
      const inp = mainEl.querySelector("#st-ov-input") as HTMLTextAreaElement | null;
      const curDraft = (inp?.value || "").trim();
      openStudioHandoffCard({
        slotEl: mainEl.querySelector("#st-ov-handoff"),
        sourceKey: stageKey,
        sourceLabel: `${thread.id} · ${thread.title}`,
        cwd: thread.cwd,
        title: curDraft ? curDraft.split(/\r?\n/)[0].slice(0, 72) : "",
        prompt: curDraft,
        splitMode: "overseer-only",
        snap: latestSnap,
      });
    });
    mainEl.querySelector("#st-ov-del")?.addEventListener("click", () => {
      const latestSnap = ctx.getSnapshot() || snap;
      openDeleteOverseerModal({
        thread,
        snap: latestSnap,
        scope: ctx.getScope(),
        activeSessionId: ctx.getActiveSessionId(),
        selectedJobId: ctx.getSelectedJobId(),
        esc: ctx.esc,
        callServer: ctx.callServer,
        showToast: ctx.showToast,
        onDeleted: (next) => {
          if (ctx.getSelectedOverseerId() === thread.id) ctx.setSelectedOverseerId(null);
          const curWo = ctx.getSelectedOrderId();
          if (curWo && !(next.workOrders || []).some((o) => o.id === curWo)) ctx.setSelectedOrderId(null);
          mountedStageKey = "";
          lastStageContentKey = "";
          ctx.applySnapshot(next);
        },
      });
    });
    mainEl.querySelectorAll("[data-st-ov-abort]").forEach((b) => b.addEventListener("click", () => void doAbort()));
    mainEl.querySelector("#st-ov-stop")?.addEventListener("click", () => void doAbort());
    mainEl.querySelector("#st-ov-gemini-send")?.addEventListener("click", () => {
      const input = mainEl.querySelector<HTMLTextAreaElement>("#st-ov-input");
      void ctx.sendGeminiWeb(input?.value || "");
    });
    mainEl.querySelector("#st-ov-send")?.addEventListener("click", () => {
      const cur = ctx.getSnapshot()?.overseerThreads?.find((t) => t.id === thread.id) || thread;
      void sendOverseerReply(cur);
    });
    bindQueueTray(mainEl, qKey, "#st-ov-input", thread.id);
    const ovGoalInp = mainEl.querySelector("#st-ov-goal-input") as HTMLInputElement | null;
    ovGoalInp?.addEventListener("input", () => {
      saveGoal(gKey, { goal: ovGoalInp.value });
    });
    mainEl.querySelector("[data-st-ov-goal-off]")?.addEventListener("click", () => {
      clearGoal(gKey);
      lastStageContentKey = "";
      const latest = ctx.getSnapshot();
      if (latest) render(latest, true);
    });
  }

  async function sendOverseerReply(thread: OverseerThread, overridePrompt?: string, forceSteer = false): Promise<void> {
    if (busySending) return;
    const inp = root.querySelector("#st-ov-input") as HTMLTextAreaElement | null;
    const rawPrompt = (overridePrompt ?? inp?.value ?? draftTexts.get(thread.id) ?? "").trim();
    if (!rawPrompt) return;
    const confirmedCtrl: ActiveController = ctx.getSnapshot()?.settings?.activeController || "agy";
    if (confirmedCtrl === "gemini") {
      await ctx.sendGeminiWeb(rawPrompt);
      return;
    }
    const switchIntent = overridePrompt === undefined ? extractSwitchIntent(rawPrompt) : null;
    if (switchIntent) {
      draftTexts.set(thread.id, "");
      if (inp) {
        inp.value = "";
        inp.style.height = "44px";
      }
      openStudioHandoffCard({
        slotEl: root.querySelector("#st-ov-handoff"),
        sourceKey: `OV:${thread.id}`,
        sourceLabel: `${thread.id} · ${thread.title}`,
        cwd: thread.cwd,
        title: switchIntent.title,
        prompt: switchIntent.prompt,
        snap: ctx.getSnapshot() || ({ settings: { sandbox: "read-only", model: "", reasoningEffort: "high" } } as Snapshot),
      });
      return;
    }
    const btwQuestion = overridePrompt === undefined ? extractSlashBtw(rawPrompt) : null;
    if (btwQuestion) {
      draftTexts.set(thread.id, "");
      if (inp) {
        inp.value = "";
        inp.style.height = "44px";
      }
      ctx.openBtwDrawer(
        {
          key: `OV:${thread.id}`,
          target: "overseer",
          title: `${thread.id} · ${thread.title}`,
          overseerThreadId: thread.id,
          cwd: thread.cwd,
        },
        btwQuestion,
        true
      );
      return;
    }
    const steerText = overridePrompt === undefined ? extractSlashSteer(rawPrompt) : null;
    const effectiveRaw = steerText || rawPrompt;
    const shouldForceSteer = forceSteer || Boolean(steerText);
    const gKey = goalKeyForOverseer(thread.id);
    const slashGoal = extractSlashGoal(effectiveRaw);
    if (slashGoal) {
      saveGoal(gKey, { goal: slashGoal.goalText, criteria: [] });
    }
    const cleanPrompt = slashGoal ? slashGoal.prompt : effectiveRaw;
    const activeGoal = isGoalEnabled(gKey) ? getGoal(gKey) : null;
    const prompt = activeGoal && thread.status !== "running" ? wrapPromptWithGoal(cleanPrompt, activeGoal, "overseer") : cleanPrompt;
    const mode = ovModeMap.get(thread.id) || thread.mode;
    const selModel = ovModelMap.has(thread.id) ? ovModelMap.get(thread.id)! : (thread.model || "");
    if (thread.status === "running") {
      const qKey = queueKeyForOverseer(thread.id);
      draftTexts.set(thread.id, "");
      if (inp && !overridePrompt) {
        inp.value = "";
        inp.style.height = "44px";
      }
      if (shouldForceSteer) {
        await ctx.steerQueue(qKey, { draft: { prompt, mode, model: selModel || undefined } });
        return;
      }
      enqueueMessage(qKey, { prompt, mode, model: selModel || undefined });
      ctx.showToast(`已入队（第 ${getQueue(qKey).length} 条），本轮结束后自动发给主控`);
      lastStageContentKey = "";
      const latest = ctx.getSnapshot();
      if (latest) render(latest, true);
      return;
    }
    busySending = true;
    const sendBtn = root.querySelector("#st-ov-send") as HTMLButtonElement | null;
    if (sendBtn) {
      sendBtn.disabled = true;
      sendBtn.classList.add("is-sending");
      sendBtn.innerHTML = ICO.spinner;
    }
    try {
      const next = await ctx.callServer<Snapshot>("app_overseer_send", {
        session_id: ctx.getActiveSessionId(),
        scope: ctx.getScope(),
        selected_job_id: ctx.getSelectedJobId() || undefined,
        thread_id: thread.id,
        prompt,
        mode,
        ...(selModel || thread.model ? { model: selModel } : {}),
      });
      draftTexts.set(thread.id, "");
      if (inp && !overridePrompt) {
        inp.value = "";
        inp.style.height = "44px";
      }
      lastStageContentKey = "";
      ctx.applySnapshot(next);
    } catch (err) {
      ctx.showToast(String(err), true);
    } finally {
      busySending = false;
      const latest = ctx.getSnapshot();
      if (latest) render(latest, false);
    }
  }

  function renderOrderStage(
    snap: Snapshot,
    wo: WorkOrder,
    headEl: HTMLElement,
    leftEl: HTMLElement,
    mainEl: HTMLElement,
    preserve: boolean
  ): void {
    const linkedSummary = wo.jobId ? snap.jobs.find((j) => j.jobId === wo.jobId) : undefined;
    const linkedJob: JobDetail | null = wo.jobId && snap.selectedJob?.jobId === wo.jobId ? snap.selectedJob : null;
    if (wo.jobId && wo.jobId !== ctx.getSelectedJobId()) {
      ctx.setSelectedJobId(wo.jobId);
      void ctx.refreshSnapshot(true);
    }

    const tok = ctx.getPairedWorkOrderUsage(wo, linkedJob, linkedSummary);
    const jobMeta = linkedJob || linkedSummary;
    const isRunning = jobMeta?.status === "running";
    const changedCount = linkedJob?.changedFiles?.length ?? 0;
    const threadId = jobMeta?.threadId || wo.resumeLocalThreadId;
    const extLease = threadId
      ? (snap.activeThreadLeases || []).find((l) => l.threadId === threadId && (!jobMeta?.jobId || l.jobId !== jobMeta.jobId))
      : undefined;

    headEl.classList.remove("bare");
    leftEl.innerHTML = `
      <div class="st-crumb">
        <span class="st-crumb-folder mono">${ctx.esc(wo.id)}</span>
        <span class="st-crumb-title" title="${ctx.esc(wo.title)}">${ctx.esc(wo.title)}</span>
      </div>
      ${
        wo.status !== "draft"
          ? `<div class="st-inline-tabs">
              <button type="button" class="st-inline-tab${orderSubtab === "chat" ? " active" : ""}" data-st-otab="chat">对话</button>
              <button type="button" class="st-inline-tab${orderSubtab === "diff" ? " active" : ""}" data-st-otab="diff">Diff${changedCount ? ` ${changedCount}` : ""}</button>
              <button type="button" class="st-inline-tab${orderSubtab === "trace" ? " active" : ""}" data-st-otab="trace">轨迹</button>
              <button type="button" class="st-inline-tab${orderSubtab === "spec" ? " active" : ""}" data-st-otab="spec">说明</button>
             </div>`
          : ""
      }
    `;
    leftEl.querySelectorAll<HTMLButtonElement>("[data-st-otab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        orderSubtab = btn.dataset.stOtab as OrderSubtab;
        lastStageContentKey = "";
        renderOrderStage(snap, wo, headEl, leftEl, mainEl, false);
        if (orderSubtab==="diff") void ctx.refreshSnapshot(false);
      });
    });

    if (wo.changeRequest) {
      mountedStageKey="CHANGE:"+wo.id;
      leftEl.querySelector(".st-inline-tabs")?.remove();
      renderChangeOrder(mainEl,wo,snap,ctx.callServer,ctx.applySnapshot);
      return;
    }
    if (wo.status === "draft") {
      const stageKey = `WO-DRAFT:${wo.id}`;
      const draftSig = `${wo.id}:${wo.updatedAt}:${sharedThreadSignature(snap, wo)}`;
      if (preserve && mountedStageKey === stageKey && lastStageContentKey === draftSig) return;
      mountedStageKey = stageKey;
      lastStageContentKey = draftSig;
      const draftModel = wo.model || snap.settings.model || "";
      const draftEffort = wo.reasoningEffort || snap.settings.reasoningEffort || "high";
      const draftModels = getCodexModels(snap, draftModel);
      const draftEfforts = getCodexEfforts(snap, draftModel, draftEffort);
      mainEl.innerHTML = `
        <div class="st-stage-body">
          <div class="st-measure st-draft-sheet">
            <div class="st-meta-bar">
              <span>待审草稿 · ${ctx.esc(wo.cwd)}</span>
              <div class="row" style="gap:6px">
                <button type="button" id="st-draft-cancel" class="st-text-action">取消工单</button>
                <button type="button" id="st-draft-delete" class="st-text-action danger">删除</button>
              </div>
            </div>
            ${renderSharedThreadBannerHtml(snap, wo, ctx.esc)}
            <div class="st-draft-field">
              <label class="st-draft-label">标题</label>
              <input id="st-draft-title" class="st-draft-input" value="${ctx.esc(wo.title)}" />
            </div>
            <div class="st-draft-field">
              <label class="st-draft-label">目标</label>
              <textarea id="st-draft-goal" class="st-draft-textarea" style="min-height:56px">${ctx.esc(wo.goal)}</textarea>
            </div>
            <div class="st-draft-field">
              <label class="st-draft-label">任务指令</label>
              <textarea id="st-draft-prompt" class="st-draft-textarea" style="min-height:110px">${ctx.esc(wo.prompt)}</textarea>
            </div>
            <div class="row-between" style="flex-wrap:wrap; gap:10px">
              <div class="row" style="gap:8px; flex-wrap:wrap">
                <select id="st-draft-sb" class="st-outline-btn">
                  <option value="read-only"${wo.sandbox === "read-only" ? " selected" : ""}>只读</option>
                  <option value="workspace-write"${wo.sandbox === "workspace-write" ? " selected" : ""}>可写</option>
                  <option value="danger-full-access"${wo.sandbox === "danger-full-access" ? " selected" : ""}>完全访问</option>
                </select>
                <select id="st-draft-model" class="st-outline-btn" title="Codex 模型">
                  ${renderModelOptionsHtml(draftModels, draftModel, "Codex 默认模型", ctx.esc)}
                </select>
                <select id="st-draft-effort" class="st-outline-btn" title="Codex 推理强度">
                  ${renderEffortOptionsHtml(draftEfforts, draftEffort, ctx.esc)}
                </select>
                <label class="check-row" style="font-size:12.5px"><input id="st-draft-wt" type="checkbox"${wo.worktree ? " checked" : ""} /> 独立 Worktree</label>
              </div>
              <button type="button" id="st-draft-approve" class="st-primary-btn">批准并派发</button>
            </div>
          </div>
        </div>
      `;
      mainEl.querySelector("#st-draft-model")?.addEventListener("change", (e) => {
        const m = (e.target as HTMLSelectElement).value;
        const effSel = mainEl.querySelector("#st-draft-effort") as HTMLSelectElement | null;
        if (!effSel) return;
        const effList = getCodexEfforts(snap, m, effSel.value);
        const nextEff = effList.includes(effSel.value) ? effSel.value : effList.includes("high") ? "high" : effList[0] || "high";
        effSel.innerHTML = renderEffortOptionsHtml(effList, nextEff, ctx.esc);
      });
      mainEl.querySelector("#st-draft-cancel")?.addEventListener("click", async () => {
        const next = await ctx.callServer<Snapshot>("app_update_work_order", {
          work_order_id: wo.id,
          session_id: wo.sessionId || ctx.getActiveSessionId(),
          scope: ctx.getScope(),
          status: "cancelled",
        });
        mountedStageKey = "";
        ctx.applySnapshot(next);
      });
      mainEl.querySelector("#st-draft-delete")?.addEventListener("click", () => {
        const latestSnap = ctx.getSnapshot() || snap;
        openDeleteWorkOrderModal({
          wo,
          snap: latestSnap,
          scope: ctx.getScope(),
          activeSessionId: ctx.getActiveSessionId(),
          selectedJobId: ctx.getSelectedJobId(),
          esc: ctx.esc,
          callServer: ctx.callServer,
          showToast: ctx.showToast,
          onDeleted: (next, info) => {
            if (ctx.getSelectedOrderId() === wo.id) ctx.setSelectedOrderId(null);
            if (info.deletedOverseer) {
              const curOv = ctx.getSelectedOverseerId();
              if (curOv && !(next.overseerThreads || []).some((t) => t.id === curOv)) {
                ctx.setSelectedOverseerId(null);
              }
            }
            mountedStageKey = "";
            lastStageContentKey = "";
            ctx.applySnapshot(next);
          },
        });
      });
      bindSharedThreadBanner(mainEl, {
        wo,
        scope: ctx.getScope(),
        activeSessionId: ctx.getActiveSessionId(),
        selectedJobId: ctx.getSelectedJobId(),
        callServer: ctx.callServer,
        onApplied: (next) => {
          lastStageContentKey = "";
          if (next) ctx.applySnapshot(next);
          else {
            const latest = ctx.getSnapshot();
            if (latest) render(latest, false);
          }
        },
        onJumpOrder: (id) => jumpToOrder(id),
        showToast: ctx.showToast,
      });
      mainEl.querySelector("#st-draft-approve")?.addEventListener("click", async () => {
        const latestSnap = ctx.getSnapshot() || snap;
        let claimThreadOwner = false;
        let detachSharedThread = false;
        const sharedGroup = getSharedThreadForOrder(latestSnap, wo);
        if (sharedGroup && sharedGroup.designatedOwnerId !== wo.id) {
          const decision = await openSharedThreadChooserModal({
            mode: "approve",
            threadId: sharedGroup.threadId,
            currentOrder: wo,
            competingOrders: sharedGroup.orders.filter((o) => o.id !== wo.id),
            currentOwnerId: sharedGroup.designatedOwnerId,
            esc: ctx.esc,
          });
          if (decision.kind === "cancel") return;
          if (decision.kind === "use-other") {
            await assignSharedThreadOwner({
              threadId: sharedGroup.threadId,
              workOrderId: decision.workOrderId,
              scope: ctx.getScope(),
              activeSessionId: ctx.getActiveSessionId(),
              selectedJobId: ctx.getSelectedJobId(),
              callServer: ctx.callServer,
              onApplied: (s) => {
                if (s) ctx.applySnapshot(s);
              },
              showToast: ctx.showToast,
            });
            jumpToOrder(decision.workOrderId);
            return;
          }
          if (decision.kind === "use-fresh") detachSharedThread = true;
          else claimThreadOwner = true;
        }
        const sb = (mainEl.querySelector("#st-draft-sb") as HTMLSelectElement).value as SandboxLevel;
        const chosenModel = (mainEl.querySelector("#st-draft-model") as HTMLSelectElement).value.trim();
        const chosenEffort = (mainEl.querySelector("#st-draft-effort") as HTMLSelectElement).value.trim();
        const next = await ctx.callServer<Snapshot>("app_approve_work_order", {
          work_order_id: wo.id,
          session_id: wo.sessionId || ctx.getActiveSessionId(),
          scope: ctx.getScope(),
          selected_job_id: ctx.getSelectedJobId() || undefined,
          title: (mainEl.querySelector("#st-draft-title") as HTMLInputElement).value.trim() || wo.title,
          goal: (mainEl.querySelector("#st-draft-goal") as HTMLTextAreaElement).value.trim(),
          prompt: (mainEl.querySelector("#st-draft-prompt") as HTMLTextAreaElement).value.trim() || wo.prompt,
          sandbox: sb,
          ...(chosenModel ? { model: chosenModel } : {}),
          ...(chosenEffort ? { reasoningEffort: chosenEffort } : {}),
          worktree: (mainEl.querySelector("#st-draft-wt") as HTMLInputElement).checked,
          raiseCeilingIfNeeded: sb !== "read-only" && snap.settings.sandbox === "read-only",
          ...(claimThreadOwner ? { claim_thread_owner: true } : {}),
          ...(detachSharedThread ? { detach_shared_thread: true } : {}),
        });
        if (sharedGroup && claimThreadOwner) setLocalThreadOwner(sharedGroup.threadId, wo.id);
        mountedStageKey = "";
        ctx.applySnapshot(next);
        ctx.showToast(`已批准并派发 ${wo.id}`);
      });
      return;
    }

    const stageKey = `WO:${wo.id}`;
    const woQKey = queueKeyForOrder(wo.id);
    const woGKey = goalKeyForOrder(wo.id);
    const woGoal = getGoal(woGKey);
    const contentKey = `${wo.id}:${wo.status}:${wo.updatedAt}:${orderSubtab}:${linkedJob?.updatedAt || ""}:${linkedJob?.eventCount || 0}:${linkedJob?.turns?.length || 0}:${tok?.totalTokens || 0}:${extLease ? 1 : 0}:${queueSignature(woQKey)}:${goalSignature(woGKey)}:${scheduledRetrySignature(woQKey)}:${handoffLinksSignature(stageKey, wo.id, "codex")}:${sharedThreadSignature(snap, wo)}:${snap.quotaSummary?.updatedAt || ""}`;
    if (preserve && mountedStageKey === stageKey && lastStageContentKey === contentKey) return;

    const turns = ctx.buildWorkOrderTurns(wo, linkedJob, tok);
    const metaModel = jobMeta?.model || wo.model || tok?.model || "";
    const metaEffort = jobMeta?.reasoningEffort || wo.reasoningEffort || "";
    const metaLine = [
      woStatusShort(wo.status),
      wo.sandbox === "read-only" ? "只读" : wo.sandbox === "workspace-write" ? "可写" : "完全访问",
      wo.worktree ? "worktree" : "",
      metaModel,
      metaEffort ? `推理:${metaEffort}` : "",
      tok ? `${ctx.fmtTokens(tok.totalTokens)} tok (缓存 ${ctx.fmtCacheRate(tok)})` : "",
      baseFolder(wo.cwd),
    ]
      .filter(Boolean)
      .join(" · ");

    let bodyHtml = "";
    if (orderSubtab === "chat") {
      bodyHtml = turns
        .map((turn, idx) => {
          const isLast = idx === turns.length - 1;
          const turnRunning = turn.status === "running";
          const startMs = Date.parse(turn.startedAt);
          const turnDur = turnRunning
            ? ctx.fmtDurationMs(Math.max(0, Date.now() - startMs))
            : turn.finishedAt
              ? ctx.fmtDurationMs(Math.max(0, Date.parse(turn.finishedAt) - startMs))
              : "";
          const turnTok = turn.tokenUsage || (turns.length === 1 ? tok : undefined);
          const hasCrit = Boolean(turn.critiqueExcerpt);
          const highlights = turn.critiqueExcerpt ? ctx.extractCritiqueHighlights(turn.critiqueExcerpt) : [];
          const cleanReply = turn.response ? (hasCrit ? ctx.stripCritiqueSection(turn.response) : turn.response) : "";
          const split = cleanReply ? ctx.splitMarkdownSections(cleanReply) : { lead: "", sections: [] };
          const longPrompt = turn.prompt.length > 260;

          const headMetaHtml = renderTurnMetaHtml([
            { text: `第 ${turn.round + 1} 轮` },
            { text: turnTok ? `${ctx.fmtTokens(turnTok.totalTokens)} tok` : "" },
            { text: turnDur, liveSince: turnRunning ? startMs : undefined },
            { text: turn.eventCount ? `${turn.eventCount} 步` : "" },
          ]);
          const liveSteps = (linkedJob?.recentEvents || [])
            .slice(-3)
            .map((ev) => `[${ev.type}] ${ev.text}`);
          const liveLabel = linkedJob?.lastEventText || (cleanReply ? "正在输出结论…" : "Codex 正在思考与执行…");

          return `
            <div class="st-turn" data-turn-anchor="${idx}">
              <div class="st-user-msg">
                ${
                  longPrompt
                    ? `${ctx.esc(ctx.extractLeadSentence(turn.prompt, 180))}
                       <details class="st-user-more">
                         <summary>展开完整指令</summary>
                         <div style="margin-top:6px">${ctx.esc(turn.prompt)}</div>
                       </details>`
                    : ctx.esc(turn.prompt)
                }
              </div>
              <div class="st-assistant">
                <div class="st-assistant-head">
                  <span class="st-dot ${dotTone(turn.status)}"></span>
                  <span class="st-assistant-name">Codex</span>
                  ${headMetaHtml}
                </div>
                ${isLast && linkedJob?.indeterminateMutation ? `<div class="st-err">引擎提交后断开，请先核查 git diff 再重试。</div>` : ""}
                ${turn.error ? `<div class="st-err">${ctx.esc(turn.error)}</div>` : ""}
                ${
                  turnRunning
                    ? renderThinkingBarHtml({
                        label: liveLabel,
                        startedAt: turn.startedAt,
                        steps: liveSteps,
                        abortAttr: `data-st-wo-abort="1"`,
                      })
                    : ""
                }
                ${
                  hasCrit && turn.critiqueExcerpt
                    ? `<div class="st-critique">
                        <div class="st-critique-title">方案质疑与风险</div>
                        ${highlights.length ? `<ul>${highlights.map((h) => `<li>${ctx.esc(h)}</li>`).join("")}</ul>` : ""}
                        <details class="st-steps-toggle">
                          <summary>完整原文</summary>
                          <div class="st-prose" style="margin-top:6px">${ctx.renderMarkdown(turn.critiqueExcerpt)}</div>
                        </details>
                      </div>`
                    : ""
                }
                ${
                  split.sections.length >= 2
                    ? `${split.lead ? `<div class="st-prose">${ctx.renderMarkdown(split.lead)}</div>` : ""}
                       <div class="st-sections">
                         ${split.sections
                           .map(
                             (sec) => `
                           <details class="st-section-item">
                             <summary>
                               <div class="st-section-title"><span>${ctx.esc(sec.title)}</span><span style="font-size:11.5px; color:var(--st-faint); font-weight:400">展开</span></div>
                               <div class="st-section-tldr">${ctx.esc(sec.tldr)}</div>
                             </summary>
                             <div class="st-section-body st-prose">${ctx.renderMarkdown(sec.body)}</div>
                           </details>`
                           )
                           .join("")}
                       </div>`
                    : cleanReply
                      ? `<div class="st-prose${turnRunning ? " is-streaming" : ""}">${ctx.renderMarkdown(cleanReply)}</div>`
                      : !turnRunning && !turn.error
                        ? `<div style="color:var(--st-faint); font-size:13px">${linkedJob ? (hasCrit ? "核心结论见上方风险提示。" : "无文本输出。") : "正在加载…"}</div>`
                        : ""
                }
              </div>
            </div>
          `;
        })
        .join("");
    } else if (orderSubtab === "diff") {
      const files = linkedJob?.changedFiles || [];
      bodyHtml = `
        <div style="font-size:12.5px; color:var(--st-muted)">${ctx.esc(linkedJob?.diffStat || (wo.sandbox === "read-only" ? "只读工单无代码写入。" : "暂无实时 worktree Diff。"))}</div>
        ${files.length ? `<div class="mono" style="font-size:12px; color:var(--st-muted)">${files.map((f) => `${ctx.esc(f.status)} ${ctx.esc(f.path)}`).join("<br/>")}</div>` : ""}
        ${linkedJob?.diffText ? `<div class="mono-block">${ctx.renderDiffHtml(linkedJob.diffText)}</div>` : ""}
      `;
    } else if (orderSubtab === "trace") {
      bodyHtml = linkedJob ? ctx.renderTraceTimelineHtml(linkedJob) : `<div style="color:var(--st-faint)">暂无执行轨迹</div>`;
    } else {
      bodyHtml = `
        ${wo.goal ? `<div><div class="st-draft-label">目标</div><div class="st-prose" style="margin-top:4px">${ctx.esc(wo.goal)}</div></div>` : ""}
        ${wo.scopeFiles.length ? `<div><div class="st-draft-label">范围</div><div class="mono" style="font-size:12px; margin-top:4px">${wo.scopeFiles.map((s) => ctx.esc(s)).join("<br/>")}</div></div>` : ""}
        ${wo.constraints.length ? `<div><div class="st-draft-label">约束</div><ul style="margin:4px 0 0; padding-left:18px">${wo.constraints.map((c) => `<li>${ctx.esc(c)}</li>`).join("")}</ul></div>` : ""}
        <div><div class="st-draft-label">完整指令</div><div class="mono-block" style="margin-top:4px">${ctx.esc(wo.prompt)}</div></div>
      `;
    }

    const woThreadId = jobMeta?.threadId || wo.resumeLocalThreadId;
    const canCompactWo = Boolean(woThreadId && !isRunning && !extLease && snap.codexCapabilities?.compact !== false);
    const innerHtml = `
      <div class="st-meta-bar">
        <span title="${ctx.esc(ctx.fmtUsageTooltip(tok))}">${ctx.esc(metaLine)}</span>
        <div class="row" style="gap:2px">
          ${canCompactWo ? `<button type="button" id="st-wo-compact" class="st-text-action" title="调用 Codex 原生 thread/compact/start 压缩当前线程上下文">压缩上下文</button>` : ""}
          ${wo.jobId ? `<button type="button" id="st-wo-term" class="st-text-action">终端</button>` : ""}
          ${wo.status !== "approved" && wo.status !== "cancelled" ? `<button type="button" id="st-wo-approve" class="st-text-action strong">验收通过</button>` : ""}
          <button type="button" id="st-wo-split" class="st-text-action strong" title="从当前工单分出新对话或关联新工单">↗ 分出新对话</button>
          <button type="button" id="st-wo-export" class="st-text-action">导出</button>
          <button type="button" id="st-wo-delete" class="st-text-action danger"${isRunning ? " disabled title=\"执行中，请先停止再删除\"" : " title=\"删除工单（可选择是否保留主控与被控会话）\""}>删除</button>
        </div>
      </div>
      ${renderSharedThreadBannerHtml(snap, wo, ctx.esc)}
      ${renderHandoffLinksBarHtml({ sourceKey: stageKey, targetId: wo.id, kind: "codex", esc: ctx.esc })}
      ${bodyHtml}
    `;

    const canReply = wo.status !== "cancelled" && Boolean((jobMeta && jobMeta.threadId) || wo.resumeLocalThreadId);
    const replySb = replySandboxMap.get(wo.id) || (jobMeta?.sandbox || wo.sandbox);
    const replyModel = replyModelMap.has(wo.id) ? replyModelMap.get(wo.id)! : (jobMeta?.model || wo.model || snap.settings.model || "");
    const replyEffort = replyEffortMap.has(wo.id) ? replyEffortMap.get(wo.id)! : (jobMeta?.reasoningEffort || wo.reasoningEffort || snap.settings.reasoningEffort || "high");
    const replyModels = getCodexModels(snap, replyModel);
    const replyEfforts = getCodexEfforts(snap, replyModel, replyEffort);
    const woGoalOn = isGoalEnabled(woGKey);
    const woQueueHtml = renderQueueTrayHtml(woQKey, isRunning);
    const lastWoTurn = turns[turns.length - 1];
    const woQguardHtml = isRunning
      ? ""
      : renderQuotaBannerHtml({
          role: "codex",
          targetKey: woQKey,
          snap,
          activeCodexModel: replyModel,
          lastError: lastWoTurn?.status === "failed" ? lastWoTurn.error : linkedJob?.status === "failed" ? linkedJob.error : null,
          canRetryLast: Boolean(lastWoTurn?.prompt && canReply && !extLease),
          esc: ctx.esc,
        });
    const woActionHtml = isRunning
      ? `<div class="st-send-group">
           <button type="button" id="st-wo-stop" class="st-stop-mini" title="停止当前轮">${ICO.stop}</button>
           <button type="button" id="st-wo-send" class="st-send-btn" title="回车加入待发队列（Ctrl+Enter 立即打断并引导）">${ICO.send}</button>
         </div>`
      : `<button type="button" id="st-wo-send" class="st-send-btn${busySending ? " is-sending" : ""}"${!canReply || extLease || busySending ? " disabled" : ""} title="发送">${busySending ? ICO.spinner : ICO.send}</button>`;

    const existingBody = mountedStageKey === stageKey ? (mainEl.querySelector(".st-stage-body") as HTMLElement | null) : null;
    if (existingBody) {
      const prevTop = existingBody.scrollTop;
      const nearBottom = existingBody.scrollHeight - existingBody.scrollTop - existingBody.clientHeight < 64;
      (existingBody.querySelector(".st-measure") as HTMLElement).innerHTML = innerHtml;
      existingBody.scrollTop = nearBottom && isRunning ? existingBody.scrollHeight : prevTop;
      const qSlot = mainEl.querySelector("#st-wo-queue-slot") as HTMLElement | null;
      if (qSlot) qSlot.innerHTML = woQueueHtml;
      const woQgSlot = mainEl.querySelector("#st-wo-qguard") as HTMLElement | null;
      if (woQgSlot) woQgSlot.innerHTML = woQguardHtml;
      mainEl.querySelector("#st-wo-goal-btn")?.classList.toggle("active", woGoalOn);
      const woGSlot = mainEl.querySelector("#st-wo-goal-dock") as HTMLElement | null;
      if (woGSlot && !(document.activeElement && woGSlot.contains(document.activeElement))) {
        woGSlot.innerHTML = renderGoalDockHtml(woGoalOn, woGoal?.goal || "", "st-wo-goal-input", `data-st-wo-goal-off="1"`);
      }
      const statusSlot = mainEl.querySelector("#st-wo-composer-status") as HTMLElement | null;
      if (statusSlot) {
        statusSlot.innerHTML = isRunning
          ? `<span class="st-composer-live"><span class="st-think-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="st-shimmer-text">Enter 排队 · Ctrl+Enter 引导</span></span>`
          : `<span style="font-size:12px; color:${extLease ? "var(--st-err-ink)" : "var(--st-faint)"}">${
              extLease ? ctx.formatLeaseTag(extLease) : canReply ? "续接原线程" : "无可续接线程"
            }</span>`;
      }
      const actSlot = mainEl.querySelector("#st-wo-send-slot") as HTMLElement | null;
      if (actSlot) actSlot.innerHTML = woActionHtml;
    } else {
      mountedStageKey = stageKey;
      mainEl.innerHTML = `
        <div class="turn-stage-split">
          <div class="st-stage-body"><div class="st-measure">${innerHtml}</div></div>
          <aside class="turn-rail" id="st-wo-turn-rail"></aside>
        </div>
        ${
          wo.status !== "cancelled"
            ? `<div class="st-composer-dock">
                <div class="st-composer">
                  <div id="st-wo-qguard" class="qguard-slot">${woQguardHtml}</div>
                  <div id="st-wo-handoff" class="hoff-slot"></div>
                  <div id="st-wo-advisor" class="tadv-slot"></div>
                  <div id="st-wo-queue-slot">${woQueueHtml}</div>
                  <div id="st-wo-goal-dock">${renderGoalDockHtml(woGoalOn, woGoal?.goal || "", "st-wo-goal-input", `data-st-wo-goal-off="1"`)}</div>
                  <textarea id="st-wo-input" class="st-composer-input" rows="2" placeholder="继续向 Codex 追问或提出修改要求（执行中按 Enter 排队，Ctrl+Enter 立即打断并引导）…">${ctx.esc(draftTexts.get(wo.id) || "")}</textarea>
                  <div class="st-composer-bar">
                    <div class="st-composer-left">
                      <select id="st-wo-sb" class="st-inline-select" title="Codex 执行权限">
                        <option value="read-only"${replySb === "read-only" ? " selected" : ""}>只读</option>
                        <option value="workspace-write"${replySb === "workspace-write" ? " selected" : ""}>可写</option>
                        <option value="danger-full-access"${replySb === "danger-full-access" ? " selected" : ""}>完全访问</option>
                      </select>
                      <select id="st-wo-model" class="st-inline-select" title="Codex 模型">
                        ${renderModelOptionsHtml(replyModels, replyModel, "Codex 默认模型", ctx.esc)}
                      </select>
                      <select id="st-wo-effort" class="st-inline-select" title="Codex 推理强度">
                        ${renderEffortOptionsHtml(replyEfforts, replyEffort, ctx.esc)}
                      </select>
                      <button type="button" id="st-wo-goal-btn" class="st-goal-toggle${woGoalOn ? " active" : ""}" title="开关 Goal 模式：启用时按 /goal 格式发给 Codex">
                        ${ICO.target}<span>Goal</span>
                      </button>
                      <button type="button" id="st-wo-btw-btn" class="st-btw-btn" title="打开 /btw 临时侧栏（原生 Fork 复用缓存，不污染主线程；也可直接打 /btw 问题）">/btw</button>
                      <button type="button" id="st-wo-switch-btn" class="st-btw-btn accent" title="从当前工单分出新对话或提新工单（可指定归属主控与 Codex 线程）">↗ 分出新对话</button>
                      <button type="button" id="st-wo-adv-btn" class="st-adv-toggle" aria-expanded="false" title="点击调出或收起当前工单轮次、上下文与分话/压缩建议"><span>${turns.length > 0 ? `${turns.length}轮` : "状态"}</span></button>
                      <span id="st-wo-composer-status">${
                        isRunning
                          ? `<span class="st-composer-live"><span class="st-think-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="st-shimmer-text">Enter 排队 · Ctrl+Enter 引导</span></span>`
                          : `<span style="font-size:12px; color:${extLease ? "var(--st-err-ink)" : "var(--st-faint)"}">${
                              extLease ? ctx.formatLeaseTag(extLease) : canReply ? "续接原线程" : "无可续接线程"
                            }</span>`
                      }</span>
                    </div>
                    <div id="st-wo-send-slot">${woActionHtml}</div>
                  </div>
                </div>
              </div>`
            : ""
        }
      `;
      const inp = mainEl.querySelector("#st-wo-input") as HTMLTextAreaElement | null;
      if (inp) {
        const resize = () => {
          inp.style.height = "auto";
          inp.style.height = `${Math.min(140, Math.max(44, inp.scrollHeight))}px`;
        };
        resize();
        bindGoalPlanner(mainEl.querySelector("#st-wo-goal-btn"), inp, ctx, () => {
          const latest = ctx.getSnapshot() || snap;
          const order = latest.workOrders.find(o => o.id === wo.id) || wo;
          const linked = latest.jobs.find(j => j.jobId === order.jobId);
          return { target: "codex", work_order_id: order.id, cwd: linked?.worktreePath || order.cwd,
            thread_id: linked?.threadId || order.resumeLocalThreadId, model: linked?.model || order.model || undefined };
        });
        attachSlashMenu(inp, () => {
          const latest = ctx.getSnapshot() || snap;
          const curWo = latest.workOrders.find((o) => o.id === wo.id) || wo;
          const curJob = curWo.jobId ? latest.jobs.find((j) => j.jobId === curWo.jobId) : undefined;
          const curThreadId = curJob?.threadId || curWo.resumeLocalThreadId;
          const runningNow = curJob?.status === "running";
          const goalOnNow = isGoalEnabled(goalKeyForOrder(curWo.id));
          const cmds: SlashCommandItem[] = [
            {
              id: "btw",
              command: "/btw",
              title: "临时侧栏速问",
              desc: curThreadId ? "调用 Codex 原生 thread/fork(ephemeral) 复用缓存速答，不污染主线程" : "在只读临时支线速答，不污染主线程",
              badge: curThreadId ? "原生 Fork" : "临时支线",
              keywords: ["顺便", "侧栏", "fork", "side"],
              onSelect: (ta) => fillSlashCommandText(ta, "/btw "),
            },
            {
              id: "goal",
              command: "/goal",
              title: "设定 Codex 原生 Goal",
              desc: "调用 Codex 原生 thread/goal/set 持续围绕该目标推进",
              badge: "输入目标回车",
              keywords: ["目标", "objective"],
              onSelect: (ta) => {
                if (!goalOnNow) saveGoal(goalKeyForOrder(curWo.id), { goal: "", criteria: [] });
                fillSlashCommandText(ta, "/goal ");
                lastStageContentKey = "";
                render(latest, true);
              },
            },
          ];
          if (goalOnNow) {
            cmds.push({
              id: "goal-clear",
              command: "/goal clear",
              title: "清除 Codex 原生 Goal",
              desc: "调用 thread/goal/clear 并关闭当前工单 Goal 模式",
              badge: "填指令",
              keywords: ["关闭目标", "清除"],
              onSelect: (ta) => {
                clearGoal(goalKeyForOrder(curWo.id));
                fillSlashCommandText(ta, "/goal clear");
                lastStageContentKey = "";
                render(latest, true);
              },
            });
          }
          if (runningNow) {
            cmds.push({
              id: "steer",
              command: "/steer",
              title: "真中途引导（原生 turn/steer）",
              desc: "不打断当前执行轮次，直接把新要求注入正在跑的 Codex 轮次",
              badge: "原生 Steer",
              keywords: ["引导", "插话", "转向"],
              onSelect: (ta) => fillSlashCommandText(ta, "/steer "),
            });
          }
          if (curThreadId && !runningNow && latest.codexCapabilities?.compact !== false) {
            cmds.push({
              id: "compact",
              command: "/compact",
              title: "原生压缩上下文",
              desc: "调用 Codex thread/compact/start 原地压缩历史上下文继续聊",
              badge: "立即执行",
              keywords: ["压缩", "上下文", "省token"],
              onSelect: (ta) => {
                fillSlashCommandText(ta, "");
                void ctx.compactWorkOrder(curWo.id);
              },
            });
          }
          cmds.push(
            {
              id: "sol",
              command: "/sol",
              title: "本轮临时切 GPT-6.2-Sol",
              desc: "只改本工单追问模型为 GPT-6.2-Sol · medium（不动全局 Astra）",
              badge: "仅本轮",
              keywords: ["模型", "省额", "轻量"],
              onSelect: (ta) => {
                replyModelMap.set(curWo.id, "gpt-6.2-sol");
                replyEffortMap.set(curWo.id, "medium");
                const mSel = mainEl.querySelector("#st-wo-model") as HTMLSelectElement | null;
                const eSel = mainEl.querySelector("#st-wo-effort") as HTMLSelectElement | null;
                if (mSel) mSel.value = "gpt-6.2-sol";
                if (eSel) {
                  const list = getCodexEfforts(latest, "gpt-6.2-sol", "medium");
                  eSel.innerHTML = renderEffortOptionsHtml(list, "medium", ctx.esc);
                  eSel.value = "medium";
                }
                fillSlashCommandText(ta, "");
                ctx.showToast("本工单已临时切至 GPT-6.2-Sol · medium");
              },
            },
            {
              id: "switch",
              command: "/switch",
              title: "切换新对话并提新工单",
              desc: "在当前页直接填新工单，自动新建主控对话并关联连接过去",
              badge: "推荐 · 直连",
              keywords: ["切换对话", "新工单", "换对话", "handoff"],
              onSelect: (ta) => {
                fillSlashCommandText(ta, "");
                openStudioHandoffCard({
                  slotEl: mainEl.querySelector("#st-wo-handoff"),
                  sourceKey: `WO:${curWo.id}`,
                  sourceLabel: `${curWo.id} · ${curWo.title}`,
                  cwd: curWo.cwd,
                  snap: latest,
                });
              },
            },
            {
              id: "new",
              command: "/new",
              title: "另开纯新 Codex 任务",
              desc: "保持当前目录另起一条干净的 Codex 对话",
              badge: "立即切换",
              keywords: ["新建", "新对话"],
              onSelect: (ta) => {
                fillSlashCommandText(ta, "");
                creatingNew = true;
                newTarget = "codex";
                newCwd = curWo.cwd;
                mountedStageKey = "";
                lastStageContentKey = "";
                render(latest, false);
              },
            },
            {
              id: "quota",
              command: "/quota",
              title: "查看实时额度与 Token",
              desc: "展开主控 & Codex 剩余额度与重置倒计时",
              badge: "立即打开",
              keywords: ["额度", "token", "usage"],
              onSelect: (ta) => {
                fillSlashCommandText(ta, "");
                openPopover = "token";
                tokenPopPinned = true;
                renderTokenPopover(latest, "head");
              },
            }
          );
          return cmds;
        });
        inp.addEventListener("input", () => {
          draftTexts.set(wo.id, inp.value);
          resize();
          window.clearTimeout(advisorTimer);
          advisorTimer = window.setTimeout(() => {
            const latest = ctx.getSnapshot() || snap;
            const curWo = latest.workOrders.find((o) => o.id === wo.id) || wo;
            const curJob = curWo.jobId ? latest.jobs.find((j) => j.jobId === curWo.jobId) : undefined;
            const curTok = ctx.getPairedWorkOrderUsage(curWo, curJob);
            const curCtxPct = curTok?.contextWindow && curTok?.lastTotalTokens ? (curTok.lastTotalTokens / curTok.contextWindow) * 100 : undefined;
            updateStudioAdvisor({
              slotEl: mainEl.querySelector("#st-wo-advisor"),
              role: "codex",
              snap: latest,
              currentId: curWo.id,
              currentTitle: curWo.title,
              currentCwd: curWo.cwd,
              currentCorpusText: [curWo.title, curWo.goal, curWo.prompt.slice(0, 500), ...turns.slice(-2).map((t) => t.prompt)].join("\n"),
              turnCount: turns.length,
              totalTokens: curTok?.totalTokens,
              contextPercent: curCtxPct,
              canCompact: Boolean((curJob?.threadId || curWo.resumeLocalThreadId) && curJob?.status !== "running" && latest.codexCapabilities?.compact !== false),
              draftText: inp.value,
            });
          }, 280);
        });
        inp.addEventListener("keydown", (e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            const latestSnap = ctx.getSnapshot() || snap;
            const latestWo = latestSnap.workOrders.find((o) => o.id === wo.id) || wo;
            void sendOrderReply(latestSnap, latestWo, Boolean(e.ctrlKey || e.metaKey));
          }
        });
      }
      mainEl.querySelector("#st-wo-sb")?.addEventListener("change", (e) => {
        replySandboxMap.set(wo.id, (e.target as HTMLSelectElement).value as SandboxLevel);
      });
      mainEl.querySelector("#st-wo-model")?.addEventListener("change", (e) => {
        const m = (e.target as HTMLSelectElement).value;
        replyModelMap.set(wo.id, m);
        const effSel = mainEl.querySelector("#st-wo-effort") as HTMLSelectElement | null;
        if (!effSel) return;
        const effList = getCodexEfforts(snap, m, effSel.value);
        const nextEff = effList.includes(effSel.value) ? effSel.value : effList.includes("high") ? "high" : effList[0] || "high";
        replyEffortMap.set(wo.id, nextEff);
        effSel.innerHTML = renderEffortOptionsHtml(effList, nextEff, ctx.esc);
      });
      mainEl.querySelector("#st-wo-effort")?.addEventListener("change", (e) => {
        replyEffortMap.set(wo.id, (e.target as HTMLSelectElement).value);
      });
      mainEl.querySelector("#st-wo-goal-btn")?.addEventListener("click", () => {
        const nowOn = toggleGoalEnabled(woGKey);
        ctx.showToast(nowOn ? "Goal 模式已开启（将以 /goal 格式发给 Codex）" : "Goal 模式已关闭");
        lastStageContentKey = "";
        const latest = ctx.getSnapshot();
        if (latest) render(latest, true);
      });
      mainEl.querySelector("#st-wo-btw-btn")?.addEventListener("click", () => {
        const latestSnap = ctx.getSnapshot() || snap;
        const latestWo = latestSnap.workOrders.find((o) => o.id === wo.id) || wo;
        const latestJob = latestWo.jobId ? latestSnap.jobs.find((j) => j.jobId === latestWo.jobId) : undefined;
        ctx.toggleBtwDrawer({
          key: `WO:${latestWo.id}`,
          target: "codex",
          title: `${latestWo.id} · ${latestWo.title}`,
          workOrderId: latestWo.id,
          threadId: latestJob?.threadId || latestWo.resumeLocalThreadId,
          cwd: latestWo.cwd,
          supportsNativeFork: latestSnap.codexCapabilities?.forkBtw,
        });
      });
      mainEl.querySelector("#st-wo-switch-btn")?.addEventListener("click", () => {
        const latestSnap = ctx.getSnapshot() || snap;
        const latestWo = latestSnap.workOrders.find((o) => o.id === wo.id) || wo;
        const hSlot = mainEl.querySelector("#st-wo-handoff") as HTMLElement | null;
        if (activeHandoffDraft?.sourceKey === `WO:${latestWo.id}`) {
          activeHandoffDraft = null;
          if (hSlot) hSlot.innerHTML = "";
          return;
        }
        const curText = ((mainEl.querySelector("#st-wo-input") as HTMLTextAreaElement | null)?.value || "").trim();
        openStudioHandoffCard({
          slotEl: hSlot,
          sourceKey: `WO:${latestWo.id}`,
          sourceLabel: `${latestWo.id} · ${latestWo.title}`,
          cwd: latestWo.cwd,
          title: curText ? curText.split(/\r?\n/)[0].slice(0, 72) : "",
          prompt: curText,
          snap: latestSnap,
        });
      });
      mainEl.querySelector("#st-wo-adv-btn")?.addEventListener("click", () => {
        const latestSnap = ctx.getSnapshot() || snap;
        const latestWo = latestSnap.workOrders.find((o) => o.id === wo.id) || wo;
        const latestJob = latestWo.jobId ? latestSnap.jobs.find((j) => j.jobId === latestWo.jobId) : undefined;
        const latestLinkedJob = latestSnap.selectedJob?.jobId === latestWo.jobId ? latestSnap.selectedJob : null;
        const latestTok = ctx.getPairedWorkOrderUsage(latestWo, latestJob);
        const latestTurns = ctx.buildWorkOrderTurns(latestWo, latestLinkedJob, latestTok);
        const latestCtxPct = latestTok?.contextWindow && latestTok?.lastTotalTokens ? (latestTok.lastTotalTokens / latestTok.contextWindow) * 100 : undefined;
        const advSlot = mainEl.querySelector("#st-wo-advisor") as HTMLElement | null;
        const advKey = `codex:${latestWo.id}`;
        const activeDismiss = advSlot?.querySelector<HTMLElement>("[data-tadv-dismiss]")?.dataset.tadvDismiss || "";
        if (isThreadAdviceExpanded(advKey)) {
          setThreadAdviceExpanded(advKey, false);
        } else if (advSlot?.querySelector(".tadv-banner")) {
          setThreadAdviceExpanded(advKey, false);
          if (activeDismiss) dismissThreadAdvice(activeDismiss);
        } else {
          setThreadAdviceExpanded(advKey, true);
        }
        updateStudioAdvisor({
          slotEl: advSlot,
          role: "codex",
          snap: latestSnap,
          currentId: latestWo.id,
          currentTitle: latestWo.title,
          currentCwd: latestWo.cwd,
          currentCorpusText: [latestWo.title, latestWo.goal, latestWo.prompt.slice(0, 500), ...latestTurns.slice(-2).map((t) => t.prompt)].join("\n"),
          turnCount: latestTurns.length,
          totalTokens: latestTok?.totalTokens,
          contextPercent: latestCtxPct,
          canCompact: Boolean((latestJob?.threadId || latestWo.resumeLocalThreadId) && latestJob?.status !== "running" && latestSnap.codexCapabilities?.compact !== false),
          draftText: (mainEl.querySelector("#st-wo-input") as HTMLTextAreaElement | null)?.value ?? draftTexts.get(latestWo.id) ?? "",
        });
      });
    }

    lastStageContentKey = contentKey;
    const woOutlineItems: TurnOutlineItem[] =
      orderSubtab === "chat"
        ? turns.map((turn, idx) => ({
            index: idx,
            roundLabel: `#${turn.round + 1}`,
            prompt: turn.prompt,
            status: turn.status,
            meta: turn.tokenUsage ? ctx.fmtTokens(turn.tokenUsage.totalTokens) : ctx.fmtRelTime(turn.startedAt),
          }))
        : [];
    mountOrUpdateTurnRail(
      mainEl.querySelector("#st-wo-turn-rail"),
      mainEl.querySelector(".st-stage-body"),
      woOutlineItems,
      ctx.esc
    );
    bindStudioHandoffLinks(mainEl);
    renderAndBindStudioHandoff(mainEl.querySelector("#st-wo-handoff"), stageKey, snap);
    const woCtxPct = tok?.contextWindow && tok?.lastTotalTokens ? (tok.lastTotalTokens / tok.contextWindow) * 100 : undefined;
    updateStudioAdvisor({
      slotEl: mainEl.querySelector("#st-wo-advisor"),
      role: "codex",
      snap,
      currentId: wo.id,
      currentTitle: wo.title,
      currentCwd: wo.cwd,
      currentCorpusText: [wo.title, wo.goal, wo.prompt.slice(0, 500), ...turns.slice(-2).map((t) => t.prompt)].join("\n"),
      turnCount: turns.length,
      totalTokens: tok?.totalTokens,
      contextPercent: woCtxPct,
      canCompact: canCompactWo,
      draftText: (mainEl.querySelector("#st-wo-input") as HTMLTextAreaElement | null)?.value ?? draftTexts.get(wo.id) ?? "",
    });
    const woQgSlot = mainEl.querySelector("#st-wo-qguard") as HTMLElement | null;
    if (woQgSlot) {
      woQgSlot.querySelectorAll<HTMLElement>("[data-q-action]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const action = btn.dataset.qAction;
          const latestSnap = ctx.getSnapshot() || snap;
          const latestWo = latestSnap.workOrders.find((o) => o.id === wo.id) || wo;
          const retryPrompt = lastWoTurn?.prompt;
          if (action === "switch-codex-light") {
            const m = btn.dataset.qModel || "gpt-6.2-sol";
            const ef = btn.dataset.qEffort || "medium";
            replyModelMap.set(wo.id, m);
            replyEffortMap.set(wo.id, ef);
            const mSel = mainEl.querySelector("#st-wo-model") as HTMLSelectElement | null;
            const eSel = mainEl.querySelector("#st-wo-effort") as HTMLSelectElement | null;
            if (mSel) mSel.value = m;
            if (eSel) {
              const effList = getCodexEfforts(latestSnap, m, ef);
              eSel.innerHTML = renderEffortOptionsHtml(effList, ef, ctx.esc);
              eSel.value = ef;
            }
            ctx.showToast(`本工单已切换省额模型 ${m} · ${ef}（不改全局默认）`);
            lastStageContentKey = "";
            render(latestSnap, true);
          } else if (action === "handoff-overseer") {
            const handoffText = `Codex 额度已耗尽，请由你（主控）直接接手工单 ${latestWo.id}（${latestWo.title}）的后续修改与验证，不要再派发 Codex。\n原目标：${latestWo.goal || latestWo.title}`;
            const linkedOv = latestSnap.overseerThreads?.find((t) => t.sessionId === latestWo.sessionId);
            nav = "overseer";
            if (linkedOv) {
              creatingNew = false;
              ctx.setSelectedOverseerId(linkedOv.id);
              draftTexts.set(linkedOv.id, handoffText);
            } else {
              creatingNew = true;
              newTarget = "overseer";
              newCwd = latestWo.cwd || newCwd;
              draftTexts.set("__new__", handoffText);
            }
            mountedStageKey = "";
            lastStageContentKey = "";
            render(latestSnap, false);
            ctx.showToast("已切换到主控并填入接手指令，按 Enter 即可继续");
          } else if (action === "retry-now") {
            cancelResetRetry(woQKey);
            if (retryPrompt) void sendOrderReply(latestSnap, latestWo, false, retryPrompt);
          } else if (action === "schedule-retry") {
            const resetAt = btn.dataset.qReset || "";
            if (resetAt && retryPrompt) {
              scheduleResetRetry(woQKey, resetAt, `${latestWo.id} · ${latestWo.title}`, () => {
                const freshSnap = ctx.getSnapshot() || latestSnap;
                const freshWo = freshSnap.workOrders.find((o) => o.id === wo.id) || latestWo;
                void sendOrderReply(freshSnap, freshWo, false, retryPrompt);
              });
              ctx.showToast("已定时：额度重置后自动重试本轮");
              lastStageContentKey = "";
              render(latestSnap, true);
            }
          } else if (action === "cancel-schedule") {
            cancelResetRetry(woQKey);
            ctx.showToast("已取消自动重试");
            lastStageContentKey = "";
            render(latestSnap, true);
          } else if (action === "dismiss-warn") {
            if (btn.dataset.qDismiss) dismissQuotaWarning(btn.dataset.qDismiss);
            lastStageContentKey = "";
            render(latestSnap, true);
          }
        });
      });
    }

    const doAbort = async () => {
      if (!wo.jobId) return;
      try {
        const next = await ctx.callServer<Snapshot>("app_abort_job", {
          job_id: wo.jobId,
          session_id: wo.sessionId || ctx.getActiveSessionId(),
        });
        lastStageContentKey = "";
        ctx.applySnapshot(next);
      } catch (err) {
        ctx.showToast(String(err), true);
      }
    };

    bindSharedThreadBanner(mainEl, {
      wo,
      scope: ctx.getScope(),
      activeSessionId: ctx.getActiveSessionId(),
      selectedJobId: ctx.getSelectedJobId(),
      callServer: ctx.callServer,
      onApplied: (next) => {
        lastStageContentKey = "";
        if (next) ctx.applySnapshot(next);
        else {
          const latest = ctx.getSnapshot();
          if (latest) render(latest, false);
        }
      },
      onJumpOrder: (id) => jumpToOrder(id),
      showToast: ctx.showToast,
    });
    mainEl.querySelector("#st-wo-compact")?.addEventListener("click", () => {
      void ctx.compactWorkOrder(wo.id);
    });
    mainEl.querySelector("#st-wo-term")?.addEventListener("click", () => {
      if (wo.jobId) void ctx.openTerminal({ job_id: wo.jobId });
    });
    mainEl.querySelector("#st-wo-split")?.addEventListener("click", () => {
      const latestSnap = ctx.getSnapshot() || snap;
      const inp = mainEl.querySelector("#st-wo-input") as HTMLTextAreaElement | null;
      const curDraft = (inp?.value || "").trim();
      openStudioHandoffCard({
        slotEl: mainEl.querySelector("#st-wo-handoff"),
        sourceKey: stageKey,
        sourceLabel: `${wo.id} · ${wo.title}`,
        cwd: wo.cwd,
        title: curDraft ? curDraft.split(/\r?\n/)[0].slice(0, 72) : "",
        prompt: curDraft,
        splitMode: "with-work-order",
        snap: latestSnap,
      });
    });
    mainEl.querySelector("#st-wo-export")?.addEventListener("click", () => void ctx.exportWorkOrder(wo.id));
    mainEl.querySelector("#st-wo-delete")?.addEventListener("click", () => {
      const latestSnap = ctx.getSnapshot() || snap;
      openDeleteWorkOrderModal({
        wo,
        snap: latestSnap,
        scope: ctx.getScope(),
        activeSessionId: ctx.getActiveSessionId(),
        selectedJobId: ctx.getSelectedJobId(),
        esc: ctx.esc,
        callServer: ctx.callServer,
        showToast: ctx.showToast,
        onDeleted: (next, info) => {
          if (ctx.getSelectedOrderId() === wo.id) ctx.setSelectedOrderId(null);
          if (info.deletedOverseer) {
            const curOv = ctx.getSelectedOverseerId();
            if (curOv && !(next.overseerThreads || []).some((t) => t.id === curOv)) {
              ctx.setSelectedOverseerId(null);
            }
          }
          mountedStageKey = "";
          lastStageContentKey = "";
          ctx.applySnapshot(next);
        },
      });
    });
    mainEl.querySelector("#st-wo-approve")?.addEventListener("click", async () => {
      try {
        const next = await ctx.callServer<Snapshot>("app_update_work_order", {
          work_order_id: wo.id,
          session_id: wo.sessionId || ctx.getActiveSessionId(),
          scope: ctx.getScope(),
          status: "approved",
        });
        lastStageContentKey = "";
        ctx.applySnapshot(next);
        ctx.showToast(`${wo.id} 已验收`);
      } catch (err) {
        ctx.showToast(String(err), true);
      }
    });
    mainEl.querySelectorAll("[data-st-wo-abort]").forEach((b) => b.addEventListener("click", () => void doAbort()));
    mainEl.querySelector("#st-wo-stop")?.addEventListener("click", () => void doAbort());
    mainEl.querySelector("#st-wo-send")?.addEventListener("click", () => {
      const latestSnap = ctx.getSnapshot() || snap;
      const latestWo = latestSnap.workOrders.find((o) => o.id === wo.id) || wo;
      void sendOrderReply(latestSnap, latestWo);
    });
    bindQueueTray(mainEl, woQKey, "#st-wo-input", wo.id);
    const woGoalInp = mainEl.querySelector("#st-wo-goal-input") as HTMLInputElement | null;
    woGoalInp?.addEventListener("input", () => {
      saveGoal(woGKey, { goal: woGoalInp.value });
    });
    mainEl.querySelector("[data-st-wo-goal-off]")?.addEventListener("click", () => {
      clearGoal(woGKey);
      lastStageContentKey = "";
      const latest = ctx.getSnapshot();
      if (latest) render(latest, true);
    });
  }

  async function sendOrderReply(snap: Snapshot, wo: WorkOrder, forceSteer = false, overridePrompt?: string): Promise<void> {
    if (busySending) return;
    const inp = root.querySelector("#st-wo-input") as HTMLTextAreaElement | null;
    const rawPrompt = (overridePrompt !== undefined ? overridePrompt : (inp?.value ?? draftTexts.get(wo.id) ?? "")).trim();
    if (!rawPrompt) return;
    const switchIntent = overridePrompt === undefined ? extractSwitchIntent(rawPrompt) : null;
    if (switchIntent) {
      draftTexts.set(wo.id, "");
      if (inp) {
        inp.value = "";
        inp.style.height = "44px";
      }
      openStudioHandoffCard({
        slotEl: root.querySelector("#st-wo-handoff"),
        sourceKey: `WO:${wo.id}`,
        sourceLabel: `${wo.id} · ${wo.title}`,
        cwd: wo.cwd,
        title: switchIntent.title,
        prompt: switchIntent.prompt,
        snap,
      });
      return;
    }
    const btwQuestion = overridePrompt === undefined ? extractSlashBtw(rawPrompt) : null;
    if (btwQuestion) {
      draftTexts.set(wo.id, "");
      if (inp) {
        inp.value = "";
        inp.style.height = "44px";
      }
      const linkedForBtw = wo.jobId ? snap.jobs.find((j) => j.jobId === wo.jobId) : undefined;
      ctx.openBtwDrawer(
        {
          key: `WO:${wo.id}`,
          target: "codex",
          title: `${wo.id} · ${wo.title}`,
          workOrderId: wo.id,
          threadId: linkedForBtw?.threadId || wo.resumeLocalThreadId,
          cwd: wo.cwd,
          supportsNativeFork: snap.codexCapabilities?.forkBtw,
        },
        btwQuestion,
        true
      );
      return;
    }
    const steerText = overridePrompt === undefined ? extractSlashSteer(rawPrompt) : null;
    const effectiveRaw = steerText || rawPrompt;
    const shouldForceSteer = forceSteer || Boolean(steerText);
    const gKey = goalKeyForOrder(wo.id);
    const slashGoal = extractSlashGoal(effectiveRaw);
    if (slashGoal) {
      saveGoal(gKey, { goal: slashGoal.goalText, criteria: [] });
    }
    const cleanPrompt = slashGoal ? slashGoal.prompt : effectiveRaw;
    const linked = wo.jobId ? snap.jobs.find((j) => j.jobId === wo.jobId) : undefined;
    let claimThreadOwner = false;
    const sharedGroup = getSharedThreadForOrder(snap, wo);
    if (sharedGroup && sharedGroup.designatedOwnerId !== wo.id && linked?.status !== "running") {
      const decision = await openSharedThreadChooserModal({
        mode: "reply",
        threadId: sharedGroup.threadId,
        currentOrder: wo,
        competingOrders: sharedGroup.orders.filter((o) => o.id !== wo.id),
        currentOwnerId: sharedGroup.designatedOwnerId,
        esc: ctx.esc,
      });
      if (decision.kind === "cancel") return;
      if (decision.kind === "use-other") {
        await assignSharedThreadOwner({
          threadId: sharedGroup.threadId,
          workOrderId: decision.workOrderId,
          scope: ctx.getScope(),
          activeSessionId: ctx.getActiveSessionId(),
          selectedJobId: ctx.getSelectedJobId(),
          callServer: ctx.callServer,
          onApplied: (s) => {
            if (s) ctx.applySnapshot(s);
          },
          showToast: ctx.showToast,
        });
        jumpToOrder(decision.workOrderId);
        return;
      }
      claimThreadOwner = true;
      setLocalThreadOwner(sharedGroup.threadId, wo.id);
    }
    const activeGoal = isGoalEnabled(gKey) ? getGoal(gKey) : null;
    const prompt = activeGoal && linked?.status !== "running" ? wrapPromptWithGoal(cleanPrompt, activeGoal, "codex") : cleanPrompt;
    const sb = ((root.querySelector("#st-wo-sb") as HTMLSelectElement | null)?.value as SandboxLevel) || wo.sandbox;
    const selModel = ((root.querySelector("#st-wo-model") as HTMLSelectElement | null)?.value ?? replyModelMap.get(wo.id) ?? "").trim();
    const selEffort = ((root.querySelector("#st-wo-effort") as HTMLSelectElement | null)?.value ?? replyEffortMap.get(wo.id) ?? "").trim();
    if (linked?.status === "running") {
      const qKey = queueKeyForOrder(wo.id);
      draftTexts.set(wo.id, "");
      if (inp) {
        inp.value = "";
        inp.style.height = "44px";
      }
      if (shouldForceSteer) {
        await ctx.steerQueue(qKey, {
          draft: {
            prompt,
            sandbox: sb,
            model: selModel || undefined,
            reasoningEffort: selEffort || undefined,
          },
        });
        return;
      }
      enqueueMessage(qKey, {
        prompt,
        sandbox: sb,
        model: selModel || undefined,
        reasoningEffort: selEffort || undefined,
      });
      ctx.showToast(`已入队（第 ${getQueue(qKey).length} 条），本轮结束后自动发给 Codex`);
      lastStageContentKey = "";
      const latest = ctx.getSnapshot();
      if (latest) render(latest, true);
      return;
    }
    busySending = true;
    const sendBtn = root.querySelector("#st-wo-send") as HTMLButtonElement | null;
    if (sendBtn) {
      sendBtn.disabled = true;
      sendBtn.classList.add("is-sending");
      sendBtn.innerHTML = ICO.spinner;
    }
    try {
      const next = await ctx.callServer<Snapshot>("app_reply_work_order", {
        session_id: wo.sessionId || ctx.getActiveSessionId(),
        scope: ctx.getScope(),
        selected_job_id: wo.jobId || ctx.getSelectedJobId() || undefined,
        work_order_id: wo.id,
        prompt,
        sandbox: sb,
        ...(selModel ? { model: selModel } : {}),
        ...(selEffort ? { reasoning_effort: selEffort } : {}),
        ...(claimThreadOwner ? { claim_thread_owner: true } : {}),
        raiseCeilingIfNeeded: sb !== "read-only" && snap.settings.sandbox === "read-only",
      });
      draftTexts.set(wo.id, "");
      if (inp) {
        inp.value = "";
        inp.style.height = "44px";
      }
      orderSubtab = "chat";
      lastStageContentKey = "";
      ctx.applySnapshot(next);
    } catch (err) {
      ctx.showToast(String(err), true);
    } finally {
      busySending = false;
      const latest = ctx.getSnapshot();
      if (latest) render(latest, false);
    }
  }

  function renderHistoryStage(headEl: HTMLElement, leftEl: HTMLElement, mainEl: HTMLElement): void {
    const d = historyDetail;
    headEl.classList.toggle("bare", !d);
    if (!d) {
      leftEl.innerHTML = "";
      mountedStageKey = "HIST-EMPTY";
      mainEl.innerHTML = `<div class="st-stage-body centered"><div style="color:var(--st-faint); font-size:13.5px">在左侧选择一条本地 Codex 会话</div></div>`;
      return;
    }
    leftEl.innerHTML = `
      <div class="st-crumb">
        <span class="st-crumb-folder">${ctx.esc(baseFolder(d.cwd))} /</span>
        <span class="st-crumb-title">${ctx.esc(d.title || d.id)}</span>
      </div>
    `;
    const lease = ctx.getThreadLease(d.id);
    mountedStageKey = `HIST:${d.id}`;
    const histOutlineItems: TurnOutlineItem[] = [];
    const histHtml = d.turns
      .map((t) => {
        if (t.role === "user") {
          const uIdx = histOutlineItems.length;
          histOutlineItems.push({
            index: uIdx,
            roundLabel: `#${uIdx + 1}`,
            prompt: t.text,
            meta: t.ts ? ctx.fmtRelTime(t.ts) : undefined,
          });
          return `<div class="st-user-msg" data-turn-anchor="${uIdx}">${ctx.esc(t.text)}</div>`;
        }
        return `<div class="st-assistant"><div class="st-assistant-head"><span class="st-assistant-name">${ctx.esc(t.author || t.role)}</span><span>${ctx.fmtRelTime(t.ts)}</span></div><div class="st-prose">${ctx.renderMarkdown(t.text)}</div></div>`;
      })
      .join("");
    mainEl.innerHTML = `
      <div class="turn-stage-split">
        <div class="st-stage-body">
          <div class="st-measure">
            <div class="st-meta-bar">
              <span class="mono">${ctx.esc(d.id.slice(0, 12))}… · ${d.totalTurnsFound} 轮${d.tokenUsage ? ` · ${ctx.fmtTokens(d.tokenUsage.totalTokens)} tok` : ""}${lease ? ` · ${ctx.formatLeaseTag(lease)}` : ""}</span>
              <div class="row" style="gap:4px">
                <button type="button" id="st-hist-resume" class="st-text-action strong"${lease ? " disabled" : ""}>继续此对话</button>
                <button type="button" id="st-hist-term" class="st-text-action"${lease ? " disabled" : ""}>终端打开</button>
              </div>
            </div>
            ${histHtml}
          </div>
        </div>
        <aside class="turn-rail" id="st-hist-turn-rail"></aside>
      </div>
    `;
    mountOrUpdateTurnRail(
      mainEl.querySelector("#st-hist-turn-rail"),
      mainEl.querySelector(".st-stage-body"),
      histOutlineItems,
      ctx.esc
    );
    mainEl.querySelector("#st-hist-resume")?.addEventListener("click", () => {
      const hit = historyItems.find((s) => s.id === d.id) || {
        id: d.id,
        title: d.title,
        updatedAt: d.updatedAt,
        cwd: d.cwd,
        available: true,
      };
      nav = "overseer";
      creatingNew = true;
      newTarget = "codex";
      newResumeThread = hit;
      if (d.cwd) newCwd = d.cwd;
      mountedStageKey = "";
      const snap = ctx.getSnapshot();
      if (snap) render(snap, false);
    });
    mainEl.querySelector("#st-hist-term")?.addEventListener("click", () => {
      void ctx.openTerminal({ thread_id: d.id, cwd: d.cwd, mode: "tui-only" });
    });
  }

  function render(snap: Snapshot, preserve = true): void {
    ensureShellMounted();
    renderRail(snap);
    renderStage(snap, preserve);
    if (openPopover === "token") renderTokenPopover(snap);
  }

  function syncDesktopState(): void {
    const pinBtn = root.querySelector("#st-win-pin");
    pinBtn?.classList.toggle("active", Boolean(ctx.getDesktopState()?.alwaysOnTop));
  }

  function openOverseerThread(threadId: string): void {
    nav = "overseer";
    creatingNew = false;
    newResumeAgyConv = null;
    openPopover = null;
    ctx.setSelectedOverseerId(threadId);
    mountedStageKey = "";
    lastStageContentKey = "";
    const snap = ctx.getSnapshot();
    if (snap) render(snap, false);
  }

  function openResumeOverseer(opts: { id: string; title: string; cwd?: string }): void {
    nav = "overseer";
    creatingNew = true;
    newTarget = "overseer";
    newResumeAgyConv = { id: opts.id, title: opts.title };
    if (opts.cwd) newCwd = opts.cwd;
    openPopover = null;
    mountedStageKey = "";
    lastStageContentKey = "";
    const snap = ctx.getSnapshot();
    if (snap) render(snap, false);
    const newInp = root.querySelector("#st-new-input") as HTMLTextAreaElement | null;
    newInp?.focus();
  }

  function openNewWithDraft(target: NewTarget, cwd: string | undefined, draft: string, fromCenter=false): void {
    const gemini=fromCenter&&ctx.getSnapshot()?.settings.activeController==="gemini";
    if(fromCenter&&!gemini&&draftTexts.get("__new__"))throw Error("请先处理工作台已有的新对话草稿");
    if(fromCenter)newCwd="";
    creatingNew = true;
    newTarget = target;
    newResumeAgyConv = null;
    nav = target === "overseer" ? "overseer" : "orders";
    if (cwd) newCwd = cwd;
    if(!gemini)draftTexts.set("__new__", draft);
    mountedStageKey = "";
    lastStageContentKey = "";
    const snap = ctx.getSnapshot();
    if (snap) render(snap, false);
    const newInp = root.querySelector("#st-new-input") as HTMLTextAreaElement | null;
    newInp?.focus();
  }

  function refreshRemovedConversations(ids:string[],original:string) {
    if (newResumeAgyConv?.id===original) newResumeAgyConv=null;
    if (newResumeThread && ids.includes(newResumeThread.id)) newResumeThread=null;
    if (historySelectedId && ids.includes(historySelectedId)) {
      historySelectedId=null;
      historyDetail=null;
    }
    mountedStageKey="";
    lastRailListSig="";
    if (ids.length && historyLoaded) void loadHistory();
  }
  return { render, syncDesktopState, openNewWithDraft, openOverseerThread, openResumeOverseer, refreshRemovedConversations, jumpToOrder };
}
