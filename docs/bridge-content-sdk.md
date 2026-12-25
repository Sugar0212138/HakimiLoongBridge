# Bridge 外部核对清单 SDK v1

适用于把一组检查问题交给用户人工核对。格式只含纯文本，不提供脚本接口、自动填充、文件访问或外部请求。

## 制作和验证

复制[示例](../packages/examples/paper.checklist.json)，编辑 UTF-8 JSON。只允许以下字段。

| 字段 | 约束 |
| --- | --- |
| `format` | 固定为 `bridge.checklist/1` |
| `id` | 以 `local.` 开头，后接小写字母起始的 1 至 48 个小写英文字母、数字或连字符 |
| `version` | 1 到 999999 的整数。同编号的更新必须递增 |
| `permissions` | 固定为空数组 |
| `title` | 单行纯文本，最多 64 个 UTF-16 代码单元 |
| `steps` | 1 到 12 个单行问题，每项最多 240 个 UTF-16 代码单元 |

文件最多 16 KiB。文字须无首尾空白，避免链接、标记和控制符。准确约束见[共享校验器](../src/shared/content-sdk.mjs)。在仓库根目录运行下列命令，成功会打印编号、版本、步数和规范化内容摘要，失败会返回非零退出码。

```powershell
node scripts/check-bridge-content.mjs packages/examples/paper.checklist.json
```

通过与接收方约定的可信方式交付文件。接收方应在[本机预览](user-manual.md#外部核对清单)中核对完整内容和摘要。没有后台更新。每个数据目录最多保留 20 份，替换时保留原文件副本由提供方负责。查看器独立持久化到 `bridge-checklists-v1.json`。不应把凭据或业务原始资料放入清单。

## 执行型扩展

所有平台均关闭第三方程序入口。格式、权限、来源或版本不合要求时，不能自动转入官方包加载器。开放条件与剩余风险见[准入决策](adr/2026-12-25-content-sdk.md)。
