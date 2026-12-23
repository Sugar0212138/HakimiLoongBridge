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

Read only the specialist guide relevant to the current step. Start with
[task planning](../task-planning/SKILL.md) for dependent work or
[codebase exploration](../codebase-exploration/SKILL.md) to locate an entry point.
Use [systematic debugging](../systematic-debugging/SKILL.md) for a reproducible
failure, [review](../code-review/SKILL.md) to assess a patch, and
[verification](../result-verification/SKILL.md) before accepting results.
For research, select [experiment design](../experiment-design/SKILL.md),
[source evidence](../literature-evidence/SKILL.md), or
[performance analysis](../performance-analysis/SKILL.md) as appropriate.
Projects can opt into [CUDA](../cuda-optimization/SKILL.md),
[numerical validation](../numerical-validation/SKILL.md) and
[ray tracing](../ray-tracing-research/SKILL.md) guidance.
Ordinary chat needs none of these. The guides do not grant tool permissions.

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
3. For a long build or experiment use `wait_seconds=0`. Once running, use the returned `waitCommand` once via `run_command` with `WaitMsBeforeAsync=500`. Set the host notification window to cover its `--timeout-seconds` when supported. If the host cannot wait that long, let Bridge store the receipt and report the job ID. An expired wait never cancels the job. Avoid status loops, quota probes and duplicate submissions.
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

## 6. Dual-Controller Background Job Service (AGY + Gemini Web)
- Both AGY (stdio MCP) and Gemini Web (Streamable HTTP MCP, loopback by default) share the same independent local Codex job service (`src/backend/job-daemon.mjs` + `${DATA_DIR}/service-jobs.json`).
- **Querying a job by ID (`/codex job <job_id>` / cross-entry lookup)**: Call `codex_status(job_id=<job_id>)` (and `codex_trace(job_id=<job_id>)` for events). This inspects both legacy AGY jobs and shared background jobs (including tasks submitted by Gemini Web while AGY was closed) without launching a new Codex process.
- **Read-only cross-entry policy**: When `controller !== "agy"`, `codex_status` reports `canTakeOver: false` (`查得到，但不能接管`). `codex_whip` and `codex_abort` refuse cross-controller modification until the local user explicitly confirms handoff via `node scripts/bridge-service.mjs handoff --job <job_id> --to agy --confirm <name>`.
- **Background survival**: When `job-daemon` is running, `codex_dispatch` delegates background turns to the standalone daemon so closing AGY does not kill running Codex tasks. If the daemon or Web MCP server is stopped, AGY falls back transparently to its legacy in-process engine while retaining full read access to historical receipts.
