# 初版协作协议、执行器和侧栏

## 1. 修改动机

让主控能派发任务、观察执行、核对结果，同时让执行器可以在明确限制下请求主控意见。

## 2. 原有问题

回溯时，最早的可见提交只有协议和插件骨架。更早的人工协作是如何进行的、具体发生过何种故障，无法确认。

## 3. 根因定位

对比 `git diff --stat e7eeb42 0a9de20` 与两版目录树。后一个版本增加了服务入口、执行驱动、工作树、黑板和测试。初版仓库没有留下同一任务的前后耗时记录。

## 4. 方案与取舍

代码显示采用本地 MCP、共享 Schema、两种 Codex 驱动和本地文件记录。相较只保留短命命令，持久任务号便于接续，代价是要处理跨进程状态。此处是根据实现所作的回顾，原作者当时讨论过的其他方案无法确认。

## 5. 核心模块

`src/shared/schemas.mjs` 定义契约。`src/backend/codex-server.mjs` 和 `agy-server.mjs` 提供双向入口。`engine-manager.mjs`、`board-store.mjs`、`worktree.mjs` 与 `src/ui/app.ts` 承接执行和展示。

## 6. 验证与实际结果

2026-12-15 回溯复跑。`e7eeb42` 没有测试文件，共享 Schema 通过 Node 语法检查。`0a9de20` 构建成功，契约、黑板和引擎管理器共 13 项通过，当版整套测试 37/37 通过。原始 CI 运行环境和当时结果无法确认。

## 7. 限制与风险

本次未连接真实主控。早期提交标题与清单的版本号不同，核对实现请使用提交号。

## 8. Git 提交与可复现实验

骨架为 `e7eeb42`，初版实现为 `0a9de20`。运行 `git ls-tree -r --name-only e7eeb42 tests` 核对空列表，用 `git show e7eeb42:src/shared/schemas.mjs | node --check --input-type=module` 检查语法。运行 `npm.cmd run records:replay -- 0a9de20` 和 `npm.cmd run records:replay -- --full 0a9de20`，分别核对 13 条、37 条测试结果。
