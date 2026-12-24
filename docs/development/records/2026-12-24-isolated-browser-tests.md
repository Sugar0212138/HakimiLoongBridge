# 为本机页面回归提供可选的 Chrome 进程内运行方式

## 1. 修改动机

[需求探索](2026-12-24-requirement-exploration.md)需要确认真实 DOM 中的文件选择、弹窗、控件可见性和不同窗口宽度。还需复核已有的主控选择器和看板，保留原断言。

## 2. 原有问题

当前 Windows 测试环境的 Chrome 图形子进程反复以 -1073741790 退出。首次 `npm.cmd test` 通过 408/413，原有 AGY 选择器失败、三项协作看板超时，另有线程租约临时目录清理 EBUSY。单独运行租约测试 3/3。仅限制到五个逻辑处理器后复测 409/413，仍有四项浏览器未通过。此时尚未增加两个新浏览器用例。

## 3. 根因定位

独立临时配置下 Chrome、Edge 和 Chrome for Testing 的图形进程均报错，修改临时目录也未消除错误。进程内直接请求 dump-dom 超时。单进程 Chrome for Testing 配合本机调试接口，在 1200 和 420 像素下均可运行真实页面脚本。图形进程不可用的底层系统原因无法确认。

## 4. 方案与取舍

不跳过浏览器断言。尝试编译临时测试启动器时被执行策略拒绝，改为复用仓库已有的 Node 浏览器测试工具，直接启动本机 Chrome。新增选项仅在显式指定时启用，默认保留原启动方式。测试仅打开本机合成页面或构建后的 Bridge 及模拟接口，使用独立临时配置、回环调试端口并关闭扩展。该选项只供本地测试，不应用于日常浏览或真实用户配置。

## 5. 核心模块

- `tests/fixtures/board-browser.mjs` 提取共用页面连接和清理，增加读取本机测试页面输出的函数，断线时拒绝等待中的调用。
- `tests/contract/agy-picker.test.mjs` 在显式选择进程内模式时用浏览器接口读取同一个页面的结果，保留原检查。
- `tests/contract/requirement-exploration.test.mjs` 覆盖两个视口，生成 PNG 样本，核对只发一次模型请求、选择撤销、编辑目标、创建和撤回工单及横向溢出。

## 6. 验证与实际结果

Windows，Node.js 24.14.1，Chrome for Testing 151.0.7922.71。原有选择器及看板浏览器测试 4/4，新增需求探索界面文件 5/5，包含两项真实无头浏览器测试和三项模拟 DOM 测试。

最终 `npm.cmd run build:ui` 成功，使用下述配置运行 `npm.cmd test`，415 项全部通过，耗时 68.30 秒，无失败、取消、跳过。

## 7. 限制与风险

单进程运行无法验证正常多进程隔离、GPU 加速和原生窗口交互。未接入模型、外部账户和真实项目。取消环境变量可恢复默认配置。出现超时应检查进程日志与输出，不能据此认定产品行为正确。

## 8. Git 提交与可复现实验

初稿完成时未提交，Git 基线为 `1bac5f9a6525e7ca3e04003d3110f2efd6369a4b`。实现与本记录一同提交，可用 `git log -1 --diff-filter=A --format=%H -- docs/development/records/2026-12-24-isolated-browser-tests.md` 定位。

在单独的 PowerShell 测试进程中执行。`BRIDGE_TEST_CHROME` 指向本机 Chrome for Testing 可执行文件，下面以已放入 PATH 的 chrome.exe 为例。使用五个逻辑处理器仅影响当前测试进程与后代。

```powershell
$env:BRIDGE_TEST_CHROME = (Get-Command chrome.exe).Source
$env:BRIDGE_TEST_CHROME_IN_PROCESS = "1"
[System.Diagnostics.Process]::GetCurrentProcess().ProcessorAffinity = 31
npm.cmd run build:ui
node --test tests/contract/requirement-exploration.test.mjs tests/contract/agy-picker.test.mjs tests/contract/collaboration.test.mjs
npm.cmd test
```
