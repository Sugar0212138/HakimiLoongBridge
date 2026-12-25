export function buildOverseerPrompt(thread, rawPrompt, isFirstConversationTurn) {
  if (!isFirstConversationTurn) return rawPrompt;
  return [
    "[Bridge 主控会话上下文]",
    "用户正在 Bridge 桌面浮窗中直接向你（Antigravity 主控）下达指令。",
    `- 当前工作目录：${thread.cwd}`,
    `- 如需派发或协同 Codex（评审/改代码/跑测试），请使用 agy-codex-bridge 的 codex_dispatch / codex_whip / codex_status / codex_trace / board_* 工具，并务必传入 session_id="${thread.sessionId}"，这样生成的工单（WO-xxx）会自动关联在当前主控对话中。`,
    "- 请勿调用 open_bridge_monitor（用户已在 Bridge 桌面浮窗中）。",
    "- 长任务可设 wait_seconds=0。收到 job_id 后可用返回的 waitCommand 在本地等待一次。等待超时由 Bridge 接收原任务回执，不要轮询模型、查询额度或重复派单。",
    "- 若可写工单在审批模式下生成草稿，请明确写出工单号（WO-xxx），提示用户在下方一键审核放行。",
    "- 若新提问明显跑题或对话过长宜另开，在回复末另起一行附 `[SUGGEST_NEW_THREAD: 标题 | 原因]`（其余情况勿输出）。",
    "",
    "用户指令：",
    rawPrompt,
  ].join("\n");
}
