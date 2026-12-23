# 按实际工作区逐条验收并限制同一失败的返工

## 1. 修改动机

用户需要在任务结束后知道实际修改、测试用例、退出码、待确认条件与返工依据。主控可以拿失败证据调整计划，不能因重复点击再执行一次。

## 2. 原有问题

旧工单的验收描述和 Codex 最终答复不能说明当前版本通过检查。Git 提交号也无法区分同一提交上的两组未提交文件。只看测试总计会漏掉未映射的验收条件。

## 3. 根因定位

临时项目的 `double(0)` 错误返回 2。执行器桩始终声称成功，实际 Node 测试首次失败。第二轮在原模拟线程修改代码后，该提交下的工作区指纹变化，旧证据失效。另测检查进程提前退出、锁更新失败、越界写入、跳过测试、同一父任务的两张返工申请以及撤权后的读取。

## 4. 方案与取舍

比较信任执行摘要、只校验提交号、复制工作树和在本轮实际目录独立验证。选择最后一种，使用已登记检查项与人工复核分工。新假设与当前失败证据绑定，原任务只允许一个已派发的后继。见 [ADR](../../adr/2026-12-15-verification.md)。

## 5. 核心模块

`harness-checks.mjs` 采集版本、差异和有界测试结果，`harness-evidence.mjs` 保存轮次、检查项、人工结论与来源。`harness-changes.mjs`、`work-orders.mjs` 绑定审批、失败和返工，`engine-manager.mjs` 在持有工作区锁时触发检查。`src/ui/harness.ts` 展示逐项结果和失败用例，`harness-tools.mjs` 提供证据查询与可选复验。

## 6. 验证与实际结果

Windows 上真实执行临时 Node 测试。首轮执行完成但独立检查失败，原线程模拟返工后通过。旧证据不能验收，缺少人工结论被拒绝，同一复验标识仅执行一次。过期检查、取消、超时和未确认的锁更新均未产生通过结论。第一次新增用例有 1 项失败，撤回授权后旧任务查询被直接拒绝，原测试预期还能查看过期记录。保留拒绝行为，修正测试。重新构建并运行下列四个测试文件，135/135 通过。

## 7. 限制与风险

自动结论只覆盖实际选择并通过的本地检查。映射是否充分需本机核对。工作区扫描跳过 Git 元数据，依赖目录、私有目录、链接等仅采集有限元数据，无法证明所有外部状态未变。大目录扫描有 I/O 开销。未使用真实模型测试代码修复能力，检查程序和项目必须可信。

## 8. Git 提交与可复现实验

基线 `b145c9c`，本轮未提交。运行 `npm.cmd run build:ui` 和 `node --test tests/backend/harness.test.mjs tests/backend/gemini-web.test.mjs tests/backend/work-orders.test.mjs tests/contract/studio-first-snapshot.test.mjs`。对照 `approved Web change`、`each acceptance criterion`、`concurrent rework`、`out-of-scope change` 与 `failed ownership update` 用例。
