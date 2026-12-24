# macOS 和 Linux 的 Gemini 本机连接

## 1. 修改动机

桌面安装后需要继续使用现有 Chrome 扩展与同轮回复机制。

## 2. 原有问题

原连接仅在 Windows 下启动，依赖命名管道、C# 可执行文件和注册表。其他平台缺乏可供 Chrome 连接的地址。

## 3. 根因定位

核对 GeminiChannel.listen、扩展清单和安装脚本，确认未启动管道时无法收到扩展的 hello。扩展现有帧可以直接由本机套接字承载。

## 4. 方案与取舍

沿用[桌面分发决策](../../adr/2026-12-24-desktop-distribution.md)。选择当前用户独占目录和 Unix 套接字。只有用户通过托盘确认才登记 Chrome 主机和复制扩展。Ubuntu 24.04 预检后取消便携包，统一用符号链接指向已安装的 Node，避免复制运行时。

## 5. 核心模块

`src/desktop/gemini-unix.mjs` 处理目录、套接字和安装。`gemini-host.mjs` 校验扩展来源并原样转发。`gemini-channel.mjs` 复用现有解帧和状态机，主进程提供安装入口。

## 6. 验证与实际结果

Ubuntu 24.04 WSL 隔离运行 `node --test tests/backend/desktop-package.test.mjs` 所含四例通过。由扩展公钥计算来源，模拟独立 Native Messaging 进程交换 ping 与 pong，核对错误来源被拒绝、重复安装和普通文件保护。未使用用户 Chrome 配置。

补充实测使用真实 GeminiChannel 和原生主机，仅模拟 Chrome 一端，连续两轮 hello、ping、pong 和断开均通过，随即纳入回归。还检查了权限过宽的套接字目录。安装和移除路径见[网页接入说明](../../gemini-web-control.md)。

## 7. 限制与风险

面向标准 Google Chrome 用户配置。目录权限无法抵御同一账户下恶意程序。未验证其他浏览器、系统托盘缺失、网页改版或真实登录。移动程序后需重新登记，卸载时按说明清理本用户的注册和主机。

## 8. Git 提交与可复现实验

基线 `2e13f252816b2e6e6da37e46cd2ad1f98ec44adf`。`a28c36a` 引入用户级连接和安装入口，`5730c5d` 加入双轮握手测试，`022d444` 统一运行时链接。使用临时 HOME 执行以上测试，确认连接不涉及公网。见[桌面安装包记录](2026-12-24-desktop-packages.md)。
