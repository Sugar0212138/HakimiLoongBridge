import fs from "node:fs";
import path from "node:path";
import { DesktopWindowStateSchema } from "../shared/schemas.mjs";
import { atomicJSON, dataDirectory, now, readJSON } from "../backend/storage.mjs";

export const DEFAULT_EXPANDED_SIZE = Object.freeze({ width: 860, height: 720 });
export const COMPACT_EXPANDED_SIZE = Object.freeze({ width: 460, height: 720 });
export const MIN_EXPANDED_SIZE = Object.freeze({ width: 380, height: 480 });
export const PILL_SIZE = Object.freeze({ width: 348, height: 48 });

function argValue(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx >= 0 && argv[idx + 1]) return argv[idx + 1];
  const prefix = `${flag}=`;
  const hit = argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

/**
 * Resolve the shared bridge data directory for the desktop HUD.
 * Precedence: --data-dir -> PLUGIN_DATA -> repo mcp_config.json -> sibling <repo>-data -> storage default.
 */
export function resolveDesktopDataDir({ argv = process.argv.slice(2), env = process.env, repoRoot } = {}) {
  const explicit = argValue(argv, "--data-dir") || env.PLUGIN_DATA;
  if (explicit) return path.resolve(explicit);

  if (repoRoot) {
    try {
      const mcpPath = path.join(repoRoot, "mcp_config.json");
      const raw = fs.readFileSync(mcpPath, "utf8").replace(/^\uFEFF/, "");
      const parsed = JSON.parse(raw);
      const args = parsed?.mcpServers?.["codex-bridge"]?.args;
      if (Array.isArray(args)) {
        const idx = args.indexOf("--data-dir");
        if (idx >= 0 && typeof args[idx + 1] === "string" && args[idx + 1].trim()) {
          return path.resolve(args[idx + 1].trim());
        }
      }
    } catch {
      // Fall through to sibling repo convention.
    }
    const sibling = path.join(path.dirname(path.resolve(repoRoot)), `${path.basename(path.resolve(repoRoot))}-data`);
    if (fs.existsSync(sibling)) return sibling;
    return sibling;
  }

  return dataDirectory(argv, env);
}

function intersectionArea(a, b) {
  const xOverlap = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const yOverlap = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return xOverlap * yOverlap;
}

function centerDistanceSq(a, b) {
  const ax = a.x + a.width / 2;
  const ay = a.y + a.height / 2;
  const bx = b.x + b.width / 2;
  const by = b.y + b.height / 2;
  return (ax - bx) ** 2 + (ay - by) ** 2;
}

function normalizeWorkAreas(displays) {
  if (!Array.isArray(displays) || !displays.length) {
    return [{ x: 0, y: 0, width: 1440, height: 900 }];
  }
  return displays
    .map((d) => d?.workArea || d)
    .filter((w) => w && Number.isFinite(w.x) && Number.isFinite(w.y) && w.width > 0 && w.height > 0);
}

export function pickDisplayWorkArea(rect, displays) {
  const areas = normalizeWorkAreas(displays);
  let best = areas[0];
  let bestArea = -1;
  for (const area of areas) {
    const overlap = intersectionArea(rect, area);
    if (overlap > bestArea) {
      bestArea = overlap;
      best = area;
    }
  }
  if (bestArea > 0) return best;

  let nearest = areas[0];
  let bestDist = Infinity;
  for (const area of areas) {
    const dist = centerDistanceSq(rect, area);
    if (dist < bestDist) {
      bestDist = dist;
      nearest = area;
    }
  }
  return nearest;
}

export function defaultExpandedBounds(primaryWorkArea) {
  const area = normalizeWorkAreas([primaryWorkArea])[0];
  const width = Math.min(DEFAULT_EXPANDED_SIZE.width, Math.max(MIN_EXPANDED_SIZE.width, area.width - 32));
  const height = Math.min(DEFAULT_EXPANDED_SIZE.height, Math.max(MIN_EXPANDED_SIZE.height, area.height - 48));
  return {
    x: Math.round(area.x + Math.max(16, area.width - width - 24)),
    y: Math.round(area.y + Math.max(16, Math.min(36, area.height - height - 16))),
    width: Math.round(width),
    height: Math.round(height),
  };
}

export function defaultPillPosition(primaryWorkArea, pillSize = PILL_SIZE) {
  const area = normalizeWorkAreas([primaryWorkArea])[0];
  return {
    x: Math.round(area.x + Math.max(12, area.width - pillSize.width - 24)),
    y: Math.round(area.y + 20),
  };
}

export function clampBoundsToDisplays(bounds, displays, { minWidth = MIN_EXPANDED_SIZE.width, minHeight = MIN_EXPANDED_SIZE.height } = {}) {
  const areas = normalizeWorkAreas(displays);
  const candidate =
    bounds && Number.isFinite(bounds.x) && Number.isFinite(bounds.y) && Number.isFinite(bounds.width) && Number.isFinite(bounds.height)
      ? bounds
      : defaultExpandedBounds(areas[0]);
  const area = pickDisplayWorkArea(candidate, areas);
  const maxWidth = Math.max(200, Math.floor(area.width));
  const maxHeight = Math.max(160, Math.floor(area.height));
  const width = Math.max(Math.min(minWidth, maxWidth), Math.min(Math.round(candidate.width), maxWidth));
  const height = Math.max(Math.min(minHeight, maxHeight), Math.min(Math.round(candidate.height), maxHeight));
  const minX = Math.floor(area.x);
  const maxX = Math.floor(area.x + area.width - width);
  const minY = Math.floor(area.y);
  const maxY = Math.floor(area.y + area.height - height);
  return {
    x: Math.max(minX, Math.min(Math.round(candidate.x), Math.max(minX, maxX))),
    y: Math.max(minY, Math.min(Math.round(candidate.y), Math.max(minY, maxY))),
    width,
    height,
  };
}

export function clampPointToDisplays(point, size, displays) {
  const areas = normalizeWorkAreas(displays);
  const fallback = defaultPillPosition(areas[0], size);
  const candidate =
    point && Number.isFinite(point.x) && Number.isFinite(point.y)
      ? { x: point.x, y: point.y, width: size.width, height: size.height }
      : { x: fallback.x, y: fallback.y, width: size.width, height: size.height };
  const clamped = clampBoundsToDisplays(candidate, areas, { minWidth: size.width, minHeight: size.height });
  return { x: clamped.x, y: clamped.y };
}

/**
 * Compute target expanded bounds when expanding from a collapsed pill position:
 * keep the user's saved expanded size, anchor horizontally near the pill, and clamp onto the pill's current display.
 */
export function expandBoundsFromPill(state, displays, pillSize = PILL_SIZE) {
  const areas = normalizeWorkAreas(displays);
  const size = state.expandedBounds
    ? { width: state.expandedBounds.width, height: state.expandedBounds.height }
    : DEFAULT_EXPANDED_SIZE;
  if (!state.pillPosition) {
    return clampBoundsToDisplays(state.expandedBounds, areas);
  }
  const pillRect = { x: state.pillPosition.x, y: state.pillPosition.y, width: pillSize.width, height: pillSize.height };
  const area = pickDisplayWorkArea(pillRect, areas);
  // Align right edge with the pill when pill is on the right half of its display; otherwise align left edge.
  const onRightHalf = pillRect.x + pillRect.width / 2 >= area.x + area.width / 2;
  const targetX = onRightHalf ? pillRect.x + pillRect.width - size.width : pillRect.x;
  const targetY = pillRect.y;
  return clampBoundsToDisplays({ x: targetX, y: targetY, width: size.width, height: size.height }, [area]);
}

/**
 * Compute target pill position when collapsing from expanded bounds:
 * preserve pillPosition if already on the same display, otherwise anchor at the top-right edge of expandedBounds.
 */
export function collapsePillFromExpanded(state, displays, pillSize = PILL_SIZE) {
  const areas = normalizeWorkAreas(displays);
  if (state.expandedBounds) {
    const area = pickDisplayWorkArea(state.expandedBounds, areas);
    const x = state.expandedBounds.x + state.expandedBounds.width - pillSize.width;
    const y = state.expandedBounds.y;
    return clampPointToDisplays({ x, y }, pillSize, [area]);
  }
  return clampPointToDisplays(state.pillPosition, pillSize, areas);
}

export function defaultWindowState(displays) {
  const areas = normalizeWorkAreas(displays);
  return DesktopWindowStateSchema.parse({
    version: 1,
    alwaysOnTop: true,
    collapsed: false,
    expandedBounds: defaultExpandedBounds(areas[0]),
    pillPosition: defaultPillPosition(areas[0]),
    visible: true,
    updatedAt: now(),
  });
}

export class WindowStateStore {
  constructor(dataDir, { debounceMs = 250 } = {}) {
    this.file = path.join(path.resolve(dataDir), "desktop-window.json");
    this.debounceMs = debounceMs;
    this.state = null;
    this.timer = null;
    this.saving = Promise.resolve();
  }

  async load(displays) {
    const fallback = defaultWindowState(displays);
    let raw;
    try {
      raw = await readJSON(this.file, null);
    } catch {
      raw = null;
    }
    let parsed;
    try {
      parsed = raw ? DesktopWindowStateSchema.parse(raw) : fallback;
    } catch {
      parsed = fallback;
    }
    const repaired = DesktopWindowStateSchema.parse({
      ...parsed,
      expandedBounds: clampBoundsToDisplays(parsed.expandedBounds, displays),
      pillPosition: clampPointToDisplays(parsed.pillPosition, PILL_SIZE, displays),
    });
    this.state = repaired;
    return repaired;
  }

  get() {
    return this.state;
  }

  update(patch) {
    const base = this.state || defaultWindowState([]);
    this.state = DesktopWindowStateSchema.parse({
      ...base,
      ...patch,
      version: 1,
      updatedAt: now(),
    });
    this.scheduleSave();
    return this.state;
  }

  scheduleSave() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.debounceMs);
    this.timer.unref?.();
  }

  flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.state) return this.saving;
    const snapshot = structuredClone(this.state);
    this.saving = this.saving
      .catch(() => {})
      .then(() => atomicJSON(this.file, snapshot));
    return this.saving;
  }
}
