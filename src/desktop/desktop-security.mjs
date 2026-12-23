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
