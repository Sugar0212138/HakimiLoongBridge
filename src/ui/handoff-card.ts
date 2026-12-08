import type { SandboxLevel, Snapshot } from "./types.js";
import { getCodexEfforts, getCodexModels, renderEffortOptionsHtml, renderModelOptionsHtml } from "./model-presets.js";
import { findOrdersUsingThread, setLocalThreadOwner } from "./shared-thread.js";

export interface HandoffLink {
  id: string;
  fromKey: string;         // e.g. "OV:OV-001" or "WO:WO-003"
  fromLabel: string;       // e.g. "OV-001 · 实验表格"
  targetOvId?: string;     // newly created OV-xxx
  targetWoId?: string;     // newly created WO-xxx
  title: string;
  createdAt: string;
}

export interface HandoffDraftState {
  sourceKey: string;
  sourceLabel: string;
  cwd: string;
  title: string;
  prompt: string;
  splitMode: "overseer-only" | "with-work-order";
  carryContext: boolean;
  /** "" = brand-new agy conversation; "<uuid>" = mount & continue that local agy conversation */
  resumeAgyConversationId: string;
  policy: "read-only" | "write-worktree" | "write-inplace";
  model: string;
  effort: string;
  /** "__new__" = create fresh OV; "__none__" = standalone WO; "OV-xxx" = attach to existing Overseer thread */
  targetOverseer: string;
  /** "" = brand-new Codex thread; "<threadId>" = resume that existing Codex thread */
  resumeThreadId: string;
  submitting: boolean;
}

const NOISE_AGY_TITLE_RE = /^(?:\(untitled\)|reply with\b|\[bridge 主控会话上下文\])/i;

export function filterUnmountedAgyConversations(snap: Snapshot): Array<{
  id: string;
  title: string;
  size?: string;
  modifiedAt?: string;
  status?: string;
}> {
  const mounted = new Set((snap.overseerThreads || []).map((t) => t.conversationId).filter(Boolean));
  return (snap.agyConversations || []).filter((c) => {
    if (!c.id || mounted.has(c.id)) return false;
    if (NOISE_AGY_TITLE_RE.test(String(c.title || "").trim())) return false;
    return true;
  });
}

const LINKS_STORAGE_KEY = "bridge-handoff-links-v1";
const MAX_LINKS = 80;

function loadLinks(): HandoffLink[] {
  try {
    const raw = localStorage.getItem(LINKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

let linksCache: HandoffLink[] = loadLinks();

function saveLinks(): void {
  try {
    localStorage.setItem(LINKS_STORAGE_KEY, JSON.stringify(linksCache.slice(0, MAX_LINKS)));
  } catch {
    // Ignore restricted storage.
  }
}

export function recordHandoffLink(link: Omit<HandoffLink, "id" | "createdAt">): HandoffLink {
  const entry: HandoffLink = {
    ...link,
    id: `hl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: new Date().toISOString(),
  };
  linksCache.unshift(entry);
  if (linksCache.length > MAX_LINKS) linksCache = linksCache.slice(0, MAX_LINKS);
  saveLinks();
  return entry;
}

export function getOutgoingHandoffs(sourceKey: string): HandoffLink[] {
  return linksCache.filter((l) => l.fromKey === sourceKey).slice(0, 6);
}

export function getIncomingHandoff(targetId: string, kind: "overseer" | "codex"): HandoffLink | undefined {
  return linksCache.find((l) => (kind === "overseer" ? l.targetOvId === targetId : l.targetWoId === targetId));
}

export function handoffLinksSignature(key: string, targetId: string, kind: "overseer" | "codex"): string {
  const out = getOutgoingHandoffs(key);
  const inc = getIncomingHandoff(targetId, kind);
  return `${out.map((l) => l.id).join(",")}|${inc?.id || ""}`;
}

const SLASH_SWITCH_RE = /^\/(?:switch|split|切对话|切换对话|分出|拆分|新工单)(?:\s+([\s\S]*))?$/i;
const NATURAL_SWITCH_RE =
  /^(?:帮我|请|我想|我要|现在)?(?:切换(?:到|成)?|分出(?:一个)?|拆出(?:一个)?|拆分(?:一个|出)?|新开(?:一个)?|另开(?:一个)?|换(?:一个|个))(?:新的|新)?(?:对话|会话)(?:\s*[:：,，。]?\s*([\s\S]*))?$/;

export function extractSwitchIntent(rawPrompt: string): { title: string; prompt: string } | null {
  const text = String(rawPrompt || "").trim();
  if (!text) return null;
  let m = SLASH_SWITCH_RE.exec(text);
  if (!m) m = NATURAL_SWITCH_RE.exec(text);
  if (!m) return null;
  const body = (m[1] || "").trim();
  const title = body ? body.split(/\r?\n/)[0].trim().slice(0, 72) : "";
  return { title, prompt: body };
}

export function renderHandoffLinksBarHtml(opts: {
  sourceKey: string;
  targetId: string;
  kind: "overseer" | "codex";
  esc: (v: unknown) => string;
}): string {
  const { sourceKey, targetId, kind, esc } = opts;
  const incoming = getIncomingHandoff(targetId, kind);
  const outgoing = getOutgoingHandoffs(sourceKey);
  if (!incoming && !outgoing.length) return "";

  const parts: string[] = [];
  if (incoming) {
    const [fromKind, fromId] = incoming.fromKey.split(":");
    parts.push(`
      <div class="hoff-link-row incoming">
        <span class="hoff-link-badge">← 切换自</span>
        <button type="button" class="hoff-link-chip" data-hoff-jump-kind="${esc(fromKind === "WO" ? "codex" : "overseer")}" data-hoff-jump-id="${esc(fromId || "")}">${esc(incoming.fromLabel)}</button>
        ${
          kind === "overseer" && incoming.targetWoId
            ? `<span class="hoff-link-sep">·</span><button type="button" class="hoff-link-chip primary" data-hoff-jump-kind="codex" data-hoff-jump-id="${esc(incoming.targetWoId)}">🔗 关联新工单 ${esc(incoming.targetWoId)}</button>`
            : ""
        }
        ${
          kind === "codex" && incoming.targetOvId
            ? `<span class="hoff-link-sep">·</span><button type="button" class="hoff-link-chip primary" data-hoff-jump-kind="overseer" data-hoff-jump-id="${esc(incoming.targetOvId)}">💬 关联新对话 ${esc(incoming.targetOvId)}</button>`
            : ""
        }
      </div>
    `);
  }
  if (outgoing.length) {
    parts.push(`
      <div class="hoff-link-row outgoing">
        <span class="hoff-link-badge">↗ 已切出新对话</span>
        ${outgoing
          .map(
            (l) => `
            <span class="hoff-link-pair">
              ${l.targetOvId ? `<button type="button" class="hoff-link-chip primary" data-hoff-jump-kind="overseer" data-hoff-jump-id="${esc(l.targetOvId)}" title="跳转到新主控对话 ${esc(l.targetOvId)}">💬 ${esc(l.targetOvId)} · ${esc(l.title.slice(0, 22))}</button>` : ""}
              ${l.targetWoId ? `<button type="button" class="hoff-link-chip" data-hoff-jump-kind="codex" data-hoff-jump-id="${esc(l.targetWoId)}" title="跳转到关联新工单 ${esc(l.targetWoId)}">🔗 ${esc(l.targetWoId)}</button>` : ""}
            </span>`
          )
          .join("")}
      </div>
    `);
  }
  return `<div class="hoff-links-bar">${parts.join("")}</div>`;
}

function collectResumableCodexThreads(
  snap: Snapshot,
  cwd: string
): Array<{ threadId: string; label: string; locked: boolean }> {
  const norm = (s?: string) => String(s || "").trim().replace(/[\\/]+$/, "").toLowerCase();
  const targetCwd = norm(cwd);
  const busyThreads = new Set<string>();
  for (const j of snap.jobs || []) {
    if (j.status === "running" && j.threadId) busyThreads.add(j.threadId);
  }
  for (const l of snap.activeThreadLeases || []) {
    if (l.threadId) busyThreads.add(l.threadId);
  }
  const seen = new Set<string>();
  const out: Array<{ threadId: string; label: string; locked: boolean }> = [];
  const jobsById = new Map((snap.jobs || []).map((j) => [j.jobId, j]));
  for (const wo of snap.workOrders || []) {
    if (wo.status === "cancelled") continue;
    const j = wo.jobId ? jobsById.get(wo.jobId) : undefined;
    const tid = j?.threadId || wo.resumeLocalThreadId;
    if (!tid || seen.has(tid)) continue;
    if (targetCwd && norm(wo.cwd) && norm(wo.cwd) !== targetCwd) continue;
    seen.add(tid);
    const sharedWos = findOrdersUsingThread(snap, tid);
    const sharedTag = sharedWos.length > 1 ? `（${sharedWos.length}单共用）` : `（已绑 ${wo.id}）`;
    out.push({
      threadId: tid,
      label: `续接 ${wo.id} · ${wo.title.slice(0, 22)}${sharedTag}`,
      locked: busyThreads.has(tid),
    });
    if (out.length >= 12) break;
  }
  return out;
}

export function renderInlineHandoffCardHtml(
  draft: HandoffDraftState | null,
  snap: Snapshot,
  esc: (v: unknown) => string
): string {
  if (!draft) return "";
  const models = getCodexModels(snap, draft.model);
  const efforts = getCodexEfforts(snap, draft.model, draft.effort);
  const norm = (s?: string) => String(s || "").trim().replace(/[\\/]+$/, "").toLowerCase();
  const targetCwd = norm(draft.cwd);
  const existingOvs = (snap.overseerThreads || []).filter(
    (t) => !targetCwd || !norm(t.cwd) || norm(t.cwd) === targetCwd
  );
  const otherOvs = (snap.overseerThreads || []).filter(
    (t) => targetCwd && norm(t.cwd) && norm(t.cwd) !== targetCwd
  );
  const resumableThreads = collectResumableCodexThreads(snap, draft.cwd);
  const sourceOvId = draft.sourceKey.startsWith("OV:") ? draft.sourceKey.slice(3) : "";

  const ovOptions = [
    `<option value="__new__"${draft.targetOverseer === "__new__" ? " selected" : ""}>+ 新建主控对话并连接</option>`,
    `<option value="__none__"${draft.targetOverseer === "__none__" ? " selected" : ""}>独立工单（不连主控）</option>`,
  ];
  if (existingOvs.length) {
    ovOptions.push(
      `<optgroup label="指定已有主控对话（同目录）">${existingOvs
        .slice(0, 15)
        .map(
          (t) =>
            `<option value="${esc(t.id)}"${draft.targetOverseer === t.id ? " selected" : ""}>${esc(t.id)}${t.id === sourceOvId ? " (当前)" : ""} · ${esc(t.title.slice(0, 28))}</option>`
        )
        .join("")}</optgroup>`
    );
  }
  if (otherOvs.length) {
    ovOptions.push(
      `<optgroup label="其他目录主控对话">${otherOvs
        .slice(0, 8)
        .map(
          (t) =>
            `<option value="${esc(t.id)}"${draft.targetOverseer === t.id ? " selected" : ""}>${esc(t.id)} · ${esc(t.title.slice(0, 26))}</option>`
        )
        .join("")}</optgroup>`
    );
  }

  const threadOptions = [
    `<option value=""${!draft.resumeThreadId ? " selected" : ""}>新 Codex 线程（干净上下文）</option>`,
    ...resumableThreads.map(
      (th) =>
        `<option value="${esc(th.threadId)}"${draft.resumeThreadId === th.threadId ? " selected" : ""}${th.locked ? " disabled" : ""}>${esc(th.label)}${th.locked ? " (占用中)" : ""}</option>`
    ),
  ].join("");

  const unmountedAgy = filterUnmountedAgyConversations(snap);
  const isOvOnly = draft.splitMode === "overseer-only";

  return `
    <div class="hoff-card" data-hoff-source="${esc(draft.sourceKey)}">
      <div class="hoff-card-head">
        <div class="row" style="gap:7px; min-width:0; flex-wrap:wrap">
          <span class="hoff-card-tag">↗ 分出新对话</span>
          <div class="hoff-mode-tabs" role="tablist">
            <button type="button" class="hoff-mode-tab${isOvOnly ? " active" : ""}" data-hoff-split-mode="overseer-only">仅分出新主控对话</button>
            <button type="button" class="hoff-mode-tab${!isOvOnly ? " active" : ""}" data-hoff-split-mode="with-work-order">分出对话 + 提 Codex 工单</button>
          </div>
        </div>
        <button type="button" class="hoff-close-btn" data-hoff-cancel="1" title="取消">×</button>
      </div>
      <div class="hoff-card-body">
        ${
          isOvOnly && unmountedAgy.length
            ? `<label class="hoff-target-field">
                <span>目标主控会话（新建或接续本机已有 Antigravity 对话）</span>
                <select class="hoff-select grow" data-hoff-field="resumeAgyConversationId">
                  <option value=""${!draft.resumeAgyConversationId ? " selected" : ""}>+ 新建全新主控对话</option>
                  ${unmountedAgy
                    .slice(0, 20)
                    .map(
                      (c) =>
                        `<option value="${esc(c.id)}"${draft.resumeAgyConversationId === c.id ? " selected" : ""}>接续本机：${esc(c.title)}${c.modifiedAt ? ` · ${esc(c.modifiedAt)}` : ""}</option>`
                    )
                    .join("")}
                </select>
              </label>`
            : ""
        }
        <input type="text" class="hoff-input" data-hoff-field="title" value="${esc(draft.title)}" placeholder="${
          isOvOnly ? "新对话标题（例如：架构评审与性能优化专题）" : "新对话 / 新工单标题（例如：补充单元测试与回归校验）"
        }" />
        <textarea class="hoff-textarea" rows="3" data-hoff-field="prompt" placeholder="${
          isOvOnly ? "输入要在新对话里推进的第一条目标或指令…" : "输入新工单要做的具体目标与要求…"
        }">${esc(draft.prompt)}</textarea>
        ${
          isOvOnly
            ? `<label class="hoff-check">
                <input type="checkbox" data-hoff-field="carryContext"${draft.carryContext ? " checked" : ""} />
                <span>自动附带交接标注（标明从「${esc(draft.sourceLabel.slice(0, 36))}」分出，并留存双向跳转链接）</span>
              </label>`
            : `<div class="hoff-target-row">
                <label class="hoff-target-field">
                  <span>归属主控对话</span>
                  <select class="hoff-select grow" data-hoff-field="targetOverseer" title="指明该新工单绑定到哪条主控对话">${ovOptions.join("")}</select>
                </label>
                <label class="hoff-target-field">
                  <span>Codex 执行线程</span>
                  <select class="hoff-select grow" data-hoff-field="resumeThreadId" title="指明该新工单是起干净的新 Codex 线程，还是续接指定已有 Codex 线程">${threadOptions}</select>
                  ${
                    draft.resumeThreadId
                      ? `<span style="font-size:10.5px; color:#d97706">派发后将由新工单接管使用该被控对话，原关联工单会暂停发令以免串写</span>`
                      : ""
                  }
                </label>
              </div>
              <div class="hoff-controls">
                <select class="hoff-select" data-hoff-field="policy" title="新工单 Codex 执行权限">
                  <option value="read-only"${draft.policy === "read-only" ? " selected" : ""}>只读分析</option>
                  <option value="write-worktree"${draft.policy === "write-worktree" ? " selected" : ""}>可写 · 独立 Worktree</option>
                  <option value="write-inplace"${draft.policy === "write-inplace" ? " selected" : ""}>可写 · 原地修改</option>
                </select>
                <select class="hoff-select" data-hoff-field="model" title="新工单 Codex 模型（仅本单）">
                  ${renderModelOptionsHtml(models, draft.model, "Codex 默认模型", esc)}
                </select>
                <select class="hoff-select" data-hoff-field="effort" title="新工单推理强度">
                  ${renderEffortOptionsHtml(efforts, draft.effort, esc)}
                </select>
              </div>`
        }
        <div class="hoff-actions">
          <span class="hoff-cwd mono truncate" title="${esc(draft.cwd)}">目录：${esc(draft.cwd)}</span>
          <div class="row" style="gap:6px; flex:0 0 auto">
            ${
              isOvOnly
                ? `<button type="button" class="hoff-btn primary" data-hoff-submit="overseer"${draft.submitting ? " disabled" : ""}>${
                    draft.submitting ? "创建中…" : draft.resumeAgyConversationId ? "接续此主控对话 ↵" : "分出新主控对话 ↵"
                  }</button>`
                : `<button type="button" class="hoff-btn" data-hoff-submit="draft"${draft.submitting ? " disabled" : ""}>${draft.submitting ? "创建中…" : "提工单草稿并连接"}</button>
                   <button type="button" class="hoff-btn primary" data-hoff-submit="dispatch"${draft.submitting ? " disabled" : ""}>${draft.submitting ? "派发中…" : "立即派发并连接 ↵"}</button>`
            }
          </div>
        </div>
      </div>
    </div>
  `;
}

export interface ExecuteHandoffResult {
  snapshot: Snapshot;
  newOverseerId?: string;
  newWorkOrderId?: string;
  link: HandoffLink;
}

export async function executeLinkedHandoff(opts: {
  draft: HandoffDraftState;
  mode: "overseer" | "draft" | "dispatch";
  snap: Snapshot;
  scope: "session" | "all";
  callServer: <T>(name: string, args: Record<string, unknown>) => Promise<T>;
  overseerModel?: string;
}): Promise<ExecuteHandoffResult> {
  const { draft, mode, snap, scope, callServer, overseerModel } = opts;
  const cleanPrompt = draft.prompt.trim() || draft.title.trim();
  if (!cleanPrompt) throw new Error("请填写新对话的目标内容或标题");
  const matchedLocal = draft.resumeAgyConversationId
    ? (snap.agyConversations || []).find((c) => c.id === draft.resumeAgyConversationId)
    : undefined;
  const cleanTitle = (draft.title.trim() || matchedLocal?.title || cleanPrompt.split(/\r?\n/)[0]).slice(0, 96);
  const cwd = draft.cwd.trim();
  if (!cwd) throw new Error("缺少工作目录");

  if (mode === "overseer" || draft.splitMode === "overseer-only") {
    const ovPrompt =
      draft.carryContext && !draft.resumeAgyConversationId
        ? `[已从 ${draft.sourceLabel} 分出新对话]\n主题：${cleanTitle}\n\n${cleanPrompt}`
        : cleanPrompt;
    const ovSnap = await callServer<Snapshot>("app_overseer_send", {
      scope,
      cwd,
      title: cleanTitle,
      prompt: ovPrompt,
      mode: "auto",
      ...(draft.resumeAgyConversationId ? { conversation_id: draft.resumeAgyConversationId } : {}),
      ...(overseerModel ? { model: overseerModel } : {}),
    });
    const createdOv = ovSnap.overseerThreads?.[0];
    const link = recordHandoffLink({
      fromKey: draft.sourceKey,
      fromLabel: draft.sourceLabel,
      targetOvId: createdOv?.id,
      title: cleanTitle,
    });
    return {
      snapshot: ovSnap,
      newOverseerId: createdOv?.id,
      link,
    };
  }

  const sandbox: SandboxLevel = draft.policy === "read-only" ? "read-only" : "workspace-write";
  const worktree = draft.policy === "write-worktree";

  let targetSessionId: string | undefined;
  let newOverseerId: string | undefined;
  let latestSnap = snap;

  if (draft.targetOverseer === "__new__") {
    const ovPrompt = [
      `[已从 ${draft.sourceLabel} 切换并开启新对话]`,
      `新对话主题：${cleanTitle}`,
      `用户正在本新会话中同步提交关联 Codex 工单（${mode === "draft" ? "草稿待审" : "已直接派发"}）：`,
      cleanPrompt,
      "",
      "请先简短确认你已承接此新议题并了解上述目标（切勿重复调用 codex_dispatch 建单，待关联工单执行完成后再复核结果）。",
    ].join("\n");
    const ovSnap = await callServer<Snapshot>("app_overseer_send", {
      scope,
      cwd,
      title: cleanTitle,
      prompt: ovPrompt,
      mode: "auto",
      ...(overseerModel ? { model: overseerModel } : {}),
    });
    latestSnap = ovSnap;
    const createdOv = ovSnap.overseerThreads?.[0];
    if (createdOv) {
      newOverseerId = createdOv.id;
      targetSessionId = createdOv.sessionId;
    }
  } else if (draft.targetOverseer && draft.targetOverseer !== "__none__") {
    const existingOv = (snap.overseerThreads || []).find((t) => t.id === draft.targetOverseer);
    if (!existingOv) throw new Error(`未找到指定的主控对话: ${draft.targetOverseer}`);
    newOverseerId = existingOv.id;
    targetSessionId = existingOv.sessionId;
  } else {
    targetSessionId = `handoff-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  }

  const woSnap = await callServer<Snapshot>("app_dispatch_task", {
    session_id: targetSessionId,
    scope,
    title: cleanTitle,
    prompt: cleanPrompt,
    cwd,
    sandbox,
    worktree,
    ...(draft.model ? { model: draft.model } : {}),
    ...(draft.effort ? { reasoning_effort: draft.effort } : {}),
    ...(draft.resumeThreadId ? { resume_local_thread_id: draft.resumeThreadId, claim_thread_owner: true } : {}),
    require_critique: true,
    create_draft_only: mode === "draft",
    raiseCeilingIfNeeded: sandbox !== "read-only" && latestSnap.settings.sandbox === "read-only",
  });

  const createdWo =
    woSnap.workOrders?.find((o) => o.sessionId === targetSessionId) || woSnap.workOrders?.[0];
  const newWorkOrderId = createdWo?.id;
  if (draft.resumeThreadId && newWorkOrderId && mode !== "draft") {
    setLocalThreadOwner(draft.resumeThreadId, newWorkOrderId);
  }

  const link = recordHandoffLink({
    fromKey: draft.sourceKey,
    fromLabel: draft.sourceLabel,
    targetOvId: newOverseerId,
    targetWoId: newWorkOrderId,
    title: cleanTitle,
  });

  return {
    snapshot: woSnap,
    newOverseerId,
    newWorkOrderId,
    link,
  };
}
