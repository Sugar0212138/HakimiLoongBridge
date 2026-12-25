import type { Snapshot } from "./types.js";
import { getCodexModels, getCodexEfforts } from "./model-presets.js";
import { showHarness, webOnce, describeTask } from "./harness.js";
import { openProfile } from "./capability-profile.js";
import { longTaskLabel } from "../shared/long-task.mjs";
import { showTaskContext, type ContextDelivery } from "./task-context.js";

type Fields = {goal: string; decisions: string; next: string; revision: number};
type Card = Fields & {projectId: string; jobs: {id: string; status: string}[]};
const drafts = new Map<string, Fields>();
const storageKey = "bridge.relay.project";
type Binding = {profile?:string; url?:string};
type Target = ({mode:"new"} | {mode:"resume"; resume_session_id:string}) & {autoMention?:boolean};
type Session = {id:string; title:string; updatedAt:string};
export type WebDispatchHealth = {
  webMcp: "verified" | "offline" | "mismatch" | "unconfigured";
  tunnel: "matched" | "unconfirmed" | "conflict";
  grant: "valid" | "expired" | "revoked" | "missing";
};
function describeWebDispatch({webMcp, tunnel, grant}:WebDispatchHealth) {
  const service = {verified:"Web MCP 已核实 · 修改需本机审批", offline:"请启动 Web MCP",
    mismatch:"Web MCP 服务或地址不匹配", unconfigured:"请检查 web-mcp-launch.json 的公网地址"};
  const route = {matched:"ngrok 转发匹配", unconfirmed:"未确认 ngrok 转发", conflict:"ngrok 地址或端口不匹配"};
  const access = {valid:"本项目有有效授权", expired:"授权已过期", revoked:"授权已撤销", missing:"本项目尚无授权"};
  return [service[webMcp], route[tunnel], access[grant]].join(" · ") +
    (grant === "valid" ? "。实际派单以工单回执为准。" : "。请在 Gemini 中连接并授权 ACBridge Web。");
}
const targets = new Map<string, Target>();
const targetKey = (project:string, binding?:Binding | null) => JSON.stringify([project, binding?.profile, binding?.url]);
export const selectedCodexTarget = (project:string, binding?:Binding | null) => targets.get(targetKey(project, binding));
type Execution = {model:string;reasoning_effort:string};
const executions = new Map<string,Execution>();
export const selectedCodexExecution = (project:string) => executions.get(project);

function refreshPanels() {
  document.querySelectorAll("bridge-project-relay").forEach(panel => panel.dispatchEvent(new Event("project-change")));
}

export function chooseRelayProject(project:string) {
  localStorage.setItem(storageKey,project);
  refreshPanels();
}

export function selectedProject(snap?: Snapshot | null) {
  const ids = snap?.registeredProjects || [];
  let stored: string | null = null;
  try { stored = localStorage.getItem(storageKey); } catch { /* Embedded preview without persistence. */ }
  if (snap?.settings.activeController === "gemini") {
    if (stored === null) return snap.settings.projectRelay?.projectId || "";
    return ids.includes(stored) ? stored : "";
  }
  const id = stored || "";
  return ids.includes(id) ? id : ids.length === 1 ? ids[0] : "";
}

export function installProjectRelay(snapshot: () => Snapshot | null,
  invoke: <T>(name: string, args: Record<string, unknown>) => Promise<T>,
  resume: (id: string) => Promise<void>, error: (message: string) => void, currentChat: () => Binding | null | undefined,
  getCheck?: () => ((projectId:string) => Promise<WebDispatchHealth>) | undefined,
  deliverContext?:ContextDelivery) {
  const save = async (id: string) => {
    const notes = drafts.get(id);
    if (!notes) return;
    const card = await invoke<Card>("app_project_relay", {project_id: id, notes});
    if (drafts.get(id) === notes) drafts.delete(id);
    else if (drafts.has(id)) drafts.get(id)!.revision = card.revision;
  };
  if (!window.customElements) return save;
  customElements.define("bridge-project-relay", class extends HTMLElement {
    renderCodex(project:string) {
      const key = targetKey(project, currentChat());
      const target = targets.get(key);
      const row = document.createElement("div"); row.className = "web-codex-picker";
      const label = document.createElement("span"); label.textContent = "Codex · 只读";
      const mode = document.createElement("select"); mode.className = "select select-compact";
      mode.setAttribute("aria-label", "Codex 派单方式");
      mode.add(new Option("由 Gemini 按需派单", ""));
      mode.add(new Option("新建 Codex 对话", "new"));
      mode.add(new Option("续接已有 Codex 对话", "resume"));
      mode.value = target?.mode || "";
      mode.onchange = () => {
        // Start with the same plain editor as ordinary project messages. A user
        // can still explicitly select the app or type its @ mention.
        const autoMention = target?.autoMention === true;
        if (mode.value === "resume") targets.set(key, {mode:"resume", resume_session_id:"", autoMention});
        else if (mode.value === "new") targets.set(key, {mode:"new",autoMention});
        else targets.delete(key);
        refreshPanels();
      };
      row.append(label, mode);
      if (target) {
        const mention = document.createElement("label");
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = target.autoMention === true;
        mention.title = "取消后仍要求 Gemini 调用 ACBridge Web，保留所选 Codex 对话。手动输入的 @ 提及仍会保留。";
        box.onchange = () => {
          targets.set(key, {...target, autoMention:box.checked});
          refreshPanels();
        };
        mention.append(box," 自动提及 @ACBridge Web");
        row.append(mention);
      }
      this.append(row);
      const snap = snapshot();
      const config = selectedCodexExecution(project);
      const model = document.createElement("select");
      const effort = document.createElement("select");
      model.className = effort.className = "select select-compact";
      model.setAttribute("aria-label","Codex 模型");
      effort.setAttribute("aria-label","Codex 推理强度");
      model.add(new Option("Codex · CLI 默认",""));
      for (const preset of getCodexModels(snap,config?.model))
        model.add(new Option("Codex · "+(preset.displayName || preset.id),preset.id));
      model.value = config?.model || "";
      const levels = getCodexEfforts(snap,model.value);
      for (const level of levels) effort.add(new Option("推理 · "+level,level));
      effort.value = config?.reasoning_effort || "high";
      model.onchange = effort.onchange = () => {
        const allowed = getCodexEfforts(snap,model.value);
        const level = allowed.includes(effort.value) ? effort.value : allowed.includes("high") ? "high" : allowed[0];
        if (model.value || level!=="high") executions.set(project,{model:model.value,reasoning_effort:level});
        else executions.delete(project);
        refreshPanels();
      };
      row.append(model,effort);
      const check = getCheck?.();
      if (check) {
        const button = document.createElement("button");
        button.className = "st-gemini-btn"; button.type = "button"; button.textContent = "检查派单连接";
        const hint = document.createElement("div"); hint.setAttribute("role", "status");
        button.onclick = async () => {
          button.disabled = true; hint.textContent = "正在检查本机服务和项目授权…";
          try { hint.textContent = describeWebDispatch(await check(project)); }
          catch (e) { hint.textContent = "检查失败，请核对项目注册和本机服务。" + String(e); }
          finally { button.disabled = false; }
        };
        row.append(button);
        this.append(hint);
      }
      if (target?.mode !== "resume") return;
      const session = document.createElement("select"); session.className = "select select-compact";
      session.setAttribute("aria-label", "当前授权项目的 Codex 对话");
      const reload = document.createElement("button");
      reload.type = "button"; reload.className = "st-gemini-btn"; reload.textContent = "刷新对话";
      row.append(session, reload);
      const load = async () => {
        reload.disabled = session.disabled = true;
        session.replaceChildren(new Option("正在核对可续接对话…", ""));
        try {
          const {codexSessions = []} = await invoke<{codexSessions:Session[]}>("app_project_relay", {project_id:project, codex_sessions:true});
          if (!row.isConnected || targets.get(key) !== target) return;
          session.replaceChildren(new Option(codexSessions.length ? "选择要续接的对话" : "无可续接对话，请检查授权或先新建", ""));
          for (const s of codexSessions) session.add(new Option(s.title + " · " + s.id, s.id));
          if (target.resume_session_id && !codexSessions.some(s => s.id === target.resume_session_id)) {
            session.options[0].text = "原对话已不可用，请刷新或重新选择";
            target.resume_session_id = "";
          }
          session.value = target.resume_session_id;
          session.disabled = !codexSessions.length;
        } catch (e) {
          session.replaceChildren(new Option("无法读取对话，请刷新", ""));
          if (row.isConnected) error(String(e));
        } finally { reload.disabled = false; }
      };
      session.onchange = () => {
        targets.set(key, {...target, resume_session_id:session.value});
        refreshPanels();
      };
      reload.onclick = () => void load();
      void load();
    }
    connectedCallback() {
      const snap = snapshot();
      const projects = snap?.registeredProjects || [];
      if (!projects.length) {
        this.replaceChildren();
        if (snap?.settings.activeController==="gemini") this.append(document.createElement("bridge-gemini-models"));
        return;
      }
      const project = selectedProject(snap);
      const pending = snap?.settings.projectRelay;
      const gemini = snap?.settings.activeController === "gemini";
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "项目接力卡" + (project ? " · " + project : " · 选择项目") +
        (project && pending?.projectId === project ? " · 待接手" : "");
      const body = document.createElement("div");
      details.append(summary, body);
      this.replaceChildren();
      const select = document.createElement("select"); select.className = "select select-compact";
      select.setAttribute("aria-label", "接力项目");
      select.add(new Option(gemini ? "普通聊天（只发原文）" : "选择项目", ""));
      for (const id of projects) select.add(new Option(id, id));
      select.value = project;
      select.onchange = () => {
        chooseRelayProject(select.value);
      };
      if (gemini) {
        this.append(select,document.createElement("bridge-gemini-models"));
        if (project) this.renderCodex(project);
      }
      if (!gemini || project) this.append(details);
      const profile=window.codexBridgeDesktop?.capabilityProfile;
      if(profile) {
        const open=document.createElement("button");
        open.type="button";open.className="st-gemini-btn harness-open";open.textContent="个人能力档案";
        open.onclick=()=>openProfile(profile,project);
        this.append(open);
      }
      if (project && getCheck?.()) {
        const manage=document.createElement("button");
        const timing=snap?.projectLongTasks?.find(p=>p.projectId===project);
        const once=gemini ? webOnce(project,currentChat()) : undefined;
        const p=once?.long_task!==undefined ? once.long_task : !gemini && timing?.nextAgy || timing?.policy;
        manage.type="button";manage.className="st-gemini-btn harness-open";
        manage.textContent="任务与授权"+(p || once?" · "+(once || (!gemini && timing?.nextAgy)?"下次 ":"")+longTaskLabel(p):"");
        manage.onclick=()=>void showHarness(project,snapshot,invoke,gemini ? currentChat():null).catch(e=>error(String(e)));
        const live=document.createElement("output");
        live.className="harness-hint";
        live.setAttribute("data-long-project",project);
        const running=snap?.longTasks?.find(j=>j.status==="running" && j.projectId===project);
        if (running) live.textContent=describeTask(running);
        this.append(manage,live);
        if (deliverContext) {
          const open=document.createElement("button");
          open.type="button";open.className="st-gemini-btn harness-open";open.textContent="任务上下文";
          open.onclick=()=>void showTaskContext(project,gemini,currentChat(),invoke,deliverContext).catch(e=>error(String(e)));
          this.append(open);
        }
      }
      const load = async () => {
        body.replaceChildren();
        if (!gemini) body.append(select);
        if (!project) return;
        const card = await invoke<Card>("app_project_relay", {project_id: project});
        if (!body.isConnected || !details.open) return;
        const draft = drafts.get(project) || card;
        for (const [field, label] of [["goal","当前目标"],["decisions","已做决定"],["next","下一步"]] as const) {
          const row = document.createElement("label"); row.textContent = label;
          const input = document.createElement("textarea"); input.rows = 2; input.className = "input";
          input.maxLength = field === "decisions" ? 2000 : 1200;
          input.value = draft[field];
          input.oninput = () => {
            const {goal, decisions, next, revision} = drafts.get(project) || card;
            drafts.set(project, {goal, decisions, next, revision, [field]: input.value});
          };
          row.append(input); body.append(row);
        }
        const jobs = document.createElement("div");
        jobs.textContent = "原任务 · " + (card.jobs.map(job => job.id + " (" + job.status + ")").join("、") || "暂无在跑任务");
        body.append(jobs);
        const button = (label: string, action: () => Promise<void>) => {
          const b = document.createElement("button"); b.type = "button"; b.className = "st-gemini-btn"; b.textContent = label;
          b.onclick = async () => { b.disabled = true; try { await action(); } catch (e) { error(String(e)); } finally { b.disabled = false; } };
          body.append(b);
        };
        button("保存接力卡", async () => { await save(project); await load(); });
        button("刷新原任务", load);
        if (pending?.projectId === project) button(snap?.settings.activeController === "agy" ? "在项目目录接手" : "在所选对话接手",
          async () => { await save(project); await resume(project); });
      };
      this.onchange = e => e.stopPropagation();
      details.ontoggle = () => { if (details.open) void load().catch(e => error(String(e))); };
    }
    constructor() {
      super();
      this.addEventListener("project-change", () => {
        const open = this.querySelector("details")?.open;
        this.connectedCallback();
        const details = this.querySelector("details");
        if (details && open) details.open = true;
      });
    }
  });
  return save;
}
