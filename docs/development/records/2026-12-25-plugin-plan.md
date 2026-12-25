# Bridge 四层定位与可选能力迁移计划

## 1. 修改动机

专业功能持续增加。用户希望按需选择能力，保留稳定的项目、对话、作业和恢复功能。本次交付分层决策与可执行计划。

## 2. 原有问题

现有 AGY 插件安装、Skill 注册、工作流模板和桌面功能有不同的权限与生命周期。仅增加开关无法回答插件停用期间由谁监督原作业，也无法证明安装体积或内存会下降。

## 3. 根因定位

检查 `scripts/install-plugin.mjs` 的部署清单、`scripts/build-ui.mjs` 的单文件构建和 `src/desktop/backend-worker.mjs` 的初始化路径。桌面通道与反馈服务的初始化时机不同。`src/ui/help.ts` 引入反馈界面，`src/desktop/main.mjs` 与工作进程按需载入后端处理。由此可分开验证界面入口、后台激活、数据访问和包体积。核对[现有 Skill 许可](2026-12-18-skill-discovery.md)及[工作流](../../workflows.md)，确认已有路由与阶段记录可复用。

## 4. 方案与取舍

比较只隐藏入口、所有能力可卸载和固定内核三种方案。选择[固定内核和专业扩展](../../adr/2026-12-25-plugin-boundaries.md)。建议先用反馈箱验证安全停用，再用 PDF 检查依赖和资源收益，最后迁移长任务相关接入。分发和第三方隔离另行验收。

## 5. 核心模块

新增[插件化路线图](../../bridge-plugin-roadmap.md)、分层 ADR 和本记录，更新[开发索引](../README.md)。本轮未更改运行代码、安装包、已有配置或任何插件状态。

## 6. 验证与实际结果

Windows 现有能力专项 32/32 通过。覆盖桌面与无界面入口、反馈权限和取消、两套隔离浏览器中的反馈与个人写作隔离、外部 Skill 版本复核、工作流阶段与资源释放。这里只核对迁移前的行为。尚无插件运行时实现或性能收益数据。

首次记录校验提示历史 Skill ADR 缺少反向链接。背景依据改为引用对应的历史开发记录，保留对本次分层 ADR 的双向链接。开发记录专项复测 5/5 通过。

## 7. 限制与风险

阶段顺序、反馈箱试点、首屏增幅门槛属于规划建议。独立选装、跨平台升级、在途停用和第三方隔离需单独开发测试。若试点无法保持历史、权限或恢复能力，暂停后续迁移，继续使用现有实现。未接触真实外部账户。

## 8. Git 提交与可复现实验

基线 `9d1c95768e162bf06d66224c85cb76bafc3b0a1f`，本轮未提交。现有未提交功能以工作区为准。运行专项时使用前序已构建页面和临时数据。以下命令复核当前行为及记录结构，不会启用新插件。

```powershell
node --test --test-concurrency=2 tests/backend/product-feedback.test.mjs tests/contract/learning.test.mjs tests/backend/skill-index.test.mjs tests/backend/task-workflows.test.mjs tests/contract/runtime-resources.test.mjs tests/contract/desktop.test.mjs
node --test tests/contract/development-records.test.mjs
npm.cmd run records:check -- --base HEAD
```
