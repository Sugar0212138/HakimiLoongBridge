# N02 与 N03b 远程独有项目、多位置与全局任务统计

## 1. 修改动机

同一台主机有多个项目，同一项目也可有多处副本。用户需要看清进度和原作业归属，不必先在本机检出代码。

## 2. 原有问题

设备登记只验证身份。本机项目中心以本机登记为前提，无法展示远端独有的任务、状态和副本。仅靠名称合并会串项目。

## 3. 根因定位

核对工作区服务的授权域和作业状态文件。每个节点服务一张卡的一位成员，作业包含执行尝试及控制代次。节点检查通过不能证明看板已验收。断线和没有任务也必须分开。

## 4. 方案与取舍

沿用[设备与位置分离](../../adr/2026-12-25-device-directory.md)。用户确认来源和目标后才关联，拆分只影响展示。首页先取本机数据，远端摘要并发最多四路。刷新共享在途读取，失败退避，授权变更或失联时移除摘要。按位置取最新完整摘要，避免依赖增量顺序。卡片依据看板、任务和仓库的组合编号去重，保留各处尝试。成员按看板隔离。

## 5. 核心模块

`src/backend/center-locations.mjs` 合并摘要、复核关联。`center-devices.mjs`、`workspace-node.mjs`、`workspace-service.mjs` 提供受限读取。`project-center.mjs` 和 `src/ui/project-center.ts`、`project-center.css` 处理范围、筛选和失效。纯远程登记无法通过本机操作校验。见[手册](../../user-manual.md#跨位置查看进度)。

## 6. 验证与实际结果

Windows 隔离回环节点验证同名不合并、同机撤销单位置、关联后重启、拆分、多位置同卡、过期心跳、离线和旧响应失效。浏览器走完 Classic 与 Studio 的关联、拆分、断线隐藏。连同原首页、设备与桌面测试，首次专项 25/25，构建成功。作业样本写在临时状态文件，未派发外部任务。

同机 Ubuntu 24.04 WSL 跑桌面打包、首页及设备和位置后端共 16/16。Windows 第二次全量与新增提醒界面构建有重叠，527 通过、3 跳过、3 失败。启动偏好两项已在[提醒记录](2026-12-25-center-observation.md)记录修复。原看板等待执行位置超时，单独运行 `node --test --test-name-pattern="split UTF-8" tests/contract/board-code.test.mjs` 通过，超时根因无法确认。

## 7. 限制与风险

授权变更须等下一次核对可见，摘要内存有效期至多 30 秒或授权到期。列表默认取每节点最近 20 次，统计执行总数。管理员重置节点身份后需重新登记。主机失联会暂时少计，界面提示统计不完整。未验证独立服务器。移除关联或连接可恢复单机显示。

## 8. Git 提交与可复现实验

基线 `9d1c95768e162bf06d66224c85cb76bafc3b0a1f`，本轮未提交。使用 `tests/fixtures/center-devices.mjs` 的独立临时位置。

```powershell
npm.cmd run build:ui
node --test --test-concurrency=2 tests/backend/center-locations.test.mjs tests/backend/center-devices.test.mjs tests/backend/project-center.test.mjs tests/contract/center-devices.test.mjs tests/contract/project-center.test.mjs tests/contract/desktop.test.mjs tests/contract/center-locations.test.mjs
```
