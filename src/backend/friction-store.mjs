import path from "node:path";
import {
  FrictionRecordSchema,
  FRICTION_SEVERITY_ENUM,
  FRICTION_STATUS_ENUM,
  LIMITS,
} from "../shared/schemas.mjs";
import { atomicJSON, now, readJSON, withLock } from "./storage.mjs";

const CATEGORY_LABELS = Object.freeze({
  work_order_gate: "工单门禁阻塞",
  sandbox_downgrade: "沙箱上限降级",
  engine_fallback: "双引擎降级回退",
  sync_wait_timeout: "同步等待超时",
  turn_failure: "任务失败/中断",
  rework_whip: "多轮返工追问",
  thread_lock_unload: "线程锁/卸载超时",
  terminal_launch: "终端拉起降级/失败",
  worktree_issue: "Worktree 隔离异常",
  reverse_bridge: "反向咨询受阻/报错",
  local_history: "本地历史读取告警",
  manual_note: "人工记录痛点",
});

const SEVERITY_ORDER = Object.freeze({ high: 3, medium: 2, low: 1 });

function trimOpt(value, maxLen) {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text ? text.slice(0, maxLen) : undefined;
}

export function summarizeFriction(records) {
  const buckets = new Map();
  for (const r of records) {
    let b = buckets.get(r.category);
    if (!b) {
      b = {
        category: r.category,
        label: CATEGORY_LABELS[r.category] || r.category,
        count: 0,
        openCount: 0,
        highCount: 0,
        durationSum: 0,
        durationCount: 0,
        latestSummary: r.summary,
        latestSuggestion: r.suggestion,
      };
      buckets.set(r.category, b);
    }
    b.count += 1;
    if (r.status === "open") b.openCount += 1;
    if (r.severity === "high") b.highCount += 1;
    if (typeof r.durationMs === "number" && Number.isFinite(r.durationMs)) {
      b.durationSum += r.durationMs;
      b.durationCount += 1;
    }
    if (!b.latestSuggestion && r.suggestion) {
      b.latestSuggestion = r.suggestion;
    }
  }
  return [...buckets.values()]
    .map(({ durationSum, durationCount, ...rest }) => ({
      ...rest,
      avgDurationMs: durationCount ? Math.round(durationSum / durationCount) : undefined,
    }))
    .sort((a, b) => b.openCount - a.openCount || b.highCount - a.highCount || b.count - a.count);
}

export function formatFrictionMarkdown(records) {
  const openCount = records.filter((r) => r.status === "open").length;
  const resolvedCount = records.filter((r) => r.status === "resolved").length;
  const dismissedCount = records.filter((r) => r.status === "dismissed").length;
  const groups = summarizeFriction(records);

  const out = [
    `# Codex Bridge 执行卡顿与优化分析报告`,
    `- **生成时间**: ${now()}`,
    `- **总记录**: ${records.length} 条（待优化 **${openCount}** · 已优化 **${resolvedCount}** · 已忽略 **${dismissedCount}**）`,
  ];

  if (groups.length) {
    out.push(
      "",
      "## 高频卡顿排行（按未解决数与频次排序）",
      "",
      "| 分类 | 总次数 | 待优化 | 高严重度 | 平均耗时 | 最新建议 |",
      "| --- | ---: | ---: | ---: | ---: | --- |"
    );
    for (const g of groups) {
      const avg = g.avgDurationMs !== undefined ? `${g.avgDurationMs}ms` : "--";
      const sug = (g.latestSuggestion || g.latestSummary || "-").replaceAll("|", "\\|").replace(/\r?\n/g, " ");
      out.push(`| ${g.label} (\`${g.category}\`) | ${g.count} | ${g.openCount} | ${g.highCount} | ${avg} | ${sug} |`);
    }
  }

  if (!records.length) {
    out.push("", "_当前没有记录到派发或执行卡顿事件。_");
    return out.join("\n") + "\n";
  }

  out.push("", "## 明细记录");
  for (const r of records) {
    const label = CATEGORY_LABELS[r.category] || r.category;
    out.push(
      "",
      `### ${r.id} · [${r.status}] ${label}（${r.severity} / phase=${r.phase}）`,
      `- **摘要**: ${r.summary}`,
      `- **来源**: \`${r.source}\` · **时间**: ${r.ts}${r.durationMs !== undefined ? ` · **耗时**: ${r.durationMs}ms` : ""}`
    );
    const refs = [
      r.workOrderId ? `workOrder=\`${r.workOrderId}\`` : "",
      r.jobId ? `job=\`${r.jobId}\`` : "",
      r.driver ? `driver=\`${r.driver}\`` : "",
      r.sandbox ? `sandbox=\`${r.sandbox}\`` : "",
      r.cwd ? `cwd=\`${r.cwd}\`` : "",
    ].filter(Boolean);
    if (refs.length) out.push(`- **上下文**: ${refs.join(" · ")}`);
    if (r.detail) out.push(`- **细节/报错**: ${r.detail}`);
    if (r.suggestion) out.push(`- **优化建议**: ${r.suggestion}`);
    if (r.resolutionNote) out.push(`- **处理备注**: ${r.resolutionNote}`);
  }
  return out.join("\n") + "\n";
}

export class FrictionStore {
  constructor(dir) {
    this.dir = path.resolve(dir);
    this.file = path.join(this.dir, "friction-logs.json");
  }

  async readState() {
    const raw = await readJSON(this.file, { nextSeq: 1, records: [] });
    return {
      nextSeq: Number.isSafeInteger(raw?.nextSeq) && raw.nextSeq >= 1 ? raw.nextSeq : 1,
      records: Array.isArray(raw?.records) ? raw.records : [],
    };
  }

  async list({ sessionId, scope = "all", status, category, limit } = {}) {
    if (scope === "session" && !sessionId) return [];
    const { records } = await this.readState();
    let items = records
      .filter((r) => (scope === "all" ? true : !r.sessionId || r.sessionId === sessionId))
      .filter((r) => (!status ? true : r.status === status))
      .filter((r) => (!category ? true : r.category === category))
      .map((r) => FrictionRecordSchema.parse(r));
    if (typeof limit === "number" && limit > 0) {
      items = items.slice(0, limit);
    }
    return items;
  }

  async record(input) {
    return withLock(this.file, async () => {
      const state = await this.readState();
      const seq = state.nextSeq;
      state.nextSeq = seq + 1;
      const id = `FR-${String(seq).padStart(3, "0")}`;
      const stamp = now();
      const rec = FrictionRecordSchema.parse({
        id,
        ts: stamp,
        updatedAt: stamp,
        source: input.source || "auto",
        category: input.category || "manual_note",
        severity: input.severity || "medium",
        phase: input.phase || "other",
        status: "open",
        summary: String(input.summary || "").trim().replace(/\s+/g, " ").slice(0, 240),
        detail: trimOpt(input.detail, 4000),
        suggestion: trimOpt(input.suggestion, 1000),
        durationMs: typeof input.durationMs === "number" && Number.isFinite(input.durationMs)
          ? Math.max(0, Math.round(input.durationMs))
          : undefined,
        jobId: trimOpt(input.jobId, 160),
        workOrderId: trimOpt(input.workOrderId, 64),
        sessionId: trimOpt(input.sessionId, 160),
        driver: input.driver,
        sandbox: input.sandbox,
        cwd: trimOpt(input.cwd, 500),
      });
      state.records.unshift(rec);
      for (let i = state.records.length - 1; i >= LIMITS.maxFrictionRecords; i--) {
        if (state.records[i].status !== "open") {
          state.records.splice(i, 1);
        }
      }
      if (state.records.length > LIMITS.maxFrictionRecords) {
        state.records.length = LIMITS.maxFrictionRecords;
      }
      await atomicJSON(this.file, state);
      return rec;
    });
  }

  async recordSafe(input) {
    try {
      return await this.record(input);
    } catch {
      return null;
    }
  }

  async update(id, changes = {}, { sessionId } = {}) {
    return withLock(this.file, async () => {
      const state = await this.readState();
      const idx = state.records.findIndex(
        (r) => r.id === id && (sessionId === undefined || !r.sessionId || r.sessionId === sessionId)
      );
      if (idx < 0) throw new Error(`Friction record not found: ${id}`);
      const cur = state.records[idx];
      const next = FrictionRecordSchema.parse({
        ...cur,
        ...(changes.status !== undefined && { status: FRICTION_STATUS_ENUM.parse(changes.status) }),
        ...(changes.severity !== undefined && { severity: FRICTION_SEVERITY_ENUM.parse(changes.severity) }),
        ...(changes.resolutionNote !== undefined && { resolutionNote: trimOpt(changes.resolutionNote, 1000) }),
        ...(changes.suggestion !== undefined && { suggestion: trimOpt(changes.suggestion, 1000) }),
        updatedAt: now(),
      });
      state.records[idx] = next;
      await atomicJSON(this.file, state);
      return next;
    });
  }

  async clear({ mode = "resolved", sessionId, scope = "all" } = {}) {
    if (scope === "session" && !sessionId) return { removed: 0, remaining: 0 };
    return withLock(this.file, async () => {
      const state = await this.readState();
      const before = state.records.length;
      state.records = state.records.filter((r) => {
        const inScope = scope === "all" || !r.sessionId || r.sessionId === sessionId;
        if (!inScope) return true;
        if (mode === "all") return false;
        return r.status === "open";
      });
      const removed = before - state.records.length;
      await atomicJSON(this.file, state);
      return { removed, remaining: state.records.length };
    });
  }
}

export function highestSeverity(records) {
  return [...records].sort((a, b) => (SEVERITY_ORDER[b.severity] || 0) - (SEVERITY_ORDER[a.severity] || 0))[0];
}
