# 历史回溯　首次加载 Snapshot 前同步窗口状态

## 1. 修改动机

桌面启动时顶栏应能显示已确认主控。即使窗口状态先返回，仍应能进入 AGY 并切换到 Gemini。

## 2. 原有问题

用户报告首次初始化出现未定义的 `snap`。发生问题的原始版本、时间、快捷方式参数和异常堆栈未随可见提交保存，无法确认当时的完整调用栈。

## 3. 根因定位

回看 `src/ui/app.ts` 的启动顺序，先取得窗口状态并应用，随后才请求首份 Snapshot，折叠启动还可能先取摘要。`studio.ts` 的 `syncDesktopState` 此时拿不到渲染函数的参数。现有回归测试在 `getSnapshot` 尚无值时调用它，随后给首份快照并检查顶栏。这是基于当前控制流的回溯。

## 4. 方案与取舍

让窗口同步仅依赖桌面状态，主控按钮由 `renderRail(snap)` 随已确认快照更新。提前制造假快照会增加切换状态不一致的机会。原修复作者实际讨论过的方案无法确认。

## 5. 核心模块

`src/ui/app.ts`、`src/ui/studio.ts`、`tests/contract/studio-first-snapshot.test.mjs`。页面通过构建脚本生成。

## 6. 验证与实际结果

2026-12-15 在 Node v24.14.1 中，测试编译并载入 Studio 源码，先同步窗口状态，再依次核对首份快照、只修改窗口状态和确认切换后的按钮。用例通过。未在用户原始快捷方式上重放历史异常。

## 7. 限制与风险

模拟 DOM 不能证明真实系统缩放、快捷方式、账户或 Chrome 状态。没有原始堆栈时，不把推断写成现场证据。

## 8. Git 提交与可复现实验

本次回溯基线 `b145c9c`，对应回归文件尚未提交，无法确认历史修复提交。`npm.cmd run build:ui` 后执行 `node --test --test-name-pattern='first Snapshot' tests/contract/studio-first-snapshot.test.mjs`。预期 AGY 选中，窗口状态事件不改主控，确认切换后 Gemini 选中。
