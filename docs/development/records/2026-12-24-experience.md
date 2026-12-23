# B07 从已验收工单提取反例并审核本机经验建议

## 1. 修改动机

让用户复用可回查的方法、失败条件和经验，审核后按任务类型查看指导，并能撤回。

## 2. 原有问题

原内置和外部 Skill 查找已有独立授权，但没有按原验收链核对的本机经验修订和回退机制。

## 3. 根因定位

首轮经验测试因不支持 experience 配置失败。隔离工单运行后、人工确认前尝试引用，必须拒绝。随后分别复核跨项目、源码变更、调用方撤权和纠错链。

## 4. 方案与取舍

在本机主动提出有来源的候选，按原检查定义追溯父轮失败。方法、工作流、排序、反例都要明确批准。按结构化条件匹配并报告差异。普通聊天、未批准内容和其他注册项目不进入建议。见[离线对照评测](2026-12-23-variant-comparison.md)。

## 5. 核心模块

`experience.mjs` 校验来源、保存版本、记录审批和回退。`harness-skills.mjs` 将已批方法显示为本机只读指导。`harness-profile.mjs`、`harness-admin.mjs` 和 CLI 提供显式入口。详见[项目验收说明](../../agent-harness.md)。

## 6. 验证与实际结果

Windows，临时 Node 项目、模拟执行器、隔离 MCP。候选未批前无 Skill，批准后查到原失败 zero input。修改环境显示差异，第二版可回退，工作流和排序建议可撤回。改动源码后停止推荐，还原后重新匹配，撤回测试凭据后再次停止。与模型对照联合复测 2/2。

UI 构建成功，5 个逻辑处理器下 `npm.cmd test` 374/374，无跳过。 `npm.cmd run records:check -- --since <本批基线>` 和 `--base HEAD` 均通过。开发记录 61 篇，ADR 19 篇，问题 0 项。`git diff --check` 通过。

## 7. 限制与风险

方法由人填写和核对，不自动执行或对外投递。来源复核会读取工作区版本，适合按需查询。没有使用真实聊天或真实模型。关闭 experience 可停用，保留修订与审核历史。

## 8. Git 提交与可复现实验

Git 基线 `b145c9c5614e80d8bd81c9d4f5dcddc91559b67b`，本轮未提交。执行 `node --test --test-name-pattern="reversible skill|model and skill comparisons" tests/backend/harness.test.mjs tests/backend/harness-evaluation.test.mjs`。先运行错误实现，再按相同输入返工并人工验收。
