import { ACTIVE_CONTROLLER_ENUM } from "../shared/schemas.mjs";

const CONTROLLER_LABEL = Object.freeze({
  agy: "AGY",
  gemini: "Gemini 网页",
});

/**
 * Always reads the authoritative activeController directly from persisted settings.json
 * (no per-process cache) so switching takes effect immediately across all processes.
 */
export async function readActiveController(store) {
  const settings = await store.settings();
  return ACTIVE_CONTROLLER_ENUM.parse(settings.activeController || "agy");
}

/**
 * Enforce activeController gating based strictly on the actual dispatch entrypoint
 * ("agy" for stdio codex_dispatch, "gemini" for HTTP MCP submit_task).
 * Never trusts caller-supplied `source` fields.
 */
export async function assertActiveController(store, entryController) {
  const expected = ACTIVE_CONTROLLER_ENUM.parse(entryController);
  const current = await readActiveController(store);
  if (current === expected) return current;

  const currentLabel = CONTROLLER_LABEL[current] || current;
  const entryLabel = CONTROLLER_LABEL[expected] || expected;
  const switchHint =
    expected === "gemini"
      ? "如需改由 Gemini 网页派发新任务，请在本地 Bridge 悬浮窗将主控切换为「Gemini 网页」（或运行 node scripts/bridge-service.mjs controller gemini）。"
      : "如需改由 AGY 派发新任务，请在本地 Bridge 悬浮窗将主控切换为「AGY」（或运行 node scripts/bridge-service.mjs controller agy）。";

  const err = new Error(
    `当前主控为 ${currentLabel}（activeController=${current}），已拒绝来自 ${entryLabel} 的新任务派发（未创建任务）。${switchHint}`
  );
  err.code = "CONTROLLER_INACTIVE";
  err.activeController = current;
  err.entryController = expected;
  throw err;
}
