import crypto from "node:crypto";
import path from "node:path";
import { atomicJSON, now, readJSON, withLock } from "./storage.mjs";

const TOKEN_PREFIX = "brg_";
const MAX_OAUTH_CLIENTS = 50;
const MAX_REDIRECT_URIS = 10;
const AUTH_CODE_TTL_MS = 5 * 60 * 1000;

function sha256Hex(text) {
  return crypto.createHash("sha256").update(String(text)).digest("hex");
}

function sha256Base64Url(text) {
  return crypto.createHash("sha256").update(String(text)).digest("base64url");
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function isAllowedRedirectUri(uri) {
  try {
    const parsed = new URL(uri);
    if (parsed.protocol === "https:") return true;
    if (
      parsed.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname.toLowerCase())
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Token and OAuth 2.1 (PKCE S256 + RFC 7591 DCR) store for the remote HTTP MCP server.
 * Persists ONLY SHA-256 token hashes on disk (${DATA_DIR}/web-auth.json), never plaintext tokens.
 */
export class WebAuthStore {
  constructor(dataDir) {
    this.dir = path.resolve(dataDir);
    this.file = path.join(this.dir, "web-auth.json");
    this.authCodes = new Map(); // code -> { clientId, redirectUri, codeChallenge, callerId, allowedProjects, canReadCrossEntryProjects, expiresAt }
  }

  async readState() {
    const raw = await readJSON(this.file, { tokens: [], oauthClients: [] });
    return {
      tokens: Array.isArray(raw?.tokens) ? raw.tokens : [],
      oauthClients: Array.isArray(raw?.oauthClients) ? raw.oauthClients : [],
    };
  }

  async issueToken({
    callerId,
    label = "",
    allowedProjects = [],
    canReadCrossEntryProjects,
    expiresInSeconds,
  }) {
    const cleanCaller = String(callerId || "").trim();
    if (!cleanCaller || !/^[a-zA-Z0-9._:@-]{1,120}$/.test(cleanCaller)) {
      throw new Error("Invalid callerId for web auth token");
    }
    const projects = [...new Set((allowedProjects || []).map((p) => String(p).trim()).filter(Boolean))];
    if (projects.length === 0) {
      throw new Error("At least one allowed project ID is required when issuing a web token");
    }
    const crossRead =
      canReadCrossEntryProjects !== undefined
        ? [...new Set((canReadCrossEntryProjects || []).map((p) => String(p).trim()).filter(Boolean))]
        : [...projects];

    const token = TOKEN_PREFIX + crypto.randomBytes(24).toString("base64url");
    const tokenHash = sha256Hex(token);
    const stamp = now();
    const expiresAt =
      typeof expiresInSeconds === "number" && expiresInSeconds > 0
        ? new Date(Date.now() + expiresInSeconds * 1000).toISOString()
        : undefined;

    const record = {
      id: `tok_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
      callerId: cleanCaller,
      label: String(label || "").slice(0, 120),
      tokenHash,
      allowedProjects: projects,
      canReadCrossEntryProjects: crossRead,
      revoked: false,
      createdAt: stamp,
      ...(expiresAt ? { expiresAt } : {}),
    };

    await withLock(this.file, async () => {
      const state = await this.readState();
      state.tokens.unshift(record);
      await atomicJSON(this.file, state);
    });

    const { tokenHash: _omit, ...publicRecord } = record;
    return { token, record: publicRecord };
  }

  async listTokens() {
    const state = await this.readState();
    return state.tokens.map(({ tokenHash: _omit, ...rest }) => rest);
  }

  // Local availability only. Each HTTP call still verifies its actual Bearer token.
  async projectAccess(project) {
    const callers = new Set();
    let expired = false, revoked = false;
    for (const token of await this.listTokens()) {
      if (!token.allowedProjects?.some(id => id === "*" || id === project.id)) continue;
      if (!project.allowedCallers.some(id => id === "*" || id === token.callerId)) continue;
      if (token.revoked) revoked = true;
      else if (token.expiresAt && !(Date.parse(token.expiresAt) > Date.now())) expired = true;
      else callers.add(token.callerId);
    }
    return {callers, status:callers.size ? "valid" : expired ? "expired" : revoked ? "revoked" : "missing"};
  }

  async verifyBearer(rawToken) {
    if (typeof rawToken !== "string" || rawToken.length < 16) return null;
    const candidateHash = sha256Hex(rawToken.trim());
    const state = await this.readState();
    const nowMs = Date.now();
    for (const rec of state.tokens) {
      if (rec.revoked) continue;
      if (rec.expiresAt && Date.parse(rec.expiresAt) <= nowMs) continue;
      if (rec.tokenHash && safeEqual(rec.tokenHash, candidateHash)) {
        return {
          id: rec.callerId,
          tokenId: rec.id,
          label: rec.label || "",
          allowedProjects: rec.allowedProjects || [],
          canReadCrossEntryProjects: rec.canReadCrossEntryProjects ?? rec.allowedProjects ?? [],
        };
      }
    }
    return null;
  }

  async revokeToken(idOrCallerId) {
    const key = String(idOrCallerId || "").trim();
    if (!key) throw new Error("Token ID or callerId is required");
    return withLock(this.file, async () => {
      const state = await this.readState();
      const stamp = now();
      let count = 0;
      for (const rec of state.tokens) {
        if (!rec.revoked && (rec.id === key || rec.callerId === key)) {
          rec.revoked = true;
          rec.revokedAt = stamp;
          count++;
        }
      }
      if (count > 0) await atomicJSON(this.file, state);
      return count;
    });
  }

  async revokeAll() {
    return withLock(this.file, async () => {
      const state = await this.readState();
      const stamp = now();
      let count = 0;
      for (const rec of state.tokens) {
        if (!rec.revoked) {
          rec.revoked = true;
          rec.revokedAt = stamp;
          count++;
        }
      }
      if (count > 0) await atomicJSON(this.file, state);
      return count;
    });
  }

  // ---- OAuth 2.1 Dynamic Client Registration (RFC 7591) + PKCE S256 ----

  async registerOAuthClient({ client_name, redirect_uris, scope }) {
    if (!Array.isArray(redirect_uris) || redirect_uris.length === 0 || redirect_uris.length > MAX_REDIRECT_URIS) {
      throw new Error(`redirect_uris must be a non-empty array of 1..${MAX_REDIRECT_URIS} valid URIs`);
    }
    for (const uri of redirect_uris) {
      if (typeof uri !== "string" || !isAllowedRedirectUri(uri)) {
        throw new Error(`Invalid redirect_uri (must be https:// or localhost/127.0.0.1): ${uri}`);
      }
    }
    const client = {
      client_id: `mcpc_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`,
      client_name: String(client_name || "MCP Web Client").slice(0, 120),
      redirect_uris: [...new Set(redirect_uris)],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: String(scope || "mcp:read").slice(0, 120),
      client_id_issued_at: Math.floor(Date.now() / 1000),
    };

    await withLock(this.file, async () => {
      const state = await this.readState();
      state.oauthClients.unshift(client);
      if (state.oauthClients.length > MAX_OAUTH_CLIENTS) {
        state.oauthClients = state.oauthClients.slice(0, MAX_OAUTH_CLIENTS);
      }
      await atomicJSON(this.file, state);
    });
    return client;
  }

  async getOAuthClient(clientId) {
    if (!clientId) return null;
    const state = await this.readState();
    return state.oauthClients.find((c) => c.client_id === clientId) || null;
  }

  async createAuthorizationCode({
    clientId,
    redirectUri,
    codeChallenge,
    codeChallengeMethod,
    callerId,
    allowedProjects,
    canReadCrossEntryProjects,
    consentCode,
    expectedConsentCode,
  }) {
    if (!expectedConsentCode || !safeEqual(consentCode, expectedConsentCode)) {
      const err = new Error("Invalid local user consent code");
      err.code = "ACCESS_DENIED";
      throw err;
    }
    const client = await this.getOAuthClient(clientId);
    if (!client) throw new Error("Unknown OAuth client_id");
    if (!client.redirect_uris.includes(redirectUri)) {
      throw new Error("redirect_uri does not match registered client");
    }
    if (codeChallengeMethod !== "S256" || !codeChallenge || codeChallenge.length < 20) {
      throw new Error("PKCE code_challenge with S256 method is required");
    }
    const code = "auth_" + crypto.randomBytes(24).toString("base64url");
    this.authCodes.set(code, {
      clientId,
      redirectUri,
      codeChallenge,
      callerId: callerId || `oauth:${client.client_id}`,
      allowedProjects,
      canReadCrossEntryProjects,
      expiresAt: Date.now() + AUTH_CODE_TTL_MS,
    });
    return code;
  }

  async exchangeAuthorizationCode({ code, clientId, redirectUri, codeVerifier }) {
    const entry = this.authCodes.get(code);
    this.authCodes.delete(code); // single-use
    if (!entry || entry.expiresAt <= Date.now()) {
      throw new Error("Authorization code is invalid or expired");
    }
    if (entry.clientId !== clientId || entry.redirectUri !== redirectUri) {
      throw new Error("Authorization code client_id or redirect_uri mismatch");
    }
    if (!codeVerifier || typeof codeVerifier !== "string" || codeVerifier.length < 43 || codeVerifier.length > 128) {
      throw new Error("Invalid PKCE code_verifier");
    }
    const derived = sha256Base64Url(codeVerifier);
    if (!safeEqual(derived, entry.codeChallenge)) {
      throw new Error("PKCE code_verifier check failed");
    }
    const issued = await this.issueToken({
      callerId: entry.callerId,
      label: `OAuth (${clientId})`,
      allowedProjects: entry.allowedProjects,
      canReadCrossEntryProjects: entry.canReadCrossEntryProjects,
      expiresInSeconds: 86_400,
    });
    return {
      access_token: issued.token,
      token_type: "Bearer",
      expires_in: 86_400,
      scope: "mcp:read",
      token_id: issued.record.id,
    };
  }
}
