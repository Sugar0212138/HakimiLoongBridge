# 按 AGY 实际模型列表刷新主控选择器和推理档位

## 1. 修改动机

在 Studio 和 Classic 选择 AGY 实际提供的 Gemini 模型与推理档位。需要时可立即查看最新列表，保留输入区草稿和已选模型 ID。

## 2. 原有问题

内置列表没有 Helium、Carbon Low 和 Hydrogen 的两个档位。AGY 处于缓存期时，普通快照不会重新查询。首次异步结果到达后，保持输入区的 Classic 和已打开的 Studio 弹窗可能继续显示先前列表。

## 3. 根因定位

本机 AGY CLI 1.5.32 在沙箱内无法写日志、识别登录或联网。获准在沙箱外只查询 `agy models`，实际返回 23 项，包括 `gemini-helium-{low,medium,high,xhigh}`。命令耗时约 8 秒，接近原超时阈值，无法确认用户曾触发超时。制表符输出与原解析器兼容。复现了旧缓存返回 Neon、内置列表无 Helium。代码检查发现 Classic 复用输入区时提前返回，Studio 监听器捕获了弹窗打开时的列表。

## 4. 方案与取舍

继续优先使用 CLI 列表，只有列表为空时才使用内置项。保留 15 分钟后台缓存，增加用户主动刷新，不让常规快照等待 CLI。命令超时调整为 20 秒，同一代理合并在途请求，查询失败保留原列表并在后台退避 30 秒。只重填已挂载的下拉框，保留选中 ID。沿用[桌面增量快照](2026-12-14-resources.md)和[被动读取约定](2026-12-15-passive-usage.md)。

## 5. 核心模块

`src/backend/app-service.mjs` 增加 app_get_snapshot 的可选 refresh_models 参数，限 AGY 主控。`src/backend/overseer-manager.mjs` 管理发现、超时与缓存。`src/ui/model-presets.ts` 维护内置项及两种界面共用的选择器。`src/ui/app.ts`、`studio.ts` 和 `index.html` 接入刷新操作，更新[离线手册](../../user-manual.md)。

## 6. 验证与实际结果

Windows，Node v24.14.1。初测三项失败，分别为旧缓存、Helium 缺失、共用选择器尚未导出。修复后四项定向测试通过。使用临时数据目录、模拟 CLI 输出和模拟控件，核对请求合并、失败保留、Gemini 主控阻止查询、档位排序、动态替换以及 --model 参数。UI 构建通过。真实 CLI 只查询了模型列表。

另用独立临时配置的无界面 Chrome 加载构建后的界面，模拟桌面接口。沙箱内 GPU 进程无法启动，获准在沙箱外离线复测。Studio 和 Classic 分别从 Helium Low 刷新一次，选择新增的合成系列 Future，均保留 Low 和输入框草稿。未启动真实 Electron 工作会话。

与[网页模型修复](2026-12-23-gemini-model-menu.md)一起运行 `npm.cmd run build:ui` 成功。共享工作区首次 `npm.cmd test` 通过 348/349，唯一失败为记录检查。修正本轮两条未双向关联的 ADR 链接，改为引用对应的历史记录。复测通过 349/350，新增用例来自并行工作。此时 `records:check -- --since` 和 `--base HEAD` 仅报告并行工作流 ADR 缺少索引及两份记录等 4 项问题。未修改他人的 ADR。在临时副本排除该未完成的 ADR 后，调用 checkRecords 核对 45 篇记录和 12 篇 ADR，零问题。

## 7. 限制与风险

实际可用项受登录和服务配置影响。内置列表和旧会话保留的 ID 不保证账号可用。刷新失败时检查 CLI 登录与代理再重试。未向真实模型发消息，未验证服务端执行结果。

## 8. Git 提交与可复现实验

未提交，创建记录时的 Git 基线为 b145c9c5614e80d8bd81c9d4f5dcddc91559b67b。

运行 `node --test --test-name-pattern="AGY model refresh|AGY fallback|open AGY|model discovery" tests/backend/app-service.test.mjs tests/backend/overseer-manager.test.mjs tests/contract/agy-models.test.mjs`。预期实时列表替换内置项，低档切换到新系列时保留可用的低档，模拟发送使用精确的 gemini-helium-high。
