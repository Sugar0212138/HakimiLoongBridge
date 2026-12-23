import path from "node:path";
import { randomUUID } from "node:crypto";
import { atomicJSON, readJSON, withLock } from "./storage.mjs";
import { assertValidProjectId, ProjectRegistry } from "./project-registry.mjs";

const running = new Set(["queued", "running", "awaiting_approval"]);

export class ProjectRelay {
  constructor(store, projects = new ProjectRegistry(store.dir)) {
    this.store = store;
    this.projects = projects;
  }

  async read(projectId, target, tracked = []) {
    const project = await this.projects.get(projectId);
    if (!project) throw Error("请先选择已注册的项目");
    const [notes, service, legacy] = await Promise.all([
      readJSON(this.file(project.id,project.registrationId), {revision: 0, goal: "", decisions: "", next: ""}),
      readJSON(path.join(this.store.dir, "service-jobs.json"), {jobs: []}),
      this.store.jobs(),
    ]);
    const jobs = new Map();
    const matches = new Map();
    for (const job of [...(Array.isArray(service) ? service : service.jobs), ...legacy]) {
      if (jobs.has(job.jobId)) continue;
      if (target === "gemini" && !project.allowCrossEntryRead && job.source !== "gemini-web") continue;
      if (job.registrationId && job.registrationId!==project.registrationId) continue;
      if (job.projectId && job.projectId!==project.id) continue;
      if (!running.has(job.status) && !tracked.includes(job.jobId)) continue;
      let id = job.projectId;
      if (job.cwd) {
        if (!matches.has(job.cwd)) matches.set(job.cwd, (await this.projects.findByCwd(job.cwd))?.id);
        id = matches.get(job.cwd);
      }
      if (id !== project.id) continue;
      jobs.set(job.jobId, {id: job.jobId, status: job.status, goal: job.goal || job.title || ""});
    }
    return {projectId, registrationId:project.registrationId, revision: notes.revision, goal: notes.goal || [...jobs.values()][0]?.goal.slice(0, 1200) || "",
      decisions: notes.decisions, next: notes.next || (jobs.size ? "按原 job_id 查询状态，完成后核对结果" : ""), jobs: [...jobs.values()].map(({id, status}) => ({id, status}))};
  }

  file(id,registrationId) {
    if (registrationId) return path.join(this.store.dir,"project-relays","registrations",registrationId+".json");
    return path.join(this.store.dir,"project-relays",assertValidProjectId(id)+".json");
  }

  static queryFile(dir, id) {
    return path.join(dir, "project-relays", "web-queries", assertValidProjectId(id) + ".json");
  }

  async markQuery(id, request, active, scoped = false) {
    const file = ProjectRelay.queryFile(this.store.dir, id);
    await withLock(file, async () => {
      const record = await readJSON(file, {requests: [], active: null});
      if (scoped) {
        if (active && !record.requests.includes(request)) record.requests.push(request);
        const pending = new Set(record.scoped || []);
        if (active) pending.add(request);
        else pending.delete(request);
        record.scoped = [...pending];
      } else if (active) {
        if (!record.requests.includes(request)) record.requests.push(request);
        record.active = request;
      } else if (record.active === request) record.active = null;
      else return;
      await atomicJSON(file, record);
    });
  }

  static async allowNewWebJob(dir, projectId, requestId, dispatchKey) {
    const guard = await readJSON(ProjectRelay.queryFile(dir, projectId), null);
    if (!guard) return;
    if (!guard.active && !guard.requests.includes(requestId)) {
      if (!guard.scoped?.length) return;
      // Only a different, locally reserved turn may dispatch in parallel.
      const data=await readJSON(path.join(dir,"service-jobs.json"),null);
      const target=data?.webTargets?.[requestId];
      if (target?.chatKey && target.projectId===projectId && target.requestId===requestId &&
          dispatchKey && target.dispatchKey===dispatchKey) return;
    }
    throw Error("项目接手轮正在核对原任务，请使用原 job_id 查询状态或结果");
  }

  deliver(id, send) {
    return withLock(this.file(assertValidProjectId(id)) + ".delivery", send);
  }

  async save(id, notes) {
    const project=await this.projects.get(id);
    if (!project) throw Error("未注册的项目");
    const file = this.file(id,project.registrationId);
    await withLock(file, async () => {
      if (project.registrationId!==(await this.projects.get(id))?.registrationId) throw Error("项目已重新登记，请刷新接力卡");
      const current = await readJSON(file, {revision: 0});
      if (current.revision !== notes.revision) throw Error("接力卡已更新，请重新读取后再保存");
      await atomicJSON(file, {revision: current.revision + 1, goal: notes.goal, decisions: notes.decisions, next: notes.next});
    });
  }

  async capture(id, controller, previous) {
    const project=await this.projects.get(id);
    const tracked = previous?.projectId === id && previous.registrationId===project?.registrationId ? previous.jobIds : [];
    const card = await this.read(id, controller, tracked);
    if (!card.jobs.length && !card.goal && !card.decisions && !card.next) return null;
    return {ticket:randomUUID(),projectId:id,registrationId:card.registrationId,controller,jobIds:card.jobs.map(j=>j.id),goal:card.goal};
  }

  async prepare(settings, projectId, controller) {
    const pending = settings.projectRelay;
    if (!pending || settings.activeController !== controller || pending.controller !== controller || pending.projectId !== projectId) return null;
    const card = await this.read(projectId, controller, pending.jobIds);
    if (pending.registrationId!==card.registrationId) throw Error("项目已重新登记，请核对原接力卡");
    // A missing job may have been pruned. Preserve the ID so a lookup failure cannot turn into a new dispatch.
    const canCarryMissing = controller === "agy" || (await this.projects.get(projectId))?.allowCrossEntryRead;
    if (canCarryMissing) for (const id of pending.jobIds) {
      if (!card.jobs.some(j => j.id === id)) card.jobs.push({id, status: "需核对"});
    }
    const lookup = controller === "agy" ? "codex_status（按 job_id 查询，省略新会话的 session_id）" : "get_task_status";
    const lines = [`项目接力卡 · ${projectId}`, `当前目标：${card.goal || (canCarryMissing && pending.goal) || "待补充"}`,
      `已做决定：${card.decisions || "尚未记录"}`, `原任务：${card.jobs.map(j => j.id + " (" + j.status + ")").join("、") || "无"}`,
      `下一步：${card.next || "核对原任务并汇报进度"}`];
    if (card.jobs.length) lines.push(`先用 ${lookup} 按以上 job_id 查询，已完成时读取原结果。找不到或无权读取时报告原因，勿重复派单。`);
    return {ticket: pending.ticket, text: lines.join("\n"), hasJobs: card.jobs.length > 0};
  }

  consume(ticket) {
    return this.store.updateSettings({projectRelay: null}, current => current.projectRelay?.ticket === ticket);
  }
}
