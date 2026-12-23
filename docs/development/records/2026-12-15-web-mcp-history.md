# 双主控共用执行链、幂等派单与文献证据包

## 1. 修改动机

让网页主控在已授权项目内派发只读任务、接回结果，在网页重试或切换主控时避免重复执行。科研问题只需按页补读原文。

## 2. 原有问题

一次网页提问可能触发多次工具调用。网页请求 ID 不能单独证明这是否是同一次执行。用量记录不完整时也容易混淆传输字节与网页模型 Token。

## 3. 根因定位

回溯[网页控制说明](../../gemini-web-control.md)、[文献对照](../../tiamitwin-evidence-pilot.md)及运行代码。核对相同键不同参数、历史回执裁剪、主控切换和 PDF 替换场景。无法确认首个实现提交或最早实机失败原因。

## 4. 方案与取舍

网页请求与派单分开编号。相同项目和派单键复用原任务，对比任务指纹阻止改参重放。文献按内容哈希缓存，页图和摘文来自同一版本。独立保存两类 ID 多出关联成本，但可分别恢复消息与作业。

## 5. 核心模块

`src/backend/http-mcp.mjs`、`job-service.mjs`、`job-daemon.mjs`、`controller-gate.mjs`、`literature-evidence.mjs`、`scripts/compare-literature.mjs` 及网页入口。

## 6. 验证与实际结果

2026-12-15 在本工作区重测双入口、主控切换、PDF、HTTP MCP 和任务服务，20/20 通过。模拟执行器、临时目录与回环服务覆盖调用和回执路径，未进行真实 TiamiTwin 两组模型对照。

## 7. 限制与风险

传输字节只反映工具响应。未经授权的文件不应进入文献包。模型若没有调用工具，网页回答本身不能证明执行。恢复时先按原 job_id 核对。

## 8. Git 提交与可复现实验

本条日期为回溯日。基线 `b145c9c`，文件未提交，原提交号无法确认。运行 `node --test tests/backend/dual-entry-e2e.test.mjs tests/backend/active-controller-switch.test.mjs tests/backend/literature-evidence.test.mjs tests/backend/http-mcp.test.mjs tests/backend/job-service.test.mjs`。
