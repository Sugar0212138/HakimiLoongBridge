# 跨会话上下文与科研验证的分阶段计划

## 1. 修改动机

为同一项目的并行开发与论文写作设计任务接手流程。希望临时要求能到期、长期偏好可复用，换主控后仍能核对原实验和当前执行。

## 2. 原有问题

[Agent 能力路线图](../../agent-harness-roadmap.md)已经列出项目记忆与实验。下一轮还需明确同项目内的工作归属、偏好有效期、外发控制和科学计算的验收顺序。现有跨项目隔离测试无法单独证明这些能力已经具备。

## 3. 根因定位

核对 `project-memory.mjs` 的数据库、`recordFailure` 与 `searchMemory`，确认已有持久化和授权筛选，自动记录失败摘要也依赖 `shareMemory`。核对 `project-relay.mjs` 与 `board-store.mjs`，分别按项目登记与会话保存。各对象当前使用的标识不足以直接表示一项工作横跨多个会话时的关系。未对真实会话做故障复现。

## 4. 方案与取舍

比较整段历史同步、现有接力卡、按任务组装以及增量补读。优先验证范围和交付正确性，再测可选条目重复率。首版沿用[项目记忆](2026-12-15-memory-experiments.md)和[网页授权](2026-12-15-project-tools.md)的已有边界。按条件复用失败经验可先于增量同步。此文是实施提案，未采纳新的存储或授权架构。

## 5. 核心模块

新增[跨会话上下文与科研验证计划](../../context-roadmap.md)，在原路线图第 6 节和开发索引增加入口。计划中列出的源码模块均为后续工单范围。本轮没有更改运行代码、数据或授权。

## 6. 验证与实际结果

Windows PowerShell、Node v24.14.1。用第 8 节命令执行现有测试，6 项全部通过。覆盖主控切换、接手查原任务、项目重新登记、记忆检索和实验比较。测试使用隔离环境，Node 提示 SQLite 仍为实验性功能。结果只说明现有能力的基线，不代表新工单完成。

首次运行 `node --test tests/contract/development-records.test.mjs` 时 4 项通过、1 项失败。直接链接两份历史 ADR 会建立新的决策关联，缺少相应反向链接。改为在本记录中引用已有开发记录，保留计划正文中的参考资料和历史 ADR 原文。另检查计划与记录的 19 个相对链接、C0–C6 七项工单编号及算例，计算结果约为 0.086 dB。

修正后记录测试 5 项全部通过。按本轮初始基线和 HEAD 检查，均为 33 篇记录、9 篇 ADR、0 项问题。`git diff --check` 通过。

## 7. 限制与风险

未测真实账号、SSD、内存占用、模型开销与 GPU 实验。预算和节省目标均待对照。停止注入不能清除模型原生历史。跨项目偏好和新授权默认值仍需在实施时审查。

## 8. Git 提交与可复现实验

未提交，Git 基线为 b145c9c5614e80d8bd81c9d4f5dcddc91559b67b。基线之外已有未提交实现与测试，复验需要同一工作区内容。

```powershell
node --test --test-name-pattern="confirmed project memory|experiment comparison requires|project grants exclude|web project takeover|round-trip activeController|handoff with project notes" tests/backend/harness.test.mjs tests/backend/gemini-web.test.mjs tests/backend/active-controller-switch.test.mjs
```

后续按计划第 1 节复跑两项工作的交接，第 6 节核对科学计算判据，第 7 节记录每组全部输入和补读开销。
