# HakimiLoong Bridge 0.4.0 桌面版

适用于 Apple Silicon Mac 和 Ubuntu 24.04 LTS x86_64 图形桌面。每个安装包都带有 Electron、Node.js 24.14.1、内置帮助和 Skill。安装 Bridge 不需要先安装开发工具链。

## macOS 13 或更新版本 · Apple Silicon

1. 下载 `HakimiLoongBridge-0.4.0-macOS-arm64.dmg`，用 `shasum -a 256` 核对文件与本次发布的 `SHA256SUMS`。
2. 打开磁盘映像，将 **HakimiLoong Bridge** 拖入「应用程序」，推出磁盘映像，从「应用程序」启动。
3. 本版仅做本地 ad hoc 签名，没有 Apple Developer ID 签名或公证。系统可能阻止首次打开。请先核对来源和摘要。若系统策略允许且你决定信任此版本，可参考 [Apple 的说明](https://support.apple.com/zh-cn/102445)在「系统设置 → 隐私与安全性」中确认。不要关闭系统安全保护。受管理设备请遵循组织策略。

## Ubuntu 24.04 LTS · x86_64

推荐下载 `HakimiLoongBridge-0.4.0-ubuntu-24.04-amd64.deb` 和 `SHA256SUMS`，在下载目录先核对摘要，成功后再安装。

```sh
sha256sum -c SHA256SUMS --ignore-missing
sudo apt install ./HakimiLoongBridge-0.4.0-ubuntu-24.04-amd64.deb
```

从应用菜单打开 HakimiLoong Bridge。安装包根据 [Ubuntu 24.04 的用户命名空间规则](https://documentation.ubuntu.com/release-notes/24.04/#unprivileged-user-namespace-restrictions)，为 `/opt/hakimiloong-bridge/hakimiloong-bridge` 提供专用 AppArmor 配置，以便 Chromium 使用沙箱。卸载可用 `sudo apt purge hakimiloong-bridge`，个人数据另行保留。

### 可选的 Linux 便携包

- **AppImage** 下载 `HakimiLoongBridge-0.4.0-linux-x86_64.AppImage`，执行 `chmod +x HakimiLoongBridge-0.4.0-linux-x86_64.AppImage` 后以普通用户运行 `./HakimiLoongBridge-0.4.0-linux-x86_64.AppImage`。需有可用的图形桌面、AppImage 挂载和 Chromium 沙箱支持。若系统限制用户命名空间或挂载，请优先使用上面的 deb 包。不要用 root 运行桌面应用。

## 首次使用

- 执行任务需另装并登录 Codex CLI。使用 AGY 主控时，另装并登录 AGY CLI。到「健康」检查识别结果。工作树功能还需要 Git。Bridge 不附带任何登录信息、API 密钥或模型额度。
- 数据默认保存在 `~/.gemini/antigravity/plugin_data/agy-codex-bridge`。升级前建议备份。若从源码版迁移，先退出旧进程，可用 `--data-dir` 指定原目录。不要让两个进程同时操作同一个数据目录。
- **可选 Gemini 网页** 使用标准 Google Chrome 配置。在托盘或菜单栏右键选择「安装或更新 Gemini 网页连接」，确认后在 `chrome://extensions` 开启开发者模式，加载 `~/.acbridge-gemini/extension`。操作仅为当前用户登记 `com.acbridge.gemini`。升级或移动应用后请重做这一步并重新加载扩展。网页登录、工具确认仍由本人完成。Web MCP 派单需要单独授权。参阅 [Gemini 接入说明](https://github.com/Sugar0212138/HakimiLoongBridge/blob/v0.4.0/docs/gemini-web-control.md)。
- 首版验证范围为原生架构上的打包、桌面启动、界面和后端通信，以及模拟 Chrome 的本机消息交互。AppImage 在自动化环境中解包试运行。未使用真实模型账户、真实网页登录或生产项目。
