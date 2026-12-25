# 双路 Codex 调度与重启核对

## 1. 修改动机

用户希望在一个项目中安排两个执行者，能选择分工、竞争、接力，并在长任务中暂停和核对进度。重试不应增加调用。

## 2. 原有问题

普通工单直接占用项目写锁。通用团队队列要求项目外的角色适配器。桌面缺少能复用 Codex CLI、记录独立会话和恢复状态的执行路径。

## 3. 根因定位

沿 `app_project_relay`、`manageTeam`、`adapterCheck` 和桌面退出流程核对。原队列已有预算、依赖与角色副本，启动依赖适配器，桌面退出统计只看引擎和主控。直接并发提交两个项目写工单会遇到同一目录的写锁。

## 4. 方案与取舍

保留队列并由桌面后端注入执行函数。用登记、UUID 和预览摘要关联收据。再造一份调度器需要重新实现跨进程资源约束。临时 CLI 会话可避免两个执行者共用历史，代价是每次都要初始化。见[并行开发 ADR](../../adr/2026-12-24-parallel-development.md)。

## 5. 核心模块

`src/backend/parallel.mjs` 处理预览、幂等、操作与预算。`src/backend/team.mjs` 复用角色队列并按依赖和资源调度。`src/backend/parallel-codex.mjs` 调用隔离 CLI。`src/backend/capabilities.mjs`、`src/backend/codex-runner.mjs` 检查 CLI 能力并创建临时会话。`src/backend/app-service.mjs` 与 `src/desktop/backend-worker.mjs` 接入本机操作和退出控制。

## 6. 验证与实际结果

Windows 临时 Git 项目使用真实 Node 子进程和模拟模型。初次测试的 Git 全局配置空设备和中文角色标识不符合本机 Git 及角色键要求，改用隔离配置路径和稳定 ASCII 键。两路进程起止时间重叠，同一请求并发提交仅起三次调用，暂停后未提前启动 B，恢复后 B 读到 A 的修改。预算不足、取消及模拟失主均无重发。最终 Windows 专项 29/29、Ubuntu 24.04 的 WSL 专项 24/24。另用本机 CLI 帮助确认必要选项，未向模型发任务。

随后补充重开任务与第二个文件安装失败的回滚测试。Ubuntu 24.04 的 WSL 环境用 `node --test tests/backend/parallel.test.mjs tests/backend/team.test.mjs tests/backend/desktop-package.test.mjs tests/backend/codex-runner.test.mjs` 复测 29/29。包含 Windows 无法直接执行的三项 Unix 平台测试。

Windows 全量回归在当前 PowerShell 进程设 `ProcessorAffinity=31`，执行 `npm.cmd run build:ui` 与 `npm.cmd test`。首次 428 项通过、3 项平台跳过。补充回滚测试后重新构建，最终 432 项中 429 项通过、3 项平台跳过、0 项失败。按本轮起点和 HEAD 校验开发记录均无问题。关联[采纳](2026-12-24-parallel-adoption.md)、[看板](2026-12-24-parallel-board.md)、[执行器](2026-12-24-runner-lifecycle.md)。

## 7. 限制与风险

固定两开发角色和一独立复核。并行度、CPU、内存为调度上限，不限制系统实际用量。预算检查与其他任务竞争时仍可能在半途停止。未确认退出时不会重派。仅模拟了所有者消失和子进程存活，未测试整机断电。

## 8. Git 提交与可复现实验

基线 `e99107df2940858f98dfea0752389c971aba8cd7`，本轮未提交。运行 `node --test tests/backend/parallel.test.mjs tests/backend/team.test.mjs`。用 `tests/fixtures/parallel-project.mjs` 的临时仓库，在流水线中等待首个会话标识后暂停，核对调用数为 1。恢复后核对结果由 1 经 2 变为 3。更改同一 ID 的任务内容应拒绝。
