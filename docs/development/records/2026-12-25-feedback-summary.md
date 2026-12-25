# 维护者离线汇总反馈并核对共性问题

## 1. 修改动机

把用户主动分享的体验整理成可排查的产品改进方向，兼顾严重单例和顺利完成的路径。

## 2. 原有问题

单看报告总量无法区分重复导出、同一次多人协作、独立复现和正面体验。按全文聚合也会重新传播用户说明。

## 3. 根因定位

从[多机验收约定](../../workspace-acceptance.md#真实使用反馈)和新报告格式核对。每份报告有随机编号，可以识别重发，缺少稳定用户标识，无法据此统计用户数。重名不同内容若默认接受第一份，结果受处理顺序影响。

## 4. 方案与取舍

采用显式文件清单和本地结构化统计，冲突编号整组隔离，优先提示敏感和阻塞问题。限制读取字节并校验字段，输出不携带文件名、正文和报告编号。由维护者复核共性，按真实依据判断验收。见[架构决策](../../adr/2026-12-25-learning-boundaries.md)。

## 5. 核心模块

`scripts/summarize-feedback.mjs`、`package.json` 的 `feedback:summary`、`src/shared/feedback-report.mjs` 和 `feedback-fields.mjs`。维护者按[实施计划](../../bridge-learning-plan.md)记录复现、回归、版本和下一次真实反馈。

## 6. 验证与实际结果

`tests/backend/product-feedback.test.mjs` 中合成输入含重复文件、编号冲突、无效格式、超长内容、目录和缺失文件。13 个输入得到 5 份可计报告、1 次重复、1 个冲突编号和 5 个无效输入。使用子进程运行命令行，重复文件只产生一份计数，未输出说明和路径。未接收真实样本。

另经 `npm.cmd run --silent feedback:summary` 指定同一临时文件两次，实际返回 2 个输入、1 份报告、1 次重复、0 个冲突、0 个无效输入。见[总验收记录](../../bridge-learning-plan.md#首版验收记录)。

## 7. 限制与风险

分类相同只代表待复查的共同现象。未识别同一用户和不同报告中的同一事件。极少量报告仍可能让知情者推测场景，统计结果也应限于必要人员。没有自动写入路线图、验收或个人偏好的路径。

## 8. Git 提交与可复现实验

基线 `9d1c95768e162bf06d66224c85cb76bafc3b0a1f`，本轮未提交。运行 `node --test tests/backend/product-feedback.test.mjs`。也可使用临时合成报告，执行 `npm.cmd run --silent feedback:summary -- sample.json sample.json`，应返回一份有效报告、一次重复。
