# HakimiLoongBridge

**[Bridge 桌面使用手册](docs/user-manual.md)**　按 `F1` 打开内置帮助中心，离线搜索主控选择、只读派单、查看回执、任务续接和项目接力。遇到发送异常时先看[常见问题](docs/user-manual.md#常见问题)。

使用指南包括[项目授权、长任务与验收](docs/agent-harness.md)和[Gemini 网页收发](docs/gemini-web-control.md)。开发前请看 [Codex 开发约定](AGENTS.md)、[变更记录与架构决策](docs/development/README.md)及[执行与验收路线图](docs/agent-harness-roadmap.md)。

**HakimiLoongBridge**（哈基米 × 龙 双智能体本地协同桥）：面向 **Antigravity（主控 / Overseer）↔ OpenAI Codex（执行器与质疑者 / Executor & Critic）** 的本地双向编排插件与桌面控制台。内置 **Studio / Classic** 双模式界面与 **Electron 可自由拖拽桌面悬浮窗 HUD**（无边框拖拽顶栏、Pin 置顶、可折叠迷你状态胶囊、位置持久化、系统托盘常驻）、全链路 **Token 消耗与上下文占比统计**、双引擎版本漂移保护（`app-server` 优先 + `exec` 安全降级）、跨进程中止投递箱、有界内存 `~/.codex` 本地历史流式读取、Git detached worktree 隔离、会话级协作黑板、结构化工单与审单门禁、独立终端实时滚日志/切换日常 Codex TUI，以及 fail-closed 1-hop 反向只读 MCP 桥接。

> **独立部署说明**：运行时数据、工单、黑板、worktree 隔离工作区均存储在独立的 `--data-dir`（默认位于仓库同级的 `<repo-name>-data` 目录），**不会往你当前打开的业务工作区写入桥接运行文件**。

---

## 1. 核心架构与安全边界

- **Antigravity 主控复核（[rules/AGENTS.md](./rules/AGENTS.md)）**：Codex 负责写代码、跑验证与提出 `## Plan Critique & Risks` 计划质疑；Antigravity 不盲信结论，必须独立核对 `git diff`、源文件与测试输出后才能采纳或合并。
- **默认只读 + 结构化工单（`WO-001`...）**：侧边栏沙箱上限默认 `sandbox="read-only"`，工单审批模式默认 `workOrderMode="write-confirm"`：
  - **只读任务**：自动生成已派发工单并立即执行。
  - **可写任务（`workspace-write`）**：默认生成 `draft` 草稿工单暂停等待用户在侧边栏确认（可修改范围、沙箱与 worktree 选项），并优先在 detached Git worktree 中隔离修改。
- **双引擎版本漂移保护**：
  - **主引擎**：`codex app-server`（JSON-RPC 流式事件、动态 `model/list`、`turn/interrupt` 急停，回合结束后发送 `thread/unsubscribe` 并限时等待 `thread/closed` 释放线程）。
  - **安全降级**：`engineMode="auto"` 下仅在 `turn/start` 提交前失败时自动回退至 `codex exec --json` / `codex exec resume`；若可写回合已提交后发生断链，**绝不自动重放**，而是标记 `indeterminateMutation=true` 提示先核对 diff。
  - **Windows 无头保护**：`codex exec` 默认闭合子进程 `stdin` 并注入 `windows.sandbox="unelevated"`（可通过 `CODEX_WINDOWS_SANDBOX` 覆盖），避免 `~/.codex/config.toml` 中 `elevated` 配置导致后台挂死。
- **有界内存本地历史读取器**：流式读取 `~/.codex/session_index.jsonl` 与 `~/.codex/sessions/YYYY/MM/DD/*.jsonl`，单行上限 `256 KB`，自动跳过超大 `world_state` 行并容忍尾部追加中的截断行。
- **1-Hop 反向只读桥（[src/backend/agy-server.mjs](./src/backend/agy-server.mjs)）**：通过 `codex mcp add antigravity` 注册给 Codex；仅以 `agy -p --mode plan --disable-slash-commands --output-format json` 只读协商，强制 `AGY_CODEX_HOP` fail-closed（超过 `LIMITS.maxHopDepth = 1` 或格式非法一律拦截为 `blocked_hop`），全程写入反向审计日志。

---

## 2. 安装、升级与卸载

### 2.1 安装与日常更新（PowerShell）

```powershell
cd <path-to-repo>
npm.cmd install --no-audit --no-fund
npm.cmd run build:ui
npm.cmd test
npm.cmd run install:plugin
```

`install:plugin`（[scripts/install-plugin.mjs](./scripts/install-plugin.mjs)）会依次完成：
1. 构建侧边栏单文件应用 [dist/monitor.html](./dist/monitor.html)；
2. 更新 [mcp_config.json](./mcp_config.json) 中的 `--data-dir`；
3. 在 `~/.gemini/config/plugins/agy-codex-bridge` 建立指向本地仓库根目录的目录联接（Windows NTFS junction）；
   > 若当前正在运行的 Antigravity 会话占用了插件目录句柄，安装脚本会自动降级为同步轻量 manifest stub（约 5 KB）直接指向本地仓库根目录。**重启 Antigravity 后**可再执行一次 `npm.cmd run install:plugin` 换回 0 字节目录联接并加载最新代码。
4. 向全局 Codex 注册反向 MCP 服务 `antigravity`（`codex mcp add antigravity -- node .../agy-server.mjs --data-dir ...`）。

### 2.2 安装脚本常用参数

| 参数 | 作用 | 默认值 |
| --- | --- | --- |
| `--data-dir <path>` | 指定运行时数据目录并写入 `mcp_config.json` 与 `antigravity` MCP 参数 | 仓库同级 `<repo-name>-data` 目录 |
| `--copy` | 复制独立运行时文件到用户插件目录（含 `scripts/watch-terminal.mjs`）并执行 `npm ci --omit=dev` | 关闭（使用零拷贝联接） |
| `--dry-run` | 演练输出将执行的变更，不修改磁盘文件或外部配置（可组合 `--copy` 检查打包清单） | 关闭 |
| `--skip-build` | 跳过构建 `dist/monitor.html` | 关闭 |
| `--skip-codex-mcp` | 跳过调用 `codex mcp remove/add antigravity` | 关闭 |
| `--uninstall` | 卸载插件目录并移除 `antigravity` MCP 注册（保留数据目录 `${DATA_DIR}`） | 关闭 |

### 2.3 验证插件与 MCP 注册

```powershell
agy plugin validate . --strict
agy plugin list
codex mcp list
```

如需脱离 Antigravity 宿主单独调试 UI 样式与交互，可直接在浏览器打开 `./dist/monitor.html`（自动进入独立 Preview 模式，操作由 `MOCK_SNAPSHOT` 模拟）。

### 2.4 启动桌面可自由拖拽悬浮窗（Electron HUD，适配纯 CLI 场景）

Studio 左栏和完整版「健康」页的 **资源与性能** 可以查看进程工作集、切换节能/均衡/性能模式，或释放空闲资源。默认使用均衡模式。详见[资源管理和验收方法](docs/runtime-resources.md)。

```powershell
cd <path-to-repo>
npm.cmd run desktop
```

- **自由拖拽与置顶**：无边框圆角窗体，按住顶栏（或折叠后的迷你胶囊）即可在桌面任意拖动，支持一键 **置顶（Pin）**。
- **迷你悬浮条 / 完整面板切换**：点 **悬浮条** 折叠为紧凑状态胶囊（显示运行状态、待审工单数、实时 Token 消耗），点 **展开** 或点击待审徽章回到完整 7 页签监控面板；展开尺寸与胶囊坐标分别持久化在 `${DATA_DIR}/desktop-window.json`（多屏/拔屏自动夹紧）。
- **系统托盘常驻**：点关闭/「—」隐藏到 Windows 系统托盘，左键托盘图标随时唤出，右键菜单提供显示/隐藏、折叠切换、置顶、直达待审工单与安全退出。
- **Token 消耗统计**：自动采集 `app-server`（`thread/tokenUsage/updated`）、`exec --json`（`turn.completed.usage`）、`~/.codex` rollout（`token_count` / `token_usage_record`）与反向 `agy` 调用的真实 Token 明细（Input / Cached 命中率 / Output / Reasoning / 上下文窗口占用条），汇总在顶栏 Token 抽屉、迷你胶囊、任务卡片、本地历史详情与工单导出 Markdown 中。
- **安全与打包隔离**：`electron` 仅位于 `devDependencies`（`install:plugin --copy` 仍保持无 Electron 轻量安装）；主进程仅通过私有 `node.exe` worker 与 `bridge-app://` 协议 + CSP 哈希 + 22 个 `app_*` 白名单通信，不开放本地 HTTP 端口。

---

## 3. 全流程运行指南

```text
1. 绑定监控 (open_bridge_monitor)
        │
        ▼
2. 派发任务 (codex_dispatch)
   ├─ 只读 / auto 模式 ───────────────────────────────┐
   └─ 可写且 write-confirm / always-confirm ──> 生成草稿工单 WO-xxx (draft)
                                                      │ 用户在「工单」页审查/修改并确认派发
                                                      ▼
3. 后台隔离与双引擎执行 (worktree? -> app-server -> exec fallback)
   ├─ 同步阻塞等待 (wait_seconds) + 异步阻塞唤醒 (scripts/wait-job.mjs)
   ├─ 可选/手动弹出独立终端实时滚日志 (scripts/watch-terminal.mjs)
   └─ 黑板协作 (board_post: question / blocker / critique) ──> 唤醒主控介入
        │
        ▼
4. 任务完成 / 独立终端切换日常 Codex TUI (codex resume)
        │
        ▼
5. 主控验收：独立查 git diff 与测试 ─> 记录工单结论 (approved / rework)
   ├─ 需返工：codex_whip (上限建议 2~3 轮)
   └─ 完结：合并/采纳改动 -> codex_worktree_cleanup -> codex_export_work_orders
```

### 阶段一：绑定会话与打开侧边栏
- 在与 Antigravity 对话中提及 Codex 或需要侧边栏监控时，主控先调用 `open_bridge_monitor(session_id=<Conversation ID>)`，将当前对话与面板绑定。

### 阶段二：派发任务与工单门禁（Work Orders）
- **Track A（只读评审 / 调研）**：主控以 `sandbox="read-only"`、`require_critique=true` 调用 `codex_dispatch`，默认 `write-confirm` 下会自动建单并立即执行。
- **Track B（代码修改 / 运行实验）**：主控传入完整工单要素（`title`、`goal`、`scope_files`、`constraints`、`verification`、`prompt`、`sandbox="workspace-write"`、`worktree=true`）：
  1. 在默认 `workOrderMode="write-confirm"` 下，`codex_dispatch` 返回 `awaiting_user_approval` 与草稿工单 `WO-xxx`。
  2. 你可以在侧边栏 **工单** 页检查并编辑工单标题、任务目标、文件范围、约束条件、验收检查项、任务指令、本次执行沙箱、Git Worktree 隔离开关及「附带方案质疑」选项；若全局沙箱上限仍为 `read-only`，草稿表单中的 **「若本次选择可写且沙箱上限为只读，自动放宽上限以放行」** 默认预勾选（仅当你选择可写草稿时生效），确认无误后点击 **确认并派发给 Codex** 启动执行（引擎策略、模型与推理强度在顶部「设置」抽屉统一配置）。

### 阶段三：后台执行、异步等待与黑板协作
- **目录隔离**：当 `worktree=true` 且目标目录位于 Git 仓库中时，桥接器从 `HEAD` 创建独立 detached worktree（`${DATA_DIR}/worktrees/<jobId>`），不会覆盖你当前工作区未提交代码；因为工作树只从 `HEAD` 检出，如果本次改动依赖于目标仓库尚未提交的修改，需先提交或在明确确认安全后显式设置 `worktree=false`。
- **零轮询等待**：派发返回的 `waitCommand` 通过 `node scripts/wait-job.mjs` 监视 `signals/` 与持久化的黑板消息，在任务结束或收到 Codex 的 `blocker`/`question`/`critique` 留言时一次性退出并唤醒主控，不做死循环轮询。

### 阶段四：独立终端实时滚日志 & 日常 Codex 界面
在 **任务（Tasks）** 面板右上角及 **设置抽屉** 中提供同步的 **自动弹终端** 开关（`autoOpenTerminal`，默认 **关闭**），并在 **设置抽屉** 中提供 3 种终端模式（`terminalMode`）：

| 模式 | 行为说明 |
| --- | --- |
| `watch-then-tui`（默认） | 弹出独立终端实时彩色滚动当前任务日志与回复摘要；本轮结束且存在 `threadId` 后自动运行 `codex resume` 进入你日常使用的 Codex 交互界面。 |
| `log-only` | 仅在独立终端实时滚日志并保留最终 `Plan Critique & Risks` / `Codex Reply` 输出，按 Enter 关闭窗口。 |
| `tui-only` | 仅启动日常 `codex resume` 界面（若该任务当前仍在执行，会先等待本轮完成并释放线程再切入）。 |

即使不开启自动弹窗，也可以随时在侧边栏按需手动点击（调用 app-only 工具 `app_open_terminal`）：
- **任务详情 / 工单详情**：点击 **终端 / Codex**（默认使用当前 `terminalMode`；若该轮仍在运行，关闭终端监视窗**不会**中断后台正在运行的 Codex 任务）。
- **本地历史详情**：点击 **在终端打开 Codex**，直接以 `tui-only` 在原线程恢复日常 Codex TUI。

**Windows 与终端锁机制细节**：
- [src/backend/terminal-launcher.mjs](./src/backend/terminal-launcher.mjs) 优先调用 Windows Terminal（`wt.exe -w new new-tab --title "Codex Bridge" -- ...`）；当未安装 `wt.exe` 或任何参数路径中包含分号 `;` 时，自动回退到 Windows PowerShell `Start-Process` 拉起独立控制台；同时将标准 npm `.cmd` shim 解析为 Node 入口执行，并移除宿主遗留的 `TERM=dumb`（同时保留有效终端的 `TERM` 值），避免 `codex resume` 拒绝启动 TUI。
- [scripts/watch-terminal.mjs](./scripts/watch-terminal.mjs) 会校验 TTY、跟踪单个 `jobId` + `whipCount` 轮次（防止旧监视窗在 `codex_whip` 开启下一轮后误抢线程），并以任务的实际执行目录（优先 `executionCwd`）和沙箱启动 `codex resume`（本地历史入口则采用你的常规 Codex 配置）。
- 若较老的 Codex CLI 或其它进程仍持有同一线程的 writer lock，`codex resume` 可能被拒绝；若桥接 `app-server` 仍占着旧线程，可在任务结束后在 **健康** 页点 **停止** 释放引擎再重新打开终端。

### 阶段五：独立验收、追问返工、卡顿记录与归档
1. 任务结束后，主控通过 `codex_status`、`codex_trace` 与独立查看 worktree `git diff` / 跑测试核验结果；
2. 人工或主控在 **工单** 页记录验收结论（`approved` / `rework` + `decisionNote`）；
3. 如需修改可调用 `codex_whip` 在同一线程追问/返工（建议控制在 2~3 轮内）；
4. **卡顿与不流畅记录（[src/backend/friction-store.mjs](./src/backend/friction-store.mjs)）**：沙箱降级、引擎降级回退、同步等待超时、多轮返工、worktree 异常/回退、工单取消或放行阻塞、终端降级/失败、线程卸载未确认以及反向 1-hop 阻断/报错都会自动记入 `${DATA_DIR}/friction-logs.json`；主控也可在协作中主动调用 `codex_log_friction` 记录其它流程卡点，或在 **卡顿** 页手工「+ 记一条」、标为 `已优化`/`已忽略` 并写明措施，再用「导出优化 MD」（`codex_export_friction`）生成按高频排序的优化清单；
5. 合并/采纳改动后调用 `codex_worktree_cleanup` 清理孤立 worktree，可用「导出已选 MD」（`codex_export_work_orders`）归档工单记录。

---

## 4. 侧边栏面板一览

- **工单**：按配置切换审批模式（`写任务审单` / `全部审单` / `全部直派`）、编辑并派发草稿工单、填写验收备注、直达任务 Diff / 弹出独立终端、批量勾选导出 Markdown。
- **任务**：一键切换 `自动弹终端` 开关、按 `本会话` / `全部会话` 查看任务列表、实时计时与 `概览与质疑` / `轨迹` / `指令` / `Diff` 子页签、急停（`app_abort_job`）与删除/清理历史。
- **历史**：只读检索与预览 `~/.codex` 本地对话轮次，一键让主控读取、在受控沙箱下续接线程或直接在终端打开日常 Codex 界面。
- **黑板**：会话级置顶契约（`Pins`）与留言流（`note` / `critique` / `question` / `blocker` / `contract` / `review`），支持按 `user` 身份向主控或 Codex 留言。
- **反向**：查看 Codex → Antigravity 1-hop 只读咨询审计记录。
- **卡顿**：自动汇总 + 人工补录派发/执行卡顿事件（按分类统计频次与平均耗时），支持直跳对应任务/工单、标记「已优化」备注与一键导出 Markdown 优化分析报告。
- **健康**：展示 `codex` / `agy` CLI 路径、版本、探测标志位、`~/.codex` 可读性、`AGY_CODEX_HOP` 状态，并提供引擎手动控制（`连接` / `重连` / `切 app-server` / `切 exec 降级` / `停止` / `重新探测`）。

---

## 5. 配置项与环境变量参考

### 5.1 侧边栏持久化设置（`${DATA_DIR}/settings.json`，[src/shared/schemas.mjs](./src/shared/schemas.mjs)）

| 字段 | 可选值 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `sandbox` | `read-only` \| `workspace-write` \| `danger-full-access` | `read-only` | 派单与 `whip` 生效的全局最高沙箱上限（超限自动降级） |
| `workOrderMode` | `write-confirm` \| `always-confirm` \| `auto` | `write-confirm` | 工单门禁策略 |
| `engineMode` | `auto` \| `app-server` \| `exec` | `auto` | 驱动策略；`auto` 优先流式 `app-server` |
| `model` | 字符串 | `""` | 留空时沿用本地 Codex 默认模型配置 |
| `reasoningEffort` | `low` \| `medium` \| `high` \| `xhigh` | `high` | 推理强度（校验正则 `^[a-z0-9_-]{1,32}$`） |
| `autoOpenTerminal` | `boolean` | `false` | 派发或 `whip` 启动回合时是否自动弹出独立终端 |
| `terminalMode` | `watch-then-tui` \| `log-only` \| `tui-only` | `watch-then-tui` | 自动弹出及手动点击「终端 / Codex」时的默认模式 |
| `maxWaitSeconds` | `0` ~ `50`（整数） | `25` | 每次 `codex_dispatch` / `codex_whip` 同步阻塞等待上限，超时转为后台任务 + `waitCommand` |
| `approvalPolicy` | `"never"` | `"never"` | 固定锁定为非交互策略，避免后台子进程卡在审批提示 |

> 注意：`app_update_settings` 与 `app_open_terminal` 等 `app_*` 工具均标注 `_meta: APP_ONLY_META`（`ui: { visibility: ["app"] }`），仅对侧边栏界面可见。

### 5.2 运行时目录结构（`${DATA_DIR}`）与内置上限

默认路径解析顺序：`--data-dir <path>` → `PLUGIN_DATA` 环境变量 → `~/.gemini/antigravity/plugin_data/agy-codex-bridge`（通过 [mcp_config.json](./mcp_config.json) 安装后默认传入 `--data-dir <data-dir>`）。

- `settings.json`：侧边栏持久化配置与 `revision` 版本号
- `jobs.json`：任务历史与当前事件流（最多保留 `80` 条任务，单任务最多保留 `250` 条事件与 `25` 轮 prompt，由 [storage.mjs](./src/backend/storage.mjs) 按原子重命名持久化）
- `work-orders.json`：结构化工单台账（最多保留最近 `120` 条工单）
- `friction-logs.json`：派发与执行卡顿台账（最多保留 `200` 条记录，优先保留 `open` 待优化项）
- `boards/<sha256(sessionId)>.json`：会话隔离黑板（单会话最多保留 `200` 条留言，`seq` 单调递增）
- `signals/<jobId>.w<n>.json` 与 `signals/board.<hash>.json`：`wait-job.mjs` 监听的唤醒信号
- `worktrees/<jobId>/`：detached Git worktree 隔离目录
- `reverse-calls.jsonl`：反向只读咨询审计（全量追加写入，读取查询默认返回最近 `120` 条）
- `service-jobs.json` / `projects.json` / `web-auth.json` / `workspace-locks.json` / `remote-audit.jsonl` / `logs/`：独立后台作业服务、项目白名单、哈希化的远端鉴权凭据、跨入口工作区写锁与原始本地日志
- `tmp/`：一次性终端 spec（`term-*.json`）及 `exec` 末条消息临时文件

---

## 5.4 双主控独立后台服务（AGY + Gemini 网页 Streamable HTTP MCP）

AGY（stdio MCP）与远端网页端（Streamable HTTP MCP）可共用同一本地独立后台 Codex 作业服务，Web 路径**不启动也不依赖 AGY**：

```powershell
# 1) 注册白名单项目（默认只读，网页不能指定任意工作目录或终端命令）
node scripts/bridge-service.mjs register-project --id bridge-smoke --root D:\path\to\smoke-project --data-dir D:\agy-codex-bridge-data

# 2) 签发可撤销的远端 Bearer Token（磁盘仅存 SHA-256 哈希）
node scripts/bridge-service.mjs issue-token --caller gemini-web --projects bridge-smoke --data-dir D:\agy-codex-bridge-data

# 3) 启动独立后台作业服务（默认仅监听 127.0.0.1 回环，不暴露公网）
node scripts/bridge-service.mjs start --web-mcp --web-port 8787 --data-dir D:\agy-codex-bridge-data

# 4) 仅在本地用户显式确认时移交跨入口任务控制权（不启动新 Codex 进程）
node scripts/bridge-service.mjs handoff --job <job_id> --to agy --confirm <operator> --data-dir D:\agy-codex-bridge-data

# 5) 撤销远端授权并回退（历史回执保留，AGY 旧链不受影响）
node scripts/bridge-service.mjs revoke-token --all --data-dir D:\agy-codex-bridge-data
```

- **网页派单去重**　Bridge 为每轮网页消息保留一个 `request_id`，为该轮的 Codex 执行另发一个 `dispatch_key`。同项目、同键、同参数的授权重试返回原 `job_id`。改动任务内容或给当前轮换键会被拒绝。旧客户端仍可按调用者、项目和 `request_id` 重试。
- **默认安全边界**　远端 MCP 提供 `submit_task`、`get_task_status`、`get_task_result` 三个只读工具，支持 Bearer Token 及 OAuth 2.1 PKCE + RFC 7591 DCR。服务检查登记项目、调用者及 CLI 参数。AGY 可通过 `codex_status(job_id)` 查询回执，接管仍需本地确认。
- **按项目启用**　从「任务与授权」设置本轮或项目长任务、允许检索的目录、预算与共享记忆。扩展工具不随 Web MCP 启动自动开启。`propose_change` 只能申请，本机逐单批准后才会在原工作区执行。查阅[操作与验收指南](docs/agent-harness.md)了解范围检查的限制及回退方式。
- **文献证据包**　在 Gemini 网页主控的 Bridge 输入框写 `/paper 论文.pdf#page=3,4` 并换行输入问题。页码可省略。Bridge 按 SHA-256 缓存原文件、逐页文本和按需生成的页图。PDF 阅读器需要可导入 `pypdfium2` 和 `PIL` 的 Python，可通过 `BRIDGE_PDF_PYTHON` 指定解释器。手动全文对照、补读和计量步骤见 [TiamiTwin 单篇对照](docs/tiamitwin-evidence-pilot.md)。
- **外部 HTTPS 入口**：默认关闭，仅监听 `127.0.0.1`；如需接入 Gemini 网页「Connected Apps → Custom apps」，须由用户在明确知情后另行配置受控 HTTPS 反向代理/隧道，并传入 `--public-base-url https://<your-domain>`。

Windows 桌面版可在 Gemini 网页主控下直接发送消息并回读绑定对话的回答。首次使用请先安装当前用户的 Chrome Native Messaging host 和扩展。[安装、绑定与真实窗口验收](docs/gemini-web-control.md)

### 5.3 环境变量一览

| 环境变量 | 作用与默认值 |
| --- | --- |
| `PLUGIN_DATA` | 未传 `--data-dir` 时指定 `${DATA_DIR}` 路径 |
| `PLUGIN_ROOT` | 服务端找不到本地源码根时兜底定位 `dist/monitor.html` |
| `CODEX_HOME` | 本地历史与配置目录，默认 `~/.codex` |
| `CODEX_BINARY_PATH` | 显式覆盖 `codex` 可执行文件路径（支持原生 `.exe`、`.cmd` npm shim 或 `.js`/`.mjs` 入口） |
| `AGY_BINARY_PATH` | 显式覆盖反向咨询使用的 `agy` 可执行文件路径 |
| `CODEX_WINDOWS_SANDBOX` | 仅 Windows：覆盖传入 `codex` 的 `windows.sandbox` 值，可选 `unelevated`（默认）/ `elevated` / `disabled` |
| `AGY_CODEX_HOP` / `AGY_CODEX_CALLER` | 双向 1-hop 防循环哨兵变量（由桥接器自动注入并 fail-closed 校验，`maxHopDepth = 1`） |
| `LOCALAPPDATA` / `SystemRoot` / `PATH` / `TERM` | Windows 终端探测依次检查 `%LOCALAPPDATA%\Microsoft\WindowsApps\wt.exe` 与 `PATH`，兜底 `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`；启动终端前会剔除 `TERM=dumb` |

---

## 6. 文档索引

- [Bridge 九批开发路线图](docs/bridge-roadmap.md)提供总目标、九条单批 `/goal`、验收条件和续做进度表。
- 协议与完整数据结构契约：[CONTRACT.md](./CONTRACT.md)、[src/shared/schemas.mjs](./src/shared/schemas.mjs)
- Antigravity 协作流 SOP：[skills/codex-collab/SKILL.md](./skills/codex-collab/SKILL.md)
- Overseer 安全与复核规范：[rules/AGENTS.md](./rules/AGENTS.md)
- 交付与历史回溯：[开发记录、独立 ADR 和复现实验](docs/development/README.md)
