import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { EFFORT_SCHEMA, HOP_ENV_VAR, LIMITS, parseHopDepth, ReverseCallRecordSchema } from "../shared/schemas.mjs";
import { collect, healthReport, probe } from "./capabilities.mjs";
import { Storage, now, isMain } from "./storage.mjs";
import { register } from "./board-mcp.mjs";

export async function consult(args, { store = new Storage(), env = process.env, run = collect, probe: get = probe } = {}) {
  const start = Date.now();
  const hop = parseHopDepth(env[HOP_ENV_VAR]);
  const record = { id: randomUUID(), ts: now(), cwd: path.resolve(args.cwd || process.cwd()), caller: "codex",
    promptPreview: args.prompt.slice(0, 500), ...(args.conversation_id && { conversationId: args.conversation_id }), hopDepth: hop.depth };
  let reply;
  if (!hop.ok || hop.depth >= LIMITS.maxHopDepth) {
    record.status = "blocked_hop"; record.error = hop.error || "Blocked by 1-hop recursion guard";
  } else {
    try {
      const cap = await get("agy", { env, caller: "codex" });
      if (!cap.found || !cap.flags["--mode"] || !cap.flags.plan || !cap.flags["--disable-slash-commands"] ||
          !cap.flags["--output-format"] || !cap.flags["--print"]) throw new Error("agy lacks required plan/print/JSON/slash-command capabilities");
      const argv = ["--mode", "plan", "--disable-slash-commands", "--output-format", "json"];
      if (args.conversation_id) {
        if (!cap.flags["-r"]) throw new Error("agy does not support -r");
        argv.push("-r", args.conversation_id);
      }
      if (args.model) argv.push("--model", args.model);
      if (args.effort) argv.push("--effort", args.effort);
      argv.push("--print", args.prompt);
      const out = await run(cap, argv, { env, caller: "codex", cwd: record.cwd, timeout: (args.timeout_seconds ?? 120) * 1000 });
      const data = JSON.parse(out.stdout);
      if (data?.is_error || data?.error) throw new Error(String(data.error?.message || data.error || data.result || "agy failed"));
      reply = data?.result ?? data?.response ?? data?.text ?? data;
      if (typeof reply !== "string") reply = JSON.stringify(reply);
      const conversation = data?.conversation_id ?? data?.conversationId ?? data?.session_id;
      if (typeof conversation === "string") record.conversationId = conversation;
      record.replyPreview = reply.slice(0, 1000); record.status = "ok";
    } catch (e) { record.status = "error"; record.error = e.message; }
  }
  record.durationMs = Date.now() - start;
  const parsed = ReverseCallRecordSchema.parse(record);
  await store.logReverse(parsed);
  return { ...parsed, ...(reply !== undefined && { reply }) };
}
export function createAgyServer(options = {}) {
  const store = options.store || new Storage(), env = options.env || process.env;
  const server = new McpServer({ name: "antigravity", version: "0.1.1" });
  register(server, "agy_consult", { prompt: z.string().min(1), cwd: z.string().optional(), conversation_id: z.string().min(1).optional(),
    model: z.string().optional(), effort: EFFORT_SCHEMA.optional(), timeout_seconds: z.number().int().min(1).max(3600).optional() },
    "Consult Antigravity in plan mode", a => consult(a, { ...options, store, env }));
  register(server, "agy_list_conversations", { limit: z.number().int().min(1).max(200).optional() },
    "List saved Antigravity conversations", async ({ limit = 20 }) => {
      const cap = await (options.probe || probe)("agy", { env, caller: "codex" });
      if (!cap.found) throw new Error("agy executable not found");
      const out = await (options.run || collect)(cap, ["conversations", "list", "--limit", String(limit)], { env, caller: "codex" });
      return { conversations: out.stdout.trim() };
    });
  register(server, "agy_bridge_health", { refresh: z.boolean().optional() }, "Inspect reverse bridge health", async a =>
    healthReport(store, { configuredMode: (await store.settings()).engineMode, activeDriver: "none", state: "idle" },
      { ...options, ...a, env, caller: "codex" }));
  return server;
}
if (isMain(import.meta.url)) await createAgyServer().connect(new StdioServerTransport());

