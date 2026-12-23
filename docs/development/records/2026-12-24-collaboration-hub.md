# 单台托管共享看板、一次性邀请与本人多设备配对

## 1. 修改动机

同一目标最初可以由一人离线维护。协作开始后，设备需要区分新成员加入与原成员换电脑，同一个人跨设备仍能接续分工。不同成员共用电脑时各自使用独立系统账户和 Bridge 数据目录。

## 2. 原有问题

会话黑板和本机 Agent 分工都没有人的登录凭据、设备配对、单独的共享范围或撤权操作。复制整个数据目录会一同复制账号相关状态、工单和授权。

## 3. 根因定位

核对 `board-store.mjs` 按会话取黑板，`team.mjs` 以本机服务和项目目录协调角色，`job-daemon.mjs` 与 `http-mcp.mjs` 面向本机控制或已有的调用方授权。把其中任一入口当作远程成员服务都会混淆身份和权限。

## 4. 方案与取舍

每张看板用独立文件和单一写入锁。托管者直接读写，不启服务也能用。打开监听只服务一个看板，跨电脑使用 HTTPS 或受信任的隧道。独立服务与桌面共用同一份本机数据。外部调用只接收严格的看板命令。项目注册和 Agent 操作由本机桌面另行处理。 见 [ADR](../../adr/2026-12-24-collaboration-hub.md)。

## 5. 核心模块

`src/backend/collaboration-room.mjs` 用成员与设备分开的身份签发邀请，保存随机凭据的摘要，按当前设备检查权限，写锁内再次检查。`collaboration-hub.mjs` 限定端点、协议、连接和消息大小。`collaboration.mjs` 按项目登记保存私有设备凭据、处理连接和关闭。`src/desktop/backend-worker.mjs` 退出时关闭桌面监听。`scripts/collaboration.mjs` 和 `package.json` 提供独立命令，操作见[使用指南](../../bridge-collaboration.md)。

## 6. 验证与实际结果

Windows、Node.js 24.14.1。初版运行 `node --test tests/backend/collaboration*.test.mjs tests/contract/collaboration.test.mjs` 的 16 项均通过。三个独立数据目录在回环网络中完成加入、同人配对、撤权与重连。最初在重试加入时接受原邀请码及相同设备摘要。复核后改成严格单次消费，先以本机已保存的设备密钥核对是否加入。新增回环转发测试，在服务端写入后主动丢弃加入回执。原设备重试仅发起同步，获得原身份且版本不变，已用码连同原摘要重放、换设备重放、过期及取消均被拒。修订后 14 项协作后端测试通过。桌面工作进程的启动、端口冲突、停止、恢复和关闭均通过。`collaboration-https.test.mjs` 用 OpenSSL 临时证书启动独立 Node 服务和客户端子进程，默认不信任时连接失败，仅测试子进程信任后完成 HTTPS 加入和读取。还检查了错误路由、跨看板、浏览器 Origin、超大请求、非回环明文监听与跳转拒绝。没有对外监听。

独立回环客户端在实际 Node HTTP 和 HTTPS 服务上完成网络验证。服务端只保存密钥摘要。修改加入恢复策略后重新构建并执行 `npm.cmd test`，14 个协作后端用例与 3 个浏览器用例均通过。两种记录核对方式均报告 72 篇记录和 22 篇 ADR，0 个问题。

## 7. 限制与风险

信任托管者和设备所在的系统账户。数据文件没有应用层加密，需保护个人数据目录。服务离线时远端写入暂停。没有在两台物理电脑、真实外网、反向代理或 SSH 隧道验证。托管机失效不会自动切换。停监听不会删除数据，旧版忽略新增文件。撤权无法收回已读内容。

## 8. Git 提交与可复现实验

Git 基线 `c394814123d8a3500e0fed49e119812492ff9b01`，初稿完成时看板实现尚未提交。开发期间 HEAD 前进到 `6dd4d35d495bc8782a92eab25d11b6fdaefb47cf`，该提交只补记原有的 Goal 设计验证，未包含看板。看板实现与本记录一同提交，可用 `git log -1 --diff-filter=A --format=%H -- docs/development/records/2026-12-24-collaboration-hub.md` 定位。

执行 `npm.cmd run --silent collaboration -- --help` 和 `node --test tests/backend/collaboration-https.test.mjs tests/backend/collaboration-room.test.mjs tests/backend/collaboration.test.mjs`。在临时目录建立一个房间，给新成员和本人设备分别发码。确认本人两端成员 ID 相同且设备 ID 不同，撤销任意非托管端后它无法读取旧版本或继续写入。
