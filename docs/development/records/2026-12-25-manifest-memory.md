# M01 跨项目文件版本核对按块读取

## 1. 修改动机

跨项目加入论文时，控制本地资料预览、绑定和版本复核占用，保留旧版本标识。

## 2. 原有问题

已有文献索引采用分块读取，跨项目清单仍按整份文件分配缓冲区。反复预览时可能有多份大缓冲区尚未释放。

## 3. 根因定位

在 `tests/backend/objectives.test.mjs` 拦截目标文件的 readFile 和 read。初测触发整份读取断言，定位到 `objectives.mjs` 的 fileDigest。原有单文件限制仍允许读取 64 MiB。

## 4. 方案与取舍

提取有界的 SHA-256 读取逻辑，短读时填满当前块。保留文件句柄和路径身份复核、PDF 头校验及复制时核对，不增加常驻缓存。按元数据匹配可复用既有版本。

## 5. 核心模块

`src/backend/file-digest.mjs` 复用一个至多 256 KiB 的缓冲区。`src/backend/objectives.mjs` 和 `src/backend/literature-evidence.mjs` 共享读取逻辑。`scripts/benchmark-context.mjs` 添加真实清单预览模式。

## 6. 验证与实际结果

Windows Node 24.14.1，同一份 32 MiB 合成输入，每个新进程连续预览三次，按旧、新、新、旧顺序执行。旧路径两次额外采样峰值 RSS 为 64.05、64.12 MiB，新路径为 1.84、1.52 MiB。数组缓冲区增量从两次 64.04 MiB 到两次 0.88 MiB。旧路径中位耗时 96.15、95.26 毫秒，新路径 87.34、83.28 毫秒。原缓存与文献复核基准仍通过。Windows、Ubuntu 24.04 WSL 的文献与跨项目专项各 15/15，含 16 KiB 短读和原版本一致性。

## 7. 限制与风险

每 2 毫秒采样可能漏掉瞬时峰值。只衡量独立 Node 进程对合成文件做三次清单预览。整机、Electron、Python 渲染和真实论文峰值需单独测量。耗时受文件缓存和其他负载影响。

## 8. Git 提交与可复现实验

基线 `e99107df2940858f98dfea0752389c971aba8cd7`，本轮未提交。运行 `node --expose-gc scripts/benchmark-context.mjs --memory --manifest`。旧路径对照仅在隔离进程以 Node registerHooks 加载 `objectives.mjs` 时将 `await digestBlocks(fd,info.bytes)` 替换为 `digest(await fd.readFile())`。另跑 `--memory --cached` 与 `--memory`，验证两条既有路径。
