# M04 断在派发前时关闭原请求并恢复预留

## 1. 修改动机

网络中断后，用户希望能安全取消尚无作业编号的派单。若原节点已开始执行，需要继续跟踪同一进程。

## 2. 原有问题

协调端在项目预算写入之后才保存派发意图。遇到中断可能留下无对应计划步骤的占用。原节点若没有收到请求，取消计划会一直停在核对状态。

## 3. 根因定位

先新增隔离故障用例。修复前，恢复后执行取消仍得到 cancelling，模拟预算落盘后崩溃时读取不到对应的持久化步骤。原逻辑只会按已存在作业编号取消。

## 4. 方案与取舍

先持久化派单意图，再预留并派发。用户确认取消后，原节点在作业登记锁内核对完整派单键和输入摘要。没有登记才持久化关闭记录，拒绝迟到的启动，回执丢失后仍可查询。详见[取消与预留决策](../../adr/2026-12-25-objective-reservations.md)。

## 5. 核心模块

`objective-plans.mjs` 负责恢复和核对回执。`workspace-node.mjs` 与 `workspace-jobs.mjs` 负责实例标识、能力协商和原子关闭。`desktop-security.mjs` 确认取消操作，`objective-plan.ts` 区分未启动和待核对。

## 6. 验证与实际结果

初次 Windows 针对断点用例均按预期失败。修复后 Ubuntu 24.04 WSL 节点与调度首轮 13/13。补测旧节点、实例变化和撤权时保留预留。测试仅使用临时目录、真实 Git 和模拟丢包。

Windows 构建成功，全量 466 项中通过 463、平台跳过 3、失败 0。Ubuntu 24.04 WSL 专项 41/41。另以 `node scripts/verify-workspace-link.mjs` 做两轮 Windows 到 WSL 同机联测。调用方丢弃首份取消回执，再查得到相同派单的关闭记录，迟到启动被拒，节点此时有零个作业。随后正常请求重发及按原键查找都指向唯一已登记作业，退出码均为 0。详见[采样](../evidence/2026-12-25-workspace-link.json)中的 `recoverySamples`。

## 7. 限制与风险

原实例不明、旧节点、撤权、已经取得编号但找不到作业时保留待核对。关闭记录达到 4096 条后停止新增关闭操作，需管理员下线旧实例并核对在途任务。不能用恢复的旧快照替代最新回执。

## 8. Git 提交与可复现实验

基线 `e99107df2940858f98dfea0752389c971aba8cd7`，本轮未提交。执行 `node --test tests/backend/objective-reservations.test.mjs tests/backend/objective-plans.test.mjs tests/backend/workspace-node.test.mjs`。检查丢回执后同一请求重查、确认取消后迟到请求被拒和零作业。
