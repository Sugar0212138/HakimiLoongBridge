# P07 官方离线规则包和可预览组合

## 1. 修改动机

给使用不同工作流的用户提供轻量的本机组合，能离线试用或恢复某一版专业规则。

## 2. 原有问题

独立开关不能说明整组变化，也不能单独交付新模板或排序策略。直接装入第三方脚本会扩大共享进程权限。

## 3. 根因定位

跟踪内核清单、设置锁、材料预览的授权代次和候选排序。确认可以把小型纯数据和开关放在同一原子发布点，继续由固定实现负责解释、输出检查和资源释放。

## 4. 方案与取舍

见[官方包 ADR](../../adr/2026-12-25-official-packs.md)。只接受当前应用固定的审核摘要。保留两份版本，完整性异常时回退，移除后使用原内置规则。开关组合与离线包分别确认。新增权限和依赖变化直接拒绝，用户需要等待审核兼容版本。

## 5. 核心模块

`packages/official` 提供两类共四个独立规则文件。`official-packs.mjs`、`plugin-runtime.mjs` 与 `desktop-plugins.mjs` 处理安装预览、版本核对和发布。`application-materials.mjs`、`node-recommendation.mjs` 与二者的能力声明使用规则。`extensions.ts`、[手册](../../user-manual.md)和[计划](../../bridge-plugin-roadmap.md)说明组合、恢复与限制。

## 6. 验证与实际结果

初次包测试 5/6，模拟节点缺少时长和排队时间，契约拒绝结果。补全样本后 UI 构建和 Windows 63 项专项通过。两套隔离浏览器均走完预览取消、导入、更新、回滚、移除，并保留输入草稿。试验检查真实模板和排序输出、伪造来源、权限变化、旧确认、损坏回退与模拟 ENOSPC。追加在途变更用例后包测试 7/7，旧推荐未交付、查询次数为 1。

同机 Ubuntu 24.04 WSL 的 Node 进程初测 14/14，增加在途用例后 15/15。独立参数模拟覆盖 Windows x64、Linux x64 和 macOS arm64。操作系统层验证仅限本机 Windows 与 WSL。

[三档规模和资源模式对照](../evidence/2026-12-25-official-packs.json)记录 18 个隔离进程与 18 次首屏。热查询 p95 最高 36.76 ms，成对空闲 RSS 差最高 1.58 MiB，六组中位数未超过 P01 同组 110%。本批采样时尚未加入最后的手册文字。

## 7. 限制与风险

仅提供经审核的材料和推荐规则，开关组合不释放应用安装体积。包自检只认发布锁，不支持自定义程序。未在独立 Mac 或 Linux 桌面试装，未分发。共享配置整体损坏时需人工恢复。

## 8. Git 提交与可复现实验

基线 `9d1c95768e162bf06d66224c85cb76bafc3b0a1f`，本轮未提交。使用以下命令，Ubuntu 下从仓库根目录执行最后一行。

```powershell
npm.cmd run build:ui
node --test --test-concurrency=3 tests/backend/official-packs.test.mjs tests/backend/plugin-runtime.test.mjs tests/backend/plugin-feedback.test.mjs tests/backend/capability-profile.test.mjs tests/backend/objective-placement.test.mjs tests/backend/task-context.test.mjs tests/backend/job-service.test.mjs tests/contract/extensions.test.mjs tests/contract/context-features.test.mjs
node --disable-warning=ExperimentalWarning scripts/benchmark-plugins.mjs
node --test tests/backend/official-packs.test.mjs tests/backend/plugin-runtime.test.mjs
```
