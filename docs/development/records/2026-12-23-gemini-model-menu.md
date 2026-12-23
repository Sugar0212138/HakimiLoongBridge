# Gemini 网页模型菜单识别 Helium 和新增选项

## 1. 修改动机

在 Bridge 已绑定的 Gemini 网页对话里读取新菜单，选择 Helium 后从原页确认结果。模型操作不能发送消息、修改草稿或代点授权。

## 2. 原有问题

扩展 4.2.19 只识别固定名称。新名称不会出现在列表里。旧逻辑还会把说明文字中的已知模型名算作选项，导致同名的真实选项消失。

## 3. 根因定位

[Google 电脑端模型说明](https://support.google.com/gemini/answer/18648722?co=GENIE.Platform%3DDesktop&hl=zh-Hans)列出 Helium。原 page.js 正则中没有该名称。给模拟菜单加入 Helium、Neon、带模型标记的新标题和说明行含 Neon 的帮助按钮，修复前列表只剩「自动」。实际账号的 DOM 和具体漏项无法确认。

## 4. 方案与取舍

只补一个名称无法处理后续带模型标记的新条目。接受所有按钮又可能把操作项当成模型。优先取明确标题或首行，按模型标记或单选语义识别新名称，普通按钮保留已知名称兜底。思考级别单独识别。剔除锁定、升级、授权、禁用和重名项。按原绑定和实时菜单再次检查唯一性，切换后核对选中标记或触发按钮。沿用[网页通道约束](2026-12-15-web-channel-history.md)。

## 5. 核心模块

扩展 `chrome/gemini/page.js` 解析和复核选项。`chrome/gemini/manifest.json` 版本升至 4.2.20，以便 Worker 发现旧页面脚本。沿用 model_menu 消息结构。同步[网页说明](../../gemini-web-control.md)及[离线手册](../../user-manual.md)。

## 6. 验证与实际结果

Windows，Node v24.14.1。模拟扩展、Worker 和临时桌面通道的两项模型测试首次一项通过、一项失败，补丁后两项通过。覆盖短名、全名、说明行、菜单更新、重复和不可用项、授权卡、切换未生效、草稿保留及零发送。UI 构建通过。

另用临时配置的无界面 Chrome 加载本地构造页，替换扩展消息接口和页面地址，执行实际 page.js。沙箱内 GPU 进程无法启动，获准在沙箱外离线复测。可读取 Auto、Gemini 4 Helium 和合成名称 Orbit，切换 Helium 后复核成功，锁定的 Carbon 被拒绝。模型点击一次，发送零次。全套回归与记录校验结果见[同轮 AGY 记录](2026-12-23-agy-model-refresh.md)。

## 7. 限制与风险

没有在已登录的 Gemini 标签页切换模型。未知的无标记普通按钮、同名条目和菜单结构变化仍可能需要用户在原页核对。更新时先保存网页草稿，重新加载扩展并刷新标签页。

## 8. Git 提交与可复现实验

未提交，创建记录时的 Git 基线为 b145c9c5614e80d8bd81c9d4f5dcddc91559b67b。

运行 `node --test --test-name-pattern="web model" tests/backend/gemini-web.test.mjs`。在构造菜单中确认 Helium 及带标记的合成选项能切换，过期名称不能触发点击，未确认的切换返回错误。
