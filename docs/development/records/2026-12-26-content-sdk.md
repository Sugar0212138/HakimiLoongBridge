# P08 第三方声明式清单和执行型扩展准入

## 1. 修改动机

为外部作者提供可以在本地验证、由用户决定是否保留的核对清单，避免用户为查看文字授予执行权限。

## 2. 原有问题

官方规则包要求版本内置的审核摘要，外部作者无法自行编写。桌面共享进程包含存储、作业和访问控制，无法作为不受信代码的安全隔离环境。

## 3. 根因定位

核对受信加载表、桌面消息边界和现有推荐入口。任意扩展入口会扩大进程的可用权限。把外部内容当成 Skill 自动追加也会改变人机确认的范围。人工复核清单只需要固定阅读界面。

## 4. 方案与取舍

先形成[准入决策与威胁模型](../../adr/2026-12-25-content-sdk.md)，再实现无权限数据格式、开发校验器和本机查看器。所有平台拒绝外部可执行入口。没有安装脚本、网络发现、自动更新和模型投递。授权范围限定于人明确查看和确认的本地数据。

## 5. 核心模块

`src/shared/content-sdk.mjs` 定义输入和输出。`src/desktop/content-viewer.mjs`、固定加载表和桌面管理操作提供预览、更新、移除与独立存储。`src/ui/checklists.ts`、`extensions.ts`、[手册](../../user-manual.md)、[SDK 说明](../../bridge-content-sdk.md)和示例提供两套界面共用的流程。加载观测器检查未触发时的实现隔离。

## 6. 验证与实际结果

示例的命令行校验成功，3 项后端专项通过。Windows 50 项专项通过，包含 Classic、Studio 两个隔离浏览器中的查看、预览、保存与移除。Ubuntu 24.04 WSL 同机后端 18/18。测试拒绝额外权限、伪装格式、代码入口、控制符、超量输入与过期确认。两个同时确认只有一个写入。停用后重启仍有原记录。损坏、无界面和仅内核模式未绕过查看器边界。

[同机资源采样](../evidence/2026-12-26-content-sdk.json)中热查询 p95 最高 28.81 ms，成对空闲 RSS 差最高 1.24 MiB。首页和反馈未激活清单查看器，六组首屏中位数符合 P01 门槛。页面为 1,261,489 字节。千份 Skill 复测中 32/36 首选命中，4 题未建议，10 到 500 个能力的同一轮推荐保持 4 条、491 字节。未启动真实模型。

## 7. 限制与风险

外部文字可能有误导性。用户需独立确认作者与内容。只接收单个小型纯文本清单。执行型第三方 SDK、分发、真实多设备和原生 Apple Silicon 验收未开放或未验证。

## 8. Git 提交与可复现实验

基线 `9d1c95768e162bf06d66224c85cb76bafc3b0a1f`，本轮未提交。使用合成清单和临时目录。最后一行在同机 Ubuntu 下运行。

```powershell
node scripts/check-bridge-content.mjs packages/examples/paper.checklist.json
npm.cmd run build:ui
node --test --test-concurrency=3 tests/backend/content-sdk.test.mjs tests/backend/official-packs.test.mjs tests/backend/plugin-runtime.test.mjs tests/backend/plugin-feedback.test.mjs tests/backend/task-context.test.mjs tests/contract/extensions.test.mjs tests/contract/context-features.test.mjs tests/contract/learning.test.mjs
node --disable-warning=ExperimentalWarning scripts/benchmark-skill-routing.mjs --workflow
node --disable-warning=ExperimentalWarning scripts/benchmark-plugins.mjs
node --test tests/backend/official-packs.test.mjs tests/backend/plugin-runtime.test.mjs tests/backend/content-sdk.test.mjs
```
