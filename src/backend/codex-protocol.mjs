import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { atomicJSON, readJSON } from "./storage.mjs";

// Parameters in 'sent' may safely become required. Those in 'optional' are
// part of the wire contract too, but some Bridge calls omit them.
const threadParams = ["cwd", "sandbox", "approvalPolicy", "config"];
const threadOptions = ["model", "developerInstructions"];
export const PROTOCOL_CONTRACT = {
  initialize: { sent: ["clientInfo", "capabilities"] },
  "model/list": { sent: [], optional: ["cursor"] },
  "thread/start": { sent: threadParams, optional: threadOptions },
  "thread/resume": { sent: ["threadId", ...threadParams], optional: threadOptions },
  "thread/unsubscribe": { sent: ["threadId"] },
  "turn/start": { sent: ["threadId", "input", "cwd", "approvalPolicy", "sandboxPolicy"], optional: ["model", "effort"] },
  "turn/interrupt": { sent: ["threadId", "turnId"] },
  "thread/goal/set": { capability: "goal", sent: ["threadId", "objective", "status", "origin"] },
  "thread/goal/clear": { capability: "goal", sent: ["threadId", "origin"] },
  "thread/fork": { capability: "forkBtw", sent: ["threadId", "ephemeral"] },
  "turn/steer": { capability: "steer", sent: ["threadId", "input", "expectedTurnId"] },
  "thread/compact/start": { capability: "compact", sent: ["threadId"] },
  "account/rateLimits/read": { capability: "rateLimits", sent: [] },
  "review/start": { capability: "review", sent: ["threadId", "target"] },
};

function resolveRef(node, root) {
  const seen = new Set();
  while (node?.$ref) {
    const ref = node.$ref;
    if (!ref.startsWith("#/") || seen.has(ref)) throw new Error("Unsupported schema reference: " + ref);
    seen.add(ref);
    node = ref.slice(2).split("/").reduce((value, part) =>
      value?.[part.replaceAll("~1", "/").replaceAll("~0", "~")], root);
    if (!node) throw new Error("Missing schema reference: " + ref);
  }
  return node;
}

function paramShape(node, root) {
  node = resolveRef(node, root);
  const properties = new Set(Object.keys(node?.properties || {}));
  const required = new Set(node?.required || []);
  for (const part of node?.allOf || []) {
    const shape = paramShape(part, root);
    for (const key of shape.properties) properties.add(key);
    for (const key of shape.required) required.add(key);
  }
  // Nullable params describe the same object when params are supplied.
  const alternatives = (node?.anyOf || node?.oneOf || []).map(part => resolveRef(part, root))
    .filter(part => part.type !== "null").map(part => paramShape(part, root));
  for (const shape of alternatives) for (const key of shape.properties) properties.add(key);
  for (const key of alternatives[0]?.required || []) {
    if (alternatives.every(shape => shape.required.includes(key))) required.add(key);
  }
  return { required: [...required].sort(), properties: [...properties].sort() };
}

function envelopes(root) {
  const schema = resolveRef(root, root);
  const variants = schema?.oneOf || schema?.anyOf;
  if (!Array.isArray(variants)) throw new Error("Unrecognized app-server schema");
  return variants.map(variant => {
    const fields = resolveRef(variant, root)?.properties;
    const method = resolveRef(fields?.method, root);
    const name = method?.const ?? method?.enum?.[0];
    if (typeof name !== "string" || (method.enum && method.enum.length !== 1)) {
      throw new Error("Unrecognized app-server method discriminator");
    }
    return [name, fields.params];
  });
}

export function detectProtocolDrift(index) {
  const missingRequired = [], driftedParams = [], availableOptional = [];
  for (const [method, { capability, sent, optional = [] }] of Object.entries(PROTOCOL_CONTRACT)) {
    const shape = index.methods[method];
    if (!shape) {
      if (!capability) missingRequired.push(method);
      continue;
    }
    const missing = [...sent, ...optional].filter(key => !shape.properties.includes(key));
    const required = shape.required.filter(key => !sent.includes(key));
    driftedParams.push(...missing.map(key => method + "." + key),
      ...required.map(key => method + "." + key + " (required by server)"));
    if (capability && !missing.length && !required.length) availableOptional.push(method);
  }
  const warnings = [...missingRequired.map(m => "Missing required RPC: " + m),
    ...driftedParams.map(p => "RPC parameter drift: " + p)];
  return { missingRequired, driftedParams, availableOptional, warnings };
}

function capabilityFlags(available) {
  const flags = {};
  for (const [method, { capability }] of Object.entries(PROTOCOL_CONTRACT)) {
    if (capability) flags[capability] = (flags[capability] ?? true) && available.includes(method);
  }
  return flags;
}

export function buildProtocolIndexFromSchemas(clientRequestSchema, serverNotificationSchema) {
  const methods = Object.fromEntries(envelopes(clientRequestSchema).map(([name, params]) =>
    [name, paramShape(params, clientRequestSchema)]));
  const notifications = [...new Set(envelopes(serverNotificationSchema).map(([name]) => name))].sort();
  return { methods, notifications, capabilities: capabilityFlags(detectProtocolDrift({ methods }).availableOptional) };
}

export async function generateProtocolIndex(binary, { run, env, caller } = {}) {
  const execute = run ?? (await import("./capabilities.mjs")).collect;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-codex-schema-"));
  try {
    await execute(binary, ["app-server", "generate-json-schema", "--out", dir], { env, caller, timeout: 10000 });
    const schemas = await Promise.all(["ClientRequest", "ServerNotification"].map(async name =>
      JSON.parse(await fs.readFile(path.join(dir, name + ".json"), "utf8"))));
    return buildProtocolIndexFromSchemas(...schemas);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

const schemaVersion = 1;
const strings = z.array(z.string());
const cachedIndex = z.object({
  methods: z.record(z.object({ properties: strings, required: strings })),
  notifications: strings,
}).nullable();
function protocolResult(index) {
  if (!index) return { index: null, drift: null, capabilities: capabilityFlags([]) };
  const drift = detectProtocolDrift(index);
  const flags = capabilityFlags(drift.availableOptional);
  return { index: { ...index, capabilities: flags }, drift,
    capabilities: { ...flags, schemaVersion, methodCount: Object.keys(index.methods).length, driftWarnings: drift.warnings } };
}

// Keep the latest identity per store. A pending generation is shared by the
// engine, explicit health checks and the snapshot poller.
const stores = new Map();
function matches(entry, binary) {
  return entry && binary && entry.path === binary.path && entry.mtimeMs === binary.mtimeMs;
}

export function cachedCodexProtocol(storeDir, binary) {
  const entry = stores.get(storeDir);
  return matches(entry, binary) ? entry.result : undefined;
}

async function readCachedProtocol(file, binary) {
  try {
    const saved = await readJSON(file, null);
    if (matches(saved, binary) && saved.schemaVersion === schemaVersion) {
      return protocolResult(cachedIndex.parse(saved.index));
    }
  } catch { /* Missing or corrupt indexes will be regenerated. */ }
}

export async function loadOrProbeCodexProtocol(storeDir, binary, options = {}) {
  if (!storeDir || !binary?.path || !Number.isFinite(binary.mtimeMs)) return protocolResult(null);
  const previous = stores.get(storeDir);
  if (matches(previous, binary) && (!options.refresh || previous.refreshing)) {
    return options.background ? previous.result ?? previous.cached : previous.ready;
  }
  const file = path.join(storeDir, "codex-protocol-cache.json");
  const entry = { path: binary.path, mtimeMs: binary.mtimeMs, refreshing: !!options.refresh,
    result: matches(previous, binary) ? previous.result : undefined };
  stores.set(storeDir, entry);
  entry.cached = options.refresh ? Promise.resolve(entry.result) : readCachedProtocol(file, binary);
  entry.ready = (async () => {
    const saved = await entry.cached;
    if (!options.refresh && saved) return saved;
    let index = null;
    try { index = await generateProtocolIndex(binary, options); }
    catch { /* Old or unavailable generators leave optional RPCs unverified. */ }
    if (stores.get(storeDir) === entry) {
      await atomicJSON(file, { path: binary.path, mtimeMs: binary.mtimeMs, schemaVersion, index }).catch(() => {});
    }
    return protocolResult(index);
  })().then(result => {
    entry.result = result;
    entry.refreshing = false;
    return result;
  });
  // Pollers wait only for the disk read. A cache miss schedules one bounded
  // generation and leaves the optional field absent until it finishes.
  return options.background ? entry.cached : entry.ready;
}
