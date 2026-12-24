# Apple Silicon 和 Linux 桌面安装包与发布核对

## 1. 修改动机

用户希望从 GitHub 下载可独立打开的本地桌面程序，使用原有项目管理、主控和工单流程。

## 2. 原有问题

仓库只提供运行源码和 Windows 快捷方式。移到只读安装位置后，默认数据路径不可写，重命名的 Electron 还可能被当成后端 Node。

## 3. 根因定位

跟踪 main、window-state 与 desktop-security，确认资源解析基于仓库目录，数据会选取同级目录，worker 需要能加载 SQLite 的真实 Node。核对现有发布标签和工作流，未发现现成安装包流程。

## 4. 方案与取舍

按[独立桌面运行时决策](../../adr/2026-12-24-desktop-distribution.md)选原生构建并内置 Node。保留源码方式，安装版单独设置数据与命令路径。用独立桌面配置从安装文件试运行后再发版。

## 5. 核心模块

`src/desktop/main.mjs`、`packaged.mjs` 设置运行时和窗口恢复。`scripts/package-desktop.sh` 与 `scripts/smoke-desktop.mjs` 创建和试启动安装包。`.github/workflows/desktop-release.yml` 做预检和标签发布。统一版本号，README 和[安装说明](../../desktop-release.md)标明支持范围。Chrome 通道见[单独记录](2026-12-24-gemini-unix.md)。

## 6. 验证与实际结果

本地 UI 构建成功。Windows 专项在 desktop.test.mjs 退出清理目录时出现 EPERM，改为异步有限重试，保留原断言。Ubuntu 24.04 的 WSL 环境下打包及需求探索专项 10/10。首次提交用于两平台构建预检，产物验收和发布状态以对应 Actions 运行结果为准。

本地第一轮全量回归时索引先于记录落盘，记录校验失败。补齐文档后 Windows 全量复测 419 项，416 通过，3 个 Unix 专项按平台跳过。三项均已在 Ubuntu 通过。[首次预检](https://github.com/Sugar0212138/HakimiLoongBridge/actions/runs/51584549459)的 macOS 构建步骤退出 1，公开注释未标明具体环节。增加失败阶段与有限日志尾部提示，保留试启动检查。调整 deb 压缩等级，退出时清理本次打包的临时目录。

首轮与[第二轮](https://github.com/Sugar0212138/HakimiLoongBridge/actions/runs/51585022716)的 Ubuntu 22.04 均通过打包与运行检查。第二轮 macOS 15 等待可用的 arm64 构建机，同时用 macOS 26 的 Apple Silicon 构建机复测，继续检查目标架构。用户名下 Chrome 的安装与移除说明及双轮握手测试同批更新。

用户选定 Ubuntu 24.04 LTS 后，将构建与运行验证切换到该版本。核对本地 Noble 软件源，改用 t64 库名。按 [Ubuntu 说明](https://documentation.ubuntu.com/release-notes/24.04/)只为安装路径配置 userns，去掉 setuid 位。WSL 24.04 的 apparmor_parser 离线解析、维护脚本语法和工作流 YAML 检查通过。WSL 无该内核接口，不能据此确认强制策略。CI 以 apt 安装、从 /opt 启动、清除包并检查配置移除，再试运行解包的 AppImage。

[Ubuntu 首轮 24.04 预检](https://github.com/Sugar0212138/HakimiLoongBridge/actions/runs/51587298081)打包成功，安装验收阶段退出 1。将该段拆至 `scripts/test-ubuntu-desktop.sh`，只在托管的临时环境安装并卸载，记录失败行。Apple Silicon 资源排队期间用独立诊断分支在 Intel Mac 检查相同打包步骤。诊断用的 Intel 包不上传，正式标签仍要求 Mac 架构为 ARM64。

[诊断结果](https://github.com/Sugar0212138/HakimiLoongBridge/actions/runs/51588002678/job/159446085721)显示 24.04 的 deb 安装、试运行和卸载均已通过。失败位置为解包的 AppImage，Chromium 在缺少可用沙箱时退出。Ubuntu 目标只提供可按路径配置的 deb，撤下 AppImage 并移除相应的运行时复制分支。没有放宽系统限制。

[Intel Mac 的启动错误](https://github.com/Sugar0212138/HakimiLoongBridge/actions/runs/51588002678/job/159446086318)为 `spawn node ENOENT`，数据目录也落在 Resources。核对 [Electron 45.6.1 的 IsPackaged](https://github.com/electron/electron/blob/v45.6.1/shell/browser/api/electron_api_app.cc#L904)，原脚本只改了外层名称，内部主程序仍叫 Electron，未进入安装版配置。改为同时设置主程序、辅助进程与对应 plist。第一轮 ARM 失败是否同因无法确认。

`022d444` 的[双平台复测](https://github.com/Sugar0212138/HakimiLoongBridge/actions/runs/51588668374)通过 Ubuntu 24.04 安装与 Intel Mac 启动。Windows 全量回归再次通过 416 项，Unix 专项 3 项在 WSL 中通过。前两次 ARM64 重试均因构建机未接单结束。按[补充决策](../../adr/2026-12-24-arm64-package-checks.md)增加跨架构构建核验，仅发布 ARM64 映像。

[跨架构构建](https://github.com/Sugar0212138/HakimiLoongBridge/actions/runs/51589283499)在 `6662f2a` 两端通过，已生成 ARM64 DMG 与 amd64 deb。DMG 挂载、签名、ARM64 架构与两份应用目录比对均通过，实际启动的是 Intel 对照包。Ubuntu 安装、试启动与卸载通过。Windows 再次构建 UI 并完成 419 项全量测试，416 通过、3 项按平台跳过，WSL Ubuntu 24.04 专项 10/10。另核对工作流 YAML 与六段 shell 语法。为避免标签发布时重新构建，改为取回相同提交的成功构建产物。

## 7. 限制与风险

仅针对 macOS arm64 与 Ubuntu 24.04 LTS x86_64。ad hoc 签名不能代替 Apple 开发者签名和公证。不同桌面托盘行为需要实机复核。真实模型、用户项目和账户不参与自动验收。

## 8. Git 提交与可复现实验

基线 `2e13f252816b2e6e6da37e46cd2ad1f98ec44adf`。`a28c36a` 引入桌面包，`0db738d` 与 `5730c5d` 补充诊断和回归，`96ecc51` 切到 Ubuntu 24.04，`c6e9d1a` 细分安装验证，`022d444` 修复 Mac 运行时选择并移除 AppImage，`6662f2a` 增加 ARM64 架构、签名与跨包内容检查。

在原生环境按工作流安装 Node 24.14.1 与系统库，执行 `npm ci --ignore-scripts --registry=https://registry.npmjs.org --replace-registry-host=always`、`npm run build:ui` 与 `node --test tests/backend/desktop-package.test.mjs tests/backend/requirement-exploration.test.mjs`。手动触发用于 ARM64 预检。推送 `release/desktop-<版本号>` 生成候选文件，在构建通过且文件仍处于五天保留期内，发布同一提交的 `v<版本号>` 标签。标签作业核对推送分支、工作流、成功状态和完整提交号，直接发布这次验收的文件。核对 DMG、deb 和 SHA256SUMS。
