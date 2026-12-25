# 在 Ubuntu 为 C6 补齐按需 PDF 阅读环境

## 1. 修改动机

按[补充实施计划](../../context-delivery-plan.md)补齐 Ubuntu 24.04 WSL 之前跳过的 PDF 索引、原页生成与 MCP 回读。运行时不添加常驻进程或安装行为。

## 2. 原有问题

Windows 能用 Codex 自带的 Python。WSL 没有同一环境，文献专项初测 8 项中 6 通过、2 跳过，原跨平台专项 33 项中 31 项通过。旧实现依赖手动指定解释器或机器原有依赖。

## 3. 根因定位

在 WSL 核对 Python 3.12.3、venv、解释器来源和模块查找。系统 Python 缺少 pypdfium2 和 PIL。首次嵌套 shell 的导入命令因引号失效，用标准输入重查。系统 Python 的 pip 常规预演被发行版管理策略拒绝，改用只生成报告的预演确认存在对应平台预编译包。没有更改系统环境。

## 4. 方案与取舍

采用显式安装、独立虚拟环境和可重复的离线检查。能渲染的现有解释器优先复用，避免重复占用磁盘。显式配置失效时给出错误。安装仅在新建的专属目录执行，渲染正常后写就绪标记。已有缓存路径、普通启动与轮询不启动新阅读进程。无需将解释器、字体或 Python 依赖打包到主应用。

## 5. 核心模块

`scripts/setup-pdf.mjs` 和 `package.json` 提供 `setup:pdf`、`check:pdf`。`src/backend/pdf-runtime.mjs` 确定解释器，`pdf-reader.py` 检查 PDFium 与 Pillow，`literature-evidence.mjs` 在需要提取或渲染时使用该环境。`scripts/package-desktop.sh` 纳入安装脚本。`tests/backend/literature-evidence.test.mjs` 覆盖选择顺序、未完成安装、MCP 实际保存回执与 `ray_review` 的联动。

## 6. 验证与实际结果

Ubuntu 24.04 WSL 安装 pypdfium2 5.16.0 与 Pillow 13.0.0，当前用户环境约 47 MiB 磁盘。pip check 正常，新进程可离线渲染，重复安装复用原环境。桌面包、文献和任务上下文 31/31，独立检查、功率上界和优化 3/3。Windows 复用 Codex Python 的 pypdfium2 5.14.0、Pillow 13.0.0。合成文档实际读页、生成 PNG，内存 MCP 使用模拟模型。文献回执物理页 1，权限收回与改动文件后均不可用，未重复派单。Ubuntu 打包脚本通过 bash 语法检查。

WSL 另用临时目录按应用包相对位置复制入口、运行时选择器和 Python 阅读器。从项目目录外运行 `--check` 通过。临时 HOME 和空 PATH 下离线检查不会创建文件，安装失败清理本次目录，遇到已有同名目录会保留其中内容。

WSL 单页空白文档测试中，独立 Python 进程的峰值 RSS 分别为索引 19.17 MiB、渲染 39.55 MiB。两次进程均已退出。数字包含各自解释器的内存，仅适用于该输入，无法推断真实论文峰值或整个应用的占用。

Windows Node 24.14.1 运行 `npm.cmd run build:ui` 成功。`npm.cmd test` 共 477 项，474 通过、3 项 Unix 平台跳过、0 失败。WSL 已执行三项平台用例。追加命令行错误路径断言后，WSL 文献专项 9/9。两种开发记录检查与 `git diff --check` 通过。

## 7. 限制与风险

首次安装需可用的 Python、venv 和匹配平台的二进制包。旧版桌面安装包需显式指定解释器。未制作或发布新安装包，未使用真实论文、模型、GPU、macOS 设备或实际合作项目。可通过 `BRIDGE_PDF_PYTHON` 选择原解释器。进程被强制终止留下的未完成目录不会自动启用或覆盖。

## 8. Git 提交与可复现实验

内存样例使用 pypdfium2 的 `PdfDocument.new()` 和 `new_page(612,792)` 在临时目录保存一张空白页。在 Linux 以该虚拟环境的 Python 分别执行 `-I -X utf8 src/backend/pdf-reader.py index <文件>` 和 `-I -X utf8 src/backend/pdf-reader.py image <文件> 1 <输出PNG>`。父进程对每个进程单独调用 `os.wait4`，取 `ru_maxrss` 除以 1024。检查索引页数为一、PNG 文件头有效。

基线 `e99107df2940858f98dfea0752389c971aba8cd7`，本轮未提交。在 Ubuntu 24.04 WSL 的项目根目录执行 `npm run setup:pdf`、`npm run check:pdf`。另开进程运行 `node --test --test-concurrency=1 tests/backend/desktop-package.test.mjs tests/backend/literature-evidence.test.mjs tests/backend/task-context.test.mjs`，再执行 `node --test --test-name-pattern="power bound|isolated optimization|approved Web change" tests/backend/harness.test.mjs`。检查实际通过与跳过数。
