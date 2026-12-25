import { geminiWorkspaceStart, geminiWorkspaceEnd, bindGeminiWorkspace, updateGeminiOutline } from "./gemini-layout.js";
import { installProjectRelay, chooseRelayProject, selectedProject, selectedCodexTarget, selectedCodexExecution, type WebDispatchHealth } from "./project-relay.js";
import { mountProjectCenter } from "./project-center.js";
import { showTaskContext, type ContextDelivery } from "./task-context.js";
import { consumeWebOnce, webOnce, renderChangeOrder, describeTask } from "./harness.js";
import { readAgySelection, saveAgySelection } from "./agy-selection.js";
import { prepareGeminiMessage, finishManualTurn, markManualCopy, reconcileGeminiTurn, hasUnassignedGeminiTurn, geminiMentionButtonHtml, insertGeminiMention, ignoreDuplicateGeminiEnter, webTurnOpen, openGeminiTurn, reviewableGeminiTurn, geminiReplyView, geminiTimeline, appendGeminiTurns, geminiHeaderNotices, visibleGeminiDispatches } from "./gemini-turn.mjs";
import { geminiHandoffPrompt } from "../shared/gemini-prompt.mjs";
import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import { createStudioFrontend } from "./studio.js";
import { geminiChatFolder, geminiFolderGroups, savedGeminiDrafts, geminiSidebarChats, filterGeminiChats } from "./gemini-catalog.mjs";
import { openDeleteOverseerModal, openDeleteWorkOrderModal } from "./delete-order-modal.js";
import { chooseRemoval, removalButton, type RemovalPlan, type RemovalTarget, type Selection as RemovalSelection } from "./conversation-removal.js";
import { snapshotInterval, unpackSnapshot } from "../shared/runtime-policy.mjs";
import { showResources, type ResourceApi } from "./resources.js";
import { openHelp } from "./help.js";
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
  isQuotaError,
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
import { showCollaboration } from "./collaboration.js";
import { createBtwDrawerController, extractSlashBtw, type BtwContext } from "./btw-drawer.js";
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
import {
  clearGoal,
  extractSlashGoal,
  getAllGoalKeys,
  getGoal,
  goalKeyForOrder,
  goalKeyForOverseer,
  goalSignature,
  isGoalEnabled,
  parseGoalMarkers,
  patchGoal,
  saveGoal,
  toggleGoalEnabled,
  wrapPromptWithGoal,
} from "./goal-store.js";
import {
  clearQueue,
  drainAllQueue,
  enqueueMessage,
  getAllQueuedKeys,
  getQueue,
  getQueuePauseReason,
  getQueueSendMode,
  mergeQueuedItems,
  pauseQueue,
  queueKeyForOrder,
  queueKeyForOverseer,
  queueSignature,
  removeQueuedMessage,
  resumeQueue,
  setQueueSendMode,
  takeNextDispatchBatch,
  unshiftQueueBatch,
  type QueuedMessage,
} from "./message-queue.js";
import {
  cacheLocalOverseerPrefs,
  getCodexEfforts,
  getCodexModels,
  getSavedOverseerModel,
  handleOverseerFamilyChange,
  renderEffortOptionsHtml,
  renderModelOptionsHtml,
  syncOverseerFamilySelects,
} from "./model-presets.js";
import {
  MOCK_HEALTH,
  MOCK_LOCAL_DETAIL,
  MOCK_LOCAL_SESSIONS,
  MOCK_REVERSE_LOGS,
  MOCK_SNAPSHOT,
} from "./mock-snapshot.js";
import type {
  ActiveController,
  BoardMessageType,
  DesktopSummary,
  DesktopWindowState,
  EngineMode,
  FrictionCategory,
  FrictionPhase,
  FrictionRecord,
  FrictionSeverity,
  HealthReport,
  JobDetail,
  JobTurn,
  LocalSessionDetail,
  LocalSessionSourceInfo,
  LocalSessionSummary,
  OverseerMode,
  OverseerThread,
  ReverseCallRecord,
  SandboxLevel,
  ScopeMode,
  Settings,
  Snapshot,
  TabId,
  TerminalMode,
  ThreadLease,
  TokenUsage,
  ToolCapability,
  UsageSummary,
  WorkOrder,
  WorkOrderMode,
} from "./types.js";

interface DesktopBridgeApi {
  projectCenter?: <T>(payload:Record<string,unknown>)=>Promise<T>;
  capabilityProfile?: <T>(payload:Record<string,unknown>)=>Promise<T>;
  productFeedback?: <T>(payload:Record<string,unknown>)=>Promise<T>;
  extensions?: <T>(payload:Record<string,unknown>)=>Promise<T>;
  feedbackHistory?: <T>(payload:Record<string,unknown>)=>Promise<T>;
  previewRemoval(target:RemovalTarget):Promise<RemovalPlan>;
  removeConversation(plan:RemovalPlan,selection:RemovalSelection):Promise<{cancelled?:boolean}>;
  startWebMcp?: () => Promise<{reused: boolean}>;
  checkWebDispatch?: (projectId:string) => Promise<WebDispatchHealth>;
  startNgrok?: () => Promise<{url: string; owned: boolean}>;
  stopNgrok?: () => Promise<boolean>;
  openNgrokInspector?: () => Promise<void>;
  geminiWeb: {
    (action:"codex_result",data:object):Promise<{text:string}>;
    (action:"model_menu",data:object):Promise<{model:string;effort:string;models:string[];efforts:string[]}>;
    (action:string,data?:object):Promise<GeminiWebState>;
  };
  onGeminiWeb: (cb: (state: GeminiWebState) => void) => () => void;
  platform: "desktop";
  invokeTool: <T = unknown>(name: string, args?: Record<string, unknown>) => Promise<T>;
  getDesktopSummary: () => Promise<DesktopSummary>;
  pollSnapshot?: (args:object, token?:string)=>Promise<any>;
  resources?: ResourceApi["resources"];
  setResourceMode?: ResourceApi["setResourceMode"];
  getWindowState: () => Promise<DesktopWindowState>;
  setAlwaysOnTop: (value: boolean) => Promise<DesktopWindowState>;
  setCollapsed: (value: boolean) => Promise<DesktopWindowState>;
  toggleCompactWidth: () => Promise<DesktopWindowState>;
  pickDirectory: (defaultPath?: string) => Promise<{ canceled: boolean; path: string | null }>;
  openExternalUrl: (url: string) => Promise<{ ok: boolean; url?: string }>;
  minimizeToTray: () => Promise<{ ok: boolean }>;
  quitApp: () => Promise<{ ok: boolean }>;
  onWindowStateChange: (cb: (state: DesktopWindowState) => void) => () => void;
  onSummaryChange: (cb: (summary: DesktopSummary) => void) => () => void;
  onTurnSettled?: (cb:()=>void)=>()=>void;
  onNavigateTab: (cb: (tab: TabId) => void) => () => void;
}

declare global {
  interface Window {
    codexBridgeDesktop?: DesktopBridgeApi;
  }
}

interface ToolCallEnvelope<T = unknown> {
  isError?: boolean;
  structuredContent?: T;
  content?: Array<{ type: string; text?: string }>;
}

const app = new App({ name: "agy-codex-bridge-monitor", version: "0.5.0" }, {});

let desktopBridge: DesktopBridgeApi | null = null;
let projectCenter:ReturnType<typeof mountProjectCenter>|undefined;
let isDesktopMode = false;
let desktopWindowState: DesktopWindowState | null = null;
let desktopSummary: DesktopSummary | null = null;
let snapshotReqSeq = 0;
let snapshotToken: string | undefined;
let snapshotPending = 0;
let pendingTurnUpdate = false;
let desktopInterval = 0;
let standalonePreview = false;
let canSendMessage = false;
type FrontendMode = "studio" | "classic";
let frontendMode: FrontendMode = "studio";
let studioFrontend: ReturnType<typeof createStudioFrontend> | null = null;

let activeTab: TabId = "overseer";
let activeReviewSubtab: "summary" | "diff" | "trace" | "spec" = "summary";
let activeJobSubtab: "overview" | "trace" | "prompts" | "diff" = "overview";
let activeSessionId: string | undefined;
let scope: ScopeMode = "session";
let selectedJobId: string | null = null;
let selectedOrderId: string | null = null;
const classicAgyChoice = readAgySelection("classic");
let selectedOverseerId: string | null = classicAgyChoice.threadId || null;
let overseerDraftMode = !!classicAgyChoice.creating;
let classicResumeAgyConv: { id: string; title: string; cwd?: string } | null = classicAgyChoice.resume || null;
let classicLocalAgyQuery = "";
let classicLocalAgyShowAll = false;
let renderedOverseerKey: string | null = null;
const overseerDraftByThread = new Map<string, string>();
let overseerSending = false;
let dirtyOrderId: string | null = null;
let renderedOrderKey: string | null = null;
const checkedOrderIds = new Set<string>();
const FOLDER_OVERRIDES_STORAGE_KEY = "bridge-classic-folders-v1";
const folderToggleOverrides = new Map<string, boolean>();
try {
  const rawFo = localStorage.getItem(FOLDER_OVERRIDES_STORAGE_KEY);
  if (rawFo) {
    const parsed = JSON.parse(rawFo);
    if (parsed && typeof parsed === "object") {
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === "boolean") folderToggleOverrides.set(k, v);
      }
    }
  }
} catch {
  // ignore storage errors
}
function persistFolderOverrides(): void {
  try {
    const obj: Record<string, boolean> = {};
    for (const [k, v] of folderToggleOverrides.entries()) obj[k] = v;
    localStorage.setItem(FOLDER_OVERRIDES_STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // ignore storage errors
  }
}
let lastClassicOvListSig = "";
const composerDraftByOrder = new Map<string, string>();
const composerSandboxByOrder = new Map<string, SandboxLevel>();
let replyingOrderId: string | null = null;
let selectedLocalThreadId: string | null = null;
let frictionFilter: "all" | "open" | "high" = "all";
let dispatchMode: "new" | "resume" = "new";
let dispatchSelectedThread: LocalSessionSummary | null = null;
let dispatchThreads: LocalSessionSummary[] = [];

let currentSnapshot: Snapshot | null = null;
let pendingSettings: Partial<Settings> | null = null;
let localSessions: LocalSessionSummary[] = [];
let localSourceInfo: LocalSessionSourceInfo | null = null;
let localSessionDetail: LocalSessionDetail | null = null;
let reverseLogs: ReverseCallRecord[] = [];
let healthReport: HealthReport | null = null;
let pollTimer: number | null = null;
let liveClockTimer: number | null = null;
let toastTimer: number | null = null;

const $ = <T extends HTMLElement = HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

function esc(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function fmtRelTime(iso?: string): string {
  if (!iso) return "--";
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  if (ms < 5_000) return "刚刚";
  if (ms < 60_000) return `${Math.floor(ms / 1000)}s 前`;
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m 前`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)}h 前`;
  return `${Math.floor(ms / 86_400_000)}d 前`;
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

function fmtDurationMs(ms: number): string {
  const safe = Math.max(0, Number.isFinite(ms) ? ms : 0);
  if (safe < 1000) return `${Math.round(safe)}ms`;
  const totalSec = safe / 1000;
  if (totalSec < 60) return `${totalSec.toFixed(1)}s`;
  const mins = Math.floor(totalSec / 60);
  const remSec = totalSec - mins * 60;
  if (mins < 60) {
    return `${String(mins).padStart(2, "0")}:${remSec.toFixed(1).padStart(4, "0")}`;
  }
  const hrs = Math.floor(mins / 60);
  const remMin = mins - hrs * 60;
  return `${hrs}h ${String(remMin).padStart(2, "0")}m ${Math.floor(remSec).toString().padStart(2, "0")}s`;
}

function fmtOffsetMs(ms: number): string {
  const safe = Math.max(0, Number.isFinite(ms) ? ms : 0);
  const totalSec = safe / 1000;
  const mins = Math.floor(totalSec / 60);
  const remSec = totalSec - mins * 60;
  return `+${String(mins).padStart(2, "0")}:${remSec.toFixed(1).padStart(4, "0")}`;
}

function fmtWallClock(iso?: string): string {
  if (!iso) return "--:--:--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--:--:--";
  return d.toTimeString().slice(0, 8);
}

function fmtTokens(count?: number): string {
  const n = Math.max(0, Number(count) || 0);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 100_000) return `${(n / 1_000).toFixed(0)}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function fmtCacheRate(u?: { inputTokens?: number; cachedInputTokens?: number }): string {
  const inp = Number(u?.inputTokens) || 0;
  const cached = Number(u?.cachedInputTokens) || 0;
  if (inp <= 0 || cached <= 0) return "0%";
  return `${Math.min(100, Math.round((cached / inp) * 100))}%`;
}

function getPairedWorkOrderUsage(
  wo: WorkOrder,
  linkedJob?: { status?: string; tokenUsage?: TokenUsage } | null,
  linkedSummary?: { status?: string; tokenUsage?: TokenUsage } | null
): TokenUsage | undefined {
  const liveJob = linkedJob?.status === "running" ? linkedJob.tokenUsage : linkedSummary?.status === "running" ? linkedSummary.tokenUsage : undefined;
  if (liveJob) return liveJob;
  const candidates = [wo.tokenUsage, linkedJob?.tokenUsage, linkedSummary?.tokenUsage].filter((u): u is TokenUsage => Boolean(u));
  if (!candidates.length) return undefined;
  return candidates.reduce((best, cur) => ((cur.totalTokens || 0) > (best.totalTokens || 0) ? cur : best));
}

function fmtUsageTooltip(u?: TokenUsage): string {
  if (!u) return "";
  const num = (n?: number) => Math.max(0, Number(n) || 0).toLocaleString("en-US");
  return `总计 ${num(u.totalTokens)} · 输入 ${num(u.inputTokens)} · 缓存 ${num(u.cachedInputTokens)} (${fmtCacheRate(u)}) · 输出 ${num(u.outputTokens)}${u.reasoningOutputTokens ? ` · 推理 ${num(u.reasoningOutputTokens)}` : ""}`;
}

function jumpToWorkOrder(workOrderId: string): void {
  $("token-drawer")?.classList.add("hidden");
  selectedOrderId = workOrderId;
  dirtyOrderId = null;
  renderedOrderKey = null;
  activeReviewSubtab = "summary";
  switchTab("orders");
  const snap = currentSnapshot;
  if (!snap) return;
  const wo = (snap.workOrders || []).find((o) => o.id === workOrderId);
  if (wo?.jobId && wo.jobId !== selectedJobId) {
    selectedJobId = wo.jobId;
    void fetchSnapshot(true);
  }
  renderWorkOrders(snap, false);
}

function formatInlineMarkdown(escapedLine: string): string {
  let s = escapedLine;
  const codeSlots: string[] = [];
  s = s.replace(/`([^`\n]+)`/g, (_m, code) => {
    const idx = codeSlots.length;
    codeSlots.push(`<code>${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label, target) => {
    const convMatch = /^conversation:\/\/([a-zA-Z0-9._-]+)$/.exec(String(target || "").trim());
    if (convMatch) {
      const convId = convMatch[1];
      const plainLabel = String(label).replace(/\u0000CODE(\d+)\u0000/g, (_c: string, idx: string) =>
        (codeSlots[Number(idx)] || "").replace(/<\/?code>/g, "")
      );
      return `<button type="button" class="md-conv-jump" data-resume-agy-conv="${convId}" data-resume-agy-title="${plainLabel}" title="点击在 Bridge 中接续此 Antigravity 对话 (${convId})"><span class="md-conv-jump-ico" aria-hidden="true">↗</span><span>${label}</span><span class="md-conv-jump-tag">接续对话</span></button>`;
    }
    return `<span class="md-link-chip" title="${target}">${label}</span>`;
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx) => codeSlots[Number(idx)] || "");
  return s;
}

function renderMarkdown(raw: string): string {
  if (!raw || !raw.trim()) return "";
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    if (/^```/.test(line.trim())) {
      const lang = /^```\s*([a-zA-Z0-9_+#.-]*)/.exec(line.trim())?.[1] || "";
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      out.push(
        `<div class="md-code-block">` +
          `<div class="md-code-head">` +
            `<span class="md-code-lang">${esc(lang || "text")}</span>` +
            `<button type="button" class="md-code-copy-btn" data-md-copy-code="1" title="复制内容" aria-label="复制代码块">复制</button>` +
          `</div>` +
          `<pre><code>${esc(codeLines.join("\n"))}</code></pre>` +
        `</div>`
      );
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line.trim());
    if (heading) {
      const level = Math.min(4, Math.max(2, heading[1].length));
      out.push(`<h${level}>${formatInlineMarkdown(esc(heading[2].trim()))}</h${level}>`);
      i++;
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
      const parseCells = (row: string) =>
        row
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => formatInlineMarkdown(esc(c.trim())));
      const headers = parseCells(line);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        bodyRows.push(parseCells(lines[i]));
        i++;
      }
      out.push(
        `<div class="md-table-wrap"><table><thead><tr>${headers.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${bodyRows
          .map((r) => `<tr>${headers.map((_h, idx) => `<td>${r[idx] || ""}</td>`).join("")}</tr>`)
          .join("")}</tbody></table></div>`
      );
      continue;
    }

    if (/^>\s?/.test(line.trim())) {
      const qLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        qLines.push(formatInlineMarkdown(esc(lines[i].trim().replace(/^>\s?/, ""))));
        i++;
      }
      out.push(`<blockquote>${qLines.join("<br/>")}</blockquote>`);
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(`<li>${formatInlineMarkdown(esc(lines[i].replace(/^\s*[-*]\s+/, "")))}</li>`);
        i++;
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${formatInlineMarkdown(esc(lines[i].replace(/^\s*\d+\.\s+/, "")))}</li>`);
        i++;
      }
      out.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    const pLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i].trim()) &&
      !/^#{1,4}\s+/.test(lines[i].trim()) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^>\s?/.test(lines[i].trim()) &&
      !(lines[i].includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1]))
    ) {
      pLines.push(formatInlineMarkdown(esc(lines[i])));
      i++;
    }
    out.push(`<p>${pLines.join("<br/>")}</p>`);
  }

  return `<div class="md-prose">${out.join("")}</div>`;
}

function stripCritiqueSection(text: string): string {
  return text
    .replace(/\r?\n?##[ \t]+(?:Plan Critique & Risks|Critique)[ \t]*\r?\n[\s\S]*?(?=\r?\n#{1,2}[ \t]+|(?![\s\S]))/i, "")
    .trim();
}

function cleanPlainLine(raw: string): string {
  return raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/^#{1,6}\s+/, "")
    .replace(/^\s*(?:[-*]|\d+\.)\s+/, "")
    .replace(/^>\s?/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractLeadSentence(md: string, maxChars = 150): string {
  if (!md || !md.trim()) return "";
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  let inCode = false;
  for (const rawLine of lines) {
    const t = rawLine.trim();
    if (/^```/.test(t)) {
      inCode = !inCode;
      continue;
    }
    if (inCode || !t || /^#{1,6}\s+/.test(t) || /^\|?[\s:-]+\|[\s|:-]*$/.test(t)) continue;
    if (t.startsWith("|") && t.includes("|")) {
      const cells = t.replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => cleanPlainLine(c)).filter(Boolean);
      if (cells.length >= 2 && !/^(area|owner|field|字段|参数|模式)$/i.test(cells[0])) {
        const joined = cells.slice(0, 2).join("：");
        return joined.length > maxChars ? `${joined.slice(0, maxChars - 1)}…` : joined;
      }
      continue;
    }
    const plain = cleanPlainLine(t);
    if (!plain) continue;
    const sent = /^(.+?[。！？.!?])(?:\s|$)/.exec(plain)?.[1] || plain;
    return sent.length > maxChars ? `${sent.slice(0, maxChars - 1)}…` : sent;
  }
  return "";
}

function extractSectionTldr(body: string): string {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const tableKeys: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cur = lines[i].trim();
    if (cur.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        const first = lines[i].trim().replace(/^\|/, "").split("|")[0];
        const key = cleanPlainLine(first);
        if (key) tableKeys.push(key);
        i++;
      }
      break;
    }
  }
  const lead = extractLeadSentence(body, 130);
  if (tableKeys.length >= 2) {
    const preview = tableKeys.slice(0, 4).join("、") + (tableKeys.length > 4 ? ` 等 ${tableKeys.length} 项` : "");
    return `涵盖 ${tableKeys.length} 项（${preview}）`;
  }
  return lead || "点击展开查看本节详情";
}

function splitMarkdownSections(md: string): { lead: string; sections: Array<{ title: string; tldr: string; body: string }> } {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const leadLines: string[] = [];
  const sections: Array<{ title: string; bodyLines: string[] }> = [];
  let inCode = false;
  let current: { title: string; bodyLines: string[] } | null = null;

  for (const line of lines) {
    if (/^```/.test(line.trim())) inCode = !inCode;
    const m = !inCode ? /^#{2,3}\s+(.+)$/.exec(line.trim()) : null;
    if (m) {
      current = { title: cleanPlainLine(m[1]), bodyLines: [] };
      sections.push(current);
    } else if (current) {
      current.bodyLines.push(line);
    } else {
      leadLines.push(line);
    }
  }

  return {
    lead: leadLines.join("\n").trim(),
    sections: sections
      .map((s) => {
        const body = s.bodyLines.join("\n").trim();
        return { title: s.title, tldr: extractSectionTldr(body), body };
      })
      .filter((s) => s.title && s.body),
  };
}

function extractCritiqueHighlights(md: string): string[] {
  const items: string[] = [];
  for (const line of md.replace(/\r\n?/g, "\n").split("\n")) {
    if (/^\s*(?:[-*]|\d+\.)\s+/.test(line)) {
      const boldLead = /^\s*(?:[-*]|\d+\.)\s+\*\*([^*]+)\*\*/.exec(line)?.[1];
      if (boldLead) {
        items.push(cleanPlainLine(boldLead));
      } else {
        const plain = cleanPlainLine(line);
        if (plain) items.push(plain.length > 110 ? `${plain.slice(0, 109)}…` : plain);
      }
    }
  }
  if (!items.length) {
    const lead = extractLeadSentence(md, 140);
    if (lead) items.push(lead);
  }
  return items.slice(0, 5);
}

function summarizeDirs(paths: string[]): string {
  if (!paths.length) return "未限定特定文件";
  const counts = new Map<string, number>();
  for (const p of paths) {
    const norm = p.replaceAll("\\", "/");
    const parts = norm.split("/");
    const dir = parts.length >= 2 ? parts.slice(0, 2).join("/") : parts[0];
    counts.set(dir, (counts.get(dir) || 0) + 1);
  }
  const top = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([d, n]) => `${d} (${n})`);
  return top.join(" · ");
}

function summarizeTraceEvents(job: JobDetail): string {
  const events = job.events || [];
  if (!events.length) return "暂无执行轨迹事件";
  const counts: Record<string, number> = {};
  for (const ev of events) counts[ev.type] = (counts[ev.type] || 0) + 1;
  const startMs = Date.parse(job.startedAt);
  const endMs = job.status === "running" ? Date.now() : Date.parse(job.finishedAt || job.updatedAt || job.startedAt);
  let slowestMs = 0;
  let slowestLabel = "";
  for (let i = 0; i < events.length; i++) {
    const t0 = Date.parse(events[i].ts);
    const t1 = i < events.length - 1 ? Date.parse(events[i + 1].ts) : endMs;
    const dt = Number.isFinite(t1 - t0) ? Math.max(0, t1 - t0) : 0;
    if (dt > slowestMs) {
      slowestMs = dt;
      slowestLabel = events[i].type;
    }
  }
  const parts = [`共 ${events.length} 步`];
  if (counts.cmd) parts.push(`命令 ${counts.cmd}`);
  if (counts.patch) parts.push(`改文件 ${counts.patch}`);
  if (counts.search) parts.push(`检索 ${counts.search}`);
  if (counts.tool) parts.push(`工具 ${counts.tool}`);
  if (counts.error) parts.push(`报错 ${counts.error}`);
  if (Number.isFinite(endMs - startMs)) parts.push(`总耗时 ${fmtDurationMs(endMs - startMs)}`);
  if (slowestMs >= 1000) parts.push(`最慢单步 ${fmtDurationMs(slowestMs)} (${slowestLabel})`);
  return parts.join(" · ");
}

function renderTraceTimelineHtml(job: JobDetail): string {
  const events = job.events || [];
  const jobStartMs = Date.parse(job.startedAt);
  const isRunning = job.status === "running";
  const endMs = isRunning ? Date.now() : Date.parse(job.finishedAt || job.updatedAt || job.startedAt);
  const totalMs = Math.max(1, Number.isFinite(endMs - jobStartMs) ? endMs - jobStartMs : 1);

  const parsed = events.map((ev, idx) => {
    const tsMs = Date.parse(ev.ts);
    const safeTs = Number.isFinite(tsMs) ? tsMs : jobStartMs;
    const offsetMs = Math.max(0, safeTs - jobStartMs);
    const nextTs = idx < events.length - 1 ? Date.parse(events[idx + 1].ts) : endMs;
    const safeNext = Number.isFinite(nextTs) ? nextTs : safeTs;
    const stepMs = Math.max(0, safeNext - safeTs);
    const isLiveStep = isRunning && idx === events.length - 1;
    return { ev, safeTs, offsetMs, stepMs, isLiveStep };
  });

  return `
    <div class="trace-summary">
      <div class="row">
        <span class="badge ${isRunning ? "badge-sky" : "badge-emerald"}">${isRunning ? "实时计时中" : "已结束"}</span>
        <span class="trace-elapsed"${isRunning ? ` data-live-since="${jobStartMs}" data-live-prefix="总耗时 "` : ""}>总耗时 ${fmtDurationMs(totalMs)}</span>
      </div>
      <div class="muted mono">${fmtWallClock(job.startedAt)} → ${isRunning ? "进行中" : fmtWallClock(job.finishedAt || job.updatedAt)} · ${events.length} 步</div>
    </div>
    ${
      parsed.length
        ? `<div class="trace-timeline">
            ${parsed
              .map(({ ev, safeTs, offsetMs, stepMs, isLiveStep }) => {
                const pct = Math.min(100, Math.max(4, Math.round((stepMs / totalMs) * 100)));
                const isSlow = !isLiveStep && stepMs >= 15_000;
                const deltaCls = isLiveStep ? "trace-delta live" : isSlow ? "trace-delta slow" : "trace-delta";
                const barCls = isLiveStep ? "trace-bar-fill live" : isSlow ? "trace-bar-fill slow" : "trace-bar-fill";
                return `
                <div class="trace-node">
                  <span class="trace-dot type-${esc(ev.type)}${isLiveStep ? " active" : ""}"></span>
                  <div class="trace-node-head">
                    <span class="trace-offset">${fmtOffsetMs(offsetMs)}</span>
                    <span class="badge badge-outline badge-mono">${esc(ev.type)}</span>
                    <span class="${deltaCls}"${isLiveStep ? ` data-live-since="${safeTs}" data-live-prefix="进行中 "` : ""}>${isLiveStep ? `进行中 ${fmtDurationMs(stepMs)}` : `耗时 ${fmtDurationMs(stepMs)}`}</span>
                    <span class="trace-wall">${fmtWallClock(ev.ts)}</span>
                  </div>
                  <div class="trace-text">${esc(ev.text)}</div>
                  <div class="trace-bar-track" title="该步骤占总耗时约 ${pct}%">
                    <div class="${barCls}" style="width:${pct}%"></div>
                  </div>
                </div>`;
              })
              .join("")}
          </div>`
        : `<div class="empty-state">暂无执行事件</div>`
    }
  `;
}

function renderTokenCardHtml(u: TokenUsage | undefined, heading = "Token 消耗与上下文"): string {
  if (!u) return "";
  const ctxPct =
    u.contextWindow && u.lastTotalTokens !== undefined
      ? Math.min(100, Math.round((u.lastTotalTokens / u.contextWindow) * 1000) / 10)
      : null;
  const barCls = ctxPct !== null && ctxPct >= 85 ? "ctx-bar-fill danger" : ctxPct !== null && ctxPct >= 65 ? "ctx-bar-fill warn" : "ctx-bar-fill";
  return `
    <div class="token-card">
      <div class="row-between">
        <span class="field-label" style="margin:0">${esc(heading)}</span>
        <span class="badge badge-mono">${fmtTokens(u.totalTokens)} total${u.model ? ` · ${esc(u.model)}` : ""}</span>
      </div>
      <div class="token-stats-row">
        <span class="badge badge-outline">In ${fmtTokens(u.inputTokens)}</span>
        <span class="badge badge-emerald">Cached ${fmtTokens(u.cachedInputTokens)} (${fmtCacheRate(u)})</span>
        <span class="badge badge-outline">Out ${fmtTokens(u.outputTokens)}</span>
        ${u.reasoningOutputTokens > 0 ? `<span class="badge badge-sky">Reason ${fmtTokens(u.reasoningOutputTokens)}</span>` : ""}
        ${u.source ? `<span class="badge badge-outline">${esc(u.source)}</span>` : ""}
      </div>
      ${
        ctxPct !== null && u.contextWindow
          ? `<div>
              <div class="row-between muted mono" style="margin-bottom:4px">
                <span>上下文占用 ${fmtTokens(u.lastTotalTokens)} / ${fmtTokens(u.contextWindow)}</span>
                <span>${ctxPct}%</span>
              </div>
              <div class="ctx-bar-track"><div class="${barCls}" style="width:${ctxPct}%"></div></div>
            </div>`
          : ""
      }
    </div>
  `;
}

function renderTokenDrawer(usage?: UsageSummary): void {
  const drawer = $("token-drawer");
  if (!usage && currentSnapshot?.settings.activeController === "gemini") {
    drawer.innerHTML = "<bridge-gemini-quota></bridge-gemini-quota>";
    return;
  }
  if (!usage) {
    drawer.innerHTML = `<div class="muted">暂无 Token 消耗记录（任务执行或读取本地历史后自动统计）。</div>`;
    return;
  }
  const t = usage.todayTotal;
  const s = usage.scopeTotal;
  const a = usage.allTotal;
  const lc = usage.latestContext;
  const byWorkOrder = usage.byWorkOrder || [];
  const lcBarCls = lc && lc.percent >= 85 ? "ctx-bar-fill danger" : lc && lc.percent >= 65 ? "ctx-bar-fill warn" : "ctx-bar-fill";
  const ovTotalTok = (currentSnapshot?.overseerThreads || []).reduce((sum, th) => sum + (th.tokenUsage?.totalTokens || 0), 0);
  const q = currentSnapshot?.quotaSummary;
  const quotaHtml = `
    ${currentSnapshot?.settings.activeController === "gemini" ? "<bridge-gemini-quota></bridge-gemini-quota>" : ""}
    <div class="token-section">
      <div class="token-section-head">
        <span>账号剩余额度（Antigravity + Codex）</span>
        <span class="row" style="gap:6px; align-items:center">
          <span class="muted">${q?.updatedAt ? [q.agyUpdatedAt && "AGY "+fmtRelTime(q.agyUpdatedAt),q.codexUpdatedAt && "Codex "+fmtRelTime(q.codexUpdatedAt)].filter(Boolean).join(" · ") || fmtRelTime(q.updatedAt) : "暂无采样"}</span>
          <button type="button" id="btn-cl-quota-refresh" class="btn btn-xs btn-ghost" style="height:20px; padding:0 6px; font-size:11px" title="立即向本地 Codex / Antigravity 拉取实时剩余额度">↻ 刷新</button>
        </span>
      </div>
      ${
        q && ((q.agy && q.agy.length) || (q.codex && q.codex.length))
          ? `<div class="token-model-list">
              ${[...(q.agy || []), ...(q.codex || [])]
                .map((w) => {
                  const pct = Math.max(0, Math.min(100, Math.round(w.remainingPercent)));
                  const tone = pct <= 15 ? "err" : pct <= 35 ? "warn" : "ok";
                  const countdown = fmtResetCountdown(w.resetAt);
                  const resetNote = countdown ? ` · ${countdown}` : "";
                  return `<div class="st-quota-row">
                    <div class="st-quota-line"><span>${esc(w.label)}</span><span class="mono">剩余 ${pct}%${esc(resetNote)}</span></div>
                    <div class="st-meter"><div class="st-meter-fill ${tone}" style="width:${pct}%"></div></div>
                  </div>`;
                })
                .join("")}
            </div>`
          : `<div class="muted" style="font-size:11.5px">主控累计已用 ${fmtTokens(ovTotalTok)} tok · 正在采集本地额度（agy 5h/周限额 + Codex 周限额），重启新版后端或完成一轮对话后自动显示。</div>`
      }
    </div>
  `;
  drawer.innerHTML = `
    ${quotaHtml}
    <div class="token-kpi-grid">
      <div class="token-kpi">
        <span class="token-kpi-label">今日消耗 (${t.jobCount} 任务)</span>
        <span class="token-kpi-val">${fmtTokens(t.totalTokens)}</span>
        <span class="token-kpi-sub">缓存 ${fmtCacheRate(t)} · Out ${fmtTokens(t.outputTokens)}</span>
      </div>
      <div class="token-kpi">
        <span class="token-kpi-label">当前视图 (${s.jobsWithUsage}/${s.jobCount})</span>
        <span class="token-kpi-val">${fmtTokens(s.totalTokens)}</span>
        <span class="token-kpi-sub">In ${fmtTokens(s.inputTokens)} · Out ${fmtTokens(s.outputTokens)}</span>
      </div>
      <div class="token-kpi">
        <span class="token-kpi-label">全部累计 (${a.jobsWithUsage}/${a.jobCount})</span>
        <span class="token-kpi-val">${fmtTokens(a.totalTokens)}</span>
        <span class="token-kpi-sub">Reason ${fmtTokens(a.reasoningOutputTokens)}</span>
      </div>
    </div>
    ${
      lc
        ? `<div>
            <div class="row-between muted mono" style="margin-bottom:4px">
              <span class="truncate">上下文 · ${lc.workOrderId ? `${esc(lc.workOrderId)} ` : ""}${esc(lc.title)}</span>
              <span>${fmtTokens(lc.lastTotalTokens)} / ${fmtTokens(lc.contextWindow)} (${lc.percent}%)</span>
            </div>
            <div class="ctx-bar-track"><div class="${lcBarCls}" style="width:${lc.percent}%"></div></div>
          </div>`
        : ""
    }
    ${
      byWorkOrder.length
        ? `<div class="token-section">
            <div class="token-section-head">
              <span>按工单消耗 (${byWorkOrder.length})</span>
              <span class="muted">点击跳转审查</span>
            </div>
            <div class="token-model-list">
              ${byWorkOrder
                .slice(0, 8)
                .map(
                  (w) => `
                <button type="button" class="token-model-row token-wo-row mono" data-jump-wo="${esc(w.workOrderId)}" title="${esc(w.workOrderId)} · ${esc(w.title)}&#10;总计 ${w.totalTokens.toLocaleString("en-US")} · In ${w.inputTokens.toLocaleString("en-US")} · Cached ${w.cachedInputTokens.toLocaleString("en-US")} · Out ${w.outputTokens.toLocaleString("en-US")}">
                  <span class="row grow" style="min-width:0; gap:6px">
                    <span class="badge badge-mono badge-outline" style="font-size:10.5px; padding:0 5px">${esc(w.workOrderId)}</span>
                    <span class="truncate" style="font-family:var(--font-sans)">${esc(w.title)}</span>
                  </span>
                  <span style="flex:0 0 auto"><strong>${fmtTokens(w.totalTokens)}</strong> <span class="muted">(缓存 ${fmtCacheRate(w)})</span></span>
                </button>`
                )
                .join("")}
            </div>
          </div>`
        : ""
    }
    ${
      usage.byModel.length
        ? `<div class="token-section">
            <div class="token-section-head"><span>按模型汇总</span></div>
            <div class="token-model-list">
              ${usage.byModel
                .slice(0, 5)
                .map(
                  (m) => `
                <div class="token-model-row mono">
                  <span class="truncate"><strong>${esc(m.model)}</strong> · ${m.jobCount} 任务</span>
                  <span>${fmtTokens(m.totalTokens)} (缓存 ${fmtCacheRate(m)})</span>
                </div>`
                )
                .join("")}
            </div>
          </div>`
        : ""
    }
  `;
  drawer.querySelector<HTMLButtonElement>("#btn-cl-quota-refresh")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = "刷新中…";
    try {
      await fetchSnapshot(false, { refreshQuota: true });
    } finally {
      if (currentSnapshot?.usageSummary) renderTokenDrawer(currentSnapshot.usageSummary);
    }
  });
  drawer.querySelectorAll<HTMLElement>("[data-jump-wo]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.jumpWo;
      if (id) jumpToWorkOrder(id);
    });
  });
}

function applyDesktopWindowState(st: DesktopWindowState | null): void {
  if (!st || !isDesktopMode) return;
  const restored = desktopWindowState && (desktopWindowState.collapsed || !desktopWindowState.visible) && !st.collapsed && st.visible;
  desktopWindowState = st;
  document.documentElement.dataset.desktopCollapsed = st.collapsed ? "true" : "false";
  if (st.collapsed) document.querySelector<HTMLDialogElement>("#bridge-help[open]")?.close();
  if (st.collapsed) document.querySelector<HTMLDialogElement>("#bridge-profile[open]")?.close();
  if (st.collapsed) document.querySelector<HTMLDialogElement>("#center-devices[open]")?.close();
  if (st.collapsed) document.querySelector<HTMLDialogElement>("#project-center dialog[open]")?.close();
  const widthBtn = $("btn-desktop-width");
  if (widthBtn) {
    const isWide = (st.expandedBounds?.width ?? 860) >= 680;
    widthBtn.classList.toggle("pinned", isWide);
    widthBtn.title = isWide ? "当前宽屏分栏（点击切回 460px 贴边窄窗）" : "当前贴边窄窗（点击切换 860px 宽屏分栏）";
  }
  const pinBtn = $("btn-desktop-pin");
  const pillPinBtn = $("btn-pill-pin");
  if (pinBtn) {
    pinBtn.classList.toggle("pinned", Boolean(st.alwaysOnTop));
    pinBtn.title = st.alwaysOnTop ? "已始终置顶（点击取消置顶）" : "点击始终置顶 (Always on Top)";
  }
  if (pillPinBtn) {
    pillPinBtn.classList.toggle("pinned", Boolean(st.alwaysOnTop));
    pillPinBtn.title = st.alwaysOnTop ? "已置顶（点击取消置顶）" : "点击始终置顶";
  }
  studioFrontend?.syncDesktopState();
  syncDesktopPolling();
  if (restored) {
    void projectCenter?.refresh();
    if(needsWorkspaceSnapshot()) void fetchSnapshot(false);
  }
}

function renderDesktopPill(summary: DesktopSummary | null): void {
  if (!isDesktopMode) return;
  const s = summary || desktopSummary;
  const dot = $("pill-status-dot");
  const txt = $("pill-status-text");
  const draftEl = $("pill-draft-badge");
  const tokEl = $("pill-token-badge");
  if (!s) {
    dot.className = "status-dot idle";
    txt.textContent = "Bridge 待命";
    draftEl.style.display = "none";
    tokEl.textContent = "0 tok";
    return;
  }
  const hasRunning = s.runningJobs > 0;
  const hasDrafts = s.draftWorkOrders > 0;
  dot.className = `status-dot ${hasRunning ? "running" : hasDrafts ? "degraded" : s.engineState}`;
  if (hasRunning) {
    txt.textContent = s.activeJobTitle ? `运行 · ${s.activeJobTitle}` : `运行中 (${s.runningJobs})`;
    txt.title = s.activeJobTitle || `${s.runningJobs} running`;
  } else {
    txt.textContent = "Bridge 待命";
    txt.title = `${s.sandbox} · ${s.totalJobs} 任务`;
  }
  if (hasDrafts) {
    draftEl.style.display = "inline-flex";
    draftEl.textContent = `${s.draftWorkOrders} 待审`;
  } else {
    draftEl.style.display = "none";
  }
  const tokCount = hasRunning && s.activeJobTokens ? s.activeJobTokens : s.todayTokens || s.allTokens;
  tokEl.textContent = `${fmtTokens(tokCount)} tok`;
  tokEl.title = `今日 ${fmtTokens(s.todayTokens)} tok · 全部 ${fmtTokens(s.allTokens)} tok`;
}

// The tray still observes jobs and reminders while Home is visible. A pending
// queue, active goal or web turn continues to use the original workspace path.
function needsWorkspaceSnapshot() {
  return !projectCenter?.visible||getAllQueuedKeys().length>0||
    getAllGoalKeys().some(k=>getGoal(k)?.status==="active")||
    geminiWebState.turns.some(t=>["sent","generating","tool_confirmation"].includes(t.status)||
      t.dispatchKey&&t.receipt?.job_id&&!["succeeded","failed","cancelled","interrupted"].includes(t.receipt.status));
}

function syncDesktopPolling(): void {
  if (!isDesktopMode) return;
  const snap = currentSnapshot;
  const busy = !!(snap?.engine.runningJobs || snap?.counts.overseerRunning ||
    snap?.jobs.some(j=>j.status==="running") || snap?.overseerThreads?.some(t=>t.status==="running") ||
    snap?.settings.activeController==="gemini" && geminiWebState.turns.some(t=>t.dispatchKey && (["sent","generating","tool_confirmation"].includes(t.status) ||
      (t.receipt?.job_id && !["succeeded","failed","cancelled","interrupted"].includes(t.receipt.status)))));
  const delay = snapshotInterval(desktopWindowState,projectCenter?.visible&&!needsWorkspaceSnapshot()?!!desktopSummary?.runningJobs:busy);
  syncLiveClock(!!delay && !!(snap?.engine.runningJobs || snap?.counts.overseerRunning));
  if (desktopInterval === delay) return;
  desktopInterval = delay;
  if (pollTimer) window.clearInterval(pollTimer);
  pollTimer = delay ? window.setInterval(() => {
    void projectCenter?.refresh(true);
    if (!snapshotPending&&needsWorkspaceSnapshot()) void fetchSnapshot(true,{periodic:true});
  }, delay) : null;
}

function updateLiveTimers(): void {
  const now = Date.now();
  document.querySelectorAll<HTMLElement>("[data-live-since]").forEach((el) => {
    const startMs = Number(el.dataset.liveSince);
    if (!Number.isFinite(startMs)) return;
    const prefix = el.dataset.livePrefix || "";
    el.textContent = `${prefix}${fmtDurationMs(now - startMs)}`;
  });
}

function syncLiveClock(hasRunning: boolean): void {
  if (hasRunning && !liveClockTimer) {
    liveClockTimer = window.setInterval(updateLiveTimers, 250);
  } else if (!hasRunning && liveClockTimer) {
    window.clearInterval(liveClockTimer);
    liveClockTimer = null;
  }
}

function fmtBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes)) return "--";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function showToast(msg: string, isError = false): void {
  const el = $("toast");
  el.textContent = msg;
  el.classList.toggle("error", isError);
  el.classList.add("visible");
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove("visible"), 2600);
}

type UiStylePreset = "apple" | "linear" | "vercel";
const UI_STYLE_ORDER: UiStylePreset[] = ["apple", "linear", "vercel"];
const UI_STYLE_LABELS: Record<UiStylePreset, string> = {
  apple: "Apple 轻盈",
  linear: "Linear 石墨",
  vercel: "Vercel 极客",
};

function applyFrontendMode(mode: FrontendMode, persist = false): void {
  frontendMode = mode === "classic" ? "classic" : "studio";
  document.documentElement.setAttribute("data-frontend", frontendMode);
  if (persist) {
    try { window.localStorage.setItem("bridge-frontend", frontendMode); } catch { /* ignore */ }
  }
  if (currentSnapshot) {
    if (frontendMode === "studio") {
      studioFrontend?.render(currentSnapshot, false);
    } else {
      renderedOverseerKey = null;
      renderedOrderKey = null;
      renderTopbar(currentSnapshot);
      renderSettings(currentSnapshot);
      renderOverseer(currentSnapshot, false);
      renderWorkOrders(currentSnapshot, false);
      renderTasks(currentSnapshot);
      renderBoard(currentSnapshot);
      renderFrictions(currentSnapshot);
    }
  }
}

function toggleFrontendMode(): void {
  const next: FrontendMode = frontendMode === "studio" ? "classic" : "studio";
  applyFrontendMode(next, true);
  showToast(next === "studio" ? "已切到极简原生版（F2 / Alt+V 切换）" : "已切到完整监控版（F2 / Alt+V 切换）");
}

function applyTheme(theme: "light" | "dark"): void {
  document.documentElement.setAttribute("data-theme", theme);
}

function applyUiStyle(style: UiStylePreset, persist = false): void {
  const safe: UiStylePreset = UI_STYLE_ORDER.includes(style) ? style : "apple";
  document.documentElement.setAttribute("data-style", safe);
  document.querySelectorAll<HTMLButtonElement>("[data-ui-style]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.uiStyle === safe);
  });
  const styleBtn = $("btn-style");
  if (styleBtn) {
    styleBtn.title = `当前风格：${UI_STYLE_LABELS[safe]}（点击切换下一套风格）`;
  }
  if (persist) {
    try { window.localStorage.setItem("bridge-ui-style", safe); } catch { /* ignore */ }
  }
}

function applyHostTheme(ctx: Record<string, unknown> | undefined): void {
  if (!ctx) return;
  try {
    applyHostStyleVariables(ctx as never);
    const theme = ctx.theme;
    if (theme === "dark" || theme === "light") {
      applyDocumentTheme(theme);
      applyTheme(theme);
    }
  } catch {
    // Fallback to local theme tokens
  }
}

async function callServer<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  if (name === "app_overseer_send" && !args.relay_project && currentSnapshot?.settings.projectRelay?.projectId === selectedProject(currentSnapshot)) {
    args = {...args, relay_project: selectedProject(currentSnapshot), relay_ticket: currentSnapshot?.settings.projectRelay?.ticket};
  }
  if (desktopBridge) {
    return desktopBridge.invokeTool<T>(name, args);
  }
  if (standalonePreview) {
    if (name === "app_update_settings") {
      const next = structuredClone(currentSnapshot || MOCK_SNAPSHOT);
      Object.assign(next.settings, args, { revision: (next.settings.revision || 0) + 1 });
      return next as unknown as T;
    }
    return mockServerCall(name, args) as T;
  }
  const res = (await app.callServerTool({ name, arguments: args })) as ToolCallEnvelope<T>;
  if (res?.isError) {
    const errText = res.content?.map((c) => c.text).filter(Boolean).join("\n") || `${name} failed`;
    throw new Error(errText);
  }
  if (res?.structuredContent !== undefined) {
    return res.structuredContent;
  }
  const raw = res?.content?.find((c) => c.type === "text" && c.text)?.text;
  if (raw) {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return raw as unknown as T;
    }
  }
  return {} as T;
}

function mockServerCall(name: string, args: Record<string, unknown>): unknown {
  const snap = structuredClone(currentSnapshot || MOCK_SNAPSHOT);
  if (name === "app_get_snapshot") {
    if (args.scope === "all" || args.scope === "session") snap.scope = args.scope;
    const selId = typeof args.selected_job_id === "string" ? args.selected_job_id : snap.selectedJob?.jobId;
    if (selId === "cx_demo_002") {
      const j2 = snap.jobs.find((j) => j.jobId === "cx_demo_002");
      if (j2) {
        const t0 = Date.parse(j2.startedAt);
        snap.selectedJob = {
          ...j2,
          events: [
            { ts: new Date(t0).toISOString(), type: "system", text: "Created isolated detached worktree & launched exec driver" },
            { ts: new Date(t0 + 4_200).toISOString(), type: "cmd", text: "node --test tests/backend/capabilities.test.mjs" },
            { ts: new Date(t0 + 11_800).toISOString(), type: "patch", text: "Updated src/backend/engine-manager.mjs fallback guard" },
            { ts: new Date(t0 + 18_500).toISOString(), type: "cmd", text: "Running node --test tests/backend/*.test.mjs" },
          ],
          prompts: [
            { whipCount: 0, ts: j2.startedAt, text: "Implement and run dual-engine fallback verification tests in an isolated worktree." },
          ],
          lastResponse: "",
          diffStat: "1 file changed, 28 insertions(+), 4 deletions(-)",
          changedFiles: [{ status: "M", path: "src/backend/engine-manager.mjs" }],
        };
      }
    } else if (selId === "cx_demo_001") {
      snap.selectedJob = structuredClone(MOCK_SNAPSHOT.selectedJob);
    }
    return snap;
  }
  if (name === "app_update_settings") {
    const { session_id: _session, scope: _scope, selected_job_id: _job, ...changes } = args;
    snap.settings = { ...snap.settings, ...(changes as Partial<Settings>), revision: snap.settings.revision + 1 };
    currentSnapshot = snap;
    return snap;
  }
  if (name === "app_control_engine") {
    if (args.action === "switch_exec") {
      snap.engine.activeDriver = "exec";
      snap.engine.state = "degraded";
      snap.engine.fallbackReason = "Switched manually to exec driver";
    } else if (args.action === "switch_app_server" || args.action === "connect" || args.action === "reconnect") {
      snap.engine.activeDriver = "app-server";
      snap.engine.state = "ready";
      snap.engine.fallbackReason = undefined;
    } else if (args.action === "stop") {
      snap.engine.state = "idle";
    }
    currentSnapshot = snap;
    return snap;
  }
  if (name === "app_list_local_sessions") {
    const q = String(args.query || "").toLowerCase();
    const filtered = MOCK_LOCAL_SESSIONS.filter(
      (s) => !q || s.title.toLowerCase().includes(q) || s.id.toLowerCase().includes(q)
    );
    return {
      sessions: filtered,
      sourceInfo: { codexHome: "C:\\Users\\PPY\\.codex", indexEntries: MOCK_LOCAL_SESSIONS.length, usedFallbackScan: false },
    };
  }
  if (name === "app_read_local_session") {
    return { ...MOCK_LOCAL_DETAIL, id: String(args.thread_id || MOCK_LOCAL_DETAIL.id) };
  }
  if (name === "app_list_reverse_logs") {
    return { entries: MOCK_REVERSE_LOGS, total: MOCK_REVERSE_LOGS.length };
  }
  if (name === "app_run_health_check") {
    return { health: MOCK_HEALTH };
  }
  if (name === "app_board_post" && snap.board) {
    const nextSeq = snap.board.seq + 1;
    snap.board.seq = nextSeq;
    snap.board.messages.push({
      id: `m_${nextSeq}`,
      seq: nextSeq,
      from: "user",
      to: String(args.to || "overseer"),
      type: (args.type as BoardMessageType) || "note",
      body: String(args.body || ""),
      ts: new Date().toISOString(),
    });
    currentSnapshot = snap;
    return snap;
  }
  if (name === "app_board_pin" && snap.board) {
    const key = String(args.key);
    snap.board.pins = snap.board.pins.filter((p) => p.key !== key);
    snap.board.pins.push({
      key,
      title: String(args.title),
      content: String(args.content),
      updatedBy: "user",
      updatedAt: new Date().toISOString(),
    });
    currentSnapshot = snap;
    return snap;
  }
  if (name === "app_board_unpin" && snap.board) {
    snap.board.pins = snap.board.pins.filter((p) => p.key !== String(args.key));
    currentSnapshot = snap;
    return snap;
  }
  if (name === "app_board_clear" && snap.board) {
    snap.board.pins = [];
    snap.board.messages = [];
    snap.board.gap = true;
    currentSnapshot = snap;
    return snap;
  }
  if (name === "app_update_work_order") {
    const wo = snap.workOrders.find((o) => o.id === args.work_order_id);
    if (wo) {
      const { work_order_id: _id, session_id: _sid, scope: _sc, selected_job_id: _sj, ...changes } = args;
      Object.assign(wo, changes, { updatedAt: new Date().toISOString() });
      snap.counts.draftWorkOrders = snap.workOrders.filter((o) => o.status === "draft").length;
    }
    currentSnapshot = snap;
    return snap;
  }
  if (name === "app_overseer_send") {
    const prompt = String(args.prompt || "").trim();
    const stamp = new Date().toISOString();
    const threads = snap.overseerThreads || (snap.overseerThreads = []);
    if (args.thread_id) {
      const hit = threads.find((t) => t.id === args.thread_id);
      if (hit && prompt) {
        hit.turns.push({
          round: hit.turns.length,
          prompt,
          startedAt: stamp,
          finishedAt: stamp,
          status: "completed",
          response: `已收到追问：「${prompt.slice(0, 80)}」。\n\n在真实桌面端中，Antigravity 主控会继续复用会话并编排 Codex 更新对应工单。`,
          steps: ["分析上下文", "检查关联工单状态"],
        });
        hit.status = "completed";
        hit.updatedAt = stamp;
      }
    } else if (prompt) {
      const id = `OV-${String(threads.length + 1).padStart(3, "0")}`;
      threads.unshift({
        id,
        sessionId: "demo-conv-001",
        conversationId: `conv-mock-${Date.now().toString().slice(-4)}`,
        title: String(args.title || prompt).slice(0, 80),
        cwd: String(args.cwd || "D:\\agy-codex-bridge"),
        mode: (args.mode as OverseerMode) || "auto",
        status: "completed",
        createdAt: stamp,
        updatedAt: stamp,
        turns: [
          {
            round: 0,
            prompt,
            startedAt: stamp,
            finishedAt: stamp,
            status: "completed",
            response: `我是 Antigravity 主控（预览模式）。收到你的任务：\n\n> ${prompt}\n\n实际运行中，我会在此目录规划步骤、调用 \`codex_dispatch\` 下发工单，并把生成的 \`WO-xxx\` 实时关联到上方工单栏。`,
            steps: ["读取目录上下文", "规划拆分任务", "关联 Codex 工单"],
          },
        ],
      });
    }
    currentSnapshot = snap;
    return snap;
  }
  if (name === "app_overseer_abort") {
    const hit = (snap.overseerThreads || []).find((t) => t.id === args.thread_id);
    if (hit) hit.status = "aborted";
    currentSnapshot = snap;
    return snap;
  }
  if (name === "app_overseer_delete") {
    snap.overseerThreads = (snap.overseerThreads || []).filter((t) => t.id !== args.thread_id);
    currentSnapshot = snap;
    return snap;
  }
  if (name === "app_reply_work_order") {
    const wo = snap.workOrders.find((o) => o.id === args.work_order_id);
    const prompt = String(args.prompt || "").trim();
    if (wo && prompt && snap.selectedJob && snap.selectedJob.jobId === wo.jobId) {
      const nextRound = (snap.selectedJob.whipCount || 0) + 1;
      const stamp = new Date().toISOString();
      snap.selectedJob.whipCount = nextRound;
      snap.selectedJob.updatedAt = stamp;
      snap.selectedJob.prompts.push({ whipCount: nextRound, ts: stamp, text: prompt });
      const turns = snap.selectedJob.turns || [];
      turns.push({
        round: nextRound,
        prompt,
        startedAt: stamp,
        finishedAt: stamp,
        status: "completed",
        response: `已收到你的追问：「${prompt.slice(0, 80)}」。\n\n### 预览模式回复\n实际运行中，Codex 会复用原线程 \`${snap.selectedJob.threadId || "thread"}\` 继续执行并更新本轮 Diff 与 Token。`,
        eventCount: 2,
      });
      snap.selectedJob.turns = turns;
      wo.status = "reviewing";
      wo.updatedAt = stamp;
    }
    currentSnapshot = snap;
    return snap;
  }
  if (name === "app_approve_work_order") {
    const wo = snap.workOrders.find((o) => o.id === args.work_order_id);
    if (wo) {
      const { work_order_id: _id, session_id: _sid, scope: _sc, selected_job_id: _sj, raiseCeilingIfNeeded, ...edits } = args;
      Object.assign(wo, edits, {
        status: "dispatched",
        dispatchedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        jobId: `cx_mock_${Date.now().toString().slice(-4)}`,
      });
      if (raiseCeilingIfNeeded && wo.sandbox === "workspace-write") {
        snap.settings.sandbox = "workspace-write";
      }
      snap.counts.draftWorkOrders = snap.workOrders.filter((o) => o.status === "draft").length;
    }
    currentSnapshot = snap;
    return snap;
  }
  if (name === "app_export_work_orders") {
    const wanted = Array.isArray(args.work_order_ids) && args.work_order_ids.length
      ? new Set(args.work_order_ids as string[])
      : null;
    const picked = wanted ? snap.workOrders.filter((o) => wanted.has(o.id)) : snap.workOrders;
    const md = [
      `# Codex Bridge Work Orders (${picked.length})`,
      ...picked.map(
        (o) =>
          `\n## ${o.id} · ${o.title}\n- Status: ${o.status}\n- Sandbox: ${o.sandbox} (worktree=${o.worktree})\n\n### Goal\n${o.goal}\n\n### Task Brief\n\`\`\`text\n${o.prompt}\n\`\`\``
      ),
    ].join("\n");
    return { markdown: md, count: picked.length, workOrderIds: picked.map((o) => o.id) };
  }
  if (name === "app_open_terminal") {
    return {
      launched: true,
      terminalKind: "preview",
      mode: (args.mode as TerminalMode | undefined) || snap.settings.terminalMode || "watch-then-tui",
      jobId: (args.job_id as string | undefined) || null,
      threadId: (args.thread_id as string | undefined) || null,
    };
  }
  if (name === "app_log_friction") {
    const seq = snap.frictions.length + 1;
    const stamp = new Date().toISOString();
    const rec: FrictionRecord = {
      id: `FR-${String(seq).padStart(3, "0")}`,
      ts: stamp,
      updatedAt: stamp,
      source: "user",
      category: (args.category as FrictionCategory) || "manual_note",
      severity: (args.severity as FrictionSeverity) || "medium",
      phase: (args.phase as FrictionPhase) || "other",
      status: "open",
      summary: String(args.summary || ""),
      detail: args.detail ? String(args.detail) : undefined,
      suggestion: args.suggestion ? String(args.suggestion) : undefined,
      jobId: args.selected_job_id ? String(args.selected_job_id) : undefined,
      sessionId: activeSessionId,
    };
    snap.frictions.unshift(rec);
    snap.counts.totalFrictions = snap.frictions.length;
    snap.counts.openFrictions = snap.frictions.filter((f) => f.status === "open").length;
    currentSnapshot = snap;
    return snap;
  }
  if (name === "app_update_friction") {
    const hit = snap.frictions.find((f) => f.id === args.friction_id);
    if (hit) {
      if (args.status) hit.status = args.status as FrictionRecord["status"];
      if (args.resolutionNote !== undefined) hit.resolutionNote = String(args.resolutionNote || "") || undefined;
      hit.updatedAt = new Date().toISOString();
      snap.counts.openFrictions = snap.frictions.filter((f) => f.status === "open").length;
    }
    currentSnapshot = snap;
    return snap;
  }
  if (name === "app_clear_friction") {
    const mode = String(args.mode || "resolved");
    snap.frictions = mode === "all" ? [] : snap.frictions.filter((f) => f.status === "open");
    snap.counts.totalFrictions = snap.frictions.length;
    snap.counts.openFrictions = snap.frictions.filter((f) => f.status === "open").length;
    currentSnapshot = snap;
    return snap;
  }
  if (name === "app_export_friction") {
    const picked = snap.frictions;
    const md = [
      `# Codex Bridge Friction Report (${picked.length})`,
      ...picked.map(
        (f) => `\n## ${f.id} · [${f.status}] ${f.category} (${f.severity})\n- Summary: ${f.summary}${f.suggestion ? `\n- Suggestion: ${f.suggestion}` : ""}`
      ),
    ].join("\n");
    return {
      markdown: md,
      count: picked.length,
      openCount: picked.filter((f) => f.status === "open").length,
      frictionIds: picked.map((f) => f.id),
    };
  }
  return snap;
}

async function openTerminal(params: {
  job_id?: string;
  thread_id?: string;
  new_session?: boolean;
  cwd?: string;
  sandbox?: SandboxLevel;
  mode?: TerminalMode;
}): Promise<void> {
  try {
    const res = await callServer<{
      launched: boolean;
      terminalKind?: string;
      mode?: string;
    }>("app_open_terminal", {
      session_id: activeSessionId,
      scope,
      ...params,
    });
    if (res.terminalKind === "preview") {
      showToast("预览模式已模拟弹出终端 (实际宿主中将拉起独立终端)");
    } else if (res.launched) {
      showToast(`已弹出独立终端 (${res.terminalKind || "terminal"} · ${res.mode || "codex"})`);
    } else {
      showToast("未能拉起终端", true);
    }
  } catch (err) {
    showToast(`打开终端失败: ${String(err)}`, true);
  }
}

const GEMINI_WEB_URL = "https://gemini.google.com/app";

async function copyTextWithFallback(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

interface GeminiWebState {
  bound: boolean;
  connected?: boolean;
  nativeStatus?: "starting" | "missing" | "failed" | "waiting" | "connected";
  instance?: string;
  revision?: number;
  catalogProfile?: string;
  canReadWebChats?: boolean;
  canCheckFirst?: boolean;
  canRefreshPage?: boolean;
  refreshingPage?: boolean;
  autoRefreshingPage?: boolean;
  checkSuccessorId?: string;
  draftCheck?: {request_id:string; loading:boolean; error?:string; token?:string};
  firstCheck?: {request_id:string; loading:boolean; error?:string; canonical?:string; title?:string; token?:string};
  canReadHistory?: boolean;
  readingHistory?: boolean;
  hasEarlierHistory?: boolean;
  historyError?: string;
  webHistory?: {id:string; query:string; text:string; truncated:boolean}[];
  webChats?: {loading:boolean; error?:string; chats:{url:string; title:string}[]};
  projectFolders?: Record<string, string>;
  conversations?: {url: string; title: string; lastUsedAt: number; project?: string | null; folder?: string | null}[];
  drafts?: {url: string; title?: string | null; requestId?: string | null; folder?: string | null}[];
  error?: string;
  refreshingQuota?: boolean;
  receiptError?: string;
  quota?: {status: string; checkedAt: string; value?: {text: string; observedAt: string}};
  attention?: string;
  selectionNeedsReview?: boolean;
  binding?: { profile: string; url: string } | null;
  turns: { request_id: string; status: string; reply?: string; preview?: string; draft?: string; prompt?: string; detail?: string;
    preparationFailure?: {version?:string;reason:string;first?:number;fields?:string};
    conversation?: string; attention?: string; profile?: string; newKey?: string; clickIntentAt?: number; clickedAt?: number; confirmedAt?: number; dispatchKey?: string; optionalDispatch?: boolean; project?:string;
    receipt?: { job_id?:string; status: string; codex_session_id?:string; summary?:string; model?:string; reasoning_effort?:string;
      pending_review?:boolean;review_note?:string;work_order_id?:string } }[];
}
let geminiWebState: GeminiWebState = { bound: false, turns: [] };
const nativeConnectionHints = {
  starting: "正在启动 Gemini 本机通道…",
  missing: "缺少 GeminiPipe.exe。请在 Bridge 仓库运行 scripts/install-gemini-native.ps1 安装本机通道。",
  failed: "Gemini 本机通道启动失败。请检查是否已有 Bridge 实例占用通道，以及 GeminiPipe.exe 是否有执行权限。",
  waiting: "本机通道已就绪，等待 Chrome 扩展连接。请在常用的 Chrome 配置中启用 ACBridge Gemini 扩展。",
};
const geminiStatuses: Record<string, string> = {
  pending: "请求已保存，等待网页准备", click_intent: "已记录即将点击，等待网页确认",
  sent: "已确认发送，等待回答", generating: "正在生成", tool_confirmation: "等待网页工具确认",
  interrupted: "生成中断", page_changed: "无法识别页面状态", review: "待核对", completed: "已收到最终回答",
  rejected: "未授权发送", closed: "已手动结束",
};
let choosingGemini = false;
let failedChoice: {profile: string; url: string; error: string} | null = null;
const displayedGemini = () => failedChoice || geminiWebState.binding;
function geminiCanSend() {
  return !!geminiWebState.bound && !failedChoice && !choosingGemini && !openGeminiTurn(geminiWebState);
}
function geminiConversationTitle(url?: string) {
  if (!url) return "选择对话";
  if (url === "new") return "新对话草稿";
  if (url.startsWith("new:")) {
    const local = readGeminiDraft(geminiWebState.catalogProfile || geminiWebState.binding?.profile, url);
    const title = (local.text || geminiWebState.drafts?.find(d => d.url === url)?.title || "").replace(/\s+/g, " ").trim().slice(0, 48);
    return title ? "草稿 · " + title : "新对话";
  }
  return geminiWebState.conversations?.find(c => c.url === url)?.title ||
    "Gemini 对话 · " + url.split("/").pop();
}
const geminiDraftKey = (profile?: string, url?: string) => "bridge.gemini.draft." + (profile || "") + "." + (url || "");
function readGeminiDraft(profile: string | undefined, url: string) {
  const key = geminiDraftKey(profile, url);
  return {text: localStorage.getItem(key) || "", request: localStorage.getItem(key + ".request")};
}
function syncGeminiControls() {
  document.querySelectorAll<HTMLElement>("bridge-gemini-notice").forEach(paintGeminiNotice);
  const b = displayedGemini();
  const key = geminiDraftKey(b?.profile, b?.url);
  document.querySelectorAll<HTMLTextAreaElement>("textarea[data-gemini-draft]").forEach(input => {
    input.readOnly = choosingGemini;
    if (input.dataset.geminiDraft !== key) {
      input.dataset.geminiDraft = key;
      input.value = localStorage.getItem(key) || "";
      input.oninput = () => {
        const draftKey = input.dataset.geminiDraft!;
        localStorage.setItem(draftKey, input.value);
        localStorage.removeItem(draftKey + ".request");
        if (b?.url.startsWith("new:")) {
          document.querySelectorAll<HTMLElement>("bridge-gemini-picker").forEach(paintGeminiPicker);
          syncGeminiSidebar();
        }
      };
    }
  });
  const prior = !choosingGemini && !failedChoice && reviewableGeminiTurn(geminiWebState);
  document.querySelectorAll<HTMLButtonElement>("[data-gemini-send]").forEach(btn => {
    btn.disabled = !geminiCanSend();
    let review = btn.parentElement?.querySelector<HTMLButtonElement>("[data-gemini-check-previous]");
    if (!prior) { review?.remove(); return; }
    if (!review) {
      review = document.createElement("button"); review.type = "button"; review.className = "st-gemini-btn";
      review.dataset.geminiCheckPrevious = "";
      btn.after(review);
    }
    if (geminiWebState.draftCheck?.request_id === prior.request_id) {
      setupDraftButton(review, prior, geminiWebState.draftCheck);
      return;
    }
    const check = geminiWebState.firstCheck?.request_id === prior.request_id ? geminiWebState.firstCheck : null;
    review.textContent = check?.loading ? "正在核对上一轮…" : check?.token ? "确认上一轮提问" : "核对上一轮提问";
    review.title = check?.error || "核对原网页中的上一轮提问，当前草稿会保留";
    review.disabled = !!check?.loading;
    review.onclick = () => { void checkGeminiQuestion(prior); };
  });
  document.querySelectorAll<HTMLElement>("[data-gemini-selected-title]").forEach(el => { el.textContent = geminiConversationTitle(b?.url); });
  document.querySelectorAll<HTMLElement>("bridge-gemini-picker").forEach(paintGeminiPicker);
  syncGeminiSidebar();
}
function syncGeminiSidebar() {
  document.querySelectorAll<HTMLElement>("bridge-gemini-list").forEach(paintGeminiList);
  const count = geminiSidebarChats(geminiWebState, readGeminiDraft).length;
  document.querySelectorAll<HTMLElement>("[data-gemini-count]").forEach(el => { el.textContent = count ? String(count) : ""; });
}
async function chooseGemini(url: string, importProfile?: string) {
  if (choosingGemini || !url || !desktopBridge?.geminiWeb) return;
  choosingGemini = true;
  syncGeminiControls();
  document.querySelectorAll<HTMLElement>("bridge-gemini-replies").forEach(paintGeminiReplies);
  try {
    const retryDraft = geminiDraftKey(geminiWebState.binding?.profile, "new");
    const welcome = localStorage.getItem(retryDraft) || (!geminiWebState.binding && localStorage.getItem(geminiDraftKey()));
    const current = geminiWebState.binding;
    const local = current && readGeminiDraft(current.profile, current.url);
    const assigned = geminiWebState.drafts?.find(d => d.url === current?.url)?.folder;
    const emptyDraft = current?.url.startsWith("new:") && !assigned && local && !local.text && !local.request ? current : undefined;
    const state = await desktopBridge.geminiWeb("select", {url, emptyDraft, importProfile});
    failedChoice = null;
    if (welcome && state.binding && url === "new") {
      localStorage.setItem(geminiDraftKey(state.binding.profile, state.binding.url), welcome);
      localStorage.removeItem(geminiDraftKey());
      localStorage.removeItem(retryDraft);
      document.querySelectorAll<HTMLTextAreaElement>("textarea[data-gemini-draft]").forEach(el => { el.dataset.geminiDraft = ""; });
    }
    updateGeminiWeb(state);
    document.querySelector("#st-pop-ov-resume")?.dispatchEvent(new Event("gemini-selected"));
  } catch (err) {
    failedChoice = {url, profile: geminiWebState.binding?.profile || "", error: String(err)};
    showToast(failedChoice.error, true);
  } finally {
    choosingGemini = false;
    syncGeminiControls();
    document.querySelectorAll<HTMLElement>("bridge-gemini-replies").forEach(paintGeminiReplies);
    Array.from(document.querySelectorAll<HTMLTextAreaElement>("textarea[data-gemini-draft]"))
      .find(el => el.getClientRects().length)?.focus();
  }
}
const geminiRailFolds = new Map<string, boolean>();
const geminiRailQueries = new Map<string, string>();
let readingWebChats = false;
async function readWebChats() {
  if (readingWebChats || geminiWebState.webChats?.loading || !desktopBridge?.geminiWeb) return;
  readingWebChats = true;
  try { updateGeminiWeb(await desktopBridge.geminiWeb("discover")); }
  catch (err) { showToast(String(err), true); }
  finally { readingWebChats = false; }
}
async function removeGeminiDraft(profile:string,url:string,title:string,request_id:string|null) {
  if (!desktopBridge || !profile || !window.confirm("从 Bridge 移除本地草稿「"+title+"」？网页和 Codex 对话会保留。")) return;
  const turn=openGeminiTurn(geminiWebState,{profile,url});
  const selected=geminiWebState.binding?.url===url && geminiWebState.binding?.profile===profile;
  if (turn && (!selected || turn.request_id!==request_id || turn.status!=="review" || turn.clickIntentAt))
    throw Error("这条草稿还有待核对的轮次，请先回原对话处理");
  const state=await desktopBridge.geminiWeb(turn ? "forget" : "forget_draft",{profile,url,request_id});
  const key=geminiDraftKey(profile,url);
  localStorage.removeItem(key);
  localStorage.removeItem(key+".request");
  if (request_id) finishManualTurn(localStorage,request_id,{profile,url});
  updateGeminiWeb(state);
}
async function requestRemoval(target:RemovalTarget) {
  const api=desktopBridge;
  if (!api?.previewRemoval) return showToast("请使用新版 Bridge 桌面端",true);
  const fail=(message:string)=>showToast(message,true);
  try {
    const plan=await api.previewRemoval(target);
    chooseRemoval(plan,async selection=>{
      try {
        if ((await api.removeConversation(plan,selection)).cancelled) return;
      } catch(e) {
        if (plan.kind==="gemini") refreshGeminiWeb();
        await fetchSnapshot(true);
        throw e;
      }
      showToast(selection.original || selection.codex.length ? "已删除勾选的原对话" : "已从 Bridge 移除");
      if (plan.kind==="gemini") refreshGeminiWeb();
      if (plan.kind==="overseer" && selectedOverseerId===plan.id) selectedOverseerId=null;
      if (selection.original && classicResumeAgyConv?.id===plan.original) classicResumeAgyConv=null;
      const ids=plan.kind==="codex" ? [plan.id] : selection.codex;
      if (ids.length) {
        if (dispatchSelectedThread && ids.includes(dispatchSelectedThread.id)) dispatchSelectedThread=null;
        dispatchThreads=dispatchThreads.filter(t=>!ids.includes(t.id));
        if (selectedLocalThreadId && ids.includes(selectedLocalThreadId)) {
          selectedLocalThreadId=null; localSessionDetail=null; renderLocalSessionDetail();
        }
        if (localSessions.length) void loadLocalSessions();
        document.querySelectorAll("bridge-project-relay").forEach(el=>el.dispatchEvent(new Event("project-change")));
      }
      studioFrontend?.refreshRemovedConversations(ids,selection.original ? plan.original : "");
      await fetchSnapshot(true);
    },fail);
  } catch(e) { fail(String(e)); }
}
function paintGeminiList(panel: HTMLElement) {
  const profile = geminiWebState.catalogProfile || "";
  let search = panel.querySelector<HTMLInputElement>("input[type=search]");
  if (!search) {
    search = document.createElement("input");
    search.type = "search"; search.className = "st-local-agy-search";
    search.placeholder = "搜索标题 / 日期 / ID / 目录…";
    search.setAttribute("aria-label", "搜索 Gemini 对话");
    search.oninput = () => {
      geminiRailQueries.set(panel.dataset.profile || "", search.value);
      paintGeminiList(panel);
      if (search.value.trim() && !geminiWebState.webChats && geminiWebState.canReadWebChats) void readWebChats();
    };
    panel.append(search, document.createElement("div"));
  }
  if (panel.dataset.profile !== profile) { panel.dataset.profile = profile; search.value = geminiRailQueries.get(profile) || ""; }
  const query = search.value.trim();
  const chats = geminiSidebarChats(geminiWebState, readGeminiDraft);
  const binding = displayedGemini();
  const groups = geminiFolderGroups(filterGeminiChats(chats, query, geminiWebState.projectFolders), geminiWebState.projectFolders);
  const web = geminiWebState.webChats;
  const remote = filterGeminiChats(web?.chats || [], query);
  const signature = JSON.stringify([groups, web, query, profile, binding, choosingGemini, geminiWebState.canReadWebChats, geminiWebState.connected, geminiWebState.instance, !!desktopBridge?.geminiWeb]);
  if (panel.dataset.signature === signature) return;
  panel.dataset.signature = signature;
  const studio = !!panel.closest("#studio-shell");
  const list = document.createDocumentFragment();
  function makeGroup(key: string, label: string, path: string, count: number, website = false) {
    const folder = document.createElement("details");
    folder.className = studio ? "st-folder" : "folder-group";
    const foldKey = JSON.stringify([profile, website, key, !!query]);
    folder.open = geminiRailFolds.get(foldKey) ?? (!!query || !website);
    const head = document.createElement("summary");
    head.className = studio ? "st-folder-head" : "folder-group-head";
    head.title = path || label;
    head.onclick = () => {
      geminiRailFolds.set(foldKey, !folder.open);
      if (website && !folder.open && !geminiWebState.webChats && geminiWebState.canReadWebChats) void readWebChats();
    };
    const caret = document.createElement("span");
    caret.className = studio ? "st-folder-caret" : "folder-caret";
    caret.textContent = "▸";
    const name = document.createElement("span");
    name.className = "truncate";
    name.textContent = label;
    const badge = document.createElement("span");
    badge.className = studio ? "st-folder-count" : "folder-count";
    badge.textContent = website && !web ? "" : String(count);
    head.append(caret, name, badge);
    const rows = document.createElement("div");
    rows.className = studio ? "st-folder-items" : "folder-group-body";
    folder.append(head, rows);
    list.append(folder);
    return rows;
  }
  function addRow(rows: HTMLElement, chat: {url:string; title:string; draftStatus?:string; lastUsedAt?:number}, website = false) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = studio ? "st-row" : "item-row";
      if (chat.url === binding?.url) {
        row.classList.add(studio ? "active" : "selected");
        row.setAttribute("aria-current", "true");
      }
      row.disabled = choosingGemini || !desktopBridge?.geminiWeb;
      const title = document.createElement("span");
      title.className = studio ? "st-row-title" : "item-title";
      title.textContent = chat.title || geminiConversationTitle(chat.url);
      row.title = title.textContent;
      row.append(title);
      if (chat.draftStatus) {
        const status = document.createElement("span");
        status.className = studio ? "st-row-sub" : "item-meta";
        status.textContent = chat.draftStatus === "draft" ? "本地草稿" : "草稿 · " + (geminiStatuses[chat.draftStatus] || chat.draftStatus);
        row.append(status);
      } else if (chat.lastUsedAt) {
        const time = document.createElement("time");
        time.className = studio ? "st-row-sub" : "item-meta";
        time.dateTime = new Date(chat.lastUsedAt).toISOString();
        time.textContent = fmtRelTime(time.dateTime);
        time.title = new Date(chat.lastUsedAt).toLocaleString();
        row.append(time);
      }
      row.onclick = () => void chooseGemini(chat.url, website ? profile : undefined);
      const entry=document.createElement("div"); entry.className="rail-entry";
      const remove=document.createElement("button");
      remove.type="button"; remove.className="rail-remove"; remove.disabled=row.disabled;
      remove.textContent=chat.draftStatus ? "移除" : "删除";
      remove.setAttribute("aria-label",remove.textContent+" "+title.textContent);
      const request=geminiWebState.drafts?.find(d=>d.url===chat.url)?.requestId || null;
      remove.onclick=()=>void (chat.draftStatus ? removeGeminiDraft(profile,chat.url,chat.title,request) :
        requestRemoval({kind:"gemini",id:chat.url,profile})).catch(e=>showToast(String(e),true));
      entry.append(row,remove);
      rows.append(entry);
  }
  for (const group of groups) {
    const rows = makeGroup(group.key, group.name, group.path, group.chats.length);
    for (const chat of group.chats) addRow(rows, chat);
  }
  if (!groups.length) {
    const empty = document.createElement("div");
    empty.className = studio ? "st-rail-empty" : "empty-state";
    empty.textContent = query ? "没有匹配的本地对话或草稿。" : !geminiWebState.instance ? "正在读取本地对话…" : "还没有已保存的对话。可新建对话，或从下方选择网页旧聊天。";
    list.append(empty);
  }
  const rows = makeGroup("", "Gemini 网页对话", "从当前 Chrome 配置导入网页旧聊天", remote.length, true);
  const refresh = document.createElement("button");
  refresh.type = "button"; refresh.className = "st-chip-btn";
  refresh.textContent = web?.loading ? "正在读取…" : "刷新网页对话";
  refresh.disabled = !geminiWebState.canReadWebChats || !!web?.loading;
  refresh.onclick = () => void readWebChats();
  rows.append(refresh);
  if (!remote.length && !web?.loading) {
    const hint = document.createElement("div"); hint.className = "st-local-agy-empty";
    hint.textContent = !geminiWebState.connected ? "请连接原 Chrome 配置。" : !geminiWebState.canReadWebChats ? "请重新加载 ACBridge Gemini 4.2.0 或更高版本。" :
      web?.error || (query && web?.chats.length ? "没有匹配的网页对话。" : web ? "没有读到可导入的旧聊天。可在 Gemini 打开旧对话或展开网页侧栏，再点刷新。" : "可读取已打开的聊天和 Gemini 侧栏里已加载的旧聊天。");
    rows.append(hint);
  }
  // The web catalog can contain 200 rows. Avoid recreating a collapsed
  // catalog (including its delete handlers) on every draft edit.
  const folder=rows.parentElement as HTMLDetailsElement;
  const showRemote=()=>{
    if (!folder.open) return;
    folder.ontoggle=null;
    for (const chat of remote) addRow(rows, chat, true);
  };
  if (folder.open) showRemote();
  else folder.ontoggle=showRemote;
  panel.lastElementChild!.replaceChildren(list);
}
function geminiRefreshPageButton(binding: {profile:string; url:string}) {
  const button = document.createElement("button"); button.type = "button"; button.className = "st-gemini-btn";
  button.textContent = geminiWebState.refreshingPage ? "正在刷新 Gemini 页面…" : "刷新 Gemini 页面";
  button.title = "在后台检查所选标签页，页面脚本未响应或版本过旧时刷新原页";
  button.disabled = choosingGemini || !!geminiWebState.refreshingPage;
  button.onclick = async () => {
    button.disabled = true;
    try {
      const state = await desktopBridge?.geminiWeb("refresh_page",binding);
      if (state) updateGeminiWeb(state);
    } catch (err) { button.disabled = false; showToast(String(err),true); }
  };
  return button;
}
function paintGeminiPicker(panel: HTMLElement) {
  const {conversations = []} = geminiWebState;
  const drafts = savedGeminiDrafts(geminiWebState, readGeminiDraft);
  const binding = displayedGemini();
  const profile = geminiWebState.catalogProfile || geminiWebState.binding?.profile;
  const draftRequests = new Map(geminiWebState.drafts?.map(d => [d.url, d.requestId || null]));
  const chat = conversations.find(c => c.url === binding?.url) || geminiWebState.drafts?.find(d => d.url === binding?.url);
  const folder = geminiChatFolder(chat, geminiWebState.projectFolders);
  const signature = JSON.stringify([profile, binding, conversations, drafts, [...draftRequests], folder, choosingGemini, geminiWebState.connected, geminiWebState.bound, geminiWebState.canRefreshPage, geminiWebState.refreshingPage, geminiWebState.error]);
  if (panel.dataset.signature === signature) return;
  panel.dataset.signature = signature;
  const select = document.createElement("select");
  select.className = "select select-compact st-inline-select";
  select.setAttribute("aria-label", "选择 Gemini 对话");
  select.disabled = choosingGemini || !desktopBridge?.geminiWeb;
  select.add(new Option("选择对话", ""));
  select.options[0].disabled = true;
  select.add(new Option("＋ 新建对话", "new"));
  const selectedDraft = drafts.find(d => d.url === binding?.url);
  if (!panel.hasAttribute("data-menu") && selectedDraft) select.add(new Option(selectedDraft.title, selectedDraft.url));
  if (conversations.length) {
    const group = document.createElement("optgroup"); group.label = "最近对话";
    for (const c of conversations) {
      const time = c.lastUsedAt ? new Date(c.lastUsedAt).toLocaleString() : "";
      group.append(new Option([geminiConversationTitle(c.url), time].filter(Boolean).join(" · "), c.url));
    }
    select.append(group);
  }
  select.value = binding?.url.startsWith("new:") && !drafts.some(d => d.url === binding.url) ? "new" : binding?.url || "";
  select.onchange = () => void chooseGemini(select.value);
  const draftsOpen = panel.querySelector<HTMLDetailsElement>("details")?.open || false;
  if (panel.hasAttribute("data-menu")) {
    panel.replaceChildren();
    for (const group of [select, ...Array.from(select.querySelectorAll("optgroup"))]) {
      if (group.tagName === "OPTGROUP") {
        const heading = document.createElement("div"); heading.className = "st-pop-label";
        heading.textContent = (group as HTMLOptGroupElement).label; panel.append(heading);
      }
      for (const opt of Array.from(group.children)) {
        if (!(opt instanceof HTMLOptionElement) || !opt.value) continue;
        const button = document.createElement("button"); button.type = "button";
        button.className = "st-text-action"; button.style.display = "block"; button.textContent = opt.text;
        button.disabled = select.disabled; button.onclick = () => void chooseGemini(opt.value);
        panel.append(button);
      }
    }
  } else panel.replaceChildren(select);
  if (drafts.length) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.className = "st-pop-label";
    summary.textContent = "已保存草稿（" + drafts.length + "）";
    details.open = draftsOpen;
    details.append(summary);
    for (const draft of drafts) {
      const row = document.createElement("div");
      row.className = "row";
      const open = document.createElement("button");
      open.type = "button"; open.className = "st-text-action truncate";
      open.textContent = open.title = draft.title;
      open.disabled = select.disabled;
      open.onclick = () => void chooseGemini(draft.url);
      const remove = document.createElement("button");
      remove.type = "button"; remove.className = "st-chip-btn"; remove.textContent = "移除";
      remove.setAttribute("aria-label", "移除本地草稿 " + draft.title);
      remove.disabled = select.disabled || !profile;
      remove.onclick = () => void removeGeminiDraft(profile || "",draft.url,draft.title,draftRequests.get(draft.url)||null)
        .catch(err=>showToast(String(err),true));
      row.append(open, remove);
      details.append(row);
    }
    panel.append(details);
  }
  const canRefresh = binding && !failedChoice && geminiWebState.canRefreshPage;
  if (canRefresh) panel.append(geminiRefreshPageButton(binding));
  if (binding && (!geminiWebState.bound || failedChoice) && !(canRefresh && (geminiWebState.refreshingPage || /旧脚本|页面脚本未响应/.test(geminiWebState.error || "")))) {
    const retry = document.createElement("button"); retry.type = "button"; retry.className = "st-chip-btn";
    retry.textContent = "重新打开"; retry.disabled = choosingGemini || !geminiWebState.connected;
    retry.onclick = () => void chooseGemini(binding.url);
    panel.append(retry);
  }
  if (binding && !failedChoice) {
    const assign = document.createElement("button"); assign.type = "button"; assign.className = "st-chip-btn";
    assign.textContent = folder ? "更改本地目录" : "关联本地目录";
    assign.title = folder || "选择此对话在左栏归入的项目目录";
    assign.disabled = choosingGemini || !desktopBridge?.pickDirectory;
    assign.onclick = async () => {
      try {
        const picked = await desktopBridge?.pickDirectory(folder || undefined);
        if (picked?.canceled || !picked?.path || !desktopBridge) return;
        updateGeminiWeb(await desktopBridge.geminiWeb("set_folder", {...binding, folder:picked.path}));
      } catch (err) { showToast(String(err), true); }
    };
    panel.append(assign);
    const remove = document.createElement("button"); remove.type = "button"; remove.className = "st-chip-btn";
    remove.textContent = binding.url.startsWith("new:") ? "移除草稿" : "移除或删除对话";
    remove.disabled = choosingGemini;
    remove.onclick = async () => {
      const turn = openGeminiTurn(geminiWebState, binding);
      if (!turn && !binding.url.startsWith("new:")) return requestRemoval({kind:"gemini",id:binding.url,profile:binding.profile});
      const activeHere = !!turn;
      if (!window.confirm("从 Bridge 列表移除这个对话？" + (activeHere ? "同时停止跟踪这一轮。" : "") + "Gemini 网页和 Codex 任务会保留。")) return;
      try {
        const state = await desktopBridge?.geminiWeb("forget", {profile:binding.profile, url:binding.url, request_id:activeHere ? turn.request_id : undefined});
        if (state) updateGeminiWeb(state);
      } catch (e) { showToast(String(e), true); }
    };
    panel.append(remove);
  }
}
function attendGemini(request_id?: string) {
  void desktopBridge?.geminiWeb("attend", {request_id}).catch(err => showToast(String(err), true));
}
function geminiAttentionButton(request?: string, label = "去 Gemini 处理") {
  const button = document.createElement("button"); button.type = "button"; button.className = "st-gemini-btn";
  button.textContent = label; button.onclick = () => attendGemini(request);
  return button;
}
function setupDraftButton(button:HTMLButtonElement, turn:GeminiWebState["turns"][number], check:NonNullable<GeminiWebState["draftCheck"]>) {
  button.textContent = check.loading ? "正在核对原草稿…" : check.token ? "继续发送原草稿" : "重新核对原草稿";
  button.title = check.error || "沿用原项目和 Codex 对话，仅发送已核对的网页草稿";
  button.disabled = check.loading;
  button.onclick = async () => {
    if (check.loading || choosingGemini || failedChoice || !desktopBridge ||
        reviewableGeminiTurn(geminiWebState)?.request_id !== turn.request_id) return;
    if (check.token && (selectedProject(currentSnapshot) !== turn.project ||
        localStorage.getItem(geminiDraftKey(turn.profile,turn.conversation)) !== turn.draft)) {
      showToast("Bridge 草稿或项目已变化，请先核对原任务。",true);
      return;
    }
    button.disabled = true;
    try {
      updateGeminiWeb(await desktopBridge.geminiWeb(check.token ? "continue_draft" : "check_draft",
        {request_id:turn.request_id, token:check.token}));
    } catch (e) { showToast(String(e),true); syncGeminiControls(); }
  };
}
async function checkGeminiQuestion(turn: GeminiWebState["turns"][number]) {
  if (turn.profile !== geminiWebState.binding?.profile || turn.conversation !== geminiWebState.binding?.url) return;
  const check = geminiWebState.firstCheck?.request_id === turn.request_id ? geminiWebState.firstCheck : null;
  if (check?.loading) return;
  if (check?.token && !window.confirm(["确认这是上一轮发送的提问？", check.title, check.canonical, turn.draft || turn.prompt].filter(Boolean).join("\n"))) return;
  try {
    const state = await desktopBridge?.geminiWeb(check?.token ? "confirm_first" : "find_first", {request_id:turn.request_id, token:check?.token});
    if (state) updateGeminiWeb(state);
  } catch (err) { showToast(String(err), true); }
}
function paintGeminiNotice(host: HTMLElement) {
  const notices = currentSnapshot?.settings.activeController === "gemini" ? geminiHeaderNotices(geminiWebState) : [];
  const notice = notices.find(n => n.turn.request_id === host.dataset.request) || notices[0];
  host.hidden = !notice;
  if (!notice) {
    if (host.firstChild) host.replaceChildren();
    return;
  }
  const {turn, selected} = notice;
  // Keep the open popover and keyboard focus through status polls for the same turn.
  host.dataset.request = turn.request_id;
  if (!host.firstChild) {
    host.innerHTML = `<button type="button" class="badge badge-amber" data-notice-toggle></button>
      <section popover="auto" class="gemini-notice-panel" aria-label="Gemini 轮次状态">
        <select data-turns aria-label="选择要查看的 Gemini 轮次"></select><strong></strong><p></p><small></small>
        <details data-continue-picker hidden><summary>选择已有网页对话继续</summary>
          <select data-continue-chat aria-label="选择要接续的 Gemini 网页对话"></select>
          <small data-continue-status role="status"></small>
        </details>
        <div class="gemini-notice-actions">
          <button type="button" class="st-gemini-btn" data-select>切回原对话</button>
          <button type="button" class="st-gemini-btn" data-attend>去 Gemini 处理</button>
          <button type="button" class="st-gemini-btn" data-find-first>找回网页回复</button>
          <button type="button" class="st-gemini-btn" data-release>结束本轮</button>
        </div>
      </section>`;
  }
  const panel = host.querySelector<HTMLElement>("[popover]")!;
  const turns = panel.querySelector<HTMLSelectElement>("[data-turns]")!;
  turns.hidden = notices.length < 2;
  if (!turns.hidden) {
    const options = notices.map(n => new Option(geminiConversationTitle(n.turn.conversation) + " · " + geminiStatuses[n.turn.status], n.turn.request_id));
    if (options.some((o,i) => o.value !== turns.options[i]?.value || o.text !== turns.options[i]?.text) || options.length !== turns.length)
      turns.replaceChildren(...options);
    turns.value = turn.request_id;
    turns.onchange = () => { host.dataset.request = turns.value; paintGeminiNotice(host); };
  }
  const toggle = host.querySelector<HTMLButtonElement>("[data-notice-toggle]")!;
  toggle.popoverTargetElement = panel;
  const review = turn.status === "review" || (selected && geminiWebState.selectionNeedsReview);
  const resumeClosed = selected && turn.status === "closed" && turn.clickedAt && !turn.confirmedAt && turn.conversation?.startsWith("new:");
  const picker = panel.querySelector<HTMLDetailsElement>("[data-continue-picker]")!;
  picker.hidden = !resumeClosed;
  if (!resumeClosed) picker.open = false;
  if (resumeClosed) {
    const dropdown = picker.querySelector<HTMLSelectElement>("[data-continue-chat]")!;
    const web = geminiWebState.webChats;
    const chats = [...(geminiWebState.conversations || []), ...(web?.chats || [])];
    const signature = JSON.stringify(chats.map(c => [c.url, c.title]));
    if (dropdown.dataset.signature !== signature) {
      dropdown.dataset.signature = signature;
      dropdown.replaceChildren(new Option("请选择原聊天", ""), ...chats.map(c => new Option(c.title || c.url, c.url)));
      dropdown.options[0].disabled = true;
    }
    dropdown.disabled = choosingGemini || !geminiWebState.connected || !chats.length;
    picker.querySelector("[data-continue-status]")!.textContent = web?.loading ? "正在读取网页对话…" : web?.error ||
      (chats.length ? "" : "请在原 Chrome 配置中打开旧聊天，再展开此列表。");
    picker.ontoggle = () => { if (picker.open && !picker.hidden && geminiWebState.canReadWebChats) void readWebChats(); };
    dropdown.onchange = () => {
      const url = dropdown.value;
      if (!url) return;
      const imported = web?.chats.some(c => c.url === url);
      picker.open = false; panel.hidePopover();
      dropdown.selectedIndex = 0;
      void chooseGemini(url, imported ? geminiWebState.catalogProfile : undefined);
    };
  }
  toggle.textContent = resumeClosed ? "Gemini 待接续" : review ? "Gemini 待核对" : turn.status === "tool_confirmation" ? "Gemini 待确认" :
    ["page_changed", "interrupted"].includes(turn.status) ? "Gemini 待处理" : "Gemini 处理中";
  panel.querySelector("strong")!.textContent = geminiConversationTitle(turn.conversation);
  if (notices.length > 1) toggle.textContent += " · " + notices.length;
  panel.querySelector("p")!.textContent = [selected && geminiWebState.error, turn.detail || geminiStatuses[turn.status]].filter(Boolean).join("\n");
  panel.querySelector("small")!.textContent = turn.request_id;
  const select = panel.querySelector<HTMLButtonElement>("[data-select]")!;
  select.hidden = selected && !failedChoice;
  select.disabled = choosingGemini;
  select.onclick = () => { panel.hidePopover(); void chooseGemini(turn.conversation); };
  const attend = panel.querySelector<HTMLButtonElement>("[data-attend]")!;
  attend.disabled = !geminiWebState.connected;
  attend.onclick = () => { panel.hidePopover(); attendGemini(turn.request_id); };
  const find = panel.querySelector<HTMLButtonElement>("[data-find-first]")!;
  const check = geminiWebState.firstCheck?.request_id === turn.request_id ? geminiWebState.firstCheck : null;
  const successor = turn.request_id === geminiWebState.checkSuccessorId;
  find.hidden = !(selected && geminiWebState.canCheckFirst && (turn.conversation?.startsWith("new:") || successor) && turn.clickedAt && !turn.confirmedAt && (turn.status === "review" || resumeClosed));
  find.disabled = !!check?.loading;
  find.textContent = check?.loading ? "正在核对原页…" : resumeClosed ? (check?.token ? "确认并接续" : "接续原对话") :
    check?.token ? "确认并读取回答" : successor ? "查找本轮提问" : "找回网页回复";
  if (!find.hidden && (check?.error || check?.canonical)) {
    panel.querySelector("p")!.textContent = check.error ? check.error + (resumeClosed ? "\n也可以从左栏「Gemini 网页对话」选中原聊天，直接在那段对话里追问。" : "") :
      [successor ? "已在原位置找到本轮完整提问，请核对。" : "已找到完整首条提问，请核对对话。", check.title, check.canonical].filter(Boolean).join("\n");
  }
  find.onclick = () => { void checkGeminiQuestion(turn); };
  const draft = geminiWebState.draftCheck;
  if (selected && draft?.request_id === turn.request_id && !turn.receipt && !turn.clickIntentAt) {
    find.hidden = false;
    setupDraftButton(find,turn,draft);
    toggle.textContent = draft.token ? "Gemini 草稿未发送" : "Gemini 待核对";
    panel.querySelector("p")!.textContent = draft.loading ? "正在核对原页，未点击发送。" : draft.token
      ? "原页仍有本轮完整草稿，尚未点击发送。将沿用原项目和 Codex 对话。"
      : [turn.preparationFailure?.reason || turn.detail,draft.error,
        turn.preparationFailure?.version && "扩展 "+turn.preparationFailure.version+" · 尚未点击发送"].filter(Boolean).join("\n");
  }
  const release = panel.querySelector<HTMLButtonElement>("[data-release]")!;
  release.hidden = !selected || !!failedChoice || turn.status !== "review";
  release.onclick = () => { panel.hidePopover(); void closeGeminiTurn(turn.request_id); };
}
function paintGeminiQuota(panel: HTMLElement) {
  const {quota, refreshingQuota, connected} = geminiWebState;
  const refresh = document.createElement("button"); refresh.type = "button"; refresh.className = "st-gemini-btn";
  refresh.textContent = refreshingQuota ? "正在读取官方面板…" : "刷新额度"; refresh.disabled = !connected || !!refreshingQuota;
  refresh.onclick = () => {
    refresh.disabled = true;
    void desktopBridge?.geminiWeb("quota").then(updateGeminiWeb).catch(err => { paintGeminiQuota(panel); showToast(String(err), true); });
  };
  const value = document.createElement("div");
  const lines = ["Gemini 官方用量"];
  if (quota?.value) lines.push(quota.value.text, "读取于 " + new Date(quota.value.observedAt).toLocaleString());
  if (quota && quota.status !== "ok") lines.push((quota.status === "login" ? "需要登录" : "未读到当前用量") +
    " · 查询于 " + new Date(quota.checkedAt).toLocaleString());
  value.textContent = lines.join("\n"); value.style.whiteSpace = "pre-wrap";
  panel.replaceChildren(value, refresh);
  if (quota?.status === "login") panel.append(geminiAttentionButton());
}
let webMcpStarting = false;
let webMcpHint = "";
let ngrokStarting = false;
let ngrokOwned = false;
let ngrokHint = "";
function paintGeminiTunnel(panel: HTMLElement) {
  panel.hidden = !desktopBridge?.startNgrok;
  if (panel.hidden) { panel.replaceChildren(); return; }
  const row = document.createElement("div"); row.className = "st-gemini-tunnel-controls";
  const btn = document.createElement("button"); btn.type = "button"; btn.className = "st-gemini-btn";
  btn.textContent = ngrokStarting ? "正在启动 ngrok…" : "启动 ngrok"; btn.disabled = ngrokStarting;
  btn.onclick = async () => {
    if (ngrokStarting || !desktopBridge?.startNgrok) return;
    ngrokStarting = true; ngrokHint = "";
    repaint();
    try {
      const state = await desktopBridge.startNgrok();
      ngrokOwned = state.owned;
      ngrokHint = "隧道已上线 · " + state.url;
    } catch (err) { ngrokHint = (err as Error).message.replace(/^.*?Error: /, ""); }
    finally { ngrokStarting = false; repaint(); }
  };
  const repaint = () => document.querySelectorAll<HTMLElement>("bridge-gemini-tunnel").forEach(paintGeminiTunnel);
  if (desktopBridge?.startWebMcp) {
    const startWeb = document.createElement("button"); startWeb.type = "button"; startWeb.className = "st-gemini-btn";
    startWeb.textContent = webMcpStarting ? "正在启动 Web MCP…" : "启动 Web MCP";
    startWeb.disabled = webMcpStarting;
    startWeb.onclick = async () => {
      if (webMcpStarting) return;
      webMcpStarting = true; webMcpHint = ""; repaint();
      try {
        const state = await desktopBridge!.startWebMcp!();
        webMcpHint = state.reused ? "Web MCP 已在运行" : "Web MCP 已就绪，可以启动 ngrok";
      } catch (err) { webMcpHint = (err as Error).message.replace(/^.*?Error: /, ""); }
      finally { webMcpStarting = false; repaint(); }
    };
    row.append(startWeb);
  }
  btn.disabled ||= webMcpStarting;
  row.append(btn);
  if (desktopBridge?.openNgrokInspector) {
    const inspect = document.createElement("button"); inspect.type = "button"; inspect.className = "st-gemini-btn";
    inspect.textContent = "查看 HTTP 请求";
    inspect.onclick = () => {
      void desktopBridge?.openNgrokInspector?.().catch(err => showToast((err as Error).message.replace(/^.*?Error: /, ""), true));
    };
    row.append(inspect);
  }
  if (ngrokOwned && desktopBridge?.stopNgrok) {
    const stop = document.createElement("button"); stop.type = "button"; stop.className = "st-gemini-btn";
    stop.textContent = "停止 ngrok"; stop.disabled = ngrokStarting;
    stop.onclick = async () => {
      try { await desktopBridge?.stopNgrok?.(); ngrokOwned = false; ngrokHint = "Bridge 启动的隧道已停止"; }
      catch (err) { ngrokHint = (err as Error).message; }
      repaint();
    };
    row.append(stop);
  }
  if (webMcpHint || ngrokHint) {
    const status = document.createElement("span"); status.setAttribute("role", "status");
    status.textContent = [webMcpHint, ngrokHint].filter(Boolean).join(" · "); status.style.overflowWrap = "anywhere"; row.append(status);
  }
  panel.replaceChildren(row);
}
const panelSignatures = new WeakMap<HTMLElement,string>();
function readCodexReply(request_id:string,receipt:NonNullable<GeminiWebState["turns"][number]["receipt"]>) {
  const dialog=document.createElement("dialog");
  dialog.className="codex-result-reader";
  dialog.setAttribute("aria-label","Codex 回复");
  const bar=document.createElement("header");
  const title=document.createElement("strong");
  title.textContent="Codex 回复 · 摘要";
  const body=document.createElement("div");
  body.className="codex-result-text";
  body.tabIndex=0;
  body.textContent=receipt.summary || "";
  const meta=document.createElement("small");
  meta.textContent=[receipt.job_id,receipt.codex_session_id,receipt.model,receipt.reasoning_effort].filter(Boolean).join(" · ");
  bar.append(title);
  const button=(text:string, action:()=>void)=>{
    const b=document.createElement("button");
    b.type="button"; b.className="st-gemini-btn"; b.textContent=text; b.onclick=action;
    bar.append(b);
  };
  let size=17;
  const resize=(delta:number)=>{ size=Math.min(30,Math.max(13,size+delta)); body.style.fontSize=size+"px"; };
  button("字号 −",()=>resize(-2));
  button("字号 ＋",()=>resize(2));
  button("复制",()=>void copyTextWithFallback(body.textContent || "").then(ok=>showToast(ok?"已复制":"复制失败",!ok)));
  button("关闭",()=>dialog.close());
  dialog.append(bar,meta,body);
  dialog.onclose=()=>dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  body.focus();
  void desktopBridge?.geminiWeb("codex_result",{request_id,job_id:receipt.job_id}).then(({text})=>{
    if (!dialog.open) return;
    title.textContent="Codex 回复 · 本地记录";
    if (body.textContent!==text) body.textContent=text;
  }).catch(()=>{title.textContent="Codex 回复 · 仅有摘要";});
}
function paintGeminiReplies(panel: HTMLElement) {
  if (choosingGemini) {
    panelSignatures.delete(panel);
    updateGeminiOutline(panel,[],esc);
    panel.textContent = "正在切换 Gemini 对话…";
    return;
  }
  const b = displayedGemini();
  const {current,showPageAction,pageRequestId} = geminiReplyView(geminiWebState,b);
  const timeline = geminiTimeline(geminiWebState,b);
  const selected = !!b && !failedChoice && b.url === geminiWebState.binding?.url && b.profile === geminiWebState.binding?.profile;
  const native = geminiWebState.nativeStatus;
  const connectionHint = !geminiWebState.connected && native && native !== "connected" ? nativeConnectionHints[native] : "";
  const review = selected && (geminiWebState.selectionNeedsReview || current.at(-1)?.status === "review");
  const error = failedChoice?.error || connectionHint || (!review && geminiWebState.error) || "";
  const scope = JSON.stringify([b?.profile,b?.url]);
  const signature = JSON.stringify([scope,timeline,current,showPageAction,pageRequestId,error,selected,geminiWebState.bound,
    geminiWebState.canRefreshPage, geminiWebState.refreshingPage,
    geminiWebState.canReadHistory,geminiWebState.readingHistory,geminiWebState.hasEarlierHistory,geminiWebState.historyError,geminiWebState.receiptError,
    geminiWebState.canReadWebChats,geminiWebState.webChats,geminiWebState.conversations]);
  if (panelSignatures.get(panel) === signature) return;
  const scroll = panel.closest<HTMLElement>(".st-stage-body, .wo-chat-scroll");
  const previousHeight = scroll?.scrollHeight || 0;
  const previousTop = scroll?.scrollTop || 0;
  const firstIndex = timeline.find(row => row.web)?.web?.index;
  const prepended = panel.dataset.scope === scope && firstIndex < Number(panel.dataset.firstIndex);
  panel.dataset.firstIndex = String(firstIndex);
  const follow = panel.dataset.scope !== scope || (scroll && scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 64);
  panel.dataset.scope = scope;
  panelSignatures.set(panel,signature);
  const header = document.createElement("header");
  const title = document.createElement("strong");
  title.textContent = b?.url.startsWith("https:") ? geminiConversationTitle(b.url) : "Gemini 对话";
  header.append(title);
  const expanded=new Set(Array.from(panel.querySelectorAll<HTMLDetailsElement>(".codex-result-row details[open]"),d=>d.dataset.request));
  panel.replaceChildren(header);
  if (selected && geminiWebState.canReadHistory) {
    const controls = document.createElement("span");
    function historyButton(label:string, earlier:boolean) {
      const button = document.createElement("button");
      button.type = "button"; button.className = "st-gemini-btn";
      button.disabled = !!geminiWebState.readingHistory; button.textContent = label;
      button.onclick = () => void desktopBridge?.geminiWeb("refresh_history", {profile:b?.profile,url:b?.url,earlier})
        .then(updateGeminiWeb).catch(err => showToast(String(err),true));
      controls.append(button);
    }
    if (geminiWebState.hasEarlierHistory) historyButton("查看更早问答",true);
    historyButton(geminiWebState.readingHistory ? "正在读取…" : "刷新网页回复",false);
    header.append(controls);
  }
  if (error || (selected && geminiWebState.historyError)) {
    const status = document.createElement("p"); status.setAttribute("role","status");
    status.textContent = [error,selected && geminiWebState.historyError].filter(Boolean).join(" · ");
    panel.append(status);
  }
  if (selected && b && geminiWebState.canRefreshPage && (geminiWebState.refreshingPage || /页面脚本|旧脚本/.test(error)))
    panel.append(geminiRefreshPageButton(b));
  else if (showPageAction) panel.append(geminiAttentionButton(pageRequestId));
  if (!timeline.length) {
    const empty = document.createElement("p");
    empty.textContent = b?.url.startsWith("https:") ? "尚未读到此对话中能配对的提问和回复。" : "新对话将在这里显示每轮提问和回复。";
    panel.append(empty);
    if (!b?.url.startsWith("https:") && geminiWebState.canReadWebChats) {
      const web = geminiWebState.webChats;
      const read = document.createElement("button");
      read.type = "button"; read.className = "st-gemini-btn"; read.disabled = !!web?.loading;
      read.textContent = web?.loading ? "正在读取…" : "查找已有网页对话"; read.onclick = () => void readWebChats();
      panel.append(read);
      if (web && !web.loading) {
        const chats = [...(geminiWebState.conversations || []), ...web.chats];
        if (chats.length) {
          const picker = document.createElement("select"); picker.className = "select select-compact";
          picker.setAttribute("aria-label","选择已有网页对话");
          picker.add(new Option("选择已有网页对话",""));
          for (const chat of chats) picker.add(new Option(chat.title || chat.url,chat.url));
          picker.onchange = () => { if (picker.value) void chooseGemini(picker.value,
            web.chats.some(c => c.url === picker.value) ? geminiWebState.catalogProfile : undefined); };
          panel.append(picker);
        } else empty.textContent = web.error || "未发现可读取的网页对话。请在原 Chrome 配置中打开需要的聊天。";
      }
    }
  }
  appendGeminiTurns(panel,timeline,geminiStatuses);
  if ((follow || prepended) && scroll && timeline.length) queueMicrotask(() => {
    if (panel.isConnected) scroll.scrollTop = prepended ? previousTop + scroll.scrollHeight - previousHeight : scroll.scrollHeight;
  });
  const dispatches = visibleGeminiDispatches(current);
  if (dispatches.length) {
    const articles=panel.querySelectorAll<HTMLElement>(".gemini-chat-turn");
    if (geminiWebState.receiptError || dispatches.some(t => !t.receipt?.job_id)) {
      const refresh = document.createElement("button");
      refresh.type = "button"; refresh.className = "st-gemini-btn"; refresh.textContent = "刷新回执";
      refresh.onclick = refreshGeminiWeb;
      panel.append(refresh);
    }
    for (const turn of dispatches) {
      const article=articles[timeline.findIndex(item=>item.turn===turn)] || panel;
      const heading = document.createElement("strong");
      heading.textContent = "Codex 派单回执";
      article.append(heading);
      const row = document.createElement("div");
      row.className="codex-result-row";
      if (turn.receipt?.status === "rejected") {
        row.textContent = "派单被拒绝 · " + turn.receipt.summary;
        article.append(row);
        continue;
      }
      row.textContent = turn.receipt ? [turn.receipt.work_order_id, turn.receipt.job_id, turn.receipt.status,
        turn.receipt.review_note || (turn.receipt.pending_review && "结果待主控读取")].filter(Boolean).join(" · ") :
        geminiWebState.receiptError || "网页已确认提问，尚未收到 Codex 派单回执";
      row.title = turn.request_id;
      if (turn.receipt?.codex_session_id) {
        const id = document.createElement("div");
        id.textContent = "Codex 对话 · " + turn.receipt.codex_session_id;
        row.append(id);
      }
      if (turn.receipt?.summary) {
        const receipt=turn.receipt;
        const open=document.createElement("button");
        open.type="button"; open.className="st-gemini-btn"; open.textContent="大窗阅读";
        open.onclick=()=>readCodexReply(turn.request_id,receipt);
        row.append(open);
        if (receipt.model || receipt.reasoning_effort) row.append(" · "+(receipt.model || "CLI 默认")+" / "+receipt.reasoning_effort);
        const details = document.createElement("details");
        details.dataset.request=turn.request_id;
        details.open=expanded.has(turn.request_id);
        const summary = document.createElement("summary"); summary.textContent = "查看 Codex 结果";
        const result = document.createElement("div"); result.className="codex-result-text"; result.textContent = turn.receipt.summary;
        details.append(summary, result);
        row.append(details);
      }
      article.append(row);
    }
  }
  updateGeminiOutline(panel,timeline,esc);
}
function openGeminiModels(trigger: HTMLButtonElement) {
  const binding=displayedGemini();
  if (!binding || !desktopBridge?.geminiWeb || !geminiWebState.bound) return showToast("请先选择已就绪的 Gemini 对话",true);
  const dialog=document.createElement("dialog");
  dialog.className="gemini-model-dialog";
  dialog.setAttribute("aria-label","Gemini 模型与思考级别");
  const title=document.createElement("strong");
  title.textContent="Gemini 网页 · 模型与思考级别";
  const status=document.createElement("p");
  status.setAttribute("role","status");
  const controls=document.createElement("div");
  const hint=document.createElement("p");
  hint.textContent="选择后立即切换当前网页对话。只列出可识别且未锁定的选项，不发送消息。";
  const close=document.createElement("button"), retry=document.createElement("button");
  close.type=retry.type="button";
  close.className=retry.className="st-gemini-btn";
  close.textContent="关闭"; retry.textContent="重新读取";
  close.onclick=()=>dialog.close();
  dialog.append(title,hint,status,controls,retry,close);
  dialog.onclose=()=>dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  const read=async (change?:{key:string;name:string})=>{
    retry.disabled=true;
    controls.replaceChildren();
    status.textContent=change ? "正在切换并核对网页选择…" : "正在读取当前对话的模型菜单…";
    try {
      const options=await desktopBridge.geminiWeb("model_menu",{...binding,change});
      if (!dialog.open) return;
      const value=[options.model,options.effort].filter(Boolean).join(" · ");
      status.textContent=value ? "网页当前选择 · "+value : "网页没有明确标出当前选择";
      if (trigger.isConnected) trigger.textContent=value ? "Gemini · "+value : "Gemini 模型与思考";
      for (const key of ["models","efforts"] as const) {
        const label=document.createElement("label");
        label.textContent=key==="models" ? "模型" : "思考级别";
        const select=document.createElement("select");
        select.className="select";
        select.add(new Option(options[key].length ? "选择…" : "网页当前未提供可识别选项",""));
        select.options[0].disabled=true;
        for (const name of options[key]) select.add(new Option(name,name));
        select.value=(key==="models" ? options.model : options.effort) || "";
        select.disabled=!options[key].length;
        select.onchange=()=>void read({key,name:select.value});
        label.append(select);
        controls.append(label);
      }
    } catch (err) { status.textContent=String(err); }
    finally { retry.disabled=false; }
  };
  retry.onclick=()=>void read();
  void read();
}
if (window.customElements && !customElements.get("bridge-gemini-replies")) {
  customElements.define("bridge-gemini-workspace",class extends HTMLElement {
    connectedCallback() {
      if (this.querySelector(".gemini-height-grip")) return;
      bindGeminiWorkspace(this, text=>void copyGeminiTaskPrompt(text,selectedProject(currentSnapshot)),()=>void openGeminiWeb());
    }
  });
  customElements.define("bridge-gemini-models",class extends HTMLElement {
    connectedCallback() {
      const button=document.createElement("button");
      button.className="st-gemini-btn"; button.type="button"; button.textContent="Gemini 模型与思考";
      button.onclick=()=>openGeminiModels(button);
      this.replaceChildren(button);
    }
  });
  customElements.define("bridge-gemini-notice", class extends HTMLElement {
    connectedCallback() { paintGeminiNotice(this); }
  });
  customElements.define("bridge-gemini-tunnel", class extends HTMLElement {
    connectedCallback() { paintGeminiTunnel(this); }
  });
  customElements.define("bridge-gemini-quota", class extends HTMLElement {
    connectedCallback() { paintGeminiQuota(this); }
  });
  customElements.define("bridge-gemini-picker", class extends HTMLElement {
    connectedCallback() { paintGeminiPicker(this); }
  });
  customElements.define("bridge-gemini-list", class extends HTMLElement {
    connectedCallback() { paintGeminiList(this); }
  });
  customElements.define("bridge-gemini-replies", class extends HTMLElement {
    connectedCallback() { paintGeminiReplies(this); queueMicrotask(syncGeminiControls); }
  });
}
function updateGeminiWeb(state: GeminiWebState) {
  const before = geminiWebState;
  if (state.instance === before.instance && (state.revision || 0) < (before.revision || 0)) return;
  if (before.refreshingPage && !before.autoRefreshingPage && !state.refreshingPage && state.instance === before.instance && state.bound &&
      before.binding?.url === state.binding?.url && before.binding?.profile === state.binding?.profile) showToast("Gemini 页面已就绪");
  for (const turn of state.turns) {
    const existing = before.turns.find(t => t.request_id === turn.request_id);
    reconcileGeminiTurn(localStorage, turn);
    if (turn.newKey && turn.conversation) {
      const oldKey = geminiDraftKey(turn.profile, turn.newKey);
      const oldDraft = localStorage.getItem(oldKey);
      if (oldDraft !== null) {
        const key = geminiDraftKey(turn.profile, turn.conversation);
        localStorage.setItem(key, oldDraft);
        const request = localStorage.getItem(oldKey + ".request");
        if (request) localStorage.setItem(key + ".request", request);
        localStorage.removeItem(oldKey + ".request");
        localStorage.removeItem(oldKey);
      }
    }
    if (turn.confirmedAt && !existing?.confirmedAt && turn.draft) {
      const key = geminiDraftKey(turn.profile, turn.conversation);
      if (localStorage.getItem(key + ".request") === turn.request_id && localStorage.getItem(key) === turn.draft) {
        localStorage.removeItem(key + ".request");
        localStorage.removeItem(key);
        document.querySelectorAll<HTMLTextAreaElement>("textarea[data-gemini-draft]").forEach(el => {
          if (el.dataset.geminiDraft === key && el.value === turn.draft) el.value = "";
        });
      }
    }
    if (!turn.receipt && existing?.receipt) turn.receipt = existing.receipt;
  }
  geminiWebState = state;
  syncDesktopPolling();
  if (before.binding?.profile !== state.binding?.profile || before.binding?.url !== state.binding?.url) {
    document.querySelectorAll("bridge-project-relay").forEach(el => el.dispatchEvent(new Event("project-change")));
  }
  document.querySelectorAll<HTMLElement>("bridge-gemini-quota").forEach(paintGeminiQuota);
  syncGeminiControls();
  document.querySelectorAll<HTMLElement>("bridge-gemini-replies").forEach(paintGeminiReplies);
  if (state.turns.some(turn => turn.dispatchKey && turn.status === "completed" &&
      !before.turns.some(t => t.request_id === turn.request_id && t.status === "completed"))) refreshGeminiWeb();
}
let geminiRefreshPending = false;
let lastGeminiRefreshAt = 0;
function refreshGeminiWeb() {
  if (geminiRefreshPending || !desktopBridge?.geminiWeb) return;
  geminiRefreshPending = true;
  lastGeminiRefreshAt = Date.now();
  void desktopBridge.geminiWeb("status").then(updateGeminiWeb).catch(() => {}).finally(() => { geminiRefreshPending = false; });
}
const submittingGeminiChats = new Set<string>();
function prepareWebDispatch(project:string, draft:string, binding:ReturnType<typeof displayedGemini>, handoff = false) {
  const choice = handoff ? undefined : selectedCodexTarget(project, binding);
  const execution = handoff ? undefined : selectedCodexExecution(project);
  const once = handoff ? undefined : webOnce(project,binding);
  return prepareGeminiMessage(localStorage, project, draft, binding, choice, handoff ? undefined : async (target:Record<string,unknown>) => {
    let codex_target=target;
    if (desktopBridge && binding?.profile && binding.url) {
      const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify([binding.profile,binding.url])));
      const chat_key=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,"0")).join("");
      codex_target={...target,chat_key};
    }
    await callServer("app_project_relay", {project_id:project, codex_target});
    const current = displayedGemini();
    if (current?.profile !== binding?.profile || current?.url !== binding?.url ||
        selectedProject(currentSnapshot) !== project || selectedCodexTarget(project, current) !== choice ||
        selectedCodexExecution(project) !== execution || webOnce(project,current) !== once) {
      throw Error("所选项目或对话已变化，请核对草稿后重试");
    }
  },once ? {...execution,...once} : execution);
}
// A planning question never reserves a Codex dispatch or consumes a project
// handoff. Match only the final answer for this exact web request.
async function askParallelPlanner(controller:string,prompt:string) {
  if((currentSnapshot?.settings.activeController||"agy")!==controller) throw Error("主控已变化，请刷新后再拟分工");
  if(controller==="agy") {
    const result=await callServer<{answer:string}>("app_btw_ask",{target:"overseer",prompt,include_context:false});
    return result.answer;
  }
  const binding=geminiWebState.binding;
  if(!desktopBridge?.geminiWeb || !binding || !geminiCanSend()) throw Error("请先选好就绪的 Gemini 对话");
  const request_id="turn-"+crypto.randomUUID();
  const sent=await desktopBridge.geminiWeb("send",{request_id,selection:binding.url,profile:binding.profile,text:prompt,draft:prompt});
  updateGeminiWeb(sent);
  const end=Date.now()+120000;
  while(Date.now()<end && document.getElementById("bridge-board")) {
    const turn=geminiWebState.turns.find(t=>t.request_id===request_id && (!t.profile || t.profile===binding.profile));
    if(turn?.status==="completed" && turn.reply) return turn.reply;
    if(!turn || !["pending","click_intent","sent","generating"].includes(turn.status)) break;
    await new Promise(resolve=>setTimeout(resolve,650));
  }
  throw Error("请在原 Gemini 对话核对分工回复，没有自动重发。");
}

async function sendGeminiWeb(raw: string, projectId?: string, relay_ticket?: string) {
  const binding = geminiWebState.binding;
  const scope = JSON.stringify([binding?.profile,binding?.url]);
  if (!raw.trim() || submittingGeminiChats.has(scope)) return;
  submittingGeminiChats.add(scope);
  try {
    if (!desktopBridge?.geminiWeb) throw new Error("请从 Bridge 桌面窗口发送");
    const selection = binding?.url;
    if (!selection || !geminiCanSend()) throw new Error(geminiWebState.error || "请等待所选对话就绪和上一轮结束");
    localStorage.setItem(geminiDraftKey(geminiWebState.binding?.profile, selection), raw);
    const project = selectedProject(currentSnapshot) || projectId || "";
    const once = !relay_ticket ? webOnce(project,binding) : undefined;
    const {copied, ...message} = await prepareWebDispatch(project, raw, binding, !!relay_ticket);
    if (copied) throw new Error("本轮消息已复制，请先核对网页是否已手动发送");
    if (selection !== displayedGemini()?.url || binding?.profile !== displayedGemini()?.profile || !geminiCanSend()) throw new Error("所选对话已变化，请核对草稿");
    localStorage.setItem(geminiDraftKey(geminiWebState.binding?.profile, selection) + ".request", message.request_id);
    const state = await desktopBridge.geminiWeb("send", {selection, profile:binding.profile, relay_ticket, ...message});
    if (state.turns.some(t=>t.request_id===message.request_id && t.status!=="rejected")) consumeWebOnce(project,binding,once);
    updateGeminiWeb(state);
  } catch (e) { showToast(String(e), true); }
  finally { submittingGeminiChats.delete(scope); }
}
async function closeGeminiTurn(requestId?: string) {
  try {
    const binding = geminiWebState.binding;
    const latest = openGeminiTurn(geminiWebState);
    if (requestId && (latest?.request_id !== requestId || latest.status !== "review")) return;
    if (latest && webTurnOpen(latest.status)) {
      if (latest.conversation !== geminiWebState.binding?.url) throw new Error("请先选择发出本轮提问的对话");
      if (!["review", "interrupted", "page_changed", "tool_confirmation"].includes(latest.status)) throw new Error("网页正在处理本轮消息");
      if (!window.confirm("请先核对网页。确认结束本轮并停止找回回答？")) return;
      await desktopBridge?.geminiWeb("release", { request_id: latest.request_id });
    }
    if (binding && !latest && hasUnassignedGeminiTurn(localStorage) &&
        window.confirm("还有一条尚未关联对话的手动任务。已核对原网页，结束这条手动任务？")) finishManualTurn(localStorage);
    finishManualTurn(window.localStorage, latest?.request_id, binding);
    const project=selectedProject(currentSnapshot);
    consumeWebOnce(project,binding,webOnce(project,binding));
    showToast("已结束本轮");
  } catch (e) { showToast(String(e), true); }
}
async function copyGeminiTaskPrompt(rawTask: string, projectId?: string): Promise<boolean> {
  const binding = displayedGemini();
  if (openGeminiTurn(geminiWebState, binding)) {
    showToast("请先核对当前网页消息并结束本轮", true);
    return false;
  }
  const project = selectedProject(currentSnapshot) || projectId || "";
  let formatted: string;
  let requestId: string;
  try {
    const message = await prepareWebDispatch(project, rawTask, binding);
    requestId = message.request_id;
    formatted = message.text;
    if (currentSnapshot?.settings.projectRelay?.projectId === project) {
      const card = await callServer<{handoffText?: string; handoffHasJobs?: boolean}>("app_project_relay", {project_id: project});
      if (card.handoffText) formatted = geminiHandoffPrompt(formatted, rawTask, requestId, {text: card.handoffText, hasJobs: card.handoffHasJobs ?? true});
    }
  } catch (error) {
    showToast(String(error), true);
    return false;
  }
  const ok = await copyTextWithFallback(formatted);
  if (ok) {
    markManualCopy(window.localStorage, requestId, binding);
    showToast("已复制给 Gemini 的消息，请在原对话核对后手动发送。");
  } else {
    showToast("复制失败，请手动选中文本复制", true);
  }
  return ok;
}

async function openGeminiWeb(): Promise<void> {
  try {
    if (desktopBridge?.geminiWeb && geminiWebState.connected) {
      await desktopBridge.geminiWeb("attend");
      return;
    }
    if (desktopBridge?.openExternalUrl) {
      await desktopBridge.openExternalUrl(GEMINI_WEB_URL);
      showToast("已在默认浏览器打开 Gemini 网页");
      return;
    }
    window.open(GEMINI_WEB_URL, "_blank", "noopener,noreferrer");
  } catch (err) {
    showToast(`打开 Gemini 失败: ${String(err)}`, true);
  }
}

const saveRelay = installProjectRelay(() => currentSnapshot, callServer, async project => {
  const pending = currentSnapshot?.settings.projectRelay;
  if (!pending || pending.projectId !== project) throw new Error("此项目没有待接手的任务");
  const prompt = "请接手这个项目，先核对原任务状态，再告诉我下一步。";
  if (pending.controller === "gemini") await sendGeminiWeb(prompt, project, pending.ticket);
  else {
    const snap = await callServer<Snapshot>("app_overseer_send", {prompt, relay_project: project,
      relay_ticket: pending.ticket, session_id: activeSessionId, scope});
    const id = snap.overseerThreads?.[0]?.id;
    if (id) { selectedOverseerId = id; overseerDraftMode = false; }
    applySnapshot(snap);
    if (id && frontendMode === "studio") studioFrontend?.openOverseerThread(id);
  }
}, message => showToast(message, true), displayedGemini, () => desktopBridge?.checkWebDispatch,
deliverProjectContext);
async function deliverProjectContext(...[project,target,packet,binding]:Parameters<ContextDelivery>) {
  if (selectedProject(currentSnapshot)!==project) throw Error("项目已变化，请重新预览");
  if (target==="gemini") {
    if (!desktopBridge || !binding?.profile || !binding.url || !geminiCanSend() ||
        displayedGemini()?.profile!==binding.profile || displayedGemini()?.url!==binding.url) throw Error("请先核对原网页对话");
    updateGeminiWeb(await desktopBridge.geminiWeb("send",{project,taskContext:true,selection:binding.url,
      profile:binding.profile,request_id:packet.ticket,text:packet.prompt}));
    return;
  }
  const result=await callServer<{thread?:string;job?:string}>("app_project_relay",{project_id:project,
    context:{op:"deliver",ticket:packet.ticket}});
  if (result.thread) {selectedOverseerId=result.thread;overseerDraftMode=false;}
  if (result.job) selectedJobId=result.job;
  await fetchSnapshot(true);
  if (result.thread && frontendMode==="studio") studioFrontend?.openOverseerThread(result.thread);
  if (result.job) showToast("已创建只读任务 "+result.job);
}

async function switchActiveController(next: ActiveController): Promise<Snapshot | null> {
  try {
    const project = selectedProject(currentSnapshot);
    if (project) await saveRelay(project);
    const snap = await callServer<Snapshot>("app_update_settings", {
      session_id: activeSessionId,
      scope,
      selected_job_id: selectedJobId || undefined,
      ...(project && {relay_project: project}), activeController: next,
    });
    renderedOverseerKey = null;
    applySnapshot(snap);
    const confirmed = snap.settings.activeController || "agy";
    if (confirmed === "gemini" && desktopBridge?.geminiWeb) void desktopBridge.geminiWeb("activate").then(updateGeminiWeb).catch(e => showToast(String(e), true));
    showToast(
      confirmed === "gemini"
        ? "服务端已切换主控为：Gemini 网页（仅 Gemini 网页可派新任务，AGY 派单已暂停）"
        : "服务端已切换主控为：AGY（仅 AGY 可派新任务，Gemini 网页派单已暂停）"
    );
    return snap;
  } catch (err) {
    showToast(`切换主控失败: ${String(err)}`, true);
    return null;
  }
}

async function sendToChatOrCopy(text: string): Promise<void> {
  if (!standalonePreview && canSendMessage) {
    try {
      await app.sendMessage({ role: "user", content: [{ type: "text", text }] });
      showToast("已发送到主对话");
      return;
    } catch {
      // Fallback to clipboard
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    showToast("已复制指令到剪贴板，可直接粘贴到对话");
  } catch {
    showToast("无法自动发送，请手动复制", true);
  }
}

function switchTab(tab: TabId): void {
  activeTab = tab;
  document.querySelectorAll<HTMLButtonElement>(".tab-trigger").forEach((btn) => {
    btn.setAttribute("aria-selected", String(btn.dataset.tab === tab));
  });
  document.querySelectorAll<HTMLElement>(".tab-panel").forEach((panel) => {
    panel.classList.toggle("hidden", panel.dataset.panel !== tab);
  });

  if (tab === "history" && localSessions.length === 0) void loadLocalSessions();
  if (tab === "reverse") void loadReverseLogs();
  if (tab === "health" && !healthReport) void loadHealth(false);
}

function renderTopbar(snap: Snapshot): void {
  const dot = $("engine-dot");
  dot.className = `status-dot ${snap.engine.runningJobs > 0 ? "running" : snap.engine.state}`;
  dot.title = `Engine: ${snap.engine.state} (${snap.engine.activeDriver})`;

  const driverEl = $("pill-driver");
  driverEl.textContent = `driver: ${snap.engine.activeDriver}`;
  driverEl.className =
    snap.engine.activeDriver === "exec" && snap.engine.configuredMode === "auto"
      ? "badge badge-mono badge-amber"
      : "badge badge-mono";

  const sbEl = $("pill-sandbox");
  sbEl.textContent = `sandbox: ${snap.settings.sandbox}`;
  sbEl.className =
    snap.settings.sandbox === "read-only"
      ? "badge badge-emerald"
      : snap.settings.sandbox === "workspace-write"
        ? "badge badge-amber"
        : "badge badge-rose";

  const healthEl = $("pill-health");
  const hs = snap.healthSummary;
  healthEl.textContent = hs.codexVersion ? `codex ${hs.codexVersion}` : `health: ${hs.status}`;
  healthEl.className =
    hs.status === "ok" ? "badge badge-emerald" : hs.status === "degraded" ? "badge badge-amber" : "badge badge-rose";

  const tokEl = $("pill-tokens");
  const u = snap.usageSummary;
  const qAgy = snap.quotaSummary?.agy?.[0];
  const qCx = snap.quotaSummary?.codex?.[0];
  if (qAgy || qCx) {
    tokEl.textContent =
      qAgy && qCx
        ? `额度 · 主控 ${Math.round(qAgy.remainingPercent)}% · Codex ${Math.round(qCx.remainingPercent)}%`
        : qAgy
          ? `额度 · 主控 ${Math.round(qAgy.remainingPercent)}%`
          : `额度 · Codex ${Math.round(qCx!.remainingPercent)}%`;
    tokEl.title = u
      ? `鼠标划过预览，点击固定额度与用量面板（今日 ${fmtTokens(u.todayTotal.totalTokens)} · 累计 ${fmtTokens(u.allTotal.totalTokens)}）`
      : "鼠标划过预览，点击固定额度与用量面板";
  } else if (u) {
    const today = u.todayTotal.totalTokens;
    const all = u.allTotal.totalTokens;
    const pct = u.latestContext?.percent;
    const tokNum = today > 0 ? fmtTokens(today) : fmtTokens(all);
    tokEl.textContent = pct !== undefined ? `额度 · ${tokNum} · ${Math.round(pct)}%` : `额度 · ${tokNum}`;
    tokEl.title = `鼠标划过预览，点击固定额度与用量面板（今日 ${fmtTokens(today)} · 累计 ${fmtTokens(all)}）`;
  } else {
    tokEl.textContent = "额度 · 0";
    tokEl.title = "鼠标划过预览，点击固定额度与用量面板";
  }
  renderTokenDrawer(u);

  const draftEl = $("pill-drafts");
  if ((snap.counts.draftWorkOrders || 0) > 0) {
    draftEl.style.display = "inline-flex";
    draftEl.textContent = `${snap.counts.draftWorkOrders} 待审`;
  } else {
    draftEl.style.display = "none";
  }

  const frEl = $("pill-friction");
  const openFr = snap.counts.openFrictions || 0;
  if (openFr > 0) {
    frEl.style.display = "inline-flex";
    frEl.textContent = `${openFr} 卡顿`;
  } else {
    frEl.style.display = "none";
  }

  const runEl = $("pill-running");
  const totalRunning = snap.engine.runningJobs + (snap.counts.overseerRunning || 0);
  if (totalRunning > 0) {
    runEl.style.display = "inline-flex";
    runEl.textContent =
      (snap.counts.overseerRunning || 0) > 0 && snap.engine.runningJobs > 0
        ? `主控 ${snap.counts.overseerRunning} · Codex ${snap.engine.runningJobs}`
        : (snap.counts.overseerRunning || 0) > 0
          ? `主控思考中`
          : `${snap.engine.runningJobs} running`;
  } else {
    runEl.style.display = "none";
  }

  $("cnt-overseer").textContent = String((snap.overseerThreads || []).length);
  $("cnt-orders").textContent = String(snap.counts.workOrders || snap.workOrders?.length || 0);
  $("cnt-tasks").textContent = String(snap.scope === "all" ? snap.counts.all : snap.counts.session);
  $("cnt-board").textContent = String(snap.board ? snap.board.messages.length : 0);
  $("cnt-reverse").textContent = String(snap.counts.reverseCalls || 0);
  $("cnt-friction").textContent = String(openFr);
}

function renderSettings(snap: Snapshot): void {
  const settings = { ...snap.settings, ...pendingSettings };
  ($("sel-sandbox") as HTMLSelectElement).value = settings.sandbox;
  ($("sel-engine-mode") as HTMLSelectElement).value = settings.engineMode;
  ($("sel-effort") as HTMLSelectElement).value = settings.reasoningEffort;
  const woMode = settings.workOrderMode || "write-confirm";
  ($("sel-wo-mode") as HTMLSelectElement).value = woMode;
  ($("sel-wo-mode-inline") as HTMLSelectElement).value = woMode;
  ($("sel-terminal-mode") as HTMLSelectElement).value = settings.terminalMode || "watch-then-tui";
  const autoTerminal = Boolean(settings.autoOpenTerminal);
  ($("chk-auto-terminal") as HTMLInputElement).checked = autoTerminal;
  ($("chk-auto-terminal-quick") as HTMLInputElement).checked = autoTerminal;
  const proxyInput = $("inp-proxy-url") as HTMLInputElement | null;
  if (proxyInput && document.activeElement !== proxyInput) {
    proxyInput.value = settings.proxyUrl || "";
  }

  const modelSel = $("sel-model") as HTMLSelectElement;
  const models = getCodexModels(snap, settings.model);
  modelSel.innerHTML = renderModelOptionsHtml(models, settings.model || "", "(Codex 默认模型)", esc);
  modelSel.value = settings.model || "";

  const effortSel = $("sel-effort") as HTMLSelectElement;
  const efforts = getCodexEfforts(snap, settings.model, settings.reasoningEffort);
  effortSel.innerHTML = efforts.map((e) => `<option value="${esc(e)}"${e === settings.reasoningEffort ? " selected" : ""}>${esc(e)}</option>`).join("");
  effortSel.value = settings.reasoningEffort;

  const ovModelSel = $("sel-ov-model") as HTMLSelectElement | null;
  const ovTierSel = $("sel-ov-tier") as HTMLSelectElement | null;
  const savedOvModel = pendingSettings?.overseerModel ?? getSavedOverseerModel(snap);
  if (ovModelSel && ovTierSel) {
    syncOverseerFamilySelects(snap, ovModelSel, ovTierSel, savedOvModel, "(Antigravity 默认模型)");
  }

  const sessSel = $("sel-session") as HTMLSelectElement;
  const sessionCwd = new Map<string, string>();
  for (const t of snap.overseerThreads || []) {
    if (t.sessionId && t.cwd && !sessionCwd.has(t.sessionId)) sessionCwd.set(t.sessionId, t.cwd);
  }
  for (const wo of snap.workOrders || []) {
    if (wo.sessionId && wo.cwd && !sessionCwd.has(wo.sessionId)) sessionCwd.set(wo.sessionId, wo.cwd);
  }
  for (const j of snap.jobs || []) {
    if (j.sessionId && j.cwd && !sessionCwd.has(j.sessionId)) sessionCwd.set(j.sessionId, j.cwd);
  }
  const allSessions = [...snap.sessions];
  if (activeSessionId && !allSessions.some((s) => s.sessionId === activeSessionId)) {
    allSessions.unshift({ sessionId: activeSessionId, label: activeSessionId.slice(0, 16), jobCount: 0, pinCount: 0, messageCount: 0 });
  }
  if (!allSessions.length) {
    sessSel.innerHTML = `<option value="">未绑定会话</option>`;
  } else {
    const sessGroups = groupByFolder(
      allSessions,
      (s) => sessionCwd.get(s.sessionId),
      () => undefined
    );
    sessSel.innerHTML = sessGroups
      .map(
        (grp) =>
          `<optgroup label="${esc(grp.name)}${grp.key !== "__unknown__" ? ` — ${esc(grp.path)}` : ""}">${grp.items
            .map((s) => `<option value="${esc(s.sessionId)}">${esc(s.label)} (${s.jobCount})</option>`)
            .join("")}</optgroup>`
      )
      .join("");
  }
  if (activeSessionId) sessSel.value = activeSessionId;

  $("btn-scope").textContent = scope === "all" ? "全部会话" : "本会话";
  $("tasks-heading").textContent = scope === "all" ? `全部任务 (${snap.counts.all})` : `本会话任务 (${snap.counts.session})`;
}

function statusBadgeClass(status: string): string {
  if (status === "completed" || status === "ok") return "badge-emerald";
  if (status === "running") return "badge-sky";
  if (status === "aborted" || status === "blocked_hop") return "badge-amber";
  return "badge-rose";
}

function renderDiffHtml(diffText: string): string {
  return diffText
    .split(/\r?\n/)
    .map((line) => {
      const cls = line.startsWith("+") && !line.startsWith("+++")
        ? "diff-line diff-add"
        : line.startsWith("-") && !line.startsWith("---")
          ? "diff-line diff-del"
          : line.startsWith("@@")
            ? "diff-line diff-hunk"
            : "diff-line";
      return `<span class="${cls}">${esc(line)}</span>`;
    })
    .join("");
}

function woStatusLabel(status: string): string {
  const map: Record<string, string> = {
    draft: "待审草稿",
    dispatched: "执行中",
    reviewing: "待验收",
    rework: "返工中",
    approved: "已验收",
    cancelled: "已取消",
  };
  return map[status] || status;
}

function woStatusBadge(status: string): string {
  if (status === "approved") return "badge-emerald";
  if (status === "dispatched") return "badge-sky";
  if (status === "draft" || status === "rework") return "badge-amber";
  if (status === "reviewing") return "badge-sky";
  return "badge-outline";
}

function parseLinesInput(val: string): string[] {
  return val.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

async function copyOrDownloadMarkdown(markdown: string, filename: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(markdown);
    showToast(`已复制${label} Markdown 到剪贴板`);
  } catch {
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`已下载${label} Markdown`);
  }
}

async function exportWorkOrders(ids?: string[]): Promise<void> {
  try {
    const res = await callServer<{ markdown: string; count: number; workOrderIds: string[] }>(
      "app_export_work_orders",
      {
        session_id: activeSessionId,
        scope,
        ...(ids && ids.length ? { work_order_ids: ids } : {}),
      }
    );
    if (!res.count || !res.markdown) {
      showToast("没有可导出的工单", true);
      return;
    }
    const name = res.workOrderIds.length === 1 ? `${res.workOrderIds[0]}.md` : `work-orders-${res.count}.md`;
    await copyOrDownloadMarkdown(res.markdown, name, ` ${res.count} 份工单`);
  } catch (err) {
    showToast(`导出失败: ${String(err)}`, true);
  }
}

interface FolderGroup<T> {
  key: string;
  path: string;
  name: string;
  isPreferred: boolean;
  latestMs: number;
  latestIso?: string;
  items: T[];
}

function normalizeFolderKey(cwd?: string): string {
  const clean = (cwd || "").trim().replace(/[\\/]+$/, "");
  if (!clean) return "__unknown__";
  return clean.replaceAll("/", "\\").toLowerCase();
}

function folderBasename(cwd?: string): string {
  const clean = (cwd || "").trim().replace(/[\\/]+$/, "");
  if (!clean) return "未记录目录";
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || clean;
}

function groupByFolder<T>(
  items: T[],
  getCwd: (item: T) => string | undefined,
  getUpdatedAt: (item: T) => string | undefined,
  preferredCwd?: string
): FolderGroup<T>[] {
  const prefKey = preferredCwd ? normalizeFolderKey(preferredCwd) : "";
  const map = new Map<string, FolderGroup<T>>();
  for (const item of items) {
    const rawPath = (getCwd(item) || "").trim();
    const key = normalizeFolderKey(rawPath);
    const tsIso = getUpdatedAt(item);
    const tsMs = tsIso ? Date.parse(tsIso) || 0 : 0;
    let grp = map.get(key);
    if (!grp) {
      grp = {
        key,
        path: rawPath || "未记录目录",
        name: folderBasename(rawPath),
        isPreferred: Boolean(prefKey && prefKey !== "__unknown__" && key === prefKey),
        latestMs: tsMs,
        latestIso: tsIso,
        items: [],
      };
      map.set(key, grp);
    }
    grp.items.push(item);
    if (tsMs > grp.latestMs) {
      grp.latestMs = tsMs;
      grp.latestIso = tsIso;
    }
  }
  return [...map.values()].sort((a, b) => {
    if (a.isPreferred !== b.isPreferred) return a.isPreferred ? -1 : 1;
    if (a.key === "__unknown__" && b.key !== "__unknown__") return 1;
    if (b.key === "__unknown__" && a.key !== "__unknown__") return -1;
    return b.latestMs - a.latestMs;
  });
}

function isFolderGroupOpen(
  scopeId: string,
  grp: FolderGroup<unknown>,
  index: number,
  defaultOpen: boolean,
  forceSearchOpen = false
): boolean {
  if (forceSearchOpen) return true;
  const key = `${scopeId}::${grp.key}`;
  if (folderToggleOverrides.has(key)) return Boolean(folderToggleOverrides.get(key));
  return defaultOpen || grp.isPreferred || index < 3;
}

function syncFolderGroupsFromDom(container: HTMLElement, scopeId: string): void {
  container.querySelectorAll<HTMLDetailsElement>("details.folder-group[data-folder-key]").forEach((el) => {
    const k = el.dataset.folderKey;
    if (k) folderToggleOverrides.set(`${scopeId}::${k}`, el.open);
  });
}

function bindFolderGroupToggles(container: HTMLElement, scopeId: string): void {
  container.querySelectorAll<HTMLElement>(".folder-group[data-folder-key]").forEach((el) => {
    const k = el.dataset.folderKey;
    if (!k) return;
    if (el.tagName === "DETAILS") {
      el.addEventListener("toggle", () => {
        folderToggleOverrides.set(`${scopeId}::${k}`, (el as HTMLDetailsElement).open);
        persistFolderOverrides();
      });
    } else {
      const head = el.querySelector<HTMLElement>(".folder-group-head");
      head?.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const next = el.dataset.open !== "true";
        el.dataset.open = next ? "true" : "false";
        head.setAttribute("aria-expanded", next ? "true" : "false");
        folderToggleOverrides.set(`${scopeId}::${k}`, next);
        persistFolderOverrides();
      });
    }
  });
}

const FOLDER_ICON_SVG = `<svg class="ico folder-ico" viewBox="0 0 24 24"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/></svg>`;
const OVERSEER_ICON_SVG = `<svg class="ico ico-sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>`;
const CODEX_ICON_SVG = `<svg class="ico ico-sm" viewBox="0 0 24 24"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>`;

function collectRecentDirectories(snap: Snapshot | null): string[] {
  const seen = new Set<string>();
  const dirs: string[] = [];
  const add = (dir?: string) => {
    const clean = dir?.trim();
    if (!clean) return;
    const key = clean.replace(/[\\/]+$/, "").toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push(clean);
  };
  for (const t of snap?.overseerThreads || []) add(t.cwd);
  for (const wo of snap?.workOrders || []) add(wo.cwd);
  for (const j of snap?.jobs || []) add(j.cwd);
  for (const s of dispatchThreads) add(s.cwd);
  for (const s of localSessions) add(s.cwd);
  return dirs.slice(0, 6);
}

function overseerStatusLabel(status: string): string {
  if (status === "running") return "思考编排中";
  if (status === "completed") return "就绪";
  if (status === "aborted") return "已中断";
  return "报错";
}

function overseerModeLabel(mode: string): string {
  if (mode === "auto") return "auto 编排";
  if (mode === "accept-edits") return "accept-edits";
  return "plan 只读";
}


const GOAL_ICON_SVG = `<svg class="ico ico-sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/></svg>`;
let classicNewOvGoalOn = false;
let classicNewOvGoalText = "";
let classicAdvisorTimer = 0;
let activeClassicHandoffDraft: HandoffDraftState | null = null;

function bindClassicHandoffLinks(container: HTMLElement): void {
  container.querySelectorAll<HTMLElement>("[data-hoff-jump-id]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetId = btn.dataset.hoffJumpId || "";
      const kind = btn.dataset.hoffJumpKind;
      if (!targetId) return;
      if (kind === "codex") {
        selectedOrderId = targetId;
        activeReviewSubtab = "summary";
        renderedOrderKey = null;
        switchTab("orders");
      } else {
        overseerDraftMode = false;
        selectedOverseerId = targetId;
        renderedOverseerKey = null;
        switchTab("overseer");
      }
      rerenderActiveFrontend();
    });
  });
}

function renderAndBindClassicHandoff(slotEl: HTMLElement | null, sourceKey: string, snap: Snapshot): void {
  if (!slotEl) return;
  const draft = activeClassicHandoffDraft && activeClassicHandoffDraft.sourceKey === sourceKey ? activeClassicHandoffDraft : null;
  slotEl.innerHTML = renderInlineHandoffCardHtml(draft, snap, esc);
  if (!draft) return;

  slotEl.querySelector("[data-hoff-cancel]")?.addEventListener("click", () => {
    activeClassicHandoffDraft = null;
    slotEl.innerHTML = "";
  });
  slotEl.querySelectorAll<HTMLElement>("[data-hoff-split-mode]").forEach((tab) => {
    tab.addEventListener("click", () => {
      if (!activeClassicHandoffDraft || activeClassicHandoffDraft.sourceKey !== sourceKey) return;
      activeClassicHandoffDraft.splitMode = tab.dataset.hoffSplitMode === "with-work-order" ? "with-work-order" : "overseer-only";
      renderAndBindClassicHandoff(slotEl, sourceKey, currentSnapshot || snap);
    });
  });
  slotEl.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("[data-hoff-field]").forEach((el) => {
    const field = el.dataset.hoffField;
    const onChange = () => {
      if (!activeClassicHandoffDraft || activeClassicHandoffDraft.sourceKey !== sourceKey) return;
      if (field === "title") activeClassicHandoffDraft.title = el.value;
      else if (field === "prompt") activeClassicHandoffDraft.prompt = el.value;
      else if (field === "carryContext") activeClassicHandoffDraft.carryContext = (el as HTMLInputElement).checked;
      else if (field === "resumeAgyConversationId") {
        activeClassicHandoffDraft.resumeAgyConversationId = el.value;
        const hit = (currentSnapshot?.agyConversations || snap.agyConversations || []).find((c) => c.id === el.value);
        if (hit && !activeClassicHandoffDraft.title.trim()) activeClassicHandoffDraft.title = hit.title;
        renderAndBindClassicHandoff(slotEl, sourceKey, currentSnapshot || snap);
      } else if (field === "policy") activeClassicHandoffDraft.policy = el.value as HandoffDraftState["policy"];
      else if (field === "model") {
        activeClassicHandoffDraft.model = el.value;
        const effSel = slotEl.querySelector<HTMLSelectElement>('[data-hoff-field="effort"]');
        if (effSel) {
          const effList = getCodexEfforts(currentSnapshot || snap, el.value, activeClassicHandoffDraft.effort);
          const nextEff = effList.includes(activeClassicHandoffDraft.effort) ? activeClassicHandoffDraft.effort : effList.includes("high") ? "high" : effList[0] || "high";
          activeClassicHandoffDraft.effort = nextEff;
          effSel.innerHTML = renderEffortOptionsHtml(effList, nextEff, esc);
          effSel.value = nextEff;
        }
      } else if (field === "effort") activeClassicHandoffDraft.effort = el.value;
      else if (field === "targetOverseer") activeClassicHandoffDraft.targetOverseer = el.value;
      else if (field === "resumeThreadId") activeClassicHandoffDraft.resumeThreadId = el.value;
    };
    el.addEventListener("input", onChange);
    el.addEventListener("change", onChange);
  });

  slotEl.querySelectorAll<HTMLElement>("[data-hoff-submit]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!activeClassicHandoffDraft || activeClassicHandoffDraft.submitting) return;
      const rawMode = btn.dataset.hoffSubmit;
      const mode: "overseer" | "draft" | "dispatch" =
        rawMode === "overseer" ? "overseer" : rawMode === "dispatch" ? "dispatch" : "draft";
      activeClassicHandoffDraft.submitting = true;
      renderAndBindClassicHandoff(slotEl, sourceKey, currentSnapshot || snap);
      try {
        const latestSnap = currentSnapshot || snap;
        const res = await executeLinkedHandoff({
          draft: activeClassicHandoffDraft,
          mode,
          snap: latestSnap,
          scope,
          callServer,
          overseerModel: getSavedOverseerModel(latestSnap) || undefined,
        });
        activeClassicHandoffDraft = null;
        slotEl.innerHTML = "";
        if (res.newOverseerId) {
          overseerDraftMode = false;
          selectedOverseerId = res.newOverseerId;
          renderedOverseerKey = null;
          switchTab("overseer");
        } else if (res.newWorkOrderId) {
          selectedOrderId = res.newWorkOrderId;
          activeReviewSubtab = "summary";
          renderedOrderKey = null;
          switchTab("orders");
        }
        applySnapshot(res.snapshot);
        const parts = [res.newOverseerId ? `新对话 ${res.newOverseerId}` : "", res.newWorkOrderId ? `关联工单 ${res.newWorkOrderId}` : ""].filter(Boolean);
        showToast(`✨ 已分出并连接：${parts.join(" · ")}`);
      } catch (err) {
        if (activeClassicHandoffDraft) activeClassicHandoffDraft.submitting = false;
        showToast(String(err), true);
        renderAndBindClassicHandoff(slotEl, sourceKey, currentSnapshot || snap);
      }
    });
  });
}

function openClassicHandoffCard(opts: {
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
  activeClassicHandoffDraft = {
    sourceKey: opts.sourceKey,
    sourceLabel: opts.sourceLabel,
    cwd: opts.cwd || "",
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
  renderAndBindClassicHandoff(opts.slotEl, opts.sourceKey, opts.snap);
  const focusEl =
    opts.slotEl?.querySelector<HTMLElement>(activeClassicHandoffDraft.title ? '[data-hoff-field="prompt"]' : '[data-hoff-field="title"]');
  focusEl?.focus();
}

let btwDrawerCtrl: ReturnType<typeof createBtwDrawerController> | null = null;

const classicPlannerHost = { getActiveSessionId: () => activeSessionId, getScope: () => scope, callServer };

function getBtwDrawer() {
  if (!btwDrawerCtrl) {
    btwDrawerCtrl = createBtwDrawerController({
      callServer,
      getActiveSessionId: () => activeSessionId,
      getScope: () => scope,
      esc,
      fmtTokens,
      renderMarkdown,
      showToast,
      onPromoteToNewThread(btwCtx, entry) {
        const carry = [
          `基于 /btw 侧栏讨论展开正式任务：`,
          `问题：${entry.prompt}`,
          ...(entry.answer ? [`侧栏参考结论：${entry.answer.slice(0, 600)}`] : []),
          "",
          "请在此基础上继续推进：",
        ].join("\n");
        if (frontendMode === "studio" && studioFrontend) {
          studioFrontend.openNewWithDraft(btwCtx.target === "overseer" ? "overseer" : "codex", btwCtx.cwd, carry);
          showToast("已将 /btw 内容转为新对话草稿");
          return;
        }
        if (btwCtx.target === "overseer") {
          overseerDraftMode = true;
          overseerDraftByThread.set("__new__", carry);
          renderedOverseerKey = null;
          switchTab("overseer");
          rerenderActiveFrontend();
          ($("ov-new-prompt") as HTMLTextAreaElement | null)?.focus();
        } else {
          openDispatchStudio({ mode: "new", cwd: btwCtx.cwd || undefined });
          const dispEl = $("inp-dispatch-prompt") as HTMLTextAreaElement | null;
          if (dispEl) {
            dispEl.value = carry;
            dispEl.focus();
          }
        }
        showToast("已将 /btw 内容转为新对话草稿");
      },
    });
  }
  return btwDrawerCtrl;
}

async function compactWorkOrder(woId: string): Promise<void> {
  const snap = currentSnapshot;
  const wo = snap?.workOrders?.find((o) => o.id === woId);
  if (!snap || !wo) return;
  showToast(`正在调用 Codex 原生压缩 ${wo.id} 上下文…`);
  try {
    const res = await callServer<{ compacted: boolean; snapshot?: Snapshot }>("app_compact_thread", {
      session_id: wo.sessionId || activeSessionId,
      scope,
      selected_job_id: wo.jobId || selectedJobId || undefined,
      work_order_id: wo.id,
    });
    if (res?.snapshot) applySnapshot(res.snapshot);
    showToast(`✨ ${wo.id} 上下文已完成原生压缩，可继续对话`);
  } catch (err) {
    showToast(`压缩失败: ${String(err)}`, true);
  }
}

function buildClassicSiblings(snap: Snapshot, role: "overseer" | "codex"): SiblingThreadCandidate[] {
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

function updateClassicAdvisor(opts: {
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
    siblings: buildClassicSiblings(opts.snap, opts.role),
  };
  const advice = evaluateThreadSwitchAdvice(evalInput, { manualOpen: isThreadAdviceExpanded(advKey) });
  const badge = getThreadAdviceBadge(evalInput);
  const toggleBtn = $(opts.role === "overseer" ? "btn-cl-ov-adv" : "btn-cl-wo-adv") as HTMLButtonElement | null;
  if (toggleBtn) {
    toggleBtn.classList.toggle("has-notice", badge.hasNotice);
    toggleBtn.classList.toggle("active", Boolean(advice));
    toggleBtn.setAttribute("aria-expanded", advice ? "true" : "false");
    toggleBtn.title = badge.title;
    toggleBtn.innerHTML = `${badge.hasNotice ? `<span class="st-adv-dot" aria-hidden="true"></span>` : ""}<span>${esc(badge.label)}</span>`;
  }
  slotEl.innerHTML = renderThreadAdviceHtml(advice, esc);
  slotEl.querySelectorAll<HTMLElement>("[data-tadv-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const action = btn.dataset.tadvAction;
      const inputEl = $(opts.role === "overseer" ? "ov-reply-input" : "wo-reply-input") as HTMLTextAreaElement | null;
      const draftMap = opts.role === "overseer" ? overseerDraftByThread : composerDraftByOrder;
      const curDraft = (inputEl?.value ?? draftMap.get(opts.currentId) ?? "").trim();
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
        if (inputEl) {
          inputEl.value = "";
          inputEl.style.height = "44px";
        }
        draftMap.set(opts.currentId, "");
        slotEl.innerHTML = "";
        const latestSnap = currentSnapshot || opts.snap;
        if (opts.role === "overseer") {
          getBtwDrawer().open(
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
          getBtwDrawer().open(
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
        if (opts.role === "codex") void compactWorkOrder(opts.currentId);
      } else if (action === "switch-existing") {
        const targetId = btn.dataset.tadvTarget || "";
        if (!targetId) return;
        if (curDraft) {
          draftMap.set(opts.currentId, "");
          const prev = (draftMap.get(targetId) || "").trim();
          draftMap.set(targetId, prev ? `${prev}\n${curDraft}` : curDraft);
        }
        if (opts.role === "overseer") {
          overseerDraftMode = false;
          selectedOverseerId = targetId;
          renderedOverseerKey = null;
          switchTab("overseer");
        } else {
          selectedOrderId = targetId;
          activeReviewSubtab = "summary";
          renderedOrderKey = null;
          switchTab("orders");
        }
        rerenderActiveFrontend();
        showToast(curDraft ? `已带着草稿切换到 ${targetId}` : `已切换到 ${targetId}`);
      } else if (action === "open-new") {
        const carry = buildCarryNewPrompt({
          currentId: opts.currentId,
          currentTitle: opts.currentTitle,
          draftText: curDraft,
          suggestedTitle: btn.dataset.tadvTitle || undefined,
        });
        if (curDraft) {
          draftMap.set(opts.currentId, "");
          if (inputEl) {
            inputEl.value = "";
            inputEl.style.height = "44px";
          }
        }
        const hSlot = $(opts.role === "overseer" ? "cl-ov-handoff" : "cl-wo-handoff") as HTMLElement | null;
        openClassicHandoffCard({
          slotEl: hSlot,
          sourceKey: `${opts.role === "overseer" ? "OV" : "WO"}:${opts.currentId}`,
          sourceLabel: `${opts.currentId} · ${opts.currentTitle}`,
          cwd: opts.currentCwd,
          title: btn.dataset.tadvTitle || (curDraft ? curDraft.split(/\r?\n/)[0].slice(0, 72) : ""),
          prompt: curDraft || carry,
          snap: currentSnapshot || opts.snap,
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

function renderClassicGoalDockHtml(enabled: boolean, goalText: string, inputId: string, closeAttr: string): string {
  if (!enabled) return "";
  return `
    <div class="st-goal-dock">
      <span class="st-goal-dock-tag">/goal</span>
      <input id="${esc(inputId)}" type="text" class="st-goal-dock-input" value="${esc(goalText)}" placeholder="可选：补充固定目标；留空则自动汇总你说的话以 /goal 派给 Codex" />
      <button type="button" class="st-q-btn danger" ${closeAttr} title="关闭 Goal 模式">×</button>
    </div>
  `;
}

function renderOverseer(snap: Snapshot, preserveDetail = false): void {
  const listEl = $("overseer-list");
  const detailEl = $("overseer-detail-container");
  if (!listEl || !detailEl) return;
  if (snap.settings.activeController === "gemini") {
    if (lastClassicOvListSig !== "gemini") {
      listEl.innerHTML = "<bridge-gemini-list></bridge-gemini-list>";
      lastClassicOvListSig = "gemini";
    }
    renderOverseerDetail(null, snap, preserveDetail);
    return;
  }

  const threads = snap.overseerThreads || [];
  const allOrders = snap.workOrders || [];
  const unmountedAgy = filterUnmountedAgyConversations(snap);
  if (threads.length && !overseerDraftMode && (!selectedOverseerId || !threads.some((t) => t.id === selectedOverseerId))) {
    selectedOverseerId = threads[0].id;
  }
  saveAgySelection("classic", {threadId: selectedOverseerId, creating: overseerDraftMode, resume: classicResumeAgyConv});
  const clOvSig = [
    selectedOverseerId || "",
    overseerDraftMode ? "1" : "0",
    classicLocalAgyQuery,
    classicLocalAgyShowAll ? "1" : "0",
    threads.map((t) => `${t.id}:${t.status}:${t.updatedAt}:${t.title}:${t.tokenUsage?.totalTokens || 0}`).join("|"),
    allOrders.map((o) => `${o.id}:${o.sessionId || ""}:${o.status}`).join(","),
    unmountedAgy.map((c) => `${c.id}:${c.modifiedAt || ""}:${c.title}`).join("|"),
  ].join("::");
  if (preserveDetail && lastClassicOvListSig === clOvSig && listEl.children.length > 0) {
    const active = overseerDraftMode ? null : threads.find((t) => t.id === selectedOverseerId) || null;
    renderOverseerDetail(active, snap, preserveDetail);
    return;
  }
  const prevListScroll = listEl.scrollTop;
  const filterClassicLocalAgy = (q: string) => {
    const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return unmountedAgy;
    return unmountedAgy.filter((c) => {
      const hay = `${c.title} ${c.id} ${c.modifiedAt || ""}`.toLowerCase();
      return terms.every((term) => hay.includes(term));
    });
  };
  const renderClassicLocalAgyItems = (q: string) => {
    const matched = filterClassicLocalAgy(q);
    if (!matched.length) {
      return `<div class="st-local-agy-empty">未找到匹配「${esc(q.trim())}」的本机对话</div>`;
    }
    const limit = q.trim() || classicLocalAgyShowAll ? matched.length : 8;
    const rows = matched
      .slice(0, limit)
      .map(
        (c) => `
        <div class="rail-entry">
        <div class="item-row" data-resume-agy-conv="${esc(c.id)}" data-resume-agy-title="${esc(c.title)}" style="cursor:pointer" title="点击接续：${esc(c.title)} (${esc(c.id)})">
          <div class="item-row-top">
            <div class="row grow" style="min-width:0; gap:6px">
              <span class="st-local-conv-badge">↗</span>
              <span class="item-title">${esc(c.title)}</span>
            </div>
            <span class="badge badge-outline" style="font-size:10.5px; padding:1px 6px">接续</span>
          </div>
          <div class="item-meta">
            <span>${esc(c.modifiedAt || "")}</span>
            ${c.size ? `<span class="mono">${esc(c.size)}</span>` : ""}
          </div>
        </div>
        ${isDesktopMode ? removalButton("agy",esc(c.id),esc(c.title || c.id)) : ""}
        </div>`
      )
      .join("");
    const moreBtn =
      !q.trim() && matched.length > 8
        ? `<button type="button" id="cl-local-agy-more" class="st-local-agy-more">${
            classicLocalAgyShowAll ? "收起列表" : `展开全部 ${matched.length} 条对话 ▾`
          }</button>`
        : "";
    return `${rows}${moreBtn}`;
  };

  const existingClSearch = listEl.querySelector("#cl-local-agy-search") as HTMLInputElement | null;
  const existingClItems = listEl.querySelector("#cl-local-agy-items") as HTMLElement | null;
  const existingClCount = listEl.querySelector("#cl-local-agy-count") as HTMLElement | null;
  const bindClassicLocalSearch = () => {
    const bindMore = () => {
      listEl.querySelector("#cl-local-agy-more")?.addEventListener("click", () => {
        classicLocalAgyShowAll = !classicLocalAgyShowAll;
        const box = listEl.querySelector("#cl-local-agy-items") as HTMLElement | null;
        if (box) {
          box.innerHTML = renderClassicLocalAgyItems(classicLocalAgyQuery);
          bindMore();
        }
      });
    };
    bindMore();
    const inp = listEl.querySelector("#cl-local-agy-search") as HTMLInputElement | null;
    const clr = listEl.querySelector("#cl-local-agy-clear") as HTMLElement | null;
    const sync = (nextQ: string) => {
      classicLocalAgyQuery = nextQ;
      clr?.classList.toggle("hidden", !classicLocalAgyQuery);
      const box = listEl.querySelector("#cl-local-agy-items") as HTMLElement | null;
      const cnt = listEl.querySelector("#cl-local-agy-count") as HTMLElement | null;
      const matched = filterClassicLocalAgy(classicLocalAgyQuery);
      if (box) {
        box.innerHTML = renderClassicLocalAgyItems(classicLocalAgyQuery);
        bindMore();
      }
      if (cnt) {
        cnt.textContent = classicLocalAgyQuery.trim()
          ? `${matched.length}/${unmountedAgy.length}`
          : String(unmountedAgy.length);
      }
    };
    inp?.addEventListener("input", () => sync(inp.value));
    clr?.addEventListener("click", () => {
      if (inp) {
        inp.value = "";
        inp.focus();
      }
      sync("");
    });
  };

  if (existingClSearch && document.activeElement === existingClSearch && existingClItems) {
    const matched = filterClassicLocalAgy(classicLocalAgyQuery);
    existingClItems.innerHTML = renderClassicLocalAgyItems(classicLocalAgyQuery);
    if (existingClCount) {
      existingClCount.textContent = classicLocalAgyQuery.trim()
        ? `${matched.length}/${unmountedAgy.length}`
        : String(unmountedAgy.length);
    }
    existingClItems.querySelector("#cl-local-agy-more")?.addEventListener("click", () => {
      classicLocalAgyShowAll = !classicLocalAgyShowAll;
      if (currentSnapshot) renderOverseer(currentSnapshot, true);
    });
    const active = overseerDraftMode ? null : threads.find((t) => t.id === selectedOverseerId) || null;
    renderOverseerDetail(active, snap, preserveDetail);
    return;
  }

  const initialClMatched = filterClassicLocalAgy(classicLocalAgyQuery);
  const localAgyKey = "overseer::__local_agy__";
  const localAgyOpen = Boolean(classicLocalAgyQuery.trim())
    || (folderToggleOverrides.has(localAgyKey) ? Boolean(folderToggleOverrides.get(localAgyKey)) : threads.length === 0);
  const localAgyListHtml = unmountedAgy.length
    ? `<div class="folder-group" data-folder-key="__local_agy__" data-open="${localAgyOpen ? "true" : "false"}">
        <button type="button" class="folder-group-head" aria-expanded="${localAgyOpen ? "true" : "false"}" title="本机 Antigravity CLI 中尚未挂载到 Bridge 的对话，点击展开/收起，支持搜索标题/日期/ID">
          <span class="folder-caret">▸</span>
          <span class="folder-name truncate">本机可接续对话</span>
          <span id="cl-local-agy-count" class="folder-count">${
            classicLocalAgyQuery.trim() ? `${initialClMatched.length}/${unmountedAgy.length}` : unmountedAgy.length
          }</span>
        </button>
        <div class="folder-group-body">
          <div class="st-local-agy-search-wrap">
            <input id="cl-local-agy-search" type="text" class="st-local-agy-search" value="${esc(classicLocalAgyQuery)}" placeholder="搜索标题 / 日期 / ID…" autocomplete="off" />
            <button type="button" id="cl-local-agy-clear" class="st-local-agy-clear${classicLocalAgyQuery ? "" : " hidden"}" title="清空搜索">×</button>
          </div>
          <div id="cl-local-agy-items">${renderClassicLocalAgyItems(classicLocalAgyQuery)}</div>
        </div>
      </div>`
    : "";

  if (!threads.length) {
    selectedOverseerId = null;
    lastClassicOvListSig = clOvSig;
    listEl.innerHTML = localAgyListHtml || `<div class="empty-state">暂无主控对话。<br/>在右侧输入任务，Antigravity 主控将自动拆解、派发 Codex 并替你核查 Diff。</div>`;
    bindFolderGroupToggles(listEl, "overseer");
    bindClassicLocalSearch();
    renderOverseerDetail(null, snap, preserveDetail);
    return;
  }

  const ovGroups = groupByFolder(
    threads,
    (t) => t.cwd,
    (t) => t.updatedAt
  );
  lastClassicOvListSig = clOvSig;
  listEl.innerHTML = ovGroups
    .map((grp, grpIdx) => {
      const hasSelected = !overseerDraftMode && grp.items.some((t) => t.id === selectedOverseerId);
      const isOpen = isFolderGroupOpen("overseer", grp, grpIdx, hasSelected);
      const itemsHtml = grp.items
        .map((t) => {
          const sel = !overseerDraftMode && t.id === selectedOverseerId ? " selected" : "";
          const linkedWos = allOrders.filter((o) => o.sessionId === t.sessionId);
          const draftCount = linkedWos.filter((o) => o.status === "draft").length;
          const runningWo = linkedWos.some((o) => o.status === "dispatched" || o.status === "rework");
          return `
            <div class="rail-entry">
            <div class="item-row${sel}" data-ov-id="${esc(t.id)}">
              <div class="item-row-top">
                <div class="row grow" style="min-width:0; gap:6px">
                  <span class="mono" style="font-size:11.5px; color:var(--muted-foreground); flex:0 0 auto">${esc(t.id)}</span>
                  <span class="item-title" title="${esc(t.title)}">${esc(t.title)}</span>
                </div>
                <span class="badge ${statusBadgeClass(t.status)}" style="font-size:11px; padding:1px 7px">${esc(overseerStatusLabel(t.status))}</span>
              </div>
              <div class="item-meta">
                ${linkedWos.length ? `<span class="badge ${draftCount ? "badge-amber" : runningWo ? "badge-sky" : "badge-outline"} wo-token-pill">🔗 ${linkedWos.length} 工单</span>` : `<span class="muted">${esc(overseerModeLabel(t.mode))}</span>`}
                ${t.tokenUsage ? `<span class="badge badge-mono wo-token-pill" title="${esc(fmtUsageTooltip(t.tokenUsage))}">${fmtTokens(t.tokenUsage.totalTokens)} tok</span>` : ""}
                <span class="grow"></span>
                <span>${fmtRelTime(t.updatedAt)}</span>
              </div>
            </div>
            ${isDesktopMode ? removalButton("overseer",esc(t.id),esc(t.title || t.id)) : ""}
            </div>
          `;
        })
        .join("");
      return `
        <div class="folder-group" data-folder-key="${esc(grp.key)}" data-open="${isOpen ? "true" : "false"}">
          <button type="button" class="folder-group-head" aria-expanded="${isOpen ? "true" : "false"}" title="${esc(grp.path)}">
            <span class="folder-caret">▸</span>
            ${FOLDER_ICON_SVG}
            <span class="folder-name truncate">${esc(grp.name)}</span>
            <span class="folder-count">${grp.items.length}</span>
          </button>
          <div class="folder-group-body">${itemsHtml}</div>
        </div>
      `;
    })
    .join("") + localAgyListHtml;

  listEl.scrollTop = prevListScroll;
  bindFolderGroupToggles(listEl, "overseer");
  bindClassicLocalSearch();

  listEl.querySelectorAll<HTMLElement>("[data-ov-id]").forEach((el) => {
    el.addEventListener("click", () => {
      const nextId = el.dataset.ovId || null;
      overseerDraftMode = false;
      if (nextId !== selectedOverseerId) renderedOverseerKey = null;
      selectedOverseerId = nextId;
      renderOverseer(snap, false);
    });
  });

  const active = overseerDraftMode ? null : threads.find((t) => t.id === selectedOverseerId) || null;
  renderOverseerDetail(active, snap, preserveDetail);
}

function renderOverseerDetail(thread: OverseerThread | null, snap: Snapshot, preserveDetail = false): void {
  const host = $("overseer-detail-container");
  if (!host) return;

  if (!thread) {
    const activeCtrl: ActiveController = snap.settings.activeController || "agy";
    const isGeminiCtrl = activeCtrl === "gemini";
    const regProjects = snap.registeredProjects?.length ? snap.registeredProjects : ["bridge-smoke"];
    const newStageKey = `NEW:${activeCtrl}`;
    // New Overseer conversation composer — preserve user input during background polls
    if (preserveDetail && renderedOverseerKey === newStageKey && host.querySelector('[data-ov-new="1"]')) {
      return;
    }
    renderedOverseerKey = newStageKey;
    const recentDirs = collectRecentDirectories(snap);
    const defaultCwd = classicResumeAgyConv?.cwd || recentDirs[0] || "";
    const savedPrompt = isGeminiCtrl ? "" : overseerDraftByThread.get("__new__") || "";
    const localAgyConvs = snap.agyConversations || [];
    const mountedByConvId = new Map<string, OverseerThread>();
    for (const t of snap.overseerThreads || []) {
      if (t.conversationId) mountedByConvId.set(t.conversationId, t);
    }
    host.innerHTML = `
      <div class="wo-chat-shell" data-ov-new="1">
        ${isGeminiCtrl ? geminiWorkspaceStart : ""}
        <div class="wo-chat-scroll">
          <div class="wo-chat-inner ov-welcome-inner${isGeminiCtrl ? " gemini-welcome" : ""}">
            <div class="ov-welcome-hero">
              <div class="ov-hero-copy">
                <div class="row" style="gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:6px">
                  <div class="ov-eyebrow mono" style="margin-bottom:0">${isGeminiCtrl ? "GEMINI WEB · ACTIVE CONTROLLER" : "ANTIGRAVITY · OVERSEER"}</div>
                  <div class="st-ctrl-switch" role="group" aria-label="切换主控">
                    <button type="button" class="st-ctrl-btn${activeCtrl === "agy" ? " active" : ""}" data-cl-switch-ctrl="agy">AGY</button>
                    <button type="button" class="st-ctrl-btn${activeCtrl === "gemini" ? " active" : ""}" data-cl-switch-ctrl="gemini">Gemini 网页</button>
                  </div>
                </div>
                <h2 class="ov-hero-title">${isGeminiCtrl ? "Gemini 网页主控模式" : "向主控下达命令"}</h2>
                <p class="ov-hero-sub">${
                  isGeminiCtrl
                    ? "选择或新建 Gemini 对话，在这里发送消息并查看回答。"
                    : "主控负责拆解方案、派发 Codex 写码与评审，并在验收前独立核查 Diff 与测试。"
                }</p>
              </div>
              <div class="ov-flow-steps">
                <div class="ov-flow-step"><span class="ov-step-num mono">01</span><strong>下达目标</strong><span>说明需求与硬约束</span></div>
                <div class="ov-flow-step"><span class="ov-step-num mono">02</span><strong>编排 Codex</strong><span>自动建单与跟进执行</span></div>
                <div class="ov-flow-step"><span class="ov-step-num mono">03</span><strong>独立复核</strong><span>核查 Diff、质疑与单测</span></div>
              </div>
            </div>

            <div class="card ov-setup-card">
              <div class="card-body" style="gap:12px">
                ${isGeminiCtrl ? "" : `<div>
                  <label class="field-label" for="inp-ov-cwd">项目工作目录</label>
                  <div class="row" style="gap:6px">
                    <input id="inp-ov-cwd" class="input grow mono" value="${esc(defaultCwd)}" placeholder="例如 D:\\agy-codex-bridge" />
                    <button id="btn-ov-browse" class="btn btn-xs desktop-only-btn" type="button">浏览…</button>
                  </div>
                  ${
                    recentDirs.length
                      ? `<div class="row-wrap" style="margin-top:7px">
                          ${recentDirs
                            .map((d) => `<button type="button" class="cwd-chip" data-ov-pick-cwd="${esc(d)}" title="${esc(d)}">${esc(d)}</button>`)
                            .join("")}
                         </div>`
                      : ""
                  }
                </div>
                <div class="ov-setup-divider"></div>
                <div class="row" style="gap:12px; align-items:flex-end; flex-wrap:wrap">
                  <div class="grow" style="min-width:170px">
                    <label class="field-label" for="sel-ov-mode">主控权限</label>
                    <select id="sel-ov-mode" class="select select-compact">
                      <option value="auto" selected>auto — 完整主控编排（推荐）</option>
                      <option value="accept-edits">accept-edits — 自动确认文件编辑</option>
                      <option value="plan">plan — 仅只读分析与规划</option>
                    </select>
                  </div>
                  <div class="grow" style="min-width:165px">
                    <label class="field-label" for="sel-ov-new-family">主控模型</label>
                    <select id="sel-ov-new-family" data-agy-tiers="sel-ov-new-model" class="select select-compact"></select>
                  </div>
                  <div style="min-width:110px">
                    <label class="field-label" for="sel-ov-new-model">主控推理</label>
                    <select id="sel-ov-new-model" class="select select-compact"></select>
                  </div>
                  <div class="grow" style="min-width:200px">
                    <label class="field-label" for="inp-ov-proxy">HTTP/HTTPS 代理</label>
                    <div class="row" style="gap:5px">
                      <input id="inp-ov-proxy" class="input input-compact grow mono" value="${esc(snap.settings.proxyUrl || "")}" placeholder="留空继承终端环境" />
                      <button id="btn-ov-proxy-7890" class="btn btn-xs mono" type="button" title="填入 http://127.0.0.1:7890">7890</button>
                    </div>
                  </div>
                </div>
                <div class="ov-setup-divider"></div>
                <div class="row" style="gap:10px; align-items:flex-end; flex-wrap:wrap">
                  ${
                    localAgyConvs.length
                      ? `<div class="grow" style="min-width:220px">
                          <label class="field-label" for="sel-ov-resume-conv">选择对话</label>
                          <select id="sel-ov-resume-conv" class="select select-compact">
                            <option value="">+ 新建全新 Antigravity 对话</option>
                            ${localAgyConvs
                              .slice(0, 40)
                              .map((c) => {
                                const mounted = mountedByConvId.get(c.id);
                                const tag = mounted ? ` [已在 ${mounted.id}]` : c.modifiedAt ? ` · ${c.modifiedAt}` : "";
                                return `<option value="${esc(c.id)}" data-title="${esc(c.title)}"${classicResumeAgyConv?.id === c.id ? " selected" : ""}>${esc(c.title)}${esc(tag)}</option>`;
                              })
                              .join("")}
                          </select>
                        </div>`
                      : ""
                  }
                  <div class="grow" style="min-width:220px">
                    <label class="field-label" for="inp-ov-resume-id">${localAgyConvs.length ? "或手动填入 conversation ID" : "续接本机 Antigravity conversation ID（可选）"}</label>
                    <div class="row" style="gap:5px">
                      <input id="inp-ov-resume-id" class="input input-compact grow mono" value="${esc(classicResumeAgyConv?.id || "")}" placeholder="留空新建，或粘贴 UUID 如 11111111-..." />
                      ${classicResumeAgyConv ? `<button id="btn-ov-resume-clear" class="btn btn-xs btn-ghost" type="button">清除</button>` : ""}
                    </div>
                  </div>
                </div>`}
              </div>
            </div>
            ${isGeminiCtrl ? "<bridge-gemini-replies></bridge-gemini-replies>" : ""}
          </div>
        </div>

        <div class="wo-composer">
          <div class="conv-composer-box">
            ${
              !isGeminiCtrl && classicResumeAgyConv
                ? `<div class="st-resume-banner">
                    <span class="st-resume-banner-tag">续接本地主控</span>
                    <span class="truncate">${esc(classicResumeAgyConv.title)}</span>
                    <span class="mono" style="opacity:.7">${esc(classicResumeAgyConv.id.slice(0, 8))}</span>
                    <button type="button" id="btn-ov-resume-banner-clear" class="st-text-action" style="margin-left:auto">切回全新</button>
                  </div>`
                : ""
            }
            <div id="cl-new-ov-goal-dock">${isGeminiCtrl ? "" : renderClassicGoalDockHtml(classicNewOvGoalOn, classicNewOvGoalText, "cl-new-ov-goal-input", `data-cl-new-ov-goal-off="1"`)}</div>
            ${isGeminiCtrl ? "" : "<bridge-project-relay></bridge-project-relay>"}
            <textarea id="ov-new-prompt" ${isGeminiCtrl ? "data-gemini-draft" : ""} class="conv-composer-input" rows="3" placeholder="${
              isGeminiCtrl
                ? "告诉 Gemini 你想达成什么…"
                : "告诉 Antigravity 主控你想做什么（例如：让 Codex 先只读评审某模块风险，再开 worktree 重构并跑完测试向我汇报）…"
            }">${esc(savedPrompt)}</textarea>
            <div class="conv-composer-bar">
              ${
                isGeminiCtrl
                  ? `<div class="row" style="gap:6px; margin-left:auto; flex-wrap:wrap">
                      ${geminiMentionButtonHtml}
                      <button type="button" id="btn-cl-gemini-send" data-gemini-send${geminiCanSend() ? "" : " disabled"} class="st-gemini-btn primary">发送到 Gemini</button>
                    </div>`
                  : `<div class="row" style="gap:8px; min-width:0; flex:1">
                      <button id="btn-cl-new-ov-goal" type="button" class="st-goal-toggle${classicNewOvGoalOn ? " active" : ""}" title="开关 Goal 模式：启用时主控会汇总你说的话并以 /goal 发给 Codex">${GOAL_ICON_SVG}<span>Goal</span></button>
                      <span class="muted truncate" style="font-size:11.5px">主控将在本地以 hop=0 运行，可自动调用 Codex Bridge · Enter 发送</span>
                    </div>
                    <button id="btn-ov-start" type="button" class="btn btn-xs btn-primary"${overseerSending ? " disabled" : ""}>${overseerSending ? "启动中…" : "发给主控 ↵"}</button>`
              }
            </div>
          </div>
        </div>
        ${isGeminiCtrl ? geminiWorkspaceEnd : ""}
      </div>
    `;

    host.querySelectorAll<HTMLButtonElement>("[data-cl-switch-ctrl]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.dataset.clSwitchCtrl as ActiveController;
        if (next && next !== activeCtrl) void switchActiveController(next);
      });
    });
    $("btn-cl-gemini-send")?.addEventListener("click", () => {
      const input = $("ov-new-prompt") as HTMLTextAreaElement | null;
      const project = selectedProject(currentSnapshot);
      void sendGeminiWeb(input?.value || "", project);
    });

    host.querySelectorAll<HTMLButtonElement>("[data-ov-pick-cwd]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ($("inp-ov-cwd") as HTMLInputElement).value = btn.dataset.ovPickCwd || "";
      });
    });

    $("btn-ov-browse")?.addEventListener("click", async () => {
      if (!desktopBridge) return;
      const cur = ($("inp-ov-cwd") as HTMLInputElement).value.trim() || undefined;
      const res = await desktopBridge.pickDirectory(cur);
      if (!res.canceled && res.path) {
        ($("inp-ov-cwd") as HTMLInputElement).value = res.path;
      }
    });

    const newOvFam = $("sel-ov-new-family") as HTMLSelectElement | null;
    const newOvTier = $("sel-ov-new-model") as HTMLSelectElement | null;
    if (newOvFam && newOvTier) {
      syncOverseerFamilySelects(snap, newOvFam, newOvTier, getSavedOverseerModel(snap), "Antigravity 默认模型");
      newOvFam.addEventListener("change", () => {
        const id = handleOverseerFamilyChange(currentSnapshot || snap, newOvFam, newOvTier);
        cacheLocalOverseerPrefs(id, undefined);
      });
      newOvTier.addEventListener("change", () => {
        cacheLocalOverseerPrefs(newOvTier.value, undefined);
      });
    }

    $("btn-ov-proxy-7890")?.addEventListener("click", () => {
      const el = $("inp-ov-proxy") as HTMLInputElement | null;
      if (el) el.value = "http://127.0.0.1:7890";
    });

    const clearClassicResume = () => {
      classicResumeAgyConv = null;
      renderedOverseerKey = null;
      if (currentSnapshot) renderOverseer(currentSnapshot, false);
    };
    $("btn-ov-resume-clear")?.addEventListener("click", clearClassicResume);
    $("btn-ov-resume-banner-clear")?.addEventListener("click", clearClassicResume);
    ($("sel-ov-resume-conv") as HTMLSelectElement | null)?.addEventListener("change", (e) => {
      const sel = e.target as HTMLSelectElement;
      const cid = sel.value.trim();
      if (!cid) {
        clearClassicResume();
        return;
      }
      const mounted = mountedByConvId.get(cid);
      if (mounted) {
        selectedOverseerId = mounted.id;
        overseerDraftMode = false;
        classicResumeAgyConv = null;
        renderedOverseerKey = null;
        if (currentSnapshot) renderOverseer(currentSnapshot, false);
        showToast(`已切换到已挂载主控对话 ${mounted.id} · ${mounted.title}`);
        return;
      }
      const opt = sel.selectedOptions[0];
      const title = opt?.dataset.title || cid.slice(0, 8);
      const cwdCur = ($("inp-ov-cwd") as HTMLInputElement | null)?.value.trim() || defaultCwd;
      classicResumeAgyConv = { id: cid, title, cwd: cwdCur || undefined };
      renderedOverseerKey = null;
      if (currentSnapshot) renderOverseer(currentSnapshot, false);
    });
    ($("inp-ov-resume-id") as HTMLInputElement | null)?.addEventListener("input", (e) => {
      const val = (e.target as HTMLInputElement).value.trim();
      if (!val) {
        classicResumeAgyConv = null;
      } else {
        const matched = localAgyConvs.find((c) => c.id === val);
        classicResumeAgyConv = {
          id: val,
          title: matched?.title || (classicResumeAgyConv?.id === val ? classicResumeAgyConv.title : val.slice(0, 8)),
          cwd: ($("inp-ov-cwd") as HTMLInputElement | null)?.value.trim() || undefined,
        };
      }
      saveAgySelection("classic", {threadId: selectedOverseerId, creating: overseerDraftMode, resume: classicResumeAgyConv});
    });

    const newPromptEl = $("ov-new-prompt") as HTMLTextAreaElement | null;
    if (newPromptEl) {
      const resize = () => {
        newPromptEl.style.height = "auto";
        newPromptEl.style.height = `${Math.min(140, Math.max(58, newPromptEl.scrollHeight))}px`;
      };
      resize();
      bindGoalPlanner($("btn-cl-new-ov-goal"), newPromptEl, classicPlannerHost, () => ({
        target: "overseer", cwd: $<HTMLInputElement>("inp-ov-cwd")?.value.trim(),
        model: $<HTMLSelectElement>("sel-ov-new-model")?.value.trim() || undefined,
      }));
      attachSlashMenu(newPromptEl, () => {
        const latest = currentSnapshot || snap;
        const diag = diagnoseQuota(latest, getSavedOverseerModel(latest));
        const cmds: SlashCommandItem[] = [
          {
            id: "goal",
            command: "/goal",
            title: "启用 Goal 目标模式",
            desc: "让主控汇总意图并以 /goal 派发给 Codex（原生 thread/goal/set）",
            badge: "输入目标回车",
            keywords: ["目标", "objective"],
            onSelect: (ta) => {
              classicNewOvGoalOn = true;
              syncClNewGoal();
              fillSlashCommandText(ta, "/goal ");
            },
          },
          {
            id: "btw",
            command: "/btw",
            title: "临时侧栏速问",
            desc: "打开只读临时支线速问，不创建正式主控对话",
            badge: "不落盘",
            keywords: ["顺便", "侧栏", "side"],
            onSelect: (ta) => {
              fillSlashCommandText(ta, "");
              const cwdVal = ($("inp-ov-cwd") as HTMLInputElement | null)?.value.trim() || undefined;
              getBtwDrawer().open({
                key: "NEW:overseer",
                target: "overseer",
                title: "Antigravity 临时速问",
                cwd: cwdVal,
              });
            },
          },
        ];
        if (diag.fallbackOvModel) {
          const fb = diag.fallbackOvModel;
          const isToClaude = diag.altOvBucket === "claude_gpt";
          cmds.push({
            id: isToClaude ? "claude" : "gemini",
            command: isToClaude ? "/claude" : "/gemini",
            title: `切主控到 ${fb.label}`,
            desc: `切换到独立额度池（${isToClaude ? "Claude / GPT" : "Gemini"}）`,
            badge: diag.altOv.minPercent !== null ? `剩 ${diag.altOv.minPercent}%` : "独立池",
            keywords: ["备用", "额度"],
            onSelect: (ta) => {
              cacheLocalOverseerPrefs(fb.id, undefined);
              const f = $("sel-ov-new-family") as HTMLSelectElement | null;
              const t = $("sel-ov-new-model") as HTMLSelectElement | null;
              if (f && t) syncOverseerFamilySelects(latest, f, t, fb.id, "Antigravity 默认模型");
              fillSlashCommandText(ta, "");
              showToast(`主控已切至 ${fb.label}`);
            },
          });
        }
        cmds.push({
          id: "quota",
          command: "/quota",
          title: "查看实时额度与 Token",
          desc: "展开顶部额度与用量面板",
          badge: "立即打开",
          keywords: ["额度", "token"],
          onSelect: (ta) => {
            fillSlashCommandText(ta, "");
            $("token-drawer").classList.remove("hidden");
            renderTokenDrawer(latest.usageSummary);
          },
        });
        return cmds;
      });
      newPromptEl.addEventListener("input", () => {
        if (!isGeminiCtrl) overseerDraftByThread.set("__new__", newPromptEl.value);
        resize();
      });
      newPromptEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          void sendOverseerMessage(null);
        }
      });
    }

    const syncClNewGoal = () => {
      const slot = $("cl-new-ov-goal-dock");
      if (slot) slot.innerHTML = renderClassicGoalDockHtml(classicNewOvGoalOn, classicNewOvGoalText, "cl-new-ov-goal-input", `data-cl-new-ov-goal-off="1"`);
      $("btn-cl-new-ov-goal")?.classList.toggle("active", classicNewOvGoalOn);
      const gi = $("cl-new-ov-goal-input") as HTMLInputElement | null;
      gi?.addEventListener("input", () => { classicNewOvGoalText = gi.value; });
      host.querySelector("[data-cl-new-ov-goal-off]")?.addEventListener("click", () => {
        classicNewOvGoalOn = false;
        syncClNewGoal();
      });
    };
    syncClNewGoal();
    $("btn-cl-new-ov-goal")?.addEventListener("click", () => {
      classicNewOvGoalOn = !classicNewOvGoalOn;
      syncClNewGoal();
    });
    $("btn-ov-start")?.addEventListener("click", () => void sendOverseerMessage(null));
    return;
  }

  const linkedOrders = (snap.workOrders || []).filter((o) => o.sessionId === thread.sessionId);
  const jobsById = new Map((snap.jobs || []).map((j) => [j.jobId, j]));
  const lastTurn = thread.turns[thread.turns.length - 1];
  const linkedSig = linkedOrders
    .map((o) => `${o.id}:${o.status}:${o.tokenUsage?.totalTokens || 0}:${o.jobId ? jobsById.get(o.jobId)?.status || "" : ""}`)
    .join(",");
  const qKey = queueKeyForOverseer(thread.id);
  const gKey = goalKeyForOverseer(thread.id);
  const activeCtrl: ActiveController = snap.settings.activeController || "agy";
  const isGeminiCtrl = activeCtrl === "gemini";
  const regProjects = snap.registeredProjects?.length ? snap.registeredProjects : ["bridge-smoke"];
  const nextKey = `${thread.id}:${activeCtrl}:${thread.status}:${thread.updatedAt}:${thread.turns.length}:${lastTurn?.response?.length || 0}:${lastTurn?.steps?.length || 0}:${thread.tokenUsage?.totalTokens || 0}:${linkedSig}:${queueSignature(qKey)}:${goalSignature(gKey)}:${scheduledRetrySignature(qKey)}:${handoffLinksSignature(`OV:${thread.id}`, thread.id, "overseer")}:${snap.quotaSummary?.updatedAt || ""}`;

  const existingShell = host.querySelector<HTMLElement>(
    `.wo-chat-shell[data-ov-thread="${CSS.escape(thread.id)}"][data-ov-ctrl="${CSS.escape(activeCtrl)}"]`
  );
  if (preserveDetail && existingShell && renderedOverseerKey === nextKey) {
    return;
  }

  const isRunning = thread.status === "running";
  const reviewingOrders = linkedOrders.filter((o) => o.status === "reviewing");

  const linkedBarHtml = linkedOrders.length
    ? `<div class="ov-linked-strip">
        <div class="row-between" style="gap:8px; margin-bottom:5px">
          <span class="muted" style="font-size:11px; font-weight:600">主控已编排的 Codex 工单（${linkedOrders.length}）</span>
          ${
            !isRunning && reviewingOrders.length
              ? `<button id="btn-ov-review-linked" type="button" class="btn btn-xs btn-ghost" style="height:22px; font-size:11px; color:var(--sky-fg)">通知主控复核已完成工单</button>`
              : ""
          }
        </div>
        <div class="ov-linked-list">
          ${linkedOrders
            .map((wo) => {
              const linked = wo.jobId ? jobsById.get(wo.jobId) : undefined;
              const tok = getPairedWorkOrderUsage(wo, linked);
              return `
                <button type="button" class="ov-linked-chip ${wo.status === "draft" ? "is-draft" : ""}" data-ov-jump-wo="${esc(wo.id)}" title="点击查看/审批 ${esc(wo.id)}">
                  <span class="badge badge-mono badge-outline" style="font-size:10.5px; padding:0 5px">${esc(wo.id)}</span>
                  <span class="badge ${woStatusBadge(wo.status)}" style="font-size:10.5px; padding:0 5px">${esc(woStatusLabel(wo.status))}</span>
                  <span class="truncate" style="max-width:210px">${esc(wo.title)}</span>
                  ${tok ? `<span class="mono muted">${fmtTokens(tok.totalTokens)} tok</span>` : ""}
                  ${wo.status === "draft" ? `<span style="color:var(--amber-fg); font-weight:600">审批 →</span>` : ""}
                </button>
              `;
            })
            .join("")}
        </div>
      </div>`
    : "";

  const headerHtml = `
    <div class="wo-anchor-top">
      <div class="grow" style="min-width:0">
        <div class="row-wrap" style="gap:5px; align-items:center">
          <span class="badge ${statusBadgeClass(thread.status)}" style="font-size:11px; padding:1px 7px">${esc(overseerStatusLabel(thread.status))}</span>
          <span class="badge badge-mono badge-outline" style="font-size:11px; padding:1px 7px">${esc(thread.id)}</span>
          <span class="badge badge-outline" style="font-size:11px; padding:1px 7px">${esc(overseerModeLabel(thread.mode))}</span>
          ${thread.tokenUsage ? `<span class="badge badge-mono" style="font-size:11px; padding:1px 7px" title="${esc(fmtUsageTooltip(thread.tokenUsage))}">主控 ${fmtTokens(thread.tokenUsage.totalTokens)} tok</span>` : ""}
          <div class="st-ctrl-switch" role="group" aria-label="切换主控">
            <button type="button" class="st-ctrl-btn${activeCtrl === "agy" ? " active" : ""}" data-cl-switch-ctrl="agy">AGY</button>
            <button type="button" class="st-ctrl-btn${activeCtrl === "gemini" ? " active" : ""}" data-cl-switch-ctrl="gemini">Gemini 网页</button>
          </div>
        </div>
        <div class="wo-anchor-title" title="${esc(thread.title)}">${esc(thread.title)}</div>
        <div class="muted mono truncate" style="font-size:11px; margin-top:1px">${esc(thread.cwd)}${thread.conversationId ? ` · conv ${esc(thread.conversationId.slice(0, 8))}` : ""}</div>
      </div>
      <div class="row" style="flex:0 0 auto; gap:5px">
        <button id="btn-ov-split" type="button" class="btn btn-xs btn-primary" title="从当前对话分出新主控对话、接续本机对话，或同步提 Codex 工单">↗ 分出新对话</button>
        <button id="btn-ov-header-new" type="button" class="btn btn-xs">+ 新对话</button>
        <button id="btn-ov-delete" type="button" class="btn btn-xs btn-ghost" style="color:var(--destructive, #dc2626)"${isRunning ? " disabled" : ""} title="删除主控对话（可选择是否保留关联工单与被控会话）">删除</button>
      </div>
    </div>
    ${linkedBarHtml}
    ${renderHandoffLinksBarHtml({ sourceKey: `OV:${thread.id}`, targetId: thread.id, kind: "overseer", esc })}
  `;

  const turnsHtml = thread.turns
    .map((turn, idx) => {
      const isTurnRunning = turn.status === "running";
      const dur = isTurnRunning
        ? fmtDurationMs(Date.now() - Date.parse(turn.startedAt))
        : turn.finishedAt
          ? fmtDurationMs(Date.parse(turn.finishedAt) - Date.parse(turn.startedAt))
          : "";
      const recentSteps = (turn.steps || []).slice(-4);
      return `
        <div class="conv-turn-group" data-ov-round="${turn.round}" data-turn-anchor="${idx}">
          <div class="conv-turn-user">
            <div class="conv-user-head">
              <span class="conv-round-tag">你 · 第 ${turn.round + 1} 轮</span>
              <span class="muted">${fmtRelTime(turn.startedAt)}</span>
            </div>
            <div class="conv-user-text">${esc(turn.prompt)}</div>
          </div>

          <div class="conv-turn-assistant ${isTurnRunning ? "is-running" : turn.status === "failed" ? "is-error" : ""}">
            <div class="conv-assistant-head">
              <div class="row" style="gap:6px; min-width:0">
                <span class="conv-avatar-overseer sm">${OVERSEER_ICON_SVG}</span>
                <span style="font-weight:600; font-size:12.5px">Antigravity 主控</span>
                <span class="badge ${statusBadgeClass(turn.status)}" style="font-size:10.5px; padding:0 6px">${esc(overseerStatusLabel(turn.status))}</span>
              </div>
              <div class="row muted mono" style="gap:8px; font-size:11.5px; flex:0 0 auto">
                ${turn.steps?.length ? `<span>${turn.steps.length} 步</span>` : ""}
                ${dur ? `<span${isTurnRunning ? ` data-live-since="${Date.parse(turn.startedAt)}"` : ""}>${dur}</span>` : ""}
                ${turn.tokenUsage ? `<span class="badge badge-mono wo-token-pill" title="${esc(fmtUsageTooltip(turn.tokenUsage))}">${fmtTokens(turn.tokenUsage.totalTokens)} tok</span>` : ""}
              </div>
            </div>
            <div class="conv-assistant-body">
              ${
                turn.error
                  ? `<div class="alert alert-rose"><div class="alert-title">主控执行异常</div><div class="mono">${esc(turn.error)}</div></div>`
                  : ""
              }
              ${
                isTurnRunning
                  ? `<div class="conv-live-box">
                      <div class="row-between" style="gap:8px">
                        <div class="row" style="gap:8px; min-width:0">
                          <span class="conv-think-dots" aria-hidden="true"><i></i><i></i><i></i></span>
                          <span class="conv-shimmer-text truncate">${esc(recentSteps[recentSteps.length - 1] || "Antigravity 主控正在思考与编排 Codex…")}</span>
                        </div>
                        <button type="button" class="btn btn-xs btn-destructive" data-ov-abort="1">中断主控</button>
                      </div>
                      ${
                        recentSteps.length > 1
                          ? `<div class="conv-live-events mono">
                              ${recentSteps.map((s) => `<div class="truncate">• ${esc(s)}</div>`).join("")}
                             </div>`
                          : ""
                      }
                    </div>`
                  : ""
              }
              ${
                turn.response
                  ? `<div class="conv-reply-md${isTurnRunning ? " is-streaming" : ""}">${renderMarkdown(stripThreadSuggestionMarker(turn.response))}</div>`
                  : !isTurnRunning && !turn.error
                    ? `<div class="muted">(等待主控回复…)</div>`
                    : ""
              }
              ${
                !isTurnRunning && turn.steps?.length
                  ? `<details class="spec-accordion">
                      <summary><span>查看主控编排过程（${turn.steps.length} 步）</span><span>展开 ▾</span></summary>
                      <div class="spec-accordion-body mono" style="font-size:11.5px">
                        ${turn.steps.map((s) => `<div>• ${esc(s)}</div>`).join("")}
                      </div>
                    </details>`
                  : ""
              }
            </div>
          </div>
        </div>
      `;
    })
    .join("");

  const composerStatusHtml = isRunning
    ? `<span class="badge badge-sky" style="font-size:11px; padding:1px 7px">执行中 · Enter 入队 / Ctrl+Enter 立即引导</span>`
    : `<span class="muted" style="font-size:11.5px">继续向主控发令（复用同一会话）· Enter 发送，Shift+Enter 换行</span>`;
  const ovQueueHtml = renderClassicQueueTrayHtml(qKey, isRunning);

  let headerEl: HTMLElement;
  let scrollEl: HTMLElement;
  let prevScrollTop = 0;
  let wasNearBottom = true;

  const ovGoalOn = isGoalEnabled(gKey);
  const ovGoalObj = getGoal(gKey);
  const ovGoalDockHtml = renderClassicGoalDockHtml(ovGoalOn, ovGoalObj?.goal || "", "cl-ov-goal-input", `data-cl-ov-goal-off="1"`);
  const activeOvModel = thread.model || getSavedOverseerModel(snap);
  const ovQguardHtml = isRunning
    ? ""
    : renderQuotaBannerHtml({
        role: "overseer",
        targetKey: qKey,
        snap,
        activeOvModel,
        lastError: lastTurn?.status === "failed" ? lastTurn.error : null,
        canRetryLast: Boolean(lastTurn?.prompt),
        esc,
      });

  if (existingShell) {
    headerEl = existingShell.querySelector(".wo-anchor-header") as HTMLElement;
    scrollEl = existingShell.querySelector(".wo-chat-scroll") as HTMLElement;
    prevScrollTop = scrollEl.scrollTop;
    wasNearBottom = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 64;
    headerEl.innerHTML = headerHtml;
    const inner = scrollEl.querySelector(".wo-chat-inner") as HTMLElement;
    if (!isGeminiCtrl || !inner.querySelector("bridge-gemini-replies"))
      inner.innerHTML = isGeminiCtrl ? "<bridge-gemini-replies></bridge-gemini-replies>" : `<div class="conv-stream">${turnsHtml}</div>`;
    const queueSlot = existingShell.querySelector(".conv-queue-slot");
    if (queueSlot) queueSlot.innerHTML = ovQueueHtml;
    const qgSlot = existingShell.querySelector("#cl-ov-qguard") as HTMLElement | null;
    if (qgSlot) qgSlot.innerHTML = ovQguardHtml;
    const gSlot = existingShell.querySelector("#cl-ov-goal-dock") as HTMLElement | null;
    if (gSlot && !(document.activeElement && gSlot.contains(document.activeElement))) {
      gSlot.innerHTML = ovGoalDockHtml;
    }
    $("btn-cl-ov-goal")?.classList.toggle("active", ovGoalOn);
    const cxModelEl = $("sel-ov-codex-model") as HTMLSelectElement | null;
    if (cxModelEl && document.activeElement !== cxModelEl) {
      cxModelEl.innerHTML = renderModelOptionsHtml(getCodexModels(snap, snap.settings.model), snap.settings.model || "", "Codex: 默认", esc);
      cxModelEl.value = snap.settings.model || "";
    }
    const cxEffEl = $("sel-ov-codex-effort") as HTMLSelectElement | null;
    if (cxEffEl && document.activeElement !== cxEffEl) {
      const effs = getCodexEfforts(snap, snap.settings.model, snap.settings.reasoningEffort);
      cxEffEl.innerHTML = renderEffortOptionsHtml(effs, snap.settings.reasoningEffort || "high", esc);
      cxEffEl.value = snap.settings.reasoningEffort || "high";
    }
    const statusSlot = existingShell.querySelector(".conv-composer-status");
    if (statusSlot) statusSlot.innerHTML = composerStatusHtml;
    const actionSlot = existingShell.querySelector(".conv-composer-action");
    if (actionSlot) {
      actionSlot.innerHTML = isGeminiCtrl
        ? `<div class="row" style="gap:5px">
             ${geminiMentionButtonHtml}
             <button type="button" id="btn-cl-ov-gemini-send" data-gemini-send${geminiCanSend() ? "" : " disabled"} class="st-gemini-btn primary">发送到 Gemini</button>
           </div>`
        : isRunning
        ? `<div class="row" style="gap:5px">
             <button id="btn-ov-composer-abort" type="button" class="btn btn-xs btn-destructive">停止</button>
             <button id="btn-ov-composer-send" type="button" class="btn btn-xs btn-primary" title="加入待发队列（本轮完成后自动发）">排队 ↵</button>
           </div>`
        : `<button id="btn-ov-composer-send" type="button" class="btn btn-xs btn-primary"${overseerSending ? " disabled" : ""}>${overseerSending ? "发送中…" : "发给主控 ↵"}</button>`;
    }
  } else {
    host.innerHTML = `
      <div class="wo-chat-shell" data-ov-thread="${esc(thread.id)}" data-ov-ctrl="${esc(activeCtrl)}">
        <div class="wo-anchor-header">${headerHtml}</div>
        ${isGeminiCtrl ? geminiWorkspaceStart : ""}
        <div class="turn-stage-split">
          <div class="wo-chat-scroll">
            <div class="wo-chat-inner">${isGeminiCtrl ? "<bridge-gemini-replies></bridge-gemini-replies>" : `<div class="conv-stream">${turnsHtml}</div>`}</div>
          </div>
          ${isGeminiCtrl ? "" : '<aside class="turn-rail" id="cl-ov-turn-rail"></aside>'}
        </div>
        <div class="wo-composer">
          <div class="conv-composer-box">
            <div id="cl-ov-qguard" class="qguard-slot">${ovQguardHtml}</div>
            <div id="cl-ov-handoff" class="hoff-slot"></div>
            <div id="cl-ov-advisor" class="tadv-slot"></div>
            <div class="conv-queue-slot">${ovQueueHtml}</div>
            <div id="cl-ov-goal-dock">${isGeminiCtrl ? "" : ovGoalDockHtml}</div>
            ${isGeminiCtrl ? "" : "<bridge-project-relay></bridge-project-relay>"}
            <textarea id="ov-reply-input" ${isGeminiCtrl ? "data-gemini-draft" : ""} class="conv-composer-input" rows="2" placeholder="${
              isGeminiCtrl
                ? "告诉 Gemini 你想达成什么…"
                : "继续向 Antigravity 主控下达指令（思考中回车自动排队，Ctrl+Enter 立即打断并引导）…"
            }">${esc(isGeminiCtrl ? "" : overseerDraftByThread.get(thread.id) || "")}</textarea>
            <div class="conv-composer-bar">
              <div class="row" style="gap:6px; min-width:0; flex:1; flex-wrap:wrap" ${isGeminiCtrl ? "hidden" : ""}>
                <select id="sel-ov-reply-mode" class="select select-compact conv-sandbox-select" title="本轮主控模式">
                  <option value="auto"${thread.mode === "auto" ? " selected" : ""}>auto</option>
                  <option value="accept-edits"${thread.mode === "accept-edits" ? " selected" : ""}>accept-edits</option>
                  <option value="plan"${thread.mode === "plan" ? " selected" : ""}>plan</option>
                </select>
                <select id="sel-ov-reply-family" data-agy-tiers="sel-ov-reply-model" class="select select-compact conv-sandbox-select" style="max-width:140px" title="本轮主控模型家族"></select>
                <select id="sel-ov-reply-model" class="select select-compact conv-sandbox-select" style="max-width:88px" title="本轮主控推理强度 / 档位"></select>
                <select id="sel-ov-codex-model" class="select select-compact conv-sandbox-select" style="max-width:145px" title="Codex 被控端模型（主控派发时生效）">
                  ${renderModelOptionsHtml(getCodexModels(snap, snap.settings.model), snap.settings.model || "", "Codex: 默认", esc)}
                </select>
                <select id="sel-ov-codex-effort" class="select select-compact conv-sandbox-select" title="Codex 被控端推理强度（主控派发时生效）">
                  ${renderEffortOptionsHtml(getCodexEfforts(snap, snap.settings.model, snap.settings.reasoningEffort), snap.settings.reasoningEffort || "high", esc)}
                </select>
                <button id="btn-cl-ov-goal" type="button" class="st-goal-toggle${ovGoalOn ? " active" : ""}" title="开关 Goal 模式：启用时主控会汇总你说的话并以 /goal 发给 Codex">${GOAL_ICON_SVG}<span>Goal</span></button>
                <button id="btn-cl-ov-btw" type="button" class="st-btw-btn" title="打开 /btw 临时侧栏速问（也可直接在输入框打 /btw 问题）">/btw</button>
                <button id="btn-cl-ov-switch" type="button" class="st-btw-btn accent" title="从当前对话分出新对话（可仅建新主控、接续本机对话，或同时提 Codex 工单）">↗ 分出新对话</button>
                <button id="btn-cl-ov-adv" type="button" class="st-adv-toggle" aria-expanded="false" title="点击调出或收起当前对话轮次与分话建议"><span>${thread.turns.length > 0 ? `${thread.turns.length}轮` : "状态"}</span></button>
                <div class="conv-composer-status truncate">${composerStatusHtml}</div>
              </div>
              <div class="conv-composer-action">
                ${
                  isGeminiCtrl
                    ? `<div class="row" style="gap:5px">
                         ${geminiMentionButtonHtml}
                         <button type="button" id="btn-cl-ov-gemini-send" data-gemini-send${geminiCanSend() ? "" : " disabled"} class="st-gemini-btn primary">发送到 Gemini</button>
                       </div>`
                    : isRunning
                    ? `<div class="row" style="gap:5px">
                         <button id="btn-ov-composer-abort" type="button" class="btn btn-xs btn-destructive">停止</button>
                         <button id="btn-ov-composer-send" type="button" class="btn btn-xs btn-primary" title="加入待发队列（本轮完成后自动发）">排队 ↵</button>
                       </div>`
                    : `<button id="btn-ov-composer-send" type="button" class="btn btn-xs btn-primary"${overseerSending ? " disabled" : ""}>${overseerSending ? "发送中…" : "发给主控 ↵"}</button>`
                }
              </div>
            </div>
          </div>
        </div>
        ${isGeminiCtrl ? geminiWorkspaceEnd : ""}
      </div>
    `;
    headerEl = host.querySelector(".wo-anchor-header") as HTMLElement;
    scrollEl = host.querySelector(".wo-chat-scroll") as HTMLElement;
    const replyEl = $("ov-reply-input") as HTMLTextAreaElement | null;
    if (replyEl) {
      const autoResize = () => {
        replyEl.style.height = "auto";
        replyEl.style.height = `${Math.min(130, Math.max(44, replyEl.scrollHeight))}px`;
      };
      autoResize();
      bindGoalPlanner($("btn-cl-ov-goal"), replyEl, classicPlannerHost, () => ({
        target: "overseer", cwd: thread.cwd, overseer_thread_id: thread.id,
        model: $<HTMLSelectElement>("sel-ov-reply-model")?.value.trim() || thread.model || undefined,
      }));
      attachSlashMenu(replyEl, () => {
        const latest = currentSnapshot || snap;
        const cur = latest.overseerThreads?.find((t) => t.id === thread.id) || thread;
        const diag = diagnoseQuota(latest, cur.model || getSavedOverseerModel(latest));
        const goalOnNow = isGoalEnabled(goalKeyForOverseer(cur.id));
        const cmds: SlashCommandItem[] = [
          {
            id: "btw",
            command: "/btw",
            title: "临时侧栏速问",
            desc: "在右侧只读临时支线速答（不写入当前主对话历史）",
            badge: "输入问题回车",
            keywords: ["顺便", "侧栏", "side"],
            onSelect: (ta) => fillSlashCommandText(ta, "/btw "),
          },
          {
            id: "goal",
            command: "/goal",
            title: "设定 Goal 目标模式",
            desc: "汇总零散意图并以 /goal 派发 Codex（原生 thread/goal/set）",
            badge: "输入目标回车",
            keywords: ["目标", "objective"],
            onSelect: (ta) => {
              if (!goalOnNow) saveGoal(goalKeyForOverseer(cur.id), { goal: "", criteria: [] });
              fillSlashCommandText(ta, "/goal ");
              rerenderActiveFrontend();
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
            keywords: ["关闭目标"],
            onSelect: (ta) => {
              clearGoal(goalKeyForOverseer(cur.id));
              fillSlashCommandText(ta, "");
              showToast("Goal 模式已关闭");
              rerenderActiveFrontend();
            },
          });
        }
        if (cur.status === "running") {
          cmds.push({
            id: "steer",
            command: "/steer",
            title: "中途引导当前轮",
            desc: "立即中断当前思考并切入新方向（等价于 Ctrl+Enter）",
            badge: "输入引导回车",
            keywords: ["引导", "打断"],
            onSelect: (ta) => fillSlashCommandText(ta, "/steer "),
          });
        }
        cmds.push({
          id: "sol",
          command: "/sol",
          title: "指定本单用 GPT-6.2-Sol",
          desc: "插入提示让主控按单使用轻量模型 GPT-6.2-Sol，不改全局默认",
          badge: "仅本单",
          keywords: ["省额", "模型"],
          onSelect: (ta) => fillSlashCommandText(ta, "这个任务用 gpt-6.2-sol（medium 推理）派给 Codex 就行："),
        });
        if (diag.fallbackOvModel) {
          const fb = diag.fallbackOvModel;
          const isToClaude = diag.altOvBucket === "claude_gpt";
          cmds.push({
            id: isToClaude ? "claude" : "gemini",
            command: isToClaude ? "/claude" : "/gemini",
            title: `切主控到 ${fb.label}`,
            desc: `切换到独立额度池（${isToClaude ? "Claude / GPT" : "Gemini"}），保留当前上下文`,
            badge: diag.altOv.minPercent !== null ? `剩 ${diag.altOv.minPercent}%` : "独立池",
            keywords: ["备用", "额度"],
            onSelect: (ta) => {
              cacheLocalOverseerPrefs(fb.id, undefined);
              const f = $("sel-ov-reply-family") as HTMLSelectElement | null;
              const t = $("sel-ov-reply-model") as HTMLSelectElement | null;
              if (f && t) syncOverseerFamilySelects(latest, f, t, fb.id, "主控默认");
              void callServer<Snapshot>("app_update_settings", {
                session_id: activeSessionId,
                scope,
                selected_job_id: selectedJobId || undefined,
                overseerModel: fb.id,
              }).then((next) => applySnapshot(next, true)).catch(() => {});
              fillSlashCommandText(ta, "");
              showToast(`主控已切至 ${fb.label}`);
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
            keywords: ["切换对话", "新工单", "换对话"],
            onSelect: (ta) => {
              fillSlashCommandText(ta, "");
              openClassicHandoffCard({
                slotEl: host.querySelector("#cl-ov-handoff"),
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
            desc: "另起一条干净的主控对话",
            badge: "立即切换",
            keywords: ["新建", "新对话"],
            onSelect: (ta) => {
              fillSlashCommandText(ta, "");
              overseerDraftMode = true;
              renderedOverseerKey = null;
              rerenderActiveFrontend();
            },
          },
          {
            id: "quota",
            command: "/quota",
            title: "查看实时额度与 Token",
            desc: "展开顶部额度与用量面板",
            badge: "立即打开",
            keywords: ["额度", "token"],
            onSelect: (ta) => {
              fillSlashCommandText(ta, "");
              $("token-drawer").classList.remove("hidden");
              renderTokenDrawer(latest.usageSummary);
            },
          }
        );
        return cmds;
      });
      replyEl.addEventListener("input", () => {
        if (!isGeminiCtrl) overseerDraftByThread.set(thread.id, replyEl.value);
        autoResize();
        window.clearTimeout(classicAdvisorTimer);
        classicAdvisorTimer = window.setTimeout(() => {
          const latest = currentSnapshot || snap;
          const cur = latest.overseerThreads?.find((t) => t.id === thread.id) || thread;
          const lt = cur.turns[cur.turns.length - 1];
          updateClassicAdvisor({
            slotEl: host.querySelector("#cl-ov-advisor"),
            role: "overseer",
            snap: latest,
            currentId: cur.id,
            currentTitle: cur.title,
            currentCwd: cur.cwd,
            currentCorpusText: [cur.title, ...cur.turns.slice(0, 2).map((t) => t.prompt), ...cur.turns.slice(-2).map((t) => t.prompt)].join("\n"),
            turnCount: cur.turns.length,
            totalTokens: cur.tokenUsage?.totalTokens,
            lastAssistantResponse: cur.status !== "running" && lt?.status === "completed" ? lt.response : null,
            draftText: replyEl.value,
          });
        }, 280);
      });
      replyEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          if (e.ctrlKey || e.metaKey) {
            void sendOverseerMessage(thread.id, undefined, true);
          } else {
            void sendOverseerMessage(thread.id);
          }
        }
      });
    }
    const repOvFam = $("sel-ov-reply-family") as HTMLSelectElement | null;
    const repOvTier = $("sel-ov-reply-model") as HTMLSelectElement | null;
    if (repOvFam && repOvTier) {
      syncOverseerFamilySelects(snap, repOvFam, repOvTier, thread.model || getSavedOverseerModel(snap), "主控默认");
      repOvFam.addEventListener("change", () => {
        const id = handleOverseerFamilyChange(currentSnapshot || snap, repOvFam, repOvTier);
        cacheLocalOverseerPrefs(id, undefined);
      });
      repOvTier.addEventListener("change", () => {
        cacheLocalOverseerPrefs(repOvTier.value, undefined);
      });
    }
    const saveCodexInline = async (patch: { model?: string; reasoningEffort?: string }) => {
      try {
        const next = await callServer<Snapshot>("app_update_settings", {
          session_id: activeSessionId,
          scope,
          selected_job_id: selectedJobId || undefined,
          ...patch,
        });
        applySnapshot(next, true);
        showToast("已更新 Codex 被控端配置");
      } catch (err) {
        showToast(`更新 Codex 配置失败: ${String(err)}`, true);
      }
    };
    $("sel-ov-codex-model")?.addEventListener("change", (e) => {
      const m = (e.target as HTMLSelectElement).value;
      const curSnap = currentSnapshot || snap;
      const effEl = $("sel-ov-codex-effort") as HTMLSelectElement | null;
      const effList = getCodexEfforts(curSnap, m, effEl?.value || curSnap.settings.reasoningEffort);
      const nextEff = effEl && effList.includes(effEl.value) ? effEl.value : effList.includes("high") ? "high" : effList[0] || "high";
      if (effEl) effEl.innerHTML = renderEffortOptionsHtml(effList, nextEff, esc);
      void saveCodexInline({ model: m, reasoningEffort: nextEff });
    });
    $("sel-ov-codex-effort")?.addEventListener("change", (e) => {
      void saveCodexInline({ reasoningEffort: (e.target as HTMLSelectElement).value });
    });
    $("btn-cl-ov-goal")?.addEventListener("click", () => {
      const nowOn = toggleGoalEnabled(gKey);
      showToast(nowOn ? "Goal 模式已开启（发消息时将汇总并以 /goal 派发给 Codex）" : "Goal 模式已关闭");
      rerenderActiveFrontend();
    });
    $("btn-cl-ov-btw")?.addEventListener("click", () => {
      const cur = currentSnapshot?.overseerThreads?.find((t) => t.id === thread.id) || thread;
      getBtwDrawer().toggle({
        key: `OV:${cur.id}`,
        target: "overseer",
        title: `${cur.id} · ${cur.title}`,
        overseerThreadId: cur.id,
        cwd: cur.cwd,
      });
    });
    $("btn-cl-ov-switch")?.addEventListener("click", () => {
      const latest = currentSnapshot || snap;
      const cur = latest.overseerThreads?.find((t) => t.id === thread.id) || thread;
      const hSlot = host.querySelector("#cl-ov-handoff") as HTMLElement | null;
      if (activeClassicHandoffDraft?.sourceKey === `OV:${cur.id}`) {
        activeClassicHandoffDraft = null;
        if (hSlot) hSlot.innerHTML = "";
        return;
      }
      const curText = (($("ov-reply-input") as HTMLTextAreaElement | null)?.value || "").trim();
      openClassicHandoffCard({
        slotEl: hSlot,
        sourceKey: `OV:${cur.id}`,
        sourceLabel: `${cur.id} · ${cur.title}`,
        cwd: cur.cwd,
        title: curText ? curText.split(/\r?\n/)[0].slice(0, 72) : "",
        prompt: curText,
        snap: latest,
      });
    });
    $("btn-cl-ov-adv")?.addEventListener("click", () => {
      const latest = currentSnapshot || snap;
      const cur = latest.overseerThreads?.find((t) => t.id === thread.id) || thread;
      const advSlot = host.querySelector("#cl-ov-advisor") as HTMLElement | null;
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
      updateClassicAdvisor({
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
        draftText: ($("ov-reply-input") as HTMLTextAreaElement | null)?.value ?? overseerDraftByThread.get(cur.id) ?? "",
      });
    });
  }

  renderedOverseerKey = nextKey;
  if (existingShell) {
    scrollEl.scrollTop = wasNearBottom && isRunning ? scrollEl.scrollHeight : prevScrollTop;
  }
  const ovOutlineItems: TurnOutlineItem[] = thread.turns.map((turn, idx) => ({
    index: idx,
    roundLabel: `#${idx + 1}`,
    prompt: turn.prompt,
    status: turn.status,
    meta: turn.tokenUsage ? fmtTokens(turn.tokenUsage.totalTokens) : fmtRelTime(turn.startedAt),
  }));
  mountOrUpdateTurnRail(host.querySelector("#cl-ov-turn-rail"), scrollEl, ovOutlineItems, esc);
  bindClassicHandoffLinks(host);
  renderAndBindClassicHandoff(host.querySelector("#cl-ov-handoff"), `OV:${thread.id}`, snap);
  updateClassicAdvisor({
    slotEl: host.querySelector("#cl-ov-advisor"),
    role: "overseer",
    snap,
    currentId: thread.id,
    currentTitle: thread.title,
    currentCwd: thread.cwd,
    currentCorpusText: [thread.title, ...thread.turns.slice(0, 2).map((t) => t.prompt), ...thread.turns.slice(-2).map((t) => t.prompt)].join("\n"),
    turnCount: thread.turns.length,
    totalTokens: thread.tokenUsage?.totalTokens,
    lastAssistantResponse: !isRunning && lastTurn?.status === "completed" ? lastTurn.response : null,
    draftText: ($("ov-reply-input") as HTMLTextAreaElement | null)?.value ?? overseerDraftByThread.get(thread.id) ?? "",
  });

  const doAbort = async () => {
    try {
      const next = await callServer<Snapshot>("app_overseer_abort", {
        session_id: activeSessionId,
        scope,
        selected_job_id: selectedJobId || undefined,
        thread_id: thread.id,
      });
      renderedOverseerKey = null;
      applySnapshot(next);
      showToast("已中断主控执行");
    } catch (err) {
      showToast(`中断失败: ${String(err)}`, true);
    }
  };

  headerEl.querySelectorAll<HTMLElement>("[data-ov-jump-wo]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.ovJumpWo;
      if (id) jumpToWorkOrder(id);
    });
  });

  $("btn-ov-review-linked")?.addEventListener("click", () => {
    const ids = reviewingOrders.map((o) => o.id).join("、");
    void sendOverseerMessage(thread.id, `关联的 Codex 工单（${ids}）已执行完成，请你作为主控独立核查它们的 git diff、风险质疑与测试输出，并向我汇报验收结论。`);
  });

  $("btn-ov-header-new")?.addEventListener("click", () => {
    overseerDraftMode = true;
    renderedOverseerKey = null;
    if (currentSnapshot) renderOverseer(currentSnapshot, false);
  });

  $("btn-ov-split")?.addEventListener("click", () => {
    const inp = $("ov-reply-input") as HTMLTextAreaElement | null;
    const curDraft = (inp?.value || "").trim();
    openClassicHandoffCard({
      slotEl: $("cl-ov-handoff"),
      sourceKey: `OV:${thread.id}`,
      sourceLabel: `${thread.id} · ${thread.title}`,
      cwd: thread.cwd,
      title: curDraft ? curDraft.split(/\r?\n/)[0].slice(0, 72) : "",
      prompt: curDraft,
      splitMode: "overseer-only",
      snap: currentSnapshot || snap,
    });
  });

  $("btn-ov-delete")?.addEventListener("click", () => {
    openDeleteOverseerModal({
      thread,
      snap: currentSnapshot || snap,
      scope,
      activeSessionId,
      selectedJobId,
      esc,
      callServer,
      showToast,
      onDeleted: (next) => {
        if (selectedOverseerId === thread.id) selectedOverseerId = null;
        if (selectedOrderId && !(next.workOrders || []).some((o) => o.id === selectedOrderId)) {
          selectedOrderId = null;
          renderedOrderKey = null;
        }
        renderedOverseerKey = null;
        applySnapshot(next);
      },
    });
  });

  scrollEl.querySelectorAll<HTMLButtonElement>("[data-ov-abort]").forEach((btn) => {
    btn.addEventListener("click", () => void doAbort());
  });
  host.querySelectorAll<HTMLButtonElement>("[data-cl-switch-ctrl]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.clSwitchCtrl as ActiveController;
      if (next && next !== activeCtrl) void switchActiveController(next);
    });
  });
  $("btn-cl-ov-gemini-send")?.addEventListener("click", () => {
      const input = $("ov-reply-input") as HTMLTextAreaElement | null;
      const project = selectedProject(currentSnapshot);
      void sendGeminiWeb(input?.value || "", project);
    });
  $("btn-ov-composer-abort")?.addEventListener("click", () => void doAbort());
  $("btn-ov-composer-send")?.addEventListener("click", () => void sendOverseerMessage(thread.id));
  bindClassicQueueTray(host, qKey, "ov-reply-input", overseerDraftByThread, thread.id);
  const clOvGoalInp = $("cl-ov-goal-input") as HTMLInputElement | null;
  clOvGoalInp?.addEventListener("input", () => saveGoal(gKey, { goal: clOvGoalInp.value }));
  host.querySelector("[data-cl-ov-goal-off]")?.addEventListener("click", () => {
    clearGoal(gKey);
    rerenderActiveFrontend();
  });
  const clOvQg = host.querySelector("#cl-ov-qguard") as HTMLElement | null;
  if (clOvQg) {
    clOvQg.querySelectorAll<HTMLElement>("[data-q-action]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const action = btn.dataset.qAction;
        const curThread = currentSnapshot?.overseerThreads?.find((t) => t.id === thread.id) || thread;
        const retryPrompt = curThread.turns[curThread.turns.length - 1]?.prompt;
        if (action === "switch-ov-fallback") {
          const nextModel = btn.dataset.qModel || "";
          if (!nextModel) return;
          cancelResetRetry(qKey);
          cacheLocalOverseerPrefs(nextModel, undefined);
          const repOvFam = $("sel-ov-reply-family") as HTMLSelectElement | null;
          const repOvTier = $("sel-ov-reply-model") as HTMLSelectElement | null;
          if (repOvFam && repOvTier) {
            syncOverseerFamilySelects(currentSnapshot || snap, repOvFam, repOvTier, nextModel, "主控默认");
          }
          try {
            const next = await callServer<Snapshot>("app_update_settings", {
              session_id: activeSessionId,
              scope,
              selected_job_id: selectedJobId || undefined,
              overseerModel: nextModel,
            });
            applySnapshot(next, true);
          } catch {
            // Non-fatal if older backend lacks overseerModel
          }
          showToast(`主控已切换至备用模型 ${nextModel}`);
          if (btn.dataset.qRetry === "1" && retryPrompt) {
            void sendOverseerMessage(thread.id, retryPrompt);
          } else {
            rerenderActiveFrontend();
          }
        } else if (action === "retry-now") {
          cancelResetRetry(qKey);
          if (retryPrompt) void sendOverseerMessage(thread.id, retryPrompt);
        } else if (action === "schedule-retry") {
          const resetAt = btn.dataset.qReset || "";
          if (resetAt && retryPrompt) {
            scheduleResetRetry(qKey, resetAt, curThread.title, () => {
              void sendOverseerMessage(thread.id, retryPrompt);
            });
            showToast("已定时：额度重置后自动重发上一条");
            rerenderActiveFrontend();
          }
        } else if (action === "cancel-schedule") {
          cancelResetRetry(qKey);
          showToast("已取消自动重试");
          rerenderActiveFrontend();
        } else if (action === "ov-direct-no-codex") {
          const note = "Codex 额度已耗尽，请接下来由你（主控）直接读写文件、执行验证并汇报，不要再派发 Codex。";
          overseerDraftByThread.set(thread.id, note);
          const inp = $("ov-reply-input") as HTMLTextAreaElement | null;
          if (inp) {
            inp.value = note;
            inp.focus();
          }
        } else if (action === "dismiss-warn") {
          if (btn.dataset.qDismiss) dismissQuotaWarning(btn.dataset.qDismiss);
          rerenderActiveFrontend();
        }
      });
    });
  }
}

async function sendOverseerMessage(threadId: string | null, overridePrompt?: string, forceSteer = false): Promise<void> {
  if (overseerSending) return;
  const isNew = !threadId;
  const inputEl = (isNew ? $("ov-new-prompt") : $("ov-reply-input")) as HTMLTextAreaElement | null;
  const rawPrompt = (overridePrompt ?? inputEl?.value ?? overseerDraftByThread.get(threadId || "__new__") ?? "").trim();
  if (currentSnapshot?.settings.activeController === "gemini") {
    const project = selectedProject(currentSnapshot);
    await sendGeminiWeb(rawPrompt, project);
    return;
  }
  if (!rawPrompt) {
    showToast("请先输入要发给 Antigravity 主控的指令", true);
    inputEl?.focus();
    return;
  }
  const switchIntent = overridePrompt === undefined && threadId ? extractSwitchIntent(rawPrompt) : null;
  if (switchIntent && threadId) {
    overseerDraftByThread.set(threadId, "");
    if (inputEl) {
      inputEl.value = "";
      inputEl.style.height = "44px";
    }
    const th = currentSnapshot?.overseerThreads?.find((t) => t.id === threadId);
    openClassicHandoffCard({
      slotEl: $("cl-ov-handoff"),
      sourceKey: `OV:${threadId}`,
      sourceLabel: th ? `${th.id} · ${th.title}` : threadId,
      cwd: th?.cwd || "",
      title: switchIntent.title,
      prompt: switchIntent.prompt,
      snap: currentSnapshot!,
    });
    return;
  }
  const btwQuestion = overridePrompt === undefined && threadId ? extractSlashBtw(rawPrompt) : null;
  if (btwQuestion && threadId) {
    overseerDraftByThread.set(threadId, "");
    if (inputEl) {
      inputEl.value = "";
      inputEl.style.height = "44px";
    }
    const th = currentSnapshot?.overseerThreads?.find((t) => t.id === threadId);
    getBtwDrawer().open(
      {
        key: `OV:${threadId}`,
        target: "overseer",
        title: th ? `${th.id} · ${th.title}` : threadId,
        overseerThreadId: threadId,
        cwd: th?.cwd,
      },
      btwQuestion,
      true
    );
    return;
  }
  const steerText = overridePrompt === undefined ? extractSlashSteer(rawPrompt) : null;
  const effectiveRaw = steerText || rawPrompt;
  const shouldForceSteer = forceSteer || Boolean(steerText);
  const slashGoal = extractSlashGoal(effectiveRaw);
  const cleanPrompt = slashGoal ? slashGoal.prompt : effectiveRaw;
  let prompt = cleanPrompt;
  const existingThread = threadId ? currentSnapshot?.overseerThreads?.find((t) => t.id === threadId) : undefined;
  const newGoalObj =
    slashGoal
      ? { goal: slashGoal.goalText, criteria: [] as string[] }
      : classicNewOvGoalOn
        ? { goal: classicNewOvGoalText.trim(), criteria: [] as string[] }
        : null;
  if (threadId) {
    const gKey = goalKeyForOverseer(threadId);
    if (slashGoal) saveGoal(gKey, { goal: slashGoal.goalText, criteria: [] });
    const activeGoal = isGoalEnabled(gKey) ? getGoal(gKey) : null;
    if (activeGoal && existingThread?.status !== "running") {
      prompt = wrapPromptWithGoal(cleanPrompt, activeGoal, "overseer");
    }
  } else if (newGoalObj) {
    prompt = wrapPromptWithGoal(cleanPrompt, newGoalObj, "overseer");
  }

  let cwd: string | undefined;
  let proxyUrl: string | undefined;
  let mode: OverseerMode = "auto";
  let model = "";
  let resumeConversationId: string | undefined;
  let resumeConversationTitle: string | undefined;
  if (isNew) {
    cwd = ($("inp-ov-cwd") as HTMLInputElement | null)?.value.trim();
    if (!cwd) {
      showToast("请先指定项目工作目录", true);
      ($("inp-ov-cwd") as HTMLInputElement | null)?.focus();
      return;
    }
    mode = (($("sel-ov-mode") as HTMLSelectElement | null)?.value as OverseerMode) || "auto";
    model = ($("sel-ov-new-model") as HTMLSelectElement | null)?.value.trim() || "";
    cacheLocalOverseerPrefs(model, undefined);
    const proxyInput = $("inp-ov-proxy") as HTMLInputElement | null;
    if (proxyInput) proxyUrl = proxyInput.value.trim();
    const resumeIdVal = (($("inp-ov-resume-id") as HTMLInputElement | null)?.value || classicResumeAgyConv?.id || "").trim();
    if (resumeIdVal) {
      resumeConversationId = resumeIdVal;
      if (classicResumeAgyConv?.id === resumeIdVal && classicResumeAgyConv.title && classicResumeAgyConv.title !== resumeIdVal.slice(0, 8)) {
        resumeConversationTitle = classicResumeAgyConv.title;
      } else {
        const hitLocal = (currentSnapshot?.agyConversations || []).find((c) => c.id === resumeIdVal);
        if (hitLocal?.title) resumeConversationTitle = hitLocal.title;
      }
    }
  } else {
    mode = (($("sel-ov-reply-mode") as HTMLSelectElement | null)?.value as OverseerMode) || "auto";
    model = ($("sel-ov-reply-model") as HTMLSelectElement | null)?.value.trim() || "";
    cacheLocalOverseerPrefs(model, undefined);
  }
  if (threadId && existingThread?.status === "running") {
    const qKey = queueKeyForOverseer(threadId);
    overseerDraftByThread.set(threadId, "");
    if (inputEl && !overridePrompt) {
      inputEl.value = "";
      inputEl.style.height = "44px";
    }
    if (shouldForceSteer) {
      await steerQueueTarget(qKey, { draft: { prompt, mode, model: model || existingThread.model || undefined } });
      return;
    }
    enqueueMessage(qKey, { prompt, mode, model: model || existingThread.model || undefined });
    showToast(`已加入待发队列（第 ${getQueue(qKey).length} 条），本轮结束后自动发送`);
    if (currentSnapshot) {
      renderedOverseerKey = null;
      renderOverseer(currentSnapshot, false);
    }
    return;
  }

  overseerSending = true;
  const btn = (isNew ? $("btn-ov-start") : $("btn-ov-composer-send")) as HTMLButtonElement | null;
  if (btn) {
    btn.disabled = true;
    btn.textContent = "发送中…";
  }
  try {
    const next = await callServer<Snapshot>("app_overseer_send", {
      session_id: activeSessionId,
      scope,
      selected_job_id: selectedJobId || undefined,
      ...(threadId ? { thread_id: threadId } : { cwd }),
      ...(resumeConversationId ? { conversation_id: resumeConversationId } : {}),
      ...(resumeConversationTitle ? { title: resumeConversationTitle } : {}),
      ...(proxyUrl !== undefined ? { proxy_url: proxyUrl } : {}),
      ...(model || existingThread?.model ? { model } : {}),
      prompt,
      mode,
    });
    overseerDraftByThread.set(threadId || "__new__", "");
    if (inputEl && !overridePrompt) {
      inputEl.value = "";
      inputEl.style.height = "44px";
    }
    overseerDraftMode = false;
    classicResumeAgyConv = null;
    renderedOverseerKey = null;
    if (isNew && next.overseerThreads?.[0]) {
      selectedOverseerId = next.overseerThreads[0].id;
      if (newGoalObj) {
        saveGoal(goalKeyForOverseer(selectedOverseerId), { goal: newGoalObj.goal, criteria: [] });
      }
      classicNewOvGoalOn = false;
      classicNewOvGoalText = "";
    }
    applySnapshot(next);
    const scrollEl = document.querySelector<HTMLElement>("#overseer-detail-container .wo-chat-scroll");
    if (scrollEl) scrollEl.scrollTop = scrollEl.scrollHeight;
    showToast("已下达给 Antigravity 主控，正在后台思考与编排…");
  } catch (err) {
    showToast(`调用主控失败: ${String(err)}`, true);
  } finally {
    overseerSending = false;
    if (currentSnapshot) {
      renderedOverseerKey = null;
      renderOverseer(currentSnapshot, false);
    }
  }
}

function renderWorkOrders(snap: Snapshot, preserveDetail = false): void {
  const orders = snap.workOrders || [];
  const listEl = $("orders-list");
  const detailEl = $("order-detail-container");

  // Keep checked set restricted to currently visible IDs
  const validIds = new Set(orders.map((o) => o.id));
  for (const id of [...checkedOrderIds]) {
    if (!validIds.has(id)) checkedOrderIds.delete(id);
  }

  $("wo-selection-info").textContent = checkedOrderIds.size
    ? `已勾选 ${checkedOrderIds.size} / ${orders.length} 份工单`
    : `共 ${orders.length} 份工单 · 勾选可自选导出 Markdown`;
  $("btn-wo-select-all").textContent =
    orders.length && checkedOrderIds.size === orders.length ? "取消全选" : "全选";

  if (!orders.length) {
    listEl.innerHTML = `<div class="empty-state">暂无工单记录。<br/>派活后将自动生成结构化工单；写任务默认先出草稿工单等你自选确认。</div>`;
    detailEl.innerHTML = "";
    return;
  }

  if (!selectedOrderId || !orders.some((o) => o.id === selectedOrderId)) {
    selectedOrderId = orders.find((o) => o.status === "draft")?.id || orders[0].id;
  }

  const jobsById = new Map((snap.jobs || []).map((j) => [j.jobId, j]));
  syncFolderGroupsFromDom(listEl, "orders");
  const prevOrderListScroll = listEl.scrollTop;
  const woGroups = groupByFolder(
    orders,
    (wo) => wo.cwd,
    (wo) => wo.updatedAt
  );
  listEl.innerHTML = woGroups
    .map((grp, grpIdx) => {
      const hasSelected = grp.items.some((o) => o.id === selectedOrderId);
      const draftInGrp = grp.items.filter((o) => o.status === "draft").length;
      const isOpen = isFolderGroupOpen("orders", grp, grpIdx, hasSelected || draftInGrp > 0);
      const itemsHtml = grp.items
        .map((wo) => {
          const sel = wo.id === selectedOrderId ? " selected" : "";
          const checked = checkedOrderIds.has(wo.id) ? " checked" : "";
          const linked = wo.jobId ? jobsById.get(wo.jobId) : undefined;
          const tok = getPairedWorkOrderUsage(wo, linked);
          const dur =
            linked?.status === "running"
              ? fmtDurationMs(Date.now() - Date.parse(linked.startedAt))
              : linked?.finishedAt
                ? fmtDurationMs(Date.parse(linked.finishedAt) - Date.parse(linked.startedAt))
                : "";
          return `
            <div class="item-row${sel}" data-wo-id="${esc(wo.id)}">
              <div class="item-row-top">
                <label class="row grow" style="min-width:0; cursor:pointer; gap:6px">
                  <input type="checkbox" data-wo-check="${esc(wo.id)}"${checked} style="width:14px;height:14px;flex:0 0 auto;accent-color:var(--primary)" />
                  <span class="mono" style="font-size:11.5px; color:var(--muted-foreground); flex:0 0 auto">${esc(wo.id)}</span>
                  <span class="item-title" title="${esc(wo.title)}">${esc(wo.title)}</span>
                </label>
                <span class="badge ${woStatusBadge(wo.status)}" style="font-size:11px; padding:1px 7px">${esc(woStatusLabel(wo.status))}</span>
                ${renderSharedThreadSidebarBadgeHtml(snap, wo)}
              </div>
              <div class="item-meta">
                <span>${esc(wo.sandbox === "read-only" ? "只读" : wo.sandbox === "workspace-write" ? "可写" : "完全访问")}</span>
                ${wo.worktree ? `<span class="badge badge-sky" style="font-size:10.5px; padding:0 5px">worktree</span>` : ""}
                ${linked && linked.whipCount > 0 ? `<span class="mono">${linked.whipCount + 1} 轮</span>` : ""}
                ${tok ? `<span class="badge badge-mono wo-token-pill" title="${esc(fmtUsageTooltip(tok))}">${fmtTokens(tok.totalTokens)} tok</span>` : ""}
                ${dur ? `<span class="mono">${dur}</span>` : ""}
                <span class="grow"></span>
                <span>${fmtRelTime(wo.updatedAt)}</span>
              </div>
              ${wo.goal ? `<div class="wo-list-snippet" title="${esc(wo.goal)}">${esc(extractLeadSentence(wo.goal, 90))}</div>` : ""}
            </div>
          `;
        })
        .join("");
      return `
        <details class="folder-group" data-folder-key="${esc(grp.key)}"${isOpen ? " open" : ""}>
          <summary class="folder-group-head" title="${esc(grp.path)}">
            <span class="folder-caret">▸</span>
            ${FOLDER_ICON_SVG}
            <span class="folder-name truncate">${esc(grp.name)}</span>
            ${draftInGrp ? `<span class="badge badge-amber" style="font-size:10px; padding:0 5px; line-height:16px">${draftInGrp} 待审</span>` : ""}
            <span class="folder-count">${grp.items.length}</span>
          </summary>
          <div class="folder-group-body">${itemsHtml}</div>
        </details>
      `;
    })
    .join("");

  listEl.scrollTop = prevOrderListScroll;
  bindFolderGroupToggles(listEl, "orders");

  listEl.querySelectorAll<HTMLInputElement>("[data-wo-check]").forEach((cb) => {
    cb.addEventListener("click", (e) => e.stopPropagation());
    cb.addEventListener("change", () => {
      const id = cb.dataset.woCheck;
      if (!id) return;
      if (cb.checked) checkedOrderIds.add(id);
      else checkedOrderIds.delete(id);
      $("wo-selection-info").textContent = checkedOrderIds.size
        ? `已勾选 ${checkedOrderIds.size} / ${orders.length} 份工单`
        : `共 ${orders.length} 份工单 · 勾选可自选导出 Markdown`;
      $("btn-wo-select-all").textContent =
        orders.length && checkedOrderIds.size === orders.length ? "取消全选" : "全选";
    });
  });

  listEl.querySelectorAll<HTMLElement>("[data-wo-id]").forEach((el) => {
    el.addEventListener("click", () => {
      const nextId = el.dataset.woId || null;
      if (nextId !== selectedOrderId) {
        dirtyOrderId = null;
        renderedOrderKey = null;
        activeReviewSubtab = "summary";
      }
      selectedOrderId = nextId;
      const targetOrder = orders.find((o) => o.id === nextId);
      if (targetOrder?.jobId && targetOrder.jobId !== selectedJobId) {
        selectedJobId = targetOrder.jobId;
        void fetchSnapshot(true);
      }
      renderWorkOrders(snap, false);
    });
  });

  const active = orders.find((o) => o.id === selectedOrderId) || null;
  if (active?.jobId && active.jobId !== snap.selectedJob?.jobId && active.jobId !== selectedJobId) {
    selectedJobId = active.jobId;
    void fetchSnapshot(true);
  }
  renderWorkOrderDetail(active, snap, preserveDetail);
}

function buildWorkOrderTurns(wo: WorkOrder, linkedJob: JobDetail | null, fallbackTok?: TokenUsage): JobTurn[] {
  if (linkedJob?.turns && linkedJob.turns.length > 0) {
    return linkedJob.turns;
  }
  if (linkedJob) {
    const prompts = linkedJob.prompts || [];
    if (prompts.length > 0) {
      return prompts.map((p, idx) => {
        const isLast = idx === prompts.length - 1;
        return {
          round: p.whipCount ?? idx,
          prompt: p.text,
          startedAt: p.ts || linkedJob.startedAt,
          finishedAt: isLast ? linkedJob.finishedAt : undefined,
          status: isLast ? linkedJob.status : "completed",
          response: isLast ? linkedJob.lastResponse : undefined,
          critiqueExcerpt: isLast ? linkedJob.critiqueExcerpt : undefined,
          error: isLast ? linkedJob.error : undefined,
          eventCount: isLast ? linkedJob.eventCount || 0 : 0,
          tokenUsage: isLast ? linkedJob.tokenUsage || fallbackTok : undefined,
        };
      });
    }
    return [
      {
        round: 0,
        prompt: wo.prompt,
        startedAt: linkedJob.startedAt,
        finishedAt: linkedJob.finishedAt,
        status: linkedJob.status,
        response: linkedJob.lastResponse,
        critiqueExcerpt: linkedJob.critiqueExcerpt,
        error: linkedJob.error,
        eventCount: linkedJob.eventCount || 0,
        tokenUsage: linkedJob.tokenUsage || fallbackTok,
      },
    ];
  }
  return [
    {
      round: 0,
      prompt: wo.prompt,
      startedAt: wo.dispatchedAt || wo.createdAt,
      finishedAt: wo.closedAt,
      status: wo.status === "dispatched" || wo.status === "rework" ? "running" : "completed",
      eventCount: 0,
      tokenUsage: fallbackTok,
    },
  ];
}

function renderTurnResponseBodyHtml(turn: JobTurn, isLastTurn: boolean, linkedJob: JobDetail | null): string {
  const isTurnRunning = turn.status === "running";
  const hasCritique = Boolean(turn.critiqueExcerpt);
  const critiqueHighlights = turn.critiqueExcerpt ? extractCritiqueHighlights(turn.critiqueExcerpt) : [];
  const cleanReply = turn.response
    ? hasCritique
      ? stripCritiqueSection(turn.response)
      : turn.response
    : "";
  const splitReply = cleanReply ? splitMarkdownSections(cleanReply) : { lead: "", sections: [] };
  const hasMultiSections = splitReply.sections.length >= 2;
  const recentEvents = isTurnRunning && linkedJob?.events?.length ? linkedJob.events.slice(-3) : [];

  return `
    ${
      isLastTurn && linkedJob?.indeterminateMutation
        ? `<div class="alert alert-rose">
            <div class="alert-title">注意：引擎中断状态不明确</div>
            <div>app-server 在提交后意外断开，请先核查 git status / diff 再决定是否重试。</div>
           </div>`
        : ""
    }
    ${
      turn.error
        ? `<div class="alert alert-rose"><div class="alert-title">执行报错</div><div class="mono">${esc(turn.error)}</div></div>`
        : ""
    }
    ${
      isTurnRunning
        ? `<div class="conv-live-box">
            <div class="row-between" style="gap:8px">
              <div class="row" style="gap:8px; min-width:0">
                <span class="conv-think-dots" aria-hidden="true"><i></i><i></i><i></i></span>
                <span class="conv-shimmer-text truncate">${esc(linkedJob?.lastEventText || "Codex 正在思考与执行...")}</span>
              </div>
              <button type="button" class="btn btn-xs btn-destructive" data-abort-turn="1">中断本轮</button>
            </div>
            ${
              recentEvents.length
                ? `<div class="conv-live-events mono">
                    ${recentEvents
                      .map(
                        (ev) => `<div class="conv-live-ev truncate"><span class="badge badge-outline badge-mono" style="font-size:10px; padding:0 4px">${esc(ev.type)}</span> ${esc(ev.text)}</div>`
                      )
                      .join("")}
                   </div>`
                : ""
            }
          </div>`
        : ""
    }
    ${
      hasCritique && turn.critiqueExcerpt
        ? `<div class="critique-callout">
            <div class="critique-callout-head">
              <span>⚠ 风险质疑总结（共 ${critiqueHighlights.length} 点 · Review 必看）</span>
              <span class="badge badge-amber" style="font-size:11px">需独立核实</span>
            </div>
            ${
              critiqueHighlights.length
                ? `<ul class="critique-summary-list">${critiqueHighlights.map((h) => `<li><strong>${esc(h)}</strong></li>`).join("")}</ul>`
                : ""
            }
            <details class="spec-accordion" style="background:var(--background)">
              <summary><span>展开完整风险质疑原文</span><span>展开 ▾</span></summary>
              <div class="spec-accordion-body">${renderMarkdown(turn.critiqueExcerpt)}</div>
            </details>
          </div>`
        : ""
    }
    ${
      hasMultiSections
        ? `<div class="conv-sections-wrap">
            <div class="row-between" style="margin-bottom:6px">
              <span class="muted" style="font-size:11.5px; font-weight:600">结构化回复（${splitReply.sections.length} 个分节摘要）</span>
              <button type="button" class="btn btn-xs btn-ghost" data-toggle-turn-sections="${turn.round}">全部展开</button>
            </div>
            ${splitReply.lead ? `<div class="section-summary-banner" style="margin-bottom:8px"><div class="section-summary-title">总论摘要</div>${renderMarkdown(splitReply.lead)}</div>` : ""}
            <div class="section-card-list" data-turn-sections="${turn.round}">
              ${splitReply.sections
                .map(
                  (sec) => `
                  <details class="section-card">
                    <summary>
                      <div class="section-card-head">
                        <span class="section-card-title">${esc(sec.title)}</span>
                        <span class="section-card-caret">展开详情 ▾</span>
                      </div>
                      <div class="section-card-tldr">${esc(sec.tldr)}</div>
                    </summary>
                    <div class="section-card-body">${renderMarkdown(sec.body)}</div>
                  </details>`
                )
                .join("")}
            </div>
          </div>`
        : cleanReply
          ? `<div class="conv-reply-md${isTurnRunning ? " is-streaming" : ""}">${renderMarkdown(cleanReply)}</div>`
          : !isTurnRunning && !turn.error
            ? `<div class="muted">${linkedJob ? (hasCritique ? "(核心结论已呈现在上方风险质疑区)" : "(本轮无额外文本输出)") : "正在加载关联对话记录..."}</div>`
            : ""
    }
  `;
}

function renderWorkOrderDetail(wo: WorkOrder | null, snap: Snapshot, preserveDetail = false): void {
  const host = $("order-detail-container");
  if (wo?.changeRequest) {
    renderedOrderKey=null;
    renderChangeOrder(host,wo,snap,callServer,applySnapshot);
    return;
  }
  if (!wo) {
    renderedOrderKey = null;
    host.innerHTML = `<div class="empty-state">在左侧选择一份工单，或点右上角「+ 派活」发起新对话</div>`;
    return;
  }

  const linkedSummary = wo.jobId ? snap.jobs.find((j) => j.jobId === wo.jobId) : undefined;
  const linkedJob: JobDetail | null = wo.jobId && snap.selectedJob?.jobId === wo.jobId ? snap.selectedJob : null;
  const pairedTok = getPairedWorkOrderUsage(wo, linkedJob, linkedSummary);
  const jobMeta = linkedJob || linkedSummary;
  const threadId = jobMeta?.threadId || wo.resumeLocalThreadId;
  const externalLease = threadId
    ? (snap.activeThreadLeases || []).find((l) => l.threadId === threadId && (!jobMeta?.jobId || l.jobId !== jobMeta.jobId))
    : undefined;
  const nextKey = `${wo.id}:${wo.status}:${wo.updatedAt}:${activeReviewSubtab}:${linkedJob?.updatedAt || ""}:${linkedJob?.eventCount || 0}:${linkedJob?.whipCount || 0}:${linkedJob?.turns?.length || 0}:${linkedJob?.diffStat || ""}:${pairedTok?.totalTokens || 0}:${externalLease?.leaseId || ""}:${queueSignature(queueKeyForOrder(wo.id))}:${goalSignature(goalKeyForOrder(wo.id))}:${scheduledRetrySignature(queueKeyForOrder(wo.id))}:${handoffLinksSignature(`WO:${wo.id}`, wo.id, "codex")}:${sharedThreadSignature(snap, wo)}:${snap.quotaSummary?.updatedAt || ""}`;

  const draftEditing = wo.status === "draft" && Boolean(document.activeElement && host.contains(document.activeElement));
  if (preserveDetail && wo.status === "draft" && renderedOrderKey?.startsWith(`${wo.id}:draft:`) && (dirtyOrderId === wo.id || draftEditing)) {
    return;
  }

  if (wo.status === "draft") {
    renderedOrderKey = nextKey;
    const needsRaise = wo.sandbox !== "read-only" && snap.settings.sandbox === "read-only";
    const draftModel = wo.model || snap.settings.model || "";
    const draftModels = getCodexModels(snap, draftModel);
    const draftEffort = wo.reasoningEffort || snap.settings.reasoningEffort || "high";
    const draftEfforts = getCodexEfforts(snap, draftModel, draftEffort);
    host.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div class="row">
            <span class="badge badge-amber">待审草稿</span>
            <span class="card-title mono">${esc(wo.id)}</span>
          </div>
          <div class="row" style="gap:6px">
            <button id="btn-wo-cancel" class="btn btn-xs">取消工单</button>
            <button id="btn-wo-draft-delete" class="btn btn-xs btn-destructive" title="删除工单（可选择是否保留主控与被控会话）">删除</button>
          </div>
        </div>
        <div class="card-body">
          ${renderSharedThreadBannerHtml(snap, wo, esc)}
          <div class="alert alert-amber">
            <div class="alert-title">派发前自选确认</div>
            <div>你可以修改下面的任务内容、文件范围与权限选项，点「确认并派发给 Codex」后才会真正执行。</div>
          </div>
          <div>
            <label class="field-label" for="wo-edit-title">工单标题</label>
            <input id="wo-edit-title" class="input" value="${esc(wo.title)}" />
          </div>
          <div>
            <label class="field-label" for="wo-edit-goal">任务目标 (Goal)</label>
            <textarea id="wo-edit-goal" class="textarea" style="min-height:56px">${esc(wo.goal)}</textarea>
          </div>
          <div>
            <label class="field-label" for="wo-edit-scope">允许改动的文件/目录范围（每行一条）</label>
            <textarea id="wo-edit-scope" class="textarea mono" style="min-height:54px">${esc(wo.scopeFiles.join("\n"))}</textarea>
          </div>
          <div>
            <label class="field-label" for="wo-edit-constraints">硬约束 / 禁止触碰项（每行一条）</label>
            <textarea id="wo-edit-constraints" class="textarea" style="min-height:54px">${esc(wo.constraints.join("\n"))}</textarea>
          </div>
          <div>
            <label class="field-label" for="wo-edit-verify">验收命令 / 检查项（每行一条）</label>
            <textarea id="wo-edit-verify" class="textarea mono" style="min-height:48px">${esc(wo.verification.join("\n"))}</textarea>
          </div>
          <div>
            <label class="field-label" for="wo-edit-prompt">发给 Codex 的完整任务指令</label>
            <textarea id="wo-edit-prompt" class="textarea">${esc(wo.prompt)}</textarea>
          </div>
          <div class="row" style="flex-wrap:wrap; gap:10px">
            <div class="grow" style="min-width:160px">
              <label class="field-label" for="wo-edit-sandbox">本次执行沙箱</label>
              <select id="wo-edit-sandbox" class="select">
                <option value="read-only"${wo.sandbox === "read-only" ? " selected" : ""}>read-only (仅只读)</option>
                <option value="workspace-write"${wo.sandbox === "workspace-write" ? " selected" : ""}>workspace-write (工作区可写)</option>
                <option value="danger-full-access"${wo.sandbox === "danger-full-access" ? " selected" : ""}>danger-full-access (慎用)</option>
              </select>
            </div>
            <div class="grow" style="min-width:170px">
              <label class="field-label" for="wo-edit-model">本单 Codex 模型（仅本单）</label>
              <select id="wo-edit-model" class="select">
                ${renderModelOptionsHtml(draftModels, draftModel, "Codex 默认模型", esc)}
              </select>
            </div>
            <div style="min-width:110px">
              <label class="field-label" for="wo-edit-effort">推理强度</label>
              <select id="wo-edit-effort" class="select">
                ${renderEffortOptionsHtml(draftEfforts, draftEffort, esc)}
              </select>
            </div>
          </div>
          <label class="check-row"><input id="wo-edit-worktree" type="checkbox"${wo.worktree ? " checked" : ""} /> 启用独立 Git Worktree 隔离（可写任务推荐）</label>
          <label class="check-row"><input id="wo-edit-critique" type="checkbox"${wo.requireCritique ? " checked" : ""} /> 要求 Codex 附带《方案质疑与风险》小节</label>
          <label class="check-row"><input id="wo-edit-raise" type="checkbox"${needsRaise ? " checked" : ""} /> 若本次选择可写且沙箱上限为只读，自动放宽上限以放行</label>
          <div class="row-between" style="padding-top:4px">
            <button id="btn-wo-save-draft" class="btn btn-xs">保存草稿</button>
            <button id="btn-wo-approve" class="btn btn-primary">确认并派发给 Codex</button>
          </div>
        </div>
      </div>
    `;

    const collectDraft = () => {
      const chosenModel = ($("wo-edit-model") as HTMLSelectElement | null)?.value.trim() || "";
      const chosenEffort = ($("wo-edit-effort") as HTMLSelectElement | null)?.value.trim() || "";
      return {
        work_order_id: wo.id,
        session_id: wo.sessionId || activeSessionId,
        scope,
        selected_job_id: selectedJobId || undefined,
        title: ($("wo-edit-title") as HTMLInputElement).value.trim() || wo.title,
        goal: ($("wo-edit-goal") as HTMLTextAreaElement).value.trim(),
        scopeFiles: parseLinesInput(($("wo-edit-scope") as HTMLTextAreaElement).value),
        constraints: parseLinesInput(($("wo-edit-constraints") as HTMLTextAreaElement).value),
        verification: parseLinesInput(($("wo-edit-verify") as HTMLTextAreaElement).value),
        prompt: ($("wo-edit-prompt") as HTMLTextAreaElement).value.trim() || wo.prompt,
        sandbox: ($("wo-edit-sandbox") as HTMLSelectElement).value as SandboxLevel,
        ...(chosenModel ? { model: chosenModel } : {}),
        ...(chosenEffort ? { reasoningEffort: chosenEffort } : {}),
        worktree: ($("wo-edit-worktree") as HTMLInputElement).checked,
        requireCritique: ($("wo-edit-critique") as HTMLInputElement).checked,
      };
    };

    $("wo-edit-model")?.addEventListener("change", () => {
      const m = ($("wo-edit-model") as HTMLSelectElement).value;
      const effSel = $("wo-edit-effort") as HTMLSelectElement | null;
      if (!effSel) return;
      const effList = getCodexEfforts(currentSnapshot || snap, m, effSel.value);
      const nextEff = effList.includes(effSel.value) ? effSel.value : effList.includes("high") ? "high" : effList[0] || "high";
      effSel.innerHTML = renderEffortOptionsHtml(effList, nextEff, esc);
    });

    host.querySelectorAll("input, textarea, select").forEach((ctrl) => {
      ctrl.addEventListener("input", () => { dirtyOrderId = wo.id; });
      ctrl.addEventListener("change", () => { dirtyOrderId = wo.id; });
    });

    $("btn-wo-save-draft")?.addEventListener("click", async () => {
      try {
        const next = await callServer<Snapshot>("app_update_work_order", collectDraft());
        dirtyOrderId = null;
        renderedOrderKey = null;
        applySnapshot(next);
        showToast(`已保存工单草稿 ${wo.id}`);
      } catch (err) {
        showToast(String(err), true);
      }
    });

    bindSharedThreadBanner(host, {
      wo,
      scope,
      activeSessionId,
      selectedJobId,
      callServer,
      onApplied: (next) => {
        renderedOrderKey = null;
        if (next) applySnapshot(next);
        else rerenderActiveFrontend();
      },
      onJumpOrder: (id) => {
        selectedOrderId = id;
        renderedOrderKey = null;
        switchTab("orders");
        rerenderActiveFrontend();
      },
      showToast,
    });

    $("btn-wo-approve")?.addEventListener("click", async () => {
      const latestSnap = currentSnapshot || snap;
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
          esc,
        });
        if (decision.kind === "cancel") return;
        if (decision.kind === "use-other") {
          await assignSharedThreadOwner({
            threadId: sharedGroup.threadId,
            workOrderId: decision.workOrderId,
            scope,
            activeSessionId,
            selectedJobId,
            callServer,
            onApplied: (s) => {
              if (s) applySnapshot(s);
            },
            showToast,
          });
          selectedOrderId = decision.workOrderId;
          renderedOrderKey = null;
          switchTab("orders");
          rerenderActiveFrontend();
          return;
        }
        if (decision.kind === "use-fresh") detachSharedThread = true;
        else claimThreadOwner = true;
      }
      const btn = $("btn-wo-approve") as HTMLButtonElement | null;
      if (btn) btn.disabled = true;
      try {
        const next = await callServer<Snapshot>("app_approve_work_order", {
          ...collectDraft(),
          raiseCeilingIfNeeded: ($("wo-edit-raise") as HTMLInputElement).checked,
          ...(claimThreadOwner ? { claim_thread_owner: true } : {}),
          ...(detachSharedThread ? { detach_shared_thread: true } : {}),
        });
        if (sharedGroup && claimThreadOwner) setLocalThreadOwner(sharedGroup.threadId, wo.id);
        dirtyOrderId = null;
        renderedOrderKey = null;
        applySnapshot(next);
        showToast(`工单 ${wo.id} 已批准并派发给 Codex`);
      } catch (err) {
        if (btn) btn.disabled = false;
        showToast(String(err), true);
      }
    });

    $("btn-wo-cancel")?.addEventListener("click", async () => {
      try {
        const next = await callServer<Snapshot>("app_update_work_order", {
          work_order_id: wo.id,
          session_id: wo.sessionId || activeSessionId,
          scope,
          status: "cancelled",
        });
        dirtyOrderId = null;
        renderedOrderKey = null;
        applySnapshot(next);
        showToast(`已取消工单 ${wo.id}`);
      } catch (err) {
        showToast(String(err), true);
      }
    });

    $("btn-wo-draft-delete")?.addEventListener("click", () => {
      openDeleteWorkOrderModal({
        wo,
        snap: currentSnapshot || snap,
        scope,
        activeSessionId,
        selectedJobId,
        esc,
        callServer,
        showToast,
        onDeleted: (next, info) => {
          if (selectedOrderId === wo.id) selectedOrderId = null;
          if (info.deletedOverseer && selectedOverseerId && !(next.overseerThreads || []).some((t) => t.id === selectedOverseerId)) {
            selectedOverseerId = null;
            renderedOverseerKey = null;
          }
          dirtyOrderId = null;
          renderedOrderKey = null;
          applySnapshot(next);
        },
      });
    });
    return;
  }

  // Skip identical redraws during silent polls unless DOM is unmounted
  const existingShell = host.querySelector<HTMLElement>(`.wo-chat-shell[data-chat-wo="${CSS.escape(wo.id)}"]`);
  if (preserveDetail && existingShell && renderedOrderKey === nextKey) {
    return;
  }
  const decisionEl = $("wo-decision-note") as HTMLTextAreaElement | null;
  const savedDecisionText = decisionEl && dirtyOrderId === wo.id ? decisionEl.value : wo.decisionNote || "";
  const editingDecisionNote = Boolean(decisionEl && document.activeElement === decisionEl);

  const isRunning = jobMeta?.status === "running";
  const durLabel = jobMeta
    ? isRunning
      ? fmtDurationMs(Date.now() - Date.parse(jobMeta.startedAt))
      : jobMeta.finishedAt
        ? fmtDurationMs(Date.parse(jobMeta.finishedAt) - Date.parse(jobMeta.startedAt))
        : "--"
    : "--";
  const tok = pairedTok;
  const changedCount = linkedJob?.changedFiles?.length ?? 0;
  const turns = buildWorkOrderTurns(wo, linkedJob, tok);
  const hasCritique = turns.some((t) => Boolean(t.critiqueExcerpt)) || Boolean(linkedJob?.critiqueExcerpt);
  const goalSummary = extractLeadSentence(wo.goal || wo.title, 160);
  const canReply = wo.status !== "cancelled" && Boolean((jobMeta && jobMeta.threadId) || wo.resumeLocalThreadId);

  let subBodyHtml = "";
  if (activeReviewSubtab === "summary") {
    const turnsHtml = turns
      .map((turn, idx) => {
        const isLast = idx === turns.length - 1;
        const isTurnRunning = turn.status === "running";
        const turnDur = isTurnRunning
          ? fmtDurationMs(Date.now() - Date.parse(turn.startedAt))
          : turn.finishedAt
            ? fmtDurationMs(Date.parse(turn.finishedAt) - Date.parse(turn.startedAt))
            : "";
        const turnTok = turn.tokenUsage || (turns.length === 1 ? tok : undefined);
        const promptLong = turn.prompt.length > 300;
        const turnStatusLabel =
          turn.status === "running"
            ? "执行中"
            : turn.status === "completed"
              ? "已完成"
              : turn.status === "aborted"
                ? "已中断"
                : "失败";
        return `
          <div class="conv-turn-group" data-round="${turn.round}" data-turn-anchor="${idx}">
            <div class="conv-turn-user">
              <div class="conv-user-head">
                <span class="conv-round-tag">第 ${turn.round + 1} 轮 · ${turn.round === 0 ? "初始派单" : "追问 / 返工"}</span>
                <span class="muted">${fmtRelTime(turn.startedAt)}</span>
              </div>
              ${
                promptLong
                  ? `<div class="conv-user-lead">${esc(extractLeadSentence(turn.prompt, 190))}</div>
                     <details class="conv-prompt-more">
                       <summary>展开完整指令（${turn.prompt.length} 字）</summary>
                       <div class="prose-block" style="margin-top:6px">${esc(turn.prompt)}</div>
                     </details>`
                  : `<div class="conv-user-text">${esc(turn.prompt)}</div>`
              }
            </div>

            <div class="conv-turn-assistant ${isTurnRunning ? "is-running" : turn.status === "failed" ? "is-error" : ""}">
              <div class="conv-assistant-head">
                <div class="row" style="gap:6px; min-width:0">
                  <span class="conv-avatar-codex">${CODEX_ICON_SVG}</span>
                  <span style="font-weight:600; font-size:12.5px">Codex</span>
                  ${jobMeta ? `<span class="badge badge-outline badge-mono" style="font-size:10.5px; padding:0 5px">${esc(jobMeta.driver)}</span>` : ""}
                  <span class="badge ${statusBadgeClass(turn.status)}" style="font-size:10.5px; padding:0 6px">${turnStatusLabel}</span>
                </div>
                <div class="row muted mono" style="gap:8px; font-size:11.5px; flex:0 0 auto">
                  ${turn.eventCount ? `<span>${turn.eventCount} 步</span>` : ""}
                  ${turnDur ? `<span${isTurnRunning ? ` data-live-since="${Date.parse(turn.startedAt)}"` : ""}>${turnDur}</span>` : ""}
                  ${turnTok ? `<span class="badge badge-mono wo-token-pill" title="${esc(fmtUsageTooltip(turnTok))}">${fmtTokens(turnTok.totalTokens)} tok</span>` : ""}
                </div>
              </div>
              <div class="conv-assistant-body">
                ${renderTurnResponseBodyHtml(turn, isLast, linkedJob)}
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    subBodyHtml = `
      <div class="wo-goal-strip">
        <span class="wo-tldr-tag">工单目标</span>
        <span class="grow" style="min-width:0">${esc(goalSummary)}</span>
      </div>
      <div class="conv-stream">${turnsHtml}</div>
      ${renderTokenCardHtml(tok, `${wo.id} 累计 Token 消耗与上下文`)}
      <details class="spec-accordion verdict-accordion"${wo.decisionNote || editingDecisionNote ? " open" : ""}>
        <summary>
          <span>验收结论与备注${wo.decisionNote ? ` · ${esc(extractLeadSentence(wo.decisionNote, 48))}` : ""}</span>
          <span>展开 ▾</span>
        </summary>
        <div class="spec-accordion-body">
          <textarea id="wo-decision-note" class="textarea" style="min-height:54px" placeholder="写下核查结论、采纳意见或返工原因...">${esc(savedDecisionText)}</textarea>
          <div class="row-between">
            <span class="muted" style="font-size:11.5px">如需让 Codex 继续修改，直接在下方输入框发送追问即可</span>
            <div class="row" style="gap:6px">
              <button id="btn-wo-mark-rework" class="btn btn-xs">标为待返工</button>
              <button id="btn-wo-mark-approved" class="btn btn-primary btn-xs">验收通过</button>
            </div>
          </div>
        </div>
      </details>
    `;
  } else if (activeReviewSubtab === "diff") {
    const files = linkedJob?.changedFiles || [];
    const diffSummaryLine =
      wo.sandbox === "read-only"
        ? "本次为只读评审工单，无代码写入。"
        : files.length
          ? `共改动 ${files.length} 个文件 · 目录分布：${summarizeDirs(files.map((f) => f.path))}${linkedJob?.diffStat ? ` · ${linkedJob.diffStat}` : ""}`
          : linkedJob?.diffStat || "无实时 worktree 改动记录（若已合并并清理 worktree，改动已进入主分支）。";
    subBodyHtml = `
      <div class="section-summary-banner">
        <div class="section-summary-title">代码改动总结</div>
        <div class="section-summary-line">${esc(diffSummaryLine)}</div>
      </div>
      <div class="card">
        <div class="card-body">
          ${linkedJob?.worktreePath ? `<div class="muted mono">worktree: ${esc(linkedJob.worktreePath)}</div>` : ""}
          ${files.length ? `<div class="row-wrap">${files.map((f) => `<span class="badge badge-mono">${esc(f.status)} ${esc(f.path)}</span>`).join("")}</div>` : ""}
          ${linkedJob?.diffStat ? `<div class="mono-block">${esc(linkedJob.diffStat)}</div>` : ""}
          ${
            linkedJob?.diffText
              ? `<div class="mono-block">${renderDiffHtml(linkedJob.diffText)}</div>`
              : `<div class="empty-state">${wo.sandbox === "read-only" ? "只读审查工单无代码改动" : "暂无实时 worktree Diff（若已合并并清理 worktree，可在 git log 中查看提交）"}</div>`
          }
        </div>
      </div>
    `;
  } else if (activeReviewSubtab === "trace") {
    const traceSummaryLine = linkedJob ? summarizeTraceEvents(linkedJob) : "暂无关联执行轨迹";
    subBodyHtml = `
      <div class="section-summary-banner">
        <div class="section-summary-title">执行过程总结</div>
        <div class="section-summary-line">${esc(traceSummaryLine)}</div>
      </div>
      <div class="card">
        <div class="card-body">
          ${linkedJob ? renderTraceTimelineHtml(linkedJob) : `<div class="empty-state">暂无关联执行轨迹</div>`}
        </div>
      </div>
    `;
  } else {
    subBodyHtml = `
      <div class="section-summary-banner">
        <div class="section-summary-title">派单规范总结</div>
        <div class="section-summary-line">${esc(goalSummary)}</div>
        <div class="muted mono">范围：${wo.scopeFiles.length} 个文件（${esc(summarizeDirs(wo.scopeFiles))}）· 约束 ${wo.constraints.length} 条 · 验收项 ${wo.verification.length} 条</div>
      </div>
      <div class="card">
        <div class="card-body">
          ${wo.goal ? `<div><span class="field-label">目标</span><div class="turn-text">${esc(wo.goal)}</div></div>` : ""}
          ${wo.scopeFiles.length ? `<div><span class="field-label">允许范围 (${wo.scopeFiles.length})</span><ul class="wo-spec-list mono">${wo.scopeFiles.map((f) => `<li>${esc(f)}</li>`).join("")}</ul></div>` : ""}
          ${wo.constraints.length ? `<div><span class="field-label">约束条件</span><ul class="wo-spec-list">${wo.constraints.map((c) => `<li>${esc(c)}</li>`).join("")}</ul></div>` : ""}
          ${wo.verification.length ? `<div><span class="field-label">验收项</span><ul class="wo-spec-list mono">${wo.verification.map((v) => `<li>${esc(v)}</li>`).join("")}</ul></div>` : ""}
          <details class="spec-accordion">
            <summary><span>查看完整原始指令（${wo.prompt.length} 字符）</span><span>展开 ▾</span></summary>
            <div class="spec-accordion-body"><div class="prose-block">${esc(wo.prompt)}</div></div>
          </details>
        </div>
      </div>
    `;
  }

  const headerHtml = `
    <div class="wo-anchor-top">
      <div class="grow" style="min-width:0">
        <div class="row-wrap" style="gap:5px">
          <span class="badge ${woStatusBadge(wo.status)}" style="font-size:11px; padding:1px 7px">${esc(woStatusLabel(wo.status))}</span>
          <span class="badge badge-mono badge-outline" style="font-size:11px; padding:1px 7px">${esc(wo.id)}</span>
          <span class="badge badge-outline" style="font-size:11px; padding:1px 7px">${esc(wo.sandbox)}</span>
          ${wo.worktree ? `<span class="badge badge-sky" style="font-size:11px; padding:1px 7px">worktree</span>` : ""}
        </div>
        <div class="wo-anchor-title" title="${esc(wo.title)}">${esc(wo.title)}</div>
        <div class="muted mono truncate" style="font-size:11px; margin-top:1px">${esc(wo.cwd)}</div>
      </div>
      <div class="row" style="flex:0 0 auto; gap:5px">
        ${Boolean((jobMeta?.threadId || wo.resumeLocalThreadId) && !isRunning && !externalLease && snap.codexCapabilities?.compact !== false) ? `<button id="btn-wo-compact" class="btn btn-xs" title="调用 Codex 原生 thread/compact/start 压缩当前线程上下文">压缩上下文</button>` : ""}
        ${wo.jobId ? `<button id="btn-wo-open-terminal" class="btn btn-xs" title="弹出独立终端实时滚日志 / 打开日常 Codex 界面">终端</button>` : ""}
        ${wo.status !== "approved" && wo.status !== "cancelled" ? `<button id="btn-wo-quick-approve" class="btn btn-xs btn-primary" title="标记此工单验收通过">✓ 验收</button>` : ""}
        <button id="btn-wo-split" class="btn btn-xs" title="从当前工单分出新对话或关联新工单">↗ 分出新对话</button>
        <button id="btn-wo-export-one" class="btn btn-xs btn-ghost">导出</button>
        <button id="btn-wo-delete" class="btn btn-xs btn-ghost" style="color:var(--destructive, #dc2626)"${isRunning ? " disabled title=\"执行中，请先停止再删除\"" : " title=\"删除工单（可选择是否保留主控与被控会话）\""}>删除</button>
      </div>
    </div>
    ${renderSharedThreadBannerHtml(snap, wo, esc)}

    <div class="wo-metric-strip">
      <div class="wo-metric-chip ${isRunning ? "tone-sky" : ""}">
        <span class="wo-metric-k">耗时</span>
        <strong class="mono"${isRunning && jobMeta ? ` data-live-since="${Date.parse(jobMeta.startedAt)}"` : ""}>${durLabel}</strong>
      </div>
      <div class="wo-metric-chip" title="${esc(fmtUsageTooltip(tok))}">
        <span class="wo-metric-k">${esc(wo.id)} Token</span>
        <strong class="mono">${tok ? `${fmtTokens(tok.totalTokens)}` : "--"}</strong>
        ${tok ? `<span class="muted">缓存 ${fmtCacheRate(tok)}</span>` : ""}
      </div>
      <div class="wo-metric-chip">
        <span class="wo-metric-k">对话</span>
        <strong class="mono">${turns.length} 轮</strong>
      </div>
      <div class="wo-metric-chip">
        <span class="wo-metric-k">改动</span>
        <strong>${wo.sandbox === "read-only" ? "只读" : changedCount > 0 ? `${changedCount} 文件` : "无实时改动"}</strong>
      </div>
      <div class="wo-metric-chip ${hasCritique ? "tone-amber" : linkedJob?.status === "completed" ? "tone-emerald" : ""}">
        <span class="wo-metric-k">质疑</span>
        <strong>${hasCritique ? "有提示" : linkedJob?.status === "completed" ? "无高危" : "待完成"}</strong>
      </div>
    </div>

    <div class="review-subtabs">
      <button class="review-subtab ${activeReviewSubtab === "summary" ? "active" : ""}" data-review-tab="summary">对话 (${turns.length})</button>
      <button class="review-subtab ${activeReviewSubtab === "diff" ? "active" : ""}" data-review-tab="diff">代码 Diff${changedCount ? ` (${changedCount})` : ""}</button>
      <button class="review-subtab ${activeReviewSubtab === "trace" ? "active" : ""}" data-review-tab="trace">执行轨迹${linkedJob ? ` (${linkedJob.events?.length || 0})` : ""}</button>
      <button class="review-subtab ${activeReviewSubtab === "spec" ? "active" : ""}" data-review-tab="spec">派单说明</button>
    </div>
  `;

  const woQKey = queueKeyForOrder(wo.id);
  const woGKey = goalKeyForOrder(wo.id);
  const woGoalOn = isGoalEnabled(woGKey);
  const woGoalObj = getGoal(woGKey);
  const woGoalDockHtml = renderClassicGoalDockHtml(woGoalOn, woGoalObj?.goal || "", "cl-wo-goal-input", `data-cl-wo-goal-off="1"`);
  const selectedReplySandbox = composerSandboxByOrder.get(wo.id) || (jobMeta?.sandbox || wo.sandbox);
  const composerStatusHtml = isRunning
    ? `<span class="badge badge-sky" style="font-size:11px; padding:1px 7px">执行中 · Enter 入队 / Ctrl+Enter 立即引导</span>`
    : externalLease
      ? `<span class="badge badge-rose" style="font-size:11px; padding:1px 7px" title="${esc(formatLeaseTag(externalLease))}">🔒 ${esc(formatLeaseTag(externalLease))}</span>`
      : canReply
        ? `<span class="muted" style="font-size:11.5px">续接原 Codex 线程 · Enter 发送，Shift+Enter 换行</span>`
        : `<span class="muted" style="font-size:11.5px">该工单无可续接线程，请点右上角「+ 派活」新建对话</span>`;
  const woQueueHtml = renderClassicQueueTrayHtml(woQKey, isRunning);
  const lastWoTurn = turns[turns.length - 1];
  const woQguardHtml = isRunning
    ? ""
    : renderQuotaBannerHtml({
        role: "codex",
        targetKey: woQKey,
        snap,
        activeCodexModel: jobMeta?.model || wo.model || snap.settings.model || "",
        lastError: lastWoTurn?.status === "failed" ? lastWoTurn.error : linkedJob?.status === "failed" ? linkedJob.error : null,
        canRetryLast: Boolean(lastWoTurn?.prompt && canReply && !externalLease),
        esc,
      });

  const replyDisabled = !canReply || Boolean(externalLease) || replyingOrderId === wo.id;

  // Preserve composer textarea DOM & cursor when updating the same Work Order!
  let headerEl: HTMLElement;
  let scrollEl: HTMLElement;
  let prevScrollTop = 0;
  let wasNearBottom = true;

  if (existingShell) {
    headerEl = existingShell.querySelector(".wo-anchor-header") as HTMLElement;
    scrollEl = existingShell.querySelector(".wo-chat-scroll") as HTMLElement;
    prevScrollTop = scrollEl.scrollTop;
    wasNearBottom = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 64;
    headerEl.innerHTML = headerHtml;
    if (!editingDecisionNote) {
      const inner = scrollEl.querySelector(".wo-chat-inner") as HTMLElement;
      inner.innerHTML = `${renderHandoffLinksBarHtml({ sourceKey: `WO:${wo.id}`, targetId: wo.id, kind: "codex", esc })}${subBodyHtml}`;
    }
    const queueSlot = existingShell.querySelector(".conv-queue-slot");
    if (queueSlot) queueSlot.innerHTML = woQueueHtml;
    const woQgSlot = existingShell.querySelector("#cl-wo-qguard") as HTMLElement | null;
    if (woQgSlot) woQgSlot.innerHTML = woQguardHtml;
    const woGSlot = existingShell.querySelector("#cl-wo-goal-dock") as HTMLElement | null;
    if (woGSlot && !(document.activeElement && woGSlot.contains(document.activeElement))) {
      woGSlot.innerHTML = woGoalDockHtml;
    }
    $("btn-cl-wo-goal")?.classList.toggle("active", woGoalOn);
    // Update composer status & action button without touching textarea focus/value
    const statusSlot = existingShell.querySelector(".conv-composer-status");
    if (statusSlot) statusSlot.innerHTML = composerStatusHtml;
    const actionSlot = existingShell.querySelector(".conv-composer-action");
    if (actionSlot) {
      actionSlot.innerHTML = isRunning
        ? `<div class="row" style="gap:5px">
             <button id="btn-wo-composer-abort" type="button" class="btn btn-xs btn-destructive">停止</button>
             <button id="btn-wo-composer-send" type="button" class="btn btn-xs btn-primary" title="加入待发队列（本轮结束后自动发）">排队 ↵</button>
           </div>`
        : `<button id="btn-wo-composer-send" type="button" class="btn btn-xs btn-primary"${replyDisabled ? " disabled" : ""}>${replyingOrderId === wo.id ? "发送中…" : "发送追问 ↵"}</button>`;
    }
  } else {
    host.innerHTML = `
      <div class="wo-chat-shell" data-chat-wo="${esc(wo.id)}">
        <div class="wo-anchor-header">${headerHtml}</div>
        <div class="turn-stage-split">
          <div class="wo-chat-scroll">
            <div class="wo-chat-inner">${renderHandoffLinksBarHtml({ sourceKey: `WO:${wo.id}`, targetId: wo.id, kind: "codex", esc })}${subBodyHtml}</div>
          </div>
          <aside class="turn-rail" id="cl-wo-turn-rail"></aside>
        </div>
        ${
          wo.status !== "cancelled"
            ? `<div class="wo-composer">
                <div class="conv-composer-box">
                  <div id="cl-wo-qguard" class="qguard-slot">${woQguardHtml}</div>
                  <div id="cl-wo-handoff" class="hoff-slot"></div>
                  <div id="cl-wo-advisor" class="tadv-slot"></div>
                  <div class="conv-queue-slot">${woQueueHtml}</div>
                  <div id="cl-wo-goal-dock">${woGoalDockHtml}</div>
                  <textarea id="wo-reply-input" class="conv-composer-input" rows="2" placeholder="继续向 Codex 追问或提修改要求（执行中回车排队，Ctrl+Enter 立即打断并引导）…">${esc(composerDraftByOrder.get(wo.id) || "")}</textarea>
                  <div class="conv-composer-bar">
                    <div class="row" style="gap:6px; min-width:0; flex:1; flex-wrap:wrap">
                      <select id="sel-wo-reply-sandbox" class="select select-compact conv-sandbox-select" title="本轮追问执行的沙箱权限">
                        <option value="read-only"${selectedReplySandbox === "read-only" ? " selected" : ""}>只读</option>
                        <option value="workspace-write"${selectedReplySandbox === "workspace-write" ? " selected" : ""}>可写</option>
                        <option value="danger-full-access"${selectedReplySandbox === "danger-full-access" ? " selected" : ""}>完全访问</option>
                      </select>
                      <select id="sel-wo-reply-model" class="select select-compact conv-sandbox-select" style="max-width:155px" title="本轮追问 Codex 模型">
                        ${renderModelOptionsHtml(getCodexModels(snap, jobMeta?.model || wo.model || snap.settings.model), jobMeta?.model || wo.model || snap.settings.model || "", "Codex 默认", esc)}
                      </select>
                      <select id="sel-wo-reply-effort" class="select select-compact conv-sandbox-select" title="本轮追问推理强度">
                        ${renderEffortOptionsHtml(getCodexEfforts(snap, jobMeta?.model || wo.model || snap.settings.model, jobMeta?.reasoningEffort || wo.reasoningEffort || snap.settings.reasoningEffort), jobMeta?.reasoningEffort || wo.reasoningEffort || snap.settings.reasoningEffort || "high", esc)}
                      </select>
                      <button id="btn-cl-wo-goal" type="button" class="st-goal-toggle${woGoalOn ? " active" : ""}" title="开关 Goal 模式：启用时按 /goal 格式发给 Codex">${GOAL_ICON_SVG}<span>Goal</span></button>
                      <button id="btn-cl-wo-btw" type="button" class="st-btw-btn" title="打开 /btw 临时侧栏（原生 Fork 复用缓存，不污染主线程；也可直接打 /btw 问题）">/btw</button>
                      <button id="btn-cl-wo-switch" type="button" class="st-btw-btn accent" title="从当前工单分出新对话或提新工单（可指定归属主控与 Codex 线程）">↗ 分出新对话</button>
                      <button id="btn-cl-wo-adv" type="button" class="st-adv-toggle" aria-expanded="false" title="点击调出或收起当前工单轮次、上下文与分话/压缩建议"><span>${turns.length > 0 ? `${turns.length}轮` : "状态"}</span></button>
                      <div class="conv-composer-status truncate">${composerStatusHtml}</div>
                    </div>
                    <div class="conv-composer-action">
                      ${
                        isRunning
                          ? `<div class="row" style="gap:5px">
                               <button id="btn-wo-composer-abort" type="button" class="btn btn-xs btn-destructive">停止</button>
                               <button id="btn-wo-composer-send" type="button" class="btn btn-xs btn-primary" title="加入待发队列（本轮结束后自动发）">排队 ↵</button>
                             </div>`
                          : `<button id="btn-wo-composer-send" type="button" class="btn btn-xs btn-primary"${replyDisabled ? " disabled" : ""}>${replyingOrderId === wo.id ? "发送中…" : "发送追问 ↵"}</button>`
                      }
                    </div>
                  </div>
                </div>
              </div>`
            : ""
        }
      </div>
    `;
    headerEl = host.querySelector(".wo-anchor-header") as HTMLElement;
    scrollEl = host.querySelector(".wo-chat-scroll") as HTMLElement;
    const replyInput = $("wo-reply-input") as HTMLTextAreaElement | null;
    if (replyInput) {
      const autoResize = () => {
        replyInput.style.height = "auto";
        replyInput.style.height = `${Math.min(130, Math.max(44, replyInput.scrollHeight))}px`;
      };
      autoResize();
      bindGoalPlanner($("btn-cl-wo-goal"), replyInput, classicPlannerHost, () => {
        const latest = currentSnapshot || snap;
        const order = latest.workOrders.find(o => o.id === wo.id) || wo;
        const linked = latest.jobs.find(j => j.jobId === order.jobId);
        return { target: "codex", work_order_id: order.id, cwd: linked?.worktreePath || order.cwd,
          thread_id: linked?.threadId || order.resumeLocalThreadId, model: linked?.model || order.model || undefined };
      });
      attachSlashMenu(replyInput, () => {
        const latest = currentSnapshot || snap;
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
            desc: curThreadId ? "调用 Codex 原生 thread/fork(ephemeral) 复用缓存速答，不污染主线程" : "在只读临时支线速答",
            badge: curThreadId ? "原生 Fork" : "临时支线",
            keywords: ["顺便", "侧栏", "fork"],
            onSelect: (ta) => fillSlashCommandText(ta, "/btw "),
          },
          {
            id: "goal",
            command: "/goal",
            title: "设定 Codex 原生 Goal",
            desc: "调用 Codex 原生 thread/goal/set 持续围绕目标推进",
            badge: "输入目标回车",
            keywords: ["目标", "objective"],
            onSelect: (ta) => {
              if (!goalOnNow) saveGoal(goalKeyForOrder(curWo.id), { goal: "", criteria: [] });
              fillSlashCommandText(ta, "/goal ");
              rerenderActiveFrontend();
            },
          },
        ];
        if (goalOnNow) {
          cmds.push({
            id: "goal-clear",
            command: "/goal clear",
            title: "清除 Codex 原生 Goal",
            desc: "调用 thread/goal/clear 并退出 Goal 模式",
            badge: "填指令",
            keywords: ["关闭目标", "清除"],
            onSelect: (ta) => {
              clearGoal(goalKeyForOrder(curWo.id));
              fillSlashCommandText(ta, "/goal clear");
              rerenderActiveFrontend();
            },
          });
        }
        if (runningNow) {
          cmds.push({
            id: "steer",
            command: "/steer",
            title: "真中途引导（原生 turn/steer）",
            desc: "不打断当前执行轮次，直接注入新要求",
            badge: "原生 Steer",
            keywords: ["引导", "插话"],
            onSelect: (ta) => fillSlashCommandText(ta, "/steer "),
          });
        }
        if (curThreadId && !runningNow && latest.codexCapabilities?.compact !== false) {
          cmds.push({
            id: "compact",
            command: "/compact",
            title: "原生压缩上下文",
            desc: "调用 thread/compact/start 原地压缩历史继续聊",
            badge: "立即执行",
            keywords: ["压缩", "上下文"],
            onSelect: (ta) => {
              fillSlashCommandText(ta, "");
              void compactWorkOrder(curWo.id);
            },
          });
        }
        cmds.push(
          {
            id: "sol",
            command: "/sol",
            title: "本轮临时切 GPT-6.2-Sol",
            desc: "仅本轮追问改用省额模型 GPT-6.2-Sol · medium（不动全局 Astra）",
            badge: "仅本轮",
            keywords: ["模型", "省额"],
            onSelect: (ta) => {
              const mSel = $("sel-wo-reply-model") as HTMLSelectElement | null;
              const eSel = $("sel-wo-reply-effort") as HTMLSelectElement | null;
              if (mSel) mSel.value = "gpt-6.2-sol";
              if (eSel) {
                const list = getCodexEfforts(latest, "gpt-6.2-sol", "medium");
                eSel.innerHTML = renderEffortOptionsHtml(list, "medium", esc);
                eSel.value = "medium";
              }
              fillSlashCommandText(ta, "");
              showToast("本轮已临时切至 GPT-6.2-Sol · medium");
            },
          },
          {
            id: "switch",
            command: "/switch",
            title: "切换新对话并提新工单",
            desc: "在当前页直接填新工单，自动新建主控对话并关联连接过去",
            badge: "推荐 · 直连",
            keywords: ["切换对话", "新工单", "换对话"],
            onSelect: (ta) => {
              fillSlashCommandText(ta, "");
              openClassicHandoffCard({
                slotEl: host.querySelector("#cl-wo-handoff"),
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
            desc: "打开直接派发抽屉，在当前目录起新线程",
            badge: "立即打开",
            keywords: ["新建", "新对话"],
            onSelect: (ta) => {
              fillSlashCommandText(ta, "");
              openDispatchStudio({ mode: "new", cwd: curWo.cwd });
            },
          },
          {
            id: "quota",
            command: "/quota",
            title: "查看实时额度与 Token",
            desc: "展开顶部额度与用量面板",
            badge: "立即打开",
            keywords: ["额度", "token"],
            onSelect: (ta) => {
              fillSlashCommandText(ta, "");
              $("token-drawer").classList.remove("hidden");
              renderTokenDrawer(latest.usageSummary);
            },
          }
        );
        return cmds;
      });
      replyInput.addEventListener("input", () => {
        composerDraftByOrder.set(wo.id, replyInput.value);
        autoResize();
        window.clearTimeout(classicAdvisorTimer);
        classicAdvisorTimer = window.setTimeout(() => {
          const latest = currentSnapshot || snap;
          const curWo = latest.workOrders.find((o) => o.id === wo.id) || wo;
          const curJob = curWo.jobId ? latest.jobs.find((j) => j.jobId === curWo.jobId) : undefined;
          const curTok = getPairedWorkOrderUsage(curWo, curJob);
          const curCtxPct = curTok?.contextWindow && curTok?.lastTotalTokens ? (curTok.lastTotalTokens / curTok.contextWindow) * 100 : undefined;
          updateClassicAdvisor({
            slotEl: host.querySelector("#cl-wo-advisor"),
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
            draftText: replyInput.value,
          });
        }, 280);
      });
      replyInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          if (e.ctrlKey || e.metaKey) {
            void sendWorkOrderReply(wo.id, true);
          } else {
            void sendWorkOrderReply(wo.id);
          }
        }
      });
    }
    const sbSelect = $("sel-wo-reply-sandbox") as HTMLSelectElement | null;
    sbSelect?.addEventListener("change", () => {
      composerSandboxByOrder.set(wo.id, sbSelect.value as SandboxLevel);
    });
    $("btn-cl-wo-goal")?.addEventListener("click", () => {
      const nowOn = toggleGoalEnabled(woGKey);
      showToast(nowOn ? "Goal 模式已开启（将以 /goal 格式发给 Codex）" : "Goal 模式已关闭");
      rerenderActiveFrontend();
    });
    $("btn-cl-wo-btw")?.addEventListener("click", () => {
      const latestSnap = currentSnapshot || snap;
      const latestWo = latestSnap.workOrders.find((o) => o.id === wo.id) || wo;
      const latestJob = latestWo.jobId ? latestSnap.jobs.find((j) => j.jobId === latestWo.jobId) : undefined;
      getBtwDrawer().toggle({
        key: `WO:${latestWo.id}`,
        target: "codex",
        title: `${latestWo.id} · ${latestWo.title}`,
        workOrderId: latestWo.id,
        threadId: latestJob?.threadId || latestWo.resumeLocalThreadId,
        cwd: latestWo.cwd,
        supportsNativeFork: latestSnap.codexCapabilities?.forkBtw,
      });
    });
    $("btn-cl-wo-switch")?.addEventListener("click", () => {
      const latestSnap = currentSnapshot || snap;
      const latestWo = latestSnap.workOrders.find((o) => o.id === wo.id) || wo;
      const hSlot = host.querySelector("#cl-wo-handoff") as HTMLElement | null;
      if (activeClassicHandoffDraft?.sourceKey === `WO:${latestWo.id}`) {
        activeClassicHandoffDraft = null;
        if (hSlot) hSlot.innerHTML = "";
        return;
      }
      const curText = (($("wo-reply-input") as HTMLTextAreaElement | null)?.value || "").trim();
      openClassicHandoffCard({
        slotEl: hSlot,
        sourceKey: `WO:${latestWo.id}`,
        sourceLabel: `${latestWo.id} · ${latestWo.title}`,
        cwd: latestWo.cwd,
        title: curText ? curText.split(/\r?\n/)[0].slice(0, 72) : "",
        prompt: curText,
        snap: latestSnap,
      });
    });
    $("btn-cl-wo-adv")?.addEventListener("click", () => {
      const latestSnap = currentSnapshot || snap;
      const latestWo = latestSnap.workOrders.find((o) => o.id === wo.id) || wo;
      const latestJob = latestWo.jobId ? latestSnap.jobs.find((j) => j.jobId === latestWo.jobId) : undefined;
      const latestLinkedJob = latestSnap.selectedJob?.jobId === latestWo.jobId ? latestSnap.selectedJob : null;
      const latestTok = getPairedWorkOrderUsage(latestWo, latestJob);
      const latestTurns = buildWorkOrderTurns(latestWo, latestLinkedJob, latestTok);
      const latestCtxPct = latestTok?.contextWindow && latestTok?.lastTotalTokens ? (latestTok.lastTotalTokens / latestTok.contextWindow) * 100 : undefined;
      const advSlot = host.querySelector("#cl-wo-advisor") as HTMLElement | null;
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
      updateClassicAdvisor({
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
        draftText: ($("wo-reply-input") as HTMLTextAreaElement | null)?.value ?? composerDraftByOrder.get(latestWo.id) ?? "",
      });
    });
  }

  renderedOrderKey = nextKey;

  if (existingShell) {
    scrollEl.scrollTop = wasNearBottom && isRunning ? scrollEl.scrollHeight : prevScrollTop;
  }
  const woOutlineItems: TurnOutlineItem[] =
    activeReviewSubtab === "summary"
      ? turns.map((turn, idx) => ({
          index: idx,
          roundLabel: `#${turn.round + 1}`,
          prompt: turn.prompt,
          status: turn.status,
          meta: turn.tokenUsage ? fmtTokens(turn.tokenUsage.totalTokens) : fmtRelTime(turn.startedAt),
        }))
      : [];
  mountOrUpdateTurnRail(host.querySelector("#cl-wo-turn-rail"), scrollEl, woOutlineItems, esc);
  bindSharedThreadBanner(headerEl, {
    wo,
    scope,
    activeSessionId,
    selectedJobId,
    callServer,
    onApplied: (next) => {
      renderedOrderKey = null;
      if (next) applySnapshot(next);
      else rerenderActiveFrontend();
    },
    onJumpOrder: (id) => {
      selectedOrderId = id;
      renderedOrderKey = null;
      switchTab("orders");
      rerenderActiveFrontend();
    },
    showToast,
  });
  bindClassicHandoffLinks(host);
  renderAndBindClassicHandoff(host.querySelector("#cl-wo-handoff"), `WO:${wo.id}`, snap);
  const clWoCtxPct = tok?.contextWindow && tok?.lastTotalTokens ? (tok.lastTotalTokens / tok.contextWindow) * 100 : undefined;
  updateClassicAdvisor({
    slotEl: host.querySelector("#cl-wo-advisor"),
    role: "codex",
    snap,
    currentId: wo.id,
    currentTitle: wo.title,
    currentCwd: wo.cwd,
    currentCorpusText: [wo.title, wo.goal, wo.prompt.slice(0, 500), ...turns.slice(-2).map((t) => t.prompt)].join("\n"),
    turnCount: turns.length,
    totalTokens: tok?.totalTokens,
    contextPercent: clWoCtxPct,
    canCompact: Boolean((jobMeta?.threadId || wo.resumeLocalThreadId) && !isRunning && !externalLease && snap.codexCapabilities?.compact !== false),
    draftText: ($("wo-reply-input") as HTMLTextAreaElement | null)?.value ?? composerDraftByOrder.get(wo.id) ?? "",
  });

  const doAbortTurn = async () => {
    const jid = jobMeta?.jobId || wo.jobId;
    if (!jid) return;
    try {
      const next = await callServer<Snapshot>("app_abort_job", {
        job_id: jid,
        session_id: jobMeta?.sessionId || wo.sessionId || activeSessionId,
      });
      renderedOrderKey = null;
      applySnapshot(next);
      showToast("已请求中断当前执行轮次");
    } catch (err) {
      showToast(`中断失败: ${String(err)}`, true);
    }
  };

  headerEl.querySelectorAll<HTMLButtonElement>("[data-review-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeReviewSubtab = btn.dataset.reviewTab as typeof activeReviewSubtab;
      renderedOrderKey = null;
      renderWorkOrderDetail(wo, snap, false);
      if (activeReviewSubtab==="diff") void fetchSnapshot(false);
    });
  });

  $("btn-wo-compact")?.addEventListener("click", () => {
    void compactWorkOrder(wo.id);
  });
  $("btn-wo-open-terminal")?.addEventListener("click", () => {
    if (!wo.jobId) return;
    void openTerminal({ job_id: wo.jobId });
  });

  $("btn-wo-split")?.addEventListener("click", () => {
    const inp = $("wo-reply-input") as HTMLTextAreaElement | null;
    const curDraft = (inp?.value || "").trim();
    openClassicHandoffCard({
      slotEl: $("cl-wo-handoff"),
      sourceKey: `WO:${wo.id}`,
      sourceLabel: `${wo.id} · ${wo.title}`,
      cwd: wo.cwd,
      title: curDraft ? curDraft.split(/\r?\n/)[0].slice(0, 72) : "",
      prompt: curDraft,
      splitMode: "with-work-order",
      snap: currentSnapshot || snap,
    });
  });

  $("btn-wo-export-one")?.addEventListener("click", () => void exportWorkOrders([wo.id]));
  $("btn-wo-delete")?.addEventListener("click", () => {
    openDeleteWorkOrderModal({
      wo,
      snap: currentSnapshot || snap,
      scope,
      activeSessionId,
      selectedJobId,
      esc,
      callServer,
      showToast,
      onDeleted: (next, info) => {
        if (selectedOrderId === wo.id) selectedOrderId = null;
        if (info.deletedOverseer && selectedOverseerId && !(next.overseerThreads || []).some((t) => t.id === selectedOverseerId)) {
          selectedOverseerId = null;
          renderedOverseerKey = null;
        }
        dirtyOrderId = null;
        renderedOrderKey = null;
        applySnapshot(next);
      },
    });
  });

  const markStatus = async (status: "approved" | "rework") => {
    try {
      const note = ($("wo-decision-note") as HTMLTextAreaElement | null)?.value.trim();
      const next = await callServer<Snapshot>("app_update_work_order", {
        work_order_id: wo.id,
        session_id: wo.sessionId || activeSessionId,
        scope,
        status,
        decisionNote: note || wo.decisionNote || undefined,
      });
      dirtyOrderId = null;
      renderedOrderKey = null;
      applySnapshot(next);
      showToast(status === "approved" ? `工单 ${wo.id} 已标记验收通过` : `工单 ${wo.id} 已标为待返工`);
    } catch (err) {
      showToast(String(err), true);
    }
  };

  $("btn-wo-quick-approve")?.addEventListener("click", () => void markStatus("approved"));
  $("btn-wo-mark-approved")?.addEventListener("click", () => void markStatus("approved"));
  $("btn-wo-mark-rework")?.addEventListener("click", () => void markStatus("rework"));
  $("wo-decision-note")?.addEventListener("input", () => { dirtyOrderId = wo.id; });

  scrollEl.querySelectorAll<HTMLButtonElement>("[data-abort-turn]").forEach((btn) => {
    btn.addEventListener("click", () => void doAbortTurn());
  });
  scrollEl.querySelectorAll<HTMLButtonElement>("[data-toggle-turn-sections]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const r = btn.dataset.toggleTurnSections;
      const cards = scrollEl.querySelectorAll<HTMLDetailsElement>(`[data-turn-sections="${r}"] > details.section-card`);
      if (!cards.length) return;
      const anyClosed = [...cards].some((c) => !c.open);
      cards.forEach((c) => { c.open = anyClosed; });
      btn.textContent = anyClosed ? "全部收起" : "全部展开";
    });
  });

  $("btn-wo-composer-abort")?.addEventListener("click", () => void doAbortTurn());
  $("btn-wo-composer-send")?.addEventListener("click", () => void sendWorkOrderReply(wo.id));
  bindClassicQueueTray(host, woQKey, "wo-reply-input", composerDraftByOrder, wo.id);
  const clWoGoalInp = $("cl-wo-goal-input") as HTMLInputElement | null;
  clWoGoalInp?.addEventListener("input", () => saveGoal(woGKey, { goal: clWoGoalInp.value }));
  host.querySelector("[data-cl-wo-goal-off]")?.addEventListener("click", () => {
    clearGoal(woGKey);
    rerenderActiveFrontend();
  });
  const clWoQg = host.querySelector("#cl-wo-qguard") as HTMLElement | null;
  if (clWoQg) {
    clWoQg.querySelectorAll<HTMLElement>("[data-q-action]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const action = btn.dataset.qAction;
        const latestSnap = currentSnapshot || snap;
        const latestWo = latestSnap.workOrders.find((o) => o.id === wo.id) || wo;
        const retryPrompt = lastWoTurn?.prompt;
        if (action === "switch-codex-light") {
          const m = btn.dataset.qModel || "gpt-6.2-sol";
          const ef = btn.dataset.qEffort || "medium";
          const mSel = $("sel-wo-reply-model") as HTMLSelectElement | null;
          const eSel = $("sel-wo-reply-effort") as HTMLSelectElement | null;
          if (mSel) mSel.value = m;
          if (eSel) {
            const effList = getCodexEfforts(latestSnap, m, ef);
            eSel.innerHTML = renderEffortOptionsHtml(effList, ef, esc);
            eSel.value = ef;
          }
          showToast(`本工单已切换省额模型 ${m} · ${ef}（不改全局默认）`);
        } else if (action === "handoff-overseer") {
          const handoffText = `Codex 额度已耗尽，请由你（主控）直接接手工单 ${latestWo.id}（${latestWo.title}）的后续修改与验证，不要再派发 Codex。\n原目标：${latestWo.goal || latestWo.title}`;
          const linkedOv = latestSnap.overseerThreads?.find((t) => t.sessionId === latestWo.sessionId);
          if (linkedOv) {
            overseerDraftMode = false;
            selectedOverseerId = linkedOv.id;
            overseerDraftByThread.set(linkedOv.id, handoffText);
          } else {
            overseerDraftMode = true;
            overseerDraftByThread.set("__new__", handoffText);
          }
          renderedOverseerKey = null;
          switchTab("overseer");
          rerenderActiveFrontend();
          showToast("已切换到主控并填入接手指令，按 Enter 即可继续");
        } else if (action === "retry-now") {
          cancelResetRetry(woQKey);
          if (retryPrompt) void sendWorkOrderReply(wo.id, false, retryPrompt);
        } else if (action === "schedule-retry") {
          const resetAt = btn.dataset.qReset || "";
          if (resetAt && retryPrompt) {
            scheduleResetRetry(woQKey, resetAt, `${latestWo.id} · ${latestWo.title}`, () => {
              void sendWorkOrderReply(wo.id, false, retryPrompt);
            });
            showToast("已定时：额度重置后自动重试本轮");
            rerenderActiveFrontend();
          }
        } else if (action === "cancel-schedule") {
          cancelResetRetry(woQKey);
          showToast("已取消自动重试");
          rerenderActiveFrontend();
        } else if (action === "dismiss-warn") {
          if (btn.dataset.qDismiss) dismissQuotaWarning(btn.dataset.qDismiss);
          rerenderActiveFrontend();
        }
      });
    });
  }
}

async function sendWorkOrderReply(workOrderId: string, forceSteer = false, overridePrompt?: string): Promise<void> {
  if (replyingOrderId) return;
  const snap = currentSnapshot;
  const wo = snap?.workOrders?.find((o) => o.id === workOrderId);
  if (!snap || !wo) return;
  const inputEl = $("wo-reply-input") as HTMLTextAreaElement | null;
  const rawPrompt = (overridePrompt !== undefined ? overridePrompt : (inputEl?.value ?? composerDraftByOrder.get(workOrderId) ?? "")).trim();
  if (!rawPrompt) {
    showToast("请先输入追问或返工指令", true);
    inputEl?.focus();
    return;
  }
  const switchIntent = overridePrompt === undefined ? extractSwitchIntent(rawPrompt) : null;
  if (switchIntent) {
    composerDraftByOrder.set(workOrderId, "");
    if (inputEl) {
      inputEl.value = "";
      inputEl.style.height = "44px";
    }
    openClassicHandoffCard({
      slotEl: $("cl-wo-handoff"),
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
    composerDraftByOrder.set(workOrderId, "");
    if (inputEl) {
      inputEl.value = "";
      inputEl.style.height = "44px";
    }
    const linkedForBtw = wo.jobId ? snap.jobs.find((j) => j.jobId === wo.jobId) : undefined;
    getBtwDrawer().open(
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
  const woGKey = goalKeyForOrder(workOrderId);
  const slashGoal = extractSlashGoal(effectiveRaw);
  if (slashGoal) saveGoal(woGKey, { goal: slashGoal.goalText, criteria: [] });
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
      esc,
    });
    if (decision.kind === "cancel") return;
    if (decision.kind === "use-other") {
      await assignSharedThreadOwner({
        threadId: sharedGroup.threadId,
        workOrderId: decision.workOrderId,
        scope,
        activeSessionId,
        selectedJobId,
        callServer,
        onApplied: (s) => {
          if (s) applySnapshot(s);
        },
        showToast,
      });
      selectedOrderId = decision.workOrderId;
      renderedOrderKey = null;
      switchTab("orders");
      rerenderActiveFrontend();
      return;
    }
    claimThreadOwner = true;
    setLocalThreadOwner(sharedGroup.threadId, wo.id);
  }
  const activeGoal = isGoalEnabled(woGKey) ? getGoal(woGKey) : null;
  const prompt = activeGoal && linked?.status !== "running" ? wrapPromptWithGoal(cleanPrompt, activeGoal, "codex") : cleanPrompt;
  const sbSelect = $("sel-wo-reply-sandbox") as HTMLSelectElement | null;
  const requestedSandbox = (sbSelect?.value as SandboxLevel) || composerSandboxByOrder.get(wo.id) || linked?.sandbox || wo.sandbox;
  const requestedModel = ($("sel-wo-reply-model") as HTMLSelectElement | null)?.value.trim() || "";
  const requestedEffort = ($("sel-wo-reply-effort") as HTMLSelectElement | null)?.value.trim() || "";
  if (linked?.status === "running") {
    const qKey = queueKeyForOrder(workOrderId);
    composerDraftByOrder.set(workOrderId, "");
    if (inputEl) {
      inputEl.value = "";
      inputEl.style.height = "44px";
    }
    if (shouldForceSteer) {
      await steerQueueTarget(qKey, {
        draft: {
          prompt,
          sandbox: requestedSandbox,
          model: requestedModel || undefined,
          reasoningEffort: requestedEffort || undefined,
        },
      });
      return;
    }
    enqueueMessage(qKey, {
      prompt,
      sandbox: requestedSandbox,
      model: requestedModel || undefined,
      reasoningEffort: requestedEffort || undefined,
    });
    showToast(`已加入待发队列（第 ${getQueue(qKey).length} 条），本轮结束后自动发给 Codex`);
    renderedOrderKey = null;
    renderWorkOrderDetail(wo, snap, false);
    return;
  }
  const raiseCeilingIfNeeded = requestedSandbox !== "read-only" && snap.settings.sandbox === "read-only";

  replyingOrderId = workOrderId;
  const sendBtn = $("btn-wo-composer-send") as HTMLButtonElement | null;
  if (sendBtn) {
    sendBtn.disabled = true;
    sendBtn.textContent = "发送中…";
  }
  try {
    const next = await callServer<Snapshot>("app_reply_work_order", {
      session_id: wo.sessionId || activeSessionId,
      scope,
      selected_job_id: wo.jobId || selectedJobId || undefined,
      work_order_id: workOrderId,
      prompt,
      sandbox: requestedSandbox,
      ...(requestedModel ? { model: requestedModel } : {}),
      ...(requestedEffort ? { reasoning_effort: requestedEffort } : {}),
      ...(claimThreadOwner ? { claim_thread_owner: true } : {}),
      raiseCeilingIfNeeded,
    });
    composerDraftByOrder.set(workOrderId, "");
    if (inputEl) {
      inputEl.value = "";
      inputEl.style.height = "44px";
    }
    activeReviewSubtab = "summary";
    renderedOrderKey = null;
    if (next.selectedJob?.jobId) selectedJobId = next.selectedJob.jobId;
    applySnapshot(next);
    const scrollEl = document.querySelector<HTMLElement>(".wo-chat-scroll");
    if (scrollEl) scrollEl.scrollTop = scrollEl.scrollHeight;
    showToast(`已向 ${workOrderId} 发送追问`);
  } catch (err) {
    showToast(`追问失败: ${String(err)}`, true);
  } finally {
    replyingOrderId = null;
    if (currentSnapshot) {
      renderedOrderKey = null;
      renderWorkOrderDetail(currentSnapshot.workOrders.find((o) => o.id === selectedOrderId) || null, currentSnapshot, false);
    }
  }
}

function renderTasks(snap: Snapshot): void {
  const listEl = $("jobs-list");
  if (!snap.jobs.length) {
    listEl.innerHTML = `<div class="empty-state">当前没有 Codex 任务。<br/>在对话中直接点名 Codex 审方案、写代码或跑实验即可。</div>`;
    $("job-detail-container").innerHTML = "";
    return;
  }

  if (!selectedJobId || !snap.jobs.some((j) => j.jobId === selectedJobId)) {
    selectedJobId = snap.selectedJob?.jobId || snap.jobs[0].jobId;
  }

  listEl.innerHTML = snap.jobs
    .map((job) => {
      const sel = job.jobId === selectedJobId ? " selected" : "";
      return `
        <div class="item-row${sel}" data-job-id="${esc(job.jobId)}">
          <div class="item-row-top">
            <span class="item-title" title="${esc(job.title)}">${esc(job.title)}</span>
            <div class="row">
              ${
                job.status === "running"
                  ? `<span class="badge badge-sky badge-mono" data-live-since="${Date.parse(job.startedAt)}" data-live-prefix="⏱ ">⏱ ${fmtDurationMs(Date.now() - Date.parse(job.startedAt))}</span>`
                  : job.finishedAt
                    ? `<span class="badge badge-outline badge-mono">⏱ ${fmtDurationMs(Date.parse(job.finishedAt) - Date.parse(job.startedAt))}</span>`
                    : ""
              }
              <span class="badge ${statusBadgeClass(job.status)}">${esc(job.status)}</span>
            </div>
          </div>
          <div class="item-meta">
            ${job.workOrderId ? `<button type="button" class="badge badge-mono badge-sky job-wo-link" data-jump-wo="${esc(job.workOrderId)}" title="点击跳转到工单 ${esc(job.workOrderId)}">${esc(job.workOrderId)}</button>` : ""}
            <span class="badge badge-outline badge-mono">${esc(job.driver)}</span>
            <span class="badge badge-outline">${esc(job.sandbox)}</span>
            ${job.tokenUsage ? `<span class="badge badge-mono" title="${esc(fmtUsageTooltip(job.tokenUsage))}">${fmtTokens(job.tokenUsage.totalTokens)} tok</span>` : ""}
            ${job.whipCount > 0 ? `<span class="badge badge-amber">whip ×${job.whipCount}</span>` : ""}
            ${job.worktreePath ? `<span class="badge badge-sky">worktree</span>` : ""}
            <span class="grow truncate">${esc(job.agentName)}</span>
            <span>${fmtRelTime(job.updatedAt)}</span>
          </div>
        </div>
      `;
    })
    .join("");

  listEl.querySelectorAll<HTMLElement>("[data-jump-wo]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.dataset.jumpWo;
      if (id) jumpToWorkOrder(id);
    });
  });

  listEl.querySelectorAll<HTMLElement>("[data-job-id]").forEach((el) => {
    el.addEventListener("click", () => {
      selectedJobId = el.dataset.jobId || null;
      void fetchSnapshot(false);
    });
  });

  const detail: JobDetail | null =
    snap.selectedJob && snap.selectedJob.jobId === selectedJobId ? snap.selectedJob : null;
  renderJobDetail(detail);
}

function renderJobDetail(job: JobDetail | null): void {
  const host = $("job-detail-container");
  if (!job) {
    host.innerHTML = "";
    return;
  }

  let bodyHtml = "";
  if (activeJobSubtab === "overview") {
    bodyHtml = `
      <div class="card-body">
        ${
          job.indeterminateMutation
            ? `<div class="alert alert-rose">
                <div class="alert-title">注意：引擎中断状态不明确</div>
                <div>app-server 在 turn/start 后意外终止，工作区可能存在部分写入，未自动重放。请先检查 git status / diff。</div>
               </div>`
            : ""
        }
        ${
          job.sandboxDowngraded
            ? `<div class="alert alert-amber">
                <div class="alert-title">沙箱已按上限自动降级</div>
                <div>本次任务实际运行在 ${esc(job.sandbox)} 沙箱下。</div>
               </div>`
            : ""
        }
        ${
          job.critiqueExcerpt
            ? `<div class="critique-callout">
                <div class="critique-callout-head">
                  <span>⚠ Codex 风险质疑与分歧（主控需独立核实）</span>
                </div>
                ${renderMarkdown(job.critiqueExcerpt)}
               </div>`
            : ""
        }
        ${
          job.error
            ? `<div class="alert alert-rose"><div class="alert-title">错误</div><div class="mono">${esc(job.error)}</div></div>`
            : ""
        }
        ${renderTokenCardHtml(job.tokenUsage, `${job.workOrderId ? `${job.workOrderId} · ` : ""}本次任务 Token 消耗与上下文`)}
        <div>
          <span class="field-label">Codex 最终回复</span>
          <div class="prose-block">${
            job.lastResponse
              ? renderMarkdown(job.critiqueExcerpt ? stripCritiqueSection(job.lastResponse) || job.lastResponse : job.lastResponse)
              : esc(job.status === "running" ? "任务执行中..." : "(无回复文本)")
          }</div>
        </div>
        ${
          job.status !== "running"
            ? `<div>
                <span class="field-label">发回主控追问 / 抽鞭子返工</span>
                <textarea id="inp-whip-note" class="textarea" placeholder="写下你的复核意见或修改要求，发回主对话由主控斟酌后执行..."></textarea>
                <div class="row-between" style="margin-top:6px">
                  <span class="muted mono">${esc(job.jobId)}</span>
                  <button id="btn-send-whip" class="btn btn-primary btn-xs">发回主对话</button>
                </div>
               </div>`
            : ""
        }
      </div>
    `;
  } else if (activeJobSubtab === "trace") {
    const events = job.events || [];
    const jobStartMs = Date.parse(job.startedAt);
    const isRunning = job.status === "running";
    const endMs = isRunning ? Date.now() : Date.parse(job.finishedAt || job.updatedAt || job.startedAt);
    const totalMs = Math.max(1, Number.isFinite(endMs - jobStartMs) ? endMs - jobStartMs : 1);

    const parsed = events.map((ev, idx) => {
      const tsMs = Date.parse(ev.ts);
      const safeTs = Number.isFinite(tsMs) ? tsMs : jobStartMs;
      const offsetMs = Math.max(0, safeTs - jobStartMs);
      const nextTs = idx < events.length - 1 ? Date.parse(events[idx + 1].ts) : endMs;
      const safeNext = Number.isFinite(nextTs) ? nextTs : safeTs;
      const stepMs = Math.max(0, safeNext - safeTs);
      const isLiveStep = isRunning && idx === events.length - 1;
      return { ev, safeTs, offsetMs, stepMs, isLiveStep };
    });

    bodyHtml = `
      <div class="card-body">
        <div class="trace-summary">
          <div class="row">
            <span class="badge ${isRunning ? "badge-sky" : "badge-emerald"}">${isRunning ? "实时计时中" : "已结束"}</span>
            <span class="trace-elapsed"${isRunning ? ` data-live-since="${jobStartMs}" data-live-prefix="总耗时 "` : ""}>总耗时 ${fmtDurationMs(totalMs)}</span>
          </div>
          <div class="muted mono">${fmtWallClock(job.startedAt)} → ${isRunning ? "进行中" : fmtWallClock(job.finishedAt || job.updatedAt)} · ${events.length} 步</div>
        </div>
        ${
          parsed.length
            ? `<div class="trace-timeline">
                ${parsed
                  .map(({ ev, safeTs, offsetMs, stepMs, isLiveStep }) => {
                    const pct = Math.min(100, Math.max(4, Math.round((stepMs / totalMs) * 100)));
                    const isSlow = !isLiveStep && stepMs >= 15_000;
                    const deltaCls = isLiveStep ? "trace-delta live" : isSlow ? "trace-delta slow" : "trace-delta";
                    const barCls = isLiveStep ? "trace-bar-fill live" : isSlow ? "trace-bar-fill slow" : "trace-bar-fill";
                    return `
                    <div class="trace-node">
                      <span class="trace-dot type-${esc(ev.type)}${isLiveStep ? " active" : ""}"></span>
                      <div class="trace-node-head">
                        <span class="trace-offset">${fmtOffsetMs(offsetMs)}</span>
                        <span class="badge badge-outline badge-mono">${esc(ev.type)}</span>
                        <span class="${deltaCls}"${isLiveStep ? ` data-live-since="${safeTs}" data-live-prefix="进行中 "` : ""}>${isLiveStep ? `进行中 ${fmtDurationMs(stepMs)}` : `耗时 ${fmtDurationMs(stepMs)}`}</span>
                        <span class="trace-wall">${fmtWallClock(ev.ts)}</span>
                      </div>
                      <div class="trace-text">${esc(ev.text)}</div>
                      <div class="trace-bar-track" title="该步骤占总耗时约 ${pct}%">
                        <div class="${barCls}" style="width:${pct}%"></div>
                      </div>
                    </div>`;
                  })
                  .join("")}
              </div>`
            : `<div class="empty-state">暂无执行事件</div>`
        }
      </div>
    `;
  } else if (activeJobSubtab === "prompts") {
    const prompts = job.prompts || [];
    bodyHtml = `
      <div class="card-body">
        ${
          prompts.length
            ? prompts
                .map(
                  (p) => `
                  <div class="turn-card">
                    <div class="turn-header">
                      <span class="badge badge-outline">${p.whipCount === 0 ? "初始派活" : `Whip #${p.whipCount}`}</span>
                      <span>${fmtRelTime(p.ts)}</span>
                    </div>
                    <div class="turn-text">${esc(p.text)}</div>
                  </div>`
                )
                .join("")
            : `<div class="empty-state">暂无派活指令记录</div>`
        }
      </div>
    `;
  } else if (activeJobSubtab === "diff") {
    const files = job.changedFiles || [];
    bodyHtml = `
      <div class="card-body">
        ${job.worktreePath ? `<div class="muted mono">worktree: ${esc(job.worktreePath)}</div>` : ""}
        ${
          files.length
            ? `<div class="row-wrap">${files
                .map((f) => `<span class="badge badge-mono">${esc(f.status)} ${esc(f.path)}</span>`)
                .join("")}</div>`
            : ""
        }
        ${job.diffStat ? `<div class="mono-block">${esc(job.diffStat)}</div>` : ""}
        ${
          job.diffText
            ? `<div class="mono-block">${renderDiffHtml(job.diffText)}</div>`
            : `<div class="empty-state">暂无代码变更 Diff</div>`
        }
      </div>
    `;
  }

  host.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div class="grow" style="min-width:0">
          <div class="card-title truncate">${esc(job.title)}</div>
          <div class="card-subtitle mono truncate">${esc(job.cwd)}</div>
        </div>
        <div class="row">
          <button id="btn-open-job-terminal" class="btn btn-xs" title="按设置中的模式打开独立终端">终端 / Codex</button>
          ${
            job.status === "running"
              ? `<button id="btn-abort-job" class="btn btn-xs btn-destructive">急停</button>`
              : `<button id="btn-delete-job" class="btn btn-xs btn-ghost">删除</button>`
          }
        </div>
      </div>
      <div class="subtabs">
        <button class="subtab ${activeJobSubtab === "overview" ? "active" : ""}" data-subtab="overview">概览与质疑</button>
        <button class="subtab ${activeJobSubtab === "trace" ? "active" : ""}" data-subtab="trace">轨迹 (${job.events?.length || 0})</button>
        <button class="subtab ${activeJobSubtab === "prompts" ? "active" : ""}" data-subtab="prompts">指令 (${job.prompts?.length || 0})</button>
        <button class="subtab ${activeJobSubtab === "diff" ? "active" : ""}" data-subtab="diff">Diff (${job.changedFiles?.length || 0})</button>
      </div>
      ${bodyHtml}
    </div>
  `;

  host.querySelectorAll<HTMLButtonElement>("[data-subtab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeJobSubtab = btn.dataset.subtab as typeof activeJobSubtab;
      renderJobDetail(job);
      if (activeJobSubtab==="diff") void fetchSnapshot(false);
    });
  });

  $("btn-open-job-terminal")?.addEventListener("click", () => {
    void openTerminal({ job_id: job.jobId });
  });

  $("btn-abort-job")?.addEventListener("click", async () => {
    try {
      const snap = await callServer<Snapshot>("app_abort_job", {
        job_id: job.jobId,
        session_id: scope === "all" ? job.sessionId : activeSessionId,
      });
      applySnapshot(snap);
      showToast("已发送中止信号");
    } catch (err) {
      showToast(String(err), true);
    }
  });

  $("btn-delete-job")?.addEventListener("click", async () => {
    try {
      const snap = await callServer<Snapshot>("app_delete_job", {
        job_id: job.jobId,
        session_id: scope === "all" ? job.sessionId : activeSessionId,
      });
      selectedJobId = null;
      applySnapshot(snap);
      showToast("已删除任务记录");
    } catch (err) {
      showToast(String(err), true);
    }
  });

  $("btn-send-whip")?.addEventListener("click", async () => {
    const note = ($("inp-whip-note") as HTMLTextAreaElement)?.value.trim();
    if (!note) return;
    const msg = `请核实并酌情对 Codex 任务 ${job.jobId}（${job.title}）执行追问/返工：\n${note}`;
    await sendToChatOrCopy(msg);
  });
}

async function loadLocalSessions(): Promise<void> {
  const query = ($("inp-history-query") as HTMLInputElement).value.trim() || undefined;
  const cwdContains = ($("inp-history-cwd") as HTMLInputElement).value.trim() || undefined;
  try {
    const res = await callServer<{ sessions: LocalSessionSummary[]; sourceInfo: LocalSessionSourceInfo }>(
      "app_list_local_sessions",
      { query, cwd_contains: cwdContains, limit: 25 }
    );
    localSessions = res.sessions || [];
    localSourceInfo = res.sourceInfo || null;
    renderLocalSessions();
  } catch (err) {
    showToast(`读取本地历史失败: ${String(err)}`, true);
  }
}

function getThreadLease(threadId?: string): ThreadLease | undefined {
  if (!threadId) return undefined;
  return currentSnapshot?.activeThreadLeases?.find((l) => l.threadId === threadId);
}

function formatLeaseTag(lease: ThreadLease): string {
  const who = lease.kind === "terminal_tui" ? "终端占用中" : "任务运行中";
  return `🔒 ${who} (PID ${lease.ownerPid})`;
}

function renderRecentCwds(): void {
  const host = $("dispatch-recent-cwds");
  if (!host) return;
  const seen = new Set<string>();
  const add = (dir?: string) => {
    const clean = dir?.trim();
    if (!clean) return;
    const key = clean.replace(/[\\/]+$/, "").toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push(clean);
  };
  const dirs: string[] = [];
  for (const j of currentSnapshot?.jobs || []) add(j.cwd);
  for (const wo of currentSnapshot?.workOrders || []) add(wo.cwd);
  for (const s of dispatchThreads) add(s.cwd);
  for (const s of localSessions) add(s.cwd);

  const top = dirs.slice(0, 6);
  host.innerHTML = top.length
    ? top
        .map((d) => `<button type="button" class="cwd-chip" data-pick-cwd="${esc(d)}" title="${esc(d)}">${esc(d)}</button>`)
        .join("")
    : "";
  host.querySelectorAll<HTMLButtonElement>("[data-pick-cwd]").forEach((btn) => {
    btn.addEventListener("click", () => {
      ($("inp-dispatch-cwd") as HTMLInputElement).value = btn.dataset.pickCwd || "";
      if (dispatchMode === "resume") renderDispatchThreads();
    });
  });
}

function renderDispatchSelectedInfo(): void {
  const infoEl = $("dispatch-selected-thread-info");
  const runBtn = $("btn-dispatch-run") as HTMLButtonElement | null;
  const termBtn = $("btn-dispatch-terminal") as HTMLButtonElement | null;
  if (!infoEl) return;

  if (dispatchMode === "new") {
    infoEl.textContent = "";
    if (runBtn) runBtn.disabled = false;
    if (termBtn) {
      termBtn.disabled = false;
      termBtn.textContent = "在终端新建 Codex";
    }
    return;
  }

  if (!dispatchSelectedThread) {
    infoEl.textContent = "请先从上方列表选择一个空闲的本地 Codex 对话。";
    if (runBtn) runBtn.disabled = false;
    if (termBtn) {
      termBtn.disabled = false;
      termBtn.textContent = "在终端启动 Resume";
    }
    return;
  }

  const lease = getThreadLease(dispatchSelectedThread.id);
  if (lease) {
    infoEl.textContent = `${formatLeaseTag(lease)} — 该对话正被占用，请换选其他对话或等待释放。`;
    if (runBtn) runBtn.disabled = true;
    if (termBtn) termBtn.disabled = true;
  } else {
    infoEl.textContent = `已选 Resume：${dispatchSelectedThread.id.slice(0, 14)}…（原目录：${dispatchSelectedThread.cwd || "未知"}；下方可指定任意干活目录）`;
    if (runBtn) runBtn.disabled = false;
    if (termBtn) {
      termBtn.disabled = false;
      termBtn.textContent = "在终端启动 Resume";
    }
  }
}

function renderDispatchThreads(): void {
  const host = $("dispatch-thread-list");
  if (!host) return;
  const q = ($("inp-dispatch-thread-search") as HTMLInputElement | null)?.value.trim().toLowerCase() || "";
  const preferredCwd = ($("inp-dispatch-cwd") as HTMLInputElement | null)?.value.trim() || "";
  const filtered = dispatchThreads.filter((s) => {
    if (!q) return true;
    return [s.title, s.id, s.cwd].some((v) => (v || "").toLowerCase().includes(q));
  });

  if (!filtered.length) {
    host.innerHTML = `<div class="muted" style="padding:10px;text-align:center">未找到可续接的本地 Codex 对话</div>`;
    renderDispatchSelectedInfo();
    return;
  }

  const groups = groupByFolder(
    filtered,
    (s) => s.cwd,
    (s) => s.updatedAt,
    preferredCwd
  );

  host.innerHTML = groups
    .map((grp, grpIdx) => {
      const hasSelected = grp.items.some((s) => dispatchSelectedThread?.id === s.id);
      const lockedCount = grp.items.filter((s) => Boolean(getThreadLease(s.id))).length;
      const isOpen = isFolderGroupOpen("dispatch", grp, grpIdx, hasSelected || grp.isPreferred, Boolean(q));
      const itemsHtml = grp.items
        .map((s) => {
          const lease = getThreadLease(s.id);
          const boundOrders = currentSnapshot ? findOrdersUsingThread(currentSnapshot, s.id) : [];
          const isSelected = dispatchSelectedThread?.id === s.id;
          const cls = `dispatch-thread-item${isSelected ? " selected" : ""}${lease ? " locked" : ""}`;
          return `
            <div class="${cls}" data-disp-thread="${esc(s.id)}" title="${lease ? esc(formatLeaseTag(lease)) : esc(s.cwd || s.id)}">
              <div class="row-between" style="gap:6px">
                <span class="truncate" style="font-size:12.5px;font-weight:600">${esc(s.title || s.id)}</span>
                ${
                  lease
                    ? `<span class="badge badge-rose" style="font-size:10.5px;padding:0 6px">${esc(formatLeaseTag(lease))}</span>`
                    : boundOrders.length
                      ? `<span class="badge badge-amber" style="font-size:10.5px;padding:0 6px">已绑 ${esc(boundOrders.map((o) => o.id).slice(0, 2).join("/"))}</span>`
                      : `<span class="badge badge-emerald" style="font-size:10.5px;padding:0 6px">空闲</span>`
                }
              </div>
              <div class="row-between muted mono" style="font-size:11px;gap:6px">
                <span class="truncate">${esc(s.id.slice(0, 14))}…</span>
                <span style="flex:0 0 auto">${fmtRelTime(s.updatedAt)}</span>
              </div>
            </div>
          `;
        })
        .join("");

      return `
        <details class="folder-group folder-group-compact" data-folder-key="${esc(grp.key)}"${isOpen ? " open" : ""}>
          <summary class="folder-group-head" title="${esc(grp.path)}">
            <span class="folder-caret">▸</span>
            ${FOLDER_ICON_SVG}
            <span class="folder-name truncate">${esc(grp.name)}</span>
            ${grp.isPreferred ? `<span class="badge badge-sky" style="font-size:10px;padding:0 5px;line-height:16px">当前目录</span>` : ""}
            ${lockedCount ? `<span class="badge badge-rose" style="font-size:10px;padding:0 5px;line-height:16px">🔒 ${lockedCount}</span>` : ""}
            <span class="folder-path-hint mono truncate">${grp.key !== "__unknown__" ? esc(grp.path) : ""}</span>
            <span class="folder-count">${grp.items.length}</span>
          </summary>
          <div class="folder-group-body">${itemsHtml}</div>
        </details>
      `;
    })
    .join("");

  bindFolderGroupToggles(host, "dispatch");

  host.querySelectorAll<HTMLElement>("[data-disp-thread]").forEach((el) => {
    el.addEventListener("click", () => {
      const id = el.dataset.dispThread;
      if (!id) return;
      const lease = getThreadLease(id);
      if (lease) {
        showToast(`${formatLeaseTag(lease)}，不可重复占用同一对话`, true);
        return;
      }
      const found = dispatchThreads.find((t) => t.id === id) || null;
      dispatchSelectedThread = found;
      if (found?.cwd) {
        ($("inp-dispatch-cwd") as HTMLInputElement).value = found.cwd;
      }
      renderDispatchThreads();
    });
  });

  renderDispatchSelectedInfo();
}

async function loadDispatchThreads(cwdContains?: string): Promise<void> {
  const host = $("dispatch-thread-list");
  if (host) host.innerHTML = `<div class="muted" style="padding:10px;text-align:center">正在加载本地 Codex 对话...</div>`;
  try {
    const res = await callServer<{ sessions: LocalSessionSummary[]; sourceInfo: LocalSessionSourceInfo }>(
      "app_list_local_sessions",
      { cwd_contains: cwdContains || undefined, limit: 100 }
    );
    dispatchThreads = (res.sessions || []).filter((s) => s.available);
    renderRecentCwds();
    renderDispatchThreads();
  } catch (err) {
    if (host) host.innerHTML = `<div class="alert alert-rose">${esc(String(err))}</div>`;
  }
}

function setDispatchMode(mode: "new" | "resume"): void {
  dispatchMode = mode;
  $("btn-disp-mode-new").classList.toggle("active", mode === "new");
  $("btn-disp-mode-resume").classList.toggle("active", mode === "resume");
  $("dispatch-resume-panel").classList.toggle("hidden", mode !== "resume");
  $("btn-dispatch-filter-cwd").style.display = mode === "resume" ? "inline-flex" : "none";
  if (mode === "resume" && dispatchThreads.length === 0) {
    void loadDispatchThreads();
  } else {
    renderDispatchThreads();
  }
}

function openDispatchStudio(opts: { mode?: "new" | "resume"; thread?: LocalSessionSummary; cwd?: string } = {}): void {
  const drawer = $("dispatch-drawer");
  drawer.classList.remove("hidden");
  $("settings-drawer").classList.add("hidden");
  $("token-drawer").classList.add("hidden");

  const defaultSandbox = currentSnapshot?.settings.sandbox || "read-only";
  ($("sel-dispatch-sandbox") as HTMLSelectElement).value = defaultSandbox;
  ($("chk-dispatch-worktree") as HTMLInputElement).checked = defaultSandbox !== "read-only";

  const dispModelSel = $("sel-dispatch-model") as HTMLSelectElement | null;
  const dispEffSel = $("sel-dispatch-effort") as HTMLSelectElement | null;
  if (dispModelSel && dispEffSel) {
    const defModel = currentSnapshot?.settings.model || "";
    const defEff = currentSnapshot?.settings.reasoningEffort || "high";
    const models = getCodexModels(currentSnapshot, defModel);
    const efforts = getCodexEfforts(currentSnapshot, defModel, defEff);
    dispModelSel.innerHTML = renderModelOptionsHtml(models, defModel, "Codex 默认模型", esc);
    dispEffSel.innerHTML = renderEffortOptionsHtml(efforts, defEff, esc);
  }
  const dispOvSel = $("sel-dispatch-overseer") as HTMLSelectElement | null;
  if (dispOvSel) {
    const ovList = currentSnapshot?.overseerThreads || [];
    const curSelOv = selectedOverseerId && ovList.some((t) => t.id === selectedOverseerId) ? selectedOverseerId : "";
    const optsHtml = [
      `<option value="__none__">独立工单（不连主控对话）</option>`,
      `<option value="__new__">+ 新建主控对话并连接</option>`,
      ...(ovList.length
        ? [
            `<optgroup label="绑定到已有主控对话">${ovList
              .slice(0, 15)
              .map(
                (t) =>
                  `<option value="${esc(t.id)}"${t.id === curSelOv ? " selected" : ""}>${esc(t.id)} · ${esc(t.title.slice(0, 32))}</option>`
              )
              .join("")}</optgroup>`,
          ]
        : []),
    ];
    dispOvSel.innerHTML = optsHtml.join("");
  }

  const cwdInput = $("inp-dispatch-cwd") as HTMLInputElement;
  if (opts.cwd) {
    cwdInput.value = opts.cwd;
  } else if (!cwdInput.value.trim()) {
    cwdInput.value = currentSnapshot?.jobs?.[0]?.cwd || currentSnapshot?.workOrders?.[0]?.cwd || "";
  }

  if (opts.thread) {
    dispatchSelectedThread = opts.thread;
    if (!dispatchThreads.some((t) => t.id === opts.thread!.id)) {
      dispatchThreads = [opts.thread, ...dispatchThreads];
    }
    if (opts.thread.cwd && !opts.cwd) cwdInput.value = opts.thread.cwd;
  }

  renderRecentCwds();
  setDispatchMode(opts.mode || (opts.thread ? "resume" : "new"));
}

function renderLocalSessions(): void {
  const infoEl = $("history-source-info");
  if (localSourceInfo) {
    infoEl.textContent = `${localSourceInfo.codexHome} · 索引 ${localSourceInfo.indexEntries} 条${
      localSourceInfo.usedFallbackScan ? " (目录扫描兜底)" : ""
    }${localSourceInfo.warning ? ` · ${localSourceInfo.warning}` : ""}`;
  }

  const listEl = $("history-list");
  if (!localSessions.length) {
    listEl.innerHTML = `<div class="empty-state">未找到匹配的本地 Codex 对话</div>`;
    return;
  }

  const filterCwd = ($("inp-history-cwd") as HTMLInputElement | null)?.value.trim() || "";
  const queryActive = Boolean(($("inp-history-query") as HTMLInputElement | null)?.value.trim() || filterCwd);
  const histGroups = groupByFolder(
    localSessions,
    (s) => s.cwd,
    (s) => s.updatedAt,
    filterCwd
  );

  listEl.innerHTML = histGroups
    .map((grp, grpIdx) => {
      const hasSelected = grp.items.some((s) => s.id === selectedLocalThreadId);
      const lockedInGrp = grp.items.filter((s) => Boolean(getThreadLease(s.id))).length;
      const isOpen = isFolderGroupOpen("history", grp, grpIdx, hasSelected, queryActive);
      const itemsHtml = grp.items
        .map((s) => {
          const sel = s.id === selectedLocalThreadId ? " selected" : "";
          const lease = getThreadLease(s.id);
          return `
            <div class="rail-entry">
            <div class="item-row${sel}" data-local-id="${esc(s.id)}">
              <div class="item-row-top">
                <span class="item-title" title="${esc(s.title)}">${esc(s.title || s.id)}</span>
                <div class="row" style="gap:4px">
                  ${lease ? `<span class="badge badge-rose" style="font-size:10.5px; padding:0 5px" title="${esc(formatLeaseTag(lease))}">🔒</span>` : ""}
                  <span class="badge ${s.available ? "badge-emerald" : "badge-amber"}" style="font-size:10.5px; padding:0 6px">${s.available ? "可读" : "缺失"}</span>
                </div>
              </div>
              <div class="item-meta">
                <span class="mono">${esc(s.id.slice(0, 10))}…</span>
                ${s.cliVersion ? `<span class="badge badge-outline badge-mono" style="font-size:10.5px; padding:0 5px">v${esc(s.cliVersion)}</span>` : ""}
                <span>${fmtBytes(s.fileSizeBytes)}</span>
                <span class="grow"></span>
                <span>${fmtRelTime(s.updatedAt)}</span>
              </div>
            </div>
            ${isDesktopMode ? removalButton("codex",esc(s.id),esc(s.title || s.id)) : ""}
            </div>
          `;
        })
        .join("");

      return `
        <details class="folder-group" data-folder-key="${esc(grp.key)}"${isOpen ? " open" : ""}>
          <summary class="folder-group-head" title="${esc(grp.path)}">
            <span class="folder-caret">▸</span>
            ${FOLDER_ICON_SVG}
            <span class="folder-name truncate">${esc(grp.name)}</span>
            ${lockedInGrp ? `<span class="badge badge-rose" style="font-size:10px; padding:0 5px; line-height:16px">🔒 ${lockedInGrp}</span>` : ""}
            <span class="folder-count">${grp.items.length}</span>
          </summary>
          <div class="folder-group-body">${itemsHtml}</div>
        </details>
      `;
    })
    .join("");

  bindFolderGroupToggles(listEl, "history");

  listEl.querySelectorAll<HTMLElement>("[data-local-id]").forEach((el) => {
    el.addEventListener("click", () => {
      const id = el.dataset.localId;
      if (id) void readLocalSession(id);
    });
  });
}

async function readLocalSession(threadId: string): Promise<void> {
  selectedLocalThreadId = threadId;
  renderLocalSessions();
  const host = $("history-detail-container");
  host.innerHTML = `<div class="empty-state">正在流式读取对话摘要...</div>`;
  try {
    localSessionDetail = await callServer<LocalSessionDetail>("app_read_local_session", {
      thread_id: threadId,
      tail_turns: 14,
      include_tools: false,
    });
    renderLocalSessionDetail();
  } catch (err) {
    host.innerHTML = `<div class="alert alert-rose"><div class="alert-title">读取失败</div><div>${esc(String(err))}</div></div>`;
  }
}

function renderLocalSessionDetail(): void {
  const host = $("history-detail-container");
  const d = localSessionDetail;
  if (!d) {
    host.innerHTML = "";
    return;
  }

  const lease = getThreadLease(d.id);
  const locked = Boolean(lease);
  host.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div class="grow" style="min-width:0">
          <div class="card-title truncate">${esc(d.title || d.id)}</div>
          <div class="card-subtitle mono truncate">${esc(d.id)} · ${d.totalTurnsFound} turns${d.truncated ? " (已截断)" : ""}</div>
        </div>
        ${lease ? `<span class="badge badge-rose" title="${esc(formatLeaseTag(lease))}">🔒 占用中</span>` : ""}
      </div>
      <div class="card-body">
        ${
          lease
            ? `<div class="alert alert-rose"><div class="alert-title">${esc(formatLeaseTag(lease))}</div><div>同一 Codex 对话同时只能由一个实例执行。请先等待其完成或关闭对应终端窗口。</div></div>`
            : ""
        }
        <div class="row-wrap">
          <button id="btn-dispatch-from-local" class="btn btn-xs btn-primary" ${locked || d.lookupStatus === "missing_file" ? "disabled" : ""}>直接续接派活</button>
          <button id="btn-open-local-terminal" class="btn btn-xs" ${locked || d.lookupStatus === "missing_file" ? "disabled" : ""} title="在独立终端直接运行 codex resume 打开日常界面">在终端打开 Codex</button>
          <button id="btn-import-local" class="btn btn-xs btn-ghost">让主控读取此对话</button>
          <button id="btn-resume-local" class="btn btn-xs btn-ghost">复制续接指令</button>
        </div>
        ${renderTokenCardHtml(d.tokenUsage, "本地会话累计 Token")}
        ${
          d.parseWarnings.length
            ? `<div class="alert alert-amber"><div class="alert-title">解析提示</div><div>${esc(d.parseWarnings.join("; "))}</div></div>`
            : ""
        }
        ${
          d.turns.length
            ? d.turns
                .map(
                  (t) => `
                  <div class="turn-card role-${esc(t.role)}">
                    <div class="turn-header">
                      <span class="badge badge-outline">${esc(t.author || t.role)}</span>
                      <span>${fmtRelTime(t.ts)}</span>
                    </div>
                    <div class="turn-text">${esc(t.text)}</div>
                  </div>`
                )
                .join("")
            : `<div class="empty-state">未提取到可读对话轮次 (${esc(d.lookupStatus)})</div>`
        }
      </div>
    </div>
  `;

  $("btn-import-local")?.addEventListener("click", () => {
    void sendToChatOrCopy(
      `请使用 codex_read_local_session(thread_id="${d.id}") 读取我本地的 Codex 历史对话（${d.title}），梳理其核心结论与待决问题，不要直接改文件。`
    );
  });
  $("btn-resume-local")?.addEventListener("click", () => {
    void sendToChatOrCopy(
      `请先只读核查本地 Codex 历史对话 ${d.id}（${d.title}），若确认上下文合适，再用 codex_dispatch(resume_local_thread_id="${d.id}", sandbox="read-only") 续接该线程。`
    );
  });
  $("btn-dispatch-from-local")?.addEventListener("click", () => {
    openDispatchStudio({
      mode: "resume",
      thread: {
        id: d.id,
        title: d.title,
        updatedAt: d.updatedAt,
        cwd: d.cwd,
        cliVersion: d.cliVersion,
        source: d.source,
        available: d.lookupStatus === "found",
        lookupStatus: d.lookupStatus,
      },
      cwd: d.cwd,
    });
  });
  $("btn-open-local-terminal")?.addEventListener("click", async () => {
    await openTerminal({ thread_id: d.id, cwd: d.cwd, mode: "tui-only" });
    void fetchSnapshot(true);
  });
}

function renderBoard(snap: Snapshot): void {
  const board = snap.board;
  $("board-gap-alert").style.display = board?.gap ? "flex" : "none";
  $("board-seq").textContent = `seq ${board?.seq ?? 0}`;

  const pinsEl = $("board-pins");
  if (!board || !board.pins.length) {
    pinsEl.innerHTML = `<div class="empty-state">暂无置顶契约</div>`;
  } else {
    pinsEl.innerHTML = board.pins
      .map(
        (p) => `
        <div class="turn-card">
          <div class="row-between">
            <span class="badge badge-mono">${esc(p.key)}</span>
            <div class="row">
              <span class="muted">${esc(p.updatedBy)}</span>
              <button class="btn btn-xs btn-ghost" data-unpin="${esc(p.key)}">移除</button>
            </div>
          </div>
          <div style="font-weight:600;font-size:12px">${esc(p.title)}</div>
          <div class="turn-text">${esc(p.content)}</div>
        </div>`
      )
      .join("");
    pinsEl.querySelectorAll<HTMLButtonElement>("[data-unpin]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!activeSessionId) return;
        try {
          const next = await callServer<Snapshot>("app_board_unpin", {
            session_id: activeSessionId,
            key: btn.dataset.unpin,
          });
          applySnapshot(next);
          showToast("已移除置顶");
        } catch (err) {
          showToast(String(err), true);
        }
      });
    });
  }

  const msgsEl = $("board-messages");
  if (!board || !board.messages.length) {
    msgsEl.innerHTML = `<div class="empty-state">暂无黑板留言</div>`;
  } else {
    msgsEl.innerHTML = board.messages
      .map((m) => {
        const badgeCls =
          m.type === "critique" || m.type === "question"
            ? "badge-amber"
            : m.type === "blocker"
              ? "badge-rose"
              : m.type === "handoff"
                ? "badge-emerald"
                : "badge-outline";
        return `
          <div class="turn-card">
            <div class="turn-header">
              <div class="row">
                <span class="badge ${badgeCls}">${esc(m.type)}</span>
                <span class="mono">${esc(m.from)} → @${esc(m.to)}</span>
              </div>
              <span>#${m.seq} · ${fmtRelTime(m.ts)}</span>
            </div>
            <div class="turn-text">${esc(m.body)}</div>
          </div>`;
      })
      .join("");
  }

  const toSel = $("sel-board-to") as HTMLSelectElement;
  const targets = Array.from(new Set(["overseer", "all", ...(snap.boardAgentNames || [])]));
  toSel.innerHTML = targets.map((t) => `<option value="${esc(t)}">@${esc(t)}</option>`).join("");
}

async function loadReverseLogs(): Promise<void> {
  try {
    const res = await callServer<{ entries: ReverseCallRecord[]; total: number }>("app_list_reverse_logs", {
      limit: 40,
    });
    reverseLogs = res.entries || [];
    renderReverseLogs();
  } catch (err) {
    showToast(`读取反向日志失败: ${String(err)}`, true);
  }
}

function renderReverseLogs(): void {
  const host = $("reverse-list");
  if (!reverseLogs.length) {
    host.innerHTML = `<div class="empty-state">尚无 Codex → Antigravity 反向咨询记录</div>`;
    return;
  }

  host.innerHTML = reverseLogs
    .map(
      (r) => `
      <div class="card">
        <div class="card-header">
          <div class="row">
            <span class="badge ${statusBadgeClass(r.status)}">${esc(r.status)}</span>
            <span class="badge badge-outline badge-mono">hop ${r.hopDepth}</span>
            <span class="muted">${r.durationMs}ms</span>
          </div>
          <span class="muted">${fmtRelTime(r.ts)}</span>
        </div>
        <div class="card-body">
          ${r.conversationId ? `<div class="muted mono">conv: ${esc(r.conversationId)}</div>` : ""}
          <div class="turn-text"><strong>Ask:</strong> ${esc(r.promptPreview)}</div>
          ${r.replyPreview ? `<div class="prose-block">${esc(r.replyPreview)}</div>` : ""}
          ${r.error ? `<div class="alert alert-rose"><div class="mono">${esc(r.error)}</div></div>` : ""}
        </div>
      </div>`
    )
    .join("");
}

function frictionCategoryLabel(cat: string): string {
  const map: Record<string, string> = {
    work_order_gate: "工单门禁",
    sandbox_downgrade: "沙箱降级",
    engine_fallback: "引擎降级",
    sync_wait_timeout: "等待超时",
    turn_failure: "失败/中断",
    rework_whip: "多次返工",
    thread_lock_unload: "线程锁/卸载",
    terminal_launch: "终端拉起",
    worktree_issue: "Worktree 异常",
    reverse_bridge: "反向咨询",
    local_history: "本地历史",
    manual_note: "人工记录",
  };
  return map[cat] || cat;
}

function frictionSeverityBadge(sev: string): string {
  if (sev === "high") return "badge-rose";
  if (sev === "medium") return "badge-amber";
  return "badge-outline";
}

function frictionStatusBadge(status: string): { cls: string; label: string } {
  if (status === "resolved") return { cls: "badge-emerald", label: "已优化" };
  if (status === "dismissed") return { cls: "badge-outline", label: "已忽略" };
  return { cls: "badge-amber", label: "待优化" };
}

function renderFrictions(snap: Snapshot): void {
  const all = snap.frictions || [];
  const editingInside = Boolean(
    document.activeElement && $("friction-list").contains(document.activeElement)
  );
  const openCount = all.filter((f) => f.status === "open").length;
  $("friction-summary-info").textContent = all.length
    ? `共 ${all.length} 条记录 · 待优化 ${openCount} 条 · 按频次定位最卡环节`
    : "自动采集降级/超时/返工/报错，也支持人工补录";

  const bucketCounts = new Map<string, { total: number; open: number }>();
  for (const r of all) {
    const cur = bucketCounts.get(r.category) || { total: 0, open: 0 };
    cur.total += 1;
    if (r.status === "open") cur.open += 1;
    bucketCounts.set(r.category, cur);
  }
  const topBuckets = [...bucketCounts.entries()]
    .sort((a, b) => b[1].open - a[1].open || b[1].total - a[1].total)
    .slice(0, 5);
  $("friction-summary").innerHTML = topBuckets
    .map(([cat, stat]) => {
      const cls = stat.open > 0 ? "badge-amber" : "badge-outline";
      return `<span class="badge ${cls}">${esc(frictionCategoryLabel(cat))} ×${stat.total}${stat.open > 0 ? ` (${stat.open}待办)` : ""}</span>`;
    })
    .join("");

  if (editingInside) return;

  const filtered = all.filter((r) => {
    if (frictionFilter === "open") return r.status === "open";
    if (frictionFilter === "high") return r.severity === "high";
    return true;
  });

  const listEl = $("friction-list");
  if (!filtered.length) {
    listEl.innerHTML = `<div class="empty-state">${all.length ? "当前筛选下无卡顿记录" : "尚无卡顿记录 — 执行很丝滑，或点击“+ 记一条”记录体验痛点"}</div>`;
    return;
  }

  listEl.innerHTML = filtered
    .map((r) => {
      const st = frictionStatusBadge(r.status);
      return `
        <div class="card">
          <div class="card-header">
            <div class="row-wrap">
              <span class="badge mono">${esc(r.id)}</span>
              <span class="badge ${st.cls}">${esc(st.label)}</span>
              <span class="badge ${frictionSeverityBadge(r.severity)}">${esc(r.severity)}</span>
              <span class="badge badge-outline">${esc(frictionCategoryLabel(r.category))}</span>
              <span class="badge badge-outline badge-mono">${esc(r.phase)}</span>
            </div>
            <span class="muted">${r.durationMs !== undefined ? `${fmtDurationMs(r.durationMs)} · ` : ""}${fmtRelTime(r.ts)}</span>
          </div>
          <div class="card-body">
            <div style="font-weight:600;font-size:13px">${esc(r.summary)}</div>
            ${r.detail ? `<div class="prose-block">${esc(r.detail)}</div>` : ""}
            ${r.suggestion ? `<div class="alert alert-amber"><div class="alert-title">建议优化</div><div>${esc(r.suggestion)}</div></div>` : ""}
            ${r.resolutionNote ? `<div class="alert alert-emerald"><div class="alert-title">已处理说明</div><div>${esc(r.resolutionNote)}</div></div>` : ""}
            ${
              r.status === "open"
                ? `<input class="input" data-fr-note="${esc(r.id)}" placeholder="可选：记录根因或优化措施备注..." />`
                : ""
            }
            <div class="row-between">
              <div class="row">
                ${r.jobId ? `<button class="btn btn-xs" data-fr-job="${esc(r.jobId)}">查看任务</button>` : ""}
                ${r.workOrderId ? `<button class="btn btn-xs" data-fr-wo="${esc(r.workOrderId)}">查看工单</button>` : ""}
                <span class="muted mono">${esc(r.source)}</span>
              </div>
              <div class="row">
                ${
                  r.status === "open"
                    ? `<button class="btn btn-xs" data-fr-act="dismissed" data-fr-id="${esc(r.id)}">忽略</button>
                       <button class="btn btn-xs btn-primary" data-fr-act="resolved" data-fr-id="${esc(r.id)}">标为已优化</button>`
                    : `<button class="btn btn-xs" data-fr-act="open" data-fr-id="${esc(r.id)}">重开</button>`
                }
              </div>
            </div>
          </div>
        </div>`;
    })
    .join("");

  listEl.querySelectorAll<HTMLButtonElement>("[data-fr-job]").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedJobId = btn.dataset.frJob || null;
      switchTab("tasks");
      void fetchSnapshot(false);
    });
  });

  listEl.querySelectorAll<HTMLButtonElement>("[data-fr-wo]").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedOrderId = btn.dataset.frWo || null;
      renderedOrderKey = null;
      switchTab("orders");
      void fetchSnapshot(false);
    });
  });

  listEl.querySelectorAll<HTMLButtonElement>("[data-fr-act]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.frId;
      const status = btn.dataset.frAct;
      if (!id || !status) return;
      const noteInput = listEl.querySelector<HTMLInputElement>(`[data-fr-note="${id}"]`);
      const resolutionNote = noteInput?.value.trim() || undefined;
      try {
        const next = await callServer<Snapshot>("app_update_friction", {
          session_id: activeSessionId,
          scope,
          selected_job_id: selectedJobId || undefined,
          friction_id: id,
          status,
          resolutionNote,
        });
        applySnapshot(next);
        showToast(status === "resolved" ? `${id} 已标为已优化` : status === "dismissed" ? `${id} 已忽略` : `${id} 已重开`);
      } catch (err) {
        showToast(String(err), true);
      }
    });
  });
}

async function loadHealth(refresh: boolean): Promise<void> {
  try {
    const res = await callServer<{ health: HealthReport }>("app_run_health_check", { refresh });
    healthReport = res.health;
    renderHealth();
  } catch (err) {
    showToast(`健康探测失败: ${String(err)}`, true);
  }
}

function renderCapCard(title: string, cap: ToolCapability): string {
  const flags = Object.entries(cap.flags || {});
  return `
    <div class="card">
      <div class="card-header">
        <span class="card-title">${esc(title)}</span>
        <span class="badge ${cap.found ? "badge-emerald" : "badge-rose"}">${
          cap.found ? esc(cap.version || "found") : "not found"
        }</span>
      </div>
      <div class="card-body">
        ${cap.path ? `<div class="mono truncate" title="${esc(cap.path)}">${esc(cap.path)} ${cap.binaryKind ? `(${esc(cap.binaryKind)})` : ""}</div>` : ""}
        ${
          flags.length
            ? `<div class="flag-grid">${flags
                .map(
                  ([k, ok]) =>
                    `<div class="flag-chip"><span class="truncate">${esc(k)}</span><span class="${
                      ok ? "flag-ok" : "flag-miss"
                    }">${ok ? "OK" : "MISS"}</span></div>`
                )
                .join("")}</div>`
            : ""
        }
        ${
          cap.warnings?.length
            ? `<div class="alert alert-amber">${cap.warnings.map((w) => `<div>${esc(w)}</div>`).join("")}</div>`
            : ""
        }
      </div>
    </div>
  `;
}

function renderHealth(): void {
  const banner = $("health-banner");
  const details = $("health-details");
  const h = healthReport;
  if (!h) {
    banner.innerHTML = `<div class="muted">点击“重新探测”检查本地 codex / agy 版本与参数兼容性</div>`;
    details.innerHTML = "";
    return;
  }

  const cls = h.status === "ok" ? "alert-emerald" : h.status === "degraded" ? "alert-amber" : "alert-rose";
  banner.innerHTML = `
    <div class="alert ${cls}">
      <div class="alert-title">状态: ${esc(h.status.toUpperCase())} · 驱动: ${esc(h.engine.activeDriver)} (${esc(h.engine.state)})</div>
      <div>${esc(h.engine.fallbackReason || `上次探测 ${fmtRelTime(h.checkedAt)}`)}</div>
    </div>
  `;

  details.innerHTML = `
    ${renderCapCard("Codex CLI", h.codex)}
    ${renderCapCard("Antigravity CLI (agy)", h.agy)}
    <div class="card">
      <div class="card-header">
        <span class="card-title">本地历史与反向防循环锁</span>
        <span class="badge ${h.localSessions.readable ? "badge-emerald" : "badge-amber"}">${
          h.localSessions.readable ? "历史可读" : "受限"
        }</span>
      </div>
      <div class="card-body">
        <div class="mono truncate">CODEX_HOME: ${esc(h.localSessions.codexHome)} (${h.localSessions.indexEntries} 条)</div>
        <div class="mono truncate">DATA_DIR: ${esc(h.reverseBridge.dataDir)} (反向日志 ${h.reverseBridge.logEntries} 条)</div>
        <div class="mono">Hop Guard: current=${h.reverseBridge.currentHop} / max=${h.reverseBridge.maxHopDepth}</div>
        ${h.localSessions.warning ? `<div class="alert alert-amber">${esc(h.localSessions.warning)}</div>` : ""}
      </div>
    </div>
  `;
}

const drainingQueueKeys = new Set<string>();
const lastStatusByQueueKey = new Map<string, string>();
const advancingGoalKeys = new Set<string>();

function rerenderActiveFrontend(): void {
  if (!currentSnapshot) return;
  renderedOverseerKey = null;
  renderedOrderKey = null;
  if (frontendMode === "studio") {
    studioFrontend?.render(currentSnapshot, false);
  } else {
    renderOverseer(currentSnapshot, false);
    renderWorkOrders(currentSnapshot, false);
  }
}

function renderClassicQueueTrayHtml(qKey: string, isRunning: boolean): string {
  const list = getQueue(qKey);
  if (!list.length) return "";
  const paused = getQueuePauseReason(qKey);
  const mode = getQueueSendMode();
  const modeHint = mode === "merge" ? "结束后自动合并为 1 轮综合发送" : "结束后按顺序逐条发送";
  return `
    <div class="st-queue-tray">
      <div class="st-queue-head${paused ? " paused" : ""}">
        <span>${paused ? esc(paused) : `待发队列 (${list.length}) · ${modeHint}`}</span>
        <div class="row" style="gap:4px">
          <button type="button" class="st-q-btn" data-cl-q-mode="1" title="切换自动续发方式：合并成一轮综合处理 vs 逐条依次发送">${mode === "merge" ? "当前: 合并发" : "当前: 逐条发"}</button>
          ${list.length >= 2 ? `<button type="button" class="st-q-btn strong" data-cl-q-steer-all="1" title="${isRunning ? "中断当前轮，把队列全部合并成一轮立即引导" : "把队列全部合并成一轮立即发送"}">${isRunning ? "合并引导" : "合并发送"}</button>` : ""}
          ${paused ? `<button type="button" class="st-q-btn strong" data-cl-q-resume="1">继续自动发送</button>` : ""}
          <button type="button" class="st-q-btn" data-cl-q-clear="1">清空</button>
        </div>
      </div>
      ${list
        .map(
          (item, i) => `
        <div class="st-queue-item">
          <span class="st-queue-idx mono">${i + 1}</span>
          <span class="st-queue-text truncate" title="${esc(item.prompt)}">${esc(item.prompt)}</span>
          <div class="st-queue-acts">
            <button type="button" class="st-q-btn strong" data-cl-q-steer="${esc(item.id)}" title="${isRunning ? "立即中断当前轮并引导发送这条消息" : "立即发送这条消息"}">${isRunning ? "立即引导" : "立即发送"}</button>
            <button type="button" class="st-q-btn" data-cl-q-edit="${esc(item.id)}">编辑</button>
            <button type="button" class="st-q-btn danger" data-cl-q-del="${esc(item.id)}" title="移除">×</button>
          </div>
        </div>`
        )
        .join("")}
    </div>
  `;
}

function bindClassicQueueTray(
  host: HTMLElement,
  qKey: string,
  inputId: string,
  draftMap: Map<string, string>,
  draftKey: string
): void {
  host.querySelector("[data-cl-q-mode]")?.addEventListener("click", () => {
    const next = getQueueSendMode() === "merge" ? "serial" : "merge";
    setQueueSendMode(next);
    showToast(next === "merge" ? "已切换为「合并发送」：等待期间多条想法合为同一轮综合处理" : "已切换为「逐条发送」：按顺序依次触发每一轮");
    rerenderActiveFrontend();
  });
  host.querySelector("[data-cl-q-steer-all]")?.addEventListener("click", () => {
    void steerQueueTarget(qKey, { mergeAll: true });
  });
  host.querySelector("[data-cl-q-resume]")?.addEventListener("click", () => {
    void resumeQueueAndDrain(qKey);
  });
  host.querySelector("[data-cl-q-clear]")?.addEventListener("click", () => {
    clearQueue(qKey);
    rerenderActiveFrontend();
  });
  host.querySelectorAll<HTMLElement>("[data-cl-q-steer]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.dataset.clQSteer) void steerQueueTarget(qKey, { itemId: btn.dataset.clQSteer });
    });
  });
  host.querySelectorAll<HTMLElement>("[data-cl-q-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.clQEdit;
      if (!id) return;
      const removed = removeQueuedMessage(qKey, id);
      if (!removed) return;
      draftMap.set(draftKey, removed.prompt);
      const inp = $(inputId) as HTMLTextAreaElement | null;
      if (inp) {
        inp.value = removed.prompt;
        inp.focus();
      }
      rerenderActiveFrontend();
    });
  });
  host.querySelectorAll<HTMLElement>("[data-cl-q-del]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.clQDel;
      if (!id) return;
      removeQueuedMessage(qKey, id);
      rerenderActiveFrontend();
    });
  });
}

async function dispatchQueuedItem(qKey: string, item: QueuedMessage, snap: Snapshot): Promise<void> {
  if (qKey.startsWith("OV:")) {
    const threadId = qKey.slice(3);
    const thread = (snap.overseerThreads || []).find((t) => t.id === threadId);
    if (!thread) return;
    const gKey = goalKeyForOverseer(threadId);
    const activeGoal = isGoalEnabled(gKey) ? getGoal(gKey) : null;
    const finalPrompt = activeGoal ? wrapPromptWithGoal(item.prompt, activeGoal, "overseer") : item.prompt;
    const next = await callServer<Snapshot>("app_overseer_send", {
      session_id: activeSessionId,
      scope,
      selected_job_id: selectedJobId || undefined,
      thread_id: threadId,
      prompt: finalPrompt,
      mode: item.mode || thread.mode,
      ...(item.model || thread.model ? { model: item.model ?? thread.model } : {}),
    });
    lastStatusByQueueKey.set(qKey, "running");
    applySnapshot(next);
    return;
  }
  if (qKey.startsWith("WO:")) {
    const woId = qKey.slice(3);
    const wo = (snap.workOrders || []).find((o) => o.id === woId);
    if (!wo) return;
    const gKey = goalKeyForOrder(woId);
    const activeGoal = isGoalEnabled(gKey) ? getGoal(gKey) : null;
    const finalPrompt = activeGoal ? wrapPromptWithGoal(item.prompt, activeGoal, "codex") : item.prompt;
    const sb = item.sandbox || wo.sandbox;
    const next = await callServer<Snapshot>("app_reply_work_order", {
      session_id: wo.sessionId || activeSessionId,
      scope,
      selected_job_id: wo.jobId || selectedJobId || undefined,
      work_order_id: woId,
      prompt: finalPrompt,
      sandbox: sb,
      ...(item.model ? { model: item.model } : {}),
      ...(item.reasoningEffort ? { reasoning_effort: item.reasoningEffort } : {}),
      raiseCeilingIfNeeded: sb !== "read-only" && snap.settings.sandbox === "read-only",
    });
    lastStatusByQueueKey.set(qKey, "running");
    applySnapshot(next);
  }
}

async function steerQueueTarget(
  qKey: string,
  opts: { itemId?: string; mergeAll?: boolean; draft?: Omit<QueuedMessage, "id" | "createdAt"> }
): Promise<void> {
  if (drainingQueueKeys.has(qKey)) return;
  const snap = currentSnapshot;
  if (!snap) return;

  const kind: "overseer" | "codex" = qKey.startsWith("OV:") ? "overseer" : "codex";
  let item: QueuedMessage | null = null;
  let originalItems: QueuedMessage[] = [];
  if (opts.mergeAll) {
    const all = drainAllQueue(qKey);
    if (!all.length) return;
    originalItems = all;
    item = mergeQueuedItems(all, kind);
  } else if (opts.itemId) {
    const removed = removeQueuedMessage(qKey, opts.itemId);
    if (removed) {
      item = removed;
      originalItems = [removed];
    }
  } else if (opts.draft) {
    item = {
      ...opts.draft,
      id: `steer-${Date.now().toString(36)}`,
      createdAt: Date.now(),
    };
    originalItems = [item];
  }
  if (!item) return;

  drainingQueueKeys.add(qKey);
  resumeQueue(qKey);
  lastStatusByQueueKey.set(qKey, "steering");
  rerenderActiveFrontend();
  try {
    let latestSnap = snap;
    let wasRunning = false;
    if (qKey.startsWith("OV:")) {
      const threadId = qKey.slice(3);
      const thread = (latestSnap.overseerThreads || []).find((t) => t.id === threadId);
      if (thread?.status === "running") {
        wasRunning = true;
        latestSnap = await callServer<Snapshot>("app_overseer_abort", {
          session_id: activeSessionId,
          scope,
          selected_job_id: selectedJobId || undefined,
          thread_id: threadId,
          reason: "用户发送中途引导指令，切入新方向",
        });
      }
    } else if (qKey.startsWith("WO:")) {
      const woId = qKey.slice(3);
      const wo = (latestSnap.workOrders || []).find((o) => o.id === woId);
      const linked = wo?.jobId ? latestSnap.jobs.find((j) => j.jobId === wo.jobId) : undefined;
      if (wo?.jobId && linked?.status === "running") {
        wasRunning = true;
        // Prefer Codex native turn/steer (in-place mid-turn injection without interrupting!)
        try {
          const steerRes = await callServer<{ steered: boolean; reason?: string; snapshot?: Snapshot }>("app_steer_job", {
            session_id: wo.sessionId || activeSessionId,
            scope,
            selected_job_id: wo.jobId,
            work_order_id: wo.id,
            job_id: wo.jobId,
            prompt: item.prompt,
          });
          if (steerRes?.steered) {
            if (steerRes.snapshot) applySnapshot(steerRes.snapshot);
            showToast(
              originalItems.length > 1
                ? `✨ 已通过 Codex 原生 turn/steer 无中断合并注入 ${originalItems.length} 条引导`
                : "✨ 已通过 Codex 原生 turn/steer 无中断注入引导"
            );
            return;
          }
        } catch {
          // Gracefully fall back to abort + resend on older backends or exec driver
        }
        latestSnap = await callServer<Snapshot>("app_abort_job", {
          job_id: wo.jobId,
          session_id: wo.sessionId || activeSessionId,
        });
      }
    }
    await dispatchQueuedItem(qKey, item, latestSnap);
    showToast(
      originalItems.length > 1
        ? wasRunning
          ? `已中断当前轮并合并发送 ${originalItems.length} 条引导指令`
          : `已合并发送 ${originalItems.length} 条排队指令`
        : wasRunning
          ? "已中断当前轮并立即发送引导指令"
          : "已立即发送该条指令"
    );
  } catch (err) {
    unshiftQueueBatch(qKey, originalItems);
    pauseQueue(qKey, `引导发送失败: ${String(err)}`);
    showToast(`引导失败: ${String(err)}`, true);
    rerenderActiveFrontend();
  } finally {
    drainingQueueKeys.delete(qKey);
  }
}

async function resumeQueueAndDrain(qKey: string): Promise<void> {
  resumeQueue(qKey);
  lastStatusByQueueKey.set(qKey, "resumed");
  rerenderActiveFrontend();
  if (currentSnapshot) maybeDrainQueues(currentSnapshot);
}

function maybeDrainQueues(snap: Snapshot): void {
  const keys = getAllQueuedKeys();
  for (const qKey of keys) {
    if (drainingQueueKeys.has(qKey)) continue;
    let status = "idle";
    if (qKey.startsWith("OV:")) {
      const thread = (snap.overseerThreads || []).find((t) => t.id === qKey.slice(3));
      if (!thread) {
        clearQueue(qKey);
        continue;
      }
      status = thread.status;
    } else if (qKey.startsWith("WO:")) {
      const wo = (snap.workOrders || []).find((o) => o.id === qKey.slice(3));
      if (!wo || wo.status === "cancelled") {
        clearQueue(qKey);
        continue;
      }
      const linked = wo.jobId ? snap.jobs.find((j) => j.jobId === wo.jobId) : undefined;
      status = linked?.status || (wo.status === "draft" ? "draft" : "idle");
    } else {
      continue;
    }

    const prev = lastStatusByQueueKey.get(qKey);
    lastStatusByQueueKey.set(qKey, status);
    if (status === "running" || status === "draft") continue;

    if ((status === "aborted" || status === "failed") && prev === "running") {
      let lastErr = "";
      if (qKey.startsWith("OV:")) {
        const th = (snap.overseerThreads || []).find((t) => t.id === qKey.slice(3));
        lastErr = th?.turns?.[th.turns.length - 1]?.error || "";
      } else if (qKey.startsWith("WO:")) {
        const wo = (snap.workOrders || []).find((o) => o.id === qKey.slice(3));
        const j = wo?.jobId ? snap.jobs.find((item) => item.jobId === wo.jobId) : undefined;
        lastErr = j?.error || "";
      }
      const reason =
        status === "aborted"
          ? "上一轮已中断，排队已暂停"
          : isQuotaError(lastErr)
            ? "检测到额度耗尽，排队已自动保护暂停（可一键切备用模型或等重置后继续）"
            : "上一轮出错，排队已暂停";
      pauseQueue(qKey, reason);
      rerenderActiveFrontend();
      continue;
    }
    if (getQueuePauseReason(qKey)) continue;

    const kind: "overseer" | "codex" = qKey.startsWith("OV:") ? "overseer" : "codex";
    const batch = takeNextDispatchBatch(qKey, kind);
    if (!batch) continue;
    drainingQueueKeys.add(qKey);
    void dispatchQueuedItem(qKey, batch.dispatched, snap)
      .then(() => {
        showToast(
          batch.originalItems.length > 1
            ? `已自动合并 ${batch.originalItems.length} 条排队想法并发送`
            : "已自动发送下一条排队指令"
        );
      })
      .catch((err) => {
        unshiftQueueBatch(qKey, batch.originalItems);
        pauseQueue(qKey, `自动续发失败: ${String(err)}`);
        showToast(`自动续发失败: ${String(err)}`, true);
        rerenderActiveFrontend();
      })
      .finally(() => {
        drainingQueueKeys.delete(qKey);
      });
  }
}

async function resumeGoalNow(gKey: string): Promise<void> {
  const goal = getGoal(gKey);
  if (!goal) return;
  patchGoal(gKey, { status: "active", statusNote: undefined });
  rerenderActiveFrontend();
}

function maybeAdvanceGoals(snap: Snapshot): void {
  // Passively observe [GOAL_ACHIEVED] / [GOAL_BLOCKED] markers without forcing arbitrary loop counts;
  // Goal execution itself is delegated cleanly via `/goal` (and native Codex thread/goal/set in backend batch #3).
  const keys = getAllGoalKeys();
  for (const gKey of keys) {
    const goal = getGoal(gKey);
    if (!goal || goal.status !== "active") continue;

    if (gKey.startsWith("OV:")) {
      const thread = (snap.overseerThreads || []).find((t) => t.id === gKey.slice(3));
      if (!thread) {
        clearGoal(gKey);
        continue;
      }
      if (thread.status === "running") continue;
      const lastTurn = thread.turns[thread.turns.length - 1];
      if (!lastTurn || lastTurn.status !== "completed") continue;
      const markers = parseGoalMarkers(lastTurn.response);
      if (markers.achieved) {
        patchGoal(gKey, { status: "achieved", statusNote: "验收标准已全部达标" });
        showToast(`Goal 已达成：${goal.goal.slice(0, 40)}`);
        rerenderActiveFrontend();
      } else if (markers.blockedReason) {
        patchGoal(gKey, { status: "blocked", statusNote: markers.blockedReason });
        rerenderActiveFrontend();
      }
    } else if (gKey.startsWith("WO:")) {
      const wo = (snap.workOrders || []).find((o) => o.id === gKey.slice(3));
      if (!wo || wo.status === "cancelled") {
        clearGoal(gKey);
        continue;
      }
      if (wo.status === "approved") {
        patchGoal(gKey, { status: "achieved", statusNote: "工单已验收通过" });
        rerenderActiveFrontend();
        continue;
      }
      if (wo.jobId && snap.selectedJob?.jobId === wo.jobId && snap.selectedJob.status === "completed") {
        const latestText = snap.selectedJob.turns?.at(-1)?.response || snap.selectedJob.lastResponse || "";
        const markers = parseGoalMarkers(latestText);
        if (markers.achieved) {
          patchGoal(gKey, { status: "achieved", statusNote: "验收标准已全部达标" });
          showToast(`Codex Goal 已达成：${goal.goal.slice(0, 40)}`);
          rerenderActiveFrontend();
        } else if (markers.blockedReason) {
          patchGoal(gKey, { status: "blocked", statusNote: markers.blockedReason });
          rerenderActiveFrontend();
        }
      }
    }
  }
}

function applySnapshot(snap: Snapshot, isSilentPoll = false, token?:string, unchanged=false): void {
  if (currentSnapshot && snap.settings.revision < currentSnapshot.settings.revision) {
    snap = { ...snap, settings: currentSnapshot.settings };
    token = undefined;
  }
  snapshotToken = token;
  // Preserved composers and open popovers survive a background catalog update.
  // Keep unsent local selections, even when they differ from the saved default.
  if (!unchanged && currentSnapshot && snap.overseerModels !== currentSnapshot.overseerModels &&
      JSON.stringify(snap.overseerModels) !== JSON.stringify(currentSnapshot.overseerModels)) {
    document.querySelectorAll<HTMLSelectElement>("select[data-agy-tiers]").forEach(family=>{
      const tier = $<HTMLSelectElement>(family.dataset.agyTiers!);
      if (tier) syncOverseerFamilySelects(snap, family, tier, tier.value, family.options[0]?.text || "主控默认模型");
    });
  }
  const relayChanged = snap.settings.activeController !== currentSnapshot?.settings.activeController ||
    JSON.stringify(snap.projectLongTasks)!==JSON.stringify(currentSnapshot?.projectLongTasks) ||
    snap.settings.projectRelay?.ticket !== currentSnapshot?.settings.projectRelay?.ticket ||
    String(snap.registeredProjects) !== String(currentSnapshot?.registeredProjects);
  currentSnapshot = snap;
  document.querySelectorAll<HTMLElement>("bridge-gemini-notice").forEach(paintGeminiNotice);
  if (relayChanged) document.querySelectorAll("bridge-project-relay").forEach(el => el.dispatchEvent(new Event("project-change")));
  document.querySelectorAll<HTMLElement>("[data-long-project]").forEach(el=>{
    const row=snap.longTasks?.find(j=>j.status==="running" && j.projectId===el.dataset.longProject);
    const text=row?describeTask(row):"";
    if (el.textContent!==text) el.textContent=text;
  });
  const binding = geminiWebState.binding;
  const checkLateReceipt = Date.now() - lastGeminiRefreshAt >= 30000;
  if (snap.settings.activeController === "gemini" && geminiWebState.turns.some(t => t.dispatchKey &&
    (["sent", "generating", "tool_confirmation"].includes(t.status) || (t.receipt?.job_id && !["succeeded", "failed", "cancelled", "interrupted"].includes(t.receipt.status)) ||
      (checkLateReceipt && !t.receipt?.job_id && t.confirmedAt && binding && t.conversation === binding.url && t.profile === binding.profile)))) {
    refreshGeminiWeb();
  }
  if (unchanged) {
    // Queue retries, goals and late receipts have timers independent of the snapshot.
    maybeDrainQueues(snap);
    maybeAdvanceGoals(snap);
    syncDesktopPolling();
    return;
  }
  if (snap.activeSessionId && !activeSessionId && !(isDesktopMode && scope === "all")) {
    activeSessionId = snap.activeSessionId;
  }
  if (snap.requestedTab) {
    switchTab(snap.requestedTab);
  }
  if (frontendMode === "studio") {
    studioFrontend?.render(snap, isSilentPoll);
  } else {
    renderTopbar(snap);
    renderSettings(snap);
    renderOverseer(snap, isSilentPoll);
    renderWorkOrders(snap, isSilentPoll);
    renderTasks(snap);
    renderBoard(snap);
    renderFrictions(snap);
    if (!$("dispatch-drawer").classList.contains("hidden")) {
      renderRecentCwds();
      renderDispatchThreads();
    }
    if (activeTab === "history") {
      if (localSessions.length) renderLocalSessions();
      if (localSessionDetail) renderLocalSessionDetail();
    }
  }

  const hasRunning =
    snap.engine.runningJobs > 0 ||
    (snap.counts.overseerRunning || 0) > 0 ||
    snap.jobs.some((j) => j.status === "running") ||
    (snap.overseerThreads || []).some((t) => t.status === "running");
  syncLiveClock(hasRunning);
  maybeDrainQueues(snap);
  maybeAdvanceGoals(snap);

  if (isDesktopMode) {
    syncDesktopPolling();
    if (!desktopSummary && snap.usageSummary) {
      renderDesktopPill({
        runningJobs: snap.engine.runningJobs,
        draftWorkOrders: snap.counts.draftWorkOrders || 0,
        openFrictions: snap.counts.openFrictions || 0,
        totalJobs: snap.counts.all,
        todayTokens: snap.usageSummary.todayTotal.totalTokens,
        allTokens: snap.usageSummary.allTotal.totalTokens,
        activeJobTitle: snap.jobs.find((j) => j.status === "running")?.title,
        activeJobStartedAt: snap.jobs.find((j) => j.status === "running")?.startedAt,
        activeJobTokens: snap.jobs.find((j) => j.status === "running")?.tokenUsage?.totalTokens,
        engineState: snap.engine.state,
        activeDriver: snap.engine.activeDriver,
        sandbox: snap.settings.sandbox,
        workOrderMode: snap.settings.workOrderMode,
        updatedAt: new Date().toISOString(),
      });
    }
    return;
  }

  if (hasRunning && !pollTimer) {
    pollTimer = window.setInterval(() => void fetchSnapshot(true), 2500);
  } else if (!hasRunning && pollTimer) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function fetchSnapshot(silent = false, opts?: { refreshQuota?: boolean; periodic?: boolean }): Promise<void> {
  const reqId = ++snapshotReqSeq;
  snapshotPending++;
  try {
    const args = {
      session_id: activeSessionId,
      scope,
      selected_job_id: selectedJobId || undefined,
      include_diff: frontendMode==="studio" ? !!document.querySelector('[data-st-otab="diff"].active') :
        (activeTab==="orders" && activeReviewSubtab==="diff") || (activeTab==="tasks" && activeJobSubtab==="diff"),
      ...(opts?.refreshQuota ? { refresh_quota: true } : {}),
    };
    const base=currentSnapshot;
    const packet=desktopBridge?.pollSnapshot && await desktopBridge.pollSnapshot(args,base ? snapshotToken : undefined);
    const snap = packet ? unpackSnapshot(packet,base) : await callServer<Snapshot>("app_get_snapshot",args);
    if (reqId !== snapshotReqSeq) return;
    if (packet && base!==currentSnapshot && opts?.periodic) return;
    applySnapshot(snap, silent && !args.include_diff,packet?.token,!!(opts?.periodic && packet?.same));
  } catch (err) {
    if (reqId === snapshotReqSeq && !silent) showToast(`刷新失败: ${String(err)}`, true);
  } finally {
    snapshotPending--;
    if (!snapshotPending && pendingTurnUpdate) {
      pendingTurnUpdate=false;
      if (desktopInterval) void fetchSnapshot(true);
    }
  }
}

function openOrResumeAgyConversation(convId: string, title?: string, explicitCwd?: string): void {
  const cleanId = convId.trim();
  if (!cleanId) return;
  const snap = currentSnapshot;
  const existing = (snap?.overseerThreads || []).find((t) => t.conversationId === cleanId);
  if (existing) {
    if (frontendMode === "studio" && studioFrontend) {
      studioFrontend.openOverseerThread(existing.id);
    } else {
      selectedOverseerId = existing.id;
      overseerDraftMode = false;
      classicResumeAgyConv = null;
      renderedOverseerKey = null;
      switchTab("overseer");
      if (snap) renderOverseer(snap, false);
    }
    showToast(`已切换到关联主控对话 ${existing.id} · ${existing.title}`);
    return;
  }
  const activeOv = (snap?.overseerThreads || []).find((t) => t.id === selectedOverseerId) || snap?.overseerThreads?.[0];
  const activeWo = (snap?.workOrders || []).find((w) => w.id === selectedOrderId);
  const resolvedCwd = (
    explicitCwd ||
    activeOv?.cwd ||
    activeWo?.cwd ||
    (snap ? collectRecentDirectories(snap)[0] : "") ||
    ""
  ).trim();
  const matchedLocal = (snap?.agyConversations || []).find((c) => c.id === cleanId);
  const resolvedTitle = (title || matchedLocal?.title || cleanId.slice(0, 8)).trim();
  if (frontendMode === "studio" && studioFrontend) {
    studioFrontend.openResumeOverseer({ id: cleanId, title: resolvedTitle, cwd: resolvedCwd || undefined });
  } else {
    classicResumeAgyConv = { id: cleanId, title: resolvedTitle, cwd: resolvedCwd || undefined };
    overseerDraftMode = true;
    renderedOverseerKey = null;
    switchTab("overseer");
    if (snap) renderOverseer(snap, false);
    window.setTimeout(() => ($("ov-new-prompt") as HTMLTextAreaElement | null)?.focus(), 40);
  }
  showToast(`已挂载本机 Antigravity 对话「${resolvedTitle}」，输入首条消息即可在 Bridge 中接续`);
}

function bindEvents(): void {
  document.addEventListener("click", async event => {
    const button = (event.target as Element)?.closest?.<HTMLButtonElement>("button[data-refresh-agy-models]");
    if (!button || button.disabled) return;
    const settings = currentSnapshot?.settings;
    if (settings?.activeController !== "agy") return showToast("请先切换到 AGY 主控", true);
    if (standalonePreview) return showToast("预览模式无法读取本机 AGY 模型", true);
    button.disabled = true;
    button.textContent = "读取中…";
    try {
      const result = await callServer<Snapshot>("app_get_snapshot", {refresh_models:true, scope, session_id:activeSessionId});
      if (!currentSnapshot || currentSnapshot.settings.activeController !== "agy" ||
          currentSnapshot.settings.proxyUrl !== settings.proxyUrl) return;
      // Polls and edits continue while the CLI is running. Only take its new model list.
      applySnapshot({...currentSnapshot, overseerModels:result.overseerModels}, true);
      showToast("已刷新 AGY 模型");
    } catch (error) {
      showToast(String(error), true);
    } finally {
      button.disabled = false;
      button.textContent = "刷新模型";
    }
  });
  document.addEventListener("keydown", e => ignoreDuplicateGeminiEnter(e,geminiCanSend),true);
  document.addEventListener("click", e => {
    const target = e.target as HTMLElement;
    const mention = target?.closest?.("[data-gemini-mention]");
    if (mention) {
      const input = mention.closest(".st-composer, .conv-composer-box")?.querySelector<HTMLTextAreaElement>("textarea[data-gemini-draft]");
      if (input && !choosingGemini) insertGeminiMention(input);
    } else if (target?.closest?.("[data-gemini-finish-turn]")) {
      void closeGeminiTurn();
    }
  });
  document.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    const copyBtn = target?.closest<HTMLButtonElement>("[data-md-copy-code]");
    if (copyBtn) {
      e.preventDefault();
      e.stopPropagation();
      const text = copyBtn.closest(".md-code-block")?.querySelector("pre code")?.textContent ?? "";
      const markCopied = () => {
        copyBtn.textContent = "✓ 已复制";
        copyBtn.classList.add("is-copied");
        const prevTimer = Number(copyBtn.dataset.copyTimer || 0);
        if (prevTimer) window.clearTimeout(prevTimer);
        const timer = window.setTimeout(() => {
          copyBtn.textContent = "复制";
          copyBtn.classList.remove("is-copied");
          delete copyBtn.dataset.copyTimer;
        }, 1600);
        copyBtn.dataset.copyTimer = String(timer);
        showToast("已复制到剪贴板");
      };
      void (async () => {
        try {
          await navigator.clipboard.writeText(text);
          markCopied();
        } catch {
          try {
            const ta = document.createElement("textarea");
            ta.value = text;
            ta.style.position = "fixed";
            ta.style.opacity = "0";
            document.body.appendChild(ta);
            ta.select();
            document.execCommand("copy");
            ta.remove();
            markCopied();
          } catch {
            showToast("复制失败，请手动选中文本复制", true);
          }
        }
      })();
      return;
    }

    const remove = target?.closest<HTMLElement>("[data-remove-kind]");
    if (remove && remove.closest("#st-rail-list, #history-list, #overseer-list")) {
      void requestRemoval({kind:remove.dataset.removeKind as RemovalTarget["kind"],id:remove.dataset.removeId!});
      return;
    }
    const convBtn = target?.closest<HTMLElement>("[data-resume-agy-conv]");
    if (!convBtn) return;
    const convId = (convBtn.dataset.resumeAgyConv || "").trim();
    if (!convId) return;
    openOrResumeAgyConversation(convId, convBtn.dataset.resumeAgyTitle || undefined);
  });

  document.querySelectorAll<HTMLButtonElement>(".tab-trigger").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.tab as TabId | undefined;
      if (tab) switchTab(tab);
    });
  });

  $("btn-open-dispatch").addEventListener("click", () => {
    const drawer = $("dispatch-drawer");
    if (drawer.classList.contains("hidden")) openDispatchStudio();
    else drawer.classList.add("hidden");
  });
  $("btn-close-dispatch").addEventListener("click", () => {
    $("dispatch-drawer").classList.add("hidden");
  });
  $("btn-disp-mode-new").addEventListener("click", () => setDispatchMode("new"));
  $("btn-disp-mode-resume").addEventListener("click", () => setDispatchMode("resume"));
  $("btn-dispatch-reload-threads").addEventListener("click", () => void loadDispatchThreads());
  $("inp-dispatch-thread-search").addEventListener("input", () => renderDispatchThreads());
  $("inp-dispatch-cwd").addEventListener("input", () => {
    if (dispatchMode === "resume") renderDispatchThreads();
  });
  $("btn-dispatch-filter-cwd").addEventListener("click", () => {
    const cwdVal = ($("inp-dispatch-cwd") as HTMLInputElement).value.trim();
    void loadDispatchThreads(cwdVal || undefined);
  });
  $("btn-dispatch-browse")?.addEventListener("click", async () => {
    if (!desktopBridge) return;
    const cur = ($("inp-dispatch-cwd") as HTMLInputElement).value.trim() || undefined;
    const res = await desktopBridge.pickDirectory(cur);
    if (!res.canceled && res.path) {
      ($("inp-dispatch-cwd") as HTMLInputElement).value = res.path;
      if (dispatchMode === "resume") void loadDispatchThreads(res.path);
    }
  });
  $("sel-dispatch-sandbox").addEventListener("change", () => {
    const sb = ($("sel-dispatch-sandbox") as HTMLSelectElement).value as SandboxLevel;
    ($("chk-dispatch-worktree") as HTMLInputElement).checked = sb !== "read-only";
  });

  bindGoalPlanner(document.querySelector('label[for="inp-dispatch-prompt"]'),
    $<HTMLTextAreaElement>("inp-dispatch-prompt"), classicPlannerHost, () => ({
      target: "codex", cwd: $<HTMLInputElement>("inp-dispatch-cwd").value.trim(),
      thread_id: dispatchMode === "resume" ? dispatchSelectedThread?.id : undefined,
      model: $<HTMLSelectElement>("sel-dispatch-model")?.value.trim() || undefined,
    }));
  const submitDirectDispatch = async (createDraftOnly: boolean) => {
    const cwd = ($("inp-dispatch-cwd") as HTMLInputElement).value.trim();
    const prompt = ($("inp-dispatch-prompt") as HTMLTextAreaElement).value.trim();
    const title = ($("inp-dispatch-title") as HTMLInputElement).value.trim() || undefined;
    const sandbox = ($("sel-dispatch-sandbox") as HTMLSelectElement).value as SandboxLevel;
    const chosenModel = ($("sel-dispatch-model") as HTMLSelectElement | null)?.value.trim() || "";
    const chosenEffort = ($("sel-dispatch-effort") as HTMLSelectElement | null)?.value.trim() || "";
    const targetOvVal = ($("sel-dispatch-overseer") as HTMLSelectElement | null)?.value || "__none__";
    const worktree = ($("chk-dispatch-worktree") as HTMLInputElement).checked;
    const requireCritique = ($("chk-dispatch-critique") as HTMLInputElement).checked;
    const raiseCeilingIfNeeded = ($("chk-dispatch-raise") as HTMLInputElement).checked;

    if (!cwd) return showToast("请先填写或选择干活文件夹", true);
    if (!prompt) return showToast("请先填写任务指令（或直接点「在终端启动 Codex」手动交互）", true);
    if (dispatchMode === "resume") {
      if (!dispatchSelectedThread) return showToast("请先选择一个要续接的本地 Codex 对话", true);
      const lease = getThreadLease(dispatchSelectedThread.id);
      if (lease) return showToast(`${formatLeaseTag(lease)}，不可重复占用`, true);
    }

    let resumeTid = dispatchMode === "resume" ? dispatchSelectedThread?.id : undefined;
    let claimThreadOwner = false;
    if (resumeTid && !createDraftOnly && currentSnapshot) {
      const competing = findOrdersUsingThread(currentSnapshot, resumeTid);
      if (competing.length > 0) {
        const decision = await openSharedThreadChooserModal({
          mode: "dispatch",
          threadId: resumeTid,
          newOrderTitle: (title || prompt.split(/\r?\n/)[0]).slice(0, 72),
          competingOrders: competing,
          currentOwnerId: currentSnapshot.codexThreadOwners?.[resumeTid] || null,
          esc,
        });
        if (decision.kind === "cancel") return;
        if (decision.kind === "use-other") {
          await assignSharedThreadOwner({
            threadId: resumeTid,
            workOrderId: decision.workOrderId,
            scope,
            activeSessionId,
            selectedJobId,
            callServer,
            onApplied: (s) => {
              if (s) applySnapshot(s);
            },
            showToast,
          });
          $("dispatch-drawer").classList.add("hidden");
          selectedOrderId = decision.workOrderId;
          renderedOrderKey = null;
          switchTab("orders");
          rerenderActiveFrontend();
          return;
        }
        if (decision.kind === "use-fresh") resumeTid = undefined;
        else claimThreadOwner = true;
      }
    }

    const runBtn = $("btn-dispatch-run") as HTMLButtonElement;
    runBtn.disabled = true;
    try {
      let targetSid = activeSessionId;
      let createdOvId: string | undefined;
      if (targetOvVal === "__new__") {
        const ovTitle = (title || prompt.split(/\r?\n/)[0]).slice(0, 96);
        const ovSnap = await callServer<Snapshot>("app_overseer_send", {
          scope,
          cwd,
          title: ovTitle,
          prompt: `[已同步提交关联 Codex 工单：${ovTitle}]\n${prompt}\n\n请先确认承接该议题，不要重复调用 codex_dispatch 建单，待关联工单完成后复核。`,
          mode: "auto",
          ...(getSavedOverseerModel(currentSnapshot) ? { model: getSavedOverseerModel(currentSnapshot) } : {}),
        });
        const created = ovSnap.overseerThreads?.[0];
        if (created) {
          targetSid = created.sessionId;
          createdOvId = created.id;
        }
      } else if (targetOvVal && targetOvVal !== "__none__") {
        const hitOv = (currentSnapshot?.overseerThreads || []).find((t) => t.id === targetOvVal);
        if (hitOv) targetSid = hitOv.sessionId;
      }
      const next = await callServer<Snapshot>("app_dispatch_task", {
        session_id: targetSid,
        scope,
        selected_job_id: selectedJobId || undefined,
        title,
        prompt,
        cwd,
        sandbox,
        ...(chosenModel ? { model: chosenModel } : {}),
        ...(chosenEffort ? { reasoning_effort: chosenEffort } : {}),
        worktree,
        require_critique: requireCritique,
        resume_local_thread_id: resumeTid,
        ...(claimThreadOwner ? { claim_thread_owner: true } : {}),
        create_draft_only: createDraftOnly,
        raiseCeilingIfNeeded,
      });
      if (resumeTid && claimThreadOwner && next.workOrders?.[0]) {
        setLocalThreadOwner(resumeTid, next.workOrders[0].id);
      }
      ($("inp-dispatch-prompt") as HTMLTextAreaElement).value = "";
      ($("inp-dispatch-title") as HTMLInputElement).value = "";
      $("dispatch-drawer").classList.add("hidden");
      if (next.workOrders?.[0]) {
        selectedOrderId = next.workOrders[0].id;
        selectedJobId = next.workOrders[0].jobId || next.selectedJob?.jobId || null;
      }
      applySnapshot(next);
      if (createdOvId) {
        overseerDraftMode = false;
        selectedOverseerId = createdOvId;
        renderedOverseerKey = null;
        switchTab("overseer");
      } else {
        switchTab("orders");
      }
      showToast(createDraftOnly ? "已保存为草稿工单" : "已派发给 Codex 后台执行");
    } catch (err) {
      showToast(String(err), true);
    } finally {
      runBtn.disabled = false;
      renderDispatchSelectedInfo();
    }
  };

  $("sel-dispatch-model")?.addEventListener("change", () => {
    const m = ($("sel-dispatch-model") as HTMLSelectElement).value;
    const effSel = $("sel-dispatch-effort") as HTMLSelectElement | null;
    if (!effSel) return;
    const effList = getCodexEfforts(currentSnapshot, m, effSel.value);
    const nextEff = effList.includes(effSel.value) ? effSel.value : effList.includes("high") ? "high" : effList[0] || "high";
    effSel.innerHTML = renderEffortOptionsHtml(effList, nextEff, esc);
  });
  $("btn-dispatch-run").addEventListener("click", () => void submitDirectDispatch(false));
  $("btn-dispatch-draft").addEventListener("click", () => void submitDirectDispatch(true));
  $("btn-dispatch-terminal").addEventListener("click", async () => {
    const cwd = ($("inp-dispatch-cwd") as HTMLInputElement).value.trim();
    const sandbox = ($("sel-dispatch-sandbox") as HTMLSelectElement).value as SandboxLevel;
    if (!cwd) return showToast("请先填写或选择目标文件夹", true);
    if (dispatchMode === "resume") {
      if (!dispatchSelectedThread) return showToast("请先选择要 Resume 的本地对话", true);
      const lease = getThreadLease(dispatchSelectedThread.id);
      if (lease) return showToast(`${formatLeaseTag(lease)}，不可重复打开同一对话`, true);
      await openTerminal({ thread_id: dispatchSelectedThread.id, cwd, sandbox, mode: "tui-only" });
    } else {
      await openTerminal({ new_session: true, cwd, sandbox, mode: "tui-only" });
    }
    void fetchSnapshot(true);
  });

  $("btn-switch-studio")?.addEventListener("click", () => toggleFrontendMode());
  $("btn-help").addEventListener("click", openHelp);

  window.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "F1" && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault();
      if (!e.repeat) openHelp();
      return;
    }
    if (e.key === "F2" || (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "v")) {
      e.preventDefault();
      toggleFrontendMode();
      return;
    }
    if (e.key === "F5" || ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "r")) {
      e.preventDefault();
      window.location.reload();
    }
  });

  $("btn-toggle-settings").addEventListener("click", () => {
    $("dispatch-drawer").classList.add("hidden");
    $("settings-drawer").classList.toggle("hidden");
  });

  $("btn-style")?.addEventListener("click", () => {
    const cur = (document.documentElement.getAttribute("data-style") as UiStylePreset) || "apple";
    const next = UI_STYLE_ORDER[(UI_STYLE_ORDER.indexOf(cur) + 1) % UI_STYLE_ORDER.length];
    applyUiStyle(next, true);
    // Linear shines in dark, Apple in light — keep user's current light/dark choice, just notify cleanly.
    showToast(`界面风格：${UI_STYLE_LABELS[next]}`);
  });

  document.querySelectorAll<HTMLButtonElement>("[data-ui-style]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const style = btn.dataset.uiStyle as UiStylePreset | undefined;
      if (!style) return;
      applyUiStyle(style, true);
      showToast(`已切换为 ${UI_STYLE_LABELS[style]}`);
    });
  });

  $("btn-theme").addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
    const next = cur === "dark" ? "light" : "dark";
    applyTheme(next);
    try { window.localStorage.setItem("bridge-theme", next); } catch { /* ignore */ }
  });

  $("btn-refresh").addEventListener("click", async () => {
    const btn = $("btn-refresh") as HTMLButtonElement;
    const bar = $("refresh-bar");
    if (btn.classList.contains("is-spinning")) return;
    btn.classList.add("is-spinning");
    btn.classList.remove("refresh-done");
    bar?.classList.add("active");
    const minSpin = new Promise((resolve) => window.setTimeout(resolve, 480));
    try {
      const tasks: Promise<unknown>[] = [fetchSnapshot(false)];
      if (activeTab === "history") tasks.push(loadLocalSessions());
      if (activeTab === "reverse") tasks.push(loadReverseLogs());
      if (activeTab === "health") tasks.push(loadHealth(true));
      await Promise.all([Promise.allSettled(tasks), minSpin]);
      btn.classList.add("refresh-done");
      showToast(`已刷新 · ${fmtWallClock(new Date().toISOString())}`);
      window.setTimeout(() => btn.classList.remove("refresh-done"), 900);
    } finally {
      btn.classList.remove("is-spinning");
      bar?.classList.remove("active");
    }
  });

  const settingsControls = [
    "sel-sandbox", "sel-engine-mode", "sel-model", "sel-effort", "sel-ov-model", "sel-ov-tier", "sel-wo-mode",
    "sel-wo-mode-inline", "sel-terminal-mode", "chk-auto-terminal", "chk-auto-terminal-quick",
  ].map(id => $<HTMLInputElement | HTMLSelectElement>(id));
  const saveSettings = async (changes: Partial<Settings>) => {
    if (pendingSettings) return;
    pendingSettings = changes;
    settingsControls.forEach(control => { control.disabled = true; });
    if (currentSnapshot) renderSettings(currentSnapshot);
    try {
      const snap = await callServer<Snapshot>("app_update_settings", {
        session_id: activeSessionId,
        scope,
        selected_job_id: selectedJobId || undefined,
        ...changes,
      });
      pendingSettings = null;
      applySnapshot(snap);
      showToast("设置已保存");
    } catch (err) {
      showToast(`保存失败: ${String(err)}`, true);
    } finally {
      pendingSettings = null;
      settingsControls.forEach(control => { control.disabled = false; });
      if (currentSnapshot) renderSettings(currentSnapshot);
    }
  };

  $("sel-sandbox").addEventListener("change", () => void saveSettings({ sandbox: $<HTMLSelectElement>("sel-sandbox").value as SandboxLevel }));
  $("sel-engine-mode").addEventListener("change", () => void saveSettings({ engineMode: $<HTMLSelectElement>("sel-engine-mode").value as EngineMode }));
  $("sel-model").addEventListener("change", () => {
    const m = $<HTMLSelectElement>("sel-model").value;
    const effs = getCodexEfforts(currentSnapshot, m, $<HTMLSelectElement>("sel-effort").value);
    const curEff = $<HTMLSelectElement>("sel-effort").value;
    const nextEff = effs.includes(curEff) ? curEff : effs.includes("high") ? "high" : effs[0] || "high";
    void saveSettings({ model: m, reasoningEffort: nextEff });
  });
  $("sel-effort").addEventListener("change", () => void saveSettings({ reasoningEffort: $<HTMLSelectElement>("sel-effort").value }));
  $("sel-ov-model").addEventListener("change", () => {
    const id = handleOverseerFamilyChange(currentSnapshot, $<HTMLSelectElement>("sel-ov-model"), $<HTMLSelectElement>("sel-ov-tier"));
    cacheLocalOverseerPrefs(id, undefined);
    void saveSettings({ overseerModel: id });
  });
  $("sel-ov-tier").addEventListener("change", () => {
    const id = $<HTMLSelectElement>("sel-ov-tier").value;
    cacheLocalOverseerPrefs(id, undefined);
    void saveSettings({ overseerModel: id });
  });
  $("sel-wo-mode").addEventListener("change", () => void saveSettings({ workOrderMode: $<HTMLSelectElement>("sel-wo-mode").value as WorkOrderMode }));
  $("sel-wo-mode-inline").addEventListener("change", () =>
    void saveSettings({ workOrderMode: ($("sel-wo-mode-inline") as HTMLSelectElement).value as WorkOrderMode })
  );
  $("sel-terminal-mode").addEventListener("change", () => void saveSettings({ terminalMode: $<HTMLSelectElement>("sel-terminal-mode").value as TerminalMode }));
  $("chk-auto-terminal").addEventListener("change", () =>
    void saveSettings({ autoOpenTerminal: ($("chk-auto-terminal") as HTMLInputElement).checked })
  );
  $("chk-auto-terminal-quick").addEventListener("change", () =>
    void saveSettings({ autoOpenTerminal: ($("chk-auto-terminal-quick") as HTMLInputElement).checked })
  );
  $("btn-proxy-7890")?.addEventListener("click", () => {
    const inp = $("inp-proxy-url") as HTMLInputElement | null;
    if (inp) inp.value = "http://127.0.0.1:7890";
    void saveSettings({ proxyUrl: "http://127.0.0.1:7890" });
  });
  $("btn-proxy-save")?.addEventListener("click", () => {
    const val = ($("inp-proxy-url") as HTMLInputElement | null)?.value.trim() || "";
    void saveSettings({ proxyUrl: val });
  });
  $("inp-proxy-url")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const val = ($("inp-proxy-url") as HTMLInputElement).value.trim();
      void saveSettings({ proxyUrl: val });
    }
  });

  const pillTokens = $("pill-tokens");
  const tokDrawer = $("token-drawer");
  let classicTokPinned = false;
  let classicTokTimer: number | null = null;
  const cancelClassicTokHide = () => {
    if (classicTokTimer !== null) {
      window.clearTimeout(classicTokTimer);
      classicTokTimer = null;
    }
  };
  const scheduleClassicTokHide = () => {
    if (classicTokPinned) return;
    cancelClassicTokHide();
    classicTokTimer = window.setTimeout(() => {
      classicTokTimer = null;
      if (!classicTokPinned) tokDrawer.classList.add("hidden");
    }, 240);
  };
  pillTokens.addEventListener("mouseenter", () => {
    cancelClassicTokHide();
    tokDrawer.classList.remove("hidden");
  });
  pillTokens.addEventListener("mouseleave", scheduleClassicTokHide);
  tokDrawer.addEventListener("mouseenter", cancelClassicTokHide);
  tokDrawer.addEventListener("mouseleave", scheduleClassicTokHide);
  pillTokens.addEventListener("click", () => {
    cancelClassicTokHide();
    if (classicTokPinned && !tokDrawer.classList.contains("hidden")) {
      classicTokPinned = false;
      tokDrawer.classList.add("hidden");
    } else {
      classicTokPinned = true;
      tokDrawer.classList.remove("hidden");
    }
  });
  $("pill-drafts").addEventListener("click", () => switchTab("orders"));
  $("pill-friction").addEventListener("click", () => switchTab("friction"));

  $("btn-desktop-width")?.addEventListener("click", async () => {
    if (!desktopBridge) return;
    const next = await desktopBridge.toggleCompactWidth();
    applyDesktopWindowState(next);
  });
  $("btn-desktop-pin")?.addEventListener("click", async () => {
    if (!desktopBridge) return;
    const next = await desktopBridge.setAlwaysOnTop(!(desktopWindowState?.alwaysOnTop ?? true));
    applyDesktopWindowState(next);
  });
  $("btn-pill-pin")?.addEventListener("click", async () => {
    if (!desktopBridge) return;
    const next = await desktopBridge.setAlwaysOnTop(!(desktopWindowState?.alwaysOnTop ?? true));
    applyDesktopWindowState(next);
  });
  $("btn-desktop-collapse")?.addEventListener("click", async () => {
    if (!desktopBridge) return;
    const next = await desktopBridge.setCollapsed(true);
    applyDesktopWindowState(next);
  });
  $("btn-pill-expand")?.addEventListener("click", async () => {
    if (!desktopBridge) return;
    const next = await desktopBridge.setCollapsed(false);
    applyDesktopWindowState(next);
    if(needsWorkspaceSnapshot()) void fetchSnapshot(false);
  });
  $("pill-draft-badge")?.addEventListener("click", async () => {
    if (!desktopBridge) return;
    projectCenter?.hide();
    const next = await desktopBridge.setCollapsed(false);
    applyDesktopWindowState(next);
    switchTab("orders");
    void fetchSnapshot(false);
  });
  $("btn-desktop-tray")?.addEventListener("click", () => void desktopBridge?.minimizeToTray());
  $("btn-pill-tray")?.addEventListener("click", () => void desktopBridge?.minimizeToTray());
  $("btn-desktop-close")?.addEventListener("click", () => void desktopBridge?.quitApp());
  $("btn-pill-close")?.addEventListener("click", () => void desktopBridge?.quitApp());

  $("btn-overseer-new")?.addEventListener("click", () => {
    if (currentSnapshot?.settings.activeController === "gemini") {
      switchTab("overseer");
      void chooseGemini("new");
      return;
    }
    overseerDraftMode = true;
    renderedOverseerKey = null;
    switchTab("overseer");
    if (currentSnapshot) renderOverseer(currentSnapshot, false);
  });

  $("btn-wo-select-all").addEventListener("click", () => {
    const orders = currentSnapshot?.workOrders || [];
    if (!orders.length) return;
    if (checkedOrderIds.size === orders.length) {
      checkedOrderIds.clear();
    } else {
      for (const o of orders) checkedOrderIds.add(o.id);
    }
    if (currentSnapshot) renderWorkOrders(currentSnapshot);
  });

  $("btn-wo-export-selected").addEventListener("click", () => {
    const ids = checkedOrderIds.size ? [...checkedOrderIds] : undefined;
    void exportWorkOrders(ids);
  });

  $("sel-session").addEventListener("change", () => {
    activeSessionId = ($("sel-session") as HTMLSelectElement).value || undefined;
    selectedJobId = null;
    void fetchSnapshot(false);
  });

  $("btn-scope").addEventListener("click", () => {
    if (scope === "all" && !activeSessionId) {
      const first = currentSnapshot?.sessions?.[0]?.sessionId;
      if (!first) {
        showToast("当前暂无可绑定的会话，保持全部会话视图", true);
        return;
      }
      activeSessionId = first;
    }
    scope = scope === "session" ? "all" : "session";
    void fetchSnapshot(false);
  });

  $("btn-clear-history").addEventListener("click", async () => {
    try {
      const snap = await callServer<Snapshot>("app_clear_history", { session_id: activeSessionId, scope });
      selectedJobId = null;
      applySnapshot(snap);
      showToast("已清理已结束任务");
    } catch (err) {
      showToast(String(err), true);
    }
  });

  $("btn-history-refresh").addEventListener("click", () => void loadLocalSessions());
  $("btn-history-search").addEventListener("click", () => void loadLocalSessions());
  $("inp-history-query").addEventListener("keydown", (e) => {
    if (e.key === "Enter") void loadLocalSessions();
  });

  $("btn-toggle-pin-form").addEventListener("click", () => {
    const f = $("pin-form");
    f.style.display = f.style.display === "none" ? "flex" : "none";
  });

  $("btn-save-pin").addEventListener("click", async () => {
    if (!activeSessionId) return showToast("请先绑定会话", true);
    const key = ($("inp-pin-key") as HTMLInputElement).value.trim();
    const title = ($("inp-pin-title") as HTMLInputElement).value.trim();
    const content = ($("inp-pin-content") as HTMLTextAreaElement).value.trim();
    if (!key || !title || !content) return showToast("请填完整 key、标题与内容", true);
    try {
      const snap = await callServer<Snapshot>("app_board_pin", {
        session_id: activeSessionId,
        key,
        title,
        content,
      });
      ($("inp-pin-key") as HTMLInputElement).value = "";
      ($("inp-pin-title") as HTMLInputElement).value = "";
      ($("inp-pin-content") as HTMLTextAreaElement).value = "";
      $("pin-form").style.display = "none";
      applySnapshot(snap);
      showToast("已置顶契约");
    } catch (err) {
      showToast(String(err), true);
    }
  });

  $("btn-clear-board").addEventListener("click", async () => {
    if (!activeSessionId) return showToast("请先绑定会话", true);
    try {
      const snap = await callServer<Snapshot>("app_board_clear", { session_id: activeSessionId });
      applySnapshot(snap);
      showToast("黑板已清空");
    } catch (err) {
      showToast(String(err), true);
    }
  });

  $("btn-post-board").addEventListener("click", async () => {
    if (!activeSessionId) return showToast("请先绑定会话", true);
    const body = ($("inp-board-body") as HTMLTextAreaElement).value.trim();
    if (!body) return;
    try {
      const snap = await callServer<Snapshot>("app_board_post", {
        session_id: activeSessionId,
        type: ($("sel-board-type") as HTMLSelectElement).value as BoardMessageType,
        to: ($("sel-board-to") as HTMLSelectElement).value || "overseer",
        body,
      });
      ($("inp-board-body") as HTMLTextAreaElement).value = "";
      applySnapshot(snap);
      showToast("留言已发送");
    } catch (err) {
      showToast(String(err), true);
    }
  });

  $("btn-reverse-refresh").addEventListener("click", () => void loadReverseLogs());
  $("btn-health-reprobe").addEventListener("click", () => void loadHealth(true));

  $("sel-friction-filter").addEventListener("change", () => {
    frictionFilter = ($("sel-friction-filter") as HTMLSelectElement).value as typeof frictionFilter;
    if (currentSnapshot) renderFrictions(currentSnapshot);
  });

  $("btn-toggle-friction-form").addEventListener("click", () => {
    const f = $("friction-form");
    f.style.display = f.style.display === "none" ? "flex" : "none";
  });

  $("btn-save-friction").addEventListener("click", async () => {
    const summary = ($("inp-fr-summary") as HTMLInputElement).value.trim();
    if (!summary) return showToast("请先填写不流畅环节描述", true);
    try {
      const snap = await callServer<Snapshot>("app_log_friction", {
        session_id: activeSessionId,
        scope,
        selected_job_id: selectedJobId || undefined,
        summary,
        category: ($("sel-fr-category") as HTMLSelectElement).value as FrictionCategory,
        severity: ($("sel-fr-severity") as HTMLSelectElement).value as FrictionSeverity,
        phase: ($("sel-fr-phase") as HTMLSelectElement).value as FrictionPhase,
        detail: ($("inp-fr-detail") as HTMLTextAreaElement).value.trim() || undefined,
        suggestion: ($("inp-fr-suggestion") as HTMLInputElement).value.trim() || undefined,
      });
      ($("inp-fr-summary") as HTMLInputElement).value = "";
      ($("inp-fr-detail") as HTMLTextAreaElement).value = "";
      ($("inp-fr-suggestion") as HTMLInputElement).value = "";
      $("friction-form").style.display = "none";
      applySnapshot(snap);
      showToast("已记录一条执行卡顿");
    } catch (err) {
      showToast(`保存失败: ${String(err)}`, true);
    }
  });

  $("btn-export-friction").addEventListener("click", async () => {
    try {
      const res = await callServer<{ markdown: string; count: number; openCount: number; frictionIds: string[] }>(
        "app_export_friction",
        { session_id: activeSessionId, scope }
      );
      if (!res.count || !res.markdown) {
        showToast("当前没有可导出的卡顿日志", true);
        return;
      }
      await copyOrDownloadMarkdown(res.markdown, `friction-report-${res.count}.md`, ` ${res.count} 条卡顿分析报告`);
    } catch (err) {
      showToast(`导出失败: ${String(err)}`, true);
    }
  });

  $("btn-clear-friction").addEventListener("click", async () => {
    try {
      const snap = await callServer<Snapshot>("app_clear_friction", {
        session_id: activeSessionId,
        scope,
        selected_job_id: selectedJobId || undefined,
        mode: "resolved",
      });
      applySnapshot(snap);
      showToast("已清理已优化/忽略的卡顿记录");
    } catch (err) {
      showToast(String(err), true);
    }
  });

  document.querySelectorAll<HTMLButtonElement>("[data-engine-action]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        const snap = await callServer<Snapshot>("app_control_engine", {
        session_id: activeSessionId,
        scope,
        selected_job_id: selectedJobId || undefined,
        action: btn.dataset.engineAction,
      });
        applySnapshot(snap);
        showToast(`引擎操作: ${btn.dataset.engineAction}`);
      } catch (err) {
        showToast(String(err), true);
      }
    });
  });
}

app.ontoolinput = ({ arguments: args }) => {
  const a = args as Record<string, unknown> | undefined;
  if (typeof a?.session_id === "string" && a.session_id.trim()) {
    activeSessionId = a.session_id.trim();
  }
  if (typeof a?.job_id === "string" && a.job_id.trim()) {
    selectedJobId = a.job_id.trim();
  }
  if (typeof a?.tab === "string") {
    switchTab(a.tab as TabId);
  }
};

app.ontoolresult = (result) => {
  const sc = result.structuredContent as Snapshot | undefined;
  if (!result.isError && sc?.engine && sc?.settings) {
    applySnapshot(sc);
  }
};

app.onhostcontextchanged = (ctx) => {
  applyHostTheme(ctx as Record<string, unknown>);
};

async function init(): Promise<void> {
  let savedStyle: string | null = null;
  let savedTheme: string | null = null;
  let savedFrontend: string | null = null;
  try {
    savedStyle = window.localStorage.getItem("bridge-ui-style");
    savedTheme = window.localStorage.getItem("bridge-theme");
    savedFrontend = window.localStorage.getItem("bridge-frontend");
  } catch { /* ignore */ }
  applyUiStyle((savedStyle as UiStylePreset) || "apple", false);
  if (savedTheme === "dark" || savedTheme === "light") {
    applyTheme(savedTheme);
  } else {
    // Apple / macOS airy light-first default in standalone desktop HUD.
    const defaultDark = window.codexBridgeDesktop?.platform === "desktop"
      ? false
      : Boolean(window.matchMedia?.("(prefers-color-scheme: dark)").matches);
    applyTheme(defaultDark ? "dark" : "light");
  }

  const studioRoot = $("studio-shell");
  if (studioRoot) {
    studioFrontend = createStudioFrontend(studioRoot, {
      getSnapshot: () => currentSnapshot,
      getDesktopState: () => desktopWindowState,
      isDesktop: () => isDesktopMode,
      getSelectedOverseerId: () => selectedOverseerId,
      setSelectedOverseerId: (id) => { selectedOverseerId = id; },
      getSelectedOrderId: () => selectedOrderId,
      setSelectedOrderId: (id) => { selectedOrderId = id; },
      getSelectedJobId: () => selectedJobId,
      setSelectedJobId: (id) => { selectedJobId = id; },
      getActiveSessionId: () => activeSessionId,
      getScope: () => scope,
      callServer,
      applySnapshot,
      refreshSnapshot: fetchSnapshot,
      openTerminal,
      exportWorkOrder: (id) => exportWorkOrders([id]),
      pickDirectory: async (cur) => (desktopBridge ? desktopBridge.pickDirectory(cur) : { canceled: true, path: null }),
      toggleTheme: () => {
        const cur = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
        const next = cur === "dark" ? "light" : "dark";
        applyTheme(next);
        try { window.localStorage.setItem("bridge-theme", next); } catch { /* ignore */ }
      },
      switchFrontend: () => toggleFrontendMode(),
      togglePin: async () => {
        if (!desktopBridge) return;
        const next = await desktopBridge.setAlwaysOnTop(!(desktopWindowState?.alwaysOnTop ?? true));
        applyDesktopWindowState(next);
      },
      collapsePill: async () => {
        if (!desktopBridge) return;
        const next = await desktopBridge.setCollapsed(true);
        applyDesktopWindowState(next);
      },
      hideToTray: async () => { await desktopBridge?.minimizeToTray(); },
      quitApp: async () => { await desktopBridge?.quitApp(); },
      showToast,
      esc,
      fmtRelTime,
      fmtDurationMs,
      fmtTokens,
      fmtCacheRate,
      fmtUsageTooltip,
      renderMarkdown,
      renderDiffHtml,
      renderTraceTimelineHtml,
      stripCritiqueSection,
      extractCritiqueHighlights,
      extractLeadSentence,
      splitMarkdownSections,
      buildWorkOrderTurns,
      getPairedWorkOrderUsage,
      getThreadLease,
      formatLeaseTag,
      collectRecentDirectories,
      steerQueue: steerQueueTarget,
      resumeQueueAndDrain,
      resumeGoalNow,
      openBtwDrawer: (btwCtx, initialQuestion, autoSend) => getBtwDrawer().open(btwCtx, initialQuestion, autoSend),
      toggleBtwDrawer: (btwCtx) => getBtwDrawer().toggle(btwCtx),
      compactWorkOrder,
      openGeminiWeb,
      copyGeminiTaskPrompt,
      sendGeminiWeb,
      geminiCanSend,
      geminiConversationCount: () => geminiSidebarChats(geminiWebState, readGeminiDraft).length,
      chooseGemini,
      switchActiveController,
    });
  }
  applyFrontendMode(savedFrontend === "classic" ? "classic" : "studio", false);
  bindEvents();

  if (window.codexBridgeDesktop?.platform === "desktop") {
    desktopBridge = window.codexBridgeDesktop;
    document.addEventListener("click",e=>{
      if ((e.target as HTMLElement)?.closest?.("[data-collaboration-open]")) {
        showCollaboration(currentSnapshot?.registeredProjects || [],selectedProject(currentSnapshot),callServer,{
          plan:askParallelPlanner,
          pick:async()=>desktopBridge ? (await desktopBridge.pickDirectory()).path : null,
          registered:()=>void fetchSnapshot(true),
        });
        return;
      }
      if (!(e.target as HTMLElement)?.closest?.("[data-bridge-resources]")) return;
      if (!desktopBridge?.resources || !desktopBridge.setResourceMode) return showToast("请重启新版桌面端",true);
      showResources(desktopBridge as ResourceApi,()=>void fetchSnapshot(true),()=>currentSnapshot,callServer);
    });
    desktopBridge.onGeminiWeb?.(updateGeminiWeb);
    refreshGeminiWeb();
    isDesktopMode = true;
    scope = "all";
    activeSessionId = undefined;
    document.documentElement.dataset.desktop = "true";
    if(desktopBridge.projectCenter) {
      projectCenter=mountProjectCenter({
        call:desktopBridge.projectCenter,
        newDraft:async text=>{
          await fetchSnapshot(false);
          if(!currentSnapshot)throw Error("请先核对主控状态");
          const gemini=currentSnapshot.settings.activeController==="gemini";
          if(gemini) {
            if(!desktopBridge?.geminiWeb||choosingGemini)throw Error("请先核对 Gemini 连接");
            await chooseGemini("new");
            const b=geminiWebState.binding;
            if(failedChoice||!b?.profile||!b.url.startsWith("new:"))throw Error("未能确认 Gemini 新对话，保留原草稿");
            const existing=readGeminiDraft(b.profile,b.url);
            if(existing.text||existing.request)throw Error("请先处理原 Gemini 草稿");
            localStorage.setItem(geminiDraftKey(b.profile,b.url),text);
          }
          if(frontendMode==="studio"&&studioFrontend)studioFrontend.openNewWithDraft("overseer",undefined,text,true);
          else {
            if(!gemini&&overseerDraftByThread.get("__new__"))throw Error("请先处理工作台已有的新对话草稿");
            if(!gemini)overseerDraftByThread.set("__new__",text);
            overseerDraftMode=true;
            renderedOverseerKey=null;
            switchTab("overseer");
            rerenderActiveFrontend();
          }
          if(gemini)syncGeminiControls();
        },
        workbench:()=>void fetchSnapshot(false),
        register:()=>showCollaboration([],"",callServer,{
          pick:async()=>desktopBridge ? (await desktopBridge.pickDirectory()).path : null,
          registered:()=>{void projectCenter?.refresh();},
        }),
        enter:async (p,task)=>{
          if(task?.order && dirtyOrderId && dirtyOrderId!==task.order) throw Error("请先在工作台处理尚未保存的工单改动");
          if(!currentSnapshot||scope!=="all"||task?.order||!currentSnapshot.registeredProjects?.includes(p.name)) {
            scope="all";activeSessionId=undefined;
            await fetchSnapshot(false);
          }
          if(!currentSnapshot) throw Error("工作台尚未就绪，请稍后重试");
          if(task?.order) {
            if(!currentSnapshot.workOrders.some(o=>o.id===task.order)) throw Error("工单已变化，请刷新项目中心");
            if(frontendMode==="studio") studioFrontend?.jumpToOrder(task.order);
            else jumpToWorkOrder(task.order);
            return;
          }
          await showTaskContext(p.name,currentSnapshot.settings.activeController==="gemini",displayedGemini(),
            callServer,deliverProjectContext,{registration:p.reg,task:task?.context});
          chooseRelayProject(p.name);
        },
      });
    }
    const healthTitle = $("health-engine-title");
    if (healthTitle) healthTitle.textContent = "桌面端引擎控制与版本探测（不影响 CLI 会话）";

    desktopBridge.onWindowStateChange((st) => applyDesktopWindowState(st));
    desktopBridge.onTurnSettled?.(()=>{
      void projectCenter?.refresh();
      if(!needsWorkspaceSnapshot())return;
      if (snapshotPending) pendingTurnUpdate=true;
      else if (desktopInterval) void fetchSnapshot(true);
    });
    desktopBridge.onSummaryChange((summary) => {
      desktopSummary = summary;
      renderDesktopPill(summary);
      if(projectCenter?.visible)syncDesktopPolling();
    });
    desktopBridge.onNavigateTab((tab) => {
      projectCenter?.hide();
      if(frontendMode==="studio"&&tab!=="orders")applyFrontendMode("classic",false);
      switchTab(tab);
      void fetchSnapshot(false).then(()=>{
        if(frontendMode==="studio"&&tab==="orders")document.querySelector<HTMLButtonElement>('[data-st-nav="orders"]')?.click();
      });
    });

    try {
      const st = await desktopBridge.getWindowState();
      applyDesktopWindowState(st);
      if (st.collapsed || !st.visible) {
        desktopSummary = await desktopBridge.getDesktopSummary().catch(()=>null);
        renderDesktopPill(desktopSummary);
      } else if(needsWorkspaceSnapshot()) await fetchSnapshot(false);
      syncDesktopPolling();
    } catch (err) {
      showToast(`桌面桥接初始化失败: ${String(err)}`, true);
    }
    return;
  }

  const isIframe = window.self !== window.top;
  if (!isIframe) {
    standalonePreview = true;
    $("preview-badge").style.display = "inline-flex";
    applySnapshot(MOCK_SNAPSHOT);
    return;
  }

  try {
    await Promise.race([
      app.connect(),
      new Promise((_, reject) => window.setTimeout(() => reject(new Error("MCP host connect timeout")), 2500)),
    ]);
    applyHostTheme(app.getHostContext() as Record<string, unknown> | undefined);
    const caps = app.getHostCapabilities() as Record<string, unknown> | undefined;
    canSendMessage = Boolean(caps && (caps.message || caps.sendMessage));
    await fetchSnapshot(false);
  } catch {
    standalonePreview = true;
    $("preview-badge").style.display = "inline-flex";
    applySnapshot(MOCK_SNAPSHOT);
  }
}

void init();
