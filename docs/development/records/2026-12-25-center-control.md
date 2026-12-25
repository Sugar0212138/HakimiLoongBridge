# N05 原作业接管与跨设备交接草稿

## 1. 修改动机

换机后先弄清任务、决定和在途执行，必要时对原编号接管。查看、控制和发送消息需分别确认。

## 2. 原有问题

原工作区已有接管代次和私件，首页没有到原作业的操作路径。直接同步提示词、浏览器状态或在新机器重开作业会造成泄露或重复执行。

## 3. 根因定位

沿着 `workspace-jobs.mjs` 的 `take` 与 `cancel` 检查执行端锁、授权、所有者和代次。当前节点协议没有按用户核验原生聊天的会话访问凭据，无法仅凭项目名称或作业编号确认原会话。

## 4. 方案与取舍

沿用[原执行端确认](../../adr/2026-12-25-project-center.md)，增加目录入口的独立控制许可，保留节点自身的执行、模型和代次限制。在节点锁内复核原编号。超时只刷新摘要，取消待确认与已停止分开。分享范围限管理员选择的决定、下一步和原始执行标识，预览与建草稿之间再次检查。原生会话不可验证时仅走新对话草稿。

## 5. 核心模块

`workspace-node.mjs`、`workspace-service.mjs` 和 `center-devices.mjs` 处理授权、回执和交接。`center-locations.mjs`、`project-center.mjs` 与 `src/ui/project-center.ts`、`app.ts`、`studio.ts`、`center-devices.ts` 处理受限入口及草稿。

## 6. 验证与实际结果

Windows 使用两个临时客户端、同一回环节点及一条合成运行记录。并发接管只有一次成功，新客户端不依赖先前响应重新查询，原端新旧代次均不能直接取消，取消重试被拒。没有启动新作业。两套隔离浏览器确认仅生成主控草稿。构建与项目中心专项 30/30 通过。原节点真实隔离执行见[工作区验收](../../workspace-acceptance.md)。

## 7. 限制与风险

未连接真实 Gemini、AGY、独立主机或账户。没有把新建草稿计为原生会话恢复。请在发送前检查项目和目录。管理员应仅发布同意共享的简短字段。去掉 `control` 或移除目录登记可关闭入口。

## 8. Git 提交与可复现实验

基线 `9d1c95768e162bf06d66224c85cb76bafc3b0a1f`，本轮未提交。运行 `npm.cmd run build:ui`，在[多位置测试命令](2026-12-25-center-locations.md)中追加 `tests/backend/center-observation.test.mjs tests/backend/center-control.test.mjs`。
