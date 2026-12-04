import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { BOARD_PIN_FIELDS, BOARD_POST_FIELDS, BOARD_READ_FIELDS, REQUIRED_SESSION_ID } from "../shared/schemas.mjs";
import { BoardStore, resolveSession } from "./board-store.mjs";
import { dataDirectory, isMain } from "./storage.mjs";

export function register(server, name, inputSchema, description, fn, meta) {
  server.registerTool(name, { description, inputSchema, _meta: meta }, async args => {
    const data = await fn(args);
    const summary = data.counts ? data.jobs.length + " jobs in view. Engine " + data.engine.state + "." : JSON.stringify(data);
    return { content: [{ type: "text", text: summary }], structuredContent: data };
  });
}
export function registerBoard(server, board, boundId, author = "overseer") {
  const id = { session_id: REQUIRED_SESSION_ID };
  const session = args => {
    const sessionId = resolveSession(args.session_id);
    if (boundId && sessionId !== boundId) throw new Error("Board session mismatch");
    return sessionId;
  };
  register(server, "board_read", { ...id, ...BOARD_READ_FIELDS }, "Read session messages and pins", a => board.read(session(a), a));
  register(server, "board_post", { ...id, ...BOARD_POST_FIELDS }, "Post a session message", a =>
    board.post(session(a), boundId ? { ...a, from: author } : a, author));
  register(server, "board_pin", { ...id, ...BOARD_PIN_FIELDS }, "Save a session pin", a => board.pin(session(a), a, author));
  register(server, "board_clear", id, "Clear messages and pins in this session", async a => {
    await board.clear(session(a)); return board.read(session(a));
  });
}
if (isMain(import.meta.url)) {
  const server = new McpServer({ name: "codex-session-board", version: "0.1.1" });
  const arg = key => process.argv[process.argv.indexOf(key) + 1];
  if (!process.argv.includes("--session")) throw new Error("Missing --session");
  registerBoard(server, new BoardStore(dataDirectory()), resolveSession(arg("--session")), arg("--agent"));
  await server.connect(new StdioServerTransport());
}

