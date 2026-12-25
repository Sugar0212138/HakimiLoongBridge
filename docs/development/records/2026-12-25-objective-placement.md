# N07 跨节点选择、预算和原回执

## 1. 修改动机

同一任务存在多个执行位置。选择前需要解释可执行条件、资源、预计等待和用量，并避免因连接超时启动第二份作业。

## 2. 原有问题

可为每张看板登记默认节点，缺少同一设备选择多台执行机的入口。单独查看各处状态无法比较同版本作业的历史成本，也不能在批准后重新核对推荐条件。

## 3. 根因定位

追踪看板设备绑定、执行节点身份、工作空间计划、预留账本与原作业轮询。早期实测在加上资源限制后状态变成未知。核对客户端与节点的输入摘要，发现两端序列化的字段顺序有差异。

## 4. 方案与取舍

沿用[同一执行链](../../adr/2026-12-25-objective-placement.md)。推荐不派发，用户确认固定到一个位置再预览原计划。采用节点协议同一解析顺序计算请求摘要。预留及断线核对仍由原计划负责。服务器执行目录必须已就绪，不自动迁移数据。缺少性能记录时给出待核对原因并保留手选。

## 5. 核心模块

`src/backend/placement.mjs` 和 `objective-placement.mjs` 核对条件与解释排序。`objectives.mjs`、`objective-plans.mjs`、`board-code.mjs`、`collaboration.mjs` 和 `center-devices.mjs` 核对授权与路由。`workspace-node.mjs`、`workspace-jobs.mjs`、`workspace-service.mjs` 在原节点确认版本和容量。`src/ui/objectives.ts`、`objective-plan.ts`、`project-center.ts` 与 `project-center.css` 提供操作入口。

## 6. 验证与实际结果

Windows 同机两个临时服务、两个独立 Git 副本和一份本机项目预算。合成历史用来控制排序。首测请求摘要不符，统一解析后复测通过。无历史不自动推荐，手动固定优先，实例变化与缺少 GPU 被拒。重复批准同一计划，只在选中的节点执行了一次真实 Git 检查。原编号和提交匹配，预算记一次且预留结清。Classic 与 Studio 各用模拟候选验证固定、还原和没有自动批准。失联、预留冲突和切换主控继续由原计划套件验证。

整合后 Windows 全量 544 项中通过 541、平台跳过 3、失败 0。原有看板日志、桌面工作进程和启动偏好在该轮均通过。补充内置调度手册后由源码重新构建，帮助专项 3/3。Ubuntu 24.04 WSL 在同一物理机通过 23/23，包含上述三个平台用例，以及新节点管理、权限、日志、接管与调度用例。后续缓存复测见[资源记录](2026-12-25-center-memory.md)。

## 7. 限制与风险

同机隔离节点无法证明真机调度收益。每次最多 32 个候选，按需重新检查 Git，大仓库和远程网络耗时可能较高。按同一提交最近最多 12 条成功记录估计，未关联的数据与管理员未授权的指标不可用。当前没有自动搬运或替换执行机器。独立设备与真实多人项目另验。

## 8. Git 提交与可复现实验

基线 `9d1c95768e162bf06d66224c85cb76bafc3b0a1f`，本轮未提交。测试使用临时目录、固定检查和隔离浏览器。

```powershell
npm.cmd run build:ui
node --test --test-concurrency=1 tests/backend/objective-placement.test.mjs tests/backend/objective-reservations.test.mjs tests/backend/objective-plans.test.mjs
node --test --test-name-pattern="N07 placement" tests/contract/board-code.test.mjs
```
