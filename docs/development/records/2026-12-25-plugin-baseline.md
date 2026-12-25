# P01 可选模块依赖与反馈路径基线

## 1. 修改动机

按需启用专业模块前，先固定原入口、依赖和可比的行为与资源样本，保留完整配置与最小配置的验收依据。

## 2. 原有问题

仅观察帮助按钮无法判断后台加载、存储访问或外部分享。既有项目中心试验也没有比较同一轮中首次使用反馈与未使用反馈的进程。

## 3. 根因定位

核对打包脚本、工作进程和桌面 IPC。表单随主页面交付，主进程分享逻辑和后台存储按需导入。工作进程保留反馈处理函数，SQLite 在每次访问后关闭。AGY 独立复制不含桌面目录。

## 4. 方案与取舍

复用项目中心的合成项目生成器及隔离浏览器试验，另起进程测首次导入和冷读。原生确认用替身，真实临时文件验证写入。用加载钩子观测目标模块，避免在产品引入采集。各档三轮分别运行三种资源模式。

## 5. 核心模块

[清单和依赖图](../plugin-inventory.md)、`scripts/benchmark-plugins.mjs` 与 `tests/contract/learning.test.mjs`。扩展原有两套界面的关闭、重开和查询旧报告用例。未改变产品运行逻辑。

## 6. 验证与实际结果

Windows x64 Node 24.14.1。`npm.cmd run build:ui` 成功，页面 1,246,433 字节。迁移前专项 70/70 通过。见[18 个独立工作进程和 18 个隔离页面样本](../evidence/2026-12-25-plugin-baseline.json)。0、100、1000 项目各有每项目 10 个作业。热读 p95 最高 37.37 ms。使用反馈后与未使用配对进程的空闲 RSS 差在 −0.58 至 +0.50 MiB，首次列表 6.62 至 28.73 ms。空库预览不落盘，一条合成报告库 12,288 字节。全部工作进程样本的网络和子进程观测计数为零。两套页面最大档首个筛选完成中位时间 Classic 1167.3 ms、Studio 1256.5 ms。

## 7. 限制与风险

进程采样覆盖工作进程接口和分享函数，未包含 Electron 全进程树。峰值取各观测点最大值，未覆盖采样间瞬时峰值。UI 使用独立浏览器、临时用户目录与绑定替身，读取真实项目中心合成数据。未操作真实账户、安装包、原生窗口或外部任务。单次读数会受调度和磁盘影响，不能据此承诺节省。

## 8. Git 提交与可复现实验

基线 `9d1c95768e162bf06d66224c85cb76bafc3b0a1f`，本轮未提交。使用当前工作区。构建后执行 `node scripts/benchmark-plugins.mjs`。每档轮换资源模式，对照组和使用组分别导入、冷读、预热 10 次并测 100 次。释放首页缓存后仅使用组运行反馈，显式 GC 后等待 500 ms。隔离浏览器另跑三轮并检查首页无完整快照或外部资源请求。

```powershell
node --test --test-concurrency=2 tests/backend/product-feedback.test.mjs tests/contract/learning.test.mjs tests/backend/skill-index.test.mjs tests/backend/task-workflows.test.mjs tests/contract/runtime-resources.test.mjs tests/contract/desktop.test.mjs tests/backend/objective-reservations.test.mjs tests/backend/center-control.test.mjs tests/backend/engine-drivers.test.mjs tests/backend/literature-evidence.test.mjs tests/backend/capability-profile.test.mjs tests/contract/project-center.test.mjs
```
