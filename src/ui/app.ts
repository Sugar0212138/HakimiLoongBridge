import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import {
  MOCK_HEALTH,
  MOCK_LOCAL_DETAIL,
  MOCK_LOCAL_SESSIONS,
  MOCK_REVERSE_LOGS,
  MOCK_SNAPSHOT,
} from "./mock-snapshot.js";
import type {
  BoardMessageType,
  EngineMode,
  FrictionCategory,
  FrictionPhase,
  FrictionRecord,
  FrictionSeverity,
  HealthReport,
  JobDetail,
  LocalSessionDetail,
  LocalSessionSourceInfo,
  LocalSessionSummary,
  ReverseCallRecord,
  SandboxLevel,
  ScopeMode,
  Settings,
  Snapshot,
  TabId,
  TerminalMode,
  ToolCapability,
  WorkOrder,
  WorkOrderMode,
} from "./types.js";

interface ToolCallEnvelope<T = unknown> {
  isError?: boolean;
  structuredContent?: T;
  content?: Array<{ type: string; text?: string }>;
}

const app = new App({ name: "agy-codex-bridge-monitor", version: "0.2.2" }, {});

let standalonePreview = false;
let canSendMessage = false;
let activeTab: TabId = "orders";
let activeJobSubtab: "overview" | "trace" | "prompts" | "diff" = "overview";
let activeSessionId: string | undefined;
let scope: ScopeMode = "session";
let selectedJobId: string | null = null;
let selectedOrderId: string | null = null;
let dirtyOrderId: string | null = null;
let renderedOrderKey: string | null = null;
const checkedOrderIds = new Set<string>();
let selectedLocalThreadId: string | null = null;
let frictionFilter: "all" | "open" | "high" = "all";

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

function applyTheme(theme: "light" | "dark"): void {
  document.documentElement.setAttribute("data-theme", theme);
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
  if (standalonePreview) {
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
  cwd?: string;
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

  const draftEl = $("pill-drafts");
  if ((snap.counts.draftWorkOrders || 0) > 0) {
    draftEl.style.display = "inline-flex";
    draftEl.textContent = `${snap.counts.draftWorkOrders} 待审工单`;
  } else {
    draftEl.style.display = "none";
  }

  const frEl = $("pill-friction");
  const openFr = snap.counts.openFrictions || 0;
  if (openFr > 0) {
    frEl.style.display = "inline-flex";
    frEl.textContent = `${openFr} 卡顿待优化`;
  } else {
    frEl.style.display = "none";
  }

  const runEl = $("pill-running");
  if (snap.engine.runningJobs > 0) {
    runEl.style.display = "inline-flex";
    runEl.textContent = `${snap.engine.runningJobs} running`;
  } else {
    runEl.style.display = "none";
  }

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

  const modelSel = $("sel-model") as HTMLSelectElement;
  const models = snap.models || [];
  const options = [
    `<option value="">(Codex 默认模型)</option>`,
    ...models.map((m) => `<option value="${esc(m.id)}">${esc(m.displayName || m.id)}</option>`),
  ];
  if (settings.model && !models.some((m) => m.id === settings.model)) {
    options.push(`<option value="${esc(settings.model)}">${esc(settings.model)}</option>`);
  }
  modelSel.innerHTML = options.join("");
  modelSel.value = settings.model || "";

  const sessSel = $("sel-session") as HTMLSelectElement;
  const sessOpts = snap.sessions.map(
    (s) => `<option value="${esc(s.sessionId)}">${esc(s.label)} (${s.jobCount})</option>`
  );
  if (activeSessionId && !snap.sessions.some((s) => s.sessionId === activeSessionId)) {
    sessOpts.unshift(`<option value="${esc(activeSessionId)}">${esc(activeSessionId.slice(0, 16))}</option>`);
  }
  sessSel.innerHTML = sessOpts.length ? sessOpts.join("") : `<option value="">未绑定会话</option>`;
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

  listEl.innerHTML = orders
    .map((wo) => {
      const sel = wo.id === selectedOrderId ? " selected" : "";
      const checked = checkedOrderIds.has(wo.id) ? " checked" : "";
      return `
        <div class="item-row${sel}" data-wo-id="${esc(wo.id)}">
          <div class="item-row-top">
            <label class="row grow" style="min-width:0; cursor:pointer">
              <input type="checkbox" data-wo-check="${esc(wo.id)}"${checked} style="width:15px;height:15px;flex:0 0 auto;accent-color:var(--primary)" />
              <span class="badge badge-mono">${esc(wo.id)}</span>
              <span class="item-title" title="${esc(wo.title)}">${esc(wo.title)}</span>
            </label>
            <span class="badge ${woStatusBadge(wo.status)}">${esc(woStatusLabel(wo.status))}</span>
          </div>
          <div class="item-meta">
            <span class="badge badge-outline">${esc(wo.sandbox)}</span>
            ${wo.worktree ? `<span class="badge badge-sky">worktree</span>` : ""}
            ${wo.requireCritique ? `<span class="badge badge-outline">含质疑</span>` : ""}
            ${wo.jobId ? `<span class="badge badge-outline badge-mono">job:${esc(wo.jobId.slice(0, 8))}</span>` : ""}
            <span class="grow truncate">${esc(wo.agentName)}</span>
            <span>${fmtRelTime(wo.updatedAt)}</span>
          </div>
        </div>
      `;
    })
    .join("");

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
      }
      selectedOrderId = nextId;
      renderWorkOrders(snap, false);
    });
  });

  const active = orders.find((o) => o.id === selectedOrderId) || null;
  renderWorkOrderDetail(active, snap, preserveDetail);
}

function renderWorkOrderDetail(wo: WorkOrder | null, snap: Snapshot, preserveDetail = false): void {
  const host = $("order-detail-container");
  if (!wo) {
    renderedOrderKey = null;
    host.innerHTML = "";
    return;
  }

  const nextKey = `${wo.id}:${wo.status}:${wo.updatedAt}`;
  const editingInside = Boolean(document.activeElement && host.contains(document.activeElement));
  if (preserveDetail && renderedOrderKey?.startsWith(`${wo.id}:${wo.status}:`) && (dirtyOrderId === wo.id || editingInside)) {
    return;
  }
  renderedOrderKey = nextKey;

  if (wo.status === "draft") {
    const needsRaise = wo.sandbox !== "read-only" && snap.settings.sandbox === "read-only";
    host.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div class="row">
            <span class="badge badge-amber">待审草稿</span>
            <span class="card-title mono">${esc(wo.id)}</span>
          </div>
          <button id="btn-wo-cancel" class="btn btn-xs btn-destructive">取消工单</button>
        </div>
        <div class="card-body">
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
          <div class="row">
            <div class="grow">
              <label class="field-label" for="wo-edit-sandbox">本次执行沙箱</label>
              <select id="wo-edit-sandbox" class="select">
                <option value="read-only"${wo.sandbox === "read-only" ? " selected" : ""}>read-only (仅只读)</option>
                <option value="workspace-write"${wo.sandbox === "workspace-write" ? " selected" : ""}>workspace-write (工作区可写)</option>
                <option value="danger-full-access"${wo.sandbox === "danger-full-access" ? " selected" : ""}>danger-full-access (慎用)</option>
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

    const collectDraft = () => ({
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
      worktree: ($("wo-edit-worktree") as HTMLInputElement).checked,
      requireCritique: ($("wo-edit-critique") as HTMLInputElement).checked,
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

    $("btn-wo-approve")?.addEventListener("click", async () => {
      const btn = $("btn-wo-approve") as HTMLButtonElement | null;
      if (btn) btn.disabled = true;
      try {
        const next = await callServer<Snapshot>("app_approve_work_order", {
          ...collectDraft(),
          raiseCeilingIfNeeded: ($("wo-edit-raise") as HTMLInputElement).checked,
        });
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
    return;
  }

  host.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div class="row">
          <span class="badge ${woStatusBadge(wo.status)}">${esc(woStatusLabel(wo.status))}</span>
          <span class="card-title mono">${esc(wo.id)}</span>
        </div>
        <div class="row">
          ${wo.jobId ? `<button id="btn-wo-goto-job" class="btn btn-xs">查看轨迹/Diff</button>` : ""}
          ${wo.jobId ? `<button id="btn-wo-open-terminal" class="btn btn-xs" title="弹出独立终端实时滚日志 / 打开日常 Codex 界面">终端 / Codex</button>` : ""}
          <button id="btn-wo-export-one" class="btn btn-xs">导出 MD</button>
        </div>
      </div>
      <div class="card-body">
        <div style="font-weight:600;font-size:14px">${esc(wo.title)}</div>
        <div class="muted mono truncate">${esc(wo.cwd)} · sandbox=${esc(wo.sandbox)} · worktree=${wo.worktree}</div>
        ${wo.goal ? `<div><span class="field-label">目标</span><div class="turn-text">${esc(wo.goal)}</div></div>` : ""}
        ${
          wo.scopeFiles.length
            ? `<div><span class="field-label">允许范围</span><ul class="wo-spec-list mono">${wo.scopeFiles
                .map((f) => `<li>${esc(f)}</li>`)
                .join("")}</ul></div>`
            : ""
        }
        ${
          wo.constraints.length
            ? `<div><span class="field-label">约束条件</span><ul class="wo-spec-list">${wo.constraints
                .map((c) => `<li>${esc(c)}</li>`)
                .join("")}</ul></div>`
            : ""
        }
        ${
          wo.verification.length
            ? `<div><span class="field-label">验收项</span><ul class="wo-spec-list mono">${wo.verification
                .map((v) => `<li>${esc(v)}</li>`)
                .join("")}</ul></div>`
            : ""
        }
        <div>
          <span class="field-label">原始任务指令</span>
          <div class="prose-block">${esc(wo.prompt)}</div>
        </div>
        <div>
          <label class="field-label" for="wo-decision-note">主控 / 用户验收备注</label>
          <textarea id="wo-decision-note" class="textarea" style="min-height:54px" placeholder="记录核查结论、合并结果或返工意见...">${esc(wo.decisionNote || "")}</textarea>
        </div>
        <div class="row-between">
          <button id="btn-wo-mark-rework" class="btn btn-xs">标为待返工</button>
          <button id="btn-wo-mark-approved" class="btn btn-primary btn-xs">验收通过</button>
        </div>
      </div>
    </div>
  `;

  $("btn-wo-goto-job")?.addEventListener("click", () => {
    if (!wo.jobId) return;
    selectedJobId = wo.jobId;
    switchTab("tasks");
    void fetchSnapshot(false);
  });

  $("btn-wo-open-terminal")?.addEventListener("click", () => {
    if (!wo.jobId) return;
    void openTerminal({ job_id: wo.jobId });
  });

  $("btn-wo-export-one")?.addEventListener("click", () => void exportWorkOrders([wo.id]));

  $("wo-decision-note")?.addEventListener("input", () => { dirtyOrderId = wo.id; });

  $("btn-wo-mark-approved")?.addEventListener("click", async () => {
    try {
      const note = ($("wo-decision-note") as HTMLTextAreaElement).value.trim();
      const next = await callServer<Snapshot>("app_update_work_order", {
        work_order_id: wo.id,
        session_id: wo.sessionId || activeSessionId,
        scope,
        status: "approved",
        decisionNote: note || undefined,
      });
      dirtyOrderId = null;
      renderedOrderKey = null;
      applySnapshot(next);
      showToast(`工单 ${wo.id} 已标记验收通过`);
    } catch (err) {
      showToast(String(err), true);
    }
  });

  $("btn-wo-mark-rework")?.addEventListener("click", async () => {
    try {
      const note = ($("wo-decision-note") as HTMLTextAreaElement).value.trim();
      const next = await callServer<Snapshot>("app_update_work_order", {
        work_order_id: wo.id,
        session_id: wo.sessionId || activeSessionId,
        scope,
        status: "rework",
        decisionNote: note || undefined,
      });
      dirtyOrderId = null;
      renderedOrderKey = null;
      applySnapshot(next);
      showToast(`工单 ${wo.id} 已标为待返工`);
    } catch (err) {
      showToast(String(err), true);
    }
  });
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
            <span class="badge badge-outline badge-mono">${esc(job.driver)}</span>
            <span class="badge badge-outline">${esc(job.sandbox)}</span>
            ${job.whipCount > 0 ? `<span class="badge badge-amber">whip ×${job.whipCount}</span>` : ""}
            ${job.worktreePath ? `<span class="badge badge-sky">worktree</span>` : ""}
            <span class="grow truncate">${esc(job.agentName)}</span>
            <span>${fmtRelTime(job.updatedAt)}</span>
          </div>
        </div>
      `;
    })
    .join("");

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
            ? `<div class="alert alert-amber">
                <div class="alert-title">Codex 对方案的质疑与风险提示（主控需独立核实）</div>
                <div style="white-space:pre-wrap">${esc(job.critiqueExcerpt)}</div>
               </div>`
            : ""
        }
        ${
          job.error
            ? `<div class="alert alert-rose"><div class="alert-title">错误</div><div class="mono">${esc(job.error)}</div></div>`
            : ""
        }
        <div>
          <span class="field-label">Codex 最终回复</span>
          <div class="prose-block">${esc(job.lastResponse || (job.status === "running" ? "任务执行中..." : "(无回复文本)"))}</div>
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
    });
  });

  $("btn-open-job-terminal")?.addEventListener("click", () => {
    void openTerminal({ job_id: job.jobId });
  });

  $("btn-abort-job")?.addEventListener("click", async () => {
    try {
      const snap = await callServer<Snapshot>("app_abort_job", { job_id: job.jobId, session_id: activeSessionId });
      applySnapshot(snap);
      showToast("已发送中止信号");
    } catch (err) {
      showToast(String(err), true);
    }
  });

  $("btn-delete-job")?.addEventListener("click", async () => {
    try {
      const snap = await callServer<Snapshot>("app_delete_job", { job_id: job.jobId, session_id: activeSessionId });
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

  listEl.innerHTML = localSessions
    .map((s) => {
      const sel = s.id === selectedLocalThreadId ? " selected" : "";
      return `
        <div class="item-row${sel}" data-local-id="${esc(s.id)}">
          <div class="item-row-top">
            <span class="item-title" title="${esc(s.title)}">${esc(s.title || s.id)}</span>
            <span class="badge ${s.available ? "badge-emerald" : "badge-amber"}">${s.available ? "可读" : "缺失"}</span>
          </div>
          <div class="item-meta">
            <span class="mono">${esc(s.id.slice(0, 12))}…</span>
            ${s.cliVersion ? `<span class="badge badge-outline badge-mono">v${esc(s.cliVersion)}</span>` : ""}
            <span>${fmtBytes(s.fileSizeBytes)}</span>
            <span class="grow truncate">${esc(s.cwd || "")}</span>
            <span>${fmtRelTime(s.updatedAt)}</span>
          </div>
        </div>
      `;
    })
    .join("");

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

  host.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div class="grow" style="min-width:0">
          <div class="card-title truncate">${esc(d.title || d.id)}</div>
          <div class="card-subtitle mono truncate">${esc(d.id)} · ${d.totalTurnsFound} turns${d.truncated ? " (已截断)" : ""}</div>
        </div>
      </div>
      <div class="card-body">
        <div class="row-wrap">
          <button id="btn-import-local" class="btn btn-xs btn-primary">让主控读取此对话</button>
          <button id="btn-resume-local" class="btn btn-xs">从此线程续接任务</button>
          <button id="btn-open-local-terminal" class="btn btn-xs" ${d.lookupStatus === "missing_file" ? "disabled" : ""} title="在独立终端直接运行 codex resume 打开日常界面">在终端打开 Codex</button>
        </div>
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
  $("btn-open-local-terminal")?.addEventListener("click", () => {
    void openTerminal({ thread_id: d.id, cwd: d.cwd, mode: "tui-only" });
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

function applySnapshot(snap: Snapshot, isSilentPoll = false): void {
  if (currentSnapshot && snap.settings.revision < currentSnapshot.settings.revision) {
    snap = { ...snap, settings: currentSnapshot.settings };
  }
  currentSnapshot = snap;
  if (snap.activeSessionId && !activeSessionId) {
    activeSessionId = snap.activeSessionId;
  }
  if (snap.requestedTab) {
    switchTab(snap.requestedTab);
  }
  renderTopbar(snap);
  renderSettings(snap);
  renderWorkOrders(snap, isSilentPoll);
  renderTasks(snap);
  renderBoard(snap);
  renderFrictions(snap);

  const hasRunning = snap.engine.runningJobs > 0 || snap.jobs.some((j) => j.status === "running");
  syncLiveClock(hasRunning);

  if (snap.engine.runningJobs > 0 && !pollTimer) {
    pollTimer = window.setInterval(() => void fetchSnapshot(true), 2500);
  } else if (snap.engine.runningJobs === 0 && pollTimer) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function fetchSnapshot(silent = false): Promise<void> {
  try {
    const snap = await callServer<Snapshot>("app_get_snapshot", {
      session_id: activeSessionId,
      scope,
      selected_job_id: selectedJobId || undefined,
      include_diff: activeJobSubtab === "diff" || activeJobSubtab === "overview",
    });
    applySnapshot(snap, silent);
  } catch (err) {
    if (!silent) showToast(`刷新失败: ${String(err)}`, true);
  }
}

function bindEvents(): void {
  document.querySelectorAll<HTMLButtonElement>(".tab-trigger").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.tab as TabId | undefined;
      if (tab) switchTab(tab);
    });
  });

  $("btn-toggle-settings").addEventListener("click", () => {
    $("settings-drawer").classList.toggle("hidden");
  });

  $("btn-theme").addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
    applyTheme(cur === "dark" ? "light" : "dark");
  });

  $("btn-refresh").addEventListener("click", () => {
    void fetchSnapshot(false);
    if (activeTab === "history") void loadLocalSessions();
    if (activeTab === "reverse") void loadReverseLogs();
    if (activeTab === "health") void loadHealth(true);
  });

  const settingsControls = [
    "sel-sandbox", "sel-engine-mode", "sel-model", "sel-effort", "sel-wo-mode",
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
  $("sel-model").addEventListener("change", () => void saveSettings({ model: $<HTMLSelectElement>("sel-model").value }));
  $("sel-effort").addEventListener("change", () => void saveSettings({ reasoningEffort: $<HTMLSelectElement>("sel-effort").value }));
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

  $("pill-drafts").addEventListener("click", () => switchTab("orders"));
  $("pill-friction").addEventListener("click", () => switchTab("friction"));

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
  const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  applyTheme(prefersDark ? "dark" : "light");
  bindEvents();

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
