# 未读结果与一次性网页复核

## 1. 修改动机

用户不需要在等待数小时实验时反复催问主控。执行结束后，应知道原主控是否已调用结果接口，并能独立授权一次复核。

## 2. 原有问题

任务成功和网页回答结束是两个时间点。原实现只能从任务状态推测结果是否送达，无法区分本机查看、网页取回和重复状态查询。

## 3. 根因定位

用真实 Bridge、SQLite、扩展代码和内存网页复现先结束回答再收到任务回执。第一次自动复核测试失败，页面对原轮检查未传 request_id，和未设置的中止标记相等。补上原请求标识后该分支通过。

## 4. 方案与取舍

默认只显示未读，由用户按轮允许复核。准备前记录不可复用的复核意图，点击许可前再次核对原轮、权限和预算。采用新请求号、原任务号。只允许读取原任务。相关决定见[网页恢复 ADR](../../adr/2026-12-12-web-delivery.md)。

## 5. 核心模块

`src/backend/web-results.mjs` 保存交付记录，`job-service.mjs` 关联任务，`http-mcp.mjs` 与 `harness-tools.mjs` 限制工具。`src/desktop/gemini-channel.mjs`、`chrome/gemini/worker.js`、`page.js` 复核原轮。扩展版本为 4.2.19。

## 6. 验证与实际结果

默认不发言、授权复核与断线重连、网页插入新问题、已读或撤销授权四个测试均通过。同期构建成功，阶段全量 282/282。未连接登录账号，未触发真实主控。

后续加入授权卡与任务号匹配回归。运行 `node --test --test-name-pattern='auto review recovers' tests/backend/gemini-web.test.mjs`，原任务的工具确认可以恢复，其他任务不能占用这一轮。重连后没有第二次点击。该项通过。

## 7. 限制与风险

已读表示成功生成了授权结果接口的响应，不能证明模型已解释内容。复核一旦保留，进程异常也不会自动补发。状态不明时保留原始记录并核对网页。老扩展缺少检查能力时不会自动复核。

## 8. Git 提交与可复现实验

本次工作区未提交，基线 `b145c9c`。运行 `node --test --test-name-pattern='result review|completed results|intervening manual|returned to MCP' tests/backend/gemini-web.test.mjs`。每个场景应只有原点击，明确授权且原轮可核实时可多一次复核点击。
