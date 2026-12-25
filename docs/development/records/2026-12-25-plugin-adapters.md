# P05 主控和执行器停用后的在途保护

## 1. 修改动机

用户希望暂停暂时不用的主控或执行器，并保留原来正在运行的测试和已发消息的回读。

## 2. 原有问题

发送、模型查询、续接和自动复核由多个入口触发。只隐藏按钮会漏掉服务、节点和并行任务。若在重复请求核对之前检查开关，旧回执也会受影响。

## 3. 根因定位

从桌面批准、Gemini 网页点击和服务派单跟到落盘位置。网页有独立的点击意图，服务作业已有稳定键、执行计数、重启待核对和预算结算。确认应将新操作的许可和短时准备移入受信入口，继续用原通道监督、查询和中止。

## 4. 方案与取舍

AGY 提示准备、Gemini 消息准备和 Codex 驱动选取按需激活。短调用完成后释放实例。提交后的执行、禁止再次派发、同键冲突、超时降级规则仍归内核。新请求在原授权基础上检查开关，已接收的同键请求先查回执。服务领取前发现适配器版本不符就按原编号中断待核对，旧的无版本字段数据按原恢复规则处理。保留原 AGY 插件的安装布局。停用不触发卸载或后台扫描。

## 5. 核心模块

`adapter-access.mjs`、`adapter-plugins.mjs`、三个受信实现、加载表与 `schemas.mjs`。`app-service.mjs`、`overseer-manager.mjs`、`engine-manager.mjs`、`gemini-channel.mjs`、`job-service.mjs`、`parallel.mjs` 和 `workspace-jobs.mjs` 接入新请求入口。桌面工作进程、`desktop-plugins.mjs` 和 `extensions.ts` 在打开管理页时按需展示本窗口和服务计数。更新[使用手册](../../user-manual.md)以及[迁移计划](../../bridge-plugin-roadmap.md)。

## 6. 验证与实际结果

首轮 166 项主控和执行链回归通过。新增和扩展的 4 项专项通过，连同[推荐与观测](2026-12-25-plugin-queries.md)、并行、长任务、六小时模拟时钟和两套界面，共 243 项通过。模拟断线后关闭 Gemini 并重启仍收到原回复，点击只发生一次。AGY 关闭时拒绝续接，恢复后沿用原会话。Codex 停用时在途执行完成，同键同内容拿到原作业，同键异内容被拒。旧版缺失时测试执行器调用零次。

[本机资源结果](../evidence/2026-12-25-plugin-adapters.json)覆盖三种模式、三档规模和 18 个隔离进程，另测两套界面共 18 次首屏。热查询 p95 最高 26.71 ms，成对比较反馈试用与对照，释放后空闲 RSS 增量最高 1.86 MiB。六组页面首屏中位数均未超过 P01 同组基线的 110%。这些差值含环境波动，不归因为优化收益。加载观测器确认在受测冷启动、中心查询和反馈操作中未加载三个适配器、推荐策略、观测读取或专业实现。

同批 `npm.cmd run build:ui` 和 `npm.cmd test` 通过。Windows 本机共 564 项，通过 561 项，平台相关跳过 3 项，零失败。全量回归将测试进程及其子进程限定为四个逻辑处理器，避免并行测试争用。记录校验 147 篇、ADR 44 篇，无问题。

## 7. 限制与风险

适配器仍随应用内置。开关管理新调用，不能替代项目撤权、卸载本机 CLI、退出浏览器、关闭已启动服务或终止作业。计数按当前窗口和共享服务分列，其他设备不在统计内。真实账户、外部调用、独立物理设备与数小时真实运行未验证。

## 8. Git 提交与可复现实验

基线 `9d1c95768e162bf06d66224c85cb76bafc3b0a1f`，本轮未提交。使用临时目录、模拟驱动和网页桩。运行以下命令。

```powershell
npm.cmd run build:ui
node --test --test-concurrency=3 tests/backend/engine-manager.test.mjs tests/backend/engine-drivers.test.mjs tests/backend/overseer-manager.test.mjs tests/backend/job-service.test.mjs tests/backend/parallel.test.mjs tests/backend/gemini-web.test.mjs tests/backend/literature-evidence.test.mjs tests/backend/codex-server.test.mjs tests/contract/extensions.test.mjs tests/backend/center-observation.test.mjs tests/backend/objective-placement.test.mjs tests/backend/center-control.test.mjs tests/backend/plugin-runtime.test.mjs tests/backend/plugin-feedback.test.mjs tests/contract/center-locations.test.mjs tests/backend/long-task.test.mjs tests/backend/objective-plans.test.mjs tests/backend/harness.test.mjs
node --disable-warning=ExperimentalWarning scripts/benchmark-plugins.mjs
npm.cmd test
```
