import { cleanPromptForOutline } from "./turn-rail.js";

const SUGGEST_NEW_THREAD_RE = /\[SUGGEST_NEW_THREAD\s*[:：]\s*([^\]|｜]+?)(?:\s*[|｜]\s*([^\]]+))?\]/i;
const SUGGEST_NEW_THREAD_STRIP_RE = /\n?\[SUGGEST_NEW_THREAD\s*[:：][^\]]+\]\s*/gi;

const EXPLICIT_SHIFT_PREFIX_RE =
  /^(?:顺便|顺带|另外|换个话题|换个问题|新问题|另问一个|无关问题|不相关的|单独问|新开个|by the way|btw\b|unrelated|separate question|new topic|another question)/i;
const EXPLICIT_SHIFT_INLINE_RE =
  /(?:顺便问|顺带问|另外问|换个话题|换个问题|开个新问题|另一个任务|无关的问题)/i;

const EN_STOP = new Set([
  "the", "and", "for", "with", "this", "that", "from", "into", "have", "has", "had",
  "are", "was", "were", "will", "would", "could", "should", "can", "may", "not", "but",
  "you", "your", "our", "their", "please", "help", "make", "need", "want", "check",
  "codex", "bridge", "antigravity", "overseer", "goal", "file", "code", "test",
]);

const ZH_STOP = new Set([
  "一下", "这个", "那个", "可以", "帮我", "请问", "现在", "觉得", "需要", "应该",
  "怎么", "什么", "没有", "已经", "还是", "然后", "如果", "因为", "所以", "问题",
  "对话", "修改", "继续", "看看", "一下", "我们", "你们", "他们", "就是", "不是",
  "一个", "一些", "这里", "那里", "直接", "先帮", "给我", "一下", "能否", "是否",
  "时候", "地方", "东西", "内容", "部分", "方面", "情况", "处理", "方法", "使用",
]);

export interface ParsedThreadSuggestion {
  suggestedTitle: string;
  reason: string;
}

export function parseThreadSuggestionMarker(responseText?: string | null): ParsedThreadSuggestion | null {
  if (!responseText) return null;
  const m = SUGGEST_NEW_THREAD_RE.exec(String(responseText));
  if (!m) return null;
  const suggestedTitle = (m[1] || "").trim().slice(0, 80);
  if (!suggestedTitle) return null;
  const reason = (m[2] || "该议题与当前主线差异较大，另开对话更清晰且省额度。").trim().slice(0, 180);
  return { suggestedTitle, reason };
}

export function stripThreadSuggestionMarker(responseText: string): string {
  return String(responseText || "").replace(SUGGEST_NEW_THREAD_STRIP_RE, "").trimEnd();
}

interface WeightedTokens {
  anchors: Set<string>;
  words: Set<string>;
}

function extractTokens(raw: string): WeightedTokens {
  const text = cleanPromptForOutline(raw);
  const anchors = new Set<string>();
  const words = new Set<string>();

  // File names / paths / chapter & figure refs carry high topic weight
  for (const m of text.matchAll(/[a-zA-Z0-9_.-]+\.(?:tex|py|ts|tsx|js|mjs|cu|cuh|cpp|cc|hpp|h|md|json|yaml|yml|bib|sh|ps1|css|html)\b/gi)) {
    anchors.add(m[0].toLowerCase());
  }
  for (const m of text.matchAll(/(?:第[一二三四五六七八九十\d]+[章节节步]|(?:图|表|公式|算法|sec(?:tion)?|fig(?:ure)?|tab(?:le)?)\s*\d+)/gi)) {
    anchors.add(m[0].toLowerCase().replace(/\s+/g, ""));
  }

  // English / code identifiers
  for (const m of text.matchAll(/[a-zA-Z][a-zA-Z0-9_-]{2,}/g)) {
    const w = m[0].toLowerCase();
    if (!EN_STOP.has(w) && w.length <= 40) words.add(w);
  }

  // Chinese 2-char bigrams over contiguous CJK sequences
  for (const m of text.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const seq = m[0];
    for (let i = 0; i < seq.length - 1; i++) {
      const bg = seq.slice(i, i + 2);
      if (!ZH_STOP.has(bg)) words.add(bg);
    }
  }

  return { anchors, words };
}

function scoreOverlap(draft: WeightedTokens, target: WeightedTokens): { score: number; matched: number; anchorHits: number } {
  let draftWeight = 0;
  let hitWeight = 0;
  let matched = 0;
  let anchorHits = 0;

  for (const a of draft.anchors) {
    draftWeight += 3;
    if (target.anchors.has(a)) {
      hitWeight += 3;
      matched += 1;
      anchorHits += 1;
    }
  }
  for (const w of draft.words) {
    draftWeight += 1;
    if (target.words.has(w)) {
      hitWeight += 1;
      matched += 1;
    }
  }
  if (draftWeight === 0) return { score: 0, matched: 0, anchorHits: 0 };
  return { score: hitWeight / draftWeight, matched, anchorHits };
}

function normCwd(cwd?: string): string {
  return String(cwd || "").trim().replace(/[\\/]+$/, "").toLowerCase();
}

export interface SiblingThreadCandidate {
  id: string;
  kind: "overseer" | "codex";
  title: string;
  cwd: string;
  corpusText: string;
}

export interface ThreadSwitchAdvice {
  kind: "ai-new" | "switch-existing" | "draft-new" | "bloat-new" | "status-manual";
  dismissKey: string;
  headline: string;
  detail: string;
  suggestedTitle?: string;
  targetId?: string;
  targetKind?: "overseer" | "codex";
  targetTitle?: string;
  carryDraft: boolean;
  canCompact?: boolean;
}

export interface ThreadAdviceBadge {
  hasNotice: boolean;
  label: string;
  title: string;
}

export interface EvaluateAdviceInput {
  role: "overseer" | "codex";
  currentId: string;
  currentTitle: string;
  currentCwd: string;
  currentCorpusText: string;
  turnCount: number;
  totalTokens?: number;
  contextPercent?: number;
  canCompact?: boolean;
  lastAssistantResponse?: string | null;
  draftText: string;
  siblings: SiblingThreadCandidate[];
}

const dismissedKeys = new Set<string>();
const expandedThreads = new Set<string>();

export function dismissThreadAdvice(key: string): void {
  if (key) dismissedKeys.add(key);
}

export function isThreadAdviceDismissed(key: string): boolean {
  return dismissedKeys.has(key);
}

export function isThreadAdviceExpanded(threadKey: string): boolean {
  return expandedThreads.has(threadKey);
}

export function setThreadAdviceExpanded(threadKey: string, open: boolean): void {
  if (!threadKey) return;
  if (open) expandedThreads.add(threadKey);
  else expandedThreads.delete(threadKey);
}

export function toggleThreadAdviceExpanded(threadKey: string): boolean {
  if (!threadKey) return false;
  if (expandedThreads.has(threadKey)) {
    expandedThreads.delete(threadKey);
    return false;
  }
  expandedThreads.add(threadKey);
  return true;
}

export function getThreadAdviceBadge(input: EvaluateAdviceInput): ThreadAdviceBadge {
  const highCtx = input.contextPercent !== undefined && input.contextPercent >= 75;
  const highTurns = input.role === "codex" ? input.turnCount >= 10 : input.turnCount >= 12;
  const highTok = input.role === "overseer" && (input.totalTokens || 0) >= 220_000;
  const aiSug = parseThreadSuggestionMarker(input.lastAssistantResponse);
  const hasNotice = Boolean(highCtx || highTurns || highTok || aiSug);
  const label = highCtx
    ? `${Math.round(input.contextPercent!)}%`
    : input.turnCount > 0
      ? `${input.turnCount}轮`
      : "状态";
  const title = hasNotice
    ? `当前对话已进行 ${input.turnCount} 轮${highCtx ? `（上下文约 ${Math.round(input.contextPercent!)}%）` : ""}，有分话/压缩建议 — 点击展开或收起`
    : `当前对话已进行 ${input.turnCount} 轮 — 点击调出对话状态与分话建议`;
  return { hasNotice, label, title };
}

export function evaluateThreadSwitchAdvice(
  input: EvaluateAdviceInput,
  options: { manualOpen?: boolean } = {}
): ThreadSwitchAdvice | null {
  const {
    role,
    currentId,
    currentCwd,
    currentCorpusText,
    turnCount,
    totalTokens,
    contextPercent,
    lastAssistantResponse,
    draftText,
    siblings,
  } = input;
  const manualOpen = Boolean(options.manualOpen);

  const cleanDraft = draftText.trim();

  // 1) AI-emitted explicit suggestion on latest assistant response
  const aiSug = parseThreadSuggestionMarker(lastAssistantResponse);
  if (aiSug) {
    const dismissKey = `ai:${currentId}:${turnCount}:${aiSug.suggestedTitle}`;
    if (manualOpen || !dismissedKeys.has(dismissKey)) {
      return {
        kind: "ai-new",
        dismissKey,
        headline: `主控建议新开对话：「${aiSug.suggestedTitle}」`,
        detail: aiSug.reason,
        suggestedTitle: aiSug.suggestedTitle,
        carryDraft: Boolean(cleanDraft),
      };
    }
  }

  // 2) Real-time draft analysis: check sibling match or topic shift
  if (cleanDraft.length >= 8 && turnCount >= 1) {
    const draftTok = extractTokens(cleanDraft);
    const curTok = extractTokens(currentCorpusText);
    const curOv = scoreOverlap(draftTok, curTok);

    // 2a) Check if draft strongly matches another existing thread in the same workspace
    const normCurCwd = normCwd(currentCwd);
    let bestSib: { cand: SiblingThreadCandidate; score: number; matched: number; anchorHits: number } | null = null;
    for (const sib of siblings) {
      if (sib.id === currentId) continue;
      if (normCurCwd && normCwd(sib.cwd) && normCwd(sib.cwd) !== normCurCwd) continue;
      const sibTok = extractTokens(`${sib.title}\n${sib.corpusText}`);
      const ov = scoreOverlap(draftTok, sibTok);
      if (ov.matched >= 2 || ov.anchorHits >= 1) {
        if (!bestSib || ov.score > bestSib.score || (ov.score === bestSib.score && ov.matched > bestSib.matched)) {
          bestSib = { cand: sib, ...ov };
        }
      }
    }
    if (
      bestSib &&
      (bestSib.anchorHits >= 1 || bestSib.score >= 0.34) &&
      bestSib.score >= curOv.score + 0.22 &&
      curOv.score < 0.28
    ) {
      const dismissKey = `sib:${currentId}:${bestSib.cand.id}`;
      if (manualOpen || !dismissedKeys.has(dismissKey)) {
        return {
          kind: "switch-existing",
          dismissKey,
          targetId: bestSib.cand.id,
          targetKind: bestSib.cand.kind,
          targetTitle: bestSib.cand.title,
          headline: `这条提问更匹配已有对话 ${bestSib.cand.id}「${bestSib.cand.title}」`,
          detail: "直接带着草稿切过去，可复用那边的上下文，避免当前对话串题。",
          carryDraft: true,
        };
      }
    }

    // 2b) Explicit topic-switch phrasing OR high drift on a mature conversation
    const explicitShift =
      turnCount >= 2 && (EXPLICIT_SHIFT_PREFIX_RE.test(cleanDraft) || EXPLICIT_SHIFT_INLINE_RE.test(cleanDraft));
    const novelAnchorDrift =
      turnCount >= 4 &&
      draftTok.anchors.size > 0 &&
      curOv.anchorHits === 0 &&
      curOv.score < 0.08;
    const pureDrift =
      turnCount >= 6 &&
      cleanDraft.length >= 20 &&
      draftTok.words.size >= 4 &&
      curOv.matched === 0;

    if (explicitShift || novelAnchorDrift || pureDrift) {
      const dismissKey = `drift:${currentId}:${turnCount}`;
      if (manualOpen || !dismissedKeys.has(dismissKey)) {
        return {
          kind: "draft-new",
          dismissKey,
          headline: explicitShift ? "检测到新话题，建议新开独立对话" : "这条内容与当前主线相关性较低，建议另起对话",
          detail: `当前对话已有 ${turnCount} 轮上下文；新开独立对话可防止上下文互相干扰并节省 Token 额度。`,
          carryDraft: true,
        };
      }
    }
  }

  // 3) Context window / long-thread bloat advisory — ONLY shown when manually toggled open (never permanently pinned)
  const highCtx = contextPercent !== undefined && contextPercent >= 75;
  const highTurns = role === "codex" ? turnCount >= 10 : turnCount >= 12;
  const highTok = role === "overseer" && (totalTokens || 0) >= 220_000;
  if (manualOpen && (highCtx || highTurns || highTok)) {
    const bucket = Math.floor(turnCount / 4);
    const dismissKey = `bloat:${currentId}:${bucket}`;
    const headline = highCtx
      ? `当前上下文已占 ${Math.round(contextPercent!)}%，建议新开对话`
      : `当前对话已进行 ${turnCount} 轮，建议阶段性另起新对话`;
    return {
      kind: "bloat-new",
      dismissKey,
      headline,
      detail: input.canCompact
        ? "长上下文会让每轮输入 Token 持续攀升；你可以一键原生压缩继续聊，或带承接摘要新开对话。"
        : "长上下文会让每轮输入 Token 持续攀升且分散注意力；可一键带着当前草稿或简短承接摘要新开对话。",
      carryDraft: Boolean(cleanDraft),
      canCompact: Boolean(input.canCompact),
    };
  }

  if (manualOpen) {
    const ctxText = contextPercent !== undefined ? ` · 上下文约 ${Math.round(contextPercent)}%` : "";
    return {
      kind: "status-manual",
      dismissKey: "",
      headline: `当前对话已进行 ${turnCount} 轮${ctxText}`,
      detail: input.canCompact
        ? "当前上下文处于健康区间；你仍可随时一键原生压缩，或分出新对话保持议题聚焦。"
        : "当前上下文处于健康区间；如需切换子话题，可随时分出新对话或使用 /btw 侧栏速问。",
      carryDraft: Boolean(cleanDraft),
      canCompact: Boolean(input.canCompact),
    };
  }

  return null;
}

export function buildCarryNewPrompt(opts: {
  currentId: string;
  currentTitle: string;
  draftText: string;
  suggestedTitle?: string;
}): string {
  const cleanDraft = opts.draftText.trim();
  if (cleanDraft) return cleanDraft;
  if (opts.suggestedTitle) {
    return `新开独立议题（承接自 ${opts.currentId}「${opts.currentTitle}」）：${opts.suggestedTitle}\n\n具体需求：`;
  }
  return `承接自 ${opts.currentId}「${opts.currentTitle}」的新阶段任务：\n`;
}

export function renderThreadAdviceHtml(advice: ThreadSwitchAdvice | null, esc: (v: unknown) => string): string {
  if (!advice) return "";
  if (advice.kind === "switch-existing" && advice.targetId) {
    return `
      <div class="tadv-banner" data-tadv-kind="${esc(advice.kind)}">
        <div class="tadv-text">
          <strong>💡 ${esc(advice.headline)}</strong>
          <span>${esc(advice.detail)}</span>
        </div>
        <div class="tadv-actions">
          <button type="button" class="tadv-btn primary" data-tadv-action="switch-existing" data-tadv-target="${esc(advice.targetId)}" data-tadv-target-kind="${esc(advice.targetKind || "overseer")}">带草稿切过去</button>
          <button type="button" class="tadv-btn" data-tadv-action="open-new">新开对话</button>
          <button type="button" class="tadv-btn ghost" data-tadv-action="dismiss" data-tadv-dismiss="${esc(advice.dismissKey)}" title="留在当前对话">×</button>
        </div>
      </div>
    `;
  }

  const primaryLabel = advice.carryDraft
    ? "带草稿新开对话"
    : advice.suggestedTitle
      ? "按建议新开对话"
      : "带承接摘要新开对话";

  return `
    <div class="tadv-banner" data-tadv-kind="${esc(advice.kind)}">
      <div class="tadv-text">
        <strong>💡 ${esc(advice.headline)}</strong>
        <span>${esc(advice.detail)}</span>
      </div>
      <div class="tadv-actions">
        ${
          advice.kind === "draft-new" && advice.carryDraft
            ? `<button type="button" class="tadv-btn" data-tadv-action="ask-btw" title="用只读临时侧栏速答，不污染主线也不另开正式对话">/btw 侧栏速问</button>`
            : ""
        }
        ${
          (advice.kind === "bloat-new" || advice.kind === "status-manual") && advice.canCompact
            ? `<button type="button" class="tadv-btn" data-tadv-action="compact-thread" title="调用 Codex 原生 thread/compact/start 压缩当前线程上下文">一键压缩继续聊</button>`
            : ""
        }
        <button type="button" class="tadv-btn primary" data-tadv-action="open-new" data-tadv-title="${esc(advice.suggestedTitle || "")}">${esc(primaryLabel)}</button>
        <button type="button" class="tadv-btn ghost" data-tadv-action="dismiss" data-tadv-dismiss="${esc(advice.dismissKey)}" title="收起到下方栏，随时可再次调出">收起</button>
      </div>
    </div>
  `;
}
