# 桌面恢复与首屏共享一次任务读取

## 1. 修改动机

保留异常重启后补记任务的能力，同时维持前台轮询把摘要交给托盘的既有读取成本。

## 2. 原有问题

加入异常恢复后，即使任务列表为空，首次轮询也会读两次任务文件。全量回归出现 312/313，`tests/contract/runtime-resources.test.mjs` 中任务读取次数实际 2，预期 1。

## 3. 根因定位

跟踪桌面 Worker 初始化、`recoverInterrupted` 和 `app_get_snapshot`。启动恢复先读一次，快照随后再次读取。前端和托盘沿用同一摘要，这次多读发生在启动路径。

## 4. 方案与取舍

按首次需要任务状态的请求开始恢复。同时进入的视图共享在途读取，恢复检查使用这份数据。只有出现需恢复的候选任务才重读最终结果。完成后丢弃在途状态，避免长期缓存看不到其他进程的更新。保留原读取次数断言。

## 5. 核心模块

`src/desktop/backend-worker.mjs`、`src/backend/storage.mjs`、`src/backend/app-service.mjs`、`tests/contract/runtime-resources.test.mjs`。实时时钟验收另在 `scripts/verify-long-task.mjs` 增加桌面后台入口。

## 6. 验证与实际结果

2026-12-15，Windows、Node v24.14.1。修正后定向测试 46/46。补充真实退出的临时 Node 进程，两个摘要请求只执行一次恢复，均能看见已退出任务。随后新增的外部任务在下一次摘要中可见。资源测试 8/8，通过 UI 构建和当时的全量 314/314。`--desktop-worker --seconds 5` 的隔离测试启动一次并收到一份终态回执。

## 7. 限制与风险

复用范围只限启动时的在途读取。真正存在待恢复任务时，还需在任务锁内核实状态并写入。该测试不计量 Windows 图形进程开销。

## 8. Git 提交与可复现实验

未提交，基线 `b145c9c`。执行 `node --test tests/contract/runtime-resources.test.mjs` 和 `node scripts/verify-long-task.mjs --desktop-worker --seconds 5`。第一项比较空闲首屏读取次数和带死进程的并发恢复，第二项通过桌面后台消息入口查询同一条服务任务。
