# P03 桌面反馈试点与扩展管理

## 1. 修改动机

让两套桌面界面可以停用产品反馈，仍能阅读离线手册、保留未发送的聊天内容并处理本机历史。

## 2. 原有问题

入口是否显示只取决于预加载接口是否存在。旧窗口可直接发送反馈请求。原生文件框或分享确认期间，报告可能已被删除，原操作仍持有正文。

## 3. 根因定位

跟踪帮助、预加载、主进程来源校验、桌面工作进程和 SQLite。原分享操作只在打开原生窗口前取一次报告。用第二个工作进程模拟停用、停用后重新启用和删除，再确认原窗口。

## 4. 方案与取舍

按[固定能力入口](../../adr/2026-12-25-plugin-runtime.md)迁移原业务。旧请求由工作进程检查开关。历史仅允许列举、读取和删除，不含分享或保存。原生确认返回后复核版本、可用性与正文。配置损坏时普通帮助与历史独立使用。

## 5. 核心模块

`src/desktop/desktop-plugins.mjs` 定义官方入口与权限，`main.mjs`、`preload.cjs`、`backend-worker.mjs` 提供受限 IPC。`product-feedback.mjs` 释放预览，`feedback-storage.mjs` 维护原 SQLite，`feedback-sharing.mjs` 复核原生操作。`src/shared/feedback-report.mjs` 复用严格契约。`src/ui/app.ts`、`help.ts`、`extensions.ts`、`product-feedback.ts`、`styles.css` 与[手册](../../user-manual.md)接入两套界面。

## 6. 验证与实际结果

Windows x64，Node 24.14.1。构建成功。首轮 23/23，通过新界面和状态联测后 28/28，增加运行异常与过期上下文检查后 29/29。Classic 与 Studio 在临时浏览器中均走通预览、确认、取消公开分享、临时文件导出、停用、查历史、重新启用，保留原输入框。工作进程复测关闭时拒绝旧 IPC、旧预览失效、重建读取旧库、仅内核启动、无界面拒绝管理。原生对话框与外部浏览器使用替身。

[试点两轮采样](../evidence/2026-12-25-plugin-feedback.json)对照[迁移前数据](../evidence/2026-12-25-plugin-baseline.json)。首轮热查 p95 最高 28.56 ms，反馈使用组相对未使用组空闲 RSS 最大增量 1.59 MiB，六档首次交互中位时间最大增幅 0.7%。复核版最高 24.25 ms 和 1.10 MiB，各档首次交互中位时间均低于基线。复核版使用组对迁移前使用组同档同模式的空闲 RSS 最大增加 1.17 MiB，HTML 增加 4,800 字节。三种资源模式的普通首页均无反馈模块加载、子进程或联网观测。每轮为 18 个独立工作进程样本及 18 次隔离浏览器测量。

`npm.cmd run build:ui` 与 `npm.cmd test` 全量复测 558 项，555 项通过，0 项失败。Windows 下跳过 3 个打包 Node、用户级原生宿主和 Unix 套接字用例。测试父进程使用处理器掩码 15，控制并发。

## 7. 限制与风险

首版随应用提供可信实现，尚无独立安装和第三方隔离。页面仍包含界面代码，进程会保留模块缓存。反馈为小型模块，同机启动时间波动大，不能推断普遍提速或卸载后节省多少内存。没有使用真实账号、系统分享窗口或外部服务。跨进程设置变化在下一次调用或复核时生效。

## 8. Git 提交与可复现实验

基线 `9d1c95768e162bf06d66224c85cb76bafc3b0a1f`，本轮未提交。使用原应用布局、三种资源模式与临时数据。打开扩展管理前后核对旧请求、管理入口和草稿。性能步骤与[P01](2026-12-25-plugin-baseline.md)一致。

```powershell
npm.cmd run build:ui
node --test --test-concurrency=2 tests/backend/plugin-feedback.test.mjs tests/contract/extensions.test.mjs tests/backend/plugin-runtime.test.mjs tests/contract/help.test.mjs tests/contract/learning.test.mjs tests/contract/desktop.test.mjs tests/backend/product-feedback.test.mjs
node scripts/benchmark-plugins.mjs
```
