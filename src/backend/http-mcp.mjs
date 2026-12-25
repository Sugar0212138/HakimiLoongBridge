import crypto from "node:crypto";
import http from "node:http";
import path from "node:path";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { JobService } from "./job-service.mjs";
import { assertActiveController } from "./controller-gate.mjs";
import { accessProject, harnessCapabilities } from "./harness-profile.mjs";
import { accountTool } from "./harness-budget.mjs";
import { registerHarnessTools } from "./harness-tools.mjs";
import { assertReviewTool, recordResultRead } from "./web-results.mjs";
import { WebAuthStore } from "./web-auth.mjs";
import { redactError } from "./redactor.mjs";
import { dataDirectory, isMain } from "./storage.mjs";
import { LiteratureQuerySchema } from "../shared/schemas.mjs";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

const SubmitTaskInputSchema = z
  .object({
    project_id: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/, "project_id must be a registered identifier (no paths)"),
    request_id: z.string().trim().min(1).max(160),
    dispatch_key: z.string().regex(/^[A-Za-z0-9_-]{1,160}$/).optional(),
    literature: LiteratureQuerySchema.optional(),
    goal: z.string().trim().min(1).max(4000),
    constraints: z.array(z.string().trim().min(1).max(600)).max(30).optional().default([]),
    acceptance_criteria: z.array(z.string().trim().min(1).max(600)).max(30).optional().default([]),
    resume_session_id: z.string().trim().min(1).max(160).optional()
      .describe("For resume, echo the exact Bridge-selected codex_session_id for this project. Omit only for a new session. Never use last or retry as new."),
  })
  .strict();

const GetTaskInputSchema = z
  .object({
    job_id: z.string().trim().min(1).max(160),
  })
  .strict();

function isLoopbackHost(host) {
  return LOOPBACK_HOSTS.has(String(host || "").trim().toLowerCase());
}

function textResult(payload) {
  return { content: [{ type: "text", text: JSON.stringify(payload) }], structuredContent: payload };
}

function payloadBytes(reply) {
  return Buffer.byteLength(JSON.stringify(reply), "utf8");
}

function escapeHtml(s) {
  return String(s || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function readRawBody(req, maxBytes = 512 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error("Request body too large");
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

// Legacy credentials see three tools until a local project/caller grant exists.
// Discovery is advisory. Each call checks the grant for its actual project.
export function createWebMcpServer({ jobService, principal, rawToken, capabilities, verify }) {
  const server = new McpServer({ name: "agy-codex-bridge-web", version: "0.5.0" });
  const extraSecrets = rawToken ? [rawToken] : [];
  const countTool = async (projectId,tool,reply) => {
    if (!capabilities?.size || !projectId) return;
    const ctx = await accessProject(jobService,principal,projectId).catch(()=>null);
    if (ctx) await accountTool(ctx,tool,payloadBytes(reply));
  };

  server.registerTool(
    "submit_task",
    {
      description:
        "Submit one read-only Codex task. Echo the Bridge-issued project_id, request_id, dispatch_key and any resume_session_id exactly. Identical retries return the first job_id. Never fall back to a new session on error. Return the job_id and let Bridge track it locally. Do not poll. Use get_task_status for explicit queries or handoff, get_task_result when ready. For evidence, supply literature.pdf (project-relative), optionally pages, section or keywords.",
      inputSchema: SubmitTaskInputSchema,
    },
    async (args) => {
      try {
        // Entrypoint A gate: checked AFTER Bearer auth & input validation, BEFORE enqueue.
        // Determined strictly by this HTTP MCP entrypoint ("gemini"), never trusting request payload.
        await assertActiveController(jobService.store, "gemini");
        await assertReviewTool(jobService.dir,principal.id,"submit_task",args);
        const outcome = await jobService.submitTask({
          source: "gemini-web",
          callerId: principal.id,
          principal,
          project_id: args.project_id,
          request_id: args.request_id,
          dispatch_key: args.dispatch_key,
          literature: args.literature,
          goal: args.goal,
          constraints: args.constraints,
          acceptance_criteria: args.acceptance_criteria,
          resume_session_id: args.resume_session_id,
          sandbox: "read-only",
        });
        const payload = {
          job_id: outcome.job.jobId,
          request_id: args.request_id,
          ...(outcome.job.dispatchKey && { dispatch_key: outcome.job.dispatchKey }),
          project_id: outcome.job.projectId,
          status: outcome.job.status,
          deduplicated: outcome.deduplicated,
          source: outcome.job.source,
          controller: outcome.job.controller,
          created_at: outcome.job.createdAt,
          execution_count: outcome.job.executionCount,
          codex_session_id: outcome.job.codexSessionId || null,
          ...(outcome.job.longTask && { long_task:outcome.job.longTask }),
        };
        const reply = textResult(payload);
        await countTool(outcome.job.projectId,"submit_task",reply);
        await jobService.auditRemote({
          payloadBytes: payloadBytes(reply),
          callerId: principal.id,
          method: "MCP",
          tool: "submit_task",
          projectId: outcome.job.projectId,
          jobId: outcome.job.jobId,
          status: "ok",
          detail: outcome.deduplicated ? "deduplicated" : "queued",
        });
        return reply;
      } catch (err) {
        const safeMsg = redactError(err?.message || "Task submission rejected", { extraSecrets });
        await jobService.recordWebRejection(args, principal, err?.code).catch(() => {});
        await jobService.auditRemote({
          callerId: principal.id,
          method: "MCP",
          tool: "submit_task",
          projectId: args.project_id,
          status: err?.code === "FORBIDDEN" || err?.code === "CONTROLLER_INACTIVE" ? "denied" : "error",
          detail: safeMsg,
        });
        throw new Error(safeMsg);
      }
    }
  );

  server.registerTool(
    "get_task_status",
    {
      description:
        "Check the current stage, timestamps, and whether human action is needed for an authorized job_id. Never spawns Codex.",
      inputSchema: GetTaskInputSchema,
    },
    async (args) => {
      try {
        await assertReviewTool(jobService.dir,principal.id,"get_task_status",args);
        const status = await jobService.getTaskStatusForRemote(args.job_id, principal);
        const reply = textResult(status);
        await countTool(status.project_id,"get_task_status",reply);
        await jobService.auditRemote({
          payloadBytes: payloadBytes(reply),
          callerId: principal.id,
          method: "MCP",
          tool: "get_task_status",
          projectId: status.project_id,
          jobId: status.job_id,
          status: "ok",
          detail: status.status,
        });
        return reply;
      } catch (err) {
        const safeMsg = redactError(err?.message || "Access denied", { extraSecrets });
        await jobService.auditRemote({
          callerId: principal.id,
          method: "MCP",
          tool: "get_task_status",
          jobId: args.job_id,
          status: "denied",
          detail: safeMsg,
        });
        throw new Error(safeMsg);
      }
    }
  );

  server.registerTool(
    "get_task_result",
    {
      description:
        "Fetch the result or literature evidence packet. Only if needed, use read.page (1-based) or read.section for one supplementary page from this job's same PDF version. Select image for equations, tables and figures.",
      inputSchema: GetTaskInputSchema.extend({
        read: z.object({
          page: z.number().int().positive().optional(),
          section: z.string().trim().min(1).max(120).optional(),
          format: z.enum(["text", "image"]).default("text"),
        }).strict().refine(r => r.page || r.section, "Expected a page or a section").optional(),
      }),
    },
    async (args) => {
      try {
        await assertReviewTool(jobService.dir,principal.id,"get_task_result",args);
        const result = await jobService.getTaskResultForRemote(args.job_id, principal);
        let reply = textResult(result);
        if (args.read) {
          const page = await jobService.readPaperForRemote(args.job_id, principal, args.read);
          reply = { content: [{ type: "text", text: JSON.stringify(page.meta) }, page.content] };
        }
        if (verify && !(await verify())) throw Error("项目访问授权已失效");
        await countTool(result.project_id,"get_task_result",reply);
        if (!args.read) await recordResultRead(jobService.dir,principal.id,result);
        await jobService.auditRemote({
          payloadBytes: payloadBytes(reply),
          callerId: principal.id,
          method: "MCP",
          tool: "get_task_result",
          projectId: result.project_id,
          jobId: result.job_id,
          status: "ok",
          detail: result.evidence ? `evidence:${args.read ? "reread" : "packet"}` :
            result.completed ? `completed:${result.status}` : `pending:${result.status}`,
        });
        return reply;
      } catch (err) {
        const safeMsg = redactError(err?.message || "Access denied", { extraSecrets });
        await jobService.auditRemote({
          callerId: principal.id,
          method: "MCP",
          tool: "get_task_result",
          jobId: args.job_id,
          status: "denied",
          detail: safeMsg,
        });
        throw new Error(safeMsg);
      }
    }
  );

  registerHarnessTools(server,{jobService,principal,rawToken,capabilities,verify});
  return server;
}

/**
 * Start the Streamable HTTP MCP server sharing the local JobService.
 * - Defaults to 127.0.0.1 loopback only; external access is OFF by default.
 * - Refuses non-loopback host unless `allowExternalBind: true` is explicitly passed.
 * - Supports Bearer tokens (`WebAuthStore`) and OAuth 2.1 PKCE (S256) + RFC 7591 DCR gated by local consent code.
 */
export async function startHttpMcpServer(options = {}) {
  const dir = path.resolve(options.dataDir || dataDirectory());
  const host = options.host || "127.0.0.1";
  const port = options.port ?? 0;
  const allowExternalBind = Boolean(options.allowExternalBind);

  if (!isLoopbackHost(host) && !allowExternalBind) {
    throw new Error(
      `Refusing to bind Web MCP server on non-loopback host "${host}". External access is disabled by default; bind to 127.0.0.1 behind an explicitly approved HTTPS reverse proxy/tunnel or pass allowExternalBind: true.`
    );
  }

  const authStore = options.authStore || new WebAuthStore(dir);
  const ownedJobService = !options.jobService;
  const jobService = options.jobService || new JobService(dir, options);
  if (ownedJobService) {
    await jobService.recoverOnStartup();
  }

  const oauthConsentCode = options.oauthConsentCode || crypto.randomBytes(12).toString("hex");
  const oauthDefaultProjects = options.oauthDefaultProjects || null;

  const allowedHostnames = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
  let configuredPublicBase = null;
  if (options.publicBaseUrl) {
    const parsed = new URL(options.publicBaseUrl);
    if (parsed.protocol !== "https:" && !isLoopbackHost(parsed.hostname)) {
      throw new Error("publicBaseUrl must use https:// for any non-loopback hostname");
    }
    configuredPublicBase = parsed.origin;
    allowedHostnames.add(parsed.hostname.toLowerCase());
  }
  for (const h of options.allowedHosts || []) {
    allowedHostnames.add(String(h).trim().toLowerCase());
  }

  let actualPort = port;
  const resolveBaseUrl = () => configuredPublicBase || `http://${host}:${actualPort}`;

  const server = http.createServer(async (req, res) => {
    try {
      const hostHeader = String(req.headers.host || "").trim();
      if (hostHeader) {
        const hostname = hostHeader.startsWith("[")
          ? hostHeader.slice(0, hostHeader.indexOf("]") + 1).toLowerCase()
          : hostHeader.split(":")[0].toLowerCase();
        if (!allowedHostnames.has(hostname)) {
          return sendJson(res, 403, { error: "Host header rejected (DNS rebinding guard)" });
        }
      }

      const url = new URL(req.url || "/", resolveBaseUrl());
      const pathname = url.pathname;
      const baseUrl = resolveBaseUrl();

      // Minimal liveness endpoint (exposes zero secrets, paths, projects, or jobs)
      if (req.method === "GET" && pathname === "/healthz") {
        return sendJson(res, 200, {
          ok: true,
          transport: "streamable-http",
          mode: "read-only",
          loopbackOnly: isLoopbackHost(host),
        });
      }

      // RFC 9728 OAuth Protected Resource Metadata (root and /mcp path-suffixed)
      if (
        req.method === "GET" &&
        (pathname === "/.well-known/oauth-protected-resource" ||
          pathname === "/.well-known/oauth-protected-resource/mcp")
      ) {
        return sendJson(res, 200, {
          resource: `${baseUrl}/mcp`,
          authorization_servers: [baseUrl],
          bearer_methods_supported: ["header"],
          scopes_supported: ["mcp:read"],
        });
      }

      // RFC 8414 OAuth Authorization Server Metadata (+ /mcp and OIDC discovery aliases)
      if (
        req.method === "GET" &&
        (pathname === "/.well-known/oauth-authorization-server" ||
          pathname === "/.well-known/oauth-authorization-server/mcp" ||
          pathname === "/.well-known/openid-configuration")
      ) {
        return sendJson(res, 200, {
          issuer: baseUrl,
          authorization_endpoint: `${baseUrl}/oauth/authorize`,
          token_endpoint: `${baseUrl}/oauth/token`,
          registration_endpoint: `${baseUrl}/oauth/register`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
          scopes_supported: ["mcp:read"],
        });
      }

      // RFC 7591 Dynamic Client Registration
      if (req.method === "POST" && pathname === "/oauth/register") {
        const raw = await readRawBody(req);
        const body = raw ? JSON.parse(raw) : {};
        const client = await authStore.registerOAuthClient(body);
        return sendJson(res, 201, client);
      }

      // OAuth 2.1 Authorization Endpoint (requires local user consent code!)
      if (pathname === "/oauth/authorize" && req.method === "GET") {
        const clientId = url.searchParams.get("client_id") || "";
        const redirectUri = url.searchParams.get("redirect_uri") || "";
        const state = url.searchParams.get("state") || "";
        const codeChallenge = url.searchParams.get("code_challenge") || "";
        const codeChallengeMethod = url.searchParams.get("code_challenge_method") || "";
        const client = await authStore.getOAuthClient(clientId);
        if (!client || !client.redirect_uris.includes(redirectUri) || codeChallengeMethod !== "S256") {
          return sendJson(res, 400, { error: "invalid_request", error_description: "Invalid OAuth authorize parameters" });
        }
        const html = `<!doctype html><html><head><meta charset="utf-8"><title>Codex Bridge Local Consent</title></head>
<body style="font-family:system-ui,sans-serif;max-width:520px;margin:40px auto;padding:16px">
<h2>Authorize Remote MCP Client (Read-Only)</h2>
<p>Client: <strong>${escapeHtml(client.client_name)}</strong> (${escapeHtml(client.client_id)})</p>
<form method="POST" action="/oauth/authorize">
  <input type="hidden" name="client_id" value="${escapeHtml(clientId)}" />
  <input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}" />
  <input type="hidden" name="state" value="${escapeHtml(state)}" />
  <input type="hidden" name="code_challenge" value="${escapeHtml(codeChallenge)}" />
  <input type="hidden" name="code_challenge_method" value="${escapeHtml(codeChallengeMethod)}" />
  <label>Allowed project_id (comma-separated, leave blank for registered defaults):<br><input name="projects" placeholder="bridge-smoke" style="width:100%" value="${escapeHtml(
    oauthDefaultProjects ? oauthDefaultProjects.join(",") : ""
  )}" /></label><br><br>
  <label>Local terminal consent code:<br><input name="consent_code" type="password" style="width:100%" required /></label><br><br>
  <button type="submit">Approve Read-Only Access</button>
</form></body></html>`;
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        return res.end(html);
      }

      if (pathname === "/oauth/authorize" && req.method === "POST") {
        const raw = await readRawBody(req);
        const contentType = String(req.headers["content-type"] || "");
        const params = contentType.includes("application/json")
          ? JSON.parse(raw || "{}")
          : Object.fromEntries(new URLSearchParams(raw).entries());

        const registeredProjects = (await jobService.projects.list()).map((p) => p.id);
        const requestedProjects = String(params.projects || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const allowedProjects = requestedProjects.length
          ? requestedProjects.filter((id) => registeredProjects.includes(id))
          : oauthDefaultProjects || registeredProjects;
        if (allowedProjects.length === 0) {
          return sendJson(res, 400, { error: "invalid_scope", error_description: "No valid registered projects selected" });
        }

        const code = await authStore.createAuthorizationCode({
          clientId: params.client_id,
          redirectUri: params.redirect_uri,
          codeChallenge: params.code_challenge,
          codeChallengeMethod: params.code_challenge_method,
          callerId: params.caller_id,
          allowedProjects,
          consentCode: params.consent_code,
          expectedConsentCode: oauthConsentCode,
        });
        const redirect = new URL(params.redirect_uri);
        redirect.searchParams.set("code", code);
        if (params.state) redirect.searchParams.set("state", params.state);
        res.writeHead(302, { Location: redirect.toString(), "Cache-Control": "no-store" });
        return res.end();
      }

      if (pathname === "/oauth/token" && req.method === "POST") {
        const raw = await readRawBody(req);
        const contentType = String(req.headers["content-type"] || "");
        const params = contentType.includes("application/json")
          ? JSON.parse(raw || "{}")
          : Object.fromEntries(new URLSearchParams(raw).entries());
        if (params.grant_type !== "authorization_code") {
          return sendJson(res, 400, { error: "unsupported_grant_type" });
        }
        let clientId = params.client_id;
        if (!clientId && String(req.headers.authorization || "").startsWith("Basic ")) {
          try {
            const decoded = Buffer.from(String(req.headers.authorization).slice(6).trim(), "base64").toString("utf8");
            clientId = decoded.split(":")[0];
          } catch {}
        }
        const tokenResp = await authStore.exchangeAuthorizationCode({
          code: params.code,
          clientId,
          redirectUri: params.redirect_uri,
          codeVerifier: params.code_verifier,
        });
        return sendJson(res, 200, tokenResp);
      }

      // ---- Streamable HTTP MCP Endpoint (/mcp) ----
      if (pathname === "/mcp") {
        const authHeader = String(req.headers.authorization || "");
        const rawToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
        const principal = await authStore.verifyBearer(rawToken);
        if (!principal) {
          await jobService.auditRemote({
            method: req.method || "POST",
            status: "denied",
            statusCode: 401,
            detail: rawToken ? "invalid_or_revoked_bearer_token" : "missing_bearer_token",
          });
          return sendJson(
            res,
            401,
            { error: "Unauthorized" },
            {
              "WWW-Authenticate": `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource"`,
            }
          );
        }

        if (req.method === "GET" || req.method === "DELETE") {
          // Stateless Streamable HTTP: no persistent standalone GET SSE or server-side sessions
          return sendJson(res, 405, {
            jsonrpc: "2.0",
            error: { code: -32000, message: "Method not allowed in stateless Streamable HTTP mode" },
            id: null,
          });
        }

        if (req.method !== "POST") {
          return sendJson(res, 405, { error: "Method not allowed" });
        }

        const capabilities = await harnessCapabilities(jobService,principal).catch(() => new Set());
        const mcpServer = createWebMcpServer({ jobService, principal, rawToken, capabilities,
          verify:async () => (await authStore.verifyBearer(rawToken))?.tokenId === principal.tokenId });
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });
        res.once("close", () => {
          void transport.close().catch(() => {});
          void mcpServer.close().catch(() => {});
        });
        await mcpServer.connect(transport);
        req.auth = {
          token: "[REDACTED]",
          clientId: principal.id,
          scopes: ["mcp:read"],
          extra: { principal },
        };
        await transport.handleRequest(req, res);
        return;
      }

      return sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      const code =
        err?.code === "ACCESS_DENIED" ? 403 : err?.statusCode || 400;
      const safe = redactError(err?.message || "Bad request");
      if (!res.headersSent) {
        return sendJson(res, code, { error: safe });
      }
      try { res.end(); } catch {}
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  actualPort = typeof addr === "object" && addr ? addr.port : port;
  const localUrl = `http://${host}:${actualPort}/mcp`;

  return {
    host,
    port: actualPort,
    url: localUrl,
    baseUrl: resolveBaseUrl(),
    oauthConsentCode,
    authStore,
    jobService,
    server,
    async close({ abortActive = false } = {}) {
      await new Promise((resolve) => server.close(() => resolve()));
      if (ownedJobService) {
        await jobService.dispose({ abortActive });
      }
    },
  };
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const argVal = (flag) => {
    const idx = argv.indexOf(flag);
    return idx >= 0 ? argv[idx + 1] : undefined;
  };
  const dataDir = dataDirectory(argv);
  const host = argVal("--host") || "127.0.0.1";
  const port = argVal("--port") ? Number(argVal("--port")) : 8787;
  const allowExternalBind = argv.includes("--allow-external-bind");
  const publicBaseUrl = argVal("--public-base-url");

  const srv = await startHttpMcpServer({
    dataDir,
    host,
    port,
    allowExternalBind,
    publicBaseUrl,
  });

  console.log(
    JSON.stringify({
      event: "http_mcp_started",
      pid: process.pid,
      dataDir,
      mcpUrl: srv.url,
      baseUrl: srv.baseUrl,
      loopbackOnly: isLoopbackHost(srv.host),
      oauthConsentCodeHint: "Printed locally on stderr only; never share publicly.",
    })
  );
  console.error(`[local-only] OAuth consent code for this session: ${srv.oauthConsentCode}`);

  const onSignal = () => {
    void srv.close({ abortActive: false }).finally(() => process.exit(0));
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
}
