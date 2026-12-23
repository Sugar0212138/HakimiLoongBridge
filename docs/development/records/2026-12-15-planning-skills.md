# 子任务依赖与按问题选择协作 Skill

## 1. 修改动机

需要让已拆分的目标保持依赖、范围和完成条件。日常对话不应反复带上论文、实验或 CUDA 的全部要求。

## 2. 原有问题

只在提示词中列步骤，重试时难以判断上一步是否验收。把专项指导全部加入每轮会增加输入，也会给普通聊天引入无关流程。

## 3. 根因定位

构造循环计划、缺少前置项、领取被阻塞项、重复领取和越界修改。比较普通聊天、调试、代码评审与启用专项能力的数值问题，检查实际返回的指导及其版本。

## 4. 方案与取舍

计划按调用方和计划 ID 固定内容，依赖验收后才可领取。主控或人工步骤由本机带依据核对，执行步骤关联受批工单。按本地规则最多返回 3 个相关指导，每个最多 750 字符，科研专项需项目明确选择。预算见[项目级决策](../../adr/2026-12-15-project-budget.md)。

## 5. 核心模块

`src/backend/harness-budget.mjs`、`harness-tools.mjs`、`harness-skills.mjs`、`harness-admin.mjs`、`src/ui/harness.ts`、`skills/` 和 `scripts/install-plugin.mjs`。

## 6. 验证与实际结果

`tests/backend/harness.test.mjs` 中依赖、领取和指导选择测试通过。普通问候未加载指导，限制与版本断言通过。用本机 Skill 校验器检查 11 个专项及既有 `codex-collab`，12 份均通过格式校验。未运行真实主控的技能选择对照。

## 7. 限制与风险

关键词可能漏选或误选。计划不会自行执行，也不会绕过项目写权限和本地审批。变更计划内容需要新标识。格式正确不能说明模型会遵守每个步骤。

## 8. Git 提交与可复现实验

未提交，基线 `b145c9c`。运行 `node --test --test-name-pattern='plan dependencies|skill guidance|concurrent rework' tests/backend/harness.test.mjs`。先提交存在环的计划，再对可执行计划核对依赖状态，普通聊天应返回空指导。
