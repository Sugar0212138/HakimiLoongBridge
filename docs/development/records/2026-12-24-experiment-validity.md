# B09 追溯复核中修正按版本查验损坏的原始测量

## 1. 修改动机

确保按已知代码版本检索时仍会检查测量本身，避免选中已失效的实验。

## 2. 原有问题

同一实验原始归档缺失时，按关键词检索显示过期，附上正确的代码版本后却显示有效。

## 3. 根因定位

复用 [B04 引用样例](2026-12-23-experiment-citations.md)，将临时测量归档改为空对象。新增断言首次得到 current，预期 stale。版本比较发生在原始数据核对之后，覆盖了已有的失败结果。

## 4. 方案与取舍

将版本冲突也作为失效条件。只累加失效原因，保留旧数据库和版本参数。

## 5. 核心模块

`project-memory.mjs` 的 view 统一核对原始测量、引用文件和指定版本。`tests/backend/harness.test.mjs` 补上指定版本的检索对照。

## 6. 验证与实际结果

Windows 临时项目、隔离 Node 进程与模拟测量。修正后定向 5/5，损坏时按相同代码版本仍判过期，恢复后可用，修改输入后只影响关联论文。全套结果见[本批验收](2026-12-24-workspace-sharing.md)。

## 7. 限制与风险

只覆盖有协议的本地实验。手工记录缺少原始测量时仍需人工核查。可停用 research 并保留归档。

## 8. Git 提交与可复现实验

Git 基线 `b145c9c5614e80d8bd81c9d4f5dcddc91559b67b`，本轮未提交。执行 `node --test --test-name-pattern="isolated optimization|experiment comparison" tests/backend/harness.test.mjs`。比较同一记录在指定版本和不指定版本时的失效状态。
