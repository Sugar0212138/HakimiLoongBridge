import type { Snapshot } from "./types.js";
import { getCodexModels, getOverseerModels } from "./model-presets.js";

const QUOTA_ERROR_RE =
  /quota|rate[_\s-]?limit|usage[_\s-]?limit|usagelimited|resource_exhausted|\b429\b|too many requests|limit reached|exhausted|try again (?:at|after|in)|额度|限额|配额/i;

export function isQuotaError(text?: string | null): boolean {
  if (!text) return false;
  return QUOTA_ERROR_RE.test(String(text));
}

export function fmtQuotaCountdown(iso?: string): string {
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

export type OverseerBucket = "gemini" | "claude_gpt";

export function getOverseerBucket(modelId?: string): OverseerBucket {
  const s = String(modelId || "").toLowerCase();
  if (s.includes("claude") || s.includes("gpt")) return "claude_gpt";
  return "gemini";
}

export interface BucketStatus {
  minPercent: number | null;
  resetAt?: string;
}

export interface QuotaDiagnosis {
  gemini: BucketStatus;
  claudeGpt: BucketStatus;
  codex: BucketStatus;
  activeOvBucket: OverseerBucket;
  activeOv: BucketStatus;
  altOvBucket: OverseerBucket;
  altOv: BucketStatus;
  fallbackOvModel: { id: string; label: string } | null;
  lightCodexModel: { id: string; label: string; effort: string } | null;
}

function summarizeWindows(
  windows: Array<{ label: string; remainingPercent: number; resetAt?: string }>
): BucketStatus {
  if (!windows.length) return { minPercent: null };
  let minPct = 101;
  let resetAt: string | undefined;
  for (const w of windows) {
    const pct = Math.max(0, Math.min(100, Math.round(w.remainingPercent)));
    if (pct < minPct) {
      minPct = pct;
      resetAt = w.resetAt;
    } else if (pct === minPct && w.resetAt && (!resetAt || Date.parse(w.resetAt) < Date.parse(resetAt))) {
      resetAt = w.resetAt;
    }
  }
  return { minPercent: minPct <= 100 ? minPct : null, resetAt };
}

export function pickFallbackOverseerModel(
  snap: Snapshot | null | undefined,
  targetBucket: OverseerBucket
): { id: string; label: string } | null {
  const models = getOverseerModels(snap);
  if (targetBucket === "claude_gpt") {
    const preferred = [
      "claude-opus-5-5-high",
      "claude-sonnet-5-5-high",
      "claude-opus-5-5-medium",
      "claude-sonnet-5-5-medium",
    ];
    for (const id of preferred) {
      const hit = models.find((m) => m.id === id);
      if (hit) return { id: hit.id, label: hit.displayName || hit.id };
    }
    const anyHit = models.find((m) => /claude|gpt/i.test(m.id));
    return anyHit ? { id: anyHit.id, label: anyHit.displayName || anyHit.id } : null;
  }
  const preferred = [
    "gemini-4-neon-high",
    "gemini-4-carbon-high",
    "gemini-4-neon-medium",
    "gemini-4-hydrogen-high",
  ];
  for (const id of preferred) {
    const hit = models.find((m) => m.id === id);
    if (hit) return { id: hit.id, label: hit.displayName || hit.id };
  }
  const anyHit = models.find((m) => !/claude|gpt/i.test(m.id));
  return anyHit ? { id: anyHit.id, label: anyHit.displayName || anyHit.id } : null;
}

export function pickLightCodexModel(
  snap: Snapshot | null | undefined
): { id: string; label: string; effort: string } | null {
  const models = getCodexModels(snap);
  const preferred = ["gpt-6.2-sol", "gpt-6.1-sol", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-luna"];
  for (const id of preferred) {
    const hit = models.find((m) => m.id === id);
    if (hit) {
      const effort = hit.efforts.includes("medium") ? "medium" : hit.efforts[0] || "medium";
      return { id: hit.id, label: hit.displayName || hit.id, effort };
    }
  }
  const anyHit = models.find((m) => /sol|luna/i.test(m.id));
  if (anyHit) {
    const effort = anyHit.efforts.includes("medium") ? "medium" : anyHit.efforts[0] || "medium";
    return { id: anyHit.id, label: anyHit.displayName || anyHit.id, effort };
  }
  return null;
}

export function diagnoseQuota(
  snap: Snapshot | null | undefined,
  activeOvModel?: string
): QuotaDiagnosis {
  const agy = snap?.quotaSummary?.agy || [];
  const codexWins = snap?.quotaSummary?.codex || [];
  const gemini = summarizeWindows(agy.filter((w) => /^gemini/i.test(w.label)));
  const claudeGpt = summarizeWindows(agy.filter((w) => /claude|gpt/i.test(w.label)));
  const codex = summarizeWindows(codexWins);

  const activeOvBucket = getOverseerBucket(activeOvModel);
  const altOvBucket: OverseerBucket = activeOvBucket === "gemini" ? "claude_gpt" : "gemini";
  const activeOv = activeOvBucket === "gemini" ? gemini : claudeGpt;
  const altOv = altOvBucket === "gemini" ? gemini : claudeGpt;

  return {
    gemini,
    claudeGpt,
    codex,
    activeOvBucket,
    activeOv,
    altOvBucket,
    altOv,
    fallbackOvModel: pickFallbackOverseerModel(snap, altOvBucket),
    lightCodexModel: pickLightCodexModel(snap),
  };
}

// ============================================================================
// Auto-Retry at Quota Reset Timer (in-memory per conversation key)
// ============================================================================
export interface ScheduledResetRetry {
  key: string;
  fireAt: number;
  resetAt: string;
  label: string;
  timerId: number;
}

const scheduledRetries = new Map<string, ScheduledResetRetry>();
const MAX_AUTO_RETRY_WAIT_MS = 6 * 60 * 60 * 1000; // Only offer auto-retry when reset is <= 6 hours away

export function getScheduledResetRetry(key: string): ScheduledResetRetry | undefined {
  const hit = scheduledRetries.get(key);
  if (hit && hit.fireAt <= Date.now()) {
    scheduledRetries.delete(key);
    return undefined;
  }
  return hit;
}

export function cancelResetRetry(key: string): boolean {
  const hit = scheduledRetries.get(key);
  if (!hit) return false;
  window.clearTimeout(hit.timerId);
  scheduledRetries.delete(key);
  return true;
}

export function canScheduleResetRetry(resetAt?: string): boolean {
  if (!resetAt) return false;
  const diff = Date.parse(resetAt) - Date.now();
  return Number.isFinite(diff) && diff > 15_000 && diff <= MAX_AUTO_RETRY_WAIT_MS;
}

export function scheduleResetRetry(
  key: string,
  resetAt: string,
  label: string,
  onFire: () => void
): ScheduledResetRetry | null {
  cancelResetRetry(key);
  const targetMs = Date.parse(resetAt);
  if (!Number.isFinite(targetMs)) return null;
  const delay = Math.max(5_000, targetMs - Date.now() + 8_000);
  if (delay > MAX_AUTO_RETRY_WAIT_MS + 60_000) return null;
  const fireAt = Date.now() + delay;
  const timerId = window.setTimeout(() => {
    scheduledRetries.delete(key);
    onFire();
  }, delay);
  const entry: ScheduledResetRetry = { key, fireAt, resetAt, label, timerId };
  scheduledRetries.set(key, entry);
  return entry;
}

export function scheduledRetrySignature(key: string): string {
  const hit = getScheduledResetRetry(key);
  return hit ? String(hit.fireAt) : "";
}

// Dismiss low-quota advisory (not depleted/error!) per session so it stays respectful
const dismissedLowKeys = new Set<string>();
export function dismissQuotaWarning(scopeKey: string): void {
  dismissedLowKeys.add(scopeKey);
}

export interface QuotaBannerOptions {
  role: "overseer" | "codex";
  targetKey: string;
  snap: Snapshot | null | undefined;
  activeOvModel?: string;
  activeCodexModel?: string;
  lastError?: string | null;
  canRetryLast?: boolean;
  esc: (v: unknown) => string;
}

export function renderQuotaBannerHtml(opts: QuotaBannerOptions): string {
  const { role, targetKey, snap, activeOvModel, activeCodexModel, lastError, canRetryLast, esc } = opts;
  const diag = diagnoseQuota(snap, activeOvModel);
  const quotaErr = isQuotaError(lastError);
  const scheduled = getScheduledResetRetry(targetKey);

  if (scheduled) {
    const countdown = fmtQuotaCountdown(scheduled.resetAt) || "即将触发";
    return `
      <div class="qguard-banner tone-info" data-qguard-key="${esc(targetKey)}">
        <div class="qguard-text">
          <strong>已开启重置后自动重试</strong>
          <span>${esc(scheduled.label)} · ${esc(countdown)}自动续发</span>
        </div>
        <div class="qguard-actions">
          <button type="button" class="qguard-btn" data-q-action="retry-now">立刻重试</button>
          <button type="button" class="qguard-btn danger" data-q-action="cancel-schedule">取消定时</button>
        </div>
      </div>
    `;
  }

  if (role === "overseer") {
    const ovDepleted = diag.activeOv.minPercent === 0 || quotaErr;
    const ovLow = !ovDepleted && diag.activeOv.minPercent !== null && diag.activeOv.minPercent <= 15;
    const cxDepleted = diag.codex.minPercent === 0;
    const bucketName = diag.activeOvBucket === "gemini" ? "Gemini" : "Claude / GPT";
    const altName = diag.altOvBucket === "gemini" ? "Gemini" : "Claude / GPT";
    const altHasRoom = diag.altOv.minPercent === null || diag.altOv.minPercent > 0;
    const resetText = fmtQuotaCountdown(diag.activeOv.resetAt);

    if (ovDepleted) {
      const altPctText = diag.altOv.minPercent !== null ? `剩余 ${diag.altOv.minPercent}%` : "独立额度池";
      const fb = diag.fallbackOvModel;
      return `
        <div class="qguard-banner tone-err" data-qguard-key="${esc(targetKey)}">
          <div class="qguard-text">
            <strong>${esc(bucketName)} 额度已耗尽${resetText ? `（${esc(resetText)}）` : ""}</strong>
            <span>${
              fb && altHasRoom
                ? `可一键切换到独立额度池 ${esc(altName)}（${esc(altPctText)}），保留当前主控对话上下文继续。`
                : "当前主控池已触顶，可等待重置后自动重发，或稍后手动重试。"
            }</span>
          </div>
          <div class="qguard-actions">
            ${
              fb && altHasRoom
                ? `<button type="button" class="qguard-btn primary" data-q-action="switch-ov-fallback" data-q-model="${esc(fb.id)}" data-q-retry="${canRetryLast && quotaErr ? "1" : "0"}">${canRetryLast && quotaErr ? `切到 ${esc(fb.label)} 并重发` : `切到 ${esc(fb.label)} (${esc(altPctText)})`}</button>`
                : ""
            }
            ${canRetryLast && quotaErr ? `<button type="button" class="qguard-btn" data-q-action="retry-now">重试上一条</button>` : ""}
            ${
              canRetryLast && quotaErr && canScheduleResetRetry(diag.activeOv.resetAt)
                ? `<button type="button" class="qguard-btn" data-q-action="schedule-retry" data-q-reset="${esc(diag.activeOv.resetAt)}">重置后自动重发</button>`
                : ""
            }
          </div>
        </div>
      `;
    }

    if (ovLow && !dismissedLowKeys.has(`ov-low:${targetKey}`)) {
      const fb = diag.fallbackOvModel;
      const altPctText = diag.altOv.minPercent !== null ? `${diag.altOv.minPercent}%` : "独立池";
      return `
        <div class="qguard-banner tone-warn" data-qguard-key="${esc(targetKey)}">
          <div class="qguard-text">
            <strong>${esc(bucketName)} 剩余 ${diag.activeOv.minPercent}%${resetText ? ` · ${esc(resetText)}` : ""}</strong>
            <span>${fb && altHasRoom ? `${esc(altName)} 池仍有 ${esc(altPctText)}，可随时无痛切换。` : "建议精简上下文或等待额度重置。"}</span>
          </div>
          <div class="qguard-actions">
            ${
              fb && altHasRoom
                ? `<button type="button" class="qguard-btn primary" data-q-action="switch-ov-fallback" data-q-model="${esc(fb.id)}" data-q-retry="0">切到 ${esc(fb.label)}</button>`
                : ""
            }
            <button type="button" class="qguard-btn ghost" data-q-action="dismiss-warn" data-q-dismiss="ov-low:${esc(targetKey)}" title="暂时隐藏提示">×</button>
          </div>
        </div>
      `;
    }

    if (cxDepleted && !dismissedLowKeys.has(`ov-cx0:${targetKey}`)) {
      const cxReset = fmtQuotaCountdown(diag.codex.resetAt);
      return `
        <div class="qguard-banner tone-warn" data-qguard-key="${esc(targetKey)}">
          <div class="qguard-text">
            <strong>Codex 额度已耗尽${cxReset ? `（${esc(cxReset)}）` : ""}</strong>
            <span>可以让 Antigravity 主控直接改代码并跑测试，无需再派发 Codex。</span>
          </div>
          <div class="qguard-actions">
            <button type="button" class="qguard-btn primary" data-q-action="ov-direct-no-codex">让主控直接代劳</button>
            <button type="button" class="qguard-btn ghost" data-q-action="dismiss-warn" data-q-dismiss="ov-cx0:${esc(targetKey)}" title="暂时隐藏提示">×</button>
          </div>
        </div>
      `;
    }
    return "";
  }

  // role === "codex"
  const cxDepleted = diag.codex.minPercent === 0 || quotaErr;
  const cxLow = !cxDepleted && diag.codex.minPercent !== null && diag.codex.minPercent <= 15;
  const resetText = fmtQuotaCountdown(diag.codex.resetAt);
  const light = diag.lightCodexModel;
  const alreadyLight = Boolean(activeCodexModel && /sol|luna/i.test(activeCodexModel));

  if (cxDepleted) {
    return `
      <div class="qguard-banner tone-err" data-qguard-key="${esc(targetKey)}">
        <div class="qguard-text">
          <strong>Codex 额度已耗尽${resetText ? `（${esc(resetText)}）` : ""}</strong>
          <span>可一键转交 Antigravity 主控（使用 Gemini / Claude 独立额度）直接接手修改与验证，无需停工。</span>
        </div>
        <div class="qguard-actions">
          <button type="button" class="qguard-btn primary" data-q-action="handoff-overseer">转交主控直接处理</button>
          ${
            light && !alreadyLight
              ? `<button type="button" class="qguard-btn" data-q-action="switch-codex-light" data-q-model="${esc(light.id)}" data-q-effort="${esc(light.effort)}">切省额 ${esc(light.label)}</button>`
              : ""
          }
          ${canRetryLast && quotaErr ? `<button type="button" class="qguard-btn" data-q-action="retry-now">重试本轮</button>` : ""}
          ${
            canRetryLast && quotaErr && canScheduleResetRetry(diag.codex.resetAt)
              ? `<button type="button" class="qguard-btn" data-q-action="schedule-retry" data-q-reset="${esc(diag.codex.resetAt)}">重置后自动重试</button>`
              : ""
          }
        </div>
      </div>
    `;
  }

  if (cxLow && !dismissedLowKeys.has(`cx-low:${targetKey}`)) {
    return `
      <div class="qguard-banner tone-warn" data-qguard-key="${esc(targetKey)}">
        <div class="qguard-text">
          <strong>Codex 仅剩 ${diag.codex.minPercent}%${resetText ? ` · ${esc(resetText)}` : ""}</strong>
          <span>${light && !alreadyLight ? `常规改动可切换轻量模型 ${esc(light.label)} · ${esc(light.effort)} 节省额度。` : "简单任务也可交由主控直接完成，把 Codex 留给复杂任务。"}</span>
        </div>
        <div class="qguard-actions">
          ${
            light && !alreadyLight
              ? `<button type="button" class="qguard-btn primary" data-q-action="switch-codex-light" data-q-model="${esc(light.id)}" data-q-effort="${esc(light.effort)}">切省额 ${esc(light.label)} · ${esc(light.effort)}</button>`
              : ""
          }
          <button type="button" class="qguard-btn" data-q-action="handoff-overseer">转交主控</button>
          <button type="button" class="qguard-btn ghost" data-q-action="dismiss-warn" data-q-dismiss="cx-low:${esc(targetKey)}" title="暂时隐藏提示">×</button>
        </div>
      </div>
    `;
  }

  return "";
}
