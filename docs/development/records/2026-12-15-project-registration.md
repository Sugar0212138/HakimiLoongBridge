# 重新注册项目保留原限制并识别显式数据目录

## 1. 修改动机

在本机给已登记的只读测试项目增加可申请写入的能力，不能同时放宽调用方、绕过项目身份检查或误改另一份 Bridge 数据。

## 2. 原有问题

同一路径重新登记时，未填写的参数会使用初始默认值。`--data-dir=路径` 能被部分命令的参数解析器接受，共用目录函数却只识别分开的两个参数。项目由 A 切到 B 再回 A 还可能重复使用原授权目录。

## 3. 根因定位

在临时项目限定单一调用方、身份标记并关闭跨入口查看，再只指定可写范围。修正前观察到调用方变成 `*`、标记消失、跨入口读取开启。显式等号写法与预设的隔离目录比较也返回不相同。跟踪到 `register` 的解构默认值、复用的创建时间以及 `dataDirectory` 的参数扫描。

## 4. 方案与取舍

在登记锁内合并同根目录既有设置并重新验证标记。切换根目录时生成新的注册 UUID，旧项目仍可用原创建时间定位已保存记录。为已有项目提供显式 `--read-only` 收回写入能力。目录函数统一两种写法，拒绝空值和重复项。避免靠文档要求用户每次记得传齐旧参数。

## 5. 核心模块

`src/backend/project-registry.mjs`、`storage.mjs`、`harness-profile.mjs`、`src/shared/schemas.mjs`、`scripts/bridge-service.mjs`、`src/ui/project-relay.ts`。`tests/backend/harness-cli.test.mjs` 以真实 Node 命令行进程做回归。

## 6. 验证与实际结果

2026-12-15 Windows，Node v24.14.1。新命令行、长任务、HTTP MCP 和受管工单测试 36/36 通过。两种目录写法均只修改目标临时目录。项目时限和记忆增删可往返，错误修订被拒绝。身份文件变化阻止原地扩权，A → B → A 后之前的策略保持停用。旧格式原地更新保留策略。

另将[操作指南](../../agent-harness.md)的两个 PowerShell 示例指向独立临时数据和测试项目。初次尝试的整段清理命令被执行环境拦截，改由临时测试夹具管理目录，PowerShell 只做示例中的项目设置。目标目录与项目目录均含空格。随后调用配置的 Node 独立检查，识别 1 项、通过 1 项、跳过 0 项、退出码 0。

## 7. 限制与风险

新注册仍需手动授权。切换目录不会自动清理历史账本、记忆或替用户撤销旧的按项目 ID 发放的普通服务授权。正式换项目前先核对这些授权。回到旧版时需保留注册资料和项目数据备份。

## 8. Git 提交与可复现实验

本轮未提交，基线 `b145c9c`。运行 `node --test tests/backend/harness-cli.test.mjs tests/backend/long-task.test.mjs tests/backend/http-mcp.test.mjs tests/backend/harness.test.mjs`。用例指定独立 `PLUGIN_DATA` 和独立目标目录，断言前者未被创建。
