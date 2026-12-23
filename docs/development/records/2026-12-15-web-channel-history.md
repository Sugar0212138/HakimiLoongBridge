# 历史回溯　本机网页通道、模型菜单和 Web MCP 启动

## 1. 修改动机

用户希望日常在 Bridge 收发 Gemini 消息、选模型、查额度，有项目需求时才启用网页工具。

## 2. 原有问题

能与已登录的 Chrome 对话不代表网页已获得项目工具。相同电脑也可能使用不同浏览器配置。错误绑定、旧页面脚本、失效授权和隧道地址不一致会分别影响这些环节。

## 3. 根因定位

将本机消息、页面状态与项目授权拆开。查阅[网页说明](../../gemini-web-control.md)、[双主控规格](../../../agy-gemini-codex-implementation-report.md)和扩展源文件。用隔离原生主机与真实 Windows Worker 传递帧，在生成中退出 Worker 后重建。检查各阶段发生的消息与任务标识。历史首次连接报错的确切成因无法确认。

## 4. 方案与取舍

扩展先连接本机 Native Messaging 主机，主机经当前用户的 IPC 通道与桌面交互。项目调用另外走授权 Web MCP。菜单选择和额度查询按用户动作读取页面可观测状态。确认隧道归属后只管理本程序启动的进程。未确认的网页发送沿用[恢复机制](2026-12-12-gemini-recovery.md)。

## 5. 核心模块

`native/`、`chrome/gemini/`、`src/desktop/gemini-wire.mjs`、`gemini-channel.mjs`、`web-mcp-launcher.mjs`、`ngrok-tunnel.mjs`、`src/ui/project-relay.ts`、`src/ui/app.ts`。

## 6. 验证与实际结果

2026-12-15，组合 26/26 通过，含 Windows 消息帧双向传输、生成中重启、用量面板识别、工具启动复用和隧道冲突。当前网页用例另覆盖不可选模型不点击、切换模型不发消息。本次没有启动外部隧道、切换真实模型或访问已登录账号。规格文档单独不能证明部署结果。

## 7. 限制与风险

原生主机和浏览器配置依赖 Windows 用户环境。构造菜单、模拟隧道或本机消息帧测试不能覆盖真实账号状态。服务与网页登录均需在实际环境独立核对。

## 8. Git 提交与可复现实验

本条日期为回溯日。基线 `b145c9c`，原实现未提交，准确提交和发布时间无法确认。执行 `node --test tests/backend/conversation-removal.test.mjs tests/backend/gemini-pipe.test.mjs tests/backend/gemini-usage.test.mjs tests/contract/web-mcp-launcher.test.mjs tests/contract/ngrok-tunnel.test.mjs tests/contract/studio-first-snapshot.test.mjs`。模型选择单项用 `node --test --test-name-pattern='web model and thinking' tests/backend/gemini-web.test.mjs`。
