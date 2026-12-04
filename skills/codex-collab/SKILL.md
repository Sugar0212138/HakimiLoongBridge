---
name: codex-collab
description: >-
  On-demand workflow for orchestrating local OpenAI Codex via agy-codex-bridge:
  reading local ~/.codex history, dispatching read-only reviews or worktree-isolated
  coding/experiment tasks, handling blackboard critiques, waiting asynchronously
  without timeouts, and diagnosing codex/agy version drift. Trigger when the user
  mentions Codex, asks for a second-opinion review, wants to read local Codex
  history, delegates coding/experiments to Codex, or checks bridge health.
---

# Codex Collaboration SOP (`agy-codex-bridge`)

## 1. Session Binding & Sidebar
- Always pass `session_id` from `<user_information>` (`Conversation ID`) to `open_bridge_monitor`, `codex_dispatch`, `codex_whip`, `codex_status`, and `board_*` tools.
- Call `open_bridge_monitor(session_id=<Conversation ID>)` once when starting Codex collaboration in a conversation so the sidebar binds cleanly.
- The user can enable `autoOpenTerminal` in the **Tasks** header or **Settings** drawer. Settings offers `watch-then-tui` (stream the job, then resume), `log-only` (keep the logs and final response), and `tui-only` (resume after the running round releases the thread). Auto-open is off by default.
- To open a window manually, the user can click **终端 / Codex** in Job Detail or Work Order Detail, or **在终端打开 Codex** in Local History Detail. These buttons call the app-only `app_open_terminal` tool. Local History uses `tui-only`.
- `src/backend/terminal-launcher.mjs` starts `scripts/watch-terminal.mjs` through `wt.exe` on Windows, with a PowerShell console fallback for missing Windows Terminal or semicolon-containing paths. The launcher resolves standard npm `.cmd` shims directly and removes `TERM=dumb` for the interactive terminal.

## 2. Reading Existing Local Codex History (Read-Only)
1. Call `codex_list_local_sessions(query?, cwd_contains?, limit?)` to locate relevant threads in `~/.codex`.
2. Call `codex_read_local_session(thread_id, tail_turns=12)` to inspect structured turns safely (never read raw multi-MB rollout JSONLs directly into context).
3. To continue a prior local Codex thread under overseer tracking, pass `resume_local_thread_id: <thread_id>` to `codex_dispatch` (keeping `sandbox: "read-only"` unless write work is authorized).

## 3. Dispatching Tasks

### Track A — Read-Only Critique / Code Review / Investigation
1. Pass `sandbox: "read-only"`, explicit `cwd`, target files, and `require_critique: true`.
2. When finished, verify every non-trivial claim against the actual files before reporting to the user.

### Track B — Coding / Refactoring / Running Experiments
1. Write a concrete Work Order spec and pass `title`, `goal`, `scope_files`, `constraints`, `verification`, and `prompt` to `codex_dispatch` with `sandbox: "workspace-write"` and `worktree: true` whenever `cwd` is a Git repository.
2. Under default `workOrderMode: "write-confirm"`, `codex_dispatch` returns `status: "awaiting_user_approval"` with a `draft` Work Order (`WO-xxx`). Briefly show the Work Order summary and invite the user to review/edit options and click **确认并派发给 Codex** in the **工单 (Work Orders)** tab. (Read-only dispatches auto-create a Work Order and run immediately.)
3. Once running, execute the returned `waitCommand` via `run_command` (`WaitMsBeforeAsync=500`, `NotificationTimeoutSeconds=600`), stop calling tools, and wait for reactive completion wakeup.
4. On wake:
   - If `trigger === "board_alert"`, call `board_read`, evaluate Codex's `question` / `blocker` / `critique` critically, respond via `board_post` + `codex_whip` if needed.
   - When terminal, call `codex_status(job_id, session_id)` and `codex_trace(job_id, types=["cmd", "patch", "error"])` as needed, independently inspect `git diff`, and run verification commands yourself. Record the review verdict via `codex_update_work_order(work_order_id, status="approved"|"rework", decision_note=...)`.
5. Limit `codex_whip` rework loops to at most 3 rounds. After integrating verified changes from a worktree, run `codex_worktree_cleanup(job_id, session_id)`. Use `codex_export_work_orders` whenever the user wants a Markdown archive of selected Work Orders.

## 4. Logging Dispatch & Execution Friction (`friction-logs.json`)
- Engine fallbacks, sandbox downgrades, sync wait timeouts, multi-round `whip` rework, worktree fallbacks, cancelled drafts, terminal launch fallbacks, and reverse errors are recorded automatically.
- Whenever you observe another clunky step during delegation or verification (e.g., unclear prompt scope, worktree missing uncommitted local files, tool sandbox block, environment quirk), call `codex_log_friction(summary, category?, severity?, phase?, detail?, suggestion?, job_id?, work_order_id?, session_id?)`.
- Use `codex_list_friction` / `codex_export_friction` (or the **卡顿** tab in the sidebar) to review high-frequency friction categories and plan targeted bridge optimizations.

## 5. Handling Version Drift (`codex` or `agy` Updates)
- Run `bridge_health(refresh=true)` if Codex or AGY behaves unexpectedly after an update.
- If `engine.activeDriver === "exec"` (auto-degraded from `app-server`), report the `fallbackReason` briefly; normal dispatch/resume continues working via `codex exec --json`.
