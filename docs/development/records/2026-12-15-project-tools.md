# 按项目授予网页直接查阅和修改申请能力

## 1. 修改动机

让 Gemini 先按路径、行号或 PDF 物理页取证。只有需要执行时才派 Codex，需要写入时由本机用户核对申请。

## 2. 原有问题

Web MCP 原有入口只支持只读派单、状态和结果。查一行代码也需要创建任务。新增写能力若只判断工具名，可能在错误的项目、登录身份或已撤销的授权下执行。

## 3. 根因定位

对照 [原协议记录](2026-12-15-web-mcp-history.md) 和 [路线图](../../agent-harness-roadmap.md)。用本地 MCP 客户端同时连接获准与未获准的调用方，观察工具清单、项目注册变化、分页读取、项目内链接、版本变化和派单计数。另用同一网页轮次先申请写入再重试只读派单，复现两种操作可能独立占用同一执行标识的问题。

## 4. 方案与取舍

沿用旧入口并加项目级显式开关。凭据、注册项目、实际路径和本地策略同时决定授权，写入经过草稿确认。对照过给网页提供任意命令和把每次查阅都交给 Codex 的方式，选择可限定范围的读工具及已有工单执行链。见 [ADR](../../adr/2026-12-15-project-access.md)。

## 5. 核心模块

`harness-profile.mjs` 保存策略，`project-reader.mjs` 校验目录、文件和版本，`harness-tools.mjs` 与 `http-mcp.mjs` 处理工具发现、调用、撤权核对与计量。`job-service.mjs` 把网页派单键和修改申请互斥绑定，`harness-changes.mjs`、`work-orders.mjs`、`engine-manager.mjs` 和 `app-service.mjs` 处理防重与本机批准。`src/ui/harness.ts` 展示申请、模型、沙箱、项目和检查程序。

## 6. 验证与实际结果

在临时项目与回环 HTTP 服务中实测。文件查询没有新任务，重复申请只有一张草稿，申请内容改变、未确认、主控切换、检查输入变化、凭据失效均未启动写入。已绑定申请的派单键不能再触发另一项只读执行。UI 构建通过，联合测试 135/135 通过，包含本组用例。PDF 测试使用程序生成的样本，未读取用户论文。

## 7. 限制与风险

只面向本机已信任的项目。路径和常见敏感信息过滤无法保证内容可外发，尤其是 PDF 图像，授权前需核对目录。目录树变化时分页应重新开始。原目录可写会话只能按项目沙箱运行，精确文件范围依靠提示和事后检测，详见[验证记录](2026-12-15-verification.md)。

## 8. Git 提交与可复现实验

本次未提交，Git 基线 `b145c9c`，部分 Web MCP 文件此前已在工作区，首次引入版本无法确认。运行 `node --test tests/backend/harness.test.mjs tests/backend/http-mcp.test.mjs tests/backend/literature-evidence.test.mjs`。核对 `opt-in MCP`、`project grants` 和 `desktop reservation` 用例的客户端身份、读取结果和执行次数。
