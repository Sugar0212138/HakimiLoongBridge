import path from "node:path";
import fs from "node:fs/promises";
import { randomUUID, createHash } from "node:crypto";
import { z } from "zod";
import { REQUIRED_SESSION_ID, BOARD_PIN_FIELDS, BOARD_POST_FIELDS, BoardDataSchema, BoardSignalSchema, LIMITS } from "../shared/schemas.mjs";
import { atomicJSON, now, readJSON, withLock } from "./storage.mjs";

export function resolveSession(id) {
  const value = REQUIRED_SESSION_ID.parse(id).trim();
  if (/^(?:undefined|null|unknown|\$\{.*\}|<.*>)$/i.test(value)) throw new Error("Unresolved session_id");
  return value;
}
export const boardHash = id => createHash("sha256").update(resolveSession(id)).digest("hex");
export class BoardStore {
  constructor(dir) { this.dir = dir; }
  file(id) { return path.join(this.dir, "boards", boardHash(id) + ".json"); }
  load(id) {
    return readJSON(this.file(id), { sessionId: resolveSession(id), seq: 0, clearedSeq: 0, messages: [], pins: [] });
  }
  async sessions() {
    const dir = path.join(this.dir, "boards");
    let files;
    try { files = await fs.readdir(dir); }
    catch (e) { if (e.code === "ENOENT") return []; throw e; }
    return Promise.all(files.filter(f => /^[a-f0-9]{64}\.json$/.test(f)).map(f => readJSON(path.join(dir, f))));
  }
  async read(id, { since_seq, limit, include_pins = true } = {}) {
    const board = await this.load(id);
    let messages = board.messages;
    const gap = since_seq !== undefined && since_seq < Math.max(board.clearedSeq ?? 0, (messages[0]?.seq ?? 1) - 1);
    if (since_seq !== undefined) messages = messages.filter(m => m.seq > since_seq);
    if (limit) messages = since_seq === undefined ? messages.slice(-limit) : messages.slice(0, limit);
    return BoardDataSchema.parse({ ...board, gap, messages, pins: include_pins ? board.pins : [] });
  }
  mutate(id, fn) {
    const file = this.file(id);
    return withLock(file, async () => {
      const board = await this.load(id);
      const result = fn(board);
      await atomicJSON(file, board);
      if (result?.seq) {
        const signal = BoardSignalSchema.parse({ ...result, sessionId: board.sessionId });
        await atomicJSON(path.join(this.dir, "signals", "board." + boardHash(id) + ".json"), signal);
      }
      return result;
    });
  }
  post(id, fields, author = "overseer") {
    const { from = author, ...data } = z.object(BOARD_POST_FIELDS).parse(fields);
    return this.mutate(id, board => {
      const message = { ...data, from, seq: ++board.seq, id: randomUUID(), ts: now() };
      board.messages.push(message);
      board.messages = board.messages.slice(-LIMITS.maxBoardMessages);
      return message;
    });
  }
  pin(id, fields, author = "overseer") {
    const pin = { ...z.object(BOARD_PIN_FIELDS).parse(fields), updatedBy: author, updatedAt: now() };
    return this.mutate(id, board => {
      board.pins = board.pins.filter(p => p.key !== pin.key);
      board.pins.push(pin);
      return pin;
    });
  }
  unpin(id, key) { return this.mutate(id, board => { board.pins = board.pins.filter(p => p.key !== key); }); }
  clear(id) {
    return this.mutate(id, board => { board.messages = []; board.pins = []; board.clearedSeq = board.seq; });
  }
}

