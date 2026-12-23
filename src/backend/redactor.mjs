import os from "node:os";
import path from "node:path";

const DEFAULT_MAX_SUMMARY_CHARS = 4000;

const SECRET_PATTERNS = [
  // PEM private keys
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  // Credentialed URLs: scheme://user:pass@host
  /(\b(?:https?|wss?|ftp|socks5h?|postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?):\/\/)([^/\s:@]+):([^/\s@]+)@/gi,
  // Authorization Bearer headers
  /(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
  // Common provider tokens / API keys
  /\b(sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,})\b/g,
  /\b(AIza[0-9A-Za-z_-]{20,})\b/g,
  /\b(gh[pousr]_[A-Za-z0-9_]{16,})\b/g,
  /\b(github_pat_[A-Za-z0-9_]{20,})\b/g,
  /\b(AKIA[0-9A-Z]{16})\b/g,
  /\b(xox[baprs]-[A-Za-z0-9-]{12,})\b/g,
  /\b(brg_[A-Za-z0-9_-]{16,})\b/g,
  // JWT tokens
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  // Generic key=value / secret:value assignments
  /(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|secret[_-]?key|password|passwd|private[_-]?key|debug[_-]?secret|test[_-]?secret|bridge[_-]?token)\s*[:=]\s*["']?)([^\s"',;}{)\]]{6,})/gi,
];

// Absolute Windows paths (e.g. C:\Users\..., D:/foo/bar) and POSIX home/system paths
const WIN_ABS_PATH_RE = /\b[A-Za-z]:[\\/][^\s"'`<>|;,)\]]+/g;
const POSIX_PRIVATE_PATH_RE = /(?<![A-Za-z0-9._-])\/(?:Users|home|root|var\/secrets|etc)\/[^\s"'`<>|;,)\]]+/g;

function escapeRegex(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function replaceProjectRoot(text, projectRoot) {
  if (!projectRoot) return text;
  const resolved = path.resolve(projectRoot);
  const variants = new Set([
    resolved,
    resolved.replaceAll("\\", "/"),
    resolved.replaceAll("/", "\\"),
  ]);
  let out = text;
  for (const variant of variants) {
    if (!variant) continue;
    const re = new RegExp(escapeRegex(variant), process.platform === "win32" ? "gi" : "g");
    out = out.replace(re, "<PROJECT_ROOT>");
  }
  return out;
}

export function redactText(
  input,
  { projectRoot, extraSecrets = [], extraPatterns = [], maxChars = DEFAULT_MAX_SUMMARY_CHARS, redactPaths = true } = {}
) {
  if (input === undefined || input === null) return "";
  let out = String(input);

  // 1) Explicit known secrets (active bearer tokens, test keys, etc.)
  for (const secret of extraSecrets) {
    if (typeof secret !== "string" || secret.length < 4) continue;
    out = out.split(secret).join("[REDACTED_SECRET]");
  }

  // 2) Built-in secret / credential patterns
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (...args) => {
      // Credentialed URL (scheme://)(user):(pass)@
      if (args.length >= 6 && /^https?:|^wss?:|^ftp:|^socks5|^postgres|^mysql|^redis|^mongodb/i.test(args[1])) {
        return `${args[1]}[REDACTED]@`;
      }
      // Bearer / key=value prefix capture
      if (args.length >= 5 && typeof args[1] === "string" && typeof args[2] === "string") {
        return `${args[1]}[REDACTED]`;
      }
      return "[REDACTED]";
    });
  }

  // 3) Extra custom deny patterns
  for (const pat of extraPatterns) {
    if (pat instanceof RegExp) {
      out = out.replace(pat, "[REDACTED]");
    } else if (typeof pat === "string" && pat.length >= 3) {
      out = out.split(pat).join("[REDACTED]");
    }
  }

  // 4) Replace project root cleanly first, then redact any remaining private absolute paths
  out = replaceProjectRoot(out, projectRoot);
  if (redactPaths) {
    const home = os.homedir();
    if (home) {
      for (const h of [home, home.replaceAll("\\", "/"), home.replaceAll("/", "\\")]) {
        const re = new RegExp(escapeRegex(h), process.platform === "win32" ? "gi" : "g");
        out = out.replace(re, "[REDACTED_HOME]");
      }
    }
    out = out.replace(WIN_ABS_PATH_RE, "[REDACTED_PATH]");
    out = out.replace(POSIX_PRIVATE_PATH_RE, "[REDACTED_PATH]");
  }

  if (typeof maxChars === "number" && maxChars > 0 && out.length > maxChars) {
    out = out.slice(0, Math.max(0, maxChars - 18)) + "\n...[truncated]";
  }
  return out;
}

export function redactTestCommands(commands, options = {}) {
  if (!Array.isArray(commands)) return [];
  const seen = new Set();
  const out = [];
  for (const cmd of commands) {
    const clean = redactText(String(cmd || "").trim(), { ...options, maxChars: 240 }).trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
    if (out.length >= 30) break;
  }
  return out;
}

export function redactError(message, options = {}) {
  if (!message) return undefined;
  return redactText(String(message), { ...options, maxChars: 600 });
}
