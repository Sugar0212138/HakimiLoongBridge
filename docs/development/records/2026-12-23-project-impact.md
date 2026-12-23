# B03 从修改点查调用路径、决策和复验范围

## 1. 修改动机

让用户在改动 CPU 参考实现、GPU 内核、调用协议或配置键前知道要查哪些使用方，哪些路径尚未确认。

## 2. 原有问题

项目搜索逐次返回文字片段，不能串起调用路径和关联的验收证据。缓存若只按符号名复用会跨项目混淆。

## 3. 根因定位

两项新增测试最初被策略拒绝，未识别 codeIndex。固定 9 个临时文件，分别测试启动函数、动态表、配置、测试文件、接口和 ADR。对同一样例逐次修改、重命名和删除，与强制重建对照。

## 4. 方案与取舍

复用授权目录遍历和版本校验，仅重新解析变化文件。反向引用按当前集合重建，避免删除后残留。每条边区分文本位置、静态匹配、推测和文档提及。 见 [ADR](../../adr/2026-12-23-project-impact.md)。

## 5. 核心模块

`project-reader.mjs` 提供现有授权遍历和读取。`project-symbols.mjs` 提取定义、引用和调用路径。`project-impact.mjs` 负责增量索引、可选 Git 和历史回执关联。`harness-profile.mjs`、`harness-tools.mjs`、`harness-admin.mjs` 和 `harness.ts` 接入本机及网页主动查询。见[使用说明](../../agent-harness.md)。

## 6. 验证与实际结果

Windows，Node 24，3 项定向通过。回环 MCP 返回 traceGpu → launch → render → testRender，查到 CPU、配置、模块引用、推测路径、决策与证据。改名和删除没有遗留旧定义，撤权和两个同名注册样例隔离。临时 Git 索引对比暂存与工作内容，未创建提交。一次隔离测量如下，RSS 为进程观测值，受其他活动和垃圾回收影响。

| 条件 | 重新解析 | 更新 ms | 查询 ms | 磁盘字节 | RSS 字节 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 冷建 | 9 | 40.20 | 7.12 | 3746 | 105746432 |
| 未变 | 0 | 15.25 | 4.79 | 3746 | 117022720 |
| 改一文件 | 1 | 16.25 | 6.20 | 3742 | 131825664 |

`npm.cmd run build:ui` 成功，沿用 B02 测试进程的 5 个逻辑处理器，`npm.cmd test` 364/364，无跳过。 `npm.cmd run records:check -- --since <本批基线>` 和 `--base HEAD` 均通过。开发记录 54 篇，ADR 16 篇，问题 0 项。`git diff --check` 通过。

## 7. 限制与风险

仅做词法分析和静态关联，不能证明 GPU 实际执行。Git 字节比较可能包含换行差异。未测大型生产工程，未用真实桌面窗口。把 codeIndex 设为 null 后继续原项目查阅与工单。旧索引保留在本机，不再通过查询提供。

## 8. Git 提交与可复现实验

Git 基线 `b145c9c5614e80d8bd81c9d4f5dcddc91559b67b`，本轮未提交。构建 UI 后运行 `node --test --test-name-pattern="incremental project impact|separate registrations|desktop impact" tests/backend/harness.test.mjs`。用 traceGpu 查询，每项结果与重建对照。
