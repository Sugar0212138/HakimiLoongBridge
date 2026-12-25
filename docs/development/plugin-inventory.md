# Bridge 可选模块清单与迁移前基线

2026-12-25 · [P01 路线图](../bridge-plugin-roadmap.md) · [实测记录](records/2026-12-25-plugin-baseline.md)

## 从用户入口到数据

下面实线表示当前调用或加载关系。延迟加载指首次执行时才导入该模块，打包时仍可携带代码。

```text
Classic / Studio → monitor.html → app.ts → help.ts → product-feedback.ts
                                         ↳ 个人档案界面
桌面窗口 → preload.cjs → main.mjs 的来源检查
    ├─ 反馈 → 延迟加载 feedback-sharing → 原生确认 / 受限导出
    │                     ↳ backend-worker → 延迟加载 product-feedback → 本机反馈库
    ├─ 个人档案 → backend-worker → 延迟加载 capability-profile → profile-materials
    ├─ 首页 → backend-worker → 延迟加载 project-center → 设备 / 团队 / 任务摘要
    └─ 主控 → backend-worker → 现有 AGY、Gemini 通道和执行引擎
AGY / Codex MCP / 无界面服务 → 授权和派单入口 → JobService → 原作业、预算与回执
    ├─ project-reader / 文献工单 → literature-evidence → pdf-runtime → 按需 Python
    └─ 项目上下文 → harness-skills / task-workflows → 受信索引与工作流模板
```

`scripts/build-ui.mjs` 将应用、样式与离线帮助打入同一 HTML。`scripts/package-desktop.sh` 从 Git 归档桌面、后端、共享代码及指定脚本，再放入构建产物。`scripts/install-plugin.mjs` 的 AGY 链接安装引用源仓库，独立复制只携带后端、共享代码、技能、页面和指定脚本，缺少桌面目录。无界面入口不得静态依赖桌面模块。保持原 `plugin.json` 和 MCP 工具契约。新清单需在上述安装形态中分别验证。这里仅核对构建路径，未安装或发布包。

## 数据归属与停用处理

表中最后一列为迁移要求，基线没有总开关。Core 保有权威数据的访问检查、现有任务与撤权逻辑。各可选模块按需访问必要字段。

| 候选与当前入口 | 数据所有者与约束 | 停用影响和恢复路径 |
| --- | --- | --- |
| 反馈表单、预览与本机汇总。`src/desktop/product-feedback.mjs`、`scripts/summarize-feedback.mjs` | 本机反馈箱 `product-feedback-v1.sqlite`。桌面专用，临时预览在进程内。原生导出与外部打开由主进程决定 | 禁止新预览、保存和旧 IPC，清除预览。离线帮助及历史管理保留，恢复原表单后读取同一库 |
| PDF 页阅读。`src/backend/project-reader.mjs`、`pdf-runtime.mjs` | 授权项目保有源文件。Bridge 校验路径和文件版本，`literature-cache/v1` 缓存，解释器由本机用户管理 | 普通文本与会话继续。缺 Python 只影响依赖它的步骤。恢复后复核文件版本、页码和原页 |
| 文献证据包。`job-service.mjs`、`literature-evidence.mjs`、`ray-review.mjs` | 原工单归执行端。证据引用、计量和结果解析要能独立保留。PDF 阅读与证据包分别开关 | 阻止新证据请求，保留旧回执与版本校验。恢复后按原任务号查证，禁止重派 |
| 个人材料。`capability-profile.mjs`、`profile-materials.mjs` | 个人档案库、来源引用和授权由本机保存。当前材料模块亦提供校验结构和身份函数 | 禁用生成与新导出，保留档案读取、修订、撤回、删除。将校验与生成逻辑分开，恢复后复核来源 |
| 节点推荐。`objective-plans.mjs` | 原任务的计划、位置、约束与人工选择归内核，推荐不能越过授权或预留 | 关闭推荐仍可手选获准位置。恢复后重新检查节点状态，保留原任务身份 |
| 远程观测与团队视图。`center-locations.mjs`、`center-team.mjs` | 设备登记、订阅选择、访问范围和控制代次归内核，远端是作业状态来源 | 停止新的诊断、日志、订阅或可选视图。接管和原回执核对保留，启用后重新向授权端查询 |
| AGY、Gemini 和执行器。`overseer-manager.mjs`、`gemini-channel.mjs`、`engine-manager.mjs` | 内核保管会话引用、草稿、网页请求号、派单键与租约。执行端保有原作业 | 拒绝新发起，旧版本保留最小监督、取消和结果核对。原端不可达时待核对，恢复后按原编号接续 |
| 专用检查与写作提炼。`harness-evidence.mjs`、`task-context.mjs` | 项目验收记录与用户确认的偏好分开保存，手动裁决、过期与遗忘由 Core 保留 | 缺少检查时标明证据缺口，不能自动通过。关闭提炼仍可手动管理已有记录 |

## 反馈顺序与对照用例

| 观察点 | 基线事实与复测依据 |
| --- | --- |
| 启动与首页 | 构建包含表单，预加载提供专用 IPC。`benchmark-plugins.mjs` 在工作进程导入前安装加载观测器，首页及 110 次重复读取不加载反馈分享与反馈存储模块 |
| 打开帮助与首次点击反馈 | `tests/contract/learning.test.mjs` 在两套界面确认打开帮助零反馈请求，首次进入只查列表。`main.mjs` 校验发送方后才调用分享层，`backend-worker.mjs` 限桌面并缓存一个处理函数 |
| 预览与持久化 | 无库时查询、预览均不建库，修改后原确认失效。保存才建 SQLite，读写后关闭句柄。`tests/backend/product-feedback.test.mjs` 覆盖过期身份、脱敏、原生确认与禁止无界面调用 |
| 导出与外部分享 | 临时文件和系统对话框替身。取消无文件写入、无外部打开。确认后用已保存正文，文件拒绝覆盖，敏感报告禁止公开。未访问 GitHub |
| 关闭、重开与退出 | 表单销毁后重开会重新查询，选中旧记录读原正文。工作进程退出前运行 `shutdown`。原预览由五分钟定时器或进程退出释放，停用时需主动失效 |
| 长任务、授权和按需路由 | `tests/backend/objective-reservations.test.mjs`、`center-control.test.mjs`、`engine-drivers.test.mjs`、`skill-index.test.mjs`、`task-workflows.test.mjs` 用于对照。`literature-evidence.test.mjs` 与 `capability-profile.test.mjs` 覆盖专业依赖。各模块迁移还需增加禁用、升级和重启路径 |

资源采样及条件见[原始结果](evidence/2026-12-25-plugin-baseline.json)。不同模式在各档按轮次轮换，应用的启动与页面可操作时间分开记录。后续对比应沿用相同机器和采样脚本。
