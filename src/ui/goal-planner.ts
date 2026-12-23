import { goalCommand, goalPriorities, goalQuestionFor, suggestedGoal } from "../shared/goal-design.mjs";
import { harnessControls } from "./harness.js";
import { fillSlashCommandText } from "./slash-menu.js";
import type { BtwAskResponse } from "./btw-drawer.js";

const { element, field, area, hint, notice, button, group, box } = harnessControls;

type PlannerHost = {
  getActiveSessionId: () => string | undefined;
  getScope: () => "session" | "all";
  callServer: <T>(name: string, args: Record<string, unknown>) => Promise<T>;
};

type Source = {
  target: "codex" | "overseer";
  cwd?: string;
  thread_id?: string;
  work_order_id?: string;
  overseer_thread_id?: string;
  model?: string;
};

// Attach to the same composer as Goal, never to a web chat or the send path.
export function bindGoalPlanner(anchor: HTMLElement | null, input: HTMLTextAreaElement,
  host: PlannerHost, source: () => Source) {
  if (!anchor || anchor.nextElementSibling?.hasAttribute("data-plan-goal")) return;
  const trigger = element("button", "拟目标", "st-goal-toggle");
  trigger.type = "button";
  trigger.title = "先在只读支线挑选下一步，再决定是否使用 Goal";
  trigger.setAttribute("data-plan-goal", "");
  anchor.after(trigger);
  trigger.onclick = () => {
    if (document.getElementById("bridge-goal-planner")) return;
    const context = () => ({ session_id: host.getActiveSessionId(), scope: host.getScope(), ...source() });
    const origin = context();
    const original = input.value;
    const ensureCurrent = () => {
      if (!input.isConnected || !trigger.isConnected || original !== input.value ||
          JSON.stringify(context()) !== JSON.stringify(origin))
        throw Error("原会话、目录或草稿已变化。请复制需要的内容并回到目标会话。");
    };
    const codex = origin.target === "codex";
    const hasHistory = Boolean(origin.overseer_thread_id || origin.thread_id || origin.work_order_id);
    const dialog = element("dialog", "", "delwo-dialog harness");
    dialog.id = "bridge-goal-planner";
    dialog.setAttribute("aria-label", "拟定 Goal");
    const head = element("div", "", "delwo-head");
    const body = element("div", "", "delwo-body");
    const feedback = notice();
    const close = button("关闭", feedback, () => dialog.close());
    head.append(element("strong", "拟定 Goal"), close);

    const direction = area(original.trim().replace(/^\/(?:goal|目标)(?:\s+|$)/iu, ""), 2);
    direction.placeholder = "例如，判断新积分方法是否值得写入正文";
    const priority = element("select", "", "select select-compact");
    for (const [id, [label]] of Object.entries(goalPriorities)) priority.add(new Option(label, id));
    const limits = area("", 2);
    limits.placeholder = "可选，例如只用现有数据，两小时内，不改原稿";
    const include = box(codex ? "尝试从当前 Codex 线程建立只读分支" : "带上主控标题和最近提问摘要", false);
    const preview = group("查看拟发送的问题");
    const question = element("pre");
    const readQuestion = () => goalQuestionFor(direction.value, priority.value, limits.value);
    preview.append(question, button("复制规划问题", feedback, async () => {
      const text = readQuestion();
      try {
        await navigator.clipboard.writeText(text);
        feedback.textContent = "已复制问题，未调用模型。";
      } catch {
        feedback.textContent = "请在上方选中问题并手动复制。";
      }
    }));
    const result = element("section");
    const answer = element("div", "", "goal-reason");
    const draft = area("", 4);
    draft.placeholder = "没有明确建议时可手动起草，留空即可暂缓。";
    const copy = button("复制 /goal", feedback, async () => {
      const command = goalCommand(draft.value);
      try {
        await navigator.clipboard.writeText(command);
        feedback.textContent = "已复制，尚未执行。";
      } catch {
        draft.value = command;
        draft.select();
        feedback.textContent = "请按 Ctrl+C 复制已选中的草稿。";
      }
    });
    const adopt = button(original.trim() ? "替换原输入框草稿" : "填入输入框", feedback, () => {
      const command = goalCommand(draft.value);
      ensureCurrent();
      dialog.close();
      fillSlashCommandText(input, command);
    }, true);
    const reasons = element("strong", "建议与依据");
    result.append(reasons, answer, field("可编辑目标", draft),
      hint("填入后仍需手动发送。发送 /goal 会设置或替换该对话的目标。"), adopt, copy);
    result.hidden = true;

    const refresh = () => {
      question.textContent = direction.value.trim()
        ? readQuestion()
        : "先写一句你想推进的工作。";
      result.hidden = true;
      feedback.textContent = "";
    };
    const fields = [direction, priority, limits, include.input];
    fields.forEach(control => control.addEventListener("input", refresh));
    refresh();
    const ask = button("只读拟定", feedback, async () => {
      ensureCurrent();
      if (!origin.cwd?.trim()) throw Error("请先在原输入区选择项目目录，再拟定目标。");
      const prompt = readQuestion();
      const { target, cwd, session_id, scope, model } = origin;
      const withHistory = hasHistory && include.input.checked;
      const route = withHistory ? origin : { target, cwd, session_id, scope, model };
      fields.forEach(control => control.disabled = true);
      result.hidden = true;
      feedback.textContent = "正在只读核查。关闭窗口不会取消已发出的请求。";
      try {
        const response = await host.callServer<BtwAskResponse>("app_btw_ask", {
          ...route, include_context: withHistory, prompt,
        });
        if (!dialog.open) return;
        if (!response?.answer?.trim()) throw Error("未收到建议。可展开并复制规划问题，或在已连接模型的 Bridge 中重试。");
        draft.value = suggestedGoal(response.answer);
        answer.textContent = draft.value
          ? response.answer.trim().split(/\r?\n/).slice(0, -1).join("\n").trim()
          : response.answer;
        reasons.hidden = !answer.textContent;
        result.hidden = false;
        feedback.textContent = draft.value ? "已生成草稿，请核对范围和验收条件。"
          : "没有可直接采用的单条目标。请查看建议，或自行填写。";
        result.scrollIntoView({ block: "nearest" });
      } finally {
        fields.forEach(control => control.disabled = false);
      }
    }, true);
    const routeLabel = [codex ? "Codex" : "Antigravity", origin.model, origin.cwd || "尚未选择目录"].filter(Boolean).join(" · ");
    body.append(hint(routeLabel), field("想推进什么", direction), field("优先考虑", priority), field("资源与限制", limits));
    if (hasHistory) body.append(include.row);
    body.append(hint("点击后发起一次只读支线请求，可能消耗模型额度。不会派单或启动目标。"),
      preview, ask, result);
    dialog.append(head, body, feedback);
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    dialog.showModal();
    direction.focus();
  };
}
