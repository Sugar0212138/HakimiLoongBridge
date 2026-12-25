# 降低已有文献索引命中时的文件读取峰值

## 1. 修改动机

在本地论文上反复定位和补读，已有缓存也应避免整份文件进内存。

## 2. 原有问题

`indexPaper` 原来先通过 `fd.readFile()` 读取最多 64 MiB 原文，再按内容散列找索引。连续命中可能同时存在多份已用完但还未回收的缓冲区。

## 3. 根因定位

对照 `literature-evidence.mjs`、`project-reader.mjs` 和 `ray-review.mjs` 的路径。预置同格式的合成索引，固定 32 MiB 文件连续查询三次，禁用外部阅读器，分别记录进程 RSS、数组缓冲区和耗时。

## 4. 方案与取舍

命中时用固定缓冲区核对完整内容。首次建索引时在锁内再读一遍，逐块写入私有临时文件并复算内容摘要，文件身份、时间或内容不符则清理临时文件。只在核实后发布原件。避免每次命中写盘，代价是未命中多一遍读取。由 64 KiB 试至最多 256 KiB，减少异步读操作次数。

## 5. 核心模块

`literature-evidence.mjs` 新增 `paperDigest`，与 `ray-review.mjs` 共用。`scripts/benchmark-context.mjs` 增加缓存命中样例。`tests/backend/literature-evidence.test.mjs` 限制单次缓冲区，模拟短读与复制前源文件变化。原缓存路径及格式不变。

## 6. 验证与实际结果

Windows 旧路径额外采样峰值 RSS 65.52 MiB，64 KiB 试验为 1.46 MiB。256 KiB 两次独立测试为 0.51 和 0.94 MiB，三次命中的中位耗时分别为 78.84 和 76.59 毫秒。前后机器负载有差异，不宣称固定提速。初次专项文献 8 项通过，包括合成 PDF 实际提取、页图、旧版索引、文件变化和错误回滚。

本轮 Windows `npm.cmd run build:ui` 成功，`npm.cmd test` 共 476 项，473 通过、3 项平台跳过、0 失败。跨平台分项和测试环境见[实施与验收](../../context-delivery-plan.md#平台验证)。

## 7. 限制与风险

首次建索引有第二次读取，原始图像、提取文本的 JSON 和外部阅读进程仍会消耗内存。测量为独立 Node 进程的增量采样，不能推出桌面总占用。文件过大、读取期间变化或读取器缺失时要保留原文，解决后按需重试。

## 8. Git 提交与可复现实验

基线 `e99107df2940858f98dfea0752389c971aba8cd7`，本轮未提交。运行 `node --expose-gc scripts/benchmark-context.mjs --memory --cached` 和 `node --test tests/backend/literature-evidence.test.mjs`。对照旧路径时以基线版本的 `indexPaper` 运行同一合成索引夹具，无需实际论文或模型。
