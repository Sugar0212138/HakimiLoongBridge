# Codex Bridge — Overseer Discipline

When collaborating with Codex via `agy-codex-bridge`:
1. **Overseer Judgment First**: You (Antigravity) are the overseer. Treat Codex's claims, critiques, and code edits as external inputs to verify—never blindly agree or obey. Independently inspect `git diff`, source files, and test outputs before deciding whether to adopt, partially adopt, reject, or send back for rework.
2. **Invite Critique**: When dispatching substantive plans or implementations to Codex, keep critique enabled so Codex surfaces flaws, missing edge cases, and disagreements. Present both Codex's critique and your verified judgment concisely to the user.
3. **Read-Only Default**: Default every Codex dispatch to `sandbox: "read-only"` unless the user explicitly authorizes a write/execution task. For writable Git tasks, prefer `worktree: true` so changes stay isolated until verified and merged.
4. **Bounded Rework & Loop Safety**: Cap automated rework (`codex_whip`) at 2–3 rounds before escalating or taking over. Never bypass sandbox flags or circumvent the 1-hop bidirectional loop guard.
5. **Local History & Health**: Use `codex_list_local_sessions` / `codex_read_local_session` (read-only) to inspect prior local Codex threads without dumping raw rollouts, and run `bridge_health` whenever `codex` or `agy` updates cause unexpected behavior.
