export type GoalStatus = "active" | "paused" | "achieved" | "blocked";

export interface GoalConfig {
  goal: string; // Optional explicit goal; empty string means "auto-synthesize user input into /goal"
  criteria: string[];
  status: GoalStatus;
  statusNote?: string;
  updatedAt: number;
}

const STORAGE_KEY = "bridge-goal-mode-v1";

function loadAll(): Record<string, GoalConfig> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

let store: Record<string, GoalConfig> = loadAll();

function persist(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage errors in restricted webviews.
  }
}

export function goalKeyForOverseer(threadId: string): string {
  return `OV:${threadId}`;
}

export function goalKeyForOrder(workOrderId: string): string {
  return `WO:${workOrderId}`;
}

export function getGoal(key: string): GoalConfig | null {
  const hit = store[key];
  return hit ? { ...hit, criteria: [...(hit.criteria || [])] } : null;
}

export function isGoalEnabled(key: string): boolean {
  const g = store[key];
  return Boolean(g && g.status === "active");
}

export function getAllGoalKeys(): string[] {
  return Object.keys(store);
}

export function saveGoal(
  key: string,
  input: { goal?: string; criteria?: string[]; status?: GoalStatus }
): GoalConfig {
  const prev = store[key];
  const cleanGoal = input.goal !== undefined ? input.goal.trim() : prev?.goal || "";
  const cleanCriteria =
    input.criteria !== undefined
      ? input.criteria.map((c) => c.trim()).filter(Boolean)
      : [...(prev?.criteria || [])];
  const next: GoalConfig = {
    goal: cleanGoal,
    criteria: cleanCriteria,
    status: input.status || "active",
    statusNote: undefined,
    updatedAt: Date.now(),
  };
  store[key] = next;
  persist();
  return { ...next, criteria: [...next.criteria] };
}

export function toggleGoalEnabled(key: string): boolean {
  const cur = store[key];
  if (cur && cur.status === "active") {
    delete store[key];
    persist();
    return false;
  }
  saveGoal(key, { goal: cur?.goal || "", criteria: cur?.criteria || [], status: "active" });
  return true;
}

export function patchGoal(key: string, patch: Partial<GoalConfig>): GoalConfig | null {
  const prev = store[key];
  if (!prev) return null;
  const next: GoalConfig = {
    ...prev,
    ...patch,
    criteria: patch.criteria ? [...patch.criteria] : [...(prev.criteria || [])],
    updatedAt: Date.now(),
  };
  store[key] = next;
  persist();
  return { ...next, criteria: [...next.criteria] };
}

export function clearGoal(key: string): void {
  if (store[key]) {
    delete store[key];
    persist();
  }
}

export function goalSignature(key: string): string {
  const g = store[key];
  if (!g) return "";
  return `${g.status}:${g.goal.length}:${(g.criteria || []).length}:${g.statusNote || ""}`;
}

export function parseGoalMarkers(responseText?: string): { achieved: boolean; blockedReason?: string } {
  const text = String(responseText || "");
  if (/\[GOAL_ACHIEVED\]/i.test(text)) {
    return { achieved: true };
  }
  const blocked = /\[GOAL_BLOCKED(?:\s*[:：]\s*([^\]]+))?\]/i.exec(text);
  if (blocked) {
    return { achieved: false, blockedReason: (blocked[1] || "需要作者拍板或补充信息").trim() };
  }
  return { achieved: false };
}

// A one-line draft can carry the acceptance and stop conditions after the
// first 220 characters. Keep it once and intact for the native goal RPC.
export function extractSlashGoal(rawPrompt: string): { goalText: string; prompt: string } | null {
  const match = /^\/(?:goal|目标)\s+([\s\S]+)$/i.exec(rawPrompt.trim());
  if (!match) return null;
  const body = match[1].trim();
  const first = body.split(/\r?\n/, 1)[0].trim();
  return { goalText: first.slice(0, first === body ? 4000 : 220), prompt: body };
}

export function wrapPromptWithGoal(
  prompt: string,
  g: Pick<GoalConfig, "goal" | "criteria"> | null,
  role: "overseer" | "codex"
): string {
  const cleanPrompt = prompt.trim();
  if (!g) return cleanPrompt;
  const explicitGoal = (g.goal || "").trim();
  const criteria = (g.criteria || []).filter(Boolean);

  if (role === "codex") {
    if (/^\/goal\b/i.test(cleanPrompt)) return cleanPrompt;
    const parts: string[] = [];
    if (explicitGoal) {
      parts.push(`/goal ${explicitGoal}`);
      if (criteria.length) {
        parts.push(`验收标准：\n${criteria.map((c, i) => `${i + 1}. ${c}`).join("\n")}`);
      }
      if (cleanPrompt && cleanPrompt !== explicitGoal) {
        parts.push(`补充说明：\n${cleanPrompt}`);
      }
    } else {
      parts.push(`/goal ${cleanPrompt}`);
      if (criteria.length) {
        parts.push(`验收标准：\n${criteria.map((c, i) => `${i + 1}. ${c}`).join("\n")}`);
      }
    }
    return parts.join("\n\n");
  }

  const lines = ["[GOAL MODE — 主控汇总目标并以 /goal 派发给 Codex]"];
  if (explicitGoal) lines.push(`设定目标：${explicitGoal}`);
  if (criteria.length) {
    lines.push(`验收标准：\n${criteria.map((c, i) => `${i + 1}. ${c}`).join("\n")}`);
  }
  lines.push(
    "执行要求：",
    "1. 先将用户的零散表达、约束与项目上下文重新组织、去噪并还原为一份清晰完整的最终目标（含约束与验收要点，切勿臆造未提供的数据或结论）。",
    "2. 派发给 Codex（codex_dispatch）时，请以 `/goal <汇总后的完整目标与验收标准>` 作为 prompt 开头，同时把核心目标写入工单的 goal 字段。",
    "3. Codex 完成后由主控独立核查 git diff、实验数据/编译输出与风险质疑再汇报；全部达标请在末尾输出 [GOAL_ACHIEVED]，遇必须由用户拍板的歧义请输出 [GOAL_BLOCKED: 具体原因]。",
    "",
    "用户当前输入：",
    cleanPrompt
  );
  return lines.join("\n");
}

// The durable local scheduler owns these values. The conversation's
// localStorage goal mode never grants permission to execute a milestone.
export type ScheduledGoal = {id:string;goal?:string;level?:number;status:string;reason?:string;
  spent?:{actions:number;calls:number;elapsedMs:number};remaining?:{actions:number;seconds:number};
  forecast?:{minimumActions:number;meanActionMs:number|null;shortfall:boolean};candidate?:string;decision?:string;suggestions?:string[];
  reports?:Array<{milestone:string;id:string;status:string;verdict?:string}>;next?:string};

export function scheduledGoalText(g:ScheduledGoal) {
  return [g.id+" · "+(g.level===undefined?"":"L"+g.level+" · ")+g.status,g.goal,g.reason,
    g.spent && "已用 "+g.spent.actions+" 次动作 · "+g.spent.calls+" 次角色调用 · "+Math.ceil(g.spent.elapsedMs/1000)+" 秒",
    g.remaining && "剩余 "+g.remaining.actions+" 次动作 · "+Math.floor(g.remaining.seconds)+" 秒",
    g.forecast && "至少还需 "+g.forecast.minimumActions+" 次动作"+(g.forecast.shortfall?" · 次数可能不足":""),
    "当前候选 · "+(g.candidate||"无"),"待确认 · "+(g.decision||"无"),"下一步 · "+(g.next||"无"),
    ...(g.suggestions||[]),
    ...(g.reports||[]).map(r=>[r.milestone,r.status,r.verdict,r.id].filter(Boolean).join(" · "))].filter(Boolean).join("\n");
}
