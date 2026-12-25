# P04 独立开关、项目限制与在途文献任务

## 1. 修改动机

按工作需要开启 PDF 阅读、证据包和个人申请材料。支持为个别项目限制阅读，关闭后继续查看普通文本、授权记录和既有成果。

## 2. 原有问题

阅读器和证据组装在同一文件，主服务直接导入。档案数据校验和正文生成也在同一模块。只在启动 Python 前判断开关会遗漏已缓存的资料。若停用时先检查开关再查旧工单，重试不能取回原编号。

## 3. 根因定位

沿服务工单去重和预算锁、按页补读、档案导出凭据检查。模拟缺 Python、缓存命中、项目限制、同键重试和启停后使用旧预览。增加模块后，点击反馈启用立刻关闭管理页时，设置已写入但帮助按钮仍显示历史。原测试还会把另一行的状态当作反馈状态。

## 4. 方案与取舍

沿用[版本绑定与恢复决策](../../adr/2026-12-25-plugin-evidence.md)。Core 先查已有工单，新增任务才登记提供者版本，复核必须先于预算预留。阅读器控制新读和补读，独立的证据模块只通过声明的依赖选页。个人档案先核对来源和用途，按白名单挑选组合所需字段，随请求释放实例。设置返回后先更新帮助页，管理窗口关闭仍能同步结果。

## 5. 核心模块

`src/backend/plugin-runtime.mjs` 管理受理、版本和项目限制。`specialist-plugins.mjs`、`plugin-loaders.mjs` 与构建脚本登记三项能力。`literature-evidence.mjs`、`pdf-pages.mjs`、`pdf-sections.mjs`、`evidence-pack.mjs`、`project-reader.mjs`、`job-service.mjs` 和 `src/shared/schemas.mjs` 分开来源、读取、组合和旧回执解析。`capability-profile.mjs`、`profile-materials.mjs` 与 `application-materials.mjs` 隔离档案和正文。桌面工作进程、`desktop-plugins.mjs`、`extensions.ts`、`capability-profile.ts`、样式和[手册](../../user-manual.md)增加项目限制和状态说明。

## 6. 验证与实际结果

Windows x64 Node 24.14.1。首轮专项 39/41，两套界面在重启用后等待旧报告超时。修正管理页关闭时的异步回调，测试按扩展 ID 定位并明确在点击后立即关窗，复跑 41/41。增加两套界面切换项目、限制 PDF 和联动依赖的检查，复跑 41/41。用临时目录验证重试取回同一工单、同键变更冲突、停用不增加工单、已受理版本可继续、项目限制和不兼容版本拒绝、恢复后原页一致。档案停用期间可以读取原贡献和草稿，重新启用不恢复旧导出凭据。

[项目与合成文献采样](../evidence/2026-12-25-plugin-specialists.json)中，18 个独立工作进程的首页热查询 p95 最高 32.50 ms，普通首页与反馈均未加载三个专业实现。使用反馈与未使用反馈配对的最大空闲 RSS 差 2.70 MiB，相对 P01 对应使用组的最大增量 1.07 MiB。18 个隔离浏览器样本中，六组首屏中位数均未超过 P01。页面共 1,253,427 字节。

另测三对只用于文献的独立进程。关闭组无阅读器加载、无子进程。启用组用两页合成 PDF 读取第二节和原图，每次首次生成启动两个本机 Python 进程，30 次缓存补读未再启动进程，结束无存活子进程句柄。生成 629.30 至 774.55 ms，热读 p95 最高 8.95 ms。主进程空闲 RSS 的最大配对增量为 5.61 MiB。

`npm.cmd run build:ui` 成功。`npm.cmd test` 共 560 项，557 项通过，0 项失败。Windows 下 3 个打包 Node、用户级原生宿主和 Unix 套接字用例按平台跳过。测试父进程使用处理器掩码 15。

## 7. 限制与风险

实测内存只含 Node 采样进程，未测 Python 峰值或整机长跑。已有证据工单和只读测试使用模拟任务或本机缓存，没有调用真实模型。用户修改项目权限不会撤回已交付内容。已保存的旧工单没有新版提供者字段，沿用原流程并检查当前可用性。缺旧版本时不换版本代执行，进一步的安装和回滚在 P07 验收。项目限制目前适用于文献功能。

## 8. Git 提交与可复现实验

基线 `9d1c95768e162bf06d66224c85cb76bafc3b0a1f`，本轮未提交。文献资源试验需要已有的本机 Python 阅读器。合成材料见 `tests/fixtures/sample-pdf.mjs`，无外部下载。每组预热 10 次再测 20 次缓存读，显式 GC 后等待 500 ms。

```powershell
npm.cmd run build:ui
node --test --test-concurrency=2 tests/backend/literature-evidence.test.mjs tests/backend/capability-profile.test.mjs tests/backend/plugin-runtime.test.mjs tests/backend/plugin-feedback.test.mjs tests/contract/extensions.test.mjs tests/contract/capability-profile.test.mjs tests/contract/help.test.mjs
node scripts/benchmark-plugin-documents.mjs
node scripts/benchmark-plugins.mjs
```
