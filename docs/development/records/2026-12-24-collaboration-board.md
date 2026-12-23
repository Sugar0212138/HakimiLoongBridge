# 多人共用任务卡、分工、署名意见与验收看板

## 1. 修改动机

个人可以用一块看板整理任务，团队加入后能直接看到每个人的理解、建议和已经做出的决定。多人共同做一张卡时，要知道谁汇总交付、谁负责其中哪部分。

## 2. 原有问题

原有项目接力卡保存一份目标、决定和下一步。会话级黑板无法把多个成员在不同设备上的意见按同一任务汇总。原有 Agent 团队调度主要分派本机角色。

## 3. 根因定位

检查 `project-relay.ts`、`board-store.mjs` 和 `team.mjs`。项目、会话和本地执行角色都无法标识用户在同一看板上的成员身份。原型把讨论放在详情里，实际在宽屏截图中看板首页只能见到计数，不能直接看同伴观点。早期一张卡只允许一名认领者准备工单，限制了同卡开发。

## 4. 方案与取舍

保留一位任务负责人汇总结果，允许多位参与者公开分工，各自生成本机草稿。把共同目标与本机项目区分开，按状态分列，首页补充最近讨论、各人理解、待回应与决定。详情支持回复、依据和处理结果。发布回执不明时保留原请求标识，手动重试可核对原结果。参见[架构决策](../../adr/2026-12-24-collaboration-hub.md)。

## 5. 核心模块

`src/backend/collaboration-room.mjs` 校验状态、任务版本、认领、共同分工和处理权限。`src/ui/board-view.ts`、`collaboration.ts`、`collaboration-task.ts`、`collaboration.css` 分别负责视图组件、项目及看板导航、讨论与交付、宽窄屏样式。`app.ts`、`studio.ts` 和 `index.html` 提供独立入口，`scripts/build-ui.mjs` 合并样式。[README](../../../README.md#快速开始)、[内置手册](../../user-manual.md)、[路线图](../../bridge-roadmap.md)和[使用指南](../../bridge-collaboration.md)说明原有调度和真人协作如何并用。仓库首页补上首次启动、四种使用场景、分工示例、私有数据目录与[示例截图](../../images/collaboration-board.png)，区分新成员邀请与本人设备配对。安装说明将构建产物标为本机生成的文件，移除指向未入库文件的链接。

## 6. 验证与实际结果

Windows 隔离目录实测并发认领仅一人成功，第二位成员能以参与者身份加入、退出、重加入。撤权清理未完成分工，历史意见保留。测试覆盖普通成员无法代替负责人验收、无效引用、重复采纳、退回和重新打开。`npm.cmd run build:ui` 成功。无界面 Chrome 初次未启用页面事件，预载脚本未被注入。补充启用后又遇到页面根元素尚未就绪，改成等待页面加载完成。`node --test tests/contract/collaboration.test.mjs` 3 项通过。两个隔离浏览器配置加载真实构建产物，以测试桥接函数接临时项目的真实后端，模拟 Agent。覆盖 Studio 1100 与 Classic 420 像素宽度、两个 800 像素窗口通过回环服务邀请、发布、刷新、保留输入、采纳建议和撤权。丢弃一次发布回执，重试只保存一条意见，切换看板恢复尚未发布的新任务。另对临时项目检查了首页、详情、成员和加入页面的浏览器截图。`node --test tests/contract/help.test.mjs` 3 项通过。

Windows 本地复核。先后用 `npm.cmd run build:ui` 和 `npm.cmd test` 验证界面与手册，初次全仓通过 403 项。加入丢失入组回执的独立用例后，全仓 404 项通过，0 失败、0 跳过。全仓测试进程使用前五个逻辑处理器，未修改计时阈值。截图复核发现动态列表中「验收通过」会换行，再次调整标签宽度和新建页的导航对齐。重建后以同一组虚构的双成员数据检查 1100 和 420 像素视口，确认宽屏标签完整、窄屏任务区保持两列。样式调整后再次执行 `npm.cmd run build:ui`、`npm.cmd test`，最终 404 项通过，0 失败、0 跳过。独立回归场景保存在 `tests/contract/collaboration.test.mjs` 与 `tests/fixtures/board-browser.mjs`。

本次提交前在 `6dd4d35` 基线上复核。Windows、Node.js 24.14.1，`npm.cmd run build:ui` 与 `npm.cmd run --silent collaboration -- --help` 均成功。运行 `node --test tests/backend/collaboration*.test.mjs tests/contract/collaboration.test.mjs tests/contract/help.test.mjs`，20 项全部通过。沿用前五个逻辑处理器执行 `npm.cmd test`，404 项通过，0 失败、0 跳过。README 使用上述虚构双成员场景的 Studio 截图，人工检查画面并与原测试输出核对文件摘要，尺寸为 1100 × 780。核对首页的相对链接、章节锚点与截图路径，未启动真实用户会话或调用外部模型。

## 7. 限制与风险

界面每 5 秒检查一次版本，正在编辑时提示刷新。草稿只在本次弹窗内保留。当前窗口保留最近 32 个未确认的写入标识，托管端保留最近 1024 条写入回执。长时间中断应先查记录。分享内容来自成员，来源标签由本人填写。不会同步代码、自动合并或验证成员声称的测试结果。未启动真实 Electron 用户窗口。可关闭看板，原有会话与工单保留。

## 8. Git 提交与可复现实验

Git 基线 `c394814123d8a3500e0fed49e119812492ff9b01`，初稿完成时看板实现尚未提交。开发期间 HEAD 前进到 `6dd4d35d495bc8782a92eab25d11b6fdaefb47cf`，该提交只补记原有的 Goal 设计验证，未包含看板。看板实现与本记录一同提交，可用 `git log -1 --diff-filter=A --format=%H -- docs/development/records/2026-12-24-collaboration-board.md` 定位。

构建后执行 `node --test tests/backend/collaboration-room.test.mjs tests/backend/collaboration.test.mjs tests/contract/collaboration.test.mjs`。浏览器验证需要带原生 WebSocket 的 Node 和 Chrome，可用 `BRIDGE_TEST_CHROME` 指定。分别用主机和同事身份发布理解，再由负责人采纳建议，核对决定关联原文且不能重复处理。
