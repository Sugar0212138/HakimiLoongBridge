# W05、M04 按原派单键核对作业并恢复日志阅读位置

## 1. 修改动机

接管或恢复长任务时只取原作业状态和需要的日志，避免反复携带其他任务的历史，减少不必要的跨系统传输。

## 2. 原有问题

每次核对都返回全部作业和副本。读取 16 KiB 日志同样携带整份清单。重新打开任务卡从第零字节开始，跨页的中文字符可能丢失。

## 3. 根因定位

构造含 101 项的节点状态，原服务不提供单项查询，能力断言失败。核对 `objective-plans.mjs` 的恢复流程及 `board-node.ts` 中重绘即丢失的位置和解码器。

## 4. 方案与取舍

查询、游标保留及回退边界见[节点核对决策](../../adr/2026-12-25-node-observation.md)。

沿用节点 v1 接口，由节点声明 jobWatch。协调端按原实例和派单键查询，找不到仍保留未知状态与预算。读取正文时按作业编号和字节位置，省略无关的作业与副本。旧节点继续使用原查询。桌面只持久化最近 64 个位置，按设备、卡片、节点实例和作业隔离。每个日志窗口只显示末尾约 6.5 万字符，未完成的 UTF-8 字符留给下次读取。

## 5. 核心模块

`src/backend/workspace-node.mjs`、`workspace-jobs.mjs`、`objective-plans.mjs` 实现协商、按键核对与回执匹配。`src/ui/board-node.ts` 处理断点和手动从头读取。`scripts/verify-workspace-link.mjs` 联测 Windows 到 WSL。

## 6. 验证与实际结果

在 Windows、Ubuntu 24.04 WSL，101 项隔离样例的单条响应均小于完整响应的 1/30，错误实例和已撤销设备被拒，旧读取仍能使用。Windows 隔离浏览器用真实回环接口读取合成日志，刷新后按 0、16383、0 三个位置读取，中文跨 16 KiB 边界无损并显示缩短警告。两轮[同机联测](../evidence/2026-12-25-workspace-watch.json)各启动一个 Git 检查、退出码 0、监控模型调用 0。每轮首次单作业查询响应 760 字节。

联测 Windows Node 24.14.1 与 Ubuntu 24.04 WSL Node 22.23.2。首轮 Windows 全量 490 项中 486 通过、3 项平台跳过、1 项失败。构建后编辑了用户手册，内置帮助一致性检查发现页面中没有新版手册。重建 UI 后帮助专项 3/3，核对单文件中手册仅出现一次。再按五个逻辑处理器运行 `npm.cmd run build:ui` 和 `npm.cmd test`，490 项中 487 通过、3 项 Unix 平台跳过、0 失败。WSL 节点、计划、预留和桌面包 23/23，另测发布回执 1/1，包含 Windows 跳过的三项。`records:check` 按本轮基线和 HEAD 均通过。

## 7. 限制与风险

压缩范围限于新节点的在途核对和日志读取。完整看板刷新仍需获取清单，节点侧仍用文件锁读取登记及保存审计。浏览器存储不可用或记录被淘汰时从头读取。未做真实远程网络或六小时测试。

## 8. Git 提交与可复现实验

基线 `e99107df2940858f98dfea0752389c971aba8cd7`，本轮未提交。运行 `node --test tests/backend/workspace-node.test.mjs tests/backend/objective-reservations.test.mjs tests/backend/objective-plans.test.mjs`。Windows 构建 UI 后运行 `node --test tests/contract/board-code.test.mjs`。装有 Ubuntu 24.04 WSL 的 Windows 上执行 `node scripts/verify-workspace-link.mjs`。
