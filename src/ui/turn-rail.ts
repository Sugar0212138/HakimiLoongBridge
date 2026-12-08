export interface TurnOutlineItem {
  index: number;
  roundLabel: string;
  prompt: string;
  status?: string;
  meta?: string;
}

const STORAGE_KEY = "bridge-turn-rail-collapsed-v1";

function loadCollapsed(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

let collapsedState = loadCollapsed();

export function isTurnRailCollapsed(): boolean {
  return collapsedState;
}

export function setTurnRailCollapsed(next: boolean): void {
  collapsedState = next;
  try {
    localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
  } catch {
    // Ignore restricted storage.
  }
}

/**
 * Strip internal Bridge/Goal/Queue/Work-Order framing so the turn outline always
 * displays the user's real question concisely.
 */
export function cleanPromptForOutline(rawPrompt: string): string {
  let text = String(rawPrompt || "").trim();
  if (!text) return "(空提问)";

  // 1) Strip Goal Mode wrapper: keep "用户当前输入：\n..."
  const goalInputMatch = /用户当前输入：\s*\r?\n([\s\S]+)$/.exec(text);
  if (goalInputMatch && /^\[GOAL MODE/i.test(text)) {
    text = goalInputMatch[1].trim();
  }

  // 2) Strip Overseer first-turn context preamble
  const ovInputMatch = /用户指令：\s*\r?\n([\s\S]+)$/.exec(text);
  if (ovInputMatch && /^\[Bridge 主控会话上下文\]/.test(text)) {
    text = ovInputMatch[1].trim();
  }

  // 3) Strip trailing "## Approved Work Order (WO-xxx)" metadata block
  text = text.split(/\r?\n\s*\r?\n## Approved Work Order\b/)[0].trim();

  // 4) Strip merged queue wrapper header, keeping items cleanly
  const mergeMatch = /^\[以下连续\s*(\d+)\s*条补充消息[^\]]*\]\s*\r?\n([\s\S]+)$/.exec(text);
  if (mergeMatch) {
    const count = mergeMatch[1];
    const bodyLines = mergeMatch[2]
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*\d+\.\s*/, "").trim())
      .filter(Boolean);
    if (bodyLines.length) {
      text = `[合并${count}条] ${bodyLines.join(" / ")}`;
    }
  }

  // 5) Clean leading /goal or /目标 slash prefix
  const slashGoal = /^\/(?:goal|目标)\s+([\s\S]+)$/i.exec(text);
  if (slashGoal) {
    text = `Goal: ${slashGoal[1].trim()}`;
  }

  return text.replace(/\s+/g, " ").trim() || "(空提问)";
}

export function extractTurnOutlineTitle(rawPrompt: string, maxLen = 52): string {
  const clean = cleanPromptForOutline(rawPrompt);
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1).trim()}…` : clean;
}

function statusTone(status?: string): string {
  if (status === "running" || status === "dispatched" || status === "rework") return "running";
  if (status === "failed") return "err";
  if (status === "aborted" || status === "cancelled") return "warn";
  return "ok";
}

interface RailBinding {
  scrollEl: HTMLElement;
  items: TurnOutlineItem[];
  esc: (v: unknown) => string;
  activeIndex: number;
}

const railBindings = new WeakMap<HTMLElement, RailBinding>();
const scrollBindings = new WeakMap<HTMLElement, Set<HTMLElement>>();
const flashTimers = new WeakMap<HTMLElement, number>();

function computeActiveIndex(scrollEl: HTMLElement, fallbackCount: number): number {
  const anchors = Array.from(scrollEl.querySelectorAll<HTMLElement>("[data-turn-anchor]"));
  if (!anchors.length) return fallbackCount > 0 ? fallbackCount - 1 : -1;
  const scrollRect = scrollEl.getBoundingClientRect();
  // If user is very close to bottom, highlight the last turn cleanly
  if (scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 28) {
    const lastIdx = Number(anchors[anchors.length - 1].dataset.turnAnchor);
    return Number.isFinite(lastIdx) ? lastIdx : anchors.length - 1;
  }
  const probeY = scrollRect.top + Math.min(96, scrollRect.height * 0.25);
  let active = Number(anchors[0].dataset.turnAnchor);
  if (!Number.isFinite(active)) active = 0;
  for (const el of anchors) {
    const top = el.getBoundingClientRect().top;
    if (top <= probeY) {
      const idx = Number(el.dataset.turnAnchor);
      if (Number.isFinite(idx)) active = idx;
    } else {
      break;
    }
  }
  return active;
}

function applyActiveClasses(railEl: HTMLElement, activeIndex: number, keepInView = false): void {
  const binding = railBindings.get(railEl);
  if (binding) binding.activeIndex = activeIndex;
  let activeBtn: HTMLElement | null = null;
  railEl.querySelectorAll<HTMLElement>("[data-turn-jump]").forEach((btn) => {
    const isHit = Number(btn.dataset.turnJump) === activeIndex;
    btn.classList.toggle("is-active", isHit);
    if (isHit) activeBtn = btn;
  });
  if (keepInView && activeBtn) {
    (activeBtn as HTMLElement).scrollIntoView({ block: "nearest" });
  }
}

function jumpToTurn(railEl: HTMLElement, idx: number): void {
  const binding = railBindings.get(railEl);
  if (!binding) return;
  const { scrollEl } = binding;
  const target = scrollEl.querySelector<HTMLElement>(`[data-turn-anchor="${idx}"]`);
  if (!target) return;
  const scrollRect = scrollEl.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const nextTop = Math.max(0, scrollEl.scrollTop + (targetRect.top - scrollRect.top) - 14);
  scrollEl.scrollTo({ top: nextTop, behavior: "smooth" });
  applyActiveClasses(railEl, idx, false);

  const flashTarget =
    target.querySelector<HTMLElement>(".st-user-msg, .conv-turn-user") || target;
  const prevTimer = flashTimers.get(flashTarget);
  if (prevTimer) window.clearTimeout(prevTimer);
  flashTarget.classList.remove("turn-jump-flash");
  // Force reflow so rapid repeated clicks replay the flash ring
  void flashTarget.offsetWidth;
  flashTarget.classList.add("turn-jump-flash");
  const timer = window.setTimeout(() => {
    flashTarget.classList.remove("turn-jump-flash");
  }, 1150);
  flashTimers.set(flashTarget, timer);
}

function renderRailMarkup(
  items: TurnOutlineItem[],
  esc: (v: unknown) => string,
  activeIndex: number
): string {
  if (isTurnRailCollapsed()) {
    const ticks = items.length <= 28
      ? `<div class="turn-rail-ticks">
          ${items
            .map((item) => {
              const title = cleanPromptForOutline(item.prompt);
              const tone = statusTone(item.status);
              return `<button type="button" class="turn-rail-tick tone-${tone}${item.index === activeIndex ? " is-active" : ""}" data-turn-jump="${item.index}" title="${esc(item.roundLabel)} · ${esc(title.slice(0, 140))}"></button>`;
            })
            .join("")}
         </div>`
      : "";
    return `
      <button type="button" class="turn-rail-expand-btn" data-turn-rail-toggle="1" title="展开对话目录（共 ${items.length} 轮）">
        <span class="turn-rail-chev">«</span>
        <span class="turn-rail-vert">目录</span>
        <span class="turn-rail-badge mono">${items.length}</span>
      </button>
      ${ticks}
    `;
  }

  return `
    <div class="turn-rail-head">
      <span class="turn-rail-title">对话目录 <span class="turn-rail-count mono">${items.length}</span></span>
      <button type="button" class="turn-rail-collapse-btn" data-turn-rail-toggle="1" title="收起对话目录">»</button>
    </div>
    <div class="turn-rail-list">
      ${items
        .map((item) => {
          const fullClean = cleanPromptForOutline(item.prompt);
          const snippet = extractTurnOutlineTitle(item.prompt, 46);
          const tone = statusTone(item.status);
          const isActive = item.index === activeIndex;
          return `
            <button type="button" class="turn-rail-item${isActive ? " is-active" : ""}${tone === "running" ? " is-running" : ""}" data-turn-jump="${item.index}" title="${esc(item.roundLabel)} · ${esc(fullClean.slice(0, 260))}">
              <span class="turn-rail-row-top">
                <span class="turn-rail-num mono">${esc(item.roundLabel)}</span>
                <span class="turn-rail-dot tone-${tone}"></span>
                ${item.meta ? `<span class="turn-rail-meta mono">${esc(item.meta)}</span>` : ""}
              </span>
              <span class="turn-rail-text">${esc(snippet)}</span>
            </button>
          `;
        })
        .join("")}
    </div>
    <div class="turn-rail-foot">
      <button type="button" class="turn-rail-foot-btn" data-turn-edge="top" title="回到第一轮">↑ 顶部</button>
      <button type="button" class="turn-rail-foot-btn" data-turn-edge="bottom" title="跳到最新回复">↓ 最新</button>
    </div>
  `;
}

function ensureScrollSpy(scrollEl: HTMLElement, railEl: HTMLElement): void {
  let set = scrollBindings.get(scrollEl);
  if (!set) {
    set = new Set<HTMLElement>();
    scrollBindings.set(scrollEl, set);
    let rafId = 0;
    scrollEl.addEventListener(
      "scroll",
      () => {
        if (rafId) return;
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          const activeRails = scrollBindings.get(scrollEl);
          if (!activeRails) return;
          for (const rail of activeRails) {
            if (!rail.isConnected || rail.classList.contains("hidden")) continue;
            const binding = railBindings.get(rail);
            if (!binding || !binding.items.length) continue;
            const idx = computeActiveIndex(scrollEl, binding.items.length);
            if (idx !== binding.activeIndex) {
              applyActiveClasses(rail, idx, true);
            }
          }
        });
      },
      { passive: true }
    );
  }
  set.add(railEl);
}

function ensureRailDelegation(railEl: HTMLElement): void {
  if (railEl.dataset.turnRailBound === "1") return;
  railEl.dataset.turnRailBound = "1";
  railEl.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    if (target.closest("[data-turn-rail-toggle]")) {
      setTurnRailCollapsed(!isTurnRailCollapsed());
      const b = railBindings.get(railEl);
      if (b) mountOrUpdateTurnRail(railEl, b.scrollEl, b.items, b.esc);
      return;
    }
    const edgeBtn = target.closest<HTMLElement>("[data-turn-edge]");
    if (edgeBtn) {
      const b = railBindings.get(railEl);
      if (!b) return;
      const top = edgeBtn.dataset.turnEdge === "top" ? 0 : b.scrollEl.scrollHeight;
      b.scrollEl.scrollTo({ top, behavior: "smooth" });
      return;
    }
    const jumpBtn = target.closest<HTMLElement>("[data-turn-jump]");
    if (jumpBtn) {
      const idx = Number(jumpBtn.dataset.turnJump);
      if (Number.isFinite(idx)) jumpToTurn(railEl, idx);
    }
  });
}

export function mountOrUpdateTurnRail(
  railEl: HTMLElement | null,
  scrollEl: HTMLElement | null,
  items: TurnOutlineItem[],
  esc: (v: unknown) => string
): void {
  if (!railEl || !scrollEl) return;
  if (!items.length) {
    railEl.classList.add("hidden");
    railEl.innerHTML = "";
    railBindings.delete(railEl);
    return;
  }
  railEl.classList.remove("hidden");
  railEl.classList.toggle("is-collapsed", isTurnRailCollapsed());

  const prevList = railEl.querySelector<HTMLElement>(".turn-rail-list");
  const prevListScroll = prevList ? prevList.scrollTop : 0;

  const activeIndex = computeActiveIndex(scrollEl, items.length);
  railBindings.set(railEl, { scrollEl, items, esc, activeIndex });
  ensureRailDelegation(railEl);
  ensureScrollSpy(scrollEl, railEl);

  railEl.innerHTML = renderRailMarkup(items, esc, activeIndex);
  const nextList = railEl.querySelector<HTMLElement>(".turn-rail-list");
  if (nextList && prevListScroll > 0) {
    nextList.scrollTop = prevListScroll;
  }
}
