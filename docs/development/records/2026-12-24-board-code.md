# W01 看板仓库和本机基线关联

## 1. 修改动机

用户在不同设备上打开同一张卡时，需要知道本机仓库是否包含卡片指定的基线，保留本机分支和未提交改动。

## 2. 原有问题

原卡片只有目标、成员、讨论和验收状态。手填路径或仓库名无法区分重名项目，也缺少可供另一端核对的完整提交。

## 3. 根因定位

核对 `roomView` 的严格响应结构、设备撤销与 `projectFolder` 的登记边界。直接改变原响应会影响旧客户端，本机路径又不能作为其他机器的标识。

## 4. 方案与取舍

增加独立的版本化代码接口并复用房间锁，用户主动关联，提交存在性与人工确认分别处理。详见[代码交付 ADR](../../adr/2026-12-24-board-code.md)。

## 5. 核心模块

`src/backend/board-code-protocol.mjs` 定义服务端提交引用与身份校验，`board-code.mjs` 绑定设备与本机登记，`board-git.mjs` 读取根目录、分支和状态。`collaboration-hub.mjs`、`collaboration-room.mjs` 和 `collaboration.mjs` 接入版本化路由与旧服务降级。`src/ui/board-code.ts` 和 `collaboration-task.ts` 在用户点击时核对。

## 6. 验证与实际结果

Windows 临时仓库真实 Git 与回环服务。首轮新用例 3/3 通过，扩大到旧版服务时，测试误等 list 事件而挂起，停止该隔离测试进程，改等 listening 并区分 404 与撤权。构建成功，代码关联、看板和隔离浏览器专项 21/21。验证同基线不同目录及别名、同一看板多张卡、索引内容保持不变、浅克隆缺少对象、空仓库、分离 HEAD、卡片变化、重登记和撤权。浏览器用例当时仅回归原有看板路径。

## 7. 限制与风险

挂起用例遗留一个含模拟数据的临时目录，自动审批策略拒绝手动递归删除，已保留。后续用例正常退出并按夹具清理。

本次用不同数据目录模拟两台设备。无 Git 程序时有错误分支，未卸载系统 Git。仅适用于受信任的本机仓库。未接入真实外部服务。发布前按卡片和代码版本重新核对。

## 8. Git 提交与可复现实验

基线 `e99107df2940858f98dfea0752389c971aba8cd7`，本轮未提交。运行 `npm.cmd run build:ui` 和 `node --test tests/backend/board-code.test.mjs tests/backend/collaboration*.test.mjs tests/contract/collaboration.test.mjs`。`tests/fixtures/board-repository.mjs` 使用临时裸仓和独立服务。对照本机索引字节、看板公开内容和另一设备的首次关联状态。
