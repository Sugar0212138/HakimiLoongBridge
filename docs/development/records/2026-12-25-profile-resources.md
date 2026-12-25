# 档案资源对照与工作空间授权模块拆分

## 1. 修改动机

在不降低来源权限校验的前提下，控制打开个人档案的常驻内存和列表查询开销。

## 2. 原有问题

初测一万条合成记录、第一页 20 条，档案进程与只读项目登记的对照进程空闲 RSS 差 9,179,136 字节，超过拟定 8 MiB。查询 p95 约 4.50 ms。

## 3. 根因定位

沿列表入口追踪静态模块，登记及授权检查引入完整 objectives、collaboration 与管理模块。对照进程固定输入、相同 JobService 和同一临时目录，分开启动，记录首次读取、预热后分位和空闲 RSS。

## 4. 方案与取舍

遵循[档案架构](../../adr/2026-12-25-personal-capability-profile.md)，抽出既有授权函数并从旧接口重新导出。只有查看引用和交付时才加载协作模块。保留逐项目重新核验，不长期缓存授权。

## 5. 核心模块

`src/backend/workspace-access.mjs`、`harness-admin.mjs`、`workspace.mjs`、`objectives.mjs`、`profile-sources.mjs`。计量见 `scripts/benchmark-capability-profile.mjs`、`tests/contract/capability-profile.test.mjs`。

## 6. 验证与实际结果

Windows Node 24.14.1 的[合成采样](../evidence/2026-12-25-profile-resources.json)。拆分后 0、1000、10000 条的空闲增量分别为 6.66、6.52、6.91 MiB。万条下首次查询含加载 19.32 ms，热查询 p50 为 3.99 ms，p95 为 6.26 ms，采样峰值增量 8.17 MiB。两种外观分别开关 50 次，每 10 次测试进程显式回收后，Classic 监听器保持 178，Studio 保持 147。两版堆占用略有波动。未使用模型。

## 7. 限制与风险

对照使用独立 Node 进程，空闲等待 500 ms。仅统计应用层 JSON 返回字节，不代表磁盘实际读取量或全部 Electron 内存。样本是索引列表，未含 PDF、外部主控或多机访问。各档仅一次进程对照，不能据此保证所有设备达到相同数值。

## 8. Git 提交与可复现实验

基线 `9d1c95768e162bf06d66224c85cb76bafc3b0a1f`，本轮未提交。执行 `node scripts/benchmark-capability-profile.mjs`。每档预热 10 次后采样 100 次。执行 `npm.cmd run build:ui`，再设置 `$env:BRIDGE_PROFILE_STRESS='1'` 并运行 `node --test tests/contract/capability-profile.test.mjs`。临时浏览器以独立用户目录运行。
