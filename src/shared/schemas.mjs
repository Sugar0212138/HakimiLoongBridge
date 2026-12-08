import { z } from "zod";

export const APP_URI = "ui://agy-codex-bridge/monitor.html";
export const APP_MIME_TYPE = "text/html;profile=mcp-app";
export const APP_ONLY_META = Object.freeze({ ui: { visibility: ["app"] } });
export const APP_TOOL_NAMES = Object.freeze([
  "app_get_snapshot",
  "app_update_settings",
  "app_control_engine",
  "app_abort_job",
  "app_delete_job",
  "app_clear_history",
  "app_board_post",
  "app_board_pin",
  "app_board_unpin",
  "app_board_clear",
  "app_list_local_sessions",
  "app_read_local_session",
  "app_list_reverse_logs",
  "app_run_health_check",
  "app_open_terminal",
  "app_dispatch_task",
  "app_reply_work_order",
  "app_overseer_send",
  "app_overseer_abort",
  "app_overseer_delete",
  "app_update_work_order",
  "app_approve_work_order",
  "app_delete_work_order",
  "app_assign_work_order_thread",
  "app_export_work_orders",
  "app_log_friction",
  "app_update_friction",
  "app_clear_friction",
  "app_export_friction",
  "app_steer_job",
  "app_compact_thread",
  "app_btw_ask",
]);

export const SANDBOX_VALUES = /** @type {const} */ ([
  "read-only",
  "workspace-write",
  "danger-full-access",
]);
export const SANDBOX_ENUM = z.enum(SANDBOX_VALUES);
export const SANDBOX_RANK = Object.freeze({
  "read-only": 0,
  "workspace-write": 1,
  "danger-full-access": 2,
});

export const ENGINE_MODE_VALUES = /** @type {const} */ ([
  "auto",
  "app-server",
  "exec",
]);
export const ENGINE_MODE_ENUM = z.enum(ENGINE_MODE_VALUES);

export const ACTIVE_DRIVER_ENUM = z.enum(["app-server", "exec", "none"]);
export const ENGINE_STATE_ENUM = z.enum(["idle", "starting", "ready", "degraded", "error"]);

export const JOB_STATUS_VALUES = /** @type {const} */ ([
  "running",
  "completed",
  "failed",
  "aborted",
]);
export const JOB_STATUS_ENUM = z.enum(JOB_STATUS_VALUES);

export const SCOPE_ENUM = z.enum(["session", "all"]);
export const TAB_ENUM = z.enum(["overseer", "orders", "tasks", "history", "board", "reverse", "friction", "health"]);
export const OVERSEER_MODE_VALUES = /** @type {const} */ (["auto", "accept-edits", "plan"]);
export const OVERSEER_MODE_ENUM = z.enum(OVERSEER_MODE_VALUES);

export const FRICTION_CATEGORY_VALUES = /** @type {const} */ ([
  "work_order_gate",
  "sandbox_downgrade",
  "engine_fallback",
  "sync_wait_timeout",
  "turn_failure",
  "rework_whip",
  "thread_lock_unload",
  "terminal_launch",
  "worktree_issue",
  "reverse_bridge",
  "local_history",
  "manual_note",
]);
export const FRICTION_CATEGORY_ENUM = z.enum(FRICTION_CATEGORY_VALUES);

export const FRICTION_SEVERITY_VALUES = /** @type {const} */ (["low", "medium", "high"]);
export const FRICTION_SEVERITY_ENUM = z.enum(FRICTION_SEVERITY_VALUES);

export const FRICTION_STATUS_VALUES = /** @type {const} */ (["open", "resolved", "dismissed"]);
export const FRICTION_STATUS_ENUM = z.enum(FRICTION_STATUS_VALUES);

export const FRICTION_PHASE_VALUES = /** @type {const} */ ([
  "dispatch",
  "work_order",
  "worktree",
  "execution",
  "wait",
  "terminal",
  "review",
  "reverse",
  "environment",
  "other",
]);
export const FRICTION_PHASE_ENUM = z.enum(FRICTION_PHASE_VALUES);

export const FRICTION_SOURCE_ENUM = z.enum(["auto", "overseer", "codex", "user"]);

export const TERMINAL_MODE_VALUES = /** @type {const} */ ([
  "watch-then-tui",
  "log-only",
  "tui-only",
]);
export const TERMINAL_MODE_ENUM = z.enum(TERMINAL_MODE_VALUES);
export const TERMINAL_THREAD_ID = z.string().max(160).regex(/^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/, "Invalid threadId for codex resume");

export const WORK_ORDER_MODE_VALUES = /** @type {const} */ ([
  "write-confirm",
  "always-confirm",
  "auto",
]);
export const WORK_ORDER_MODE_ENUM = z.enum(WORK_ORDER_MODE_VALUES);

export const WORK_ORDER_STATUS_VALUES = /** @type {const} */ ([
  "draft",
  "dispatched",
  "reviewing",
  "rework",
  "approved",
  "cancelled",
]);
export const WORK_ORDER_STATUS_ENUM = z.enum(WORK_ORDER_STATUS_VALUES);

export const BOARD_MESSAGE_TYPES = /** @type {const} */ ([
  "note",
  "contract",
  "question",
  "blocker",
  "critique",
  "handoff",
  "review",
]);
export const BOARD_MESSAGE_TYPE_ENUM = z.enum(BOARD_MESSAGE_TYPES);

export const EFFORT_SCHEMA = z.string().trim().regex(/^[a-z0-9_-]{1,32}$/);
export const OPTIONAL_EFFORT_SCHEMA = z.union([z.literal(""), EFFORT_SCHEMA]);
export const AGENT_NAME_SCHEMA = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[^\u0000-\u001f\u007f]+$/);

export const REQUIRED_SESSION_ID = z
  .string()
  .refine((v) => Boolean(v.trim()), "session_id is required");
export const OPTIONAL_SESSION_ID = REQUIRED_SESSION_ID.optional();

export const DEFAULT_SETTINGS = Object.freeze({
  model: "",
  reasoningEffort: "high",
  overseerModel: "",
  overseerEffort: "",
  sandbox: "read-only",
  engineMode: "auto",
  workOrderMode: "write-confirm",
  autoOpenTerminal: false,
  terminalMode: "watch-then-tui",
  proxyUrl: "",
  approvalPolicy: "never",
  maxWaitSeconds: 25,
  revision: 0,
});

export const LIMITS = Object.freeze({
  maxHistoryJobs: 80,
  maxEventsPerJob: 250,
  maxPromptsPerJob: 25,
  maxStoredPromptChars: 32_000,
  maxStoredResponseChars: 120_000,
  maxModelResponseChars: 16_000,
  maxBoardMessages: 200,
  maxFrictionRecords: 200,
  maxReverseLogs: 120,
  maxHopDepth: 1,
  maxRolloutLineBytes: 256 * 1024,
  maxDayDirsToScan: 90,
});

export const HOP_ENV_VAR = "AGY_CODEX_HOP";
export const BRIDGE_CALLER_ENV_VAR = "AGY_CODEX_CALLER";

/**
 * Fail-closed hop depth parser.
 * Undefined/empty -> { ok: true, depth: 0 }.
 * Non-negative integer string -> { ok: true, depth: Number(raw) }.
 * Any malformed string (e.g. "bad", "-1", "1.5") -> { ok: false, error }.
 */
export function parseHopDepth(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return { ok: true, depth: 0 };
  }
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) {
    return { ok: false, depth: LIMITS.maxHopDepth, error: `Malformed ${HOP_ENV_VAR} value: ${text}` };
  }
  const n = Number(text);
  if (!Number.isSafeInteger(n) || n < 0) {
    return { ok: false, depth: LIMITS.maxHopDepth, error: `Out-of-range ${HOP_ENV_VAR} value: ${text}` };
  }
  return { ok: true, depth: n };
}

export function enforceSandbox(requested, ceiling = DEFAULT_SETTINGS.sandbox) {
  const safeCeiling = Object.hasOwn(SANDBOX_RANK, ceiling) ? ceiling : DEFAULT_SETTINGS.sandbox;
  const safeRequested = Object.hasOwn(SANDBOX_RANK, requested) ? requested : safeCeiling;
  if (SANDBOX_RANK[safeRequested] > SANDBOX_RANK[safeCeiling]) {
    return { sandbox: safeCeiling, downgraded: true, requested: safeRequested, ceiling: safeCeiling };
  }
  return { sandbox: safeRequested, downgraded: false, requested: safeRequested, ceiling: safeCeiling };
}

export const BOARD_PIN_FIELDS = {
  key: z.string().trim().min(1).max(64).regex(/^[a-zA-Z0-9._:-]+$/),
  title: z.string().trim().min(1).max(120),
  content: z.string().trim().min(1).max(16_000),
};

export const BOARD_POST_FIELDS = {
  body: z.string().trim().min(1).max(12_000),
  type: BOARD_MESSAGE_TYPE_ENUM.default("note"),
  to: z.string().trim().min(1).max(64).default("overseer"),
  from: z.string().trim().min(1).max(64).optional(),
};

export const BOARD_READ_FIELDS = {
  since_seq: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(50).optional(),
  include_pins: z.boolean().optional(),
};

export const PROXY_URL_SCHEMA = z
  .string()
  .trim()
  .max(256)
  .refine((v) => !v || /^(?:https?|socks5h?):\/\/[^\s"'`]+$/i.test(v), "Invalid proxy URL (expected http://..., https://..., or socks5://...)");

export const SettingsSchema = z.object({
  model: z.string(),
  reasoningEffort: EFFORT_SCHEMA,
  overseerModel: z.string().default(""),
  overseerEffort: OPTIONAL_EFFORT_SCHEMA.default(""),
  sandbox: SANDBOX_ENUM,
  engineMode: ENGINE_MODE_ENUM,
  workOrderMode: WORK_ORDER_MODE_ENUM.default("write-confirm"),
  autoOpenTerminal: z.boolean().default(false),
  terminalMode: TERMINAL_MODE_ENUM.default("watch-then-tui"),
  proxyUrl: PROXY_URL_SCHEMA.default(""),
  approvalPolicy: z.literal("never"),
  maxWaitSeconds: z.number().int().min(0).max(50),
  revision: z.number().int().min(0),
});

export const ModelPresetSchema = z.object({
  id: z.string().min(1),
  displayName: z.string().min(1),
  efforts: z.array(z.string()),
});

export const ToolCapabilitySchema = z.object({
  found: z.boolean(),
  path: z.string().optional(),
  mtimeMs: z.number().optional(),
  binaryKind: z.enum(["exe", "cmd", "script", "unknown"]).optional(),
  version: z.string().optional(),
  flags: z.record(z.string(), z.boolean()),
  warnings: z.array(z.string()),
  probedAt: z.string(),
});

export const CodexCapabilitiesSchema = z.object({
  goal: z.boolean(),
  forkBtw: z.boolean(),
  steer: z.boolean(),
  compact: z.boolean(),
  rateLimits: z.boolean(),
  review: z.boolean(),
  schemaVersion: z.number().int().optional(),
  methodCount: z.number().int().nonnegative().optional(),
  driftWarnings: z.array(z.string()).optional(),
});

export const HealthReportSchema = z.object({
  codexProtocol: CodexCapabilitiesSchema.optional(),
  status: z.enum(["ok", "degraded", "error"]),
  codex: ToolCapabilitySchema,
  agy: ToolCapabilitySchema,
  engine: z.object({
    configuredMode: ENGINE_MODE_ENUM,
    activeDriver: ACTIVE_DRIVER_ENUM,
    state: ENGINE_STATE_ENUM,
    fallbackReason: z.string().optional(),
  }),
  localSessions: z.object({
    readable: z.boolean(),
    codexHome: z.string(),
    indexEntries: z.number().int().min(0),
    warning: z.string().optional(),
  }),
  reverseBridge: z.object({
    dataDir: z.string(),
    logEntries: z.number().int().min(0),
    currentHop: z.number().int().min(0),
    maxHopDepth: z.number().int().min(1),
  }),
  checkedAt: z.string(),
});

export const JobEventSchema = z.object({
  ts: z.string(),
  type: z.enum(["cmd", "patch", "tool", "search", "reasoning", "sandbox", "error", "system"]),
  text: z.string(),
});

export const JobPromptSchema = z.object({
  whipCount: z.number().int().min(0),
  text: z.string(),
  ts: z.string(),
});

export const ChangedFileSchema = z.object({
  status: z.string(),
  path: z.string(),
});

export const TokenUsageSchema = z.object({
  inputTokens: z.number().int().min(0).default(0),
  cachedInputTokens: z.number().int().min(0).default(0),
  cacheWriteInputTokens: z.number().int().min(0).default(0),
  outputTokens: z.number().int().min(0).default(0),
  reasoningOutputTokens: z.number().int().min(0).default(0),
  totalTokens: z.number().int().min(0).default(0),
  lastInputTokens: z.number().int().min(0).optional(),
  lastOutputTokens: z.number().int().min(0).optional(),
  lastTotalTokens: z.number().int().min(0).optional(),
  contextWindow: z.number().int().positive().optional(),
  model: z.string().optional(),
  source: z.enum(["app-server", "exec", "rollout", "agy"]).optional(),
  updatedAt: z.string().optional(),
});

export const UsageTotalsSchema = z.object({
  inputTokens: z.number().int().min(0).default(0),
  cachedInputTokens: z.number().int().min(0).default(0),
  cacheWriteInputTokens: z.number().int().min(0).default(0),
  outputTokens: z.number().int().min(0).default(0),
  reasoningOutputTokens: z.number().int().min(0).default(0),
  totalTokens: z.number().int().min(0).default(0),
  jobCount: z.number().int().min(0).default(0),
  jobsWithUsage: z.number().int().min(0).default(0),
});

export const ModelUsageSummarySchema = z.object({
  model: z.string().min(1),
  inputTokens: z.number().int().min(0).default(0),
  cachedInputTokens: z.number().int().min(0).default(0),
  outputTokens: z.number().int().min(0).default(0),
  reasoningOutputTokens: z.number().int().min(0).default(0),
  totalTokens: z.number().int().min(0).default(0),
  jobCount: z.number().int().min(0).default(0),
});

export const WorkOrderUsageSummarySchema = z.object({
  workOrderId: z.string().min(1),
  jobId: z.string().optional(),
  title: z.string(),
  status: WORK_ORDER_STATUS_ENUM,
  model: z.string().optional(),
  inputTokens: z.number().int().min(0).default(0),
  cachedInputTokens: z.number().int().min(0).default(0),
  outputTokens: z.number().int().min(0).default(0),
  reasoningOutputTokens: z.number().int().min(0).default(0),
  totalTokens: z.number().int().min(0).default(0),
  updatedAt: z.string().optional(),
});

export const UsageSummarySchema = z.object({
  scopeTotal: UsageTotalsSchema,
  todayTotal: UsageTotalsSchema,
  allTotal: UsageTotalsSchema,
  byModel: z.array(ModelUsageSummarySchema).default([]),
  byWorkOrder: z.array(WorkOrderUsageSummarySchema).default([]),
  latestContext: z
    .object({
      jobId: z.string(),
      workOrderId: z.string().optional(),
      title: z.string(),
      lastTotalTokens: z.number().int().min(0),
      contextWindow: z.number().int().positive(),
      percent: z.number().min(0).max(100),
    })
    .optional(),
});

function nonNegInt(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined;
}

/**
 * Normalize camelCase or snake_case Codex / AGY token usage payloads into TokenUsageSchema.
 * Returns null if no numeric token fields are present.
 */
export function normalizeTokenUsage(raw, defaults = {}) {
  if (!raw || typeof raw !== "object") return null;
  const totalObj = raw.total_token_usage || raw.total || raw.turn_token_usage || raw.usage || raw;
  const lastObj = raw.last_token_usage || raw.last || undefined;

  const inputTokens = nonNegInt(totalObj.inputTokens ?? totalObj.input_tokens ?? totalObj.promptTokens ?? totalObj.prompt_tokens);
  const cachedInputTokens = nonNegInt(totalObj.cachedInputTokens ?? totalObj.cached_input_tokens ?? totalObj.cacheReadTokens ?? totalObj.cache_read_tokens ?? totalObj.cachedTokens ?? totalObj.cached_tokens);
  const cacheWriteInputTokens = nonNegInt(totalObj.cacheWriteInputTokens ?? totalObj.cache_write_input_tokens);
  const outputTokens = nonNegInt(totalObj.outputTokens ?? totalObj.output_tokens ?? totalObj.completionTokens ?? totalObj.completion_tokens);
  const reasoningOutputTokens = nonNegInt(totalObj.reasoningOutputTokens ?? totalObj.reasoning_output_tokens ?? totalObj.thinkingTokens ?? totalObj.thinking_tokens ?? totalObj.reasoningTokens ?? totalObj.reasoning_tokens);
  const explicitTotal = nonNegInt(totalObj.totalTokens ?? totalObj.total_tokens);

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    explicitTotal === undefined &&
    cachedInputTokens === undefined
  ) {
    return null;
  }

  const safeIn = inputTokens ?? 0;
  const safeOut = outputTokens ?? 0;
  const totalTokens = explicitTotal ?? safeIn + safeOut;
  const lastInputTokens = nonNegInt(lastObj?.inputTokens ?? lastObj?.input_tokens ?? raw.lastInputTokens);
  const lastOutputTokens = nonNegInt(lastObj?.outputTokens ?? lastObj?.output_tokens ?? raw.lastOutputTokens);
  const explicitLastTotal = nonNegInt(lastObj?.totalTokens ?? lastObj?.total_tokens ?? raw.lastTotalTokens);
  const lastTotalTokens =
    explicitLastTotal ?? (lastInputTokens !== undefined || lastOutputTokens !== undefined ? (lastInputTokens ?? 0) + (lastOutputTokens ?? 0) : undefined);
  const cwRaw = nonNegInt(raw.contextWindow ?? raw.modelContextWindow ?? raw.model_context_window ?? defaults.contextWindow);
  const contextWindow = cwRaw && cwRaw > 0 ? cwRaw : undefined;
  const model = (typeof raw.model === "string" && raw.model.trim()) || defaults.model || undefined;
  const source = raw.source || defaults.source || undefined;
  const updatedAt = raw.updatedAt || defaults.updatedAt || undefined;

  return TokenUsageSchema.parse({
    inputTokens: safeIn,
    cachedInputTokens: cachedInputTokens ?? 0,
    cacheWriteInputTokens: cacheWriteInputTokens ?? 0,
    outputTokens: safeOut,
    reasoningOutputTokens: reasoningOutputTokens ?? 0,
    totalTokens,
    ...(lastInputTokens !== undefined && { lastInputTokens }),
    ...(lastOutputTokens !== undefined && { lastOutputTokens }),
    ...(lastTotalTokens !== undefined && { lastTotalTokens }),
    ...(contextWindow !== undefined && { contextWindow }),
    ...(model && { model }),
    ...(source && { source }),
    ...(updatedAt && { updatedAt }),
  });
}

function sameLocalDay(iso, refDate) {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return false;
  const d = new Date(ts);
  return (
    d.getFullYear() === refDate.getFullYear() &&
    d.getMonth() === refDate.getMonth() &&
    d.getDate() === refDate.getDate()
  );
}

function sumJobUsage(jobs) {
  const acc = {
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens: 0,
    jobCount: jobs.length,
    jobsWithUsage: 0,
  };
  for (const job of jobs) {
    const u = job?.tokenUsage;
    if (!u) continue;
    acc.jobsWithUsage += 1;
    acc.inputTokens += u.inputTokens || 0;
    acc.cachedInputTokens += u.cachedInputTokens || 0;
    acc.cacheWriteInputTokens += u.cacheWriteInputTokens || 0;
    acc.outputTokens += u.outputTokens || 0;
    acc.reasoningOutputTokens += u.reasoningOutputTokens || 0;
    acc.totalTokens += u.totalTokens || 0;
  }
  return acc;
}

function pickPairedUsage(wo, linkedJob) {
  const jobUsage = linkedJob?.tokenUsage;
  const orderUsage = wo?.tokenUsage;
  if (!jobUsage) return orderUsage;
  if (!orderUsage) return jobUsage;
  if (linkedJob?.status === "running") return jobUsage;
  if ((jobUsage.totalTokens || 0) !== (orderUsage.totalTokens || 0)) {
    return (jobUsage.totalTokens || 0) > (orderUsage.totalTokens || 0) ? jobUsage : orderUsage;
  }
  const jobTs = Date.parse(jobUsage.updatedAt || "");
  const orderTs = Date.parse(orderUsage.updatedAt || "");
  if (Number.isFinite(jobTs) && Number.isFinite(orderTs) && jobTs > orderTs) return jobUsage;
  return orderUsage;
}

function appendOrphanWorkOrderUsage(jobs, workOrders) {
  if (!Array.isArray(workOrders) || !workOrders.length) return jobs;
  const coveredJobIds = new Set(jobs.map((j) => j.jobId).filter(Boolean));
  const coveredOrderIds = new Set(jobs.map((j) => j.workOrderId).filter(Boolean));
  const extras = [];
  for (const wo of workOrders) {
    if (!wo?.tokenUsage) continue;
    if (coveredOrderIds.has(wo.id)) continue;
    if (wo.jobId && coveredJobIds.has(wo.jobId)) continue;
    extras.push({
      jobId: wo.jobId || `wo:${wo.id}`,
      workOrderId: wo.id,
      title: wo.title,
      model: wo.tokenUsage.model || wo.model || "default",
      startedAt: wo.dispatchedAt || wo.createdAt,
      updatedAt: wo.tokenUsage.updatedAt || wo.closedAt || wo.updatedAt,
      tokenUsage: wo.tokenUsage,
    });
  }
  return extras.length ? [...jobs, ...extras] : jobs;
}

export function buildUsageSummary(
  allJobs,
  scopedJobs = allJobs,
  { selectedJob = null, workOrders = [], allWorkOrders = workOrders, nowDate = new Date() } = {}
) {
  const effectiveAll = appendOrphanWorkOrderUsage(allJobs, allWorkOrders);
  const effectiveScoped = appendOrphanWorkOrderUsage(scopedJobs, workOrders);
  const todayJobs = effectiveAll.filter((j) => sameLocalDay(j.updatedAt || j.startedAt, nowDate));
  const modelMap = new Map();
  for (const job of effectiveScoped) {
    const u = job?.tokenUsage;
    if (!u) continue;
    const key = (u.model || job.model || "default").trim() || "default";
    let row = modelMap.get(key);
    if (!row) {
      row = {
        model: key,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningOutputTokens: 0,
        totalTokens: 0,
        jobCount: 0,
      };
      modelMap.set(key, row);
    }
    row.inputTokens += u.inputTokens || 0;
    row.cachedInputTokens += u.cachedInputTokens || 0;
    row.outputTokens += u.outputTokens || 0;
    row.reasoningOutputTokens += u.reasoningOutputTokens || 0;
    row.totalTokens += u.totalTokens || 0;
    row.jobCount += 1;
  }
  const byModel = [...modelMap.values()].sort((a, b) => b.totalTokens - a.totalTokens);

  const jobsById = new Map(allJobs.map((j) => [j.jobId, j]));
  const jobsByOrderId = new Map();
  for (const j of allJobs) {
    if (j.workOrderId && !jobsByOrderId.has(j.workOrderId)) {
      jobsByOrderId.set(j.workOrderId, j);
    }
  }
  const byWorkOrder = [];
  for (const wo of Array.isArray(workOrders) ? workOrders : []) {
    const linkedJob = (wo.jobId ? jobsById.get(wo.jobId) : undefined) || jobsByOrderId.get(wo.id);
    const u = pickPairedUsage(wo, linkedJob);
    if (!u) continue;
    byWorkOrder.push({
      workOrderId: wo.id,
      ...(wo.jobId || linkedJob?.jobId ? { jobId: wo.jobId || linkedJob.jobId } : {}),
      title: wo.title,
      status: wo.status,
      ...(u.model || linkedJob?.model || wo.model ? { model: u.model || linkedJob?.model || wo.model } : {}),
      inputTokens: u.inputTokens || 0,
      cachedInputTokens: u.cachedInputTokens || 0,
      outputTokens: u.outputTokens || 0,
      reasoningOutputTokens: u.reasoningOutputTokens || 0,
      totalTokens: u.totalTokens || 0,
      updatedAt: u.updatedAt || linkedJob?.updatedAt || wo.updatedAt,
    });
  }
  byWorkOrder.sort((a, b) => b.totalTokens - a.totalTokens);

  const contextCandidate =
    (selectedJob?.tokenUsage?.contextWindow && selectedJob.tokenUsage.lastTotalTokens !== undefined ? selectedJob : null) ||
    effectiveScoped.find((j) => j.tokenUsage?.contextWindow && j.tokenUsage.lastTotalTokens !== undefined) ||
    null;

  let latestContext;
  if (contextCandidate?.tokenUsage?.contextWindow) {
    const lastTotalTokens = contextCandidate.tokenUsage.lastTotalTokens ?? contextCandidate.tokenUsage.totalTokens ?? 0;
    const contextWindow = contextCandidate.tokenUsage.contextWindow;
    latestContext = {
      jobId: contextCandidate.jobId,
      ...(contextCandidate.workOrderId && { workOrderId: contextCandidate.workOrderId }),
      title: contextCandidate.title,
      lastTotalTokens,
      contextWindow,
      percent: Math.min(100, Math.round((lastTotalTokens / contextWindow) * 1000) / 10),
    };
  }

  return UsageSummarySchema.parse({
    scopeTotal: sumJobUsage(effectiveScoped),
    todayTotal: sumJobUsage(todayJobs),
    allTotal: sumJobUsage(effectiveAll),
    byModel,
    byWorkOrder,
    ...(latestContext && { latestContext }),
  });
}

export const JobSummarySchema = z.object({
  jobId: z.string(),
  workOrderId: z.string().optional(),
  sessionId: z.string().optional(),
  ownerInstanceId: z.string().optional(),
  agentName: z.string(),
  driver: z.enum(["app-server", "exec"]),
  threadId: z.string().optional(),
  resumedFromLocalThreadId: z.string().optional(),
  worktreePath: z.string().optional(),
  title: z.string(),
  cwd: z.string(),
  status: JOB_STATUS_ENUM,
  whipCount: z.number().int().min(0),
  model: z.string(),
  reasoningEffort: z.string(),
  sandbox: SANDBOX_ENUM,
  sandboxDowngraded: z.boolean().optional(),
  indeterminateMutation: z.boolean().optional(),
  startedAt: z.string(),
  updatedAt: z.string(),
  finishedAt: z.string().optional(),
  error: z.string().optional(),
  eventCount: z.number().int().min(0),
  lastEventText: z.string().optional(),
  tokenUsage: TokenUsageSchema.optional(),
});

export const JobTurnSchema = z.object({
  round: z.number().int().min(0),
  prompt: z.string(),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  status: JOB_STATUS_ENUM,
  response: z.string().optional(),
  critiqueExcerpt: z.string().optional(),
  error: z.string().optional(),
  eventCount: z.number().int().min(0).default(0),
  tokenUsage: TokenUsageSchema.optional(),
});

export const JobDetailSchema = JobSummarySchema.extend({
  events: z.array(JobEventSchema),
  prompts: z.array(JobPromptSchema),
  turns: z.array(JobTurnSchema).optional(),
  lastResponse: z.string().optional(),
  critiqueExcerpt: z.string().optional(),
  diffStat: z.string().optional(),
  diffText: z.string().optional(),
  changedFiles: z.array(ChangedFileSchema).optional(),
  isLiveWorktreeDiff: z.boolean().optional(),
});

export const BoardPinSchema = z.object({
  key: z.string(),
  title: z.string(),
  content: z.string(),
  updatedBy: z.string(),
  updatedAt: z.string(),
});

export const BoardMessageSchema = z.object({
  id: z.string(),
  seq: z.number().int().min(1),
  from: z.string(),
  to: z.string(),
  type: BOARD_MESSAGE_TYPE_ENUM,
  body: z.string(),
  ts: z.string(),
});

export const BoardDataSchema = z.object({
  sessionId: z.string(),
  seq: z.number().int().min(0),
  gap: z.boolean().optional(),
  pins: z.array(BoardPinSchema),
  messages: z.array(BoardMessageSchema),
});

export const LocalSessionSourceInfoSchema = z.object({
  codexHome: z.string(),
  indexEntries: z.number().int().min(0),
  usedFallbackScan: z.boolean(),
  warning: z.string().optional(),
});

export const LocalSessionSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  updatedAt: z.string(),
  cwd: z.string().optional(),
  cliVersion: z.string().optional(),
  source: z.string().optional(),
  fileSizeBytes: z.number().int().min(0).optional(),
  available: z.boolean(),
  lookupStatus: z.enum(["found", "not_found_within_scan_limit", "missing_file"]).optional(),
});

export const LocalSessionTurnSchema = z.object({
  role: z.enum(["user", "assistant", "system"]),
  author: z.string().optional(),
  text: z.string(),
  ts: z.string().optional(),
  tools: z.array(z.string()).optional(),
});

export const LocalSessionDetailSchema = z.object({
  id: z.string(),
  title: z.string(),
  updatedAt: z.string(),
  cwd: z.string().optional(),
  cliVersion: z.string().optional(),
  source: z.string().optional(),
  lookupStatus: z.enum(["found", "not_found_within_scan_limit", "missing_file"]),
  totalTurnsFound: z.number().int().min(0),
  truncated: z.boolean(),
  parseWarnings: z.array(z.string()),
  turns: z.array(LocalSessionTurnSchema),
  tokenUsage: TokenUsageSchema.optional(),
});

export const ReverseCallRecordSchema = z.object({
  id: z.string(),
  ts: z.string(),
  caller: z.string(),
  cwd: z.string().optional(),
  conversationId: z.string().optional(),
  promptPreview: z.string(),
  replyPreview: z.string().optional(),
  status: z.enum(["ok", "blocked_hop", "error"]),
  hopDepth: z.number().int().min(0),
  durationMs: z.number().int().min(0),
  error: z.string().optional(),
  tokenUsage: TokenUsageSchema.optional(),
});

export const WorkOrderSchema = z.object({
  id: z.string().regex(/^WO-\d{3,}$/),
  sessionId: z.string().optional(),
  jobId: z.string().optional(),
  title: z.string().min(1),
  goal: z.string(),
  scopeFiles: z.array(z.string()),
  constraints: z.array(z.string()),
  verification: z.array(z.string()),
  prompt: z.string().min(1),
  cwd: z.string(),
  agentName: z.string(),
  sandbox: SANDBOX_ENUM,
  worktree: z.boolean(),
  engine: ENGINE_MODE_ENUM,
  model: z.string().optional(),
  reasoningEffort: z.string().optional(),
  requireCritique: z.boolean(),
  enableBoard: z.boolean(),
  resumeLocalThreadId: z.string().optional(),
  developerInstructions: z.string().optional(),
  status: WORK_ORDER_STATUS_ENUM,
  decisionNote: z.string().optional(),
  tokenUsage: TokenUsageSchema.optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  dispatchedAt: z.string().optional(),
  closedAt: z.string().optional(),
});

export const FrictionRecordSchema = z.object({
  id: z.string().regex(/^FR-\d{3,}$/),
  ts: z.string(),
  updatedAt: z.string(),
  source: FRICTION_SOURCE_ENUM.default("auto"),
  category: FRICTION_CATEGORY_ENUM,
  severity: FRICTION_SEVERITY_ENUM.default("medium"),
  phase: FRICTION_PHASE_ENUM.default("other"),
  status: FRICTION_STATUS_ENUM.default("open"),
  summary: z.string().min(1).max(240),
  detail: z.string().max(4000).optional(),
  suggestion: z.string().max(1000).optional(),
  resolutionNote: z.string().max(1000).optional(),
  durationMs: z.number().int().min(0).optional(),
  jobId: z.string().optional(),
  workOrderId: z.string().optional(),
  sessionId: z.string().optional(),
  driver: ACTIVE_DRIVER_ENUM.optional(),
  sandbox: SANDBOX_ENUM.optional(),
  cwd: z.string().optional(),
});

export const SessionSummarySchema = z.object({
  sessionId: z.string(),
  label: z.string(),
  jobCount: z.number().int().min(0),
  pinCount: z.number().int().min(0),
  messageCount: z.number().int().min(0),
});

export const ThreadLeaseSchema = z.object({
  leaseId: z.string().min(1),
  threadId: z.string().min(1),
  kind: z.enum(["bridge_job", "terminal_tui"]),
  ownerPid: z.number().int().positive(),
  ownerInstanceId: z.string().optional(),
  jobId: z.string().optional(),
  cwd: z.string().optional(),
  label: z.string().optional(),
  acquiredAt: z.string(),
  pendingUntil: z.string().optional(),
});

export const OverseerTurnSchema = z.object({
  round: z.number().int().min(0),
  prompt: z.string(),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  status: JOB_STATUS_ENUM,
  response: z.string().optional(),
  error: z.string().optional(),
  steps: z.array(z.string()).default([]),
  tokenUsage: TokenUsageSchema.optional(),
});

export const OverseerThreadSchema = z.object({
  id: z.string().regex(/^OV-\d{3,}$/),
  sessionId: z.string().min(1),
  conversationId: z.string().optional(),
  title: z.string().min(1),
  cwd: z.string().min(1),
  mode: OVERSEER_MODE_ENUM.default("auto"),
  model: z.string().optional(),
  effort: z.string().optional(),
  status: JOB_STATUS_ENUM.default("completed"),
  ownerPid: z.number().int().positive().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  turns: z.array(OverseerTurnSchema).default([]),
  tokenUsage: TokenUsageSchema.optional(),
});

export const QuotaWindowSchema = z.object({
  label: z.string(),
  remainingPercent: z.number().min(0).max(100),
  resetAt: z.string().optional(),
});

export const QuotaSummarySchema = z.object({
  agy: z.array(QuotaWindowSchema).default([]),
  codex: z.array(QuotaWindowSchema).default([]),
  updatedAt: z.string(),
});

export const AgyConversationSummarySchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  size: z.string().optional(),
  modifiedAt: z.string().optional(),
  status: z.string().optional(),
});

export const SnapshotSchema = z.object({
  codexCapabilities: CodexCapabilitiesSchema.optional(),
  engine: z.object({
    configuredMode: ENGINE_MODE_ENUM,
    activeDriver: ACTIVE_DRIVER_ENUM,
    state: ENGINE_STATE_ENUM,
    pid: z.number().int().optional(),
    runningJobs: z.number().int().min(0),
    fallbackReason: z.string().optional(),
    lastError: z.string().optional(),
  }),
  activeSessionId: z.string().optional(),
  requestedTab: TAB_ENUM.optional(),
  scope: SCOPE_ENUM,
  counts: z.object({
    session: z.number().int().min(0),
    all: z.number().int().min(0),
    reverseCalls: z.number().int().min(0),
    workOrders: z.number().int().min(0).default(0),
    draftWorkOrders: z.number().int().min(0).default(0),
    openFrictions: z.number().int().min(0).default(0),
    totalFrictions: z.number().int().min(0).default(0),
    overseerRunning: z.number().int().min(0).default(0),
  }),
  models: z.array(ModelPresetSchema),
  overseerModels: z.array(ModelPresetSchema).default([]),
  settings: SettingsSchema,
  jobs: z.array(JobSummarySchema),
  workOrders: z.array(WorkOrderSchema).default([]),
  frictions: z.array(FrictionRecordSchema).default([]),
  sessions: z.array(SessionSummarySchema),
  selectedJob: JobDetailSchema.nullable(),
  board: BoardDataSchema.nullable(),
  boardAgentNames: z.array(z.string()),
  healthSummary: z.object({
    status: z.enum(["ok", "degraded", "error"]),
    codexVersion: z.string().optional(),
    agyVersion: z.string().optional(),
    warningCount: z.number().int().min(0),
  }),
  usageSummary: UsageSummarySchema.optional(),
  quotaSummary: QuotaSummarySchema.optional(),
  activeThreadLeases: z.array(ThreadLeaseSchema).default([]),
  overseerThreads: z.array(OverseerThreadSchema).default([]),
  agyConversations: z.array(AgyConversationSummarySchema).optional(),
  codexThreadOwners: z.record(z.string(), z.string()).optional(),
});

export const DesktopBoundsSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().min(200),
  height: z.number().int().min(160),
});

export const DesktopPointSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
});

export const DesktopWindowStateSchema = z.object({
  version: z.literal(1).default(1),
  alwaysOnTop: z.boolean().default(true),
  collapsed: z.boolean().default(false),
  expandedBounds: DesktopBoundsSchema.optional(),
  pillPosition: DesktopPointSchema.optional(),
  visible: z.boolean().default(true),
  updatedAt: z.string().optional(),
});

export const DesktopSummarySchema = z.object({
  runningJobs: z.number().int().min(0),
  draftWorkOrders: z.number().int().min(0),
  openFrictions: z.number().int().min(0),
  totalJobs: z.number().int().min(0),
  todayTokens: z.number().int().min(0),
  allTokens: z.number().int().min(0),
  activeJobTitle: z.string().optional(),
  activeJobStartedAt: z.string().optional(),
  activeJobTokens: z.number().int().min(0).optional(),
  engineState: ENGINE_STATE_ENUM,
  activeDriver: ACTIVE_DRIVER_ENUM,
  sandbox: SANDBOX_ENUM,
  workOrderMode: WORK_ORDER_MODE_ENUM,
  updatedAt: z.string(),
});

export const AbortRequestSchema = z.object({
  requestId: z.string().min(1),
  ownerInstanceId: z.string().min(1),
  jobId: z.string().min(1),
  whipCount: z.number().int().min(0),
  reason: z.string().min(1).max(500),
  requestedByPid: z.number().int().positive(),
  createdAt: z.string(),
});

export const AbortAckSchema = z.object({
  requestId: z.string().min(1),
  jobId: z.string().min(1),
  whipCount: z.number().int().min(0),
  status: z.enum(["aborted", "pending", "already_finished", "stale_round", "owner_dead", "owner_unreachable", "rejected"]),
  message: z.string().optional(),
  updatedAt: z.string(),
});

export const JobSignalSchema = z.object({
  jobId: z.string(),
  sessionId: z.string().optional(),
  whipCount: z.number().int().min(0),
  status: z.enum(["completed", "failed", "aborted"]),
  driver: z.enum(["app-server", "exec"]),
  indeterminateMutation: z.boolean().optional(),
  finishedAt: z.string(),
  error: z.string().nullable(),
});

export const BoardSignalSchema = z.object({
  sessionId: z.string(),
  seq: z.number().int().min(1),
  type: BOARD_MESSAGE_TYPE_ENUM,
  from: z.string(),
  to: z.string(),
  ts: z.string(),
});
