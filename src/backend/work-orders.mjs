import path from "node:path";
import { LIMITS, TokenUsageSchema, WorkOrderSchema, WORK_ORDER_STATUS_ENUM } from "../shared/schemas.mjs";
import { atomicJSON, now, readJSON, withLock } from "./storage.mjs";

function usageDiffers(prev, next) {
  if (!next) return false;
  if (!prev) return true;
  return (
    prev.totalTokens !== next.totalTokens ||
    prev.inputTokens !== next.inputTokens ||
    prev.cachedInputTokens !== next.cachedInputTokens ||
    prev.cacheWriteInputTokens !== next.cacheWriteInputTokens ||
    prev.outputTokens !== next.outputTokens ||
    prev.reasoningOutputTokens !== next.reasoningOutputTokens ||
    prev.lastTotalTokens !== next.lastTotalTokens ||
    prev.contextWindow !== next.contextWindow ||
    prev.model !== next.model ||
    prev.source !== next.source ||
    prev.updatedAt !== next.updatedAt
  );
}

const MAX_WORK_ORDERS = 120;

// Executing the last turn and closing the corresponding review are separate
// events. Keep the underlying job while approval, review or rework is pending.
export async function removableHistory(jobs,workOrders,{includeChanges=true}={}) {
  const done=jobs.filter(job=>job.status!=="running" && !job.worktreePath);
  const ids=new Set(done.filter(job=>!job.changeRequest).map(job=>job.jobId));
  if (!includeChanges || !done.some(job=>job.changeRequest) || !workOrders?.list) return ids;
  let orders;
  try { orders=await workOrders.list({scope:"all"}); }
  catch { return ids; }
  const byId=new Map(orders.map(order=>[order.id,order]));
  for (const job of done) {
    if (!job.changeRequest) continue;
    const order=byId.get(job.workOrderId);
    if (!order || (["approved","cancelled"].includes(order.status) &&
        order.changeRequest?.key===job.changeRequest.key && order.jobId===job.jobId)) ids.add(job.jobId);
  }
  return ids;
}

const LEGAL_TRANSITIONS = Object.freeze({
  draft: new Set(["draft", "cancelled"]),
  dispatched: new Set(["dispatched", "reviewing", "rework", "approved", "cancelled"]),
  reviewing: new Set(["reviewing", "rework", "approved", "cancelled"]),
  rework: new Set(["rework", "reviewing", "approved", "cancelled"]),
  approved: new Set(["approved", "rework"]),
  cancelled: new Set(["cancelled"]),
});

function cleanList(items) {
  if (!Array.isArray(items)) return [];
  return items.map((s) => String(s ?? "").trim()).filter(Boolean).slice(0, 50);
}

export function composeDispatchedPrompt(wo) {
  const base = (wo.prompt || "").trim();
  const sections = [];
  if (wo.goal && wo.goal.trim()) sections.push(`- Goal: ${wo.goal.trim()}`);
  if (wo.scopeFiles.length) sections.push(`- Allowed Scope: ${wo.scopeFiles.join(", ")}`);
  if (wo.constraints.length) sections.push(`- Constraints:\n${wo.constraints.map((c) => `  - ${c}`).join("\n")}`);
  if (wo.verification.length) sections.push(`- Verification:\n${wo.verification.map((v) => `  - ${v}`).join("\n")}`);

  if (!sections.length) {
    return (base || `Work Order ${wo.id}: ${wo.title}`).slice(0, LIMITS.maxStoredPromptChars);
  }
  const specBlock = `## Approved Work Order (${wo.id})\n${sections.join("\n")}`;
  if (wo.changeRequest || wo.taskOrigin) {
    const full=[base,specBlock].filter(Boolean).join("\n\n");
    if (full.length>LIMITS.maxStoredPromptChars) throw Error("申请过长，不能截断已批准的范围或验收条件，请拆分任务");
    return full;
  }
  if (!base) return specBlock.slice(0, LIMITS.maxStoredPromptChars);
  if (base.includes(`## Approved Work Order (${wo.id})`)) return base.slice(0, LIMITS.maxStoredPromptChars);
  return `${base}\n\n${specBlock}`.slice(0, LIMITS.maxStoredPromptChars);
}

export function formatWorkOrdersMarkdown(orders, jobsById = new Map()) {
  const header = [
    `# Codex Bridge Work Orders (${orders.length})`,
    `Exported: ${now()}`,
    "",
  ];
  const sections = orders.map((wo) => {
    const job = wo.jobId ? jobsById.get(wo.jobId) : undefined;
    const out = [
      `## ${wo.id} · ${wo.title}`,
      `- **Status**: \`${wo.status}\``,
      `- **Working Dir**: \`${wo.cwd}\``,
      `- **Policy**: sandbox=\`${wo.sandbox}\`, worktree=\`${wo.worktree}\`, engine=\`${wo.engine}\`, critique=\`${wo.requireCritique}\``,
      `- **Created**: ${wo.createdAt}${wo.dispatchedAt ? ` · **Dispatched**: ${wo.dispatchedAt}` : ""}${wo.closedAt ? ` · **Closed**: ${wo.closedAt}` : ""}`,
    ];
    if (wo.jobId) out.push(`- **Linked Job**: \`${wo.jobId}\`${job ? ` (\`${job.status}\`, driver=\`${job.driver}\`, whip=\`${job.whipCount}\`)` : ""}`);
    const usage = (job?.status === "running" ? job.tokenUsage : undefined) || wo.tokenUsage || job?.tokenUsage;
    if (usage) {
      const { totalTokens = 0, inputTokens = 0, cachedInputTokens = 0, outputTokens = 0, reasoningOutputTokens = 0 } = usage;
      out.push(`- **Token Usage**: total=${totalTokens} (input=${inputTokens}, cached=${cachedInputTokens}, output=${outputTokens}, reasoning=${reasoningOutputTokens})`);
    }
    if (wo.goal) out.push("", "### Goal", wo.goal);
    if (wo.scopeFiles.length) out.push("", "### Allowed Scope", ...wo.scopeFiles.map((s) => `- \`${s}\``));
    if (wo.constraints.length) out.push("", "### Constraints", ...wo.constraints.map((c) => `- ${c}`));
    if (wo.verification.length) out.push("", "### Verification", ...wo.verification.map((v) => `- \`${v}\``));
    out.push("", "### Task Brief", "```text", wo.prompt, "```");
    if (job?.critiqueExcerpt) {
      out.push("", "### Codex Plan Critique & Risks", job.critiqueExcerpt);
    }
    if (job?.diffStat) {
      out.push("", "### Git Diff Stat", "```text", job.diffStat, "```");
    }
    if (wo.decisionNote) {
      out.push("", "### Overseer Decision Note", wo.decisionNote);
    }
    return out.join("\n");
  });
  return [...header, ...sections].join("\n\n---\n\n") + "\n";
}

function matchesSession(order, sessionId) {
  if (sessionId === undefined) return true;
  return order.sessionId === sessionId;
}

export class WorkOrderStore {
  constructor(dir) {
    this.dir = path.resolve(dir);
    this.file = path.join(this.dir, "work-orders.json");
  }

  async readState() {
    const raw = await readJSON(this.file, { nextSeq: 1, orders: [], threadOwners: {} });
    const rawOwners = raw?.threadOwners && typeof raw.threadOwners === "object" && !Array.isArray(raw.threadOwners)
      ? raw.threadOwners
      : {};
    const threadOwners = {};
    for (const [tid, woId] of Object.entries(rawOwners)) {
      if (typeof tid === "string" && tid.trim() && typeof woId === "string" && woId.trim()) {
        threadOwners[tid.trim()] = woId.trim();
      }
    }
    return {
      nextSeq: Number.isSafeInteger(raw?.nextSeq) && raw.nextSeq >= 1 ? raw.nextSeq : 1,
      orders: Array.isArray(raw?.orders) ? raw.orders : [],
      proposals: raw?.proposals ?? {},
      threadOwners,
    };
  }

  async getThreadOwners() {
    const state = await this.readState();
    const activeIds = new Set(state.orders.filter((o) => o.status !== "cancelled").map((o) => o.id));
    const cleaned = {};
    for (const [tid, woId] of Object.entries(state.threadOwners)) {
      if (activeIds.has(woId)) cleaned[tid] = woId;
    }
    return cleaned;
  }

  async setThreadOwner(threadId, workOrderId) {
    const tid = String(threadId || "").trim();
    const woId = String(workOrderId || "").trim();
    if (!tid || !woId) throw new Error("Missing threadId or workOrderId");
    return withLock(this.file, async () => {
      const state = await this.readState();
      const target = state.orders.find((o) => o.id === woId);
      if (!target) throw new Error(`Work order not found: ${woId}`);
      if (target.status === "cancelled") throw new Error(`已取消工单 ${woId} 不能占用被控对话`);
      state.threadOwners[tid] = woId;
      await atomicJSON(this.file, state);
      return { ...state.threadOwners };
    });
  }

  async clearThreadOwner(threadId, onlyIfWorkOrderId) {
    const tid = String(threadId || "").trim();
    if (!tid) return {};
    return withLock(this.file, async () => {
      const state = await this.readState();
      if (!onlyIfWorkOrderId || state.threadOwners[tid] === onlyIfWorkOrderId) {
        delete state.threadOwners[tid];
        await atomicJSON(this.file, state);
      }
      return { ...state.threadOwners };
    });
  }

  async list({ sessionId, scope = "all", status } = {}) {
    if (scope === "session" && !sessionId) return [];
    const { orders } = await this.readState();
    return orders
      .filter((o) => (scope === "all" ? true : o.sessionId === sessionId))
      .filter((o) => (!status ? true : o.status === status))
      .map((o) => WorkOrderSchema.parse(o));
  }

  async get(id, sessionId) {
    const { orders } = await this.readState();
    const hit = orders.find((o) => o.id === id && matchesSession(o, sessionId));
    if (!hit) throw new Error(`Work order not found: ${id}`);
    return WorkOrderSchema.parse(hit);
  }

  async create(input) {
    return withLock(this.file, async () => {
      const state = await this.readState();
      const proposal = input.changeRequest;
      if (input.taskOrigin) {
        const prior=state.orders.find(o=>o.taskOrigin===input.taskOrigin && !["approved","cancelled"].includes(o.status));
        if (prior) throw Error("该任务已有未结束的工单 "+prior.id+"，请到工单中核对，未重复创建。");
      }
      if (proposal && Object.hasOwn(state.proposals,proposal.key)) {
        const prior = state.proposals[proposal.key];
        if (prior.fingerprint !== proposal.fingerprint) throw Error("同一申请标识已绑定不同内容");
        const order = state.orders.find(o=>o.id===prior.id);
        if (!order) throw Error("原申请已移除，不能重新执行");
        return WorkOrderSchema.parse(order);
      }
      const seq = state.nextSeq;
      state.nextSeq = seq + 1;
      const id = `WO-${String(seq).padStart(3, "0")}`;
      const stamp = now();
      const order = WorkOrderSchema.parse({
        ...(input.taskOrigin && {taskOrigin:input.taskOrigin,taskProject:input.taskProject}),
        id,
        ...(proposal && {changeRequest:proposal}),
        sessionId: input.sessionId,
        jobId: input.jobId,
        title: String(input.title || input.goal || input.prompt || id).split(/\r?\n/)[0].slice(0, 100),
        goal: String(input.goal || input.title || input.prompt || "").slice(0, 4000),
        scopeFiles: cleanList(input.scopeFiles),
        constraints: cleanList(input.constraints),
        verification: cleanList(input.verification),
        prompt: String(input.prompt || "").slice(0, LIMITS.maxStoredPromptChars),
        cwd: path.resolve(input.cwd || process.cwd()),
        agentName: input.agentName || "codex",
        sandbox: input.sandbox || "read-only",
        worktree: Boolean(input.worktree),
        engine: input.engine || "auto",
        model: input.model || undefined,
        reasoningEffort: input.reasoningEffort || undefined,
        requireCritique: input.requireCritique ?? true,
        enableBoard: input.enableBoard ?? true,
        resumeLocalThreadId: input.resumeLocalThreadId || undefined,
        developerInstructions: input.developerInstructions || undefined,
        status: input.status || "draft",
        decisionNote: input.decisionNote || undefined,
        createdAt: stamp,
        updatedAt: stamp,
        dispatchedAt: input.status === "dispatched" ? stamp : undefined,
      });
      state.orders.unshift(order);
      if (proposal) state.proposals[proposal.key] = {id,fingerprint:proposal.fingerprint};
      for (let i = state.orders.length - 1; i >= MAX_WORK_ORDERS; i--) {
        if (["approved", "cancelled"].includes(state.orders[i].status)) {
          state.orders.splice(i, 1);
        }
      }
      await atomicJSON(this.file, state);
      return order;
    });
  }

  /**
   * Atomically claim a draft Work Order (draft -> dispatched) under file lock
   * so concurrent approvals cannot double-dispatch or revive a cancelled draft.
   */
  async claimDraft(id, edits = {}, { sessionId, approvedFingerprint, validateTask } = {}) {
    return withLock(this.file, async () => {
      const state = await this.readState();
      const idx = state.orders.findIndex((o) => o.id === id && matchesSession(o, sessionId));
      if (idx < 0) throw new Error(`Work order not found for session: ${id}`);
      const current = state.orders[idx];
      if (current.changeRequest && (approvedFingerprint !== current.changeRequest.fingerprint || Object.keys(edits).length)) {
        throw Error("请在本机核对并批准原始修改申请，内容变化需重新申请");
      }
      if (current.status !== "draft") {
        throw new Error(`Work order ${id} cannot be approved because its status is '${current.status}'`);
      }
      if (current.taskOrigin) {
        if (!validateTask) throw Error("请在本机核对任务和项目登记后批准");
        await validateTask(current,edits);
      }
      const parent=current.changeRequest?.parentJobId;
      if (parent) {
        if (Object.values(state.proposals).some(p=>p.id!==id && p.claimedParent===parent))
          throw Error("这个父任务已派发返工，请先读取新一轮证据");
        // Retained even when old orders are pruned or removed.
        state.proposals[current.changeRequest.key].claimedParent=parent;
      }
      const stamp = now();
      const merged = {
        ...current,
        updatedAt: stamp,
        dispatchedAt: stamp,
        status: "dispatched",
      };
      const editable = [
        "title", "goal", "prompt", "cwd", "agentName", "sandbox", "worktree",
        "engine", "model", "reasoningEffort", "requireCritique", "enableBoard",
        "resumeLocalThreadId", "developerInstructions",
      ];
      for (const k of editable) {
        if (edits[k] !== undefined) merged[k] = edits[k];
      }
      if (merged.resumeLocalThreadId === "") delete merged.resumeLocalThreadId;
      if (edits.scopeFiles !== undefined) merged.scopeFiles = cleanList(edits.scopeFiles);
      if (edits.constraints !== undefined) merged.constraints = cleanList(edits.constraints);
      if (edits.verification !== undefined) merged.verification = cleanList(edits.verification);
      if (!merged.prompt || !merged.prompt.trim()) merged.prompt = composeDispatchedPrompt(merged);

      const parsed = WorkOrderSchema.parse(merged);
      state.orders[idx] = parsed;
      await atomicJSON(this.file, state);
      return parsed;
    });
  }

  /**
   * Revert a claimed order back to a retryable state ONLY when no linked job was created.
   */
  async revertUnlinkedDispatch(id, targetStatus, note) {
    return withLock(this.file, async () => {
      const state = await this.readState();
      const idx = state.orders.findIndex((o) => o.id === id);
      if (idx < 0) return null;
      const cur = state.orders[idx];
      if (cur.jobId || cur.status !== "dispatched") return cur;
      if (cur.changeRequest?.parentJobId) delete state.proposals[cur.changeRequest.key].claimedParent;
      const next = {
        ...cur,
        status: targetStatus,
        decisionNote: note ? String(note).slice(0, 4000) : cur.decisionNote,
        updatedAt: now(),
      };
      if (targetStatus === "draft") delete next.dispatchedAt;
      if (targetStatus === "cancelled") next.closedAt = next.updatedAt;
      const parsed = WorkOrderSchema.parse(next);
      state.orders[idx] = parsed;
      await atomicJSON(this.file, state);
      return parsed;
    });
  }

  async update(id, changes, { sessionId, verifiedChange, withdrawOrigin } = {}) {
    return withLock(this.file, async () => {
      const state = await this.readState();
      const idx = state.orders.findIndex((o) => o.id === id && matchesSession(o, sessionId));
      if (idx < 0) throw new Error(`Work order not found for session: ${id}`);
      const current = state.orders[idx];

      if (withdrawOrigin && (current.taskOrigin!==withdrawOrigin || current.status!=="draft" || current.jobId))
        throw Error("原草稿已变化或已派发，请刷新并核对执行状态");
      if (current.taskOrigin && changes.cwd!==undefined && changes.cwd!==current.cwd)
        throw Error("任务工单不能更换项目目录，请撤回后重建");
      if (current.taskOrigin && ["dispatched","rework"].includes(current.status) && changes.status==="cancelled")
        throw Error("请先中止并核对本轮执行，不能直接撤回已派发的工单");
      if (current.changeRequest) {
        // Recheck under the same lock as claiming, even for a stale draft dialog.
        if (current.status==="dispatched" && changes.status==="cancelled") throw Error("请先核对并中止运行中的任务");
        if (Object.keys(changes).some(k => !["status","decisionNote"].includes(k) && changes[k] !== undefined)) {
          throw Error("修改申请不可直接编辑，请重新申请");
        }
        if (!verifiedChange || !["approved","cancelled"].includes(changes.status)) {
          throw Error("修改申请需在本机核对本轮证据");
        }
      }
      if (changes.status !== undefined) {
        WORK_ORDER_STATUS_ENUM.parse(changes.status);
        if (current.status === "draft" && changes.status === "dispatched") {
          throw new Error("Draft work orders can only be dispatched via explicit user approval");
        }
        const allowed = LEGAL_TRANSITIONS[current.status];
        if (!allowed || !allowed.has(changes.status)) {
          throw new Error(`Illegal work order transition: ${current.status} -> ${changes.status}`);
        }
      }

      const next = { ...current, updatedAt: now() };
      const editableDraftFields = [
        "title", "goal", "prompt", "cwd", "agentName", "sandbox", "worktree",
        "engine", "model", "reasoningEffort", "requireCritique", "enableBoard",
        "resumeLocalThreadId", "developerInstructions",
      ];
      if (current.status === "draft") {
        for (const k of editableDraftFields) {
          if (changes[k] !== undefined) next[k] = changes[k];
        }
        if (next.resumeLocalThreadId === "") delete next.resumeLocalThreadId;
        if (changes.scopeFiles !== undefined) next.scopeFiles = cleanList(changes.scopeFiles);
        if (changes.constraints !== undefined) next.constraints = cleanList(changes.constraints);
        if (changes.verification !== undefined) next.verification = cleanList(changes.verification);
      }
      if (changes.jobId !== undefined) next.jobId = changes.jobId;
      if (changes.decisionNote !== undefined) next.decisionNote = String(changes.decisionNote).slice(0, 4000);
      if (changes.status !== undefined) {
        next.status = changes.status;
        if (["approved", "cancelled"].includes(changes.status)) next.closedAt = next.updatedAt;
        if (changes.status === "cancelled") {
          for (const [tid, woId] of Object.entries(state.threadOwners)) {
            if (woId === id) delete state.threadOwners[tid];
          }
        }
      }

      const parsed = WorkOrderSchema.parse(next);
      state.orders[idx] = parsed;
      await atomicJSON(this.file, state);
      return parsed;
    });
  }

  async delete(id, { sessionId } = {}) {
    return withLock(this.file, async () => {
      const state = await this.readState();
      const idx = state.orders.findIndex((o) => o.id === id && matchesSession(o, sessionId));
      if (idx < 0) throw new Error(`Work order not found for session: ${id}`);
      const [removed] = state.orders.splice(idx, 1);
      for (const [tid, woId] of Object.entries(state.threadOwners)) {
        if (woId === id) delete state.threadOwners[tid];
      }
      await atomicJSON(this.file, state);
      return removed;
    });
  }

  async syncFromJob(job, { preserveUpdatedAt = false } = {}) {
    if (!job?.workOrderId && !job?.jobId) return null;
    return withLock(this.file, async () => {
      const state = await this.readState();
      const idx = job.workOrderId
        ? state.orders.findIndex((o) => o.id === job.workOrderId)
        : state.orders.findIndex((o) => o.jobId === job.jobId);
      if (idx < 0) return null;
      const cur = state.orders[idx];
      if (cur.changeRequest && (job.changeRequest?.key!==cur.changeRequest.key || cur.jobId && cur.jobId!==job.jobId))
        throw Error("修改申请不能关联到另一项执行");
      let nextStatus = cur.status;
      if (job.status === "running") {
        nextStatus = job.whipCount > 0 ? "rework" : "dispatched";
      } else if (["dispatched", "rework"].includes(cur.status)) {
        nextStatus = "reviewing";
      }
      const nextUsage = job.tokenUsage ? TokenUsageSchema.parse(job.tokenUsage) : cur.tokenUsage;
      const statusOrLinkChanged = nextStatus !== cur.status || cur.jobId !== job.jobId;
      const hasUsageChange = Boolean(job.tokenUsage && usageDiffers(cur.tokenUsage, nextUsage));
      if (!statusOrLinkChanged && !hasUsageChange) return cur;
      const updated = WorkOrderSchema.parse({
        ...cur,
        jobId: job.jobId,
        status: nextStatus,
        ...(nextUsage ? { tokenUsage: nextUsage } : {}),
        updatedAt: preserveUpdatedAt && !statusOrLinkChanged ? cur.updatedAt : now(),
      });
      state.orders[idx] = updated;
      await atomicJSON(this.file, state);
      return updated;
    });
  }
}
