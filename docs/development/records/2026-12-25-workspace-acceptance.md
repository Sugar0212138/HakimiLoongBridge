# M06 同机跨系统联测、接管与回退边界

## 1. 修改动机

区分模拟状态机、同机不同系统和独立真机三种证据，避免把完成部分用例当成全部验收。

## 2. 原有问题

只有同进程调用无法证明两个运行环境能交换协议。重试、撤权与长期监控也需要真实结果或明确标注模拟。

## 3. 根因定位

用临时 Windows 项目读取同一问题两次，另启动 WSL 内的临时节点，跨系统重复发送完全相同的固定 Git 检查，核对原编号和终态。

## 4. 方案与取舍

采用显式运行的隔离脚本。独立保留各层验收缺口。节点身份在发请求前复核，改变主控时暂停并先查在途作业。上层计划不接收旧会话历史。

## 5. 核心模块

`scripts/verify-workspace-link.mjs`、`tests/backend/objective-plans.test.mjs`、节点、工作空间和[验收矩阵](../../workspace-acceptance.md)。

## 6. 验证与实际结果

首批执行 `npm.cmd run build:ui` 成功，Windows `npm.cmd test` 共 460 项，457 通过、3 项平台跳过、0 失败。三项打包与 Unix 传输场景在 WSL 专项中均已执行。`node --check` 检查三个工作区脚本通过。按原路线图批次与序号核对 13 批共 42 条验收项。基线和 HEAD 两次开发记录检查通过，`git diff --check` 无问题。

Ubuntu 24.04 WSL 复跑 34/34，包括无 Git 恢复、接管、撤权、主控切换和模拟六小时。Windows 到 WSL 独立进程两轮均只有一次实际检查、退出码 0。每轮动作和响应 JSON 共 7992 字节，两轮各自首次读原文 26 字节，重复为 0。无模型接入，token 未报告。见[脱敏采样](../evidence/2026-12-25-workspace-link.json)。

补充模拟同一成员未选设备、独立目录冲突解决和双仓部分失败恢复后，WSL 35/35 通过。再补充[派单恢复](2026-12-25-objective-reservations.md)与[预算预留](2026-12-25-objective-budget.md)，Windows 构建成功，全量 463 通过、3 项平台跳过、0 失败，WSL 专项 41/41。扩展后的同机联测两轮均通过，成功动作和响应 JSON 共计分别为 16210 和 16164 字节，不计迟到请求的拒绝响应与传输头。新增了恢复步骤，两组样本不能直接用于评判性能变化。

## 7. 限制与风险

按用户选择，真实多人多机验收保留到出现真实合作场景。原验收项和恢复条件见上方矩阵。

同机回环不能证明物理机隔离与真实网络故障行为。内存为含夹具的服务进程两次采样，未覆盖监督进程和整台机器的峰值。六小时为加速时钟。未用真实账户、GPU、付费模型、真实求职或论文材料。仍需授权的真实设备环境。

## 8. Git 提交与可复现实验

基线 `e99107df2940858f98dfea0752389c971aba8cd7`，本轮未提交。Windows 安装 Ubuntu-24.04 WSL 和 Node 后运行 `node scripts/verify-workspace-link.mjs`。再运行 `node --test tests/backend/board-*.test.mjs tests/backend/workspace-node.test.mjs tests/backend/objective*.test.mjs tests/backend/desktop-package.test.mjs`。禁止将测试凭证或用户内容作为验收记录。
