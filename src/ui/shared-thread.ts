import type { JobSummary, ScopeMode, Snapshot, WorkOrder } from "./types.js";

const LOCAL_OWNER_STORAGE_KEY = "bridge-codex-thread-owners-v1";
const CHOOSER_MODAL_ID = "sth-chooser-backdrop";

function loadLocalOwners(): Record<string, string> {
  try {
    const raw = localStorage.getItem(LOCAL_OWNER_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? { ...parsed } : {};
  } catch {
    return {};
  }
}

let localOwnerOverrides: Record<string, string> = loadLocalOwners();

function saveLocalOwners(): void {
  try {
    localStorage.setItem(LOCAL_OWNER_STORAGE_KEY, JSON.stringify(localOwnerOverrides));
  } catch {
    // Ignore restricted storage.
  }
}

export function setLocalThreadOwner(threadId: string, workOrderId: string): void {
  const tid = threadId.trim();
  const woId = workOrderId.trim();
  if (!tid || !woId) return;
  localOwnerOverrides[tid] = woId;
  saveLocalOwners();
}

export interface SharedThreadGroup {
  threadId: string;
  orders: WorkOrder[];
  designatedOwnerId: string | null;
  runningOrderId: string | null;
  needsChoice: boolean;
}

function buildJobMaps(snap: Snapshot): { byId: Map<string, JobSummary>; byWo: Map<string, JobSummary> } {
  const byId = new Map<string, JobSummary>();
  const byWo = new Map<string, JobSummary>();
  for (const j of snap.jobs || []) {
    byId.set(j.jobId, j);
    if (j.workOrderId && !byWo.has(j.workOrderId)) byWo.set(j.workOrderId, j);
  }
  return { byId, byWo };
}

export function getOrderCodexThreadId(
  wo: WorkOrder,
  byId: Map<string, JobSummary>,
  byWo: Map<string, JobSummary>
): string | undefined {
  const linked = (wo.jobId ? byId.get(wo.jobId) : undefined) || byWo.get(wo.id);
  return linked?.threadId || wo.resumeLocalThreadId || undefined;
}

export function analyzeSharedCodexThreads(snap: Snapshot): Map<string, SharedThreadGroup> {
  const { byId, byWo } = buildJobMaps(snap);
  const grouped = new Map<string, WorkOrder[]>();
  for (const wo of snap.workOrders || []) {
    if (wo.status === "cancelled") continue;
    const tid = getOrderCodexThreadId(wo, byId, byWo);
    if (!tid) continue;
    const list = grouped.get(tid) || [];
    list.push(wo);
    grouped.set(tid, list);
  }

  const serverOwners = snap.codexThreadOwners || {};
  const result = new Map<string, SharedThreadGroup>();
  for (const [threadId, orders] of grouped.entries()) {
    const runningOrder = orders.find((o) => {
      const j = (o.jobId ? byId.get(o.jobId) : undefined) || byWo.get(o.id);
      return j?.status === "running";
    });
    const orderIds = new Set(orders.map((o) => o.id));
    const serverOwner = serverOwners[threadId];
    const localOwner = localOwnerOverrides[threadId];
    const designatedOwnerId =
      serverOwner && orderIds.has(serverOwner)
        ? serverOwner
        : localOwner && orderIds.has(localOwner)
          ? localOwner
          : orders.length === 1
            ? orders[0].id
            : null;
    result.set(threadId, {
      threadId,
      orders,
      designatedOwnerId,
      runningOrderId: runningOrder?.id || null,
      needsChoice: orders.length > 1 && !designatedOwnerId,
    });
  }
  return result;
}

export function getSharedThreadForOrder(snap: Snapshot, wo: WorkOrder): SharedThreadGroup | null {
  if (wo.status === "cancelled") return null;
  const { byId, byWo } = buildJobMaps(snap);
  const tid = getOrderCodexThreadId(wo, byId, byWo);
  if (!tid) return null;
  const group = analyzeSharedCodexThreads(snap).get(tid);
  if (!group || group.orders.length <= 1) return null;
  return group;
}

export function findOrdersUsingThread(snap: Snapshot, threadId: string | undefined, excludeWoId?: string): WorkOrder[] {
  const tid = String(threadId || "").trim();
  if (!tid) return [];
  const group = analyzeSharedCodexThreads(snap).get(tid);
  if (!group) return [];
  return group.orders.filter((o) => o.id !== excludeWoId);
}

export function sharedThreadSignature(snap: Snapshot, wo: WorkOrder): string {
  const g = getSharedThreadForOrder(snap, wo);
  if (!g) return "";
  return `${g.threadId}:${g.designatedOwnerId || "none"}:${g.runningOrderId || ""}:${g.orders.map((o) => `${o.id}:${o.status}`).join(",")}`;
}

export function renderSharedThreadSidebarBadgeHtml(snap: Snapshot, wo: WorkOrder): string {
  const g = getSharedThreadForOrder(snap, wo);
  if (!g) return "";
  if (g.needsChoice) {
    return `<span class="sth-list-badge warn" title="与 ${g.orders.length - 1} 份工单共用同一被控对话，请指定主用工单">共用·待选</span>`;
  }
  if (g.designatedOwnerId === wo.id) {
    return `<span class="sth-list-badge owner" title="当前指定由本工单使用该共用被控对话">共用·主用</span>`;
  }
  return `<span class="sth-list-badge muted" title="该被控对话当前由 ${g.designatedOwnerId} 使用">共用·暂停</span>`;
}

function shortWoStatus(status: string): string {
  const map: Record<string, string> = {
    draft: "待审草稿",
    dispatched: "运行中",
    reviewing: "待验收",
    rework: "返工中",
    approved: "已验收",
    cancelled: "已取消",
  };
  return map[status] || status;
}

export function renderSharedThreadBannerHtml(
  snap: Snapshot,
  wo: WorkOrder,
  esc: (v: unknown) => string
): string {
  const group = getSharedThreadForOrder(snap, wo);
  if (!group) return "";
  const shortTid = group.threadId.slice(0, 8);
  const siblings = group.orders.filter((o) => o.id !== wo.id);
  const lockedByRunning = Boolean(group.runningOrderId && group.runningOrderId !== wo.id);

  if (group.needsChoice) {
    return `
      <div class="sth-banner warn" data-sth-thread="${esc(group.threadId)}">
        <div class="sth-banner-top">
          <span class="sth-tag warn">⚠ 共用被控对话</span>
          <span class="sth-text">Codex 对话 <code class="mono">${esc(shortTid)}</code> 同时关联了 ${group.orders.length} 份工单，请先选择让哪个工单使用此对话：</span>
        </div>
        <div class="sth-choice-row">
          ${group.orders
            .map(
              (o) => `
              <button type="button" class="sth-pick-btn${o.id === wo.id ? " is-self" : ""}" data-sth-pick-owner="${esc(o.id)}" data-sth-thread="${esc(group.threadId)}"${lockedByRunning ? " disabled" : ""} title="指定由 ${esc(o.id)} 使用被控对话 ${esc(group.threadId)}">
                <span>选择由 <strong class="mono">${esc(o.id)}</strong>${o.id === wo.id ? " (本工单)" : ""} 使用</span>
                <span class="sth-pick-sub truncate">${esc(o.title.slice(0, 20))}</span>
              </button>`
            )
            .join("")}
        </div>
      </div>
    `;
  }

  if (group.designatedOwnerId === wo.id) {
    return `
      <div class="sth-banner owner" data-sth-thread="${esc(group.threadId)}">
        <div class="sth-banner-row">
          <div class="row" style="gap:6px; min-width:0; flex-wrap:wrap">
            <span class="sth-tag owner">🔀 共用被控对话</span>
            <span class="sth-text">Codex <code class="mono">${esc(shortTid)}</code> 当前指定由 <strong class="mono">${esc(wo.id)}</strong>（本工单）使用</span>
          </div>
          <div class="row" style="gap:6px; flex:0 0 auto; flex-wrap:wrap">
            <select class="sth-select" data-sth-switch-owner="1" data-sth-thread="${esc(group.threadId)}"${group.runningOrderId ? " disabled" : ""} title="切换由哪份工单使用此被控对话">
              ${group.orders
                .map(
                  (o) =>
                    `<option value="${esc(o.id)}"${o.id === wo.id ? " selected" : ""}>由 ${esc(o.id)}${o.id === wo.id ? " (当前)" : ""} 使用 · ${esc(o.title.slice(0, 18))}</option>`
                )
                .join("")}
            </select>
            ${siblings
              .slice(0, 2)
              .map(
                (s) =>
                  `<button type="button" class="sth-link-btn" data-sth-jump-wo="${esc(s.id)}" title="查看共用该对话的 ${esc(s.id)}">查看 ${esc(s.id)} →</button>`
              )
              .join("")}
          </div>
        </div>
      </div>
    `;
  }

  return `
    <div class="sth-banner paused" data-sth-thread="${esc(group.threadId)}">
      <div class="sth-banner-row">
        <div class="row" style="gap:6px; min-width:0; flex-wrap:wrap">
          <span class="sth-tag warn">🔒 已让出被控对话</span>
          <span class="sth-text">Codex <code class="mono">${esc(shortTid)}</code> 当前指定由 <strong class="mono">${esc(group.designatedOwnerId)}</strong> 使用（本工单暂停发令，防止上下文混写）</span>
        </div>
        <div class="row" style="gap:6px; flex:0 0 auto; flex-wrap:wrap">
          <button type="button" class="sth-action-btn primary" data-sth-pick-owner="${esc(wo.id)}" data-sth-thread="${esc(group.threadId)}"${lockedByRunning ? " disabled" : ""}>切回由 ${esc(wo.id)} 使用</button>
          <button type="button" class="sth-action-btn" data-sth-jump-wo="${esc(group.designatedOwnerId || "")}">前往 ${esc(group.designatedOwnerId || "")}</button>
          ${
            wo.status === "draft"
              ? `<button type="button" class="sth-action-btn" data-sth-detach-draft="${esc(wo.id)}" title="解绑共用线程，本草稿派发时改用全新独立 Codex 对话">改用全新对话</button>`
              : ""
          }
        </div>
      </div>
    </div>
  `;
}

export async function assignSharedThreadOwner(opts: {
  threadId: string;
  workOrderId: string;
  scope: ScopeMode;
  activeSessionId?: string;
  selectedJobId?: string | null;
  callServer: <T>(name: string, args: Record<string, unknown>) => Promise<T>;
  onApplied: (next: Snapshot | null) => void;
  showToast: (msg: string, err?: boolean) => void;
}): Promise<boolean> {
  try {
    const next = await opts.callServer<Snapshot>("app_assign_work_order_thread", {
      session_id: opts.activeSessionId,
      scope: opts.scope,
      selected_job_id: opts.selectedJobId || undefined,
      thread_id: opts.threadId,
      work_order_id: opts.workOrderId,
    });
    setLocalThreadOwner(opts.threadId, opts.workOrderId);
    opts.onApplied(next);
    opts.showToast(`已指定由 ${opts.workOrderId} 使用被控对话 ${opts.threadId.slice(0, 8)}`);
    return true;
  } catch (err) {
    const msg = String(err);
    if (/disallowed desktop tool|unknown tool|app_assign_work_order_thread/i.test(msg)) {
      setLocalThreadOwner(opts.threadId, opts.workOrderId);
      opts.onApplied(null);
      opts.showToast(`已切换前端归属为 ${opts.workOrderId}（重启 Bridge 后同步写入后端持久化校验）`);
      return true;
    }
    opts.showToast(`切换被控对话归属失败：${msg}`, true);
    return false;
  }
}

export function bindSharedThreadBanner(
  container: ParentNode | null,
  opts: {
    wo: WorkOrder;
    scope: ScopeMode;
    activeSessionId?: string;
    selectedJobId?: string | null;
    callServer: <T>(name: string, args: Record<string, unknown>) => Promise<T>;
    onApplied: (next: Snapshot | null) => void;
    onJumpOrder: (woId: string) => void;
    showToast: (msg: string, err?: boolean) => void;
  }
): void {
  if (!container) return;
  container.querySelectorAll<HTMLElement>("[data-sth-pick-owner]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetWo = btn.dataset.sthPickOwner || "";
      const threadId = btn.dataset.sthThread || "";
      if (!targetWo || !threadId) return;
      void assignSharedThreadOwner({
        threadId,
        workOrderId: targetWo,
        scope: opts.scope,
        activeSessionId: opts.activeSessionId,
        selectedJobId: opts.selectedJobId,
        callServer: opts.callServer,
        onApplied: opts.onApplied,
        showToast: opts.showToast,
      });
    });
  });

  container.querySelectorAll<HTMLSelectElement>("[data-sth-switch-owner]").forEach((sel) => {
    sel.addEventListener("change", () => {
      const targetWo = sel.value;
      const threadId = sel.dataset.sthThread || "";
      if (!targetWo || !threadId) return;
      void assignSharedThreadOwner({
        threadId,
        workOrderId: targetWo,
        scope: opts.scope,
        activeSessionId: opts.activeSessionId,
        selectedJobId: opts.selectedJobId,
        callServer: opts.callServer,
        onApplied: opts.onApplied,
        showToast: opts.showToast,
      });
    });
  });

  container.querySelectorAll<HTMLElement>("[data-sth-jump-wo]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.sthJumpWo;
      if (id) opts.onJumpOrder(id);
    });
  });

  container.querySelector<HTMLElement>("[data-sth-detach-draft]")?.addEventListener("click", async () => {
    try {
      const next = await opts.callServer<Snapshot>("app_update_work_order", {
        work_order_id: opts.wo.id,
        session_id: opts.wo.sessionId || opts.activeSessionId,
        scope: opts.scope,
        resumeLocalThreadId: "",
      });
      opts.onApplied(next);
      opts.showToast(`已解绑共用对话，${opts.wo.id} 派发时将启用全新 Codex 对话`);
    } catch (err) {
      opts.showToast(String(err), true);
    }
  });
}

export type SharedThreadDecision =
  | { kind: "use-current"; workOrderId?: string }
  | { kind: "use-other"; workOrderId: string }
  | { kind: "use-fresh" }
  | { kind: "cancel" };

export function openSharedThreadChooserModal(opts: {
  mode: "reply" | "approve" | "dispatch";
  threadId: string;
  currentOrder?: WorkOrder;
  newOrderTitle?: string;
  competingOrders: WorkOrder[];
  currentOwnerId: string | null;
  esc: (v: unknown) => string;
}): Promise<SharedThreadDecision> {
  return new Promise((resolve) => {
    document.getElementById(CHOOSER_MODAL_ID)?.remove();

    const { esc, threadId, currentOrder, competingOrders, currentOwnerId, mode } = opts;
    const allChoices: Array<{ id: string; title: string; status: string; isCurrent: boolean; isOwner: boolean }> = [];
    if (currentOrder) {
      allChoices.push({
        id: currentOrder.id,
        title: currentOrder.title,
        status: shortWoStatus(currentOrder.status),
        isCurrent: true,
        isOwner: currentOwnerId === currentOrder.id,
      });
    } else {
      allChoices.push({
        id: "__new__",
        title: opts.newOrderTitle || "即将创建的新工单",
        status: "新工单",
        isCurrent: true,
        isOwner: false,
      });
    }
    for (const o of competingOrders) {
      if (currentOrder && o.id === currentOrder.id) continue;
      allChoices.push({
        id: o.id,
        title: o.title,
        status: shortWoStatus(o.status),
        isCurrent: false,
        isOwner: currentOwnerId === o.id,
      });
    }

    const canDetachFresh = mode === "approve" || mode === "dispatch";
    const defaultValue = currentOrder ? currentOrder.id : "__new__";

    const backdrop = document.createElement("div");
    backdrop.id = CHOOSER_MODAL_ID;
    backdrop.className = "delwo-backdrop";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.innerHTML = `
      <div class="delwo-dialog">
        <div class="delwo-head">
          <div>
            <div class="delwo-title">选择由哪个工单使用此被控对话</div>
            <div class="delwo-sub mono">Codex 线程 ${esc(threadId.slice(0, 12))}… 共关联 ${allChoices.length} 份工单</div>
          </div>
          <button type="button" id="sth-modal-close" class="delwo-x" aria-label="关闭">✕</button>
        </div>
        <div class="delwo-body">
          <div class="delwo-hint">同一被控对话同一时间只应由一份工单使用，以免多条任务上下文互相串写。请选择归属：</div>
          <div class="sth-modal-list">
            ${allChoices
              .map(
                (c) => `
                <label class="sth-radio-card">
                  <input type="radio" name="sth-owner-choice" value="${esc(c.id)}"${c.id === defaultValue ? " checked" : ""} />
                  <div class="delwo-opt-copy">
                    <div class="delwo-opt-title">
                      ${c.id === "__new__" ? "由新工单接管使用该对话" : `由 <span class="mono">${esc(c.id)}</span>${c.isCurrent ? "（当前工单）" : ""} 使用`}
                      ${c.isOwner ? `<span class="sth-mini-tag">原主用</span>` : ""}
                    </div>
                    <div class="delwo-opt-desc">${esc(c.status)} · ${esc(c.title)}</div>
                  </div>
                </label>`
              )
              .join("")}
            ${
              canDetachFresh
                ? `<label class="sth-radio-card fresh">
                    <input type="radio" name="sth-owner-choice" value="__fresh__" />
                    <div class="delwo-opt-copy">
                      <div class="delwo-opt-title">保留给原工单，本次改为新开独立被控对话</div>
                      <div class="delwo-opt-desc">互不干扰，为当前任务开启干净的新 Codex 线程</div>
                    </div>
                  </label>`
                : ""
            }
          </div>
        </div>
        <div class="delwo-foot">
          <button type="button" id="sth-modal-cancel" class="delwo-btn">取消</button>
          <button type="button" id="sth-modal-ok" class="delwo-btn primary">确认并继续</button>
        </div>
      </div>
    `;

    document.body.appendChild(backdrop);

    const finish = (decision: SharedThreadDecision) => {
      document.removeEventListener("keydown", onKey);
      backdrop.remove();
      resolve(decision);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") finish({ kind: "cancel" });
    };
    document.addEventListener("keydown", onKey);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) finish({ kind: "cancel" });
    });
    backdrop.querySelector("#sth-modal-close")?.addEventListener("click", () => finish({ kind: "cancel" }));
    backdrop.querySelector("#sth-modal-cancel")?.addEventListener("click", () => finish({ kind: "cancel" }));

    backdrop.querySelector("#sth-modal-ok")?.addEventListener("click", () => {
      const checked = backdrop.querySelector<HTMLInputElement>('input[name="sth-owner-choice"]:checked');
      const val = checked?.value || defaultValue;
      if (val === "__fresh__") {
        finish({ kind: "use-fresh" });
      } else if (val === "__new__" || (currentOrder && val === currentOrder.id)) {
        finish({ kind: "use-current", workOrderId: currentOrder?.id });
      } else {
        finish({ kind: "use-other", workOrderId: val });
      }
    });
  });
}
