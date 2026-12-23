# agy-codex-bridge 轻量化与运行时降负载优化计划

> 日期：2026-12-09  
> 目标：在不影响核心编排能力与契约测试的前提下，系统性降低本项目在待机与运行时的 CPU 占用、内存常驻、磁盘 I/O 及高频子进程开销。

---

## 一、现状开销诊断

当前运行时负担主要集中在以下四类热点：

1. **高频空转轮询与无缓存重复读盘 / 校验（空闲 CPU 与磁盘 I/O 最大头）**
   - 前端桌面展开态固定每 `2.5s` 拉取全量 `app_get_snapshot`（[`src/ui/app.ts`](../src/ui/app.ts)）。
   - Electron 主进程 `summaryTimer` 可见每 `1.8s`、隐藏到托盘每 `5s` 拉取 `desktop_summary`，且每次无条件重建原生托盘菜单（[`src/desktop/main.mjs`](../src/desktop/main.mjs)）。
   - `TurnControl` 每 `400ms` 对 `signals/abort` 执行 `fs.readdir`，即使 `fs.watch` 正常且本进程无活跃任务也在空转（[`src/backend/turn-control.mjs`](../src/backend/turn-control.mjs)）。
   - `liveClockTimer` 在运行期间每 `250ms` 执行一次全局 `document.querySelectorAll("[data-live-since]")`（[`src/ui/app.ts`](../src/ui/app.ts)）。
   - 每次 `app_get_snapshot` 都会从磁盘重读并全量解析/Zod 校验 `jobs.json`、`settings.json`、`work-orders.json`、`friction.json`、`boards/*.json`、`overseer-threads.json`（后者被 `overseer.list()` 连续读取两遍），并触发 `healthReport()` 流式重读整个 `~/.codex/session_index.jsonl` 与 `reverse-calls.jsonl`。

2. **高频 spawn 外部子进程（瞬时 CPU 抖动最大头）**
   - 停留在 `orders` / `diff` / `overview` 页签且选中 worktree 任务时，`app_get_snapshot` 默认携带 `include_diff: true`，导致 [`worktreeDiff`](../src/backend/worktree.mjs) 每 `2.5s` 连续 spawn 3 次 `git` 子进程（`git status`、`git diff --stat`、`git diff`）。
   - `OverseerManager` 后台定时 spawn `agy conversations list --limit 0`（每 `60s`）与 `agy usage`（每 `3min`）（[`src/backend/overseer-manager.mjs`](../src/backend/overseer-manager.mjs)）。
   - `readCodexQuota()` 走 rollout 回退时扫描最近 14 天目录（最多 80 个文件）并读取最多 6 个文件末尾各 `512KB`（[`src/backend/local-sessions.mjs`](../src/backend/local-sessions.mjs)）。

3. **多层常驻进程叠加（内存基线最大头）**
   - Electron 主进程 + Chromium Renderer + GPU + Network/Utility 进程（基线约 `150–300MB`）。
   - 主进程额外 spawn 一个独立的系统 Node.js 进程运行 [`src/desktop/backend-worker.mjs`](../src/desktop/backend-worker.mjs)（额外 `40–80MB` + 全量快照 JSON 双层 IPC 序列化）。
   - 打开浮窗查配额即触发 [`engine.readCodexQuota()`](../src/backend/engine-manager.mjs) 自动 `app.connect()` 拉起 `codex app-server` 子进程，且缺少空闲自动退出机制，启动后一直常驻到手动停止或退出。

4. **前端单包体积与渲染开销**
   - [`dist/monitor.html`](../dist/monitor.html) 约 `948 KB`，其中 `140 KB` CSS（`styles.css` + `studio.css`）在 [`scripts/build-ui.mjs`](../scripts/build-ui.mjs) 中未压缩直接内联。
   - 同时打包了 Studio（`223 KB`）、旧版 Classic（`341 KB`）及 `mock-snapshot.ts`（`20 KB`）。
   - 样式中含 `backdrop-filter: blur(3px)`（[`src/ui/studio.css`](../src/ui/studio.css)）以及多处 `infinite` CSS 动画。

---

## 二、分阶段优化方案

### 第一阶段：消除空闲 CPU 与高频 I/O（零架构风险，优先实施）

目标：将待机状态 CPU 占比压至接近 `0%`，消除无意义的 `git` spawn 与重复读盘。

- [ ] **P1.1 拆分 `git diff` 出高频快照轮询**
  - 涉及文件：`src/ui/app.ts`、`src/backend/app-service.mjs`、`src/backend/worktree.mjs`
  - 改动点：
    - `app_get_snapshot` 静默轮询默认 `include_diff: false`。
    - 仅在用户切换到 Diff 视图、点击手动刷新或任务状态变更时按需拉取 diff（或为 `worktreeDiff` 增加短 TTL / 工作区变更缓存）。
- [ ] **P1.2 空闲停轮询 + 托盘摘要去重**
  - 涉及文件：`src/ui/app.ts`、`src/desktop/main.mjs`
  - 改动点：
    - 桌面展开状态下，无 running 任务时停止 `2.5s` 定时轮询；改为写操作完成后立即刷新 + 监听后端变更事件（或数据目录 `fs.watch` 防抖通知）。
    - `main.mjs` 中 `updateTrayVisuals()` 对摘要关键字段做浅比较，无变化时不重建 `Menu.buildFromTemplate`、不推送 `bridge:summary`。
    - 窗口隐藏到托盘且无运行任务时，将 `summaryTimer` 间隔拉长至 `30s+` 或暂停并由事件驱动唤醒。
    - `liveClockTimer` 由 `250ms` 调整为 `1000ms`，页面不可见时暂停。
- [ ] **P1.3 `TurnControl` 按需启用与降频**
  - 涉及文件：`src/backend/turn-control.mjs`、`src/backend/engine-manager.mjs`
  - 改动点：
    - 当 `fs.watch` 成功建立时，将兜底轮询从 `400ms` 拉长至 `5000ms–10000ms`。
    - 或仅在 `engine.live.size > 0`（本进程有活跃任务）时启动 `TurnControl`，空闲时自动 `stop()`。
- [ ] **P1.4 `healthReport()` 与统计接口加缓存**
  - 涉及文件：`src/backend/capabilities.mjs`、`src/backend/local-sessions.mjs`、`src/backend/storage.mjs`、`src/backend/app-service.mjs`
  - 改动点：
    - 为 `health()` 结果增加 `60s` TTL 缓存（仅在手动执行 `app_run_health_check` 或设置变更时 `refresh: true`）。
    - `sessionHealth()` 按 `session_index.jsonl` 的 `mtimeMs + size` 缓存条目计数，避免每次流式全量重读。
    - `store.reverseLogs(0)` 按 `reverse-calls.jsonl` 的 `mtimeMs + size` 缓存总行数，不再逐行 `JSON.parse` + Zod 校验。
- [ ] **P1.5 JSON Store 读缓存与消除双读 / 重复校验**
  - 涉及文件：`src/backend/storage.mjs`、`src/backend/work-orders.mjs`、`src/backend/friction-store.mjs`、`src/backend/board-store.mjs`、`src/backend/overseer-manager.mjs`、`src/backend/app-service.mjs`
  - 改动点：
    - 封装通用 `mtimeMs + size` 文件级读缓存，文件未修改时直接复用内存对象，跳过 `fs.readFile`、`JSON.parse` 与逐条 Zod `.parse()`。
    - 修复 `overseer.list()` 连续读两遍 `overseer-threads.json` 的问题（合并 `recoverInterrupted()` 与 `readState()`，且仅在启动或文件更新时检测死进程）。
    - `app_get_snapshot` 支持 `if_revision` / `etag` 短路，无变更直接返回轻量响应；逐步将 `turns` 长文本与事件流拆分到按需详情查询，缩小每次快照 IPC 载荷。

---

### 第二阶段：压低常驻内存（保留 Electron，预计内存降 50%–70%）

目标：管住常驻子进程与隐藏态 Chromium 内存，精简前端包。

- [ ] **P2.1 `codex app-server` 空闲自动回收 + 禁止配额轮询自动拉起**
  - 涉及文件：`src/backend/app-service.mjs`、`src/backend/engine-manager.mjs`、`src/backend/engine-appserver.mjs`
  - 改动点：
    - `getCachedCodexQuota()` 在 `app-server` 尚未启动时，仅走本地 rollout/缓存或手动刷新，不因被动轮询而自动 `app.connect()`。
    - 为 `AppServer` 增加可配置的空闲超时（如 `5–10 分钟` 无活跃 turn 自动 `stop()`），下次派发任务时按需冷启动。
- [ ] **P2.2 `agy` 后台探测改为按需懒加载**
  - 涉及文件：`src/backend/overseer-manager.mjs`、`src/backend/app-service.mjs`
  - 改动点：
    - `agy conversations list` 与 `agy usage` 不再随普通快照后台周期 spawn；改为仅在展开对应面板/弹窗或用户点刷新时触发，并适当延长缓存 TTL。
- [ ] **P2.3 托盘休眠释放渲染窗口**
  - 涉及文件：`src/desktop/main.mjs`
  - 改动点：
    - 隐藏到托盘超过一定时间（如 `2 分钟`）且无阻塞对话框时，销毁 `BrowserWindow` 仅保留系统托盘，释放 Chromium Renderer + GPU 进程内存（约 `120–250MB`）。
    - 点击托盘图标时按保存的窗口状态即时重建窗口。
- [ ] **P2.4 合并 `backend-worker.mjs` 进 Electron 主进程（可选）**
  - 涉及文件：`src/desktop/main.mjs`、`src/desktop/backend-worker.mjs`、`src/backend/engine-manager.mjs`
  - 改动点：
    - 显式向子工具（`board-mcp.mjs` / `agy-server.mjs`）传递 `resolveNodeExecutable()`，避免依赖 `process.execPath`。
    - 主进程直接承载 `createWorkerRuntime()`，省去一个独立 Node.js 进程（`40–80MB`）及一层进程间 JSON IPC 序列化。
- [ ] **P2.5 Electron 渲染与前端产物瘦身**
  - 涉及文件：`scripts/build-ui.mjs`、`src/desktop/main.mjs`、`src/ui/app.ts`、`src/ui/studio.css`、`src/ui/styles.css`
  - 改动点：
    - 在 `scripts/build-ui.mjs` 中使用 `esbuild.transform(..., { loader: "css", minify: true })` 压缩内联 CSS。
    - 生产构建剔除 `mock-snapshot.ts`；评估移除或按需构建旧版 Classic UI，减小 `dist/monitor.html` 体积与解析开销。
    - 移除 `backdrop-filter: blur(3px)`，窗口隐藏或失焦时暂停 CSS `infinite` 动画。
    - 在目标 Windows 机器上评估 `app.disableHardwareAcceleration()` 对 GPU 进程内存与拖拽帧率的权衡。

---

### 第三阶段：架构级极致轻量化（可选，目标常驻内存 < 50–90MB）

若完成一、二阶段后仍希望彻底摆脱 Electron 自带 Chromium 的基线内存：

| 方向 | 预计常驻内存 | 改造范围 | 优缺点 |
| --- | --- | --- | --- |
| **方案 A：本地 HTTP/SSE 服务 + 浏览器 / `msedge --app=`** | ~30–50 MB | 将 `preload` IPC 替换为带一次性 token 的 `127.0.0.1` HTTP/SSE 接口 | 改动最小、零额外浏览器引擎开销、平时可仅跑纯 MCP；但缺少原生胶囊悬浮条与系统托盘 |
| **方案 B：Tauri 2 / 轻量 WebView2 壳** | ~50–90 MB | 重写约 650 行 `src/desktop/main.mjs` 窗口与托盘逻辑，直接复用 `dist/monitor.html` | 复用 Windows 系统 Edge WebView2，保留原生置顶悬浮胶囊与系统托盘；需引入 Rust/原生构建链 |

---

## 三、验收指标与基准验证方法

每个阶段实施前后，使用相同测试场景记录对比数据：

1. **待机测试（浮窗展开、无运行任务，静置 3 分钟）**
   - 观察任务管理器 / PowerShell `Get-Process` 中 `electron`、`node`、`codex`、`git` 进程的 CPU 时间增量、工作集内存（Working Set）与子进程 spawn 次数。
2. **托盘待机测试（最小化到托盘，静置 3 分钟）**
   - 验证 CPU 增量接近 `0`，第二阶段验证托盘休眠后总内存大幅回落且重新唤醒时间 `< 1s`。
3. **运行态测试（选中 worktree 工单 + 主控对话运行中）**
   - 验证 UI 状态、流式输出、托盘红点、工单审批和中止信号仍能及时更新。
4. **自动化回归**
   - 执行 `npm run build:ui` 与 `npm test`，确保后端单测与契约测试全部通过。
