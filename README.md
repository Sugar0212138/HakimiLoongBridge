# agy-codex-bridge

Bidirectional **Antigravity (Overseer) ↔ OpenAI Codex (Executor & Critic)** plugin with a **shadcn/ui** sidebar monitor, dual-engine version-drift fallback (`app-server` + `exec`), streaming `~/.codex` local history reader, detached Git worktree isolation, session blackboard, and a fail-closed 1-hop reverse MCP bridge.

## Architecture Highlights

- **Antigravity as Overseer (`rules/AGENTS.md`)**: Codex writes code, runs experiments, and surfaces explicit plan critiques (`## Plan Critique & Risks`), while Antigravity independently verifies `git diff` and tests before adopting or merging anything.
- **Read-Only by Default & Work Orders (`WO-001`...)**: Sidebar sandbox ceiling defaults to `read-only` and `workOrderMode` defaults to `write-confirm` — read-only tasks auto-record a structured Work Order and run immediately, while writable tasks create an editable `draft` Work Order awaiting user confirmation in the sidebar (with 1-click mode toggle and multi-select Markdown export). Writable Git tasks prefer detached worktree isolation (`worktree: true`) and explicit cleanup.
- **Dual-Engine Version-Drift Protection**:
  - Primary: `codex app-server --stdio` (streaming events, dynamic `model/list`, native `turn/interrupt`).
  - Safe Fallback: `codex exec --json` + `codex exec resume` when `app-server` fails before `turn/start` (never auto-replays after `turn/start` on a writable turn to avoid double mutations).
  - Live capability probing (`bridge_health`) checks `codex` and `agy` binary paths, versions, and flags automatically.
  - Built-in Windows headless safeguards: closes `stdin` on `codex exec` and passes `windows.sandbox="unelevated"` by default (overridable via `CODEX_WINDOWS_SANDBOX`) to avoid hangs when `~/.codex/config.toml` specifies `[windows] sandbox = "elevated"`.
- **Bounded-Memory Local History Reader**: Read-only streaming parser for `~/.codex/session_index.jsonl` and `~/.codex/sessions/YYYY/MM/DD/*.jsonl` with per-line byte caps (skipping multi-MB `world_state` blobs cleanly).
- **Bidirectional 1-Hop Reverse Bridge (`src/backend/agy-server.mjs`)**: Registered in Codex via `codex mcp add antigravity`, runs `agy -p --mode plan --disable-slash-commands --output-format json`, enforces fail-closed `AGY_CODEX_HOP` 1-hop limit, and logs every consultation to the sidebar's Reverse Logs tab.
- **shadcn/ui Sidebar (`dist/monitor.html`)**: Light/Dark theme synchronized with Antigravity host tokens; also supports standalone browser preview mode directly by opening `dist/monitor.html`.

## Quick Start

```powershell
npm.cmd install --no-audit --no-fund
npm.cmd run build:ui
npm.cmd test
npm.cmd run install:plugin
```

By default on Windows, `install:plugin` creates a zero-copy directory junction at `~/.gemini/config/plugins/agy-codex-bridge` pointing directly to this repository (`D:\agy-codex-bridge`) and stores runtime data/worktrees in `D:\agy-codex-bridge-data` (customizable via `--data-dir <path>`, or `--copy` for a standalone copy).

To inspect what the installer will do without modifying system configs:

```powershell
node scripts/install-plugin.mjs --dry-run
```

Use `--dry-run --copy` to check the standalone package contents, including
`src/backend/terminal-launcher.mjs` and `scripts/watch-terminal.mjs`.

To uninstall:

```powershell
node scripts/install-plugin.mjs --uninstall
```

## Standalone Codex terminal

The **Tasks** header and the **Settings** drawer share the **Auto-open terminal**
toggle (`autoOpenTerminal`, off by default). Turn it on to open a window when a job
is dispatched or a rework turn starts. Choose the behavior in Settings.

| Mode | Behavior |
| --- | --- |
| `watch-then-tui` (default) | Stream the job's retained and live logs, then run `codex resume` when the round ends with a thread ID. |
| `log-only` | Stream logs and keep the final response visible. Press Enter to close. |
| `tui-only` | Open `codex resume` as soon as the thread is available for handoff. For a running job, the window waits without streaming its logs. |

Click **终端 / Codex** in Job Detail or Work Order Detail to open the linked job in
the selected mode. Click **在终端打开 Codex** in Local History Detail to resume that
thread directly. These buttons call the app-only `app_open_terminal` tool and work
with auto-open turned off. Closing the watcher leaves a running bridge job active.

`src/backend/terminal-launcher.mjs` prefers Windows Terminal (`wt.exe`) and uses
Windows PowerShell to open a separate console if `wt.exe` is absent or an argument
contains a semicolon. It resolves standard npm `.cmd` shims to their Node entrypoint
and removes `TERM=dumb` before launch. `scripts/watch-terminal.mjs` reads the job
state and requires interactive input and output before starting the Codex TUI.
The interactive session uses the job's execution directory and sandbox when opened
from a job. Local History uses the user's normal Codex configuration.

Codex can refuse a resume while another process owns the thread. The bridge app-server
requests unload after its turn. If an older CLI retains the thread, stop the bridge
engine after its jobs finish, then reopen the terminal.

## Ownership & Contract

See [CONTRACT.md](./CONTRACT.md) and [src/shared/schemas.mjs](./src/shared/schemas.mjs) for the authoritative schemas and tool contracts.
