# 用只读建议拟定可验收的 Goal 草稿

## 1. 修改动机

使用者已有持续执行的 Goal 模式，难点在开始之前。面对几个选题、论文缺口或工程问题，需要先决定哪一个值得投入，以及什么证据能让这一轮结束。希望从一句方向得到一条可修改的草稿，证据足够、所需输入尚缺或一次提问即可解决时可以暂缓。

## 2. 原有问题

Studio 和 Classic 已能切换 Goal 或直接发送 `/goal`。一旦用主输入区讨论设目标，内容会进入主对话，已有目标也可能被带入。工作流中没有专门帮助比较候选问题、约定反面结果的模板。另一个问题是长单行目标会把首段重复带入 Codex 请求。

## 3. 根因定位

检查两套前端的发送函数、工作流库及 `app_btw_ask` 路由。主输入区解析 `/goal` 时可能更新会话目标。已有临时支线允许在不写主线程的情况下发问，适合承载一次建议。原来的两份前端解析器只截取前 220 个字符作为目标，再由 `wrapPromptWithGoal` 将不相等的完整正文作为补充说明附加。将超过 220 个字符的单行草稿沿此路径送入原生解析器，就能看到重复的开头，占用原生 4000 字符限额。

## 4. 方案与取舍

借鉴 ARIS 的[关键反驳](https://github.com/wanshuiyin/Auto-claude-code-research-in-sleep/blob/main/skills/kill-argument/SKILL.md)、[实验计划](https://github.com/wanshuiyin/Auto-claude-code-research-in-sleep/blob/main/skills/experiment-plan/SKILL.md)和[从结果约束结论](https://github.com/wanshuiyin/Auto-claude-code-research-in-sleep/blob/main/skills/result-to-claim/SKILL.md)三种做法，按 Bridge 自己的授权、项目和会话约定编写问题。整套导入会增加不相关的流程和运行依赖。单独提供模板需要手工搬运当前草稿。采用两个互补入口，快速起草复用只读临时支线，需要逐项核对时由工作流库提供三个阶段。无新增服务、外部依赖或权限。

## 5. 核心模块

- `src/shared/goal-design.mjs` 组织五个侧重点及资源边界，校验答复末尾的单条命令，拒绝控制命令、状态标记和过长草稿。
- `src/ui/goal-planner.ts` 与 `app.ts`、`studio.ts`、`styles.css` 提供「拟目标」。默认不带原线程，预览或复制问题无需模型。只读请求完成后可编辑、复制或填回原输入框。会话、目录或原文变化时保留原文。
- `src/ui/goal-store.ts` 统一两套命令解析，单行保留至原生限额，多行沿用原有首行摘要策略。
- `skills/goal-design/SKILL.md`、`src/backend/harness-skills.mjs`、`src/backend/workflow-library.mjs` 提供按意图推荐的指导和可搜索的「科研目标设计」，遵守项目开关、阶段选择和既有预览授权。
- `docs/user-manual.md` 与 `docs/workflows.md` 补充操作和示例。

## 6. 验证与实际结果

- Windows 隔离副本使用原项目依赖构建 UI。最初临时路径限制了构建工具访问，且副本缺少部分运行依赖。移至可读写的项目临时目录并补齐现有依赖后，`npm.cmd run build:ui` 成功。补齐临时校验环境的 PyYAML 后，Skill 校验器返回有效。
- `node --test tests/backend/task-workflows.test.mjs tests/backend/skill-index.test.mjs tests/contract/help.test.mjs tests/contract/studio-first-snapshot.test.mjs tests/contract/goal-planner.test.mjs tests/backend/task-context.test.mjs` 通过 39 项，含项目禁用、无派单、无隐式带入会话、过期草稿、重复点击、延迟答复及原生长目标解析。
- 隔离的无界面 Chrome 加载构建产物，模拟桌面接口和模型答复。最初缓存浏览器未能启动，改用已安装的 Chrome。Classic 工单选择器修正后，两种界面各自的主控新建、主控续聊、Codex 新建和 Codex 续聊共 8 个入口均通过。检查了 1220 与 420 像素宽度、仅发一次临时提问、填入后未发送及暂缓答复不填命令。
- 记录生成器已创建正文，但没有匹配索引的混合换行。保留原有换行，单独补上索引。
- 本机仓库用 Node.js 24.14.1 执行 `npm.cmd run build:ui`，产物与上述浏览器验证所用版本的 SHA-256 相同。取一条 248 字符的中文草稿，经过建议提取、填入命令、前端解析、Codex 包装与原生目标解析，正文逐字一致，没有发送。分别以本轮工作区基线和 HEAD 检查开发记录，均无问题。变更的空白检查通过。
- 两次默认并发的 `npm.cmd test` 分别通过 386/387。第一轮 `friction-store.test.mjs` 的同步超时计数为 2，预期 1。第二轮 `job-service.test.mjs` 的提交耗时为 459 ms，预期小于 350 ms。两例各自单独复测都通过。保持原断言和实现，执行 `node --test --test-concurrency=3 tests/backend/*.test.mjs tests/contract/*.test.mjs`，387 项全部通过，无跳过。仅凭这些结果无法确定计时差异的根因。
- 提交后核对了 15 个文件的内容及 `git diff --check c394814^ c394814`。并行开发加入其他测试文件后，在原仓库再次运行默认并发的 `npm.cmd test`，391 项通过，0 失败、0 跳过。新增的其他测试不属于本功能。

## 7. 限制与风险

测试没有调用真实模型、启动用户工单或重启用户窗口。实际模型是否引用了正确版本、判断能否改变决定，仍须由使用者核查。点击只读拟定会消耗模型额度，关闭窗口不会取消已发请求。勾选引用原线程后，Codex 尝试只读分支，主控仅附标题和最近提问摘要。临时支线不可用时可复制规划问题。可关闭窗口保留原稿，或在项目中停用该 Skill。原有手动 Goal 入口继续可用。

## 8. Git 提交与可复现实验

创建记录时的 Git 基线为 b145c9c5614e80d8bd81c9d4f5dcddc91559b67b。并行工作先提交了前序改动，再由提交 c394814123d8a3500e0fed49e119812492ff9b01 收录本功能的 15 个文件，父提交为 2b334c426a618a037dca3e28b6e39d138e188ac6。使用 `git diff c394814^ c394814` 可单独核对本次实现。本文的全量复测结果在该提交之后补记。

在隔离演示项目输入「判断算法选择是否值得做」，点「拟目标」，选择「增强贡献」，限定仅用已有数据。展开预览，应展示资源限制且没有模型请求。模拟支线返回依据和一行 `/goal`，采用后应只改变原输入框，目标状态与工单数量不变。将答复换成暂缓理由，或在拟定后变更目录，均应保留原输入。再到工作流库检索 `ARIS`，应能看到三个阶段及对应的可选指导。
