# 保留 CLI 早到的线程标识并停止独立进程组

## 1. 修改动机

并行开发需要准确归属每条回执，取消长任务也要避免残留测试子进程。

## 2. 原有问题

Ubuntu 的首次扩展专项 16/17，三个独立会话只读到两个不同的标识。后续合跑执行器用例时为 22/23，旧取消逻辑只结束父进程，后代存活断言失败。

## 3. 根因定位

检查 `runCodexExec`，发现 readline 已开始消费输出，在异步登记进程所有权后才订阅行事件。用真实 Node 进程先写 `thread.started`，让登记回调等首段输出后再完成，Windows 可稳定复现标识为 undefined。检查 POSIX 取消分支确认其仅向子 PID 发信号。

## 4. 方案与取舍

先建立行迭代器，再等待登记，最后送入任务。保留了登记失败不发提示词的约束。POSIX 由启动器显式创建进程组并用 WeakSet 标记，取消时只向自己创建的组发信号，核对组已消失。其他启动器和 Windows 保留原有退出核对路径。见[并行开发 ADR](../../adr/2026-12-24-parallel-development.md)。

## 5. 核心模块

`src/backend/codex-runner.mjs` 调整订阅顺序和取消核对。`src/backend/capabilities.mjs` 为显式选择的启动创建 POSIX 进程组。`tests/backend/codex-runner.test.mjs` 增加早到事件测试，并在两个系统运行后代进程退出用例。

## 6. 验证与实际结果

回归测试修改前 0/1，修改后 1/1。WSL Ubuntu 24.04 执行器用例修复后 6/6。最终 Windows 专项 29/29、WSL 专项 24/24。均在隔离子进程中运行，模型由测试程序替代。

## 7. 限制与风险

未验证 macOS 真机和另起会话逃离进程组的第三方工具。进程退出仍无法确认时保留不确定状态，不会按经过时间推断已退出。

## 8. Git 提交与可复现实验

基线 `e99107df2940858f98dfea0752389c971aba8cd7`，本轮未提交。运行 `node --test --test-name-pattern=early tests/backend/codex-runner.test.mjs`，再运行 `node --test tests/backend/codex-runner.test.mjs`。核对首条线程标识、超时、取消及后代 PID 退出。
