import type { OverseerThread, ScopeMode, Snapshot, WorkOrder } from "./types.js";
import { findOrdersUsingThread } from "./shared-thread.js";

export interface DeleteWorkOrderModalOptions {
  wo: WorkOrder;
  snap: Snapshot;
  scope: ScopeMode;
  activeSessionId?: string;
  selectedJobId?: string | null;
  esc: (v: unknown) => string;
  callServer: <T>(name: string, args: Record<string, unknown>) => Promise<T>;
  showToast: (msg: string, err?: boolean) => void;
  onDeleted: (next: Snapshot, opts: { deletedOverseer: boolean; deletedWorker: boolean }) => void;
}

const MODAL_ID = "delwo-modal-backdrop";

export function openDeleteWorkOrderModal(opts: DeleteWorkOrderModalOptions): void {
  const { wo, snap, esc } = opts;

  const linkedJobs = (snap.jobs || []).filter((j) => (wo.jobId && j.jobId === wo.jobId) || j.workOrderId === wo.id);
  const jobRunning = linkedJobs.some((j) => j.status === "running");
  if (jobRunning) {
    opts.showToast("该工单关联的 Codex 任务正在运行，请先停止后再删除工单", true);
    return;
  }

  const hasWorktree = linkedJobs.some((j) => Boolean(j.worktreePath));
  const workerThreadId = linkedJobs[0]?.threadId || wo.resumeLocalThreadId;
  const hasWorkerSession = linkedJobs.length > 0 || Boolean(workerThreadId);
  const sharedWorkerOrders = findOrdersUsingThread(snap, workerThreadId, wo.id);

  const linkedOverseer = wo.sessionId
    ? (snap.overseerThreads || []).find((t) => t.sessionId === wo.sessionId)
    : undefined;
  const ovRunning = linkedOverseer?.status === "running";
  const siblingOrdersCount = wo.sessionId
    ? (snap.workOrders || []).filter((o) => o.sessionId === wo.sessionId && o.id !== wo.id).length
    : 0;

  document.getElementById(MODAL_ID)?.remove();

  const backdrop = document.createElement("div");
  backdrop.id = MODAL_ID;
  backdrop.className = "delwo-backdrop";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-labelledby", "delwo-title");

  const ovDisabled = !linkedOverseer || ovRunning;
  const wkDisabled = !hasWorkerSession || hasWorktree;

  const ovDetail = linkedOverseer
    ? `<span class="mono">${esc(linkedOverseer.id)}</span> · ${esc(linkedOverseer.title)}${
        ovRunning
          ? `<span class="delwo-warn">（正在运行，本次只能保留）</span>`
          : siblingOrdersCount > 0
            ? `<span class="delwo-warn">（该主控下另有 ${siblingOrdersCount} 份工单；取消勾选将从 Bridge 移除该主控会话）</span>`
            : `<span class="delwo-note">（取消勾选将同时从 Bridge 移除此主控会话）</span>`
      }`
    : `<span class="delwo-note">此工单为独立工单，无关联的 Bridge 主控会话</span>`;

  const wkDetail = hasWorkerSession
    ? `${linkedJobs.length ? `任务 <span class="mono">${esc(linkedJobs[0].jobId.slice(0, 8))}</span>` : ""}${
        workerThreadId ? `${linkedJobs.length ? " · " : ""}Codex 线程 <span class="mono">${esc(workerThreadId.slice(0, 8))}</span>` : ""
      }${
        hasWorktree
          ? `<span class="delwo-warn">（仍有未清理的 worktree，请先清理或保持保留）</span>`
          : sharedWorkerOrders.length > 0
            ? `<span class="delwo-warn">（注意：该被控对话同时被 ${sharedWorkerOrders.map((o) => esc(o.id)).join("、")} 共用，建议保持勾选保留）</span>`
            : `<span class="delwo-note">（保留后仍可在任务/历史中查看或续接；取消勾选将移除该任务记录）</span>`
      }`
    : `<span class="delwo-note">此工单尚未派发 Codex 任务，无被控会话</span>`;

  backdrop.innerHTML = `
    <div class="delwo-dialog">
      <div class="delwo-head">
        <div>
          <div id="delwo-title" class="delwo-title">删除工单 <span class="mono">${esc(wo.id)}</span></div>
          <div class="delwo-sub truncate" title="${esc(wo.title)}">${esc(wo.title)}</div>
        </div>
        <button type="button" id="delwo-close" class="delwo-x" aria-label="关闭">✕</button>
      </div>
      <div class="delwo-body">
        <div class="delwo-hint">工单记录本身会被移除。请自选是否保留关联会话（默认全部保留）：</div>
        <label class="delwo-opt${ovDisabled ? " is-disabled" : ""}">
          <input type="checkbox" id="delwo-keep-ov" checked${ovDisabled ? " disabled" : ""} />
          <div class="delwo-opt-copy">
            <div class="delwo-opt-title">保留主控会话（Antigravity）</div>
            <div class="delwo-opt-desc">${ovDetail}</div>
          </div>
        </label>
        <label class="delwo-opt${wkDisabled ? " is-disabled" : ""}">
          <input type="checkbox" id="delwo-keep-wk" checked${wkDisabled ? " disabled" : ""} />
          <div class="delwo-opt-copy">
            <div class="delwo-opt-title">保留被控会话（Codex）</div>
            <div class="delwo-opt-desc">${wkDetail}</div>
          </div>
        </label>
        <div id="delwo-purge-wrap" class="delwo-purge-wrap hidden">
          <label class="delwo-opt is-danger">
            <input type="checkbox" id="delwo-purge-local" />
            <div class="delwo-opt-copy">
              <div class="delwo-opt-title">同时清理 / 归档底层本机 CLI 会话文件（可选）</div>
              <div id="delwo-purge-desc" class="delwo-opt-desc"></div>
            </div>
          </label>
        </div>
      </div>
      <div class="delwo-foot">
        <button type="button" id="delwo-cancel" class="delwo-btn">取消</button>
        <button type="button" id="delwo-confirm" class="delwo-btn danger">确认删除工单</button>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);

  const keepOvEl = backdrop.querySelector("#delwo-keep-ov") as HTMLInputElement;
  const keepWkEl = backdrop.querySelector("#delwo-keep-wk") as HTMLInputElement;
  const purgeWrap = backdrop.querySelector("#delwo-purge-wrap") as HTMLElement;
  const purgeEl = backdrop.querySelector("#delwo-purge-local") as HTMLInputElement;
  const purgeDesc = backdrop.querySelector("#delwo-purge-desc") as HTMLElement;
  const confirmBtn = backdrop.querySelector("#delwo-confirm") as HTMLButtonElement;

  const syncState = () => {
    const delOv = Boolean(linkedOverseer && !ovDisabled && !keepOvEl.checked);
    const delWk = Boolean(hasWorkerSession && !wkDisabled && !keepWkEl.checked);
    const canPurgeOv = delOv && Boolean(linkedOverseer?.conversationId);
    const canPurgeWk = delWk && Boolean(workerThreadId);
    const showPurge = canPurgeOv || canPurgeWk;
    purgeWrap.classList.toggle("hidden", !showPurge);
    if (!showPurge) {
      purgeEl.checked = false;
    } else {
      const actions: string[] = [];
      if (canPurgeOv) actions.push(`主控 agy conversations clean (${linkedOverseer!.conversationId!.slice(0, 8)})`);
      if (canPurgeWk) actions.push(`Codex 归档线程 (${workerThreadId!.slice(0, 8)})`);
      purgeDesc.textContent = `勾选后将额外执行：${actions.join(" + ")}。不勾选时仅移除 Bridge 内记录，本机 CLI 历史仍可找回。`;
    }
    if (delOv && delWk) confirmBtn.textContent = "删除工单 + 主控 & 被控会话";
    else if (delOv) confirmBtn.textContent = "删除工单 + 主控会话";
    else if (delWk) confirmBtn.textContent = "删除工单 + 被控会话";
    else confirmBtn.textContent = "确认删除工单";
  };

  keepOvEl.addEventListener("change", syncState);
  keepWkEl.addEventListener("change", syncState);
  syncState();

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };
  const close = () => {
    document.removeEventListener("keydown", onKey);
    backdrop.remove();
  };
  document.addEventListener("keydown", onKey);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });
  backdrop.querySelector("#delwo-close")?.addEventListener("click", close);
  backdrop.querySelector("#delwo-cancel")?.addEventListener("click", close);

  confirmBtn.addEventListener("click", async () => {
    const keepOverseer = ovDisabled ? true : keepOvEl.checked;
    const keepWorker = wkDisabled ? true : keepWkEl.checked;
    const purgeLocal = !purgeWrap.classList.contains("hidden") && purgeEl.checked;
    confirmBtn.disabled = true;
    confirmBtn.textContent = "删除中…";
    try {
      const next = await opts.callServer<Snapshot>("app_delete_work_order", {
        session_id: wo.sessionId || opts.activeSessionId,
        scope: opts.scope,
        selected_job_id: opts.selectedJobId || undefined,
        work_order_id: wo.id,
        keep_overseer_session: keepOverseer,
        keep_worker_session: keepWorker,
        ...(purgeLocal ? { purge_local_sessions: true } : {}),
      });
      close();
      opts.onDeleted(next, { deletedOverseer: !keepOverseer && Boolean(linkedOverseer), deletedWorker: !keepWorker && hasWorkerSession });
      const parts: string[] = [];
      if (!keepOverseer && linkedOverseer) parts.push(`主控 ${linkedOverseer.id}`);
      if (!keepWorker && hasWorkerSession) parts.push("被控会话");
      const tail = parts.length
        ? `（已同步删除 ${parts.join("、")}${purgeLocal ? " 并清理底层 CLI 会话" : ""}）`
        : "（已保留关联主控与被控会话）";
      opts.showToast(`已删除工单 ${wo.id}${tail}`);
    } catch (err) {
      const msg = String(err);
      if (/disallowed desktop tool|unknown tool|app_delete_work_order/i.test(msg)) {
        opts.showToast("删除工单需要重启一次 Bridge 后生效（当前后端尚未加载 app_delete_work_order）", true);
      } else {
        opts.showToast(`删除工单失败：${msg}`, true);
      }
      confirmBtn.disabled = false;
      syncState();
    }
  });
}

export interface DeleteOverseerModalOptions {
  thread: OverseerThread;
  snap: Snapshot;
  scope: ScopeMode;
  activeSessionId?: string;
  selectedJobId?: string | null;
  esc: (v: unknown) => string;
  callServer: <T>(name: string, args: Record<string, unknown>) => Promise<T>;
  showToast: (msg: string, err?: boolean) => void;
  onDeleted: (next: Snapshot, opts: { deletedOrders: number; deletedWorker: boolean }) => void;
}

export function openDeleteOverseerModal(opts: DeleteOverseerModalOptions): void {
  const { thread, snap, esc } = opts;
  if (thread.status === "running") {
    opts.showToast("请先中断正在运行的主控对话再删除", true);
    return;
  }

  const linkedOrders = (snap.workOrders || []).filter((o) => o.sessionId === thread.sessionId);
  const linkedOrderIds = new Set(linkedOrders.map((o) => o.id));
  const linkedJobRefs = new Set(linkedOrders.map((o) => o.jobId).filter(Boolean));
  const linkedJobs = (snap.jobs || []).filter(
    (j) => j.sessionId === thread.sessionId || linkedJobRefs.has(j.jobId) || (j.workOrderId && linkedOrderIds.has(j.workOrderId))
  );
  const anyJobRunning = linkedJobs.some((j) => j.status === "running");
  const hasWorktree = linkedJobs.some((j) => Boolean(j.worktreePath));
  const workerThreads = [...new Set([...linkedOrders.map((o) => o.resumeLocalThreadId), ...linkedJobs.map((j) => j.threadId)].filter(Boolean))] as string[];

  document.getElementById(MODAL_ID)?.remove();

  const backdrop = document.createElement("div");
  backdrop.id = MODAL_ID;
  backdrop.className = "delwo-backdrop";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-labelledby", "delwo-title");

  const ordersDisabled = !linkedOrders.length || anyJobRunning;
  const workerDisabled = (!linkedJobs.length && !workerThreads.length) || anyJobRunning || hasWorktree;

  const ordersDetail = linkedOrders.length
    ? `共关联 ${linkedOrders.length} 份工单：${linkedOrders
        .slice(0, 4)
        .map((o) => `<span class="mono">${esc(o.id)}</span>`)
        .join("、")}${linkedOrders.length > 4 ? " 等" : ""}${
        anyJobRunning
          ? `<span class="delwo-warn">（有 Codex 任务正在运行，本次只能保留）</span>`
          : `<span class="delwo-note">（取消勾选将同步删除这些关联工单）</span>`
      }`
    : `<span class="delwo-note">此主控对话下无关联工单</span>`;

  const workerDetail =
    linkedJobs.length || workerThreads.length
      ? `${linkedJobs.length ? `${linkedJobs.length} 条 Codex 任务记录` : ""}${
          workerThreads.length ? `${linkedJobs.length ? " · " : ""}${workerThreads.length} 个 Codex 线程` : ""
        }${
          anyJobRunning
            ? `<span class="delwo-warn">（任务运行中，本次只能保留）</span>`
            : hasWorktree
              ? `<span class="delwo-warn">（存在未清理的 worktree，请先清理或保持保留）</span>`
              : `<span class="delwo-note">（保留后仍可在任务/历史中继续查看或续接；取消勾选将移除任务记录）</span>`
        }`
      : `<span class="delwo-note">此主控对话下无关联的 Codex 被控会话</span>`;

  const canPurgeAgy = Boolean(thread.conversationId);

  backdrop.innerHTML = `
    <div class="delwo-dialog">
      <div class="delwo-head">
        <div>
          <div id="delwo-title" class="delwo-title">删除主控对话 <span class="mono">${esc(thread.id)}</span></div>
          <div class="delwo-sub truncate" title="${esc(thread.title)}">${esc(thread.title)}</div>
        </div>
        <button type="button" id="delwo-close" class="delwo-x" aria-label="关闭">✕</button>
      </div>
      <div class="delwo-body">
        <div class="delwo-hint">主控会话条目将从 Bridge 移除。请自选是否保留关联工单、被控会话及底层 CLI 会话：</div>
        <label class="delwo-opt${ordersDisabled ? " is-disabled" : ""}">
          <input type="checkbox" id="delwo-keep-orders" checked${ordersDisabled ? " disabled" : ""} />
          <div class="delwo-opt-copy">
            <div class="delwo-opt-title">保留关联工单（WO-xxx）</div>
            <div class="delwo-opt-desc">${ordersDetail}</div>
          </div>
        </label>
        <label class="delwo-opt${workerDisabled ? " is-disabled" : ""}">
          <input type="checkbox" id="delwo-keep-wk" checked${workerDisabled ? " disabled" : ""} />
          <div class="delwo-opt-copy">
            <div class="delwo-opt-title">保留被控会话（Codex）</div>
            <div class="delwo-opt-desc">${workerDetail}</div>
          </div>
        </label>
        <div id="delwo-purge-wrap" class="delwo-purge-wrap${canPurgeAgy ? "" : " hidden"}">
          <label class="delwo-opt is-danger">
            <input type="checkbox" id="delwo-purge-local" />
            <div class="delwo-opt-copy">
              <div class="delwo-opt-title">同时清理 / 归档底层本机 CLI 会话文件（默认不删，可找回）</div>
              <div id="delwo-purge-desc" class="delwo-opt-desc"></div>
            </div>
          </label>
        </div>
      </div>
      <div class="delwo-foot">
        <button type="button" id="delwo-cancel" class="delwo-btn">取消</button>
        <button type="button" id="delwo-confirm" class="delwo-btn danger">确认删除主控对话</button>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);

  const keepOrdersEl = backdrop.querySelector("#delwo-keep-orders") as HTMLInputElement;
  const keepWkEl = backdrop.querySelector("#delwo-keep-wk") as HTMLInputElement;
  const purgeWrap = backdrop.querySelector("#delwo-purge-wrap") as HTMLElement;
  const purgeEl = backdrop.querySelector("#delwo-purge-local") as HTMLInputElement;
  const purgeDesc = backdrop.querySelector("#delwo-purge-desc") as HTMLElement;
  const confirmBtn = backdrop.querySelector("#delwo-confirm") as HTMLButtonElement;

  const syncState = () => {
    const delOrders = Boolean(linkedOrders.length && !ordersDisabled && !keepOrdersEl.checked);
    const delWk = Boolean((linkedJobs.length || workerThreads.length) && !workerDisabled && !keepWkEl.checked);
    const canPurgeWk = delWk && workerThreads.length > 0;
    const showPurge = canPurgeAgy || canPurgeWk;
    purgeWrap.classList.toggle("hidden", !showPurge);
    if (!showPurge) {
      purgeEl.checked = false;
    } else {
      const actions: string[] = [];
      if (canPurgeAgy) actions.push(`主控 agy conversations clean (${thread.conversationId!.slice(0, 8)})`);
      if (canPurgeWk) actions.push(`Codex 归档 ${workerThreads.length} 个线程`);
      purgeDesc.textContent = `勾选后将额外执行：${actions.join(" + ")}。不勾选时仅移除 Bridge 内记录，本机 CLI 会话文件完整保留。`;
    }
    if (delOrders && delWk) confirmBtn.textContent = "删除主控 + 关联工单 & 被控会话";
    else if (delOrders) confirmBtn.textContent = "删除主控 + 关联工单";
    else if (delWk) confirmBtn.textContent = "删除主控 + 被控会话";
    else confirmBtn.textContent = "确认删除主控对话";
  };

  keepOrdersEl.addEventListener("change", syncState);
  keepWkEl.addEventListener("change", syncState);
  syncState();

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };
  const close = () => {
    document.removeEventListener("keydown", onKey);
    backdrop.remove();
  };
  document.addEventListener("keydown", onKey);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });
  backdrop.querySelector("#delwo-close")?.addEventListener("click", close);
  backdrop.querySelector("#delwo-cancel")?.addEventListener("click", close);

  confirmBtn.addEventListener("click", async () => {
    const keepOrders = ordersDisabled ? true : keepOrdersEl.checked;
    const keepWorker = workerDisabled ? true : keepWkEl.checked;
    const purgeLocal = !purgeWrap.classList.contains("hidden") && purgeEl.checked;
    confirmBtn.disabled = true;
    confirmBtn.textContent = "删除中…";
    try {
      let next = await opts.callServer<Snapshot>("app_overseer_delete", {
        session_id: opts.activeSessionId,
        scope: opts.scope,
        selected_job_id: opts.selectedJobId || undefined,
        thread_id: thread.id,
        keep_work_orders: keepOrders,
        keep_worker_sessions: keepWorker,
        ...(purgeLocal ? { purge_local_sessions: true } : {}),
      });
      // Seamless compatibility if running backend hasn't restarted for app_overseer_delete retention args yet
      if (!keepOrders && linkedOrders.length) {
        const remainingIds = new Set((next.workOrders || []).map((o) => o.id));
        for (const o of linkedOrders) {
          if (remainingIds.has(o.id)) {
            next = await opts.callServer<Snapshot>("app_delete_work_order", {
              session_id: o.sessionId || opts.activeSessionId,
              scope: opts.scope,
              selected_job_id: opts.selectedJobId || undefined,
              work_order_id: o.id,
              keep_overseer_session: true,
              keep_worker_session: keepWorker,
              ...(purgeLocal ? { purge_local_sessions: true } : {}),
            });
          }
        }
      }
      if (!keepWorker && linkedJobs.length) {
        const remainingJobs = new Set((next.jobs || []).map((j) => j.jobId));
        for (const j of linkedJobs) {
          if (remainingJobs.has(j.jobId) && j.status !== "running" && !j.worktreePath) {
            next = await opts.callServer<Snapshot>("app_delete_job", {
              session_id: j.sessionId || opts.activeSessionId,
              scope: opts.scope,
              job_id: j.jobId,
            });
          }
        }
      }
      close();
      opts.onDeleted(next, {
        deletedOrders: !keepOrders ? linkedOrders.length : 0,
        deletedWorker: !keepWorker && linkedJobs.length > 0,
      });
      const parts: string[] = [];
      if (!keepOrders && linkedOrders.length) parts.push(`${linkedOrders.length} 份关联工单`);
      if (!keepWorker && linkedJobs.length) parts.push("被控会话");
      const tail = parts.length
        ? `（已同步删除 ${parts.join("、")}${purgeLocal ? " 并清理底层 CLI 会话" : ""}）`
        : purgeLocal
          ? "（已同步清理底层本机 agy 会话）"
          : "（已保留关联工单、被控会话及本机 CLI 会话）";
      opts.showToast(`已删除主控对话 ${thread.id}${tail}`);
    } catch (err) {
      opts.showToast(`删除主控对话失败：${String(err)}`, true);
      confirmBtn.disabled = false;
      syncState();
    }
  });
}
