# 限制回执查询和文献复核的内存开销

## 1. 修改动机

新增功能应按操作付出读取成本，避免常驻进程和大文件带来的内存峰值。

## 2. 原有问题

初版复核以整份文件为单位读入 PDF。核对 Gemini 会话还会反序列化最多八轮正文。重复查实验和原失败回执会再次读取原始数据。

## 3. 根因定位

用同一合成文件测三次读取，观察常驻集和数组缓冲区。检查 SQLite 查询、AGY 的完整列表读取以及实验记录查询路径。

## 4. 方案与取舍

改为 64 KiB 单缓冲区顺序核对，复核前后仍校验文件身份。Gemini 只查前一轮三列，AGY 用一次状态读取核对目标轮次。投递和已确认摘要各限 64 项。实验对照复用同批选中记录，按顺序复算，最新失败仅读指针。未增加后台轮询。

## 5. 核心模块

`scripts/benchmark-context.mjs`、`ray-review.mjs`、`project-memory.mjs`、`harness-evidence.mjs`、`task-context.mjs`、`gemini-db.mjs`、`gemini-channel.mjs`。基准采样定时器仅存在于独立脚本。

## 6. 验证与实际结果

Windows 独立 Node 进程，32 MiB 合成文件三次连续复核。初版额外采样峰值 RSS 67.82 MiB，优化后两次为 1.22 和 1.71 MiB，缓冲区增量从 95.99 MiB 到约 0.42 和 0.43 MiB。三次耗时中位数 85.29、92.12、95.18 毫秒。初版内存测试和上下文对照共用项目，授权变化导致对照仅剩 332 字节，已拆成独立调用并重跑。快照压力测试第 100 轮 77.9 MiB，第 1000 轮 80.8 MiB，未变化快照 60 字节。SQLite 大回复测试验证只返回回执字段。

与[已有索引路径](2026-12-25-paper-cache-memory.md)合并后，基准加入合成 PDF 文件头。64 KiB 再测复核峰值增量 1.50 MiB，耗时中位数 161.18 毫秒。最终缓冲区上限调整为 256 KiB，复核两次额外采样峰值 RSS 为 0.62 和 0.91 MiB，中位耗时分别为 98.34 和 75.55 毫秒。不同运行负载下耗时有波动。

另在 `tests/contract/context-features.test.mjs` 开启可选的隔离浏览器压力测试，20 轮各开关两个面板。第 5、10、15、20 轮在测试页面主动回收后，JavaScript 已用堆为 4542380、4610120、4641088、4641088 字节，节点数为 3193、3055、3055、3055，监听器均为 179。未观察到每轮累积的面板对象。该测试只衡量主动回收后留下的对象，正常应用没有新增垃圾回收操作。

本轮 Windows `npm.cmd run build:ui` 成功，`npm.cmd test` 共 476 项，473 通过、3 项平台跳过、0 失败。跨平台分项和测试环境见[实施与验收](../../context-delivery-plan.md#平台验证)。

## 7. 限制与风险

2 毫秒采样会漏掉短峰值，文件缓存和垃圾回收影响实测。媒体内容为合成字节。验证成本仍随文件长度和项目规模增加。AGY 状态和工单仍沿用 JSON 文件。不能据此断定整个桌面或长时间使用的内存变化。

## 8. Git 提交与可复现实验

浏览器对照需要先构建 UI。在独立 PowerShell 中设置 `$env:BRIDGE_CONTEXT_STRESS="1"` 后执行 `node --test tests/contract/context-features.test.mjs`。缺少可隔离启动的浏览器时会跳过。

基线 `e99107df2940858f98dfea0752389c971aba8cd7`，本轮未提交。分别运行 `node --expose-gc scripts/benchmark-context.mjs --memory`、`node scripts/benchmark-context.mjs` 和 `node scripts/benchmark-runtime.mjs --stress`。前者固定文件内容、回执及读取次数。初版为本轮中间版本，未保留独立提交，复测当前分块实现以报告实际输出为准。
