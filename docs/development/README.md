# 开发记录与架构决策

这里按功能或修复保存开发证据。架构决策单独归档并双向关联。仓库根目录的 [AGENTS.md](../../AGENTS.md) 约定由维护本仓库的 Codex 在交付时同步更新。工作区里的运行任务、用户对话和凭证不要入库。

## 日常流程

1. 开始前检查已有改动和相关决策，用 `begin` 记下本轮基线。实施时记下能复现问题的最小输入、基线环境、原始失败信息和对照条件。
2. 重要改动用[八项模板](templates/change.md)建一份变更记录，必要时更新同一轮已有记录。相邻小型样式调整可合并。重大架构决策使用 [ADR 模板](templates/adr.md)，写清约束、候选方案、决定、后果、验证和回退。两个文件互相链接，并在下方索引登记。
3. 完成验证后如实记录通过、失败、未执行和理由。给出测试命令、数据版本、预期结果和判读方法。性能实验注明环境、样本数和未测指标。推断、已有报告和这次直接观察的结果分开写。没有依据时写“无法确认”。脱敏后仍需保留的小型实验采样可以放在 `docs/development/evidence/`，在第六节用相对链接引用。校验器会检查引用的实验 JSON 是否可解析。
4. 未提交时写明 `git rev-parse HEAD` 得到的基线和“未提交”。若获准提交，将代码和记录放在同一提交。用 `git log --diff-filter=A --format=%H -- <记录路径>` 查找引入该记录的提交，用 `git log --follow -- <记录路径>` 追踪后续修改。拆分提交时应填真实实现哈希。
5. 交付前检查记录，之后运行关联测试。校验器检查章节、占位符、提交状态和链接。`--since` 核对本轮内容是否有同步变化，`--base` 检查自指定版本以来含未跟踪文件的差异，`--staged` 只核对 Git 暂存区。它们可发现代码变更整批缺少记录的情况。事实准确性与一批中各项是否遗漏仍需逐项复核。

```powershell
# 修改前在当前 PowerShell 中保存基线
$before = npm.cmd run --silent records -- begin

# 修改过程中按需建档
npm.cmd run records -- new job-recovery "修复任务恢复时重复发送"
npm.cmd run records -- adr job-recovery "按任务与轮次确认交付"
npm.cmd run records -- trace codex-protocol
npm.cmd run records:check
npm.cmd run records:check -- --since $before
npm.cmd run records:check -- --base HEAD
npm.cmd run records:check -- --staged
```

`new` 和 `adr` 使用上海日期和小写英文短名创建文件，自动登记到索引，`new` 还会预填创建时的 Git 基线。已有同名文件会保留。填写模板、补齐关联链接后再校验。

`begin` 只输出两组内容摘要。它读取 Git 列出的实现、测试、配置和变更记录，包括未跟踪且未忽略的文件。不会保存源码副本或改动暂存区。跨终端使用时将输出的整行值交给 `--since`。若任务开始时还没有这个命令，保留已有差异和修改清单，按实际范围复核。已有未提交记录和单独变更索引都不能通过本轮同步检查。并行编辑、删除记录或只修改了不相关的记录可能影响判断，仍需按实际改动核对八项内容。

用 `trace` 查看某篇记录的首次可见提交、最近提交、未提交状态、第八节原文及其引用的版本。短名重名时用完整日期文件名。浅克隆的首次可见提交可能并非实际起点，文中列出的基线也不等同于实现版本。仓库的常规 `npm.cmd test` 包含记录结构测试。此流程不改 Git 配置，不会自动提交。

## 历史回溯与证据等级

截至 2026-12-15，当前基线为 `b145c9c`。可见主线有 13 个提交。工程记录按重要能力合并。`ebe7857`、`9f6432c` 和 `b145c9c` 对应使用说明、路径清理与标题调整，未单列功能。文件名日期取自提交、已有说明或本次回溯日，无法确认的时间见各条说明。

- **提交事实**可通过 `git show --stat <版本>` 及对应测试核对。仓库无法证明当时所有实验结果。
- **历史文档**保留原条件，引用时提供出处。未提交的代码不能追认成当前 HEAD 的实现。
- **本次复跑**使用 Windows、Node v24.14.1、npm 11.11.0 与当前安装的依赖。`npm.cmd run records:replay` 通过 `git archive` 将固定的已审阅版本导出到独立临时目录，逐个构建并运行指定测试，结束后清理。需要本地 Git 历史、tar 和已安装依赖。`npm.cmd run records:replay -- --full` 对各版执行当版全部后端与契约测试。可在命令末尾指定短提交号，例如 `npm.cmd run records:replay -- --full c9a09d9`。脚本不切换工作树，不安装插件。
- 初次试跑时临时目录能够访问外层 Git 仓库，旧工单和工作树用例受影响。脚本已设置临时进程的 Git 查找上界，并预检隔离状态。一次默认并发回放出现 98/99，具体用例无法从保留的尾部日志确认。现已保留失败用例片段。固定并发 3 时通过，对 `d5f6498` 使用默认并发复测也全部通过。

最早的 `e7eeb42` 没有测试文件。本次检查了共享 Schema 的语法。另用 `git diff-tree --no-commit-id --name-only -r <版本>` 核实上面三个文档提交均只改了 README。下表列出其余 9 个版本的复跑结果。两种模式均构建成功，无跳过项。

| 固定版本 | 默认回放范围 | 默认通过数 | 当版全套通过数 |
| --- | --- | ---: | ---: |
| `0a9de20` | 契约、黑板、引擎管理 | 13/13 | 37/37 |
| `f81f550` | 安装目录调整后的契约 | 3/3 | 37/37 |
| `3863216` | 契约、Codex MCP 入口 | 7/7 | 37/37 |
| `b79386e` | 构建契约 | 3/3 | 37/37 |
| `c9a09d9` | 工单 | 3/3 | 40/40 |
| `2ac8959` | 终端启动器 | 11/11 | 51/51 |
| `60f029d` | 派发与执行异常 | 3/3 | 54/54 |
| `770a6c3` | v0.3.0 契约 | 4/4 | 55/55 |
| `d5f6498` | 当版后端与契约全套 | 99/99 | 99/99 |

跨版本用例重复，表中数字不能相加作为覆盖率。

## 功能与修复

- 2026-12-25　[四层定位与可选能力迁移计划](records/2026-12-25-plugin-plan.md) · [插件化路线图 P01–P08](../bridge-plugin-roadmap.md)
- 2026-12-25　[P01 模块依赖和迁移前资源基线](records/2026-12-25-plugin-baseline.md) · [模块清单](plugin-inventory.md)
- 2026-12-25　[P02 扩展目录、权限和生命周期](records/2026-12-25-plugin-runtime.md)
- 2026-12-25　[P03 反馈箱试点和两套桌面界面的扩展管理](records/2026-12-25-plugin-feedback.md)
- 2026-12-25　[P04 PDF、证据包和个人档案材料](records/2026-12-25-plugin-specialists.md)
- 2026-12-25　[P05 节点推荐与两端观测](records/2026-12-25-plugin-queries.md)
- 2026-12-25　[P05 主控、执行器与在途保护](records/2026-12-25-plugin-adapters.md)
- 2026-12-25　[P06 本轮能力、Skill 与阶段切换](records/2026-12-25-plugin-routing.md)
- 2026-12-25　[P07 官方离线规则包与组合配置](records/2026-12-25-official-packs.md)
- 2026-12-26　[P08 声明式清单与第三方代码准入](records/2026-12-26-content-sdk.md)
- 2026-12-26　[停用前置检查、原草稿保护与 P01–P08 全量复测](records/2026-12-26-plugin-dispatch.md)

- 2026-12-25　[个人能力档案与四类申请材料的方案](records/2026-12-25-personal-capability-profile.md) · [执行计划和验收清单](../personal-capability-profile-roadmap.md)
- 2026-12-25　[个人能力档案、日常线索和来源复核](records/2026-12-25-profile-ledger.md)
- 2026-12-25　[跨项目提炼与四种材料的审查和导出](records/2026-12-25-profile-materials.md)
- 2026-12-25　[档案资源对照与工作空间授权模块拆分](records/2026-12-25-profile-resources.md)
- 2026-12-25　[项目中心与多设备协作的执行顺序](records/2026-12-25-project-center-plan.md) · [N01–N07 提案](../bridge-project-center-roadmap.md)
- 2026-12-25　[N03a 本机项目中心、跨会话待办和工作区](records/2026-12-25-project-center.md)
- 2026-12-25　[N03a 首页摘要缓存和关闭后的资源对照](records/2026-12-25-project-center-perf.md)
- 2026-12-25　[N01 本机设备、远程连接和目录撤权](records/2026-12-25-center-devices.md)
- 2026-12-25　[N02、N03b 多位置项目、远程独有任务和汇总](records/2026-12-25-center-locations.md)
- 2026-12-25　[N04 资源、按需日志和故障提醒](records/2026-12-25-center-observation.md)
- 2026-12-25　[N05 交接草稿与原作业接管](records/2026-12-25-center-control.md)
- 2026-12-25　[N06 协调服务和团队项目](records/2026-12-25-center-team.md)
- 2026-12-25　[N07 跨节点选择、预算和原回执](records/2026-12-25-objective-placement.md)
- 2026-12-25　[项目中心空闲轮询内存与缓存失效](records/2026-12-25-center-memory.md)
- 2026-12-25　[个人写作偏好、旁支讨论与一次验收建议](records/2026-12-25-writing-memory.md) · [两套学习体系的实施计划](../bridge-learning-plan.md)
- 2026-12-25　[桌面产品反馈箱与自主分享](records/2026-12-25-product-feedback.md)
- 2026-12-25　[维护者离线汇总反馈并核对共性问题](records/2026-12-25-feedback-summary.md)
- 2026-12-25　[从真实用户协作反馈逐项验收多机能力](records/2026-12-25-workspace-feedback.md)
- 2026-12-25　[记忆生命周期产品评审与离线原型](records/2026-12-25-memory-lifecycle.md) · [第四稿](../memory-lifecycle.md) · [交付条件](../memory-lifecycle-delivery.md)
- 2026-12-25　[W07、M06 两名模拟成员与三份设备登记接管同一 Linux 作业](records/2026-12-25-workspace-team.md)
- 2026-12-25　[W06 私有草稿预演核对本机差异、文件变更和设备撤销](records/2026-12-25-private-trial.md)
- 2026-12-25　[C6、M02 按页读取复用本次已核对的 PDF 索引](records/2026-12-25-pdf-index-read.md)
- 2026-12-25　[M06 六小时加速演练覆盖启动、完成回执丢失和日志续读](records/2026-12-25-workspace-clock.md)
- 2026-12-25　[W05、M04 按原派单键核对作业并恢复日志阅读位置](records/2026-12-25-workspace-watch.md)
- 2026-12-25　[W05、M04 在日志超限后单独核对模型用量](records/2026-12-25-node-usage-tail.md)
- 2026-12-25　[W05 交付预览与发布时向原节点复核检查结果](records/2026-12-25-board-node-receipt.md)
- 2026-12-25　[M03 离线时只保留已核对的执行位置](records/2026-12-25-node-last-known.md)
- 2026-12-25　[W02 按任务基线检查完整试合并结果](records/2026-12-25-board-trial.md)
- 2026-12-25　[W02、W03 接收端核对交付历史并保留接手草稿](records/2026-12-25-board-receipt.md)
- 2026-12-25　[W04 本机核对并关闭中断的工作区创建登记](records/2026-12-25-workspace-creation.md)
- 2026-12-25　[M01 跨项目文件版本核对按块读取](records/2026-12-25-manifest-memory.md)
- 2026-12-25　[M02 摘录批准前核对文件和 PDF 物理页版本](records/2026-12-25-objective-pdf-page.md)
- 2026-12-25　[在 Ubuntu 为 C6 补齐按需 PDF 阅读环境](records/2026-12-25-pdf-runtime.md)

- 2026-12-25　[C4 原会话按条目复用已确认记录](records/2026-12-25-context-delta.md)
- 2026-12-25　[C5 按原独立检查复核历史失败条件](records/2026-12-25-failure-recheck.md)
- 2026-12-25　[C6 分别复核功率上界、独立实验和文献依据](records/2026-12-25-ray-review.md)
- 2026-12-25　[S1 按工作流阶段显式调整 Skill 推荐](records/2026-12-25-stage-feedback.md)
- 2026-12-25　[限制回执查询和文献复核的内存开销](records/2026-12-25-context-resources.md)
- 2026-12-25　[降低已有文献索引命中时的文件读取峰值](records/2026-12-25-paper-cache-memory.md)

- 2026-12-25　[M05 从简历和论文结论复核原证据](records/2026-12-25-objective-trace.md)
- 2026-12-25　[M06 两套工作流同输入复跑与读取采样](records/2026-12-25-objective-replay.md)

- 2026-12-25　[M04 派发断点与取消恢复](records/2026-12-25-objective-reservations.md)
- 2026-12-25　[M04 跨计划项目预算预留](records/2026-12-25-objective-budget.md)

- 2026-12-25　[M06 同机跨系统联测与联合验收](records/2026-12-25-workspace-acceptance.md)
- 2026-12-25　[M05 科研对照与论文采纳](records/2026-12-25-objective-paper.md)
- 2026-12-25　[M05 求职证据与个人归属](records/2026-12-25-objective-workflows.md)

- 2026-12-24　[M04 跨项目调度与恢复](records/2026-12-24-objective-plans.md)
- 2026-12-24　[M03 节点身份和执行能力](records/2026-12-24-objective-nodes.md)

- 2026-12-24　[M02 跨项目证据](records/2026-12-24-objective-evidence.md)
- 2026-12-24　[M01 目标与多个来源项目](records/2026-12-24-objectives.md)

- 2026-12-24　[W07 恢复、版本偏移与混合环境](records/2026-12-24-workspace-recovery.md)

- 2026-12-24　[W06 本人设备私有接续](records/2026-12-24-board-private.md)

- 2026-12-24　[W05 节点作业与设备接管](records/2026-12-24-workspace-jobs.md)
- 2026-12-24　[W04 私有工作区节点](records/2026-12-24-workspace-node.md)

- 2026-12-24　[W03 跨设备接手固定提交](records/2026-12-24-board-handoff.md)

- 2026-12-24　[W02 独立交付与试合并](records/2026-12-24-board-delivery.md)

- 2026-12-24　[W01 看板仓库与本机基线](records/2026-12-24-board-code.md)

- 2026-12-24　[跨项目、跨系统 Agent 协作计划（提案）](records/2026-12-24-multi-project-roadmap.md) · [两份计划的统一 Goal](../bridge-multi-project-roadmap.md#统一-goal) · [先做 W01–W07](../bridge-workspace-roadmap.md) → [接续 M01–M06](../bridge-multi-project-roadmap.md#后续进度与直接依赖)

- 2026-12-24　[Git 联动、服务器工作区与跨设备接续计划（提案）](records/2026-12-24-bridge-workspace-roadmap.md) · [七批计划与 Goal](../bridge-workspace-roadmap.md)

- 2026-12-24　[桌面双路 Codex 调度与任务恢复](records/2026-12-24-parallel-execution.md)

- 2026-12-24　[隔离副本、独立验收与人工采纳](records/2026-12-24-parallel-adoption.md)

- 2026-12-24　[从协作看板拟分工、追踪和比较结果](records/2026-12-24-parallel-board.md)

- 2026-12-24　[保留早到的会话标识与停止本机子进程组](records/2026-12-24-runner-lifecycle.md)

- 2026-12-26　[桌面 0.5.0 安装包与扩展资源](records/2026-12-26-desktop-050.md)
- 2026-12-24　[Apple Silicon 和 Linux 桌面安装包与发布核对](records/2026-12-24-desktop-packages.md)

- 2026-12-24　[macOS 和 Linux 的 Gemini 本机连接](records/2026-12-24-gemini-unix.md)

- 2026-12-24　[从模糊想法比较小样、确认和恢复目标](records/2026-12-24-requirement-exploration.md)

- 2026-12-24　[从任务上下文准备和撤回 Codex 工单](records/2026-12-24-task-order-draft.md)

- 2026-12-24　[为本机页面回归提供可选的 Chrome 进程内运行方式](records/2026-12-24-isolated-browser-tests.md)

- 2026-12-24　[每位成员用本机 Codex 或 AGY 起草意见和开发工单](records/2026-12-24-collaboration-agents.md)

- 2026-12-24　[从看板登记本地只读项目并保留已有授权](records/2026-12-24-collaboration-registration.md)

- 2026-12-24　[多人共用任务卡、分工、署名意见与验收看板](records/2026-12-24-collaboration-board.md) · [快速开始与看板示例](../../README.md#快速开始)

- 2026-12-24　[单台托管共享看板、一次性邀请与本人多设备配对](records/2026-12-24-collaboration-hub.md)

- 2026-12-24　[用只读建议拟定可验收的 Goal 草稿](records/2026-12-24-goal-design.md)

- 2026-12-24　[B09 将跨项目论文引用绑定到已核实的实验与接收任务](records/2026-12-24-workspace-sharing.md)

- 2026-12-24　[B09 在项目对话框统一查询任务、文献、知识和获准成果](records/2026-12-24-workspace-catalog.md)

- 2026-12-24　[B09 联合复核中补齐只建议模式和规划次数预测](records/2026-12-24-goal-advice.md)

- 2026-12-24　[B09 联合复核中修复长期目标暂停后仍启动验证](records/2026-12-24-goal-hold.md)

- 2026-12-24　[B09 追溯复核中修正按版本查验损坏的原始测量](records/2026-12-24-experiment-validity.md)

- 2026-12-24　[B08 用四档本机授权、回执和预算控制长期目标](records/2026-12-24-autonomy.md)

- 2026-12-24　[B07 从已验收工单提取反例并审核本机经验建议](records/2026-12-24-experience.md)

- 2026-12-23　[B07 按匹配试次比较模型或 Skill 版本](records/2026-12-23-variant-comparison.md)

- 2026-12-23　[B06 按任务依赖分配角色、隔离候选与资源](records/2026-12-23-team-scheduling.md)

- 2026-12-23　[B05 保存批准规格、修订影响、里程碑和归档计划](records/2026-12-23-spec-revisions.md)

- 2026-12-23　[B05 可选导入和原样导出 OpenSpec 变更制品](records/2026-12-23-openspec.md)

- 2026-12-23　[B04 在批准预算内先验证精度再保留可重复的候选](records/2026-12-23-bounded-experiments.md)

- 2026-12-23　[B04 按实验修订定位论文主张、公式、图与表](records/2026-12-23-experiment-citations.md)

- 2026-12-23　[B03 从修改点查调用路径、决策和复验范围](records/2026-12-23-project-impact.md)

- 2026-12-23　[B02 将规格和质量评审与执行、人工批准分开](records/2026-12-23-independent-review.md)

- 2026-12-23　[B02 按工程检查构建、测试、行为和变更规模](records/2026-12-23-engineering-checks.md)

- 2026-12-23　[B01 让工单逐条追溯实际入口与修复前后的检查证据](records/2026-12-23-requirement-evidence.md)

- 2026-12-23　[B01 在已打开的主控菜单复现一次模型列表更新丢失](records/2026-12-23-picker-entry.md)

- 2026-12-23　[Bridge 九批开发路线与 Goal 验收计划（提案）](records/2026-12-23-bridge-roadmap.md)
- 2026-12-23　[按交付物查找工作流并复用核对步骤](records/2026-12-23-workflow-catalog.md)
- 2026-12-23　[在任务上下文中选用和接续工作流](records/2026-12-23-task-workflows.md)
- 2026-12-23　[降低阶段问题的无关 Skill 召回](records/2026-12-23-workflow-skill-scope.md)

- 2026-12-23　[Gemini 网页模型菜单识别 Helium 和新增选项](records/2026-12-23-gemini-model-menu.md)
- 2026-12-23　[按 AGY 实际模型列表刷新主控选择器和推理档位](records/2026-12-23-agy-model-refresh.md)

- 2026-12-18　[C3.8　外部 Skill 发现、版本授权与增量索引](records/2026-12-18-skill-discovery.md)
- 2026-12-18　[C3.8　正文和章节推荐、预览及交付复核](records/2026-12-18-skill-routing.md)
- 2026-12-18　[C3.8　千份合成 Skill 的三种检索对照](records/2026-12-18-skill-evaluation.md)

- 2026-12-17　[C3.7　按本轮问题推荐 Skill、有效记忆和实验依据](records/2026-12-17-context-routing.md)
- 2026-12-17　[C3.6　让项目管理内置 Skill、依赖和版本](records/2026-12-17-skill-registry.md)
- 2026-12-17　[合成 7000 条记录的中英文混合检索测量](records/2026-12-17-routing-benchmark.md)

- 2026-12-16　[C3　可预览的跨主控只读接手和明确派单](records/2026-12-16-context-delivery.md)
- 2026-12-16　[C2　按项目登记隔离任务和交接检查点](records/2026-12-16-task-checkpoints.md)
- 2026-12-16　[C1　本机失败记录、长期偏好和临时要求的有效期](records/2026-12-16-memory-scope.md)
- 2026-12-16　[C0　双任务上下文隔离和本地开销基线](records/2026-12-16-context-baseline.md)

- 2026-12-16　[跨会话上下文与科研验证的分阶段计划（提案）](records/2026-12-16-context-roadmap.md)
- 2026-12-15　[在桌面和插件内离线检索使用手册](records/2026-12-15-help-center.md)
- 2026-12-15　[Bridge 桌面使用手册与排障入口](records/2026-12-15-user-manual.md)
- 2026-12-15　[双主控共用执行链、幂等派单与文献证据包](records/2026-12-15-web-mcp-history.md)
- 2026-12-15　[历史回溯　本机网页通道、模型菜单和 Web MCP 启动](records/2026-12-15-web-channel-history.md)
- 2026-12-15　[按实际工作区逐条验收并限制同一失败的返工](records/2026-12-15-verification.md)
- 2026-12-15　[历史回溯　首次加载 Snapshot 前同步窗口状态](records/2026-12-15-startup-history.md)
- 2026-12-15　[未读结果与一次性网页复核](records/2026-12-15-result-review.md)
- 2026-12-15　[按项目授予网页直接查阅和修改申请能力](records/2026-12-15-project-tools.md)
- 2026-12-15　[重新注册项目保留原限制并识别显式数据目录](records/2026-12-15-project-registration.md)
- 2026-12-15　[项目重新登记后隔离接力卡、网页预留与会话续接](records/2026-12-15-project-handoff.md)
- 2026-12-15　[在桌面设置时限、项目授权并逐项核对工单](records/2026-12-15-project-dialog.md)
- 2026-12-15　[子任务依赖与按问题选择协作 Skill](records/2026-12-15-planning-skills.md)
- 2026-12-15　[验收覆盖计划条件，重启后恢复依赖状态](records/2026-12-15-plan-decisions.md)
- 2026-12-15　[查看任务时只读用量缓存](records/2026-12-15-passive-usage.md)
- 2026-12-15　[让两个已绑定网页对话独立领取只读任务](records/2026-12-15-parallel-chat.md)
- 2026-12-15　[本地项目记忆、版本修订与实验对照](records/2026-12-15-memory-experiments.md)
- 2026-12-15　[数小时任务的等待、提醒和截止保护](records/2026-12-15-long-task.md)
- 2026-12-15　[桌面恢复与首屏共享一次任务读取](records/2026-12-15-first-read.md)
- 2026-12-15　[复验后同步查询结果，保留待验收任务](records/2026-12-15-evidence-receipts.md)
- 2026-12-15　[按 A–E 组离线核对结果与成本](records/2026-12-15-evaluation.md)
- 2026-12-15　[把八项开发记录和 ADR 纳入交付流程](records/2026-12-15-development-records.md)
- 2026-12-15　[历史回溯　分开移除本地列表和删除原会话](records/2026-12-15-conversation-removal-history.md)
- 2026-12-15　[跨对话预算与异常退出后补记回执](records/2026-12-15-budget-recovery.md)
- 2026-12-14　[桌面空闲资源管理与增量快照](records/2026-12-14-resources.md)
- 2026-12-12　[Gemini 网页发送与回复锚点恢复](records/2026-12-12-gemini-recovery.md)
- 2026-12-08　[v0.3.0 桌面控制台、跨进程中止与协议适配](records/2026-12-08-desktop.md)
- 2026-12-08　[历史回溯　Codex app-server 协议索引与可选 RPC 降级](records/2026-12-08-codex-protocol.md)
- 2026-12-04　[写入审批与工单原子领取](records/2026-12-04-work-orders.md)
- 2026-12-04　[独立终端查看日志与续接会话](records/2026-12-04-terminal.md)
- 2026-12-04　[插件安装降级与单文件 UI 构建](records/2026-12-04-install-build.md)
- 2026-12-04　[派发与执行异常记录](records/2026-12-04-friction.md)
- 2026-12-04　[初版协作协议、执行器和侧栏](records/2026-12-04-bridge-foundation.md)

## 架构决策

- 2026-12-25　[基础能力由内核维护，领域扩展按需启用](../adr/2026-12-25-plugin-boundaries.md)
- 2026-12-25　[受信扩展通过固定能力入口按需激活](../adr/2026-12-25-plugin-runtime.md)
- 2026-12-25　[文献工单绑定阅读器和证据包版本](../adr/2026-12-25-plugin-evidence.md)
- 2026-12-25　[官方离线包的信任来源与回滚边界](../adr/2026-12-25-official-packs.md)
- 2026-12-25　[声明式内容 SDK 与第三方代码准入](../adr/2026-12-25-content-sdk.md)

- 2026-12-25　[个人贡献长期维护，每份申请单独复核用途](../adr/2026-12-25-personal-capability-profile.md)
- 2026-12-25　[项目中心汇总状态，原执行端确认操作](../adr/2026-12-25-project-center.md)
- 2026-12-25　[团队目录按成员、设备和项目授权](../adr/2026-12-25-team-directory.md)
- 2026-12-25　[跨节点建议与原计划共用派单和预算](../adr/2026-12-25-objective-placement.md)
- 2026-12-25　[设备展示独立于工作区权限，按位置单独登记](../adr/2026-12-25-device-directory.md)
- 2026-12-25　[个人写作记忆和产品反馈分别授权、分别存储](../adr/2026-12-25-learning-boundaries.md)
- 2026-12-25　[验收建议、记忆资格与发送资格分开核对（拟议）](../adr/2026-12-25-memory-lifecycle.md)
- 2026-12-25　[按原节点实例核对作业，桌面保留阅读位置和最近核对信息](../adr/2026-12-25-node-observation.md)
- 2026-12-25　[按原会话回执复用资料，按工作流阶段记录明确反馈](../adr/2026-12-25-task-reuse.md)

- 2026-12-25　[先在原节点关闭请求再退还预算](../adr/2026-12-25-objective-reservations.md)

- 2026-12-24　[协调端预算与节点独立执行](../adr/2026-12-24-objective-plans.md)

- 2026-12-24　[按登记和修订管理获准证据](../adr/2026-12-24-objectives.md)

- 2026-12-24　[本人设备加密资料传递](../adr/2026-12-24-board-private.md)

- 2026-12-24　[节点权限、隔离与作业登记](../adr/2026-12-24-workspace-node.md)

- 2026-12-24　[看板只交换代码交付引用，本机核对仓库](../adr/2026-12-24-board-code.md)

- 2026-12-24　[并行开发的隔离和人工采纳边界](../adr/2026-12-24-parallel-development.md)

- 2026-12-24　[Apple Silicon 构建与验证](../adr/2026-12-24-arm64-package-checks.md)

- 2026-12-24　[独立桌面运行时与原生构建](../adr/2026-12-24-desktop-distribution.md)

- 2026-12-24　[将需求探索、任务确认与执行分开](../adr/2026-12-24-requirement-exploration.md)

- 2026-12-24　[成员、设备、本机 Agent 与共享看板的边界](../adr/2026-12-24-collaboration-hub.md)

- 2026-12-24　[按实验版本和目标任务授权本机跨项目引用](../adr/2026-12-24-workspace-sharing.md)

- 2026-12-24　[分离聊天目标、长期执行授权与只读监控](../adr/2026-12-24-autonomy.md)

- 2026-12-23　[用持久队列协调受限角色和候选工作目录](../adr/2026-12-23-team-scheduling.md)

- 2026-12-23　[以不可变计划承载每个批准的规格修订](../adr/2026-12-23-spec-revisions.md)

- 2026-12-23　[按登记、实验模式和计划标识隔离测量证据](../adr/2026-12-23-bounded-experiments.md)

- 2026-12-23　[按项目登记和当前授权增量保存符号与反向引用](../adr/2026-12-23-project-impact.md)

- 2026-12-23　[将独立评审限定在无工具的本机请求中](../adr/2026-12-23-independent-review.md)

- 2026-12-23　[以本机登记的入口检查和原始失败回执确认需求修订](../adr/2026-12-23-requirement-evidence.md)

- 2026-12-23　[由用户按任务选择工作流阶段](../adr/2026-12-23-task-workflows.md)

- 2026-12-18　[受信 Skill 目录、按版本授权与本机章节检索](../adr/2026-12-18-skill-index.md)

- 2026-12-17　[仓库内置 Skill 注册表与本轮问题的本地路由](../adr/2026-12-17-context-routing.md)

- 2026-12-16　[显式选择任务与接收方，按原生回执确认交接](../adr/2026-12-16-task-context.md)

- 2026-12-15　[在同一工作区持锁采集版本与独立检查证据](../adr/2026-12-15-verification.md)
- 2026-12-15　[按项目注册隔离记忆和实验检索](../adr/2026-12-15-project-memory.md)
- 2026-12-15　[按项目统一限制新增操作并保留原任务回执](../adr/2026-12-15-project-budget.md)
- 2026-12-15　[网页读项目按本机策略授权，修改请求交回桌面批准](../adr/2026-12-15-project-access.md)
- 2026-12-15　[分离等待期限、提醒与执行硬时限](../adr/2026-12-15-long-task.md)
- 2026-12-14　[按前后台状态调整刷新，并只回收可核实的空闲资源](../adr/2026-12-14-resources.md)
- 2026-12-12　[本机保存网页轮次，点击前持久化许可](../adr/2026-12-12-web-delivery.md)
- 2026-12-08　[复用本地服务并由执行进程确认中止](../adr/2026-12-08-desktop.md)
- 2026-12-08　[以可探测的协议能力约束可选 app-server 调用](../adr/2026-12-08-codex-protocol.md)
