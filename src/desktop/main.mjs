import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, protocol, screen, shell, Tray } from "electron";
import {
  assertAllowedExternalUrl,
  assertValidDesktopToolCall,
  computeMonitorCsp,
  DESKTOP_ENTRY_URL,
  DESKTOP_HOST,
  DESKTOP_ORIGIN,
  DESKTOP_SCHEME,
  formatTrayTooltip,
  getDesktopToolTimeoutMs,
  isAuthorizedDesktopSender,
  pickTrayVariant,
  requiresDangerConfirmation,
  resolveNodeExecutable,
} from "./desktop-security.mjs";
import {
  clampBoundsToDisplays,
  clampPointToDisplays,
  collapsePillFromExpanded,
  COMPACT_EXPANDED_SIZE,
  DEFAULT_EXPANDED_SIZE,
  expandBoundsFromPill,
  MIN_EXPANDED_SIZE,
  PILL_SIZE,
  resolveDesktopDataDir,
  WindowStateStore,
} from "./window-state.mjs";
import { buildTrayIconPng } from "./tray-icon.mjs";
import { createNgrokTunnel } from "./ngrok-tunnel.mjs";
import { createWebMcpLauncher } from "./web-mcp-launcher.mjs";
import { resourceModes, summaryInterval } from "../shared/runtime-policy.mjs";
import { desktopMemory } from "./runtime-resources.mjs";
import { configurePackage } from "./packaged.mjs";
import { installChromeHost } from "./gemini-unix.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");
const monitorHtmlPath = path.join(repoRoot, "dist", "monitor.html");
const preloadPath = path.join(__dirname, "preload.cjs");
const workerScriptPath = path.join(__dirname, "backend-worker.mjs");
const packaged = app.isPackaged && ["darwin","linux"].includes(process.platform);
if (packaged) configurePackage(process.resourcesPath);
const dataOptions = {env:process.env,repoRoot:packaged ? undefined : repoRoot};
const dataDir = resolveDesktopDataDir({...dataOptions,argv:process.argv.slice(packaged ? 1 : 2)});

const ngrokTunnel = createNgrokTunnel();
const webMcpLauncher = createWebMcpLauncher({ repoRoot, dataDir });

protocol.registerSchemesAsPrivileged([
  {
    scheme: DESKTOP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
    },
  },
]);

const gotLock = app.requestSingleInstanceLock({ dataDir });
if (!gotLock) {
  app.quit();
  process.exit(0);
}

let win = null;
let tray = null;
let isQuitting = false;
let transitioning = false;
let lastSummary = null;
let lastTrayVariant = "idle";
let summaryTimer = null;
let summaryInFlight;
let lastSummaryAt = 0;
let cachedHtml = null;
let cachedCsp = null;

const stateStore = new WindowStateStore(dataDir);
let trayImages = null;

class BackendWorkerClient {
  constructor(dir) {
    this.dir = dir;
    this.child = null;
    this.readyPromise = null;
    this.serial = 0;
    this.pending = new Map();
  }

  start() {
    if (this.readyPromise) return this.readyPromise;
    const nodeBin = resolveNodeExecutable();
    this.readyPromise = new Promise((resolve, reject) => {
      const child = spawn(nodeBin, [workerScriptPath, "--data-dir", this.dir], {
        cwd: repoRoot,
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        windowsHide: true,
        env: { ...process.env, ACBRIDGE_DESKTOP_MODE:stateStore.get()?.resourceMode || "balanced" },
      });
      this.child = child;
      let ready = false;
      let stderrTail = "";
      child.stderr?.setEncoding("utf8").on("data", (chunk) => {
        stderrTail = (stderrTail + chunk).slice(-2000);
      });
      child.on("message", (msg) => {
        if (msg?.event === "turn_settled" && child===this.child && !isQuitting) {
          if (stateStore.get()?.collapsed || !win?.isVisible()) void refreshDesktopSummary(true);
          else sendToRenderer("bridge:turn-settled");
          return;
        }
        if (msg?.event === "center_alert" && child===this.child && !isQuitting) {
          if(Notification.isSupported())new Notification({title:"Bridge · 项目中心",body:"有远程状态需要核对，请查看项目中心。"}).show();
          return;
        }
        if (msg?.event === "long_task_reminder" && child === this.child) {
          if (Notification.isSupported()) new Notification({
            title:"Bridge · 长任务已超预计时长",
            body:[msg.job.projectId,msg.job.jobId,"任务仍在运行，请在 Bridge 查看进展"].filter(Boolean).join(" · "),
          }).show();
          return;
        }
        if (msg?.event === "desktop_summary") {
          if (child === this.child) publishSummary(msg.summary);
          return;
        }
        if (msg?.event === "gemini_web") {
          sendToRenderer("bridge:gemini-state", msg.state);
          return;
        }
        if (!ready && msg?.ready) {
          ready = true;
          resolve(msg);
          return;
        }
        const entry = this.pending.get(msg?.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.ok) entry.resolve(msg.result);
        else entry.reject(new Error(msg.error || "Backend worker error"));
      });
      const onExit = (err) => {
        const error = err instanceof Error ? err : new Error(`Backend worker exited (${err}) ${stderrTail.trim()}`.trim());
        if (this.child === child) {
          this.child = null;
          this.readyPromise = null;
        }
        for (const p of this.pending.values()) {
          clearTimeout(p.timer);
          p.reject(error);
        }
        this.pending.clear();
        if (!ready) reject(error);
      };
      child.once("error", onExit);
      child.once("exit", (code) => onExit(code));
    });
    return this.readyPromise;
  }

  async request(payload, timeoutMs = 45000) {
    await this.start();
    if (!this.child || !this.child.connected) {
      throw new Error("Backend worker IPC is disconnected");
    }
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Worker request timeout (${Math.round(timeoutMs / 1000)}s): ${payload.name || payload.kind}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.child.send({ id, ...payload });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  async shutdown(abortLocal = true) {
    if (!this.child || !this.child.connected) return;
    try {
      await this.request({ kind: "shutdown", abortLocal }, 8000);
    } catch {
      try {
        this.child?.kill();
      } catch {
        // ignore
      }
    }
  }
}

const worker = new BackendWorkerClient(dataDir);

function allDisplays() {
  return screen.getAllDisplays();
}

function sendToRenderer(channel, payload) {
  if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
    win.webContents.send(channel, payload);
  }
}

function broadcastWindowState() {
  const st = stateStore.get();
  if (st) sendToRenderer("bridge:window-state", st);
  updateTrayMenu();
  scheduleSummaryPoll();
}

function applyWindowGeometry(state) {
  if (!win || win.isDestroyed()) return;
  transitioning = true;
  try {
    win.setAlwaysOnTop(Boolean(state.alwaysOnTop), "floating");
    if (state.collapsed) {
      const pt = clampPointToDisplays(state.pillPosition, PILL_SIZE, allDisplays());
      win.setResizable(false);
      win.setMinimumSize(PILL_SIZE.width, PILL_SIZE.height);
      win.setMaximumSize(PILL_SIZE.width, PILL_SIZE.height);
      win.setBounds({ x: pt.x, y: pt.y, width: PILL_SIZE.width, height: PILL_SIZE.height }, false);
    } else {
      const bounds = clampBoundsToDisplays(state.expandedBounds, allDisplays());
      win.setMaximumSize(1600, 1400);
      win.setMinimumSize(MIN_EXPANDED_SIZE.width, MIN_EXPANDED_SIZE.height);
      win.setResizable(true);
      win.setBounds(bounds, false);
    }
  } finally {
    setTimeout(() => {
      transitioning = false;
    }, 120).unref();
  }
}

function setAlwaysOnTop(nextVal) {
  const updated = stateStore.update({ alwaysOnTop: Boolean(nextVal) });
  if (win && !win.isDestroyed()) {
    win.setAlwaysOnTop(updated.alwaysOnTop, "floating");
  }
  broadcastWindowState();
  return updated;
}

function setCollapsed(nextCollapsed, { focus = false } = {}) {
  const current = stateStore.get();
  if (!current) return null;
  const collapsed = Boolean(nextCollapsed);
  if (collapsed === current.collapsed) {
    if (focus) showAndFocusWindow();
    return current;
  }
  const displays = allDisplays();
  if (collapsed) {
    const pillPosition = collapsePillFromExpanded(current, displays, PILL_SIZE);
    const updated = stateStore.update({ collapsed: true, pillPosition });
    applyWindowGeometry(updated);
    broadcastWindowState();
    return updated;
  }
  const expandedBounds = expandBoundsFromPill(current, displays, PILL_SIZE);
  const updated = stateStore.update({ collapsed: false, expandedBounds });
  applyWindowGeometry(updated);
  if (focus) showAndFocusWindow();
  broadcastWindowState();
  return updated;
}

function toggleCompactWidth() {
  const current = stateStore.get();
  if (!current || !win || win.isDestroyed()) return current;
  const displays = allDisplays();
  const base = current.expandedBounds || { x: 0, y: 0, ...DEFAULT_EXPANDED_SIZE };
  const goWide = base.width < 680;
  const targetSize = goWide ? DEFAULT_EXPANDED_SIZE : COMPACT_EXPANDED_SIZE;
  // Keep right edge anchored when toggling between narrow and wide review modes.
  const targetX = base.x + base.width - targetSize.width;
  const nextBounds = clampBoundsToDisplays(
    { x: targetX, y: base.y, width: targetSize.width, height: Math.max(base.height, targetSize.height) },
    displays
  );
  const updated = stateStore.update({ collapsed: false, expandedBounds: nextBounds });
  applyWindowGeometry(updated);
  broadcastWindowState();
  return updated;
}

function showAndFocusWindow({ expand = false, tab } = {}) {
  if (!win || win.isDestroyed()) return;
  if (expand && stateStore.get()?.collapsed) {
    setCollapsed(false, { focus: false });
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  stateStore.update({ visible: true });
  broadcastWindowState();
  if (tab) sendToRenderer("bridge:navigate-tab", tab);
  if (stateStore.get()?.collapsed) void refreshDesktopSummary(true);
}

function hideToTray() {
  if (!win || win.isDestroyed()) return;
  win.hide();
  stateStore.update({ visible: false });
  broadcastWindowState();
  scheduleSummaryPoll();
}

async function setupGemini() {
  const {response}=await dialog.showMessageBox(win,{
    type:"question",title:"连接 Gemini 网页",message:"为当前用户安装或更新 Chrome 本机连接？",
    detail:"只允许 ACBridge Gemini 扩展。安装后请在 chrome://extensions 开启开发者模式，点「加载已解压的扩展程序」，选择打开的目录。",
    buttons:["安装并打开扩展目录","取消"],defaultId:1,cancelId:1,
  });
  if (response!==0) return;
  const folder=await installChromeHost({node:resolveNodeExecutable(),repoRoot});
  const error=await shell.openPath(folder);
  if(error) throw Error(error);
}

function updateTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const st = stateStore.get();
  const visible = Boolean(win && !win.isDestroyed() && win.isVisible());
  const drafts = lastSummary?.draftWorkOrders || 0;
  const menu = Menu.buildFromTemplate([
    {
      label: visible ? "隐藏到托盘" : "显示悬浮窗",
      click: () => (visible ? hideToTray() : showAndFocusWindow()),
    },
    {
      label: st?.collapsed ? "展开完整监控面板" : "折叠为迷你悬浮条",
      click: () => {
        showAndFocusWindow();
        setCollapsed(!st?.collapsed, { focus: true });
      },
    },
    {
      label: "始终置顶 (Pin)",
      type: "checkbox",
      checked: Boolean(st?.alwaysOnTop),
      click: (item) => setAlwaysOnTop(item.checked),
    },
    ...(packaged?[{label:"安装或更新 Gemini 网页连接",click:()=>void setupGemini()
      .catch(error=>dialog.showErrorBox("Gemini 网页连接",error.message))}]:[]),
    { type: "separator" },
    {
      label: drafts > 0 ? `查看待审工单 (${drafts})` : "打开工单面板",
      click: () => showAndFocusWindow({ expand: true, tab: "orders" }),
    },
    {
      label: "打开任务与 Token 统计",
      click: () => showAndFocusWindow({ expand: true, tab: "tasks" }),
    },
    { type: "separator" },
    {
      label: "退出 Codex Bridge HUD",
      click: () => void requestGracefulQuit(),
    },
  ]);
  tray.setContextMenu(menu);
}

function updateTrayVisuals(summary) {
  if (!tray || tray.isDestroyed()) return;
  const variant = pickTrayVariant(summary);
  if (variant !== lastTrayVariant) {
    lastTrayVariant = variant;
    tray.setImage(trayImages[variant] || trayImages.idle);
  }
  tray.setToolTip(formatTrayTooltip(summary));
  updateTrayMenu();
}

function publishSummary(summary) {
  lastSummaryAt = Date.now();
  const changed = !lastSummary || Object.keys(summary).some(k=>k!=="updatedAt" && lastSummary[k]!==summary[k]) ||
    Object.keys(lastSummary).some(k=>!(k in summary));
  lastSummary = summary;
  if (changed) {
    updateTrayVisuals(summary);
    sendToRenderer("bridge:summary", summary);
  }
  scheduleSummaryPoll();
}

function refreshDesktopSummary(force = false) {
  if (summaryInFlight) return summaryInFlight;
  if (!force && lastSummary && Date.now()-lastSummaryAt<1000) return Promise.resolve(lastSummary);
  const prior = lastSummary;
  summaryInFlight = worker.request({ kind: "desktop_summary" },10000).then(summary=>{
    if (lastSummary===prior) publishSummary(summary);
    return lastSummary;
  }).catch(()=>lastSummary).finally(()=>{summaryInFlight=null;});
  return summaryInFlight;
}

function scheduleSummaryPoll() {
  clearTimeout(summaryTimer);
  if (isQuitting) return;
  const visible = Boolean(win && !win.isDestroyed() && win.isVisible());
  const intervalMs = summaryInterval(stateStore.get(),visible,lastSummary?.runningJobs>0);
  summaryTimer = setTimeout(() => {
    void refreshDesktopSummary(false).finally(scheduleSummaryPoll);
  },intervalMs);
  summaryTimer.unref?.();
}

async function requestGracefulQuit() {
  if (isQuitting) return;
  try {
    const active = await worker.request({ kind: "active_local_turns" }, 3000);
    if (active?.count > 0) {
      const choice = await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, {
        type: "warning",
        buttons: ["中断并退出", "取消"],
        defaultId: 1,
        cancelId: 1,
        title: "Codex Bridge HUD",
        message: `当前有 ${active.count} 个由桌面端发起的 Codex 任务正在运行`,
        detail: "退出将中止桌面端发起的任务（CLI 终端里的任务不受影响）。确定退出吗？",
      });
      if (choice.response !== 0) return;
    }
  } catch {
    // Worker already stopped; continue quitting.
  }
  isQuitting = true;
  if (summaryTimer) {
    clearTimeout(summaryTimer);
    summaryTimer = null;
  }
  await stateStore.flush().catch(() => {});
  await worker.shutdown(true);
  if (tray && !tray.isDestroyed()) tray.destroy();
  app.quit();
}

async function loadMonitorBundle() {
  const html = await fs.readFile(monitorHtmlPath, "utf8");
  cachedHtml = html;
  cachedCsp = computeMonitorCsp(html);
  return { html, csp: cachedCsp };
}

function registerProtocol() {
  protocol.handle(DESKTOP_SCHEME, async (request) => {
    let url;
    try {
      url = new URL(request.url);
    } catch {
      return new Response("Bad Request", { status: 400 });
    }
    if (url.hostname !== DESKTOP_HOST || (url.pathname !== "/index.html" && url.pathname !== "/")) {
      return new Response("Not Found", { status: 404 });
    }
    try {
      const { html, csp } = await loadMonitorBundle();
      return new Response(html, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": csp,
          "cache-control": "no-store",
        },
      });
    } catch (err) {
      return new Response(
        `<!doctype html><html><body style="font-family:sans-serif;padding:24px;background:#09090b;color:#fafafa"><h3>monitor.html 未构建</h3><p>请先运行 <code>npm run build:ui</code></p><pre>${String(err)}</pre></body></html>`,
        { status: 500, headers: { "content-type": "text/html; charset=utf-8" } }
      );
    }
  });
}

function registerIpc() {
  const guard = (handler) => async (event, payload) => {
    if (!isAuthorizedDesktopSender(event, win, DESKTOP_ORIGIN)) {
      throw new Error("Unauthorized IPC sender");
    }
    return handler(payload);
  };

  ipcMain.handle(
    "bridge:invoke-tool",
    guard(async (payload) => {
      const { name, args } = assertValidDesktopToolCall(payload);
      const danger = requiresDangerConfirmation(name, args);
      if (danger) {
        const res = await dialog.showMessageBox(win, {
          type: "warning",
          buttons: ["确认继续", "取消"],
          defaultId: 1,
          cancelId: 1,
          title: danger.title,
          message: danger.message,
        });
        if (res.response !== 0) {
          throw new Error("已取消高风险沙箱操作");
        }
      }
      const result = await worker.request({ kind: "invoke_tool", name, args }, getDesktopToolTimeoutMs(name));
      return result;
    })
  );

  ipcMain.handle("bridge:project-center",guard(async payload=>{
    if(payload?.op==="importDevice") {
      const selection=await dialog.showOpenDialog(win,{title:"导入受信任的本机节点连接配置",properties:["openFile"],
        filters:[{name:"工作区连接",extensions:["json"]}]});
      if(selection.canceled||!selection.filePaths[0])return {cancelled:true};
      return worker.request({kind:"import_device_file",file:selection.filePaths[0]});
    }
    return worker.request({kind:"project_center",payload},30000);
  }));
  ipcMain.handle("bridge:capability-profile",guard(async payload=>{
    const {profileDialog}=await import("./profile-sharing.mjs");
    return profileDialog(payload,{dialog,win,request:input=>worker.request({kind:"capability_profile",payload:input},60000)});
  }));
  ipcMain.handle("bridge:extensions",guard(payload=>worker.request({kind:"extensions",payload})));
  ipcMain.handle("bridge:feedback-history",guard(payload=>worker.request({kind:"feedback_history",payload})));
  ipcMain.handle("bridge:product-feedback",guard(async payload=>{
    if(!["export","issue"].includes(payload?.op))return worker.request({kind:"product_feedback",payload});
    const {shareSavedFeedback}=await import("./feedback-sharing.mjs");
    return shareSavedFeedback(payload,{dialog,win,shell,worker});
  }));
  ipcMain.handle("bridge:desktop-summary", guard(() => refreshDesktopSummary()));
  ipcMain.handle("bridge:desktop-poll",guard(({args,token})=>{
    const call=assertValidDesktopToolCall({name:"app_get_snapshot",args});
    return worker.request({kind:"desktop_poll",args:call.args,token:typeof token==="string" ? token.slice(0,36) : undefined});
  }));
  ipcMain.handle("bridge:resource-mode",guard(async mode=>{
    if (typeof mode!=="string" || !Object.hasOwn(resourceModes,mode)) throw Error("未知资源模式");
    await worker.request({kind:"resource_mode",mode});
    const st=stateStore.update({resourceMode:mode});
    broadcastWindowState();
    return st;
  }));
  ipcMain.handle("bridge:resources",guard(async release=>{
    const {service,...backend}=await worker.request({kind:"resources",release:release===true},10000);
    return {...backend,...desktopMemory(app.getAppMetrics(),backend,service)};
  }));
  ipcMain.handle("bridge:web-mcp-start", guard(() => webMcpLauncher.start()));
  ipcMain.handle("bridge:web-mcp-check", guard(projectId => webMcpLauncher.check(projectId, ngrokTunnel)));
  ipcMain.handle("bridge:ngrok-start", guard(() => ngrokTunnel.start()));
  ipcMain.handle("bridge:ngrok-stop", guard(() => ngrokTunnel.stop()));
  ipcMain.handle("bridge:ngrok-open-inspector", guard(async () => {
    await shell.openExternal(await ngrokTunnel.inspectorUrl());
  }));
  ipcMain.handle("bridge:gemini-web", guard(({ action, data }) => worker.request({ kind: "gemini_web", action, data })));
  const previewRemoval = target => worker.request({kind:"preview_removal",target});
  ipcMain.handle("bridge:preview-removal",guard(previewRemoval));
  ipcMain.handle("bridge:remove-conversation",guard(async ({target,selection})=>{
    const plan=await previewRemoval(target);
    if (plan.original!==target.original || plan.title!==target.title) throw Error("对话已变化，请重新核对");
    if (selection.original || selection.codex.length) {
      const names={gemini:"Gemini 网页",codex:"Codex",agy:"AGY",overseer:"AGY"};
      const lines=[selection.original && plan.kind==="gemini" && plan.title!==plan.original && plan.title,
        selection.original && names[plan.kind]+" · "+plan.original,
        ...selection.codex.map(id=>"Codex · "+id)].filter(Boolean);
      const res=await dialog.showMessageBox(win,{type:"warning",buttons:["取消","删除所列原对话"],defaultId:0,cancelId:0,
        title:"确认删除原对话",message:"删除后无法从 Bridge 恢复",detail:lines.join("\n")});
      if (res.response!==1) return {cancelled:true};
    }
    return worker.request({kind:"remove_conversation",target,selection},45000+selection.codex.length*15000);
  }));
  ipcMain.handle("bridge:window-get-state", guard(() => stateStore.get()));
  ipcMain.handle("bridge:window-set-pin", guard((val) => setAlwaysOnTop(val)));
  ipcMain.handle("bridge:window-set-collapsed", guard((val) => setCollapsed(val, { focus: !val })));
  ipcMain.handle("bridge:window-toggle-width", guard(() => toggleCompactWidth()));
  ipcMain.handle(
    "bridge:pick-directory",
    guard(async (payload) => {
      const defaultPath = typeof payload?.defaultPath === "string" && payload.defaultPath.trim() ? payload.defaultPath.trim() : undefined;
      const res = await dialog.showOpenDialog(win, {
        title: "选择 Codex 工作文件夹",
        defaultPath,
        properties: ["openDirectory", "createDirectory"],
      });
      if (res.canceled || !res.filePaths?.length) return { canceled: true, path: null };
      return { canceled: false, path: res.filePaths[0] };
    })
  );
  ipcMain.handle(
    "bridge:open-external",
    guard(async (payload) => {
      const url = assertAllowedExternalUrl(payload?.url);
      await shell.openExternal(url);
      return { ok: true, url };
    })
  );
  ipcMain.handle("bridge:window-hide-tray", guard(() => { hideToTray(); return { ok: true }; }));
  ipcMain.handle("bridge:app-quit", guard(() => { void requestGracefulQuit(); return { ok: true }; }));
}

async function createHudWindow() {
  const initialState = stateStore.get();
  const startBounds = initialState.collapsed
    ? { ...clampPointToDisplays(initialState.pillPosition, PILL_SIZE, allDisplays()), ...PILL_SIZE }
    : clampBoundsToDisplays(initialState.expandedBounds, allDisplays());

  win = new BrowserWindow({
    x: startBounds.x,
    y: startBounds.y,
    width: startBounds.width,
    height: startBounds.height,
    minWidth: initialState.collapsed ? PILL_SIZE.width : MIN_EXPANDED_SIZE.width,
    minHeight: initialState.collapsed ? PILL_SIZE.height : MIN_EXPANDED_SIZE.height,
    maxWidth: initialState.collapsed ? PILL_SIZE.width : 1600,
    maxHeight: initialState.collapsed ? PILL_SIZE.height : 1400,
    frame: false,
    transparent: false,
    thickFrame: true,
    roundedCorners: true,
    hasShadow: true,
    resizable: !initialState.collapsed,
    alwaysOnTop: initialState.alwaysOnTop,
    skipTaskbar: false,
    show: false,
    backgroundColor: "#f5f5f7",
    title: "Bridge",
    icon: trayImages.idle,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    const isReload = input.key === "F5" || ((input.control || input.meta) && !input.alt && input.key.toLowerCase() === "r");
    if (isReload) {
      event.preventDefault();
      win.webContents.reloadIgnoringCache();
    }
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(DESKTOP_ORIGIN)) event.preventDefault();
  });
  win.webContents.on("did-fail-load", (_e, code, desc, url) => {
    console.error(`[codex-bridge-hud] did-fail-load (${code}) ${desc} -> ${url}`);
  });
  win.webContents.on("render-process-gone", (_e, details) => {
    console.error(`[codex-bridge-hud] render-process-gone:`, details);
  });
  win.webContents.on("console-message", (event) => {
    if (event.level === "warning" || event.level === "error") {
      console.error(`[codex-bridge-hud:renderer:${event.level}] ${event.message}`);
    }
  });

  const recordGeometry = () => {
    if (transitioning || !win || win.isDestroyed() || win.isMinimized()) return;
    const st = stateStore.get();
    if (!st) return;
    const bounds = win.getNormalBounds();
    if (st.collapsed) {
      stateStore.update({ pillPosition: { x: bounds.x, y: bounds.y } });
    } else {
      stateStore.update({ expandedBounds: bounds });
    }
  };
  win.on("move", recordGeometry);
  win.on("resize", recordGeometry);

  win.on("close", (event) => {
    if (isQuitting) return;
    if (tray && !tray.isDestroyed()) {
      event.preventDefault();
      hideToTray();
    }
  });

  win.on("show", () => scheduleSummaryPoll());
  win.on("hide", () => scheduleSummaryPoll());

  let shown = false;
  const revealWindow = () => {
    if (shown || !win || win.isDestroyed()) return;
    shown = true;
    applyWindowGeometry(stateStore.get());
    win.show();
    stateStore.update({visible:true});
    broadcastWindowState();
    scheduleSummaryPoll();
    console.log(`[codex-bridge-hud] HUD visible (dataDir=${dataDir})`);
  };
  win.once("ready-to-show", revealWindow);
  setTimeout(revealWindow, 1500).unref();

  await win.loadURL(DESKTOP_ENTRY_URL);
}

function createTray() {
  tray = new Tray(trayImages.idle);
  tray.setToolTip("Codex Bridge HUD");
  tray.on("click", () => {
    if (!win || win.isDestroyed()) return;
    if (win.isVisible()) hideToTray();
    else showAndFocusWindow();
  });
  tray.on("double-click", () => showAndFocusWindow({ expand: true }));
  updateTrayMenu();
}

app.on("activate", () => { if (win && !win.isDestroyed()) showAndFocusWindow(); });
app.on("second-instance", (_event, argv, _cwd, additionalData) => {
  showAndFocusWindow();
  const otherDir = additionalData?.dataDir || resolveDesktopDataDir({...dataOptions, argv});
  if (otherDir && path.resolve(otherDir) !== path.resolve(dataDir)) {
    dialog.showMessageBox(win, {
      type: "info",
      title: "Codex Bridge HUD 已在运行",
      message: `当前悬浮窗已绑定数据目录：${dataDir}`,
      detail: `新启动请求指定了不同目录：${otherDir}。如需切换，请先从系统托盘退出当前悬浮窗。`,
    }).catch(() => {});
  }
});

app.on("before-quit", () => {
  ngrokTunnel.shutdown();
  isQuitting = true;
  void stateStore.flush().catch(() => {});
});

app.on("window-all-closed", () => {
  if (isQuitting) app.quit();
});

app.whenReady()
  .then(async () => {
    trayImages = {
      idle: nativeImage.createFromBuffer(buildTrayIconPng("idle", 24)),
      running: nativeImage.createFromBuffer(buildTrayIconPng("running", 24)),
      attention: nativeImage.createFromBuffer(buildTrayIconPng("attention", 24)),
    };
    await loadMonitorBundle().catch(() => {});
    registerProtocol();
    registerIpc();
    await stateStore.load(allDisplays());
    await worker.start();
    createTray();
    await createHudWindow();

    const onDisplayChange = () => {
      const st = stateStore.get();
      if (!st || !win || win.isDestroyed()) return;
      const repaired = stateStore.update({
        expandedBounds: clampBoundsToDisplays(st.expandedBounds, allDisplays()),
        pillPosition: clampPointToDisplays(st.pillPosition, PILL_SIZE, allDisplays()),
      });
      applyWindowGeometry(repaired);
      broadcastWindowState();
    };
    screen.on("display-metrics-changed", onDisplayChange);
    screen.on("display-removed", onDisplayChange);
  })
  .catch((err) => {
    console.error("[codex-bridge-hud] Failed to start:", err);
    isQuitting = true;
    app.quit();
  });
