# P06 任务推荐显示能力来源、缺口和字节数

## 1. 修改动机

用户希望在毕业论文的论据核对、成稿和精修之间切换，了解本轮能用哪些工具，避免每轮都传完整目录。

## 2. 原有问题

工作流已经能指定阶段，Skill Router 也会按项目和授权版本推荐。用户选择方法时看不到接收方和该阶段依赖的扩展是否启用，例如证据包还需要 PDF 阅读和执行器。

## 3. 根因定位

核对 `task-context.mjs` 中的推荐、预览、交付和旁问路径。只有推荐页面需要能力说明，预览和真正派发各有权限与预算检查。复用 `receiver` 的接收方检查后读取本地清单即可，避免把面板信息和工具说明附进新消息。

## 4. 方案与取舍

复用原工作流和最多三项指导的推荐。额外按已选接收方、明确的原文查询和已保存的核对阶段解析固定能力名。结合项目登记、读取范围、依赖和停用原因给出本机提示。桌面单独计量 UTF-8 描述，界面不回传能力选择作为许可。没有后台安装或自动派单。保留原工具契约与版本授权。旁问不写偏好或消费临时要求。

## 5. 核心模块

`task-capabilities.mjs`、`task-context.mjs` 与 `src/ui/task-context.ts`。`scripts/benchmark-skill-routing.mjs` 新增可选的端到端隔离模式。对应[手册](../../user-manual.md)和[计划](../../bridge-plugin-roadmap.md)。

## 6. 验证与实际结果

首轮专项 45/46，旧版只要求 Skill 与资料的空推荐多返回了能力摘要。改为 `includeCapabilities` 显式请求后，在保留旧断言的情况下 46/46 通过。加入损坏配置只提示、不影响预览的用例后再测 46/46。包含 Classic 上的真实页面交互和隔离后端，两套界面另测扩展管理。

[千份合成 Skill 结果](../evidence/2026-12-25-plugin-routing.json)中项目推荐 36 题有 32 道首选命中，4 道间接问题无候选，首选误选 0。108 次查询 p95 为 10.45 ms。三个目录规模的原文核对各显示 4 项、491 字节，切到精修只剩接收方。手选一项后预览附加内容 490 字节，旁问 247 字节，没有目录描述入模。未启动模型，实际用量未知。索引构建瞬时 RSS 差约 11.48 MiB，与释放后的空闲差值口径不同。

[资源复测](../evidence/2026-12-25-plugin-routing-ui.json)中 18 个隔离进程热查询 p95 最高 35.04 ms，释放后成对空闲差最高 1.57 MiB。两套页面六组首屏中位数均在 P01 同组基线 110% 内。未发现无关实现加载或对外请求。

## 7. 限制与风险

目前重点覆盖接收方和原文核对，尚不推断自由描述中的其他专业需求。项目读取范围只用于排除没有权限的情形，无法确认某份文件一定可读。当前样本的间接问法仍会漏选，保留手动选择和显式术语。目录试验扩充的是合成能力描述，500 个提供方的实际按需激活另由 P02 覆盖。

## 8. Git 提交与可复现实验

基线 `9d1c95768e162bf06d66224c85cb76bafc3b0a1f`，本轮未提交。临时数据库内的合成授权仅供基准脚本使用。

```powershell
npm.cmd run build:ui
node --test --test-concurrency=3 tests/backend/task-context.test.mjs tests/backend/task-workflows.test.mjs tests/backend/skill-index.test.mjs tests/backend/plugin-runtime.test.mjs tests/contract/context-features.test.mjs tests/contract/extensions.test.mjs
node --disable-warning=ExperimentalWarning scripts/benchmark-skill-routing.mjs --workflow
node --disable-warning=ExperimentalWarning scripts/benchmark-plugins.mjs
```
