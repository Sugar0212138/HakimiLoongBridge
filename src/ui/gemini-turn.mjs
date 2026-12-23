import { formatGeminiPrompt, geminiAppMention, hasGeminiMention, isGeminiToolPrompt, parseGeminiTask } from "../shared/gemini-prompt.mjs";

export const geminiMentionButtonHtml = `<button type="button" class="st-gemini-btn" data-gemini-mention title="在消息开头插入 ${geminiAppMention}">提及应用</button>`;

export function ignoreDuplicateGeminiEnter(event, canSend) {
  const input = event.target;
  if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229 ||
      !input?.matches?.("textarea[data-gemini-draft]")) return;
  if (event.repeat || !input.value.trim() || !canSend()) {
    event.preventDefault();
    event.stopPropagation();
  }
}

export const webTurnOpen = status => !!status && !["completed", "rejected", "closed", "interrupted"].includes(status);

export function openGeminiTurn(state, binding = state.binding) {
  return binding && state.turns.findLast(t => t.profile === binding.profile && t.conversation === binding.url && webTurnOpen(t.status));
}

export function reviewableGeminiTurn(state) {
  const turn = openGeminiTurn(state);
  if (state.connected && state.draftCheck && state.binding) {
    const saved = turn || state.turns.findLast(t => t.profile === state.binding.profile && t.conversation === state.binding.url);
    if (saved?.request_id === state.draftCheck.request_id && ["review","closed"].includes(saved.status) &&
        !saved.clickIntentAt && !saved.receipt) return saved;
  }
  if (state.connected && state.canCheckFirst && turn?.status === "review" && turn.clickedAt && !turn.confirmedAt &&
      (turn.conversation?.startsWith("new:") || state.checkSuccessorId === turn.request_id)) return turn;
}

export function visibleGeminiDispatches(turns) {
  return turns.filter(t => t.dispatchKey && (t.receipt || (t.confirmedAt && !t.optionalDispatch)));
}

export function geminiHeaderNotices(state) {
  const binding = state.binding;
  if (!binding) return [];
  const notices = state.turns.filter(t => t.profile === binding.profile && webTurnOpen(t.status))
    .map(turn => ({turn, selected: turn.conversation === binding.url}))
    .filter(n => !n.selected || n.turn.status === "review" || state.selectionNeedsReview);
  const saved = state.draftCheck && reviewableGeminiTurn(state);
  if (saved?.status === "closed") notices.unshift({turn:saved, selected:true});
  if (state.selectionNeedsReview && !notices.some(n => n.selected)) {
    const turn = state.turns.findLast(t => t.profile === binding.profile && t.conversation === binding.url && t.clickIntentAt);
    if (turn) notices.unshift({turn, selected:true});
  }
  return notices.sort((a,b) => Number(b.selected) - Number(a.selected));
}
export const geminiHeaderNotice = state => geminiHeaderNotices(state)[0];

export function geminiReplyView(state, binding) {
  const current = state.turns.filter(t => binding && t.profile === binding.profile && t.conversation === binding.url);
  // An unconfirmed attempt has no chat message to display.
  const messages = current.filter(t => t.status !== "review" || t.confirmedAt || t.preview || t.reply);
  const last = messages.at(-1);
  const focus = last?.status === "closed" ? undefined : last;
  const history = focus ? messages.slice(0, -1) : messages;
  const lastTurn = current.at(-1);
  const turnNeedsPage = focus && lastTurn === focus && focus.status !== "review" && (focus.attention || ["tool_confirmation", "page_changed"].includes(focus.status));
  const selected = binding && binding.profile === state.binding?.profile && binding.url === state.binding?.url;
  const showPageAction = !!(state.connected && selected && !state.selectionNeedsReview && lastTurn?.status !== "review" && (state.attention || turnNeedsPage));
  return {current, focus, history, showPageAction, pageRequestId: turnNeedsPage ? focus.request_id : undefined};
}

// Page order also includes questions entered directly in Chrome. A repeated prompt is not an identity.
export function geminiTimeline(state, binding) {
  const {current} = geminiReplyView(state, binding);
  const local = current.filter(t => t.confirmedAt || t.preview || t.reply || !["closed","review","rejected"].includes(t.status));
  const page = binding && binding.profile === state.binding?.profile && binding.url === state.binding?.url
    ? state.webHistory || [] : [];
  const norm = s => String(s || "").normalize("NFC").replace(/\s+/g," ").trim();
  const matches = (turn,row) => {
    const anchor = turn.webAnchor;
    if (!anchor) return false;
    if (anchor.id && row.id) return anchor.id === row.id;
    return Number.isSafeInteger(row.index) && anchor.index === row.index && norm(turn.prompt) === row.query;
  };
  const merged = new Set(local.flatMap(t=>t.toolMessageIds || []));
  const timeline = page.filter(row=>!row.id || !merged.has(row.id)).map(row => {
    const candidates = local.filter(t => matches(t,row));
    const turn = candidates.length === 1 && page.filter(h => matches(candidates[0],h)).length === 1 ? candidates[0] : undefined;
    return {web:row, turn};
  });
  // Insert missing local turns relative to their next known neighbour.
  let before = timeline.length;
  for (let i = local.length - 1; i >= 0; i--) {
    const turn = local[i];
    const at = timeline.findIndex(row => row.turn === turn);
    if (at >= 0) before = at;
    else {
      if (Number.isSafeInteger(turn.webAnchor?.index)) {
        const after = timeline.findIndex(row => row.web?.index > turn.webAnchor.index);
        if (after >= 0) before = Math.min(before,after);
      }
      timeline.splice(before,0,{turn});
    }
  }
  return timeline;
}

export function appendGeminiTurns(panel, timeline, statuses) {
  for (const [index,{turn,web}] of timeline.entries()) {
    const row = panel.ownerDocument.createElement("article");
    row.className = "gemini-chat-turn";
    row.setAttribute?.("data-turn-anchor",String(index));
    const message = (role,text) => {
      const heading = panel.ownerDocument.createElement("strong"); heading.textContent = role;
      const body = panel.ownerDocument.createElement("div"); body.textContent = text;
      row.append(heading,body);
    };
    message("你",turn?.draft || turn?.prompt || web?.query || "");
    const savedCard = isGeminiToolPrompt(turn?.reply);
    const answer = savedCard ? "" : turn?.reply || turn?.preview || web?.text;
    const label = turn?.reply ? "Gemini" : turn?.preview || web?.preview ? "Gemini · 回答预览" : "Gemini · 网页回复";
    const card = isGeminiToolPrompt(answer);
    if (answer && !card) message(label,answer + (!turn?.reply && !turn?.preview && web?.truncated ? "\n（完整回答见原网页）" : ""));
    if (savedCard || (card && !turn) || (turn && !turn.reply && turn.status !== "closed" && turn.status !== "review")) {
      const status = panel.ownerDocument.createElement("small");
      status.textContent = savedCard || !turn ? "仅看到工具确认提示，尚未核对到回答。可在原对话点「刷新网页回复」。" :
        turn.detail || statuses[turn.status] || turn.status;
      row.append(status);
    }
    panel.append(row);
  }
}

export function insertGeminiMention(input) {
  if (input.disabled || input.readOnly) return;
  input.focus();
  if (hasGeminiMention(input.value)) return;
  const prefix = geminiAppMention + " ";
  const {selectionStart, selectionEnd, selectionDirection} = input;
  input.setRangeText(prefix, 0, 0);
  input.setSelectionRange(selectionStart + prefix.length, selectionEnd + prefix.length, selectionDirection);
  input.dispatchEvent(new Event("input", {bubbles:true}));
}

const slot = "bridge.gemini.manual-turn.v1";
const turnSlot = binding => binding?.profile && binding.url ? slot + "." + JSON.stringify([binding.profile, binding.url]) : slot;

// Adopt older global IDs and first-message draft IDs only when the backend knows their request.
export function reconcileGeminiTurn(storage, turn) {
  const key = turnSlot({profile:turn.profile, url:turn.conversation});
  const sources = [key, slot];
  if (turn.newKey) sources.push(turnSlot({profile:turn.profile, url:turn.newKey}));
  for (const source of new Set(sources)) {
    const raw = storage.getItem(source);
    if (!raw || JSON.parse(raw).request_id !== turn.request_id) continue;
    if (!webTurnOpen(turn.status)) storage.removeItem(source);
    else if (source !== key && !storage.getItem(key)) {
      storage.setItem(key, raw);
      storage.removeItem(source);
    }
  }
}
export const hasUnassignedGeminiTurn = storage => !!storage.getItem(slot);

async function prepareTurn(storage, project, task, binding, choice, reserve, execution) {
  const parsed = parseGeminiTask(task, project);
  let target;
  if (choice) {
    if (!project) throw Error("请先选择授权项目");
    if (choice.mode === "resume") {
      const id = choice.resume_session_id;
      if (typeof id !== "string" || !/^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,159}$/.test(id) || /^last$/i.test(id))
        throw Error("请选择要续接的 Codex 对话");
      if (parsed.paper) throw Error("文献证据任务需要新建 Codex 对话");
      target = {mode:"resume", resume_session_id:id};
    } else if (choice.mode === "new" && choice.resume_session_id === undefined) target = {mode:"new"};
    else throw Error("无效的 Codex 对话选择");
  }
  // A plain-text dispatch changes the envelope only. Keep the server-side
  // reservation identical and never mutate an already prepared prompt on retry.
  const addressed = parsed.addressed || (!!target && choice.autoMention !== false);
  const identity = [project, task.trim(), ...(target ? [target] : [])];
  if (execution) identity.push(execution);
  if (target && !addressed) identity.push("plain");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(identity)));
  const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  const key = turnSlot(binding);
  if (key !== slot && storage.getItem(slot)) throw new Error("有一条尚未关联对话的手动任务，请核对原网页，再点「结束本轮」。");
  const saved = JSON.parse(storage.getItem(key) || "null");
  if (saved && saved.fingerprint !== fingerprint) throw new Error("请先核对网页发送状态，再点「结束本轮」开始新任务。");
  const turn = saved || { fingerprint, request_id: "turn-" + crypto.randomUUID(), dispatch_key: "exec-" + crypto.randomUUID(),
    addressed, promptVersion:3, ...(target && {target}) };
  // Older pending project turns already included the address in the sent or copied message.
  const text = formatGeminiPrompt({...parsed, addressed: turn.addressed ?? !!project}, project, turn);
  if (text.length > 32000 || task.length > 32000) throw new Error("消息超过网页通道的长度限制，请缩短后发送。");
  if (!saved) storage.setItem(key, JSON.stringify(turn));
  const bound = project && binding?.url && binding?.profile && reserve;
  if ((target || execution || bound) && !turn.copied) {
    try {
      await reserve({request_id:turn.request_id, dispatch_key:turn.dispatch_key, ...(target || {mode:"new"}), ...execution});
    } catch (e) {
      if (!saved) finishManualTurn(storage, turn.request_id, binding);
      throw e;
    }
  }
  return {turn, text, optionalDispatch: !parsed.paper && !target};
}

export async function manualTurn(storage, project, task) {
  return (await prepareTurn(storage, project, task)).turn;
}

export function geminiPrompt(task, project, turn) {
  return formatGeminiPrompt(parseGeminiTask(task, project), project, turn);
}

export function finishManualTurn(storage, requestId, binding) {
  const key = turnSlot(binding);
  if (requestId && JSON.parse(storage.getItem(key) || "null")?.request_id !== requestId) return;
  storage.removeItem(key);
}

export function markManualCopy(storage, id, binding) {
  const key = turnSlot(binding);
  const turn = JSON.parse(storage.getItem(key) || "null");
  if (turn?.request_id === id) storage.setItem(key, JSON.stringify({ ...turn, copied: true }));
}

export async function prepareGeminiMessage(storage, project, draft, binding, choice, reserve, execution) {
  const {turn, text, optionalDispatch} = await prepareTurn(storage, project, draft, binding, choice, reserve, execution);
  return {
    request_id: turn.request_id, project, draft, text,
    ...(project && {dispatchKey: turn.dispatch_key, optionalDispatch}),
    copied: !!turn.copied,
  };
}
