import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import os from "node:os";
import path from "node:path";
import { LIMITS, LocalSessionSummarySchema, LocalSessionDetailSchema, normalizeTokenUsage } from "../shared/schemas.mjs";

export const codexHome = () => path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"));

// An oversized line is discarded as soon as it crosses the byte ceiling.
export async function* records(file, warn = () => {}) {
  let parts = [], length = 0, skipping = false;
  function parse() {
    try { return JSON.parse(Buffer.concat(parts, length).toString("utf8")); }
    catch { warn("Skipped malformed or incomplete JSONL line"); }
  }
  for await (const chunk of createReadStream(file, { highWaterMark: 32 * 1024 })) {
    for (let offset = 0; offset < chunk.length;) {
      const newline = chunk.indexOf(10, offset);
      const end = newline < 0 ? chunk.length : newline;
      if (!skipping) {
        length += end - offset;
        if (length > LIMITS.maxRolloutLineBytes) {
          skipping = true; parts = []; warn("Skipped oversized JSONL line");
        } else parts.push(chunk.subarray(offset, end));
      }
      if (newline < 0) break;
      if (!skipping && length) { const value = parse(); if (value) yield value; }
      parts = []; length = 0; skipping = false; offset = newline + 1;
    }
  }
  if (!skipping && length) { const value = parse(); if (value) yield value; }
}

async function entries(dir) {
  try { return await fs.readdir(dir, { withFileTypes: true }); }
  catch (e) { if (e.code === "ENOENT") return []; throw e; }
}
async function datedDirs(dir, pattern) {
  return (await entries(dir)).filter(e => e.isDirectory() && pattern.test(e.name)).map(e => e.name).sort().reverse();
}
async function dateScan(home) {
  const root = path.join(home, "sessions"), days = [];
  for (const y of await datedDirs(root, /^\d{4}$/)) {
    for (const m of await datedDirs(path.join(root, y), /^\d{2}$/)) {
      for (const d of await datedDirs(path.join(root, y, m), /^\d{2}$/)) {
        if (days.length === LIMITS.maxDayDirsToScan) return { days, limited: true };
        days.push(path.join(root, y, m, d));
      }
    }
  }
  return { days, limited: false };
}
async function index(home) {
  const rows = new Map();
  try {
    for await (const row of records(path.join(home, "session_index.jsonl"))) {
      if (typeof row.id !== "string") continue;
      const prev = rows.get(row.id);
      if (!prev || (Date.parse(row.updated_at) || 0) >= (Date.parse(prev.updated_at) || 0)) {
        const { id, thread_name, title, updated_at, cwd } = row;
        rows.set(id, { id, thread_name, title, updated_at, cwd });
      }
    }
    return { rows, missing: false };
  } catch (e) { if (e.code === "ENOENT") return { rows, missing: true }; throw e; }
}
export async function sessionHealth(home = codexHome()) {
  try {
    await fs.access(home, fs.constants.R_OK);
    const { rows, missing } = await index(home);
    return { readable: true, codexHome: home, indexEntries: rows.size, ...(missing && { warning: "Session index missing" }) };
  } catch (e) { return { readable: false, codexHome: home, indexEntries: 0, warning: e.message }; }
}
async function catalog(home, buildFallbackIndex = true) {
  const { rows, missing } = await index(home);
  let scan;
  const files = new Map();
  const dayFiles = async dir => {
    if (!files.has(dir)) files.set(dir, (await entries(dir)).filter(e => e.isFile() && e.name.endsWith(".jsonl")).map(e => e.name));
    return files.get(dir);
  };
  const recent = async () => scan ??= await dateScan(home);
  const sourceInfo = { codexHome: home, indexEntries: rows.size, usedFallbackScan: missing };
  if (missing && buildFallbackIndex) {
    sourceInfo.warning = "Session index missing. Scanned recent rollout directories.";
    for (const day of (await recent()).days) {
      for (const name of await dayFiles(day)) {
        const file = path.join(day, name);
        const idFromName = name.match(/^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-(.+)\.jsonl$/)?.[1];
        try {
          const meta = idFromName ? undefined : await metadata(file);
          const id = idFromName || meta.id;
          if (id && !rows.has(id)) rows.set(id, { id, updated_at: (await fs.stat(file)).mtime.toISOString(), file, meta });
        } catch (e) { if (e.code !== "ENOENT") throw e; }
      }
    }
  }
  async function locate(row) {
    if (row.file) return { file: row.file, lookupStatus: "found" };
    const date = /^(\d{4})-(\d{2})-(\d{2})/.exec(row.updated_at);
    const match = async day => {
      const name = (await dayFiles(day)).find(n => n === row.id + ".jsonl" || n.endsWith("-" + row.id + ".jsonl"));
      return name && path.join(day, name);
    };
    let file;
    if (date) file = await match(path.join(home, "sessions", ...date.slice(1)));
    if (file) return { file, lookupStatus: "found" };
    sourceInfo.usedFallbackScan = true;
    const { days, limited } = await recent();
    for (const day of days) {
      file = await match(day);
      if (file) return { file, lookupStatus: "found" };
    }
    return { lookupStatus: limited ? "not_found_within_scan_limit" : "missing_file" };
  }
  return { rows, locate, sourceInfo };
}
async function metadata(file) {
  let n = 0;
  for await (const row of records(file)) {
    if (row.type === "session_meta") return row.payload || {};
    if (++n >= 16) break;
  }
  return {};
}
// Resume must verify the actual rollout, even when a stale index row still exists.
export async function localSessionCwd(id, home = codexHome()) {
  const { rows, locate } = await catalog(home, false);
  return verifiedSessionCwd(id,rows,locate);
}
// Share a single directory scan across the picker, including stale rows for
// sessions removed by Codex or the desktop client.
export async function localSessionCwds(ids, home = codexHome()) {
  const result = new Map();
  if (!ids.length) return result;
  const { rows, locate } = await catalog(home,false);
  for (const id of ids) {
    const cwd = await verifiedSessionCwd(id,rows,locate).catch(()=>undefined);
    if (cwd) result.set(id,cwd);
  }
  return result;
}
async function verifiedSessionCwd(id,rows,locate) {
  const { file } = await locate(rows.get(id) || { id });
  if (!file) return;
  const meta = await metadata(file);
  if (meta.id === id && typeof meta.cwd === "string" && path.isAbsolute(meta.cwd)) {
    return fs.realpath(meta.cwd);
  }
}
function summary(row, meta, lookupStatus) {
  return { id: row.id, title: row.thread_name || row.title || row.id, updatedAt: row.updated_at || meta.timestamp || "",
    cwd: meta.cwd || row.cwd, cliVersion: meta.cli_version, source: typeof meta.source === "string" ? meta.source : undefined,
    lookupStatus, available: lookupStatus === "found" };
}
export async function listLocalSessions({ query = "", cwd_contains = "", limit = 30 } = {}, home = codexHome()) {
  const { rows, locate, sourceInfo } = await catalog(home);
  const sessions = [];
  for (const row of [...rows.values()].sort((a,b) => (Date.parse(b.updated_at) || 0) - (Date.parse(a.updated_at) || 0))) {
    if (![row.id, row.thread_name, row.title].some(s => s?.toLowerCase().includes(query.toLowerCase()))) continue;
    const { file, lookupStatus } = await locate(row);
    let info;
    try {
      info = summary(row, row.meta || (file ? await metadata(file) : {}), lookupStatus);
      if (file) info.fileSizeBytes = (await fs.stat(file)).size;
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
      info = summary(row, {}, "missing_file");
    }
    if (!(info.cwd || "").toLowerCase().includes(cwd_contains.toLowerCase())) continue;
    sessions.push(LocalSessionSummarySchema.parse(info));
    if (sessions.length >= limit) break;
  }
  return { sessions, sourceInfo };
}
function extract(p, type) {
  let role = p.role;
  if (p.type === "agent_message") role = "assistant";
  if (type === "event_msg" && p.type === "user_message") role = "user";
  if (!["message","agent_message","user_message"].includes(p.type)) return;
  const text = Array.isArray(p.content) ? p.content.map(c => c?.text || "").filter(Boolean).join("\n")
    : p.text ?? p.message ?? p.content;
  if (["user","assistant","system"].includes(role) && typeof text === "string" && text) return { role, text };
}
function rolloutUsage(row) {
  const raw = row.type === "token_usage_record" ? row.payload
    : row.type === "event_msg" && row.payload?.type === "token_count" ? row.payload.info : undefined;
  try { return normalizeTokenUsage(raw, { source: "rollout", updatedAt: row.timestamp }); }
  catch { return null; }
}

export async function readRolloutTokenUsage(threadId, home = codexHome()) {
  let usage = null;
  try {
    const { rows, locate } = await catalog(home, false);
    const { file } = await locate(rows.get(threadId) || { id: threadId });
    if (file) for await (const row of records(file)) usage = rolloutUsage(row) ?? usage;
  } catch (e) { if (e.code !== "ENOENT") throw e; }
  return usage;
}

export async function readLocalSession({ thread_id, tail_turns = 12, include_tools = false,
  max_chars_per_turn = 4000, max_total_chars = 32000 }, home = codexHome(), cache) {
  const { rows, locate } = await catalog(home, false);
  const row = rows.get(thread_id) || { id: thread_id };
  const { file, lookupStatus } = await locate(row);
  const version = async () => {
    const stat = await fs.stat(file, {bigint:true});
    return JSON.stringify([file,String(stat.ino),String(stat.mtimeNs),String(stat.ctimeNs),String(stat.size),
      thread_id,row.thread_name,row.title,row.updated_at,row.cwd,tail_turns,include_tools,max_chars_per_turn,max_total_chars]);
  };
  const generation = cache?.generation;
  const key = cache && file && await version();
  const hit = key && cache.get(key);
  if (hit) return hit;
  const warnings = new Set(), turns = [];
  let total = 0, truncated = false, meta = {}, chars = 0, previous, tokenUsage;
  if (file) for await (const record of records(file, w => warnings.add(w))) {
    tokenUsage = rolloutUsage(record) ?? tokenUsage;
    const p = record.payload || {};
    if (record.type === "session_meta") { meta = p; continue; }
    if (!["response_item","event_msg"].includes(record.type)) continue;
    const turn = extract(p, record.type);
    if (!turn) {
      if (include_tools && turns.length && ["function_call","custom_tool_call","exec_command_begin"].includes(p.type)) {
        const tools = turns.at(-1).tools ??= [];
        if (tools.length < 32) tools.push(String(p.name || p.type).slice(0, 100));
      }
      continue;
    }
    if (previous && previous.kind !== record.type && previous.role === turn.role && previous.text === turn.text) {
      previous = undefined; continue;
    }
    previous = { ...turn, kind: record.type };
    total++;
    const text = turn.text.slice(0, Math.min(max_chars_per_turn, max_total_chars));
    truncated ||= text.length < turn.text.length;
    turns.push({ role: turn.role, text, ts: record.timestamp }); chars += text.length;
    while (turns.length > tail_turns || chars > max_total_chars) { chars -= turns.shift().text.length; truncated = true; }
  }
  const detail = LocalSessionDetailSchema.parse({ ...summary(row, meta, lookupStatus), truncated, turns,
    totalTurnsFound: total, parseWarnings: [...warnings], ...(tokenUsage && { tokenUsage }) });
  if (key && key === await version().catch(()=>null)) cache.put(key,detail,generation);
  return detail;
}

export function createModelReader(home = codexHome()) {
  // The source includes long model instructions. Retain only UI presets.
  let previous;
  const files = ["models_cache.json","config.toml"].map(name=>path.join(home,name));
  return async () => {
    const versions = await Promise.all(files.map(async file=>{
      try {
        const s = await fs.stat(file,{bigint:true});
        return [s.ino,s.size,s.mtimeNs,s.ctimeNs].join(":");
      } catch(e) { return e.code==="ENOENT" ? "-" : null; }
    }));
    const key=versions.join("/");
    if (!versions.includes(null) && previous?.key===key) return previous.presets;
    const presets=await readCachedCodexModels(home);
    if (presets.length && !versions.includes(null)) previous={key,presets};
    else previous=undefined;
    return presets;
  };
}

export async function readCachedCodexModels(home = codexHome()) {
  const presets = [];
  const seen = new Set();
  try {
    const raw = JSON.parse(await fs.readFile(path.join(home, "models_cache.json"), "utf8"));
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.models) ? raw.models : Array.isArray(raw?.data) ? raw.data : [];
    const visible = list.filter((m) => m && m.visibility !== "hide");
    const chosen = visible.length ? visible : list;
    for (const m of chosen) {
      const id = String(m?.slug || m?.id || "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const rawEfforts = Array.isArray(m?.supported_reasoning_levels)
        ? m.supported_reasoning_levels
        : Array.isArray(m?.supportedReasoningEfforts)
          ? m.supportedReasoningEfforts
          : [];
      const efforts = rawEfforts
        .map((e) => (typeof e === "string" ? e : e?.effort || e?.reasoningEffort || ""))
        .map((s) => String(s).trim())
        .filter(Boolean);
      presets.push({
        id,
        displayName: String(m?.display_name || m?.displayName || id).trim() || id,
        efforts: efforts.length ? efforts : ["low", "medium", "high", "xhigh"],
      });
    }
  } catch {
    // Missing or unreadable models_cache.json is non-fatal.
  }
  try {
    const cfg = await fs.readFile(path.join(home, "config.toml"), "utf8");
    const match = cfg.match(/^\s*model\s*=\s*"([^"\r\n]+)"/m);
    const configured = match?.[1]?.trim();
    if (configured && !seen.has(configured)) {
      presets.unshift({
        id: configured,
        displayName: configured,
        efforts: ["low", "medium", "high", "xhigh", "max"],
      });
    }
  } catch {
    // Missing config.toml is non-fatal.
  }
  return presets;
}

function formatCodexWindowLabel(windowMinutes, fallbackName, prefix = "Codex") {
  const mins = Number(windowMinutes);
  if (mins === 10080) return `${prefix} · 周限额`;
  if (mins === 300) return `${prefix} · 5小时限额`;
  if (Number.isFinite(mins) && mins >= 1440) return `${prefix} · ${Math.round(mins / 1440)}天限额`;
  if (Number.isFinite(mins) && mins >= 60) return `${prefix} · ${Math.round(mins / 60)}小时限额`;
  return fallbackName ? `${prefix} · ${fallbackName}` : `${prefix} · 限额`;
}

function parseResetTimestamp(resetsRaw) {
  if (typeof resetsRaw === "number" && Number.isFinite(resetsRaw)) {
    if (resetsRaw > 1_000_000_000_000) return new Date(resetsRaw).toISOString();
    if (resetsRaw > 1_000_000_000) return new Date(resetsRaw * 1000).toISOString();
  } else if (typeof resetsRaw === "string" && Date.parse(resetsRaw) > 86_400_000) {
    return new Date(Date.parse(resetsRaw)).toISOString();
  }
  return undefined;
}

export function parseCodexRateLimits(raw) {
  if (!raw || typeof raw !== "object") return [];
  const windows = [];
  const seenLabels = new Set();

  const collectBucket = (bucket, prefix = "Codex") => {
    if (!bucket || typeof bucket !== "object") return;
    const addWindow = (win, fallbackName) => {
      if (!win || typeof win !== "object") return;
      const used = Number(win.used_percent ?? win.usedPercent);
      if (!Number.isFinite(used)) return;
      const remainingPercent = Math.max(0, Math.min(100, Math.round(100 - used)));
      const resetAt = parseResetTimestamp(win.resets_at ?? win.resetsAt);
      const mins = win.window_minutes ?? win.windowMinutes ?? win.windowDurationMins ?? win.window_duration_mins;
      const label = formatCodexWindowLabel(mins, fallbackName, prefix);
      if (seenLabels.has(label)) return;
      seenLabels.add(label);
      windows.push({
        label,
        remainingPercent,
        ...(resetAt ? { resetAt } : {}),
      });
    };
    addWindow(bucket.primary, "主窗口");
    addWindow(bucket.secondary, "次窗口");
  };

  const primaryBucket = raw.rateLimits || raw.rate_limits || raw;
  collectBucket(primaryBucket, "Codex");

  const byId = raw.rateLimitsByLimitId || raw.rate_limits_by_limit_id;
  if (byId && typeof byId === "object") {
    for (const [id, bucket] of Object.entries(byId)) {
      if (!bucket || typeof bucket !== "object") continue;
      if (id === "codex" || id === primaryBucket?.limitId) continue;
      const tag = String(bucket.limitName || bucket.normalModelSlug || id || "").trim();
      collectBucket(bucket, tag ? `Codex (${tag})` : "Codex");
    }
  }
  return windows;
}

export async function readCodexQuota(home = codexHome()) {
  const { days } = await dateScan(home);
  const candidates = [];
  for (const dir of days.slice(0, 14)) {
    const items = await entries(dir);
    for (const entry of items) {
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      const fullPath = path.join(dir, entry.name);
      try {
        const st = await fs.stat(fullPath);
        if (st.size > 0) candidates.push({ path: fullPath, mtimeMs: st.mtimeMs, size: st.size });
      } catch {
        // Ignore racing/removed rollout files.
      }
    }
    if (candidates.length >= 80) break;
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const TAIL_BYTES = 512 * 1024;
  const nowMs = Date.now();
  let staleFallback = [];
  for (const file of candidates.slice(0, 6)) {
    let fh;
    try {
      fh = await fs.open(file.path, "r");
      const len = Math.min(file.size, TAIL_BYTES);
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, file.size - len);
      const lines = buf.toString("utf8").split(/\r?\n/);
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();
        if (!line || !line.includes("rate_limits")) continue;
        try {
          const parsed = JSON.parse(line);
          const rl = parsed?.payload?.rate_limits || parsed?.rate_limits;
          const windows = parseCodexRateLimits(rl);
          if (windows.length) {
            const allExpired = windows.every((w) => w.resetAt && Date.parse(w.resetAt) <= nowMs);
            if (!allExpired) return windows;
            if (!staleFallback.length) staleFallback = windows;
            break;
          }
        } catch {
          // Skip truncated boundary line.
        }
      }
    } catch {
      // Non-fatal read error.
    } finally {
      await fh?.close().catch(() => {});
    }
  }
  return staleFallback;
}



