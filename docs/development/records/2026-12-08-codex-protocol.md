# 历史回溯　Codex app-server 协议索引与可选 RPC 降级

## 1. 修改动机

希望升级 Codex 后能提前看到核心协议发生的变化，缺少某个可选方法时主对话仍可用。

## 2. 原有问题

只按 CLI 版本或子命令标志判断无法发现参数改名、必需字段增加或特定 RPC 缺失。同步生成完整 Schema 可能拖慢首屏和频繁轮询。原始故障发生次数无法确认。

## 3. 根因定位

从 `git log -- src/backend/codex-protocol.mjs` 确认该文件随 `d5f6498` 进入仓库。核对契约测试和驱动测试，以缺失方法、改名参数、旧二进制、超时和相同路径的 mtime 变化构造输入。

## 4. 方案与取舍

保留精简索引、按二进制身份缓存、明确缺失时跳过、未知时允许非致命尝试。通知按方法分发。相较于按静态版本号决定，可直接检验方法和参数形状。以上依据现有实现整理，原始讨论过程无法确认。见[协议决策](../../adr/2026-12-08-codex-protocol.md)。

## 5. 核心模块

`src/backend/codex-protocol.mjs`、`engine-appserver.mjs`、`capabilities.mjs`、`app-service.mjs`、`src/shared/schemas.mjs`、`src/ui/types.ts` 与 `scripts/sync-codex-schema.mjs`。

## 6. 验证与实际结果

2026-12-15 回放 `d5f6498` 当版全量 99/99 通过。当前工作区另跑协议和驱动两份测试 14/14 通过，包括 Schema 未完成时首次快照可用、并发探测合并、降级缓存、未知通知及可选 RPC 超时保护。未用真实在线对话做版本矩阵。

## 7. 限制与风险

索引只能确认公开契约的一部分。旧版降级不表示协议已核实。协议形状相同也不保证运行时行为相同。必要时在开发机重新生成 Schema 并核对漂移告警。

## 8. Git 提交与可复现实验

实现提交 `d5f6498`，无法从提交内拆出更细的工单版本。历史验证用 `npm.cmd run records:replay -- d5f6498`，当前工作区用 `node --test tests/backend/codex-protocol.test.mjs tests/backend/engine-drivers.test.mjs`。需要本机 CLI 的开发期核对用 `npm.cmd run sync:codex-schema`。
