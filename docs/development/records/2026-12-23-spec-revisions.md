# B05 保存批准规格、修订影响、里程碑和归档计划

## 1. 修改动机

跨模块迁移需要核对当前变更、决定、调用方和原始验收版本。更新接口时需要重新确认影响并保留旧记录。

## 2. 原有问题

原计划不可修改，另建同名计划会发生冲突。旧步骤记录不能自动给出版本差异和接口影响。

## 3. 根因定位

新增迁移样例最初因管理入口未识别 spec 失败。对照[计划验收记录](2026-12-15-plan-decisions.md)，复用依赖检查、工单领取和人工决定作为版本内的验收依据。

## 4. 方案与取舍

本机预览与内容确认分开，按修订生成新计划。原版保留步骤与工单，新版重新验收。启用索引时提供调用关系和历史证据。支持[可选制品导入](2026-12-23-openspec.md)。 见 [ADR](../../adr/2026-12-23-spec-revisions.md)。

## 5. 核心模块

`specifications.mjs` 和 `harness-budget.mjs` 负责版本、差异、依赖和里程碑。`harness-changes.mjs`、`harness-review.mjs` 传递已批准上下文。管理入口、桌面 `harness.ts` 与 CLI 提供查看和确认。

## 6. 验证与实际结果

Windows 下本机临时项目、回环 MCP、模拟执行器及真实 Node 检查。循环被拒，前置未验收时消费方不可开始，超出范围不能派发，重启服务保留决定和步骤。未完成无法归档，验收后修订参数类型能定位 run 调用、原工单和证据。新修订的依赖重新阻塞，旧版仍可查阅。计划依赖、恢复与迁移 3/3，桌面、迁移与 OpenSpec 联合复跑 4/4。

UI 构建成功，5 个逻辑处理器下 `npm.cmd test` 368/368，无跳过。 `npm.cmd run records:check -- --since <本批基线>` 和 `--base HEAD` 均通过。开发记录 58 篇，ADR 18 篇，问题 0 项。`git diff --check` 通过。

## 7. 限制与风险

未跑真实跨月工程。静态调用关系须复核，关闭索引仍可按已批范围执行。无规格的原计划继续使用。已批准修订不可覆盖，回退需重新批准相应内容。

## 8. Git 提交与可复现实验

Git 基线 `b145c9c5614e80d8bd81c9d4f5dcddc91559b67b`，本轮未提交。运行 `node --test --test-name-pattern="approved spec revisions|linked plan decisions|plan dependencies" tests/backend/harness.test.mjs`，依次核对迁移前置条件、重启和历史工单。
