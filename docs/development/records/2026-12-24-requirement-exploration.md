# 从模糊想法比较小样、确认和恢复目标

## 1. 修改动机

写论文或设计实验时，用户可能只知道现状令人不满意。希望先看小样、纠正方向，反悔时能退回编辑，确认后再进入工作流。

## 2. 原有问题

任务编辑要求先有目标。工作流库需要选择类别、阶段和问题。常规拟目标会围绕当前上下文讨论，不能单独比较两种改法、分离用户确认与模型猜测，也没有保存前撤销替换、保存后找回上一版的入口。

## 3. 根因定位

检查 `task-context.ts`、`task-workflows.ts` 和临时提问链。目标直接写入任务，单靠模型提示无法保证猜测不混入。带原线程的普通支线会尝试 fork，和只用显式材料的需求不符。通过模拟协议断言新路径不触发 fork。

## 4. 方案与取舍

比较主会话追问、落盘保存探索历史、临时窗口三种方案。采用[需求探索决策](../../adr/2026-12-24-requirement-exploration.md)。用户明确点生成才触发一次 Codex 提问，只带当前材料和有限上一轮摘要。确认区可编辑，原目标需主动引用。只在用户选择时保留一版旧目标，付出的代价是关闭后无完整探索历史。

## 5. 核心模块

- `src/shared/requirement-exploration.mjs` 校验输入、小样格式和建议长度，忽略模型自行填写的确认或命令。
- `src/ui/requirement-exploration.ts`、`src/ui/task-context.ts`、`src/ui/task-workflows.ts` 和 `src/ui/styles.css` 负责显式载入、预览、比较、撤销、恢复与可选工作流查找。
- `src/backend/requirement-exploration.mjs`、`app-service.mjs`、`engine-manager.mjs`、`engine-appserver.mjs` 复用桌面临时提问，校验项目、图片，把调用切到临时目录及全新只读线程。
- `src/backend/task-context.mjs` 处理保留上一版目标与版本复核。使用说明见[手册](../../user-manual.md)，后续交付见[工单记录](2026-12-24-task-order-draft.md)。

## 6. 验证与实际结果

使用临时项目、模拟 Codex 协议和编译后的界面模块测试。隔离无头 Chrome 尝试在 1200 和 420 像素宽度启动，初次图形进程失败，改用进程内图形处理及单进程仍超时。未使用真实浏览器配置。改用模拟 DOM 验证确认区、组合排除、撤销与重来、格式错误、关闭后迟到的回复及编辑框恢复。

后续用 [Chrome 进程内测试配置](2026-12-24-isolated-browser-tests.md)加载真实控件，1200 和 420 像素下均通过。验证模拟 PNG 文件选择、调用次数、采纳与撤销、编辑目标后撤回工单仍保留文字，探索窗口横向未溢出。浏览器加载编译后的任务模块和样式，使用模拟后端。

最终 `npm.cmd run build:ui` 成功，按上述配置执行 `npm.cmd test`，415/415，无跳过。两种 `records:check` 和 `git diff --check` 均通过。

## 7. 限制与风险

未实测 Electron 桌面布局、系统剪贴板、真实模型识图与回复格式。临时线程和只读配置不能替代审查敏感材料，模型服务可能保留输入。关闭不会撤回已发出的请求。仅支持 UTF-8 文本和单张 PNG、JPEG。旧目标仅用于本机恢复，不回滚约束、文件或已经发送的消息。

## 8. Git 提交与可复现实验

初稿完成时未提交，Git 基线为 `1bac5f9a6525e7ca3e04003d3110f2efd6369a4b`。实现与本记录一同提交，可用 `git log -1 --diff-filter=A --format=%H -- docs/development/records/2026-12-24-requirement-exploration.md` 定位。

运行 `node --test tests/backend/requirement-exploration.test.mjs tests/contract/requirement-exploration.test.mjs tests/backend/engine-drivers.test.mjs`。对两份同主题小样先保留 A、B 再排除 A，撤销后检查恢复两项。重新探索并采用 B，撤销目标替换，确认没有创建执行。模拟保存后恢复，检查旧预览票失效且上一版不出现在新预览。
