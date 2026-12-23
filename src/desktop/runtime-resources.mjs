import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import path from "node:path";
import { policy } from "../shared/runtime-policy.mjs";

// Keep only the last set of content digests in the worker. A lost response,
// concurrent refresh, new renderer or worker restart forces a full transfer.
// UTF-16 avoids transcoding long CJK transcripts to UTF-8 solely for hashing.
const digest = value => createHash("sha256").update(JSON.stringify(value),"utf16le").digest("base64url");
const collections = new Set(["jobs","overseerThreads","workOrders","frictions","agyConversations","sessions"]);

export function createSnapshotStream() {
  let last;
  return {
    clear() { last = undefined; },
    pack(snapshot, token) {
      const prev = last && token === last.token ? last : null;
      const next = {token:randomUUID(), fields:new Map(), rows:new Map()};
      const values = {}, keep = [], rows = {};
      let same = !!prev;
      for (const [key,value] of Object.entries(snapshot)) {
        if (value === undefined) continue;
        if (collections.has(key) && Array.isArray(value)) {
          const hashes = value.map(digest);
          const old = prev?.rows.get(key);
          next.rows.set(key, hashes);
          if (old && old.length === hashes.length && hashes.every((h,i)=>old[i]===h)) {
            keep.push(key);
          } else {
            same = false;
            const prior = new Map(old?.map((h,i)=>[h,i]));
            rows[key] = hashes.map((hash,i)=>prior.get(hash) ?? value[i]);
          }
        } else {
          const hash = digest(value);
          next.fields.set(key,hash);
          if (prev?.fields.get(key) === hash) keep.push(key);
          else { same = false; values[key] = value; }
        }
      }
      same &&= prev.fields.size===next.fields.size && prev.rows.size===next.rows.size;
      last = next;
      return same ? {token:next.token,same:true} : {token:next.token,values,keep,rows};
    },
  };
}

// Separate from execution/authorization paths. Only bounded, versioned
// local session *display* results can be reused, never a resume decision.
export class DetailCache {
  entries = new Map();
  generation = 0;
  constructor(mode) { this.resize(mode); }
  resize(mode) {
    this.limit = policy(mode).history;
    while (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value);
  }
  clear() { this.entries.clear(); this.generation++; }
  get(key) {
    const row = this.entries.get(key);
    if (row) {
      this.entries.delete(key);
      this.entries.set(key,row);
    }
    return row;
  }
  put(key, value, generation) {
    if (generation !== this.generation) return;
    this.entries.set(key,value);
    if (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value);
  }
}

export function createIdleReclaimer(engine, now = Date.now) {
  let child, idleSince;
  return function reclaim(mode, manual = false, busy = false) {
    const app = engine.app;
    const proc = app?.child;
    const timeout = policy(mode).idleMs;
    if (proc !== child) { child = proc; idleSince = now(); }
    if (!proc) return "offline";
    // No await between the last idle check and stop. This must include
    // auxiliary compact/fork turns that are not in the normal jobs map.
    if (busy || engine.disposed || engine.state==="starting" || engine.live.size ||
        engine.reservations?.size || engine.quotaProbe || app.pending?.size ||
        app.activeTurns?.size || app.listenerCount?.("notification") || app.starting) {
      idleSince = now();
      return "busy";
    }
    if (!manual && (!timeout || now()-Math.max(idleSince,app.lastUsedAt || 0)<timeout)) return "warm";
    if (engine.driver==="app-server") {
      engine.driver = "none";
      engine.state = "idle";
    }
    app.stop();
    child = undefined;
    return "released";
  };
}

// Windows does not include independently spawned CLI children in Electron
// metrics. Only sample our own known process on explicit user inspection.
export function codexWorkingSet(pid) {
  if (process.platform!=="win32" || !Number.isSafeInteger(pid) || pid<=0 || !process.env.SystemRoot) return;
  const exe=path.join(process.env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe");
  return new Promise(resolve=>{
    execFile(exe,["-NoLogo","-NoProfile","-NonInteractive","-Command",
      "(Get-Process -Id "+pid+" -ErrorAction Stop).WorkingSet64"],
      {windowsHide:true,timeout:2500,maxBuffer:1024},(error,stdout)=>{
        const bytes=Number(stdout.trim());
        resolve(!error && Number.isSafeInteger(bytes) && bytes>0 ? bytes : undefined);
      });
  });
}

export function desktopMemory(metrics, worker, service) {
  const rows = metrics.map(m => ({
    role:({Browser:"Electron 主进程",Tab:"界面渲染",GPU:"GPU"})[m.type] || "Electron 其他进程",
    pid:m.pid, bytes:m.memory?.workingSetSize * 1024,
  })).filter(row=>Number.isFinite(row.bytes));
  rows.push({role:"Bridge 后台 Worker",pid:worker.pid,bytes:worker.rss});
  const desktopBytes = rows.reduce((sum,row)=>sum+row.bytes,0);
  if (Number.isFinite(service?.rss) && !rows.some(row=>row.pid===service.pid))
    rows.push({role:service.webMcpEnabled ? "任务服务及 Web MCP" : "任务服务",pid:service.pid,bytes:service.rss});
  if (Number.isFinite(worker.codexBytes) && !rows.some(row=>row.pid===worker.codexPid))
    rows.push({role:"Codex 启动进程",pid:worker.codexPid,bytes:worker.codexBytes});
  return {rows,desktopBytes};
}
