# 从协作看板拟分工、追踪与对比方案

## 1. 修改动机

在 Studio 与 Classic 用同一操作路径选项目、拟定两项分工、看独立进度、比较候选和选择结果。个人使用无需托管共享看板。

## 2. 原有问题

原看板可以认领、发表建议和准备工单草稿。申请执行和验收分散在不同入口，无法从同一张卡看到两个独立执行者的差异。

## 3. 根因定位

从两套界面的看板按钮追踪至 `showCollaboration`，发现原导航依赖共享看板连接。检查 AGY 临时提问与 Gemini 的轮次回读，确认拟分工应绑定当前主控及本次请求。

## 4. 方案与取舍

在项目选择之后加入独立的本机页面。主控只返回说明，文件由人填写。沿用可见时轮询的时钟，不将候选或日志塞入常规 Snapshot。这样关掉看板仍可运行，打开后按任务查询。见[并行开发 ADR](../../adr/2026-12-24-parallel-development.md)。

## 5. 核心模块

`src/ui/parallel.ts` 展示输入、预算、进度、回执和差异。`src/ui/collaboration.ts`、`src/ui/collaboration.css` 管理入口、草稿和布局。`src/ui/app.ts` 连接 AGY 临时提问和 Gemini 请求。`tests/fixtures/board-browser.mjs` 与 `tests/contract/parallel.test.mjs` 验证真实构建页面。更新 `README.md`、`docs/user-manual.md`、`docs/agent-harness.md` 和[并行开发指南](../../parallel-development.md)。

在 `docs/bridge-collaboration.md` 中补充从本机项目进入并行开发的说明，明确共享看板成员的权限边界。

## 6. 验证与实际结果

`npm.cmd run build:ui` 成功。首次 Windows 页面与团队专项 14/14。扩大覆盖并同时运行 WSL 测试时，Studio 等待对比按钮超时，Windows 专项 28/29。将实际子进程结束与页面自动轮询分开等待，保留自动刷新断言，复测 29/29。隔离无头 Chrome 中以 Studio 1100 像素和 Classic 420 像素完成拟分工、预览、启动、查看差异与写回。Gemini 模拟数据含另一条已完成回复，只有匹配请求的分工进入表单。

## 7. 限制与风险

浏览器测试使用模拟桌面接口、主控和 Codex 回复，未通过账号、真实 Electron 确认窗或已登录 Chrome 测试。请求超时不自动重发。未提交的页面草稿只在本次窗口内保留。本机执行不会自动改变多人看板状态。

## 8. Git 提交与可复现实验

基线 `e99107df2940858f98dfea0752389c971aba8cd7`，本轮未提交。运行 `npm.cmd run build:ui`，再运行 `node --test tests/contract/parallel.test.mjs tests/contract/collaboration.test.mjs`。需本机可启动隔离 Chromium。预览后调用数应为零，启动只提交一次，确认采纳之前原文件仍为 1。
