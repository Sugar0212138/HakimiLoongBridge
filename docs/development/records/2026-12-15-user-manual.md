# Bridge 桌面使用手册与排障入口

## 1. 修改动机

第一次用 Bridge，希望从仓库首页进入一份中文手册，先验证主控收发，再用一次只读任务核对 Codex 回执。日常遇到回复缺失、续接或长任务交接时也能直接查到操作。

## 2. 原有问题

原先需要交叉阅读 README、Gemini 网页收发和项目授权指南。Gemini 指南有两处仍要求在输入框上方选择项目。用户看到 Gemini 回答时，也容易误以为 Codex 已经收到任务。

## 3. 根因定位

检索旧指南中的「输入框上方」，对照 `src/ui/gemini-layout.ts` 挂载的右栏组件与 `src/ui/project-relay.ts` 的项目选择器。再核对 `src/ui/app.ts` 中网页回复和派单回执各自的刷新操作。两条流程需要分别检查，不能只看主控回复判断是否创建了任务。

## 4. 方案与取舍

继续扩写 README 会把高频操作夹在安装与架构说明之间。采用独立的[桌面使用手册](../../user-manual.md)，给出可对照的短消息和文件首行示例，将安装、授权配置及详细验收保留在专项指南。此次只改仓库文档，避免为帮助入口引入运行时改动。

## 5. 核心模块

`README.md` 增加首屏入口和排障链接。`docs/user-manual.md` 覆盖主控选择、对话、派单、续接、审批、长任务与接手。`docs/gemini-web-control.md` 和 `docs/agent-harness.md` 校准项目入口并链接手册。`docs/development/README.md` 登记本记录。没有改变界面或接口。

## 6. 验证与实际结果

在 Windows PowerShell 中运行下列回归命令。首次 13 项通过、1 项失败，开发记录校验发现本记录仍有模板占位符。补齐后 14 项全部通过，覆盖开发记录、首次快照、Web MCP 启动和主控切换。

```powershell
node --test tests/contract/development-records.test.mjs tests/contract/studio-first-snapshot.test.mjs tests/contract/web-mcp-launcher.test.mjs tests/backend/active-controller-switch.test.mjs
```

用 Node 读取手册中的链接和其余五份文档中涉及手册及记录的链接，按文档所在目录解析文件，按标题核对页内跳转。19 处链接均可定位，其中 11 处带标题锚点。本轮基线与 HEAD 两种记录检查均通过，共 31 篇记录、9 篇 ADR、0 项问题。`git diff --check` 通过。

## 7. 限制与风险

通过源码与文档核对按钮名称，未操作真实桌面、登录账号或启动外部任务。不同版本的网页、扩展和布局可能影响入口与文案。若网页状态不明，应回到原对话核对，再按原任务号查询，避免重复发送。

## 8. Git 提交与可复现实验

未提交，创建记录时的 Git 基线为 b145c9c5614e80d8bd81c9d4f5dcddc91559b67b。

从 README 打开手册，逐一检查目录和各专项指南的相对路径与标题。真实窗口复验可在独立测试项目中按前两节分别发送一次普通聊天和一次只读派单。前者应收到 `BRIDGE-01` 且没有新工单，后者应只新增一个 `job_id` 且返回 `SMOKE.md` 的实际首行。此处为复验步骤。
