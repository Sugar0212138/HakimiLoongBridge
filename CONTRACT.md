# agy-codex-bridge Architecture & Interface Contract (`v0.3.0`)

This document (together with executable Zod schemas in `src/shared/schemas.mjs`) is the **single source of truth** between Backend (Codex) and Frontend / Plugin Shell (Antigravity). Incorporates all verified review findings from Round 1.

---

## 1. Goals & Non-Negotiable Security Invariants

1. **Antigravity is the Overseer (主控); Codex is the Specialist Executor & Critic**.
   - Codex executes code, runs experiments, inspects diffs, and explicitly critiques flaws/risks in Antigravity's plan.
   - Antigravity NEVER blindly trusts Codex's claims; every write task is independently verified via `git diff` and tests.
2. **Read-Only by Default & Host-Trust Boundary**.
   - Default sidebar sandbox ceiling is `"read-only"` (`DEFAULT_SETTINGS.sandbox = "read-only"`).
   - Every dispatch/whip call enforces `enforceSandbox(requested, settings.sandbox)` from `src/shared/schemas.mjs`.
   - Writable tasks (`workspace-write`) prefer `worktree: true` (detached Git worktree from `HEAD`) whenever `cwd` is inside a Git repo.
   - NEVER pass `--dangerously-bypass-approvals-and-sandbox` or `--dangerously-skip-permissions`.
   - `app_update_settings` is hidden from the LLM via `_meta: APP_ONLY_META` (`ui: { visibility: ["app"] }`); raising the sandbox ceiling relies on the Antigravity host enforcing `visibility: ["app"]` for human sidebar actions only. Session-scoped mutations (`board_*`, `app_board_*`, `codex_whip`) MUST reject unresolved `session_id`.
3. **Strict Fail-Closed 1-Hop Loop Guard (Bidirectional Safety)**.
   - Headless Codex and Antigravity delegation sets `AGY_CODEX_HOP = String(currentHop + 1)` and `AGY_CODEX_CALLER = "antigravity" | "codex"`. A user-controlled standalone terminal inherits the host environment with the terminal adjustments below.
   - `agy-server.mjs` validates `AGY_CODEX_HOP` using `parseHopDepth()` from `src/shared/schemas.mjs`:
     - Any non-empty malformed value (non-digits, negative, float) fails CLOSED (`status: "blocked_hop"`).
     - Any valid depth `>= LIMITS.maxHopDepth` (1) fails CLOSED (`status: "blocked_hop"`).
   - Reverse calls MUST verify via capability probe that `--mode` (`plan`) and `--disable-slash-commands` are supported before launching `agy`, and MUST bind prompts as data (stdin or direct `execFile` argv — NEVER interpolated into `cmd.exe /c`).
   - Reverse calls append a `ReverseCallRecord` to `${DATA_DIR}/reverse-calls.jsonl`.
4. **Version-Drift Resilience & Safe Dual-Engine Fallback**.
   - Never hardcode versioned installation paths or versioned Codex SQLite filenames (`state_5.sqlite`, `thread_history_1.sqlite`).
   - Binary discovery (`capabilities.mjs`): env override (`CODEX_BINARY_PATH` / `AGY_BINARY_PATH`) → PATH lookup distinguishing `.exe` vs `.cmd` vs script (`binaryKind`). Never invoke `.cmd` with unescaped prompt strings.
   - Probe `codex --help`, `codex app-server --help` (detecting `--stdio` vs `--listen stdio://` vs default stdio), `codex exec --help`, `codex exec resume --help`, `codex resume --help`, `codex queue --help`, and `agy --help` separately; invalidate cache on path or mtime change.
   - **Dual-Engine Safety Rule**:
     - `engineMode: "auto"` tries `app-server` first (newline-delimited JSON-RPC, `initialize` → `initialized`, stderr handled separately).
     - Automatic fallback to `engine-exec.mjs` is ONLY permitted **before** `turn/start` has been accepted by Codex. If `app-server` dies **after** `turn/start` was submitted on a writable job, DO NOT auto-replay on `exec` (which could double-apply edits); mark `status: "failed"` with `indeterminateMutation: true` and an explicit warning.
     - In `engine-exec.mjs`: always close child `stdin` after writing the prompt, use a unique `-o` file per round (`${DATA_DIR}/tmp/<jobId>.w<n>.last.txt`), persist `threadId` from `thread.started`, distinguish clean completion from non-zero exit / premature EOF, and reject `exec resume` if effective sandbox/approval/cwd flags are unsupported by `exec resume --help`.
   - **Verified Windows Headless Safeguards**:
     - Always pipe prompt to `stdin` and end `stdin` for `codex exec` (keeps non-TTY stdin from blocking); keep `stdin` open for `codex app-server` JSON-RPC.
     - On Windows, pass `windows.sandbox = "unelevated"` by default (`-c windows.sandbox="unelevated"` for `exec`; `config: { windows: { sandbox: "unelevated" } }` for `app-server`, overridable via `CODEX_WINDOWS_SANDBOX`), avoiding headless hangs when `~/.codex/config.toml` sets `[windows] sandbox = "elevated"`.
   - **No Hardcoded Future Model Crash**: `DEFAULT_SETTINGS.model` starts as `""` (omit `model` unless user picked one).
5. **Bounded-Memory Local Codex Session Reader (`~/.codex`)**.
   - Honor `process.env.CODEX_HOME || path.join(os.homedir(), ".codex")`.
   - Never `rglob` + `readFileSync` all rollouts. Stream `session_index.jsonl` (deduplicate by `id`, keeping latest `updated_at`), with bounded fallback directory scan (`LIMITS.maxDayDirsToScan`) if index is missing.
   - When reading a rollout JSONL: locate via `updated_at` date folder first, then bounded reverse-date filename scan (`*<id>.jsonl`); distinguish `lookupStatus: "found" | "not_found_within_scan_limit" | "missing_file"`.
   - Enforce per-line byte ceiling (`LIMITS.maxRolloutLineBytes = 256 KB`) while reading chunks so huge `world_state` lines are skipped without buffering in RAM; gracefully skip truncated final lines being appended live.

---

## 2. File Ownership

- **Shared (`src/shared/schemas.mjs`, `CONTRACT.md`, `package.json`)**: Frozen; both sides import constants and Zod schemas from `src/shared/schemas.mjs`.
- **Backend (Codex owns)**:
  - `src/backend/capabilities.mjs`
  - `src/backend/storage.mjs`
  - `src/backend/worktree.mjs`
  - `src/backend/board-store.mjs`
  - `src/backend/board-mcp.mjs`
  - `src/backend/local-sessions.mjs`
  - `src/backend/engine-appserver.mjs`
  - `src/backend/engine-exec.mjs`
  - `src/backend/engine-manager.mjs`
  - `src/backend/work-orders.mjs`
  - `src/backend/friction-store.mjs`
  - `src/backend/terminal-launcher.mjs`
  - `src/backend/app-service.mjs`
  - `src/backend/turn-control.mjs`
  - `src/backend/codex-server.mjs`
  - `src/backend/agy-server.mjs`
  - `scripts/wait-job.mjs`
  - `scripts/watch-terminal.mjs`
  - `tests/backend/*.test.mjs`
- **Frontend, Desktop Shell & Plugin Shell (Antigravity owns)**:
  - `src/desktop/main.mjs`, `src/desktop/preload.cjs`, `src/desktop/backend-worker.mjs`, `src/desktop/window-state.mjs`
  - `src/ui/types.ts`, `src/ui/mock-snapshot.ts`, `src/ui/styles.css`, `src/ui/index.html`, `src/ui/app.ts`
  - `scripts/build-ui.mjs`, `scripts/install-plugin.mjs`
  - `plugin.json`, `mcp_config.json`, `assets/logo.svg`, `rules/AGENTS.md`, `skills/codex-collab/SKILL.md`
  - `tests/contract/*.test.mjs`

---

## 3. Data Directory, Locking & Signal Semantics (`${DATA_DIR}`)

Resolved via `--data-dir <path>` → `process.env.PLUGIN_DATA` → `~/.gemini/antigravity/plugin_data/agy-codex-bridge`.

- `settings.json`, `jobs.json`, `work-orders.json`, `friction-logs.json`, `reverse-calls.jsonl`, `boards/<sha256(sessionId)>.json`, `signals/<jobId>.w<n>.json`, `signals/board.<hash>.json`, `worktrees/<jobId>/`, `tmp/`.
- **Atomic Turn Reservation**: `codex_whip` atomically reserves `whipCount = job.whipCount + 1` under the jobs lock and rejects overlapping turns on a running `jobId` or active `threadId`.
- **Commit-Before-Signal**: Persist terminal job state to `jobs.json` BEFORE atomically writing `signals/<jobId>.w<n>.json` (validated against `JobSignalSchema`).
- **Monotonic Board Sequence**: `board_clear` deletes pins and messages but preserves `seq` (and records `clearedSeq`), so `readBoard(sinceSeq)` sets `gap: true` whenever messages after `sinceSeq` were cleared or trimmed.
- **`wait-job.mjs` Recoverable Waiting**:
  - Registers `fs.watch` on `signals/` FIRST, then immediately scans persisted signals + persisted board messages (`seq > board_since`), then rescans on fs events and 5s ticks (signal files are wakeup hints, never the sole source of board alerts).
  - Trigger outputs (stdout JSON, exit `0`):
    - Single job (`--job`): `{ trigger: "job_done", signal: JobSignal }`
    - Multi job (`--jobs`, `--mode any` or `--mode all`): `{ trigger: "jobs_done", mode: "any" | "all", completed: JobSignal[], pending: Array<{ jobId: string, whipCount: number }> }`
    - Board alert (`to === "overseer"` or `type` in `["blocker", "question", "critique"]`): `{ trigger: "board_alert", sessionId, seq, gap, lastMessage: BoardMessage }`
  - Timeout exits `2`; invalid args exits `1`.

---

## 4. MCP Tools & Resource Contracts

### 4.1 MCP App Resource (`codex-server.mjs`)
- URI: `APP_URI = "ui://agy-codex-bridge/monitor.html"`
- `mimeType`: `APP_MIME_TYPE = "text/html;profile=mcp-app"`
- Resource descriptor AND returned contents include `_meta: { ui: { prefersBorder: false } }`.
- Serves `${PLUGIN_ROOT}/dist/monitor.html` (or clear fallback HTML if not yet built).

### 4.2 Agent-Facing Tools (`codex-server.mjs`)
1. `open_bridge_monitor({ session_id?, job_id?, tab? })` — `_meta: { ui: { resourceUri: APP_URI }, "com.google.antigravity/ui": { entrypoints: [{ type: "aux_pane", title: "Codex Bridge" }, { type: "global", title: "Codex Bridge" }] } }`. Returns text summary + `structuredContent: Snapshot` (with `requestedTab: tab` if provided, validated by `SnapshotSchema`).
2. `codex_dispatch({ prompt, session_id?, title?, agent_name?, cwd?, sandbox?, worktree?, enable_board?, engine?, model?, reasoning_effort?, developer_instructions?, resume_local_thread_id?, require_critique?, wait_seconds? })`
3. `codex_whip({ job_id, session_id, prompt, sandbox?, model?, reasoning_effort?, wait_seconds? })`
4. `codex_status({ job_id?, session_id?, scope? })`
5. `codex_trace({ job_id, session_id?, types?, offset?, limit? })`
6. `codex_abort({ job_id, session_id?, reason? })`
7. `codex_worktree_cleanup({ job_id, session_id?, force? })`
8. `codex_list_local_sessions({ query?, cwd_contains?, limit? })` → `{ sessions: LocalSessionSummary[], sourceInfo: LocalSessionSourceInfo }`
9. `codex_read_local_session({ thread_id, tail_turns?, include_tools?, max_chars_per_turn?, max_total_chars? })` → `LocalSessionDetail` (uses `id` matching `LocalSessionDetailSchema`)
10. `codex_queue_message({ thread_id, message, resume?, cwd? })`
11. `bridge_health({ refresh? })` → `HealthReport`
12. `codex_log_friction({ summary, category?, severity?, phase?, detail?, suggestion?, duration_ms?, job_id?, work_order_id?, session_id?, source? })` → `{ frictionRecord }`
13. `codex_list_friction({ session_id?, scope?, status?, category?, limit? })` → `{ records, summary, total, openCount }`
14. `codex_export_friction({ session_id?, scope?, status?, friction_ids? })` → `{ markdown, count, openCount, frictionIds }`
15. `board_read`, `board_post`, `board_pin`, `board_clear` (all require valid `session_id`)

### 4.3 App-Only UI Tools (`_meta: APP_ONLY_META`)
1. `app_get_snapshot({ session_id?, scope?, selected_job_id?, include_diff? })` → `structuredContent: Snapshot`
2. `app_update_settings({ model?, reasoningEffort?, sandbox?, engineMode?, workOrderMode?, autoOpenTerminal?, terminalMode?, maxWaitSeconds? })` → `structuredContent: Snapshot`
3. `app_control_engine({ action: "connect" | "reconnect" | "stop" | "switch_exec" | "switch_app_server" })` → `structuredContent: Snapshot`
4. `app_abort_job({ job_id, session_id? })` → `structuredContent: Snapshot`
5. `app_delete_job({ job_id, session_id? })` → `structuredContent: Snapshot`
6. `app_clear_history({ session_id?, scope? })` → `structuredContent: Snapshot`
7. `app_board_post({ session_id, body, type?, to? })` → `structuredContent: Snapshot`
8. `app_board_pin({ session_id, key, title, content })` → `structuredContent: Snapshot`
9. `app_board_unpin({ session_id, key })` → `structuredContent: Snapshot`
10. `app_board_clear({ session_id })` → `structuredContent: Snapshot`
11. `app_list_local_sessions({ query?, cwd_contains?, limit? })` → `structuredContent: { sessions: LocalSessionSummary[], sourceInfo: LocalSessionSourceInfo }`
12. `app_read_local_session({ thread_id, tail_turns?, include_tools? })` → `structuredContent: LocalSessionDetail`
13. `app_list_reverse_logs({ limit? })` → `structuredContent: { entries: ReverseCallRecord[], total: number }`
14. `app_run_health_check({ refresh? })` → `structuredContent: { health: HealthReport }`
15. `app_open_terminal({ session_id?, scope?, job_id?, thread_id?, cwd?, mode? })` → `structuredContent: { launched: true, terminalKind, mode, jobId, threadId, pid }`. Supply exactly one target. For a job, session scope requires a session ID and all scope allows any visible job. Job Detail and Work Order Detail use the configured mode by default. Local History Detail uses `thread_id`, an optional `cwd`, and `tui-only`. A local thread already running in the bridge waits for that tracked round. The response acknowledges that the terminal process started. The watcher reports later resume errors in the terminal.
16. `app_log_friction`, `app_update_friction`, `app_clear_friction`, `app_export_friction` → sidebar friction capture, status/resolution note tracking (`open` / `resolved` / `dismissed`), cleanup, and Markdown report export.

### 4.4 Standalone terminal & Friction Telemetry

- `Settings.autoOpenTerminal` defaults to `false` and is shared by the Tasks header switch and Settings drawer. When enabled, starting a dispatched or rework job makes a best-effort terminal launch. Current jobs and manual launches remain available regardless of the toggle.
- `Settings.terminalMode` defaults to `watch-then-tui`. This mode streams saved events before running `codex resume`. `log-only` shows events and the final response without requiring Codex CLI capabilities. `tui-only` waits for a running round and resumes without printing the event stream.
- The launcher writes a one-use JSON spec under `${DATA_DIR}/tmp/`. The watcher consumes it and reads atomically committed job snapshots for the specified `jobId` and `whipCount`. Terminal state follows exec process exit or app-server turn completion and a bounded attempt to unsubscribe and observe thread unload. The watcher checks for another active bridge turn before launching the TUI. Codex owns the cross-process writer lock.
- The interactive command requires a TTY, runs with the effective job directory and sandbox where applicable, and reports spawn errors and unsuccessful exits. An installed CLI without the required job sandbox flag can still display job logs.
- Windows prefers `wt.exe`. If absent or a launch argument includes `;`, Windows PowerShell launches the watcher in a new console using literal, quoted path arguments. Standard npm `.cmd` shims are resolved to their Node entrypoints. Both launch stages drop `TERM=dumb` and retain a usable `TERM` value.

### 4.5 Reverse MCP Server (`agy-server.mjs`)
- `agy_consult({ prompt, cwd?, conversation_id?, model?, effort?, timeout_seconds? })`
- `agy_list_conversations({ limit? })`
- `agy_bridge_health({ refresh? })`

---

## 5. Authoritative Schemas
All wire shapes (`Snapshot`, `HealthReport`, `LocalSessionSummary`, `LocalSessionDetail`, `LocalSessionSourceInfo`, `ReverseCallRecord`, `WorkOrder`, `FrictionRecord`, `TokenUsage`, `UsageSummary`, `DesktopWindowState`, `DesktopSummary`, `AbortRequest`, `AbortAck`, `JobSignal`, `BoardSignal`) and the canonical 22-item `APP_TOOL_NAMES` registry are defined as executable Zod schemas in `src/shared/schemas.mjs` and mirrored in `src/ui/types.ts`.

### 5.1 Shared App Service & Desktop IPC Contract (`v0.3.0`)
- `src/backend/app-service.mjs` exports `createAppService({ store, boards, workOrders, friction, engine, openTerminal, health, listScopedFriction, exportFrictionReport, home, turnControl })`:
  - `appTools`: ordered array of `{ name, fields, description, handler }` covering all 22 `APP_TOOL_NAMES` with Zod validation.
  - `invokeAppTool(name, rawArgs)`: validates `name` against `APP_TOOL_NAMES`, parses `rawArgs` with the tool's Zod schema, and invokes `handler`.
  - `snapshot(args)`: returns `SnapshotSchema`-validated snapshot including `usageSummary` (`buildUsageSummary`).
  - `getDesktopSummary()`: lightweight read of persisted `jobs.json`, `work-orders.json`, `friction-logs.json`, `settings.json`, and local engine info returning `DesktopSummarySchema` (no worktree diff, no CLI probe).
- `src/backend/turn-control.mjs` exports `TurnControl` (cancellation-only inbox under `${DATA_DIR}/signals/abort/`):
  - Each `EngineManager` has a unique `ownerInstanceId` persisted on `running` jobs alongside `ownerPid`.
  - `engine.abort()` aborts locally if owned by this instance, or submits an atomic `AbortRequest` and awaits an `AbortAck` / terminal commit for foreign live owners.
- **Token Usage Telemetry**:
  - `engine-appserver.mjs` listens for `thread/tokenUsage/updated` (and `turn/completed` usage if present) and calls `ctx.onUsage(normalized)`.
  - `engine-exec.mjs` parses `turn.completed.usage` and calls `ctx.onUsage(normalized)` (accumulating across `whip` rounds when resuming).
  - `local-sessions.mjs` captures `token_count` / `token_usage_record` into `LocalSessionDetail.tokenUsage` and exports `readRolloutTokenUsage(threadId, home)` for post-turn backfill.
  - `agy-server.mjs` optionally extracts `usage` from `agy -p --output-format json` into `ReverseCallRecord.tokenUsage`.
- **Electron Floating HUD (`src/desktop/*`)**:
  - `electron` lives in `devDependencies` (excluded from `install-plugin.mjs --copy` `npm ci --omit=dev`).
  - Electron main spawns `src/desktop/backend-worker.mjs` using a real Node executable (so `process.execPath` inside backend/MCP helpers is `node`, never `electron.exe`), serves `dist/monitor.html` over custom `bridge-app://` protocol with strict CSP, `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, sender origin/top-frame validation, opaque frameless `BrowserWindow` (`thickFrame: true`), separate persisted expanded bounds & mini-pill position in `${DATA_DIR}/desktop-window.json`, always-on-top pin toggle, collapsible mini status pill, and Windows system tray persistence.
