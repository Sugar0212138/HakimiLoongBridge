# N01 本机设备、远程工作区连接与目录撤权

## 1. 修改动机

让用户在项目中心查看本机与远程主机的关系，理解每个位置有哪些权限、最近是否成功核对，并能独立移除或撤权。

## 2. 原有问题

一块看板的客户端设备编号和工作区服务实例不能直接代表物理主机。缺少设备级汇总、同机多连接和目录的单独授权。

## 3. 根因定位

核对 `workspace-nodes` 连接文件、`workspace-service.mjs` 的回环协议和 `workspace-node.mjs` 的成员、任务、仓库及控制代次检查。原服务不应向握有旧工作区凭据的设备自动列出所有项目。

## 4. 方案与取舍

采用[独立位置登记](../../adr/2026-12-25-device-directory.md)。预先配置的连接只在用户确认后登记。客户端预览和确认分开，持久化节点身份、授权版本和来源登记。项目中心登记文件不含密钥。连接文件单独保存。离线保留原作业，旧许可被拒后重新核对。原节点可单独撤销设备的目录许可。

## 5. 核心模块

`src/backend/center-devices.mjs`、`project-center.mjs`、`workspace-node.mjs`、`workspace-service.mjs`、`src/desktop/main.mjs` 和 `backend-worker.mjs`。`src/ui/center-devices.ts`、`project-center.ts`、`project-center.css` 和 `app.ts` 提供入口与确认。操作见[手册](../../user-manual.md#设备管理)和[部署说明](../../workspace-node.md)。

## 6. 验证与实际结果

Windows 临时目录和本机 HTTP 回环节点覆盖旧配置拒绝、查看权限、过期、重复登记、预览后变更、离线、端口替换、重装和撤销后重启。Classic 和 Studio 各在隔离浏览器完成预览、登记、复核与撤权。与本机首页合计 13/13，UI 构建成功。Ubuntu 24.04 WSL 同机运行设备、首页后端与桌面打包用例 13/13，含 Windows 跳过的三项。

Windows 全量 `npm.cmd test` 首次 524 通过、3 跳过、1 失败。`desktop.test.mjs` 在关闭工作进程后移除临时目录遇到 EBUSY。单独复测 `node --test tests/contract/desktop.test.mjs` 7/7 通过，无法确认持有目录的进程。

## 7. 限制与风险

未连接常用账户、独立设备或真实 SSH 隧道。原生文件选择器未在用户窗口操作，文件解析与本机权限检查使用临时配置。首次连接依赖用户已核对的隧道和管理员给出的编号。移除登记不会擦除本机连接配置。需撤销其他工作区操作时，仍由管理员调整节点授权。

## 8. Git 提交与可复现实验

基线 `9d1c95768e162bf06d66224c85cb76bafc3b0a1f`，本轮未提交。测试使用 `tests/fixtures/center-devices.mjs` 建立授权相互独立的临时节点，不依赖用户数据。

```powershell
npm.cmd run build:ui
node --test --test-concurrency=3 tests/backend/center-devices.test.mjs tests/contract/center-devices.test.mjs tests/backend/project-center.test.mjs tests/contract/project-center.test.mjs
wsl.exe -d Ubuntu-24.04 -- node --test --test-concurrency=1 tests/backend/desktop-package.test.mjs tests/backend/project-center.test.mjs tests/backend/center-devices.test.mjs
```
