# 项目中心与多设备协作的执行顺序

## 1. 修改动机

用户希望打开 Bridge 先看到项目分布、任务结果和需要处理的事情，随后选择工作项目。后续扩展到个人多设备和团队研发。

## 2. 原有问题

项目登记、对话选择、共享看板和工作区作业分散在不同入口。按当前会话直接统计会漏掉其他会话。远程独有项目没有可供本机校验的目录。把每台主机上所有任务放进同一授权范围会破坏既有隔离。

## 3. 根因定位

对照 `src/backend/app-service.mjs` 的 `snapshot` 与 `src/backend/project-registry.mjs` 的登记和目录检查。已有快照的项目名称列表与作业筛选范围不同。`src/backend/workspace-node.mjs` 和 `workspace-jobs.mjs` 按实例查询和控制原作业。核对既有 W、M 验收记录，独立设备与真实多人长跑仍待验证。

## 4. 方案与取舍

[架构提案](../../adr/2026-12-25-project-center.md)比较会话快照拼接、集中存储和按权限本地汇总。提议先交付只读本机首页，再接设备和位置，复用现有执行端权限。协调服务按需启用。调度先给建议，真实合作逐项验收。

## 5. 核心模块

新增[项目中心计划](../../bridge-project-center-roadmap.md)、架构提案和索引，接入 W、M 文档导航。本计划未改变启动行为、登记格式、服务或派单入口。

## 6. 验证与实际结果

2026-12-25，Windows Node 24.14.1，五个现有测试文件共 32 项通过，0 失败、0 跳过。覆盖原有设备认领、工作区作业和日志、项目预算、首份快照与资源策略。这是实施前基线。N01–N07 均未运行新功能验收，未连接真实设备和外部服务。

## 7. 限制与风险

首页数字口径、离线可见范围与拟定资源预算需要用实际工作流验证。旧任务的项目归属可能无法确认。协调服务部署、多人身份隔离和跨服务器队列尚未实施。关闭首页应能继续本机工作，不能停止原作业。

## 8. Git 提交与可复现实验

基线 `9d1c95768e162bf06d66224c85cb76bafc3b0a1f`，本轮未提交。已构建 UI 的工作区中运行以下用例。

```powershell
node --test --test-concurrency=3 tests/backend/workspace-node.test.mjs tests/backend/objective-reservations.test.mjs tests/backend/collaboration-room.test.mjs tests/contract/studio-first-snapshot.test.mjs tests/contract/runtime-resources.test.mjs
```
