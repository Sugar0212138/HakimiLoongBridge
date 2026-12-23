export type SandboxLevel = "read-only" | "workspace-write" | "danger-full-access";
export type EngineMode = "auto" | "app-server" | "exec";
export type ActiveDriver = "app-server" | "exec" | "none";
export type EngineState = "idle" | "starting" | "ready" | "degraded" | "error";
export type JobStatus = "running" | "completed" | "failed" | "aborted";
export type ScopeMode = "session" | "all";
export type TabId = "overseer" | "orders" | "tasks" | "history" | "board" | "reverse" | "friction" | "health";
export type OverseerMode = "auto" | "accept-edits" | "plan";
export type ActiveController = "agy" | "gemini";
export type WorkOrderMode = "write-confirm" | "always-confirm" | "auto";
export type WorkOrderStatus = "draft" | "dispatched" | "reviewing" | "rework" | "approved" | "cancelled";
export type TerminalMode = "watch-then-tui" | "log-only" | "tui-only";
export type FrictionCategory =
  | "work_order_gate"
  | "sandbox_downgrade"
  | "engine_fallback"
  | "sync_wait_timeout"
  | "turn_failure"
  | "rework_whip"
  | "thread_lock_unload"
  | "terminal_launch"
  | "worktree_issue"
  | "reverse_bridge"
  | "local_history"
  | "manual_note";
export type FrictionSeverity = "low" | "medium" | "high";
export type FrictionStatus = "open" | "resolved" | "dismissed";
export type FrictionPhase =
  | "dispatch"
  | "work_order"
  | "worktree"
  | "execution"
  | "wait"
  | "terminal"
  | "review"
  | "reverse"
  | "environment"
  | "other";
export type FrictionSource = "auto" | "overseer" | "codex" | "user";
export type BoardMessageType =
  | "note"
  | "contract"
  | "question"
  | "blocker"
  | "critique"
  | "handoff"
  | "review";

export interface Settings {
  model: string;
  reasoningEffort: string;
  overseerModel?: string;
  overseerEffort?: string;
  activeController?: ActiveController;
  projectRelay?: {ticket: string; projectId: string; registrationId?:string; controller: ActiveController; goal: string; jobIds: string[]} | null;
  sandbox: SandboxLevel;
  engineMode: EngineMode;
  workOrderMode: WorkOrderMode;
  autoOpenTerminal: boolean;
  terminalMode: TerminalMode;
  proxyUrl?: string;
  approvalPolicy: "never";
  maxWaitSeconds: number;
  revision: number;
}

export interface ModelPreset {
  id: string;
  displayName: string;
  efforts: string[];
}

export interface ToolCapability {
  mtimeMs?: number;
  found: boolean;
  path?: string;
  binaryKind?: "exe" | "cmd" | "script" | "unknown";
  version?: string;
  flags: Record<string, boolean>;
  warnings: string[];
  probedAt: string;
}

export interface CodexCapabilities {
  goal: boolean;
  forkBtw: boolean;
  steer: boolean;
  compact: boolean;
  rateLimits: boolean;
  review: boolean;
  schemaVersion?: number;
  methodCount?: number;
  driftWarnings?: string[];
}

export interface HealthReport {
  codexProtocol?: CodexCapabilities;
  status: "ok" | "degraded" | "error";
  codex: ToolCapability;
  agy: ToolCapability;
  engine: {
    configuredMode: EngineMode;
    activeDriver: ActiveDriver;
    state: EngineState;
    fallbackReason?: string;
  };
  localSessions: {
    readable: boolean;
    codexHome: string;
    indexEntries: number;
    warning?: string;
  };
  reverseBridge: {
    dataDir: string;
    logEntries: number;
    currentHop: number;
    maxHopDepth: number;
  };
  checkedAt: string;
}

export interface JobEvent {
  ts: string;
  type: "cmd" | "patch" | "tool" | "search" | "reasoning" | "sandbox" | "error" | "system";
  text: string;
}

export interface JobPrompt {
  whipCount: number;
  text: string;
  ts: string;
}

export interface ChangedFile {
  status: string;
  path: string;
}

export interface TokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  totalTokens: number;
  lastInputTokens?: number;
  lastOutputTokens?: number;
  lastTotalTokens?: number;
  contextWindow?: number;
  model?: string;
  source?: "app-server" | "exec" | "rollout" | "agy";
  updatedAt?: string;
}

export interface UsageTotals {
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  totalTokens: number;
  jobCount: number;
  jobsWithUsage: number;
}

export interface ModelUsageSummary {
  model: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  totalTokens: number;
  jobCount: number;
}

export interface WorkOrderUsageSummary {
  workOrderId: string;
  jobId?: string;
  title: string;
  status: WorkOrderStatus;
  model?: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  totalTokens: number;
  updatedAt?: string;
}

export interface UsageSummary {
  scopeTotal: UsageTotals;
  todayTotal: UsageTotals;
  allTotal: UsageTotals;
  byModel: ModelUsageSummary[];
  byWorkOrder?: WorkOrderUsageSummary[];
  latestContext?: {
    jobId: string;
    workOrderId?: string;
    title: string;
    lastTotalTokens: number;
    contextWindow: number;
    percent: number;
  };
}

export interface DesktopBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DesktopPoint {
  x: number;
  y: number;
}

export interface DesktopWindowState {
  version: 1;
  resourceMode?: "eco" | "balanced" | "fast";
  alwaysOnTop: boolean;
  collapsed: boolean;
  expandedBounds?: DesktopBounds;
  pillPosition?: DesktopPoint;
  visible: boolean;
  updatedAt?: string;
}

export type LongTaskPolicy = {expectedMinutes:number;hardLimitMinutes:number|null};
export type LongTaskTiming = {policy:LongTaskPolicy;startedAt?:string;remindAt?:string;deadlineAt?:string|null;lastProgressAt?:string};
export type LongTaskView = {
  jobId:string;projectId?:string;source:string;round:number;status:string;longTask:LongTaskTiming;
  lastEventAt?:string;lastAliveAt?:string;finishedAt?:string;needsHumanAction:boolean;overdue?:boolean;service:boolean;
};
export interface DesktopSummary {
  longTasks?:LongTaskView[];
  runningJobs: number;
  draftWorkOrders: number;
  openFrictions: number;
  totalJobs: number;
  todayTokens: number;
  allTokens: number;
  activeJobTitle?: string;
  activeJobStartedAt?: string;
  activeJobTokens?: number;
  engineState: EngineState;
  activeDriver: ActiveDriver;
  sandbox: SandboxLevel;
  workOrderMode: WorkOrderMode;
  updatedAt: string;
}

export interface JobSummary {
  longTask?:LongTaskTiming;
  verificationId?:string;
  verificationStatus?:string;
  jobId: string;
  workOrderId?: string;
  sessionId?: string;
  ownerInstanceId?: string;
  agentName: string;
  driver: "app-server" | "exec";
  threadId?: string;
  resumedFromLocalThreadId?: string;
  worktreePath?: string;
  title: string;
  cwd: string;
  status: JobStatus;
  whipCount: number;
  model: string;
  reasoningEffort: string;
  sandbox: SandboxLevel;
  sandboxDowngraded?: boolean;
  indeterminateMutation?: boolean;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  error?: string;
  eventCount: number;
  lastEventText?: string;
  tokenUsage?: TokenUsage;
}

export interface JobTurn {
  round: number;
  prompt: string;
  startedAt: string;
  finishedAt?: string;
  status: JobStatus;
  response?: string;
  critiqueExcerpt?: string;
  error?: string;
  eventCount: number;
  tokenUsage?: TokenUsage;
}

export interface JobDetail extends JobSummary {
  events: JobEvent[];
  prompts: JobPrompt[];
  turns?: JobTurn[];
  lastResponse?: string;
  critiqueExcerpt?: string;
  diffStat?: string;
  diffText?: string;
  changedFiles?: ChangedFile[];
  isLiveWorktreeDiff?: boolean;
}

export interface BoardPin {
  key: string;
  title: string;
  content: string;
  updatedBy: string;
  updatedAt: string;
}

export interface BoardMessage {
  id: string;
  seq: number;
  from: string;
  to: string;
  type: BoardMessageType;
  body: string;
  ts: string;
}

export interface BoardData {
  sessionId: string;
  seq: number;
  gap?: boolean;
  pins: BoardPin[];
  messages: BoardMessage[];
}

export interface SessionSummary {
  sessionId: string;
  label: string;
  jobCount: number;
  pinCount: number;
  messageCount: number;
}

export interface ThreadLease {
  leaseId: string;
  threadId: string;
  kind: "bridge_job" | "terminal_tui";
  ownerPid: number;
  ownerInstanceId?: string;
  jobId?: string;
  cwd?: string;
  label?: string;
  acquiredAt: string;
  pendingUntil?: string;
}

export interface OverseerTurn {
  round: number;
  prompt: string;
  startedAt: string;
  finishedAt?: string;
  status: JobStatus;
  response?: string;
  error?: string;
  steps: string[];
  tokenUsage?: TokenUsage;
}

export interface OverseerThread {
  id: string;
  sessionId: string;
  conversationId?: string;
  title: string;
  cwd: string;
  mode: OverseerMode;
  model?: string;
  effort?: string;
  status: JobStatus;
  ownerPid?: number;
  createdAt: string;
  updatedAt: string;
  turns: OverseerTurn[];
  tokenUsage?: TokenUsage;
}

export interface LocalSessionSourceInfo {
  codexHome: string;
  indexEntries: number;
  usedFallbackScan: boolean;
  warning?: string;
}

export interface LocalSessionSummary {
  id: string;
  title: string;
  updatedAt: string;
  cwd?: string;
  cliVersion?: string;
  source?: string;
  fileSizeBytes?: number;
  available: boolean;
  lookupStatus?: "found" | "not_found_within_scan_limit" | "missing_file";
}

export interface LocalSessionTurn {
  role: "user" | "assistant" | "system";
  author?: string;
  text: string;
  ts?: string;
  tools?: string[];
}

export interface LocalSessionDetail {
  id: string;
  title: string;
  updatedAt: string;
  cwd?: string;
  cliVersion?: string;
  source?: string;
  lookupStatus: "found" | "not_found_within_scan_limit" | "missing_file";
  totalTurnsFound: number;
  truncated: boolean;
  parseWarnings: string[];
  turns: LocalSessionTurn[];
  tokenUsage?: TokenUsage;
}

export interface ReverseCallRecord {
  id: string;
  ts: string;
  caller: string;
  cwd?: string;
  conversationId?: string;
  promptPreview: string;
  replyPreview?: string;
  status: "ok" | "blocked_hop" | "error";
  hopDepth: number;
  durationMs: number;
  error?: string;
  tokenUsage?: TokenUsage;
}

export interface WorkOrder {
  changeRequest?:{
    projectId:string;callerId:string;proposalId:string;fingerprint:string;expiresAt:string;
    checkIds:string[];manual:string[];parentJobId?:string;evidenceId?:string;hypothesis?:string;
    taskId?:string;registration?:string;
    requirements?:Array<{requirement_id:string;revision_id:string;expected:string;
      entries:Array<{check_id:string;path:string;operation:string;scenario:string;caseName?:string;expectedFailure?:string}>}>;
    criterionChecks?:string[][];longTask?:LongTaskPolicy|null;
    planId?:string;stepId?:string;depth:number;
  };
  id: string;
  sessionId?: string;
  jobId?: string;
  title: string;
  goal: string;
  scopeFiles: string[];
  constraints: string[];
  verification: string[];
  prompt: string;
  cwd: string;
  agentName: string;
  sandbox: SandboxLevel;
  worktree: boolean;
  engine: EngineMode;
  model?: string;
  reasoningEffort?: string;
  requireCritique: boolean;
  enableBoard: boolean;
  resumeLocalThreadId?: string;
  developerInstructions?: string;
  status: WorkOrderStatus;
  decisionNote?: string;
  tokenUsage?: TokenUsage;
  createdAt: string;
  updatedAt: string;
  dispatchedAt?: string;
  closedAt?: string;
}

export interface FrictionRecord {
  id: string;
  ts: string;
  updatedAt: string;
  source: FrictionSource;
  category: FrictionCategory;
  severity: FrictionSeverity;
  phase: FrictionPhase;
  status: FrictionStatus;
  summary: string;
  detail?: string;
  suggestion?: string;
  resolutionNote?: string;
  durationMs?: number;
  jobId?: string;
  workOrderId?: string;
  sessionId?: string;
  driver?: ActiveDriver;
  sandbox?: SandboxLevel;
  cwd?: string;
}

export interface QuotaWindow {
  label: string;
  remainingPercent: number;
  resetAt?: string;
}

export interface QuotaSummary {
  agyUpdatedAt?:string;
  codexUpdatedAt?:string;
  agy?: QuotaWindow[];
  codex?: QuotaWindow[];
  updatedAt?: string;
}

export interface AgyConversationSummary {
  id: string;
  title: string;
  size?: string;
  modifiedAt?: string;
  status?: string;
}

export interface Snapshot {
  longTasks?:LongTaskView[];
  projectLongTasks?:{projectId:string;policy?:LongTaskPolicy;nextAgy?:LongTaskPolicy}[];
  codexCapabilities?: CodexCapabilities;
  engine: {
    configuredMode: EngineMode;
    activeDriver: ActiveDriver;
    state: EngineState;
    pid?: number;
    runningJobs: number;
    fallbackReason?: string;
    lastError?: string;
  };
  activeSessionId?: string;
  requestedTab?: TabId;
  scope: ScopeMode;
  counts: {
    session: number;
    all: number;
    reverseCalls: number;
    workOrders: number;
    draftWorkOrders: number;
    openFrictions: number;
    totalFrictions: number;
    overseerRunning?: number;
  };
  models: ModelPreset[];
  overseerModels?: ModelPreset[];
  settings: Settings;
  jobs: JobSummary[];
  workOrders: WorkOrder[];
  frictions: FrictionRecord[];
  sessions: SessionSummary[];
  selectedJob: JobDetail | null;
  board: BoardData | null;
  boardAgentNames: string[];
  healthSummary: {
    status: "ok" | "degraded" | "error";
    codexVersion?: string;
    agyVersion?: string;
    warningCount: number;
  };
  usageSummary?: UsageSummary;
  quotaSummary?: QuotaSummary;
  activeThreadLeases?: ThreadLease[];
  overseerThreads?: OverseerThread[];
  agyConversations?: AgyConversationSummary[];
  codexThreadOwners?: Record<string, string>;
  registeredProjects?: string[];
}
