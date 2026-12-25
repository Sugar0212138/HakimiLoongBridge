# S1 按工作流阶段显式调整 Skill 推荐

## 1. 修改动机

论文和算法任务处于不同步骤时，需要按当前工作习惯调整推荐，避免把随口提问固化。

## 2. 原有问题

既有推荐按规则和章节命中排序。用户每次重新挑选，缺少可撤销的偏好。

## 3. 根因定位

回放同一研究任务的调试与审查问题，核对推荐、预览和本机反馈文件。原路由只知道当前问题和已启用项。

## 4. 方案与取舍

遵循[阶段反馈决策](../../adr/2026-12-25-task-reuse.md)。仅对已有合规候选做排序，不通过历史聊天推断。按项目授权版本、任务、用途、阶段和 Skill 版本隔离，允许撤销。反馈变更作废原预览。

## 5. 核心模块

`task-context.mjs` 重新验证候选并在项目登记目录写 `skill-ratings.json`。`context-router.mjs`、`harness-skills.mjs` 沿用依赖和最多三项限制。`task-context.ts` 提供优先、靠后、恢复操作。

## 6. 验证与实际结果

Windows 隔离任务测试 18 项通过。验证版本变动、切换阶段再返回、其他任务、无关问题、撤销、停用技能、旧预览失效和不保存问题正文。隔离浏览器验证调整后重新推荐、重新预览通过。

本轮 Windows `npm.cmd run build:ui` 成功，`npm.cmd test` 共 476 项，473 通过、3 项平台跳过、0 失败。跨平台分项和测试环境见[实施与验收](../../context-delivery-plan.md#平台验证)。

## 7. 限制与风险

靠后仍可能因依赖或候选有限而显示。反馈文件每个登记最多 512 条，不自动删除有效偏好。没有实测真实召回率收益。

## 8. Git 提交与可复现实验

基线 `e99107df2940858f98dfea0752389c971aba8cd7`，本轮未提交。执行 `node --test tests/backend/task-context.test.mjs tests/contract/context-features.test.mjs`。选择 operator/baseline，显式调整现有候选后切至 operator/score，核对排序隔离。
