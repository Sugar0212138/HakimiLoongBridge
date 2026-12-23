# B09 在项目对话框统一查询任务、文献、知识和获准成果

## 1. 修改动机

在同一窗口查找研究或写作任务、论文材料、知识、模型、角色、Skill 和工作流。用户能分辨同名任务与不同项目。

## 2. 原有问题

原有项目记忆、交接任务和工作流入口各自查阅。直接合并所有注册项目会带出未授权的标题和路径。

## 3. 根因定位

新增桌面操作用例首次找不到成果面板。以两端同名任务和未公开的实验标题、文件、笔记验证可见范围，核对管理入口的桌面限制。

## 4. 方案与取舍

按当前登记读取任务简表、配置、知识与获准文件。默认只显示本项目，指定接收任务后才添加有效授权的来源和摘要。只对本机管理入口开放。

## 5. 核心模块

`workspace.mjs` 组合本机目录，`task-context.mjs` 提供精简任务字段，`harness-admin.mjs` 和 `scripts/harness.mjs` 提供 browse。`harness.ts` 提供查询、共享、引用和追溯的显式按钮。见[操作说明](../../agent-harness.md)。

## 6. 验证与实际结果

Windows，esbuild 构建界面、模拟 DOM、真实桌面工具校验和本机服务，另测独立 CLI 进程。初次 2/3，接入后 3/3，查询无模型调用。复测选择接收任务、预览、批准、引用与追溯。默认关闭时仍可查现有笔记，未显示对端内容。完整回归见[共享验收](2026-12-24-workspace-sharing.md)。

## 7. 限制与风险

未操作真实 Electron 窗口和私有项目。知识和文稿分别最多 40 项，文稿按授权范围和路径检索，正文仍需通过原阅读入口核对。关闭 workspace 后保留单项目查看。

## 8. Git 提交与可复现实验

Git 基线 `b145c9c5614e80d8bd81c9d4f5dcddc91559b67b`，本轮未提交。运行 `node --test --test-name-pattern="workspace hides private peers|project dialog and order|both data directory" tests/backend/harness.test.mjs tests/backend/harness-cli.test.mjs`。对照关闭、同名任务和批准后的结果。
