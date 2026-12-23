// A wait timeout belongs to the caller. Only a separately selected execution
// deadline may interrupt Codex. The legacy background exec default stays local.
export const MINUTE_MS = 60_000;
export const STANDARD_SERVICE_TIMEOUT_MS = 15 * MINUTE_MS;
export const MAX_TASK_MINUTES = 7 * 24 * 60;

export function startLongTask(policy, stamp) {
  const start = Date.parse(stamp);
  const at = minutes => new Date(start + minutes * MINUTE_MS).toISOString();
  return {
    policy,
    startedAt: stamp,
    remindAt: at(policy.expectedMinutes),
    deadlineAt: policy.hardLimitMinutes === null ? null : at(policy.hardLimitMinutes),
  };
}

export function executionTimeoutMs(policy, configuredMs) {
  if (!policy) return configuredMs ?? STANDARD_SERVICE_TIMEOUT_MS;
  const ms = policy.hardLimitMinutes === null ? 0 : policy.hardLimitMinutes * MINUTE_MS;
  if (configuredMs > 0 && (!ms || ms > configuredMs)) {
    throw new Error("后台服务配置的执行时限短于所选长任务时限，请在本机核对后再派单");
  }
  return ms;
}

export function longWaitSeconds(policy) {
  // Allow the local signal to be written after cancellation. A watcher that
  // expires never cancels an unbounded job or starts a new conversation.
  return policy ? (policy.hardLimitMinutes ?? MAX_TASK_MINUTES) * 60 + 300 : undefined;
}

export function durationLabel(minutes) {
  return minutes % 60 === 0 ? minutes / 60 + " 小时" : minutes + " 分钟";
}

export function longTaskLabel(policy) {
  if (!policy) return "普通任务";
  return durationLabel(policy.expectedMinutes) + "后提醒 · " +
    (policy.hardLimitMinutes === null ? "不自动中止" : durationLabel(policy.hardLimitMinutes) + "后中止");
}
