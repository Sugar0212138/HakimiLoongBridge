# B02 按工程检查构建、测试、行为和变更规模

## 1. 修改动机

让本机按项目登记检查顺序，定位当前独立失败的需求与文件。按改动量控制新增规模，保留修复旧大文件的能力。

## 2. 原有问题

原有 TAP 和完整行标志无法表达 CTest 和 unittest 的计数。一次成功退出也可能没有测试。旧文件行数与本次改动规模没有直接关系。

## 3. 根因定位

首轮新增工单、工具链和大文件测试均失败。配置拒绝 quality、build，变更统计模块不存在。用模拟实现声称成功、实际 Node 用例失败来核对不同来源。

## 4. 方案与取舍

沿用受信任程序路径和固定参数。构建只认退出码，行为验收继续要求本机入口观察。设置提醒或阻止。用有界 Myers 统计行级改动，用词法估计分支和未计划的接口。大型差异返回增删行上界。

## 5. 核心模块

`harness-profile.mjs`、`harness-checks.mjs` 扩展配置与判读。`harness-quality.mjs` 汇总增量与返工范围。`harness-evidence.mjs` 在受管检查前拦截超限。桌面 `harness.ts` 展示独立结果和建议复查文件。用法见[配置示例](../../agent-harness.md)。

## 6. 验证与实际结果

Windows。真实隔离 Node、Python 3.13 子进程通过。模拟 CMake 构建、CTest 计数和 CUDA 缺设备，缺依赖和权限分别提示。3 万行旧文件局部换一行得到 +1、−1。新增文件同时触发文件、行数、分支、接口四项限制，没有再启动测试。实现声称成功时，失败证据定位到原始需求和 src/double.mjs。七项定向复测均通过，含工单界面和评审。

同期全量回归及两种记录校验见[只读评审记录](2026-12-23-independent-review.md)。

## 7. 限制与风险

未在实际 CMake、CTest 或 GPU 工程执行。输出判读面向记录的英文格式。词法估计不覆盖所有语法，超过 2 MiB 的文件可能无法测量。自定义程序并非沙箱。将 quality 设为 null 并恢复原检查数组后重新申请。

## 8. Git 提交与可复现实验

Git 基线 `b145c9c5614e80d8bd81c9d4f5dcddc91559b67b`，本轮未提交。运行 `node --test tests/backend/harness-quality.test.mjs` 和 `node --test --test-name-pattern="engineering gates" tests/backend/harness.test.mjs`。固定同一文件，分别只改函数体、再改公开参数。
