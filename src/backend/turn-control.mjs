import fs from "node:fs/promises";
import { watch } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { AbortAckSchema, AbortRequestSchema, JobSignalSchema } from "../shared/schemas.mjs";
import { atomicJSON, now, ownerExited, readJSON, signalFile } from "./storage.mjs";

const requestSuffix = ".req.json";

function acknowledgement(req, status, message) {
  return AbortAckSchema.parse({
    requestId: req.requestId, jobId: req.jobId, whipCount: req.whipCount, status, message, updatedAt: now(),
  });
}

export class TurnControl {
  constructor(dataDir, ownerInstanceId, { pollIntervalMs = 400 } = {}) {
    this.dataDir = path.resolve(dataDir);
    this.dir = path.join(this.dataDir, "signals", "abort");
    this.ownerInstanceId = ownerInstanceId;
    this.pollIntervalMs = pollIntervalMs;
    this.inFlight = new Map();
  }

  start(onAbortRequest) {
    if (this.listener) return;
    const listener = { onAbortRequest };
    this.listener = listener;
    const scan = async () => {
      if (this.listener !== listener || listener.scanning) return;
      listener.scanning = true;
      try {
        const names = await fs.readdir(this.dir);
        if (this.listener !== listener) return;
        if (!listener.watcher) {
          try {
            const watcher = watch(this.dir, { persistent: false }, (_event, name) => {
              if (!name || name.endsWith(requestSuffix) || path.isAbsolute(name) || name === path.basename(this.dir)) void scan();
            });
            watcher.unref();
            watcher.on("error", () => {
              watcher.close();
              if (listener.watcher === watcher) listener.watcher = undefined;
            });
            listener.watcher = watcher;
          } catch { /* Polling also works without fs.watch. */ }
        }
        for (const name of names) {
          if (!name.endsWith(requestSuffix) || this.inFlight.has(name)) continue;
          const work = this.handleRequest(name, listener).catch(() => {}).finally(() => this.inFlight.delete(name));
          this.inFlight.set(name, work);
        }
      } catch (e) {
        if (e.code === "ENOENT") {
          // On Windows an unlinked watched directory can keep firing rename events.
          listener.watcher?.close();
          listener.watcher = undefined;
        }
      }
      finally { listener.scanning = false; }
    };

    listener.timer = setInterval(scan, this.pollIntervalMs).unref();
    void fs.mkdir(this.dir, { recursive: true }).then(scan).catch(() => {});
  }

  stop() {
    const listener = this.listener;
    if (!listener) return;
    this.listener = undefined;
    clearInterval(listener.timer);
    listener.watcher?.close();
  }

  async handleRequest(name, listener) {
    const reqFile = path.join(this.dir, name);
    const parsed = AbortRequestSchema.safeParse(await readJSON(reqFile, null));
    if (!parsed.success || this.listener !== listener) return;
    const req = parsed.data;
    if (name !== req.requestId + requestSuffix || req.ownerInstanceId !== this.ownerInstanceId) return;
    const ackFile = path.join(this.dir, req.requestId + ".ack.json");
    let ack;
    try {
      const result = await listener.onAbortRequest(req);
      ack = acknowledgement(req, result.status, result.message);
    } catch (e) {
      ack = acknowledgement(req, "rejected", e.message);
    }
    try { await fs.access(reqFile); } catch { return; }
    await atomicJSON(ackFile, ack);
    try { await fs.unlink(reqFile); }
    catch (e) {
      if (e.code !== "ENOENT") throw e;
      // The requester already collected the result or stopped waiting.
      await fs.rm(ackFile, { force: true });
    }
  }

  async requestAbort({ ownerInstanceId, jobId, whipCount, reason = "Aborted by overseer", ownerPid, timeoutMs = 4000 }) {
    const requestId = randomUUID();
    const identity = { requestId, jobId, whipCount };
    if (ownerPid && ownerExited(ownerPid)) {
      return acknowledgement(identity, "owner_dead", "Owning bridge process is no longer running");
    }
    const req = AbortRequestSchema.parse({
      ...identity, ownerInstanceId, reason: reason.slice(0, 500), requestedByPid: process.pid, createdAt: now(),
    });
    const signal = signalFile(this.dataDir, jobId, whipCount);
    const reqFile = path.join(this.dir, requestId + requestSuffix);
    const ackFile = path.join(this.dir, requestId + ".ack.json");
    await atomicJSON(reqFile, req);
    const deadline = Date.now() + timeoutMs;
    try {
      for (;;) {
        const ack = AbortAckSchema.safeParse(await readJSON(ackFile, null));
        if (ack.success && ack.data.requestId === requestId && ack.data.jobId === jobId && ack.data.whipCount === whipCount) {
          return ack.data;
        }
        const terminal = JobSignalSchema.safeParse(await readJSON(signal, null));
        if (terminal.success && terminal.data.jobId === jobId && terminal.data.whipCount === whipCount) {
          return acknowledgement(req, terminal.data.status === "aborted" ? "aborted" : "already_finished");
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) return acknowledgement(req, "owner_unreachable", "Owning bridge did not acknowledge the abort request");
        await delay(Math.min(remaining, this.pollIntervalMs, 100));
      }
    } finally {
      await fs.rm(reqFile, { force: true });
      await fs.rm(ackFile, { force: true });
    }
  }
}
