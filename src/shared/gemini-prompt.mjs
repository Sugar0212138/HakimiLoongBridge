const address = /^@ACBridge Web\b\s*/i;
export const geminiAppMention = "@ACBridge Web";
export const hasGeminiMention = text => address.test(text.trimStart());
const geminiTaskText = raw => raw.trim().replace(address, "").trim();

// Gemini can give the inline permission sheet the same "complete" footer as
// an answer. Require both the named app's question and its full action row.
export function isGeminiToolPrompt(text) {
  if (typeof text !== "string" || text.length > 2000) return false;
  const s = text.replace(/[\u200b-\u200f\ufeff]/g, "").replace(/\s+/g, " ").trim();
  return /^ACBridge Web 要允许 Gemini 使用\s*[“"「][^”"」]{1,120}[”"」]\s*吗[？?] .{0,1000}不允许 允许一次 始终允许$/i.test(s) ||
    /^ACBridge Web Allow Gemini to use .{1,120}\? .{0,1000}(?:Don't allow|Don’t allow|Deny) Allow once Always allow$/i.test(s);
}

function paperQuery(task) {
  if (!/^\/paper(?:-full)?\b/i.test(task)) return null;
  const match = /^\/(paper|paper-full)[ \t]+([^\r\n]+?\.pdf)(?:#page=([0-9,]+))?[ \t]*\r?\n([\s\S]+)$/i.exec(task);
  if (!match || !match[4].trim()) throw new Error("请在 /paper 后写项目内 PDF 路径，换行后输入问题。");
  const pages = match[3]?.split(",").map(Number);
  if (pages && (pages.length > 4 || pages.some(n => !Number.isSafeInteger(n) || n < 1))) {
    throw new Error("请指定 1 至 4 个有效的 PDF 物理页码。");
  }
  const full = match[1].toLowerCase() === "paper-full";
  if (full && pages) throw new Error("全文对照组需要读取全部页，请移除 #page。");
  return { question: match[4].trim(), literature: { pdf: match[2].trim(), ...(pages && { pages }), ...(full && { full_paper_baseline: true }) } };
}

export function parseGeminiTask(raw, project) {
  const task = geminiTaskText(raw);
  if (!task) throw new Error("请先输入给 Gemini 的消息。");
  const paper = paperQuery(task);
  const addressed = hasGeminiMention(raw);
  if (!project && (paper || addressed)) throw new Error("请在输入框上方选择项目。");
  return {task, paper, addressed};
}

export function formatGeminiPrompt({task, paper, addressed}, project, turn) {
  if (!project) return task;
  const args = {project_id: project, request_id: turn.request_id, dispatch_key: turn.dispatch_key};
  if (turn.target?.mode === "resume") args.resume_session_id = turn.target.resume_session_id;
  if (turn.target && !paper) return [
    (turn.addressed === false ? "" : geminiAppMention + " ") + task,
    (args.resume_session_id ? "只续接指定 Codex 对话，失败时停止，不另建。" : "新建 Codex 对话。") +
      (turn.addressed === false ? "请通过 ACBridge Web 的 " : "请用 ") +
      (turn.promptVersion === 3
        ? "submit_task 只读派单，原样使用下方参数，重试复用完整参数。返回 job_id 即可，不轮询。仅按需用 get_task_status 核对，完成后用 get_task_result 读结论和 codex_session_id。"
        : "submit_task 只读派单，原样使用下方参数，重试复用完整参数。按 job_id 调用 get_task_status 和 get_task_result，报告结论、job_id 和 codex_session_id。"),
    "ACBridge " + JSON.stringify(args),
  ].join("\n\n");
  if ([2,3].includes(turn.promptVersion) && !paper) return (addressed ? geminiAppMention + " " : "") + task + "\n\nACBridge " + JSON.stringify(args);
  if (paper) Object.assign(args, {literature: paper.literature, goal: paper.question});
  return [
    (addressed ? geminiAppMention + " " : "") + "你是项目主控，负责理解目标、拆解工作和最终答复。",
    paper ? "请委托 Codex 查这份本地 PDF，把要点合并为一次只读派单。" :
      "能直接回答就直接回答。需要本地执行或核查时，由你确定任务目标并按需调用 submit_task 派给 Codex。用户要求只讨论或不调用工具时直接作答。",
    "已有任务按原 job_id 使用 get_task_status 或 get_task_result。需要新任务时，本轮 submit_task 固定参数：" + JSON.stringify(args),
    ...(turn.promptVersion === 3 ? ["收到任务号后由 Bridge 本地跟踪，等待时不轮询、不重派。"] : []),
    "同一执行重试时复用完整参数（包括 goal）。以工具返回的 job_id 和结果汇报进展；工具不可用时说明情况。",
    ...(paper ? [paper.literature.full_paper_baseline
      ? "全文对照组：请独立读取随本消息附上的同一版本 PDF 全文，与 Codex 的查证结果对照后作答。若附件缺失，请先索取附件。"
      : "证据包组：请依据 Codex 的证据包作答。若证据不足，用 get_task_result 的 read 参数定点补读；需要核验公式、图表时指定 format=image。",
    "报告物理页码、公式或图表编号、必要短摘录及适用边界，并附 job_id。"] : []),
    "用户消息：" + (paper?.question ?? task),
  ].join("\n\n");
}

export function geminiHandoffPrompt(text, draft, requestId, handoff) {
  if (!handoff) return text;
  if (!handoff.hasJobs) return text + "\n\n" + handoff.text;
  return (hasGeminiMention(text) ? geminiAppMention + " " : "") + handoff.text + "\n本轮查询标识 " + requestId + "\n\n" + geminiTaskText(draft);
}
