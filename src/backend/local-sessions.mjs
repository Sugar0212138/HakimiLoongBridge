import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import os from "node:os";
import path from "node:path";
import { LIMITS, LocalSessionSummarySchema, LocalSessionDetailSchema } from "../shared/schemas.mjs";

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
export async function readLocalSession({ thread_id, tail_turns = 12, include_tools = false,
  max_chars_per_turn = 4000, max_total_chars = 32000 }, home = codexHome()) {
  const { rows, locate } = await catalog(home, false);
  const row = rows.get(thread_id) || { id: thread_id };
  const { file, lookupStatus } = await locate(row);
  const warnings = new Set(), turns = [];
  let total = 0, truncated = false, meta = {}, chars = 0, previous;
  if (file) for await (const record of records(file, w => warnings.add(w))) {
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
  return LocalSessionDetailSchema.parse({ ...summary(row, meta, lookupStatus), truncated, turns,
    totalTurnsFound: total, parseWarnings: [...warnings] });
}

