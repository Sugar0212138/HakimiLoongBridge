import type { ModelPreset, Snapshot } from "./types.js";

export const OVERSEER_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export const DEFAULT_CODEX_EFFORTS = ["low", "medium", "high", "xhigh", "max", "ultra"] as const;

const FALLBACK_CODEX_MODELS: ModelPreset[] = [
  { id: "gpt-6.2-astra", displayName: "GPT-6.2-Astra", efforts: [...DEFAULT_CODEX_EFFORTS] },
  { id: "gpt-6.2-sol", displayName: "GPT-6.2-Sol", efforts: [...DEFAULT_CODEX_EFFORTS] },
  { id: "gpt-6.1-terra", displayName: "GPT-6.1 Terra", efforts: [...DEFAULT_CODEX_EFFORTS] },
  { id: "gpt-6.1-sol", displayName: "GPT-6.1-Sol", efforts: [...DEFAULT_CODEX_EFFORTS] },
  { id: "gpt-6-astra", displayName: "GPT-6-Astra", efforts: [...DEFAULT_CODEX_EFFORTS] },
  { id: "gpt-6-sol", displayName: "GPT-6-Sol", efforts: [...DEFAULT_CODEX_EFFORTS] },
  { id: "gpt-6-luna", displayName: "GPT-6-Luna", efforts: ["low", "medium", "high", "xhigh", "max"] },
  { id: "gpt-5.6-luna", displayName: "GPT-5.6-Luna", efforts: ["low", "medium", "high", "xhigh", "max"] },
];

// Only used until agy models returns a catalog. CLI IDs do not follow the display version.
function geminiPresets(name: string, prefix: string, tiers = ["Low","Medium","High","XHigh"]): ModelPreset[] {
  return tiers.map(tier => ({
    id: prefix + "-" + tier.toLowerCase(),
    displayName: "Gemini " + name + " (" + tier + ")",
    efforts: [...OVERSEER_EFFORTS],
  }));
}

const FALLBACK_OVERSEER_MODELS: ModelPreset[] = [
  ...geminiPresets("Neon", "gemini-4-neon"),
  ...geminiPresets("Carbon", "gemini-4-carbon", ["Low","Medium","High"]),
  ...geminiPresets("Helium", "gemini-helium"),
  ...geminiPresets("Hydrogen", "gemini-4-hydrogen"),
  { id: "claude-opus-5-5-high", displayName: "Claude Opus 5.5 (High)", efforts: [...OVERSEER_EFFORTS] },
  { id: "claude-opus-5-5-medium", displayName: "Claude Opus 5.5 (Medium)", efforts: [...OVERSEER_EFFORTS] },
  { id: "claude-opus-5-5-low", displayName: "Claude Opus 5.5 (Low)", efforts: [...OVERSEER_EFFORTS] },
  { id: "claude-sonnet-5-5-high", displayName: "Claude Sonnet 5.5 (High)", efforts: [...OVERSEER_EFFORTS] },
  { id: "claude-sonnet-5-5-medium", displayName: "Claude Sonnet 5.5 (Medium)", efforts: [...OVERSEER_EFFORTS] },
  { id: "claude-sonnet-5-5-low", displayName: "Claude Sonnet 5.5 (Low)", efforts: [...OVERSEER_EFFORTS] },
  { id: "gemini-pro-orchestrator-neon", displayName: "Orchestrator (Neon)", efforts: [...OVERSEER_EFFORTS] },
  { id: "gemini-pro-orchestrator", displayName: "Orchestrator (Carbon)", efforts: [...OVERSEER_EFFORTS] },
];

const LS_OV_MODEL = "bridge-ov-model";
const LS_OV_EFFORT = "bridge-ov-effort";

export function getCodexModels(snap: Snapshot | null | undefined, currentModel?: string): ModelPreset[] {
  const base = snap?.models?.length ? snap.models : FALLBACK_CODEX_MODELS;
  const list = [...base];
  const cur = (currentModel || "").trim();
  if (cur && !list.some((m) => m.id === cur)) {
    list.unshift({ id: cur, displayName: cur, efforts: [...DEFAULT_CODEX_EFFORTS] });
  }
  return list;
}

export function getCodexEfforts(snap: Snapshot | null | undefined, modelId?: string, currentEffort?: string): string[] {
  const models = getCodexModels(snap, modelId);
  const hit = modelId ? models.find((m) => m.id === modelId) : undefined;
  const base = hit?.efforts?.length ? [...hit.efforts] : [...DEFAULT_CODEX_EFFORTS];
  const cur = (currentEffort || "").trim();
  if (cur && !base.includes(cur)) base.push(cur);
  return base;
}

export function getOverseerModels(snap: Snapshot | null | undefined, currentModel?: string): ModelPreset[] {
  const base = snap?.overseerModels?.length ? snap.overseerModels : FALLBACK_OVERSEER_MODELS;
  const list = [...base];
  const cur = (currentModel || "").trim();
  if (cur && !list.some((m) => m.id === cur)) {
    list.unshift({ id: cur, displayName: cur, efforts: [...OVERSEER_EFFORTS] });
  }
  return list;
}

export function getOverseerEfforts(currentEffort?: string): string[] {
  const base: string[] = [...OVERSEER_EFFORTS];
  const cur = (currentEffort || "").trim();
  if (cur && !base.includes(cur)) base.push(cur);
  return base;
}

export function getSavedOverseerModel(snap: Snapshot | null | undefined): string {
  if (snap?.settings?.overseerModel !== undefined) return snap.settings.overseerModel;
  try {
    return localStorage.getItem(LS_OV_MODEL) || "";
  } catch {
    return "";
  }
}

export function getSavedOverseerEffort(snap: Snapshot | null | undefined): string {
  if (snap?.settings?.overseerEffort !== undefined) return snap.settings.overseerEffort;
  try {
    return localStorage.getItem(LS_OV_EFFORT) || "";
  } catch {
    return "";
  }
}

export function cacheLocalOverseerPrefs(model?: string, effort?: string): void {
  try {
    if (model !== undefined) localStorage.setItem(LS_OV_MODEL, model);
    if (effort !== undefined) localStorage.setItem(LS_OV_EFFORT, effort);
  } catch {
    // Ignore storage quota errors in restricted webviews.
  }
}

export function renderModelOptionsHtml(
  models: ModelPreset[],
  selected: string,
  defaultLabel: string,
  esc: (v: unknown) => string
): string {
  const opts = [`<option value="">${esc(defaultLabel)}</option>`];
  for (const m of models) {
    opts.push(`<option value="${esc(m.id)}"${m.id === selected ? " selected" : ""}>${esc(m.displayName || m.id)}</option>`);
  }
  return opts.join("");
}

export function renderEffortOptionsHtml(
  efforts: string[],
  selected: string,
  esc: (v: unknown) => string,
  defaultLabel?: string
): string {
  const opts: string[] = [];
  if (defaultLabel) {
    opts.push(`<option value=""${selected === "" ? " selected" : ""}>${esc(defaultLabel)}</option>`);
  }
  for (const e of efforts) {
    opts.push(`<option value="${esc(e)}"${e === selected ? " selected" : ""}>推理: ${esc(e)}</option>`);
  }
  return opts.join("");
}

export interface OverseerModelFamily {
  family: string;
  tiers: Array<{ tier: string; id: string; displayName: string }>;
}

const TIER_RANK: Record<string, number> = {
  low: 1,
  medium: 2,
  high: 3,
  xhigh: 4,
  max: 5,
  ultra: 6,
};

export function groupOverseerModels(snap: Snapshot | null | undefined, currentModel?: string): OverseerModelFamily[] {
  const raw = getOverseerModels(snap, currentModel);
  const byFamily = new Map<string, OverseerModelFamily>();
  for (const m of raw) {
    const label = (m.displayName || m.id).trim();
    const match = /^(.+?)\s*\(([^()]+)\)$/.exec(label);
    const family = match ? match[1].trim() : label;
    const tier = match ? match[2].trim() : "默认";
    let group = byFamily.get(family);
    if (!group) {
      group = { family, tiers: [] };
      byFamily.set(family, group);
    }
    if (!group.tiers.some((t) => t.id === m.id)) {
      group.tiers.push({ tier, id: m.id, displayName: label });
    }
  }
  const result = [...byFamily.values()];
  for (const g of result) {
    const allRanked = g.tiers.every((t) => Object.hasOwn(TIER_RANK, t.tier.toLowerCase()));
    if (allRanked) {
      g.tiers.sort((a, b) => TIER_RANK[a.tier.toLowerCase()] - TIER_RANK[b.tier.toLowerCase()]);
    }
  }
  return result;
}

export function resolveOverseerSelection(
  families: OverseerModelFamily[],
  modelId: string
): { family: string; tier: string; id: string } {
  const clean = (modelId || "").trim();
  if (!clean) return { family: "", tier: "", id: "" };
  for (const g of families) {
    const hit = g.tiers.find((t) => t.id === clean);
    if (hit) return { family: g.family, tier: hit.tier, id: hit.id };
  }
  return { family: clean, tier: "默认", id: clean };
}

export function pickTierInFamily(group: OverseerModelFamily, preferredTier?: string): { tier: string; id: string } {
  if (preferredTier) {
    const exact = group.tiers.find((t) => t.tier.toLowerCase() === preferredTier.toLowerCase());
    if (exact) return { tier: exact.tier, id: exact.id };
  }
  const high = group.tiers.find((t) => t.tier.toLowerCase() === "high");
  if (high) return { tier: high.tier, id: high.id };
  const first = group.tiers[0];
  return first ? { tier: first.tier, id: first.id } : { tier: "", id: "" };
}

function setTiers(select: HTMLSelectElement, group: OverseerModelFamily | undefined, id: string): void {
  select.disabled = !group;
  select.replaceChildren(...(group ? group.tiers.map(t => new Option(t.tier, t.id)) : [new Option("跟随默认", "")]));
  select.value = id;
}

export function syncOverseerFamilySelects(
  snap: Snapshot | null, family: HTMLSelectElement, tier: HTMLSelectElement, modelId: string, defaultLabel: string
): void {
  const families = groupOverseerModels(snap, modelId);
  const sel = resolveOverseerSelection(families, modelId);
  family.replaceChildren(new Option(defaultLabel, ""), ...families.map(g => new Option(g.family, g.family)));
  family.value = sel.family;
  setTiers(tier, families.find(g => g.family === sel.family), sel.id);
}

export function handleOverseerFamilyChange(
  snap: Snapshot | null, family: HTMLSelectElement, tier: HTMLSelectElement
): string {
  const group = groupOverseerModels(snap).find(g => g.family === family.value);
  const previous = tier.options[tier.selectedIndex]?.textContent || "";
  const id = group ? pickTierInFamily(group, previous).id : "";
  setTiers(tier, group, id);
  return id;
}

