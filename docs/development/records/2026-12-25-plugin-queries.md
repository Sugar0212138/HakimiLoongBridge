# P05 节点推荐和远程观测的按需入口

## 1. 修改动机

允许单机用户关闭跨设备辅助操作，保留已批准计划、原节点回执和设备控制。

## 2. 原有问题

排序策略、位置复核和执行约束同时引用一份模块。观测和接管共用请求入口，整体关闭可能影响取消与交接。

## 3. 根因定位

沿 `objective-plans.mjs` 的提议、批准和执行核对调用点。推荐结果只需要过滤后的候选数据，已批准计划仍需重新检查位置。跟踪 `center-devices.mjs` 与工作区节点，确认两端需要各自授权并复核连接。

## 4. 方案与取舍

保留内核的资源、预算、版本和位置检查。可选策略只排序已核对的结果。采样和限量日志读取走独立入口。发起方和执行方的开关各自生效。已有作业控制保持原通道。复用[受信扩展记录](2026-12-25-plugin-runtime.md)中的检查方式。

## 5. 核心模块

`src/backend/query-plugins.mjs`、`node-recommendation.mjs`、`observation-reader.mjs` 和加载表。`objective-placement.mjs` 复核候选，`center-devices.mjs`、`workspace-node.mjs`、`workspace-observation.mjs` 复核观测。`plugin-runtime.mjs` 提供统一的受信清单构造函数，供查询与专业模块使用。桌面管理页与[手册](../../user-manual.md)增加说明。

## 6. 验证与实际结果

Windows 隔离进程，构建和 22 项专项通过。两台本机隔离节点推荐并固定后关闭策略，新推荐被拒。原计划执行一次真实 Git 差异检查，重复批准能核对同一请求和回执。分别关闭本地、节点侧观测后拒绝资源和日志读取，设备目录保留。重新启用按原编号取得日志。并测接管、取消、旧授权与两套界面。

## 7. 限制与风险

限于本机隔离目录和环回端口。独立设备、真实多人和 GPU 长跑未验收。停用不会撤回此前已读到的日志，也不替代设备撤权。

## 8. Git 提交与可复现实验

基线 `9d1c95768e162bf06d66224c85cb76bafc3b0a1f`，本轮未提交。运行 `npm.cmd run build:ui`，随后执行以下命令。节点和仓库由测试创建并清理。

```powershell
node --test --test-concurrency=2 tests/backend/center-observation.test.mjs tests/backend/objective-placement.test.mjs tests/backend/center-control.test.mjs tests/backend/plugin-runtime.test.mjs tests/backend/plugin-feedback.test.mjs tests/contract/extensions.test.mjs tests/contract/center-locations.test.mjs
```
