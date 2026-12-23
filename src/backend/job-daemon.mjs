import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { JobService } from "./job-service.mjs";
import { ACTIVE_CONTROLLER_ENUM } from "../shared/schemas.mjs";
import { Storage, atomicJSON, dataDirectory, isMain, now, ownerExited, readJSON } from "./storage.mjs";

const DAEMON_INFO_FILE = "daemon.json";

function constantTimeEqual(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

export function daemonInfoPath(dataDir) {
  return path.join(path.resolve(dataDir), DAEMON_INFO_FILE);
}

/**
 * Start the independent local Codex background job daemon.
 * - Binds strictly to 127.0.0.1 with a random per-boot local control token stored in daemon.json (0600).
 * - Decouples Codex job execution from AGY's stdio process and from HTTP MCP client connections.
 * - Does NOT expose any public network port.
 */
export async function startJobDaemon(options = {}) {
  const dir = path.resolve(options.dataDir || dataDirectory());
  await fs.mkdir(dir, { recursive: true });
  const store = options.store || new Storage(dir);
  const jobService = options.jobService || new JobService(dir, { ...options, store });

  const recovered = await jobService.recoverOnStartup();
  const controlToken = crypto.randomBytes(32).toString("hex");
  const controlHost = "127.0.0.1";
  const controlPort = options.controlPort ?? 0;

  let closing = false;
  let webServer = null;

  const server = http.createServer(async (req, res) => {
    try {
      const auth = String(req.headers.authorization || "");
      const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
      if (!constantTimeEqual(bearer, controlToken)) {
        return sendJson(res, 401, { error: "Unauthorized local daemon request" });
      }

      const url = new URL(req.url || "/", `http://${controlHost}`);
      const pathname = url.pathname;

      if (req.method === "GET" && pathname === "/local/health") {
        const liveSettings = await store.settings();
        return sendJson(res, 200, {
          ok: true,
          pid: process.pid,
          rss: process.memoryUsage.rss(),
          workerInstanceId: jobService.workerInstanceId,
          dataDir: dir,
          activeController: liveSettings.activeController,
          activeJobs: jobService.active.size,
          recoveredOnStartup: recovered.length,
          webMcpEnabled: Boolean(webServer),
          ...(webServer?.url ? { webMcpUrl: webServer.url } : {}),
        });
      }

      if (req.method === "GET" && pathname === "/local/controller") {
        const liveSettings = await store.settings();
        return sendJson(res, 200, {
          activeController: liveSettings.activeController,
          revision: liveSettings.revision,
        });
      }

      if (req.method === "POST" && pathname === "/local/controller") {
        const body = await readJsonBody(req);
        const nextController = ACTIVE_CONTROLLER_ENUM.parse(body.activeController);
        const updated = await store.updateSettings({ activeController: nextController });
        return sendJson(res, 200, {
          activeController: updated.activeController,
          revision: updated.revision,
        });
      }

      if (req.method === "POST" && pathname === "/local/jobs/submit") {
        const body = await readJsonBody(req);
        const outcome = await jobService.submitTask(body);
        const waitMs = body.defaultWait && outcome.job.longTask ? 0 : Math.max(0, Math.min(50_000, Number(body.waitMs || 0)));
        const job =
          waitMs > 0 && !outcome.deduplicated
            ? (await jobService.waitForJob(outcome.job.jobId, waitMs)) || outcome.job
            : outcome.job;
        return sendJson(res, 200, {
          job,
          agyJob: jobService.toAgyJobDetail(job),
          deduplicated: outcome.deduplicated,
        });
      }

      if (req.method === "GET" && pathname.startsWith("/local/jobs/")) {
        const jobId = decodeURIComponent(pathname.slice("/local/jobs/".length));
        const job = await jobService.getJob(jobId);
        if (!job) return sendJson(res, 404, { error: "Job not found" });
        return sendJson(res, 200, { job, agyJob: jobService.toAgyJobDetail(job) });
      }

      if (req.method === "POST" && pathname === "/local/jobs/wait") {
        const body = await readJsonBody(req);
        const waitMs = Math.max(0, Math.min(60_000, Number(body.waitMs || 5000)));
        const job = await jobService.waitForJob(body.jobId, waitMs);
        if (!job) return sendJson(res, 404, { error: "Job not found" });
        return sendJson(res, 200, { job, agyJob: jobService.toAgyJobDetail(job) });
      }

      if (req.method === "POST" && pathname === "/local/jobs/cancel") {
        const body = await readJsonBody(req);
        const result = await jobService.cancelJob(body.jobId, {
          actorController: body.actorController,
          actorCallerId: body.actorCallerId,
          reason: body.reason,
          isLocalAdmin: Boolean(body.isLocalAdmin),
        });
        return sendJson(res, 200, {
          ...result,
          agyJob: result.job ? jobService.toAgyJobDetail(result.job) : null,
        });
      }

      if (req.method === "POST" && pathname === "/local/jobs/handoff") {
        const body = await readJsonBody(req);
        const result = await jobService.handoffController(body);
        return sendJson(res, 200, {
          ...result,
          agyJob: result.job ? jobService.toAgyJobDetail(result.job) : null,
        });
      }

      if (req.method === "POST" && pathname === "/local/shutdown") {
        const body = await readJsonBody(req);
        sendJson(res, 200, { ok: true, shuttingDown: true });
        setImmediate(() => {
          void close({ abortActive: Boolean(body.abortActive) });
        });
        return;
      }

      return sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      const status =
        err?.code === "UNAUTHORIZED"
          ? 401
          : err?.code === "FORBIDDEN"
            ? 403
            : err?.code === "REQUEST_ID_CONFLICT" || err?.code === "SESSION_BUSY" || err?.code === "WORKSPACE_LOCKED"
              ? 409
              : 400;
      return sendJson(res, status, { error: err?.message || String(err), code: err?.code });
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(controlPort, controlHost, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : controlPort;
  const controlUrl = `http://${controlHost}:${actualPort}`;

  const infoFile = daemonInfoPath(dir);
  const info = {
    pid: process.pid,
    workerInstanceId: jobService.workerInstanceId,
    host: controlHost,
    port: actualPort,
    url: controlUrl,
    token: controlToken,
    dataDir: dir,
    startedAt: now(),
  };

  if (options.attachWebServer) {
    webServer = await options.attachWebServer(jobService);
    if (webServer?.url) info.webMcpUrl = webServer.url;
  }

  await atomicJSON(infoFile, info);

  async function close({ abortActive = false } = {}) {
    if (closing) return;
    closing = true;
    try {
      const current = await readJSON(infoFile, null);
      if (current && current.pid === process.pid && current.workerInstanceId === jobService.workerInstanceId) {
        await fs.rm(infoFile, { force: true });
      }
    } catch {}
    if (webServer?.close) {
      await webServer.close().catch(() => {});
    }
    await jobService.dispose({ abortActive });
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return {
    dir,
    store,
    jobService,
    controlUrl,
    controlPort: actualPort,
    controlToken,
    recovered,
    webServer,
    info,
    close,
  };
}

/**
 * Local loopback client used by AGY stdio adapter (`codex-server.mjs`) and operator CLI
 * to communicate with the standalone local `job-daemon` when running.
 */
export class DaemonClient {
  constructor({ url, token, pid, dataDir }) {
    this.url = url;
    this.token = token;
    this.pid = pid;
    this.dataDir = dataDir;
  }

  static async connect(dataDir, { timeoutMs = 1500 } = {}) {
    const info = await readJSON(daemonInfoPath(dataDir), null);
    if (!info || !info.url || !info.token || !info.pid) return null;
    if (ownerExited(info.pid)) return null;
    const client = new DaemonClient(info);
    try {
      const health = await client.health({ timeoutMs });
      if (!health?.ok) return null;
      return client;
    } catch {
      return null;
    }
  }

  async #request(method, pathname, body, { timeoutMs = 60_000 } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("Local daemon request timed out")), timeoutMs);
    timer.unref?.();
    try {
      const res = await fetch(`${this.url}${pathname}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
      });
      const text = await res.text();
      let json = {};
      try {
        json = text ? JSON.parse(text) : {};
      } catch {
        json = { error: text };
      }
      if (!res.ok) {
        const err = new Error(json.error || `Local daemon HTTP ${res.status}`);
        err.code = json.code;
        err.statusCode = res.status;
        throw err;
      }
      return json;
    } finally {
      clearTimeout(timer);
    }
  }

  health(opts) {
    return this.#request("GET", "/local/health", undefined, opts);
  }

  getController() {
    return this.#request("GET", "/local/controller");
  }

  setController(activeController) {
    return this.#request("POST", "/local/controller", { activeController });
  }

  submitJob(payload) {
    return this.#request("POST", "/local/jobs/submit", payload);
  }

  getJob(jobId) {
    return this.#request("GET", `/local/jobs/${encodeURIComponent(jobId)}`);
  }

  waitForJob(jobId, waitMs = 5000) {
    return this.#request("POST", "/local/jobs/wait", { jobId, waitMs }, { timeoutMs: waitMs + 10_000 });
  }

  cancelJob(payload) {
    return this.#request("POST", "/local/jobs/cancel", payload);
  }

  handoffJob(payload) {
    return this.#request("POST", "/local/jobs/handoff", payload);
  }

  shutdown({ abortActive = false } = {}) {
    return this.#request("POST", "/local/shutdown", { abortActive });
  }
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const argVal = (flag) => {
    const idx = argv.indexOf(flag);
    return idx >= 0 ? argv[idx + 1] : undefined;
  };
  const dataDir = dataDirectory(argv);
  const controlPort = argVal("--control-port") ? Number(argVal("--control-port")) : 0;
  const enableWebMcp = argv.includes("--enable-web-mcp") || argv.includes("--web-mcp");
  const webHost = argVal("--web-host") || "127.0.0.1";
  const webPort = argVal("--web-port") ? Number(argVal("--web-port")) : 8787;
  const allowExternalBind = argv.includes("--allow-external-bind");
  const publicBaseUrl = argVal("--public-base-url");

  let attachWebServer;
  if (enableWebMcp) {
    const { startHttpMcpServer } = await import("./http-mcp.mjs");
    attachWebServer = async (jobService) =>
      startHttpMcpServer({
        dataDir,
        jobService,
        host: webHost,
        port: webPort,
        allowExternalBind,
        publicBaseUrl,
      });
  }

  const daemon = await startJobDaemon({
    dataDir,
    controlPort,
    attachWebServer,
  });

  console.log(
    JSON.stringify({
      event: "job_daemon_started",
      pid: process.pid,
      dataDir: daemon.dir,
      controlUrl: daemon.controlUrl,
      recoveredOnStartup: daemon.recovered,
      webMcpEnabled: Boolean(daemon.webServer),
      ...(daemon.webServer?.url ? { webMcpUrl: daemon.webServer.url } : {}),
    })
  );

  const onSignal = () => {
    void daemon.close({ abortActive: false }).finally(() => process.exit(0));
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
}
