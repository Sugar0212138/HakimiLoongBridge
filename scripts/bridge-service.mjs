#!/usr/bin/env node
/**
 * Local operator CLI for managing the independent Codex background job service,
 * project whitelist, web MCP tokens, controller handoffs, and job inspection.
 *
 * Usage:
 *   node scripts/bridge-service.mjs start [--data-dir <dir>] [--web-mcp] [--web-port 8787] [--public-base-url https://...]
 *   node scripts/bridge-service.mjs register-project --id <project_id> --root <dir> [--marker <file>] [--marker-text <text>] [--allow-workspace-write | --read-only] [--data-dir <dir>]
 *   node scripts/bridge-service.mjs list-projects [--data-dir <dir>]
 *   node scripts/bridge-service.mjs remove-project --id <project_id> [--data-dir <dir>]
 *   node scripts/bridge-service.mjs issue-token --caller <id> --projects <p1,p2> [--label <text>] [--data-dir <dir>]
 *   node scripts/bridge-service.mjs list-tokens [--data-dir <dir>]
 *   node scripts/bridge-service.mjs revoke-token --id <token_id_or_caller> [--all] [--data-dir <dir>]
 *   node scripts/bridge-service.mjs status [--job <job_id>] [--data-dir <dir>]
 *   node scripts/bridge-service.mjs handoff --job <job_id> --to <agy|gemini-web|local-cli> --confirm <operator_name> [--reason <text>] [--data-dir <dir>]
 *   node scripts/bridge-service.mjs cancel --job <job_id> [--reason <text>] [--data-dir <dir>]
 */
import path from "node:path";
import { Storage, dataDirectory } from "../src/backend/storage.mjs";
import { ACTIVE_CONTROLLER_ENUM } from "../src/shared/schemas.mjs";
import { ProjectRegistry } from "../src/backend/project-registry.mjs";
import { WebAuthStore } from "../src/backend/web-auth.mjs";
import { JobService } from "../src/backend/job-service.mjs";
import { DaemonClient, startJobDaemon } from "../src/backend/job-daemon.mjs";
import { startHttpMcpServer } from "../src/backend/http-mcp.mjs";

const argv = process.argv.slice(2);
const cmd = argv[0];

function flagVal(name) {
  const idx = argv.indexOf(name);
  return idx >= 0 ? argv[idx + 1] : undefined;
}

const dataDir = dataDirectory(argv);

async function main() {
  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(
      [
        "agy-codex-bridge independent job service CLI",
        "Commands:",
        "  start             Start standalone local job daemon (add --web-mcp for loopback Streamable HTTP MCP)",
        "  register-project  Register a whitelisted project ID -> local directory",
        "                    --id ID --root DIR [--allow-workspace-write | --read-only]",
        "                    New projects default to read-only. Existing roots keep omitted restrictions.",
        "  list-projects     List registered projects",
        "  remove-project    Remove a project from whitelist",
        "  issue-token       Issue a revocable Bearer token for a remote caller",
        "  list-tokens       List web tokens (hashes omitted)",
        "  revoke-token      Revoke a token (--id <id|caller> or --all)",
        "  status            Show daemon health and job status (--job <job_id>)",
        "  controller        Get or switch activeController (agy | gemini)",
        "  handoff           Explicitly transfer task controller (--job <id> --to <agy|gemini-web> --confirm <name>)",
        "  cancel            Cancel an active job (--job <job_id>)",
      ].join("\n")
    );
    return;
  }

  if (cmd === "register-project") {
    const id = flagVal("--id");
    const rootDir = flagVal("--root");
    if (!id || !rootDir) throw new Error("--id and --root are required");
    const write = argv.includes("--allow-workspace-write");
    const readOnly = argv.includes("--read-only");
    if (write && readOnly) throw new Error("Choose either --allow-workspace-write or --read-only");
    const reg = new ProjectRegistry(dataDir);
    const entry = await reg.register({
      id,
      rootDir: path.resolve(rootDir),
      description: flagVal("--description"),
      markerFile: flagVal("--marker"),
      expectedMarkerText: flagVal("--marker-text"),
      allowedSandboxes: write ? ["read-only","workspace-write"] : readOnly ? ["read-only"] : undefined,
    });
    console.log(JSON.stringify({ registered: true, project: entry }, null, 2));
    return;
  }

  if (cmd === "list-projects") {
    const reg = new ProjectRegistry(dataDir);
    console.log(JSON.stringify({ projects: await reg.list() }, null, 2));
    return;
  }

  if (cmd === "remove-project") {
    const id = flagVal("--id");
    if (!id) throw new Error("--id is required");
    const reg = new ProjectRegistry(dataDir);
    console.log(JSON.stringify({ removed: await reg.remove(id), id }, null, 2));
    return;
  }

  if (cmd === "issue-token") {
    const callerId = flagVal("--caller");
    const projectsRaw = flagVal("--projects") || "";
    const allowedProjects = projectsRaw.split(",").map((s) => s.trim()).filter(Boolean);
    if (!callerId || allowedProjects.length === 0) {
      throw new Error("--caller and --projects (comma-separated project IDs) are required");
    }
    const auth = new WebAuthStore(dataDir);
    const issued = await auth.issueToken({
      callerId,
      label: flagVal("--label") || "",
      allowedProjects,
    });
    console.log(
      JSON.stringify(
        {
          warning: "Copy this token now; only its SHA-256 hash is persisted on disk.",
          token: issued.token,
          record: issued.record,
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === "list-tokens") {
    const auth = new WebAuthStore(dataDir);
    console.log(JSON.stringify({ tokens: await auth.listTokens() }, null, 2));
    return;
  }

  if (cmd === "revoke-token") {
    const auth = new WebAuthStore(dataDir);
    if (argv.includes("--all")) {
      console.log(JSON.stringify({ revokedCount: await auth.revokeAll() }, null, 2));
      return;
    }
    const id = flagVal("--id");
    if (!id) throw new Error("--id <token_id_or_caller> or --all is required");
    console.log(JSON.stringify({ revokedCount: await auth.revokeToken(id), id }, null, 2));
    return;
  }

  if (cmd === "status") {
    const jobId = flagVal("--job");
    const client = await DaemonClient.connect(dataDir);
    const daemonHealth = client ? await client.health().catch(() => null) : null;
    const svc = new JobService(dataDir, { autoStart: false });
    if (jobId) {
      const job = await svc.getJobForAgy(jobId);
      if (!job) throw new Error(`Job not found: ${jobId}`);
      console.log(JSON.stringify({ daemon: daemonHealth, job }, null, 2));
    } else {
      const jobs = await svc.listJobs({ limit: 30 });
      console.log(
        JSON.stringify(
          {
            daemon: daemonHealth || { running: false },
            jobs: jobs.map((j) => ({
              jobId: j.jobId,
              status: j.status,
              source: j.source,
              controller: j.controller,
              projectId: j.projectId,
              codexSessionId: j.codexSessionId,
              executionCount: j.executionCount,
              exitCode: j.exitCode,
              updatedAt: j.updatedAt,
            })),
          },
          null,
          2
        )
      );
    }
    return;
  }

  if (cmd === "controller") {
    const nextArg = argv[1] && !argv[1].startsWith("--") ? argv[1] : flagVal("--set");
    const client = await DaemonClient.connect(dataDir);
    if (nextArg) {
      const next = ACTIVE_CONTROLLER_ENUM.parse(nextArg);
      if (client) {
        const res = await client.setController(next);
        console.log(JSON.stringify({ updated: true, via: "local-daemon", ...res }, null, 2));
      } else {
        const store = new Storage(dataDir);
        const updated = await store.updateSettings({ activeController: next });
        console.log(JSON.stringify({ updated: true, via: "settings-file", activeController: updated.activeController, revision: updated.revision }, null, 2));
      }
    } else {
      if (client) {
        const res = await client.getController();
        console.log(JSON.stringify({ via: "local-daemon", ...res }, null, 2));
      } else {
        const store = new Storage(dataDir);
        const live = await store.settings();
        console.log(JSON.stringify({ via: "settings-file", activeController: live.activeController, revision: live.revision }, null, 2));
      }
    }
    return;
  }

  if (cmd === "handoff") {
    const jobId = flagVal("--job");
    const toController = flagVal("--to");
    const confirmedBy = flagVal("--confirm");
    const reason = flagVal("--reason");
    if (!jobId || !toController || !confirmedBy) {
      throw new Error("--job, --to <agy|gemini-web|local-cli>, and --confirm <operator_name> are required");
    }
    const client = await DaemonClient.connect(dataDir);
    if (client) {
      const res = await client.handoffJob({ jobId, toController, confirmedBy, reason });
      console.log(JSON.stringify(res, null, 2));
    } else {
      const svc = new JobService(dataDir, { autoStart: false });
      const res = await svc.handoffController({ jobId, toController, confirmedBy, reason });
      console.log(JSON.stringify(res, null, 2));
    }
    return;
  }

  if (cmd === "cancel") {
    const jobId = flagVal("--job");
    if (!jobId) throw new Error("--job is required");
    const reason = flagVal("--reason") || "Cancelled by local operator";
    const client = await DaemonClient.connect(dataDir);
    if (client) {
      const res = await client.cancelJob({ jobId, reason, isLocalAdmin: true });
      console.log(JSON.stringify(res, null, 2));
    } else {
      const svc = new JobService(dataDir, { autoStart: false });
      const res = await svc.cancelJob(jobId, { reason, isLocalAdmin: true });
      console.log(JSON.stringify(res, null, 2));
    }
    return;
  }

  if (cmd === "start") {
    const enableWebMcp = argv.includes("--web-mcp") || argv.includes("--enable-web-mcp");
    const webHost = flagVal("--web-host") || "127.0.0.1";
    const webPort = flagVal("--web-port") ? Number(flagVal("--web-port")) : 8787;
    const allowExternalBind = argv.includes("--allow-external-bind");
    const publicBaseUrl = flagVal("--public-base-url");
    const controlPort = flagVal("--control-port") ? Number(flagVal("--control-port")) : 0;

    const daemon = await startJobDaemon({
      dataDir,
      controlPort,
      attachWebServer: enableWebMcp
        ? (jobService) =>
            startHttpMcpServer({
              dataDir,
              jobService,
              host: webHost,
              port: webPort,
              allowExternalBind,
              publicBaseUrl,
            })
        : undefined,
    });

    console.log(
      JSON.stringify({
        event: "bridge_service_started",
        pid: process.pid,
        dataDir: daemon.dir,
        controlUrl: daemon.controlUrl,
        recoveredOnStartup: daemon.recovered,
        webMcpEnabled: Boolean(daemon.webServer),
        ...(daemon.webServer?.url ? { webMcpUrl: daemon.webServer.url } : {}),
      })
    );
    if (daemon.webServer?.oauthConsentCode) {
      console.error(`[local-only] OAuth consent code: ${daemon.webServer.oauthConsentCode}`);
    }

    const onSignal = () => {
      void daemon.close({ abortActive: false }).finally(() => process.exit(0));
    };
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
    return;
  }

  throw new Error(`Unknown command: ${cmd}`);
}

main().catch((err) => {
  console.error(err?.message || String(err));
  process.exit(1);
});
