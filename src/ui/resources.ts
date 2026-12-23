import { resourceModes, policy } from "../shared/runtime-policy.mjs";
import { taskRows,showHarness } from "./harness.js";
import type { Snapshot } from "./types.js";

type Mode = "eco"|"balanced"|"fast";
type Stats = {
  mode:Mode; rows:Array<{role:string;pid:number;bytes:number}>;desktopBytes:number;
  codex:string;codexPid?:number;cached:number;cleared:number;
  tabs:{managed:number;sleeping:number;released:number}|null;
};
export type ResourceApi = {
  resources:(release:boolean)=>Promise<Stats>;
  setResourceMode:(mode:Mode)=>Promise<unknown>;
};

const size = (bytes:number)=>(bytes / 1048576).toFixed(1)+" MiB";

export function showResources(api:ResourceApi, onRelease:()=>void,snapshot?:()=>Snapshot|null,invoke?:Parameters<typeof showHarness>[2]) {
  if (document.getElementById("bridge-resources")) return;
  const dialog=document.createElement("dialog");
  dialog.id="bridge-resources";
  dialog.className="delwo-dialog";
  dialog.setAttribute("aria-labelledby","resource-title");
  dialog.innerHTML=`
    <div class="delwo-head">
      <div><div class="delwo-title" id="resource-title">资源与性能</div>
      <div class="delwo-sub" data-measured>正在读取本机进程…</div></div>
      <button class="delwo-x" aria-label="关闭" autofocus>✕</button>
    </div>
    <div class="delwo-body">
      <label class="resource-line">运行模式<select class="select select-compact" disabled></select></label>
      <div class="delwo-hint" data-mode></div>
      <div class="resource-total">桌面端工作集合计<strong></strong></div>
      <div data-stats></div>
      <div class="harness" data-projects></div>
      <div class="harness" data-long-tasks></div>
      <div class="delwo-hint">合计包括 Electron 和后台 Worker，共享页可能重复计入。任务服务和 Codex 进程在可测时单列，不包含 Chrome。</div>
      <div class="delwo-hint">手动释放会清空历史详情缓存，回收空闲的 Codex 服务并尝试休眠 Bridge 创建的后台聊天页。当前对话、草稿和执行中的任务会保留。</div>
      <div data-status role="status"></div>
    </div>
    <div class="delwo-foot">
      <button class="delwo-btn" data-refresh>刷新用量</button>
      <button class="delwo-btn" data-release>释放空闲资源</button>
    </div>`;
  const el=(selector:string)=>dialog.querySelector<HTMLElement>(selector)!;
  const select=dialog.querySelector("select")!;
  for (const [id,p] of Object.entries(resourceModes)) select.add(new Option(p.label,id));
  const status=el("[data-status]"),rows=el("[data-stats]");
  function add(name:string, value:string) {
    const row=document.createElement("div");
    row.className="resource-line";
    const detail=document.createElement("span");
    detail.textContent=value;
    row.append(name,detail);
    rows.append(row);
  }
  async function refresh(release=false,change?:Mode) {
    const controls=dialog.querySelectorAll<HTMLButtonElement|HTMLSelectElement>(".delwo-foot button, select");
    controls.forEach(c=>{c.disabled=true;});
    status.textContent=release ? "正在核对空闲资源…" : "正在更新…";
    try {
      if (change) await api.setResourceMode(change);
      const stats=await api.resources(release);
      if (release) onRelease();
      if (!dialog.isConnected) return;
      const p=policy(stats.mode);
      select.value=stats.mode;
      el("[data-mode]").textContent="前台空闲每 "+p.foreground/1000+" 秒刷新，"+
        (p.idleMs ? "闲置 "+p.idleMs/60000+" 分钟后尝试回收。" : "保留后台服务和网页。");
      el("[data-measured]").textContent="采样于 "+new Date().toLocaleTimeString();
      el("strong").textContent=size(stats.desktopBytes);
      rows.replaceChildren();
      taskRows(el("[data-long-tasks]"),snapshot?.()?.longTasks || [],invoke);
      const projects=el("[data-projects]");
      projects.replaceChildren();
      if (snapshot && invoke) for (const project of snapshot()?.registeredProjects || []) {
        const b=document.createElement("button");b.type="button";b.className="delwo-btn";
        b.textContent="项目任务 · "+project;
        b.onclick=()=>void showHarness(project,snapshot,invoke).catch(e=>{status.textContent=String(e);});
        projects.append(b);
      }
      for(const r of stats.rows) add(r.role+" · "+r.pid,size(r.bytes));
      add("本地历史详情缓存",stats.cached+" / "+p.history);
      add("Codex app-server",stats.codex==="released" ? "已释放" : stats.codex==="busy" ? "使用中" :
        stats.codexPid ? "已启动 · "+stats.codexPid : "未启动");
      add("Gemini 托管对话页",stats.tabs ? stats.tabs.managed+" 个，已休眠 "+stats.tabs.sleeping+" 个" : "未连接或需重载 4.2.18");
      status.textContent=release ? "已清空 "+stats.cleared+" 条缓存。"+(stats.tabs ?
        "本次休眠 "+stats.tabs.released+" 个网页。" : "未取得网页回执。") : change ? "运行模式已保存" : "";
    } catch(e) {
      status.textContent=String(e);
    } finally { controls.forEach(c=>{c.disabled=false;}); }
  }
  select.onchange=()=>void refresh(false,select.value as Mode);
  el("[data-release]").onclick=()=>void refresh(true);
  el("[data-refresh]").onclick=()=>void refresh();
  el(".delwo-x").onclick=()=>dialog.close();
  dialog.onclose=()=>dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  void refresh();
}
