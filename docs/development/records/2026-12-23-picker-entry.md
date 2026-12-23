# B01 在已打开的主控菜单复现一次模型列表更新丢失

## 1. 修改动机

从用户能操作的选择器验证新模型。两个桌面界面都要保留输入，网页菜单需独立核对锁定项及发送次数。

## 2. 原有问题

单独调用选择器函数不能发现快照送达前后的问题。已有[网页通道用例](2026-12-23-gemini-model-menu.md)和[模拟进程用例](2026-12-23-agy-model-refresh.md)覆盖各自的接口，未检查同一菜单上的中断和恢复。

## 3. 根因定位

用真实解析器读取旧 Neon 和新 Neon、Helium 两组模拟输出。只在临时桌面接口替身丢掉第一次刷新结果。后端已经有两个 ID，已打开的菜单仍只有 Neon，断言准确抛出 `stale open model selector`。

## 4. 方案与取舍

在同一个已挂载控件上恢复通信。选择无界面 Chrome 和临时配置目录，可直接检查构建产物且无需修改用户会话或生产事件处理。

## 5. 核心模块

`tests/contract/agy-picker.test.mjs` 加载本地构建页，检查刷新按钮、系列、档位、草稿和意外调用。复用网页通道、选择器与 AGY 进程测试。工单对照见[入口证据记录](2026-12-23-requirement-evidence.md)。

## 6. 验证与实际结果

Windows 无界面 Chrome，构建后首次浏览器测试通过。Studio、Classic 两次刷新中分别得到旧、新名单，恢复后均选中 `gemini-helium-high`，独立草稿 `test draft` 保留。两次测试均无意外工具调用。完整回归结果见同批工单记录。

## 7. 限制与风险

浏览器测试采用模拟桌面接口，实际命令行参数由独立进程替身检查。未操作已登录网页、真实 AGY 服务或 Electron 会话。未安装 Chrome 时该测试会注明跳过，不能据此验收。回退可单独移除新增用例。

## 8. Git 提交与可复现实验

Git 基线 `b145c9c5614e80d8bd81c9d4f5dcddc91559b67b`，本轮未提交。执行 `npm.cmd run build:ui` 后运行 `node --test --test-name-pattern="open AGY|web model|model discovery" tests/contract/agy-picker.test.mjs tests/contract/agy-models.test.mjs tests/backend/gemini-web.test.mjs tests/backend/overseer-manager.test.mjs`。需要时用 `BRIDGE_TEST_CHROME` 指向本机可信浏览器。
