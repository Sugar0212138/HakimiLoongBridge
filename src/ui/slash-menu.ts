export interface SlashCommandItem {
  id: string;
  command: string;      // e.g. "/btw"
  title: string;        // e.g. "临时侧栏速问"
  desc: string;         // short capability explanation
  badge?: string;       // e.g. "原生 Fork" / "立即可用" / "输入后回车"
  keywords?: string[];  // extra search terms (Chinese or English)
  onSelect: (textarea: HTMLTextAreaElement) => void;
}

const SLASH_QUERY_RE = /^\/([a-zA-Z0-9_-]*)$/;
const SLASH_STEER_RE = /^\/(?:steer|引导)\s+([\s\S]+)$/i;

export function extractSlashSteer(rawPrompt: string): string | null {
  const m = SLASH_STEER_RE.exec(String(rawPrompt || "").trim());
  if (!m) return null;
  const body = (m[1] || "").trim();
  return body || null;
}

export function filterSlashCommands(commands: SlashCommandItem[], query: string): SlashCommandItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return commands;
  return commands.filter((item) => {
    const cmd = item.command.slice(1).toLowerCase();
    if (cmd.startsWith(q) || cmd.includes(q)) return true;
    if (item.title.toLowerCase().includes(q) || item.desc.toLowerCase().includes(q)) return true;
    return Boolean(item.keywords?.some((k) => k.toLowerCase().includes(q)));
  });
}

let menuEl: HTMLElement | null = null;
let activeTextarea: HTMLTextAreaElement | null = null;
let activeItems: SlashCommandItem[] = [];
let selectedIdx = 0;

function escHtml(v: unknown): string {
  return String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function ensureMenuEl(): HTMLElement {
  if (menuEl && menuEl.isConnected) return menuEl;
  const el = document.createElement("div");
  el.id = "bridge-slash-menu";
  el.className = "slash-menu hidden";
  el.setAttribute("role", "listbox");
  document.body.appendChild(el);
  menuEl = el;
  document.addEventListener("mousedown", (ev) => {
    if (!menuEl || menuEl.classList.contains("hidden")) return;
    const t = ev.target as Node | null;
    if (t && (menuEl.contains(t) || (activeTextarea && activeTextarea.contains(t)))) return;
    closeSlashMenu();
  });
  window.addEventListener("resize", () => {
    if (activeTextarea && menuEl && !menuEl.classList.contains("hidden")) {
      positionMenu(activeTextarea);
    }
  });
  return el;
}

function positionMenu(textarea: HTMLTextAreaElement): void {
  const el = ensureMenuEl();
  const rect = textarea.getBoundingClientRect();
  const width = Math.min(440, Math.max(280, Math.min(rect.width, window.innerWidth - 20)));
  const left = Math.max(10, Math.min(rect.left, window.innerWidth - width - 10));
  const bottom = Math.max(12, window.innerHeight - rect.top + 6);
  el.style.width = `${Math.round(width)}px`;
  el.style.left = `${Math.round(left)}px`;
  el.style.bottom = `${Math.round(bottom)}px`;
  el.style.top = "auto";
}

export function closeSlashMenu(): void {
  if (menuEl) {
    menuEl.classList.add("hidden");
    menuEl.innerHTML = "";
  }
  activeTextarea = null;
  activeItems = [];
  selectedIdx = 0;
}

function renderMenu(): void {
  const el = ensureMenuEl();
  if (!activeTextarea || !activeItems.length) {
    closeSlashMenu();
    return;
  }
  if (selectedIdx < 0) selectedIdx = activeItems.length - 1;
  if (selectedIdx >= activeItems.length) selectedIdx = 0;

  positionMenu(activeTextarea);
  el.classList.remove("hidden");
  el.innerHTML = `
    <div class="slash-menu-head">
      <span>快捷能力指令</span>
      <span class="mono">↑↓ 选择 · Enter / Tab 确认 · Esc 关闭</span>
    </div>
    <div class="slash-menu-list">
      ${activeItems
        .map(
          (item, i) => `
        <button type="button" class="slash-menu-item${i === selectedIdx ? " is-selected" : ""}" data-slash-idx="${i}" role="option" aria-selected="${i === selectedIdx ? "true" : "false"}">
          <div class="slash-menu-row">
            <span class="slash-menu-cmd mono">${escHtml(item.command)}</span>
            <span class="slash-menu-title">${escHtml(item.title)}</span>
            ${item.badge ? `<span class="slash-menu-badge">${escHtml(item.badge)}</span>` : ""}
          </div>
          <div class="slash-menu-desc">${escHtml(item.desc)}</div>
        </button>
      `
        )
        .join("")}
    </div>
  `;

  el.querySelectorAll<HTMLElement>("[data-slash-idx]").forEach((btn) => {
    btn.addEventListener("mouseenter", () => {
      const idx = Number(btn.dataset.slashIdx);
      if (Number.isFinite(idx) && idx !== selectedIdx) {
        selectedIdx = idx;
        el.querySelectorAll<HTMLElement>("[data-slash-idx]").forEach((b) => {
          const hit = Number(b.dataset.slashIdx) === selectedIdx;
          b.classList.toggle("is-selected", hit);
          b.setAttribute("aria-selected", hit ? "true" : "false");
        });
      }
    });
    btn.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      const idx = Number(btn.dataset.slashIdx);
      if (Number.isFinite(idx)) pickSelected(idx);
    });
  });

  const selEl = el.querySelector<HTMLElement>(".slash-menu-item.is-selected");
  selEl?.scrollIntoView({ block: "nearest" });
}

function pickSelected(idx = selectedIdx): void {
  const ta = activeTextarea;
  const item = activeItems[idx];
  closeSlashMenu();
  if (!ta || !item) return;
  item.onSelect(ta);
}

export function fillSlashCommandText(textarea: HTMLTextAreaElement, text: string): void {
  textarea.value = text;
  textarea.focus();
  const len = text.length;
  try {
    textarea.setSelectionRange(len, len);
  } catch {
    // Ignore selection errors.
  }
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

export function attachSlashMenu(
  textarea: HTMLTextAreaElement | null,
  getCommands: () => SlashCommandItem[]
): void {
  if (!textarea || textarea.dataset.slashMenuBound === "1") return;
  textarea.dataset.slashMenuBound = "1";

  const evaluate = () => {
    const val = textarea.value;
    const caret = textarea.selectionStart ?? val.length;
    // Trigger only while typing a single leading slash token (no spaces/newlines yet)
    const beforeCaret = val.slice(0, caret);
    const m = SLASH_QUERY_RE.exec(beforeCaret);
    if (!m || /\s/.test(val)) {
      if (activeTextarea === textarea) closeSlashMenu();
      return;
    }
    const query = m[1] || "";
    const filtered = filterSlashCommands(getCommands(), query);
    if (!filtered.length) {
      if (activeTextarea === textarea) closeSlashMenu();
      return;
    }
    const sameTarget = activeTextarea === textarea;
    activeTextarea = textarea;
    activeItems = filtered;
    if (!sameTarget || selectedIdx >= filtered.length) selectedIdx = 0;
    renderMenu();
  };

  textarea.addEventListener("input", evaluate);
  textarea.addEventListener("focus", evaluate);
  textarea.addEventListener("blur", () => {
    window.setTimeout(() => {
      if (activeTextarea === textarea && document.activeElement !== textarea) {
        closeSlashMenu();
      }
    }, 120);
  });

  // Capture phase so Enter/Tab/Arrows select from the slash menu BEFORE send handlers run!
  textarea.addEventListener(
    "keydown",
    (ev) => {
      if (activeTextarea !== textarea || !activeItems.length || !menuEl || menuEl.classList.contains("hidden")) {
        return;
      }
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        selectedIdx = (selectedIdx + 1) % activeItems.length;
        renderMenu();
      } else if (ev.key === "ArrowUp") {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        selectedIdx = (selectedIdx - 1 + activeItems.length) % activeItems.length;
        renderMenu();
      } else if (ev.key === "Enter" || ev.key === "Tab") {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        pickSelected(selectedIdx);
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        closeSlashMenu();
      }
    },
    true
  );
}
