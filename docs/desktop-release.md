# HakimiLoong Bridge 0.5.0 桌面版

适用于 Apple Silicon Mac 和 Ubuntu 24.04 LTS x86_64 图形桌面。每个安装包都带有 Electron、Node.js 24.14.1、内置帮助和 Skill。安装 Bridge 不需要先安装开发工具链。

## 本版新增

- 项目中心汇总本机和远程项目、进行中的任务及待处理事项。可按授权核对远程状态、日志和交接记录。
- 并行开发与跨工作区协作支持按任务分工、独立检查和结果复核。
- 个人记忆、产品反馈与能力档案分别管理。可按岗位整理经你确认的贡献证据。
- 按 `F1` 打开「扩展管理」，可选择组合配置、导入或回滚官方规则包、查看外部纯文本核对清单。停用主控或执行器后，已有作业仍保留监督和回执。

升级前请退出旧版并备份数据目录。升级后若使用 Gemini 网页，请重新登记本机连接并重载 Chrome 扩展。详见[使用手册](https://github.com/Sugar0212138/HakimiLoongBridge/blob/v0.5.0/docs/user-manual.md)。

## macOS 13 或更新版本 · Apple Silicon

1. 下载 `HakimiLoongBridge-0.5.0-macOS-arm64.dmg`，用 `shasum -a 256` 核对文件与本次发布的 `SHA256SUMS`。
2. 打开磁盘映像，将 **HakimiLoong Bridge** 拖入「应用程序」，推出磁盘映像，从「应用程序」启动。
3. 本版仅做本地 ad hoc 签名，没有 Apple Developer ID 签名或公证。系统可能阻止首次打开。请先核对来源和摘要。若系统策略允许且你决定信任此版本，可参考 [Apple 的说明](https://support.apple.com/zh-cn/102445)在「系统设置 → 隐私与安全性」中确认。不要关闭系统安全保护。受管理设备请遵循组织策略。

## Ubuntu 24.04 LTS · x86_64

推荐下载 `HakimiLoongBridge-0.5.0-ubuntu-24.04-amd64.deb` 和 `SHA256SUMS`，在下载目录先核对摘要，成功后再安装。

```sh
sha256sum -c SHA256SUMS --ignore-missing
sudo apt install ./HakimiLoongBridge-0.5.0-ubuntu-24.04-amd64.deb
```

从应用菜单打开 HakimiLoong Bridge。安装包根据 [Ubuntu 24.04 的用户命名空间规则](https://documentation.ubuntu.com/release-notes/24.04/#unprivileged-user-namespace-restrictions)，为 `/opt/hakimiloong-bridge/hakimiloong-bridge` 提供专用 AppArmor 配置，以便 Chromium 使用沙箱。卸载可用 `sudo apt purge hakimiloong-bridge`，个人数据另行保留。

## 测试范围

Ubuntu 包在 24.04 构建机上用 apt 安装、启动和卸载。Mac 包使用原生 ARM64 版 Electron 和 Node。构建时挂载 DMG，核对主程序、辅助进程、框架及 Node 的架构和签名。在 Intel Mac 上启动同版本的对照包，比对两个应用的代码、界面和依赖文件。该检查没有覆盖 Apple Silicon 实机启动和首次下载后的系统安全提示。

## 首次使用

官方离线规则包位于应用资源目录下的 `app/packages/official`，清单示例位于 `app/packages/examples/paper.checklist.json`。也可从[本版文件目录](https://github.com/Sugar0212138/HakimiLoongBridge/tree/v0.5.0/packages)单独获取。导入前请核对版本和内容。

- 执行任务需另装并登录 Codex CLI。使用 AGY 主控时，另装并登录 AGY CLI。到「健康」检查识别结果。工作树功能还需要 Git。Bridge 不附带任何登录信息、API 密钥或模型额度。
- 数据默认保存在 `~/.gemini/antigravity/plugin_data/agy-codex-bridge`。升级前建议备份。若从源码版迁移，先退出旧进程，可用 `--data-dir` 指定原目录。不要让两个进程同时操作同一个数据目录。
- **可选 Gemini 网页** 使用标准 Google Chrome 配置。在托盘或菜单栏右键选择「安装或更新 Gemini 网页连接」，确认后在 `chrome://extensions` 开启开发者模式，加载 `~/.acbridge-gemini/extension`。操作仅为当前用户登记 `com.acbridge.gemini`。升级或移动应用后请重做这一步并重新加载扩展。网页登录、工具确认仍由本人完成。Web MCP 派单需要单独授权。参阅 [Gemini 接入说明](https://github.com/Sugar0212138/HakimiLoongBridge/blob/v0.5.0/docs/gemini-web-control.md)。
- 自动化测试使用临时数据目录和模拟 Chrome 的本机消息交互。未使用真实模型账户、真实网页登录或生产项目。

## 可选 PDF 阅读器

在实际运行 Bridge 后端的系统上配置一次。Windows、WSL 和独立服务器各自使用本机环境。普通聊天与代码任务无需安装阅读器。源码版从项目根目录运行以下命令。

```sh
npm run setup:pdf
npm run check:pdf
```

在 Windows PowerShell 可将 `npm` 换成 `npm.cmd`。Ubuntu 24.04 需具备 Python 3 和 `python3-venv`，如缺失可用 `sudo apt install python3-venv`。用普通用户运行 Bridge 和安装脚本。安装命令优先复用能正常渲染的 Python，缺少依赖时在 `~/.local/share/agy-codex-bridge/pdf-reader/` 中创建版本独立的虚拟环境，从 PyPI 获取预编译的 pypdfium2 与 Pillow。无需激活环境。离线检查会在内存中渲染一页空白 PDF，并报告组件版本及解释器来源。

显式设置的 `BRIDGE_PDF_PYTHON` 始终优先，指向 Python 可执行文件。设置后两条命令都只检查指定解释器。未设置时依次查找已完成安装的 Bridge 环境、Codex 自带的 Python 和系统 Python。安装中断后如同名目录已存在，先核对是否还有安装进程及目录归属。脚本不会覆盖已有目录。

从本次改动构建的安装包也包含安装脚本，可在应用资源目录执行 `bin/node app/scripts/setup-pdf.mjs`，追加 `--check` 仅做检查。Ubuntu 资源目录是 `/opt/hakimiloong-bridge/resources`，macOS 在应用包内的 `Contents/Resources`。已发布的旧安装包没有该脚本，可通过 `BRIDGE_PDF_PYTHON` 使用准备好的解释器。
