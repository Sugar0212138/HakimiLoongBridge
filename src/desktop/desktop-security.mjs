import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { APP_TOOL_NAMES } from "../shared/schemas.mjs";

export const DESKTOP_SCHEME = "bridge-app";
export const DESKTOP_HOST = "monitor";
export const DESKTOP_ORIGIN = `${DESKTOP_SCHEME}://${DESKTOP_HOST}`;
export const DESKTOP_ENTRY_URL = `${DESKTOP_ORIGIN}/index.html`;
export const ALLOWED_DESKTOP_TOOLS = new Set(APP_TOOL_NAMES);

/**
 * Compute a strict Content-Security-Policy header for the bundled single-file dist/monitor.html,
 * allowing only the exact SHA-256 hash of the inlined ES module script.
 */
export function computeMonitorCsp(html) {
  const openTag = '<script type="module">';
  const closeTag = "</script>";
  const start = html.indexOf(openTag);
  const end = html.lastIndexOf(closeTag);
  let scriptDirective = "script-src 'none'";
  if (start >= 0 && end > start) {
    // HTML parser normalizes CRLF/CR to LF before hashing inline script textContent.
    const scriptBody = html.slice(start + openTag.length, end).replace(/\r\n?/g, "\n");
    const hash = crypto.createHash("sha256").update(scriptBody, "utf8").digest("base64");
    scriptDirective = `script-src 'sha256-${hash}'`;
  }
  return [
    "default-src 'none'",
    scriptDirective,
    "style-src 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "connect-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/**
 * Verify that an Electron IPC event originates strictly from the HUD window's top-level frame
 * at the trusted custom protocol origin.
 */
export function isAuthorizedDesktopSender(event, win, expectedOrigin = DESKTOP_ORIGIN) {
  if (!event || !win || win.isDestroyed?.()) return false;
  if (event.sender !== win.webContents) return false;
  const frame = event.senderFrame;
  if (!frame) return false;
  if (win.webContents?.mainFrame && frame !== win.webContents.mainFrame) return false;
  try {
    const parsed = new URL(frame.url);
    const expected = new URL(expectedOrigin);
    return (
      parsed.protocol === expected.protocol &&
      parsed.hostname === expected.hostname &&
      parsed.port === expected.port &&
      parsed.pathname === "/index.html"
    );
  } catch {
    return false;
  }
}

export function getDesktopToolTimeoutMs(name) {
  if (name === "app_btw_ask") return 150_000;
  if (name === "app_compact_thread") return 90_000;
  if (name === "app_dispatch_task" || name === "app_reply_work_order" || name === "app_approve_work_order") return 90_000;
  if (name === "app_run_health_check") return 60_000;
  return 45_000;
}

export const ALLOWED_EXTERNAL_HOSTS = Object.freeze(["gemini.google.com"]);

export function assertAllowedExternalUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error("External URL is required");
  }
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error("Invalid external URL");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Only https:// external URLs are allowed");
  }
  if (!ALLOWED_EXTERNAL_HOSTS.includes(parsed.hostname.toLowerCase())) {
    throw new Error(`Disallowed external host: ${parsed.hostname}`);
  }
  return parsed.toString();
}

export function assertValidDesktopToolCall(payload) {
  if (!payload || typeof payload !== "object") {
    throw new Error("Invalid desktop tool payload");
  }
  const { name, args } = payload;
  if (typeof name !== "string" || !ALLOWED_DESKTOP_TOOLS.has(name)) {
    throw new Error(`Disallowed desktop tool: ${String(name)}`);
  }
  if (args !== undefined && (typeof args !== "object" || args === null || Array.isArray(args))) {
    throw new Error("Tool arguments must be a plain object");
  }
  return { name, args: args || {} };
}

export function requiresDangerConfirmation(name, args = {}) {
  if(name==="app_project_relay" && args.context?.op==="writing") {
    const change=args.context.action;
    if(change?.kind==="save" && Array.isArray(change.targets) && change.targets.length)
      return {title:"确认写作偏好范围",message:"允许在项目 "+args.project_id+" 的写作任务中向 "+
        change.targets.join("、")+" 附带这条偏好？发送前仍需预览。"};
  }
  if(name==="app_project_relay" && args.collaboration?.op==="objective") {
    const a=args.collaboration.action;
    const names={bind:"确认来源范围",approve:"将获准证据交付至本机工作空间",revise:"调整目标并重新核对引用",unbind:"移除项目关联",
      arm:"批准自动执行计划及重试预算",cancel:"停止计划并请求取消在途作业",resume:"恢复已批准的计划",decide:"确认人工步骤并继续",
      adopt:"将已预览的单行差异写入所选论文",career:"按已确认归属生成个人草稿"};
    if(Object.hasOwn(names,a?.kind)) return {title:names[a.kind],message:"发起项目 "+args.project_id+" · "+names[a.kind]+"。确认继续吗？"};
  }
  if(name==="app_project_relay" && args.collaboration?.op==="code" && args.collaboration.action?.op==="private") {
    const p=args.collaboration.action.action;
    const names={enable:"启用本机私有接续",send:"投递已预览的私件",receive:"在本机保存私件",trial:"在独立目录预演",revoke:"撤回未领取的私件"};
    if(Object.hasOwn(names,p?.kind)) return {title:names[p.kind],
      message:"项目 "+args.project_id+(p.kind==="send"?" · 目标设备 "+p.to+" · 指纹 "+p.fingerprint:"")+"。确认继续吗？"};
  }
  if(name==="app_project_relay" && args.collaboration?.op==="code" && args.collaboration.action?.op==="node") {
    const op=args.collaboration.action.action;
    const actions={create:"创建独立副本",run:"执行固定检查",take:"接管原作业",cancel:"停止原作业",
      cancelPending:"关闭未登记的原派单",deliver:"交付到新分支",archive:"回收副本"};
    if(Object.hasOwn(actions,op?.kind)) return {title:"服务器 · "+actions[op.kind],
      message:"项目 "+args.project_id+" · "+actions[op.kind]+" "+String(op.job||op.commit||op.space||"").slice(0,64)+
        (op.kind==="run"?" · "+op.check+" 最多 "+op.seconds+" 秒":"")+"。确认继续吗？"};
  }
  if(name==="app_project_relay" && args.collaboration?.op==="code" && args.collaboration.action?.op==="apply") {
    const spec=args.collaboration.action.plan;
    const operations={commit:"提交已选文件到新分支",push:"推送提交到远端分支",publish:"将交付摘要发布给看板成员",
      fetch:"从远端取回指定提交",pinned:"从远端取回原交接提交",trial:"在隔离目录试合并",tree:"创建独立工作树",handoff:"发布交接内容",take:"在本机接手任务"};
    const title=Object.hasOwn(operations,spec?.kind)?operations[spec.kind]:"确认代码操作";
    return {title,message:"项目 "+args.project_id+" · "+title+"。请核对刚才的预览。"+
      (spec?.kind==="push"?"将发送提交及其可达历史。":"")+"确认继续吗？"};
  }
  if(name==="app_project_relay" && args.parallel?.op==="start") {
    return {title:"启动并行开发",message:"项目 "+args.project_id+" 将把所选文件和目标交给本机 Codex，在独立副本中开发并验收。最多启动 3 个新会话，消耗模型额度。原项目仍需另行确认才会写入。"};
  }
  if(name==="app_project_relay" && args.parallel?.op==="adopt") {
    return {title:"将候选写入原项目",message:"确认将刚才核对的方案 "+args.parallel.choice+" 写入 "+args.project_id+" 的工作目录？现有文件会被替换，不会自动提交。"};
  }
  if (name === "app_update_settings" && args.sandbox === "danger-full-access") {
    return {
      title: "确认提升到完全访问沙箱",
      message: "即将把全局沙箱上限调整为 danger-full-access（无文件/命令隔离）。确认继续吗？",
    };
  }
  if (name === "app_approve_work_order" && args.sandbox === "danger-full-access") {
    return {
      title: "确认以完全访问沙箱派发工单",
      message: `即将以 danger-full-access 沙箱派发工单 ${args.work_order_id || ""}。确认继续吗？`,
    };
  }
  if (name === "app_dispatch_task" && args.sandbox === "danger-full-access") {
    return {
      title: "确认以完全访问沙箱直接派活",
      message: `即将在 ${args.cwd || "目标目录"} 以 danger-full-access 沙箱运行 Codex。确认继续吗？`,
    };
  }
  if (name === "app_reply_work_order" && args.sandbox === "danger-full-access") {
    return {
      title: "确认以完全访问沙箱继续追问工单",
      message: `即将在工单 ${args.work_order_id || ""} 中以 danger-full-access 沙箱继续执行 Codex。确认继续吗？`,
    };
  }
  return null;
}

/**
 * Resolve a real Node.js executable path (never electron.exe) for spawning backend-worker.mjs.
 */
export function resolveNodeExecutable({ env = process.env, platform = process.platform, execPath = process.execPath, existsSync = fs.existsSync, execSync = execFileSync } = {}) {
  const candidates = [env.CODEX_BRIDGE_NODE, env.npm_node_execpath].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(c) && !/electron(\.exe)?$/i.test(path.basename(c))) {
      return c;
    }
  }
  if (execPath && !/electron(\.exe)?$/i.test(path.basename(execPath)) && existsSync(execPath)) {
    return execPath;
  }
  try {
    const locator = platform === "win32" ? "where.exe" : "which";
    const out = execSync(locator, ["node"], { encoding: "utf8", timeout: 3000, windowsHide: true });
    for (const line of out.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed && existsSync(trimmed) && !/electron(\.exe)?$/i.test(path.basename(trimmed))) {
        return trimmed;
      }
    }
  } catch {
    // Fall through to bare command name.
  }
  return platform === "win32" ? "node.exe" : "node";
}

export function formatCompactTokens(count) {
  const n = Math.max(0, Number(count) || 0);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(0)}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

export function pickTrayVariant(summary) {
  if (!summary) return "idle";
  if ((summary.draftWorkOrders || 0) > 0 || summary.engineState === "error") return "attention";
  if ((summary.runningJobs || 0) > 0) return "running";
  return "idle";
}

export function formatTrayTooltip(summary) {
  if (!summary) return "Codex Bridge HUD";
  const parts = ["Codex Bridge"];
  if (summary.runningJobs > 0) parts.push(`运行中 ${summary.runningJobs}`);
  else parts.push("待命");
  if (summary.draftWorkOrders > 0) parts.push(`待审 ${summary.draftWorkOrders}`);
  if (summary.todayTokens > 0) parts.push(`今日 ${formatCompactTokens(summary.todayTokens)} tok`);
  return parts.join(" · ");
}
