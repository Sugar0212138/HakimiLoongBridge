// Desktop-only settings. A zero idle time disables automatic reclamation.
export const resourceModes = Object.freeze({
  eco:      { label:"节能", idleMs:180000, history:1, foreground:20000, pill:10000, tray:60000 },
  balanced: { label:"均衡", idleMs:600000, history:3, foreground:10000, pill:6000, tray:30000 },
  fast:     { label:"性能", idleMs:0,      history:8, foreground:2500,  pill:1800, tray:5000 },
});

export function policy(mode) {
  return Object.hasOwn(resourceModes, mode) ? resourceModes[mode] : resourceModes.balanced;
}

export function snapshotInterval(state, busy) {
  if (state?.visible === false || state?.collapsed) return 0;
  return busy ? 1800 : policy(state?.resourceMode).foreground;
}

export function summaryInterval(state, visible, busy) {
  const p = policy(state?.resourceMode);
  if (!visible) return busy ? 5000 : p.tray;
  if (state?.collapsed) return busy ? 1800 : p.pill;
  // The expanded UI supplies the summary. Only poll if its heartbeat stalls.
  return p.foreground + 5000;
}

// Payloads are reconstructed only against the exact renderer-side snapshot
// used to request the delta. Never merge with a later selection or mutation.
export function unpackSnapshot(packet, base) {
  if (packet.same) return base;
  const snapshot = {...packet.values};
  for (const key of packet.keep) snapshot[key] = base[key];
  for (const [key,items] of Object.entries(packet.rows)) {
    snapshot[key] = items.map(v => typeof v === "number" ? base[key][v] : v);
  }
  return snapshot;
}
