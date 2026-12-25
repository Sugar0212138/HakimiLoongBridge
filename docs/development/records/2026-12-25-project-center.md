# N03a 本机项目中心、跨会话待办与原任务导航

## 1. 修改动机

打开桌面端就能知道有哪些项目、最近任务是否完成、哪些事项需要本人处理。用户可直接打开原工单、任务或某次执行回执，并回到原稿。

## 2. 原有问题

只按当前会话读取会漏掉其他会话与未开始项目。按作业条数计数会重复统计返工。只按项目名匹配会把历史记录挂到重新登记的另一个目录。

## 3. 根因定位

对照 `app-service.mjs` 的快照筛选、任务的登记代次与来源、工单当前执行编号、服务作业和本地作业状态。已有任务上下文在各登记的目录下，项目名列表无法证明执行归属。托盘通知与冷启动走不同路径。

## 4. 方案与取舍

按[项目中心决策](../../adr/2026-12-25-project-center.md)增加独立桌面摘要，按来源编号、登记代次和显式关联整理。未关联项目的历史作业单列。任务决策晚于完成时间时视为重新打开。原工作台保留在页面中，打开首页时暂停没有在途工作需要的完整快照轮询。查询失败仍能进入工作台。

## 5. 核心模块

`src/backend/project-center.mjs` 和 `src/desktop/{backend-worker.mjs,main.mjs,preload.cjs}` 提供受限桌面接口。`src/ui/project-center.ts`、`project-center.css`、`app.ts`、`index.html`、`studio.ts`、`task-context.ts` 和 `project-relay.ts` 提供两种外观共用的搜索、待办、工作区与返回入口。`scripts/build-ui.mjs` 合并样式及[手册](../../user-manual.md#项目中心)。

## 6. 验证与实际结果

最初 4 项后端测试通过。隔离 Chromium 在 440 和 1100 像素宽度通过入口、筛选、回执、工单跳转、原稿、折叠、恢复、设置和读取失败测试。冷启动无队列时快照调用为零。追加临时 Git 仓库核对后，专项首次 27/28。帮助中心要求清空搜索后仍默认显示「开始聊天」，恢复原章节顺序后 28/28 通过。没有改动原帮助测试。见[资源对照](2026-12-25-project-center-perf.md)和[批次验收](../../bridge-project-center-roadmap.md)。

本批 Windows 全量 `npm.cmd test` 共 522 项，519 通过，3 项 Unix 平台用例跳过，0 失败。`npm.cmd run build:ui` 与两项开发记录检查通过。后续增量另行记录。

## 7. 限制与风险

旧记录归属不明时需在原工作台核对。未打开某项目时不检查仓库、分支或本机目录可达性。不会给无时间依据的任务补填完成时间。浏览器使用临时用户目录、模拟 Electron 桥接和实际本地工作进程接口，尚未使用日常桌面快捷方式和真实账户。

## 8. Git 提交与可复现实验

基线 `9d1c95768e162bf06d66224c85cb76bafc3b0a1f`，本轮未提交。先运行 `npm.cmd run build:ui`，再执行下列命令。测试借助 `tests/fixtures/board-browser.mjs`，额外能力仅在测试显式选用时注入。

```powershell
node --test --test-concurrency=3 tests/backend/project-center.test.mjs tests/contract/project-center.test.mjs tests/contract/requirement-exploration.test.mjs tests/contract/studio-first-snapshot.test.mjs tests/contract/runtime-resources.test.mjs tests/contract/help.test.mjs
```
