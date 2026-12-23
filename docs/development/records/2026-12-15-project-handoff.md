# 项目重新登记后隔离接力卡、网页预留与会话续接

## 1. 修改动机

项目名称和目录可以复用。旧对话的摘要、待处理任务及可续接会话不应在新登记项中重新出现。

## 2. 原有问题

接力卡按项目 ID 命名，网页预留主要核对项目和路径。相同路径移除后再登记，仅靠这两项无法辨别归属。部分跨入口查询未重新验证当前登记与调用方。

## 3. 根因定位

用同名同路径测试项目保存接力卡，预留网页任务，分别创建只读和 AGY 来源的未执行记录，移除项目后重新登记并重新启用工具。比较两次登记 ID、原交接票据和旧请求的可用性。

## 4. 方案与取舍

在[原登记校验](2026-12-15-project-registration.md)上，继续把登记身份绑定到接力卡、待交接票据、任务、预留、幂等回执和续接检查。查跨入口结果时重新检查调用方和项目目录。原地更新保留登记身份，旧版无 UUID 的原项目沿用旧有文件。

## 5. 核心模块

`src/backend/project-relay.mjs`、`harness-tools.mjs`、`job-service.mjs`、`app-service.mjs`、`engine-manager.mjs`、`src/shared/schemas.mjs` 和 `src/ui/types.ts`。

## 6. 验证与实际结果

2026-12-15，双入口、主控切换、快照、网页、任务与 HTTP MCP 阶段验证 154/154。新增同路径替换测试单独通过，新卡没有旧目标或任务，旧预留和旧查询被拒，原两份任务仍在，测试执行器启动次数为 0。

## 7. 限制与风险

旧版本尚未记录身份的历史无法为所有同名替换还原准确归属。项目替换后仍应核对既有按项目 ID 授予的普通 Web 权限。跨项目恢复必须由用户重新选择。

## 8. Git 提交与可复现实验

当前未提交，基线 `b145c9c`。`node --test --test-name-pattern='re-registering a project|switching master|root replacement' tests/backend/harness.test.mjs tests/backend/harness-cli.test.mjs tests/backend/app-service.test.mjs`。固定项目 ID 和路径，仅更改注册实例。
