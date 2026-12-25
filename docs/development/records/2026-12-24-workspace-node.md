# W04 私有节点与独立工作区

## 1. 修改动机

允许成员在常在线机器上准备固定版本，独立核对差异和交付。

## 2. 原有问题

看板授权足够协作讨论，无法安全代表某一系统用户创建工作区。共享工作树还会共享 Git 元数据。

## 3. 根因定位

对照原有看板、Git 交付和本地项目授权。用不同数据目录从同一裸仓取回指定提交，改变其中一个副本，再尝试用另一个成员的授权访问。

## 4. 方案与取舍

采用每个信任域和成员独立身份部署。工作区服务按任务、成员和设备单独核验权限，使用自有副本和仅创建新引用的交付操作。先移入保留区，管理员再按需清理。见[节点决策](../../adr/2026-12-24-workspace-node.md)。

## 5. 核心模块

`src/backend/workspace-node.mjs`、`workspace-service.mjs`、`scripts/workspace-node.mjs`、`src/backend/board-code.mjs`、`src/ui/board-node.ts` 与桌面操作确认。部署见[使用指南](../../workspace-node.md)。

## 6. 验证与实际结果

Windows 和 Ubuntu 24.04 WSL 各运行节点首轮 3/3，含 W04 同版本独立副本、拒绝越权和额外字段、活动副本配额、脏目录禁止回收、原子新分支、保留区与撤权。真实 Git 和回环连接，两个测试身份由同一系统用户模拟。

## 7. 限制与风险

未验证不同物理机、系统账号或容器隔离。必须按部署要求隔离本机身份和裸仓。容量核对用于阻止后续动作，硬配额依赖系统。创建中断保留登记，需要管理员检查。节点与看板分别撤权。

## 8. Git 提交与可复现实验

基线 `e99107df2940858f98dfea0752389c971aba8cd7`，本轮未提交。在隔离环境运行 `node --test --test-name-pattern="private node" tests/backend/workspace-node.test.mjs`，核对 `tests/fixtures/workspace-node.mjs` 的模拟成员与私有目录。
