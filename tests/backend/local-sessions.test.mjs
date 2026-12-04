import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { codexHome, listLocalSessions, readLocalSession } from "../../src/backend/local-sessions.mjs";
import { LIMITS, LocalSessionDetailSchema, LocalSessionSummarySchema, LocalSessionSourceInfoSchema } from "../../src/shared/schemas.mjs";

async function fixture(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "rollout-test-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const dir = path.join(home, "sessions","2026","12","01");
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, "rollout-2026-12-01T10-30-00-th1.jsonl");
  return { home, file };
}
const row = (type, payload) => JSON.stringify({ type, payload, timestamp: "2026-12-01T00:00:00Z" });
test("streamed rollout skips giant lines and incomplete UTF-8 JSON and retains bounded message tail", async t => {
  const { home, file } = await fixture(t);
  await fs.writeFile(path.join(home,"session_index.jsonl"), [
    { id: "th1", updated_at: "2026-12-03", thread_name: "new title" },
    { id: "th1", updated_at: "2026-12-01", thread_name: "old title" },
    { id: "missing", updated_at: "2026-12-04" },
  ].map(r => JSON.stringify(r)).join("\n"));
  await fs.writeFile(file, [
    row("session_meta", { id: "th1", cwd: "/w/project", cli_version: "v1", source: "cli" }),
    row("world_state", { state: "界".repeat(LIMITS.maxRolloutLineBytes * 3) }),
    row("event_msg", { type: "user_message", message: "hello" }),
    row("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "hello" }] }),
    row("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: "世界" }] }),
    row("response_item", { type: "function_call", name: "git_status" }),
    row("response_item", { type: "agent_message", text: "final response" }),
    row("event_msg", { type: "agent_message", message: "legacy" }), '{"payload":"',
  ].join("\n"));
  const list = await listLocalSessions({ query: "NEW", cwd_contains: "PROJECT" }, home);
  assert.equal(LocalSessionSourceInfoSchema.parse(list.sourceInfo).indexEntries, 2);
  const [s] = list.sessions.map(v => LocalSessionSummarySchema.parse(v));
  assert.equal(s.title, "new title"); assert.equal(s.lookupStatus, "found"); assert.ok(s.fileSizeBytes > 2000000);
  const d = LocalSessionDetailSchema.parse(await readLocalSession({ thread_id: "th1", tail_turns: 3, include_tools: true, max_chars_per_turn: 8 }, home));
  assert.equal(d.totalTurnsFound, 4);
  assert.deepEqual(d.turns.map(v => v.text), ["世界","final re","legacy"]);
  assert.deepEqual(d.turns[0].tools, ["git_status"]); assert.equal(d.parseWarnings.length, 2); assert.ok(d.truncated);
  assert.equal((await readLocalSession({ thread_id: "missing" }, home)).lookupStatus, "missing_file");
});
test("CODEX_HOME and missing index fallback read session_meta and a complete unterminated line", async t => {
  const { home, file } = await fixture(t);
  const old = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  t.after(() => { if (old === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = old; });
  assert.equal(codexHome(), home);
  await fs.writeFile(file, row("session_meta", { id: "th1" }) + "\n" + row("event_msg", { type: "user_message", message: "hello!" }));
  const result = await listLocalSessions(); assert.equal(result.sessions[0].id, "th1");
  assert.equal(result.sourceInfo.usedFallbackScan, true);
  assert.equal((await readLocalSession({ thread_id: "th1", max_total_chars: 4 })).turns[0].text, "hell");
});
test("a bounded reverse-date lookup distinguishes an exhausted scan from a missing file", async t => {
  const { home } = await fixture(t);
  for (let i = 0; i < LIMITS.maxDayDirsToScan + 1; i++) {
    const date = new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0,10).split("-");
    await fs.mkdir(path.join(home, "sessions", ...date), { recursive: true });
  }
  await fs.writeFile(path.join(home,"session_index.jsonl"), JSON.stringify({ id: "older", updated_at: "2020-01-01" }));
  assert.equal((await readLocalSession({ thread_id: "older" }, home)).lookupStatus, "not_found_within_scan_limit");
});

