# 项目中心空闲轮询内存与本机缓存失效

## 1. 修改动机

N01–N07 接入后复测 1000 个项目和一万条作业，确认关闭项目中心时的常驻开销仍在路线图建议范围内。

## 2. 原有问题

最大档三次测得关闭后工作进程空闲 RSS 相对托盘摘要对照分别高 14.77、6.22、9.52 MiB，两次超过建议的 8 MiB。此前早期版本的两个小于 8 MiB 的样本不足以判断稳定性。

## 3. 根因定位

沿热查询路径检查，发现账本未变化时仍重建项目路径清单、分配逐文件 Promise、计算整份签名并重复筛选排序。对照实验支持降低这部分分配有帮助。GC、系统调度与不同进程初始 RSS 存在差异，无法确认各因素单独贡献。

## 4. 方案与取舍

继续使用[原始账本可重建的本机视图](../../adr/2026-12-25-project-center.md)。零变化时检查父目录版本与原文件清单，最多 24 项同时进行，使用回调检查版本。发现变化走原重建流程。仅在未加载设备目录时保留最近一页本机概览，用查询和本机日期区分。明细、授权和远程状态继续按来源核对。没有增加定时器、数据库或生产环境强制 GC。

## 5. 核心模块

`src/backend/project-center.mjs` 的清单验证和本机单页缓存。`tests/backend/project-center.test.mjs` 增加从空目录到第一条上下文、原子替换、删除、切换筛选和释放后的回归。

## 6. 验证与实际结果

[更改前后三轮独立进程和两套页面](../evidence/2026-12-25-center-memory.json)采用相同脚本。最大档优化后后端冷读 472–475 ms，热读 p50 为 14.03–14.78 ms，p95 为 15.80–26.32 ms。优化前热读 p95 为 29.18–32.31 ms。优化后 0、100、1000 项目三档中，关闭后的最高正增量为 2.44 MiB，最大档三次均低于对照。浏览器最大档 Classic 与 Studio 单次首次交互约 799、831 ms。六个样本均无完整对话快照调用、无外部资源请求和横向溢出。

Windows 首页后端 6/6 通过。同一台物理机的 Ubuntu 24.04 WSL 首页与位置用例 9/9 通过，含首次创建和删除测试。

缓存改动后重新执行 Windows UI 构建和全量测试，545 项中通过 542、跳过 3、失败 0。含此前遇到临时目录占用、等待执行位置超时和启动偏好选择问题的用例。Ubuntu 24.04 WSL 先前的 23 项含 Windows 跳过的三项，缓存改动后的 9 项有 8 项重叠，共 24 个不同用例。没有在用户账户或独立主机上启动额外任务。

## 7. 限制与风险

RSS 是合成数据下的独立进程采样，不能推断整机必然节省多少内存。两次请求间源文件变化仍可能触发完整重建。文件系统必须可靠报告文件身份、大小和写入时间。若需回退，保留原始账本重建即可。

## 8. Git 提交与可复现实验

基线 `9d1c95768e162bf06d66224c85cb76bafc3b0a1f`，本轮未提交。分别运行三次 `node scripts/benchmark-project-center.mjs`。每档预热 10 次、采样 100 次，显式 GC 后等 500 ms。构建页面后运行 `node --test scripts/benchmark-project-center-ui.mjs`。回归命令为 `node --test tests/backend/project-center.test.mjs tests/backend/center-locations.test.mjs`。

Windows 全量使用单独的 PowerShell 进程，限制该进程及其子进程的可用 CPU，避免干扰用户的其他任务。WSL 验证仅使用临时数据。

```powershell
[System.Diagnostics.Process]::GetCurrentProcess().ProcessorAffinity=15
npm.cmd run build:ui
npm.cmd test
wsl.exe -d Ubuntu-24.04 -- node --test --test-concurrency=1 tests/backend/desktop-package.test.mjs tests/backend/project-center.test.mjs tests/backend/center-devices.test.mjs tests/backend/center-locations.test.mjs tests/backend/center-observation.test.mjs tests/backend/center-control.test.mjs tests/backend/center-team.test.mjs tests/backend/objective-placement.test.mjs
wsl.exe -d Ubuntu-24.04 -- node --test --test-concurrency=1 tests/backend/project-center.test.mjs tests/backend/center-locations.test.mjs
```
