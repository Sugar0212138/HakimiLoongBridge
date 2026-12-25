# 项目授权、长任务与验收

第一次派单可先按照[桌面使用手册](user-manual.md#试一次只读派单)验证只读任务。

在桌面版选择已登记项目后，点「任务与授权」。AGY 在「项目接力卡」内选项目，Gemini 在右栏「对话与派单」选项目。两者可以使用相同的项目时限。Gemini 的网页工具另按本机授权开放。只想让任务持续几小时，设置第一节即可。

## 1. 长任务与消费

1. 在「执行时限」选择长任务并填分钟数。预计 4 小时、最晚 8 小时停止可填 `240` 和 `480`。只提醒可关闭自动中止。非空硬时限必须大于预计时长，输入上限为 7 天。
2. 选「保存为项目默认」，或者仅用于下一次 AGY 派单或当前 Gemini 对话的下一次派单。Gemini 的单次选项在当前窗口中随下一次项目发送使用，未发送前重开窗口需要再核对。普通问答也可能不派单。AGY 的单次选项按项目保存，选择普通任务会取消该单次设置。项目默认改变不影响已发出的任务。
3. 在「长任务与回执」查看原任务号、已运行时间、最近存活和进展。没有新进展时保留原任务。需要结束时点「中止本轮」。提示停止未确认时先核对原工作区与执行进程，切勿再次派发相同工作。
4. AGY 可使用派单返回的 `waitCommand` 在本地等待。脚本超时只结束本次等待。Gemini 先保存原 `job_id`，可以结束网页回答，稍后按原号取结果。不要安排周期性追问模型。

普通后台服务默认最多执行 15 分钟，桌面引擎保持各自的普通设置。长任务从实际执行时计时，排队、人工审批与等待脚本分开。超过预计时长仅在本机提醒一次。硬截止会请求停止，取消未确认时仍保留占用。宿主时限若短于所选策略会在派发前报错。

后台使用本地事件、任务记录与缓存。切前后台、收托盘、读进度都不需要主动询问额度。要查最新用量请点「刷新额度」。**执行器正在推理和明确许可的网页复核仍可能消耗额度。** 退出整个桌面程序与收进托盘不同。独立后台服务可继续运行，桌面进程拥有的执行、检查和浏览器通道依赖对应进程。

## 2. 从只读开始

首次连接请按[Gemini 网页指南](gemini-web-control.md)安装扩展、连接 Web MCP 并核对已授权的项目。聊天通道与工具通道分开。能收到网页回答不证明能调项目工具。

| 需要的能力 | 本地条件 | 对应工具 |
| --- | --- | --- |
| 只读 Codex 任务和查询 | 已登记项目及有效的 Web 授权 | `submit_task`、`get_task_status`、`get_task_result` |
| 查项目和证据 | 启用扩展工具，填写实际调用方、可读路径 | `get_project_context`、`find_files`、`search_code`、`read_file`、`get_task_evidence` |
| 规划和申请修改 | 另外允许项目使用 `workspace-write`，指定可申请写入的子范围 | `propose_plan`、`propose_change` |
| 请求复验 | 修改权限以及允许网页复验的本地检查 | `run_verification` |
| 记忆与实验 | 单独勾选共享记忆和实验 | `get_project_memory`、`get_experiment_history`、`compare_experiments` |

在「网页授权与独立检查」选中「启用本项目的扩展工具」。从面板所列的调用方中选用实际标识，每行一个。授权路径使用项目内相对路径，建议先限定到测试资料或源码子目录。接力卡摘要与记忆各有单独开关。保存后在客户端重新获取工具列表，调用时会重新检查项目、目录和授权。停用扩展工具会保留原来的基本工具。如需同时停止现有只读入口，另撤销相应 Web 授权。

**范围边界**　可读路径约束新增的直接文件工具。原 `submit_task` 沿用既有只读 Codex 沙箱和项目级权限。受批修改在原登记目录的 `workspace-write` 中执行，文件范围通过批准清单、提示词和事后的版本对照落实，操作系统没有按文件逐个禁止写入。越界会中止验收，已写入的内容不会自动撤销。私有文件请留在授权项目以外。首次写入建议使用可丢弃的测试副本。

## 3. 本机设置示例

在仓库目录运行。下面的变量要替换为测试项目、同一份 Bridge 数据目录和已有授权调用方。项目内示例为 `src/double.mjs` 及 `test/edge.mjs`，可直接用[隔离用例](../tests/backend/harness.test.mjs)验证流程，无需连接真实账户。

```powershell
$store = 'D:\BridgeTest\data'
$root = 'D:\BridgeTest\project'
$id = 'smoke'
$caller = 'test-caller'
node scripts/bridge-service.mjs register-project --id $id --root $root --data-dir $store
npm.cmd run harness -- status --project $id --data-dir $store
npm.cmd run harness -- timing --project $id --expected 240 --hard 480 --data-dir $store
```

`--hard none` 表示只提醒。`timing --project $id --expected off --data-dir $store` 清除项目默认。只做文件定位时保持注册只读即可。下列示例用于明确希望测试修改申请的独立项目，需要支持 Node 权限选项和内置测试运行器的环境，本次使用 Node 24。

```powershell
node scripts/bridge-service.mjs register-project --id $id --root $root --allow-workspace-write --data-dir $store
$policyFile = Join-Path $store 'smoke-policy.json'
$policy = @{
  enabled = $true
  callers = @($caller)
  read = @('src','test')
  write = @('src')
  checks = @(@{
    id = 'unit'
    label = '边界用例'
    executable = (Get-Command node.exe).Source
    args = @('--test','test/edge.mjs')
    inputs = @('test/edge.mjs')
    format = 'node-test'
    required = $true
    remote = $true
    timeoutSeconds = 60
  })
  shareMemory = $false
  shareRelay = $false
}
$policy | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8 -LiteralPath $policyFile
npm.cmd run harness -- configure --project $id --file $policyFile --data-dir $store
```

- 配置入口只在本机。程序使用项目以外的可信绝对路径和固定参数。`node-test` 仅接受 `--test` 与列为 `inputs` 的文件。程序收集 TAP 结果，未发现有效用例、跳过、退出异常或证据缺失均不能当作通过。`marker` 适用于可信独立程序，要求成功退出且打印指定的完整标志行。不要把网页输入拼入本机命令。检查程序及被它加载的项目代码需要自行信任和隔离。
- 配置覆盖传入的顶层字段，数组整体替换。修改策略、程序或检查输入后重新核对原申请。可用同一注册命令加 `--read-only` 收回申请写入的能力。登记项目、配置可写范围和批准一次工单是三个独立步骤。
- CLI 要与桌面和独立服务使用同一目录。支持 `--data-dir DIR` 或 `--data-dir=DIR`。不要共享包含调用凭据的原始数据目录。

### 经验审核和模型对照

设置 `experience: true` 后，用本机 `npm.cmd run harness -- experience --project <项目> --file <动作文件> --data-dir <本机目录>`。未开启不读取经验。与任务交接、普通聊天和外部 Skill 目录分别管理，不自动写入或发送。

```json
{
  "action":"propose","id":"boundary","expected":0,"kind":"skill","taskType":"repair",
  "conditions":{"input":"numbers-v1","environment":"node24","budget":"small"},
  "method":"对零输入和正常输入分别验证入口。",
  "job_id":"<原任务号>","evidence_id":"<原验收回执>"
}
```

方法可为 skill、workflow、ranking，来源必须有本机验收。反例会沿相同检查与输入的返工链提取。独立的 failure 候选可引用当前代码失败证据。新增修订传当前版本号 expected。用 `{"action":"approve","id":"boundary","revision":1,"confirm":"<候选 hash>"}` 确认。用 recommend 动作传入 taskType 和 conditions，核对符合条件的指导、工作流和排序建议、失败与不适用条件。历史用 history 和 id，回退或撤销用 rollback 或 revoke 并传 id、revision。失效来源不再推荐。技能为只读文字，不能调用工具。

用 evaluate 动作提交 id 和 pair。pair 包括 currency（三位币种代码）、left 与 right 两组原始试次数组。每项含 model、method、costMicros（百万分之一货币单位，未知填 null）和 trial（沿用离线评测模板）。比较模型时固定方法，比较 Skill 前后时固定模型并用方法版本标识变体。其余控制条件保持一致。同用例、同试次配对，少于三对提示样本不足。report 与 id 取回汇总及原始试次。该入口不会调用模型。

### 工作空间、共享与论文追溯

在项目对话框的「工作空间 · 成果与引用」点「查询工作空间」。先查本项目，再按任务编号和用途查看已获准的结果。任务同名时以编号为准。知识记录最多返回 40 条，支持关键词查找。文献和文稿只列本项目授权范围内的 PDF、BibTeX、TeX 和 Markdown 文件，最多 40 条。模型和角色来自当前配置，内置 Skill 和工作流可在同一面板查看。

跨项目引用默认关闭。来源和接收项目都要启用项目工具，并在本机项目策略中设置 `"workspace":true`。可在桌面勾选后保存，或用 configure 管理没有网页调用方的本机项目。启用此选项不会向网页授予共享记忆或原始实验访问权。

1. 在接收项目查找研究或写作任务，记下任务编号和用途。在来源项目「记忆与实验」核对并确认由 optimize 归档、关联人工验收的实验。
2. 在来源项目「共享本项目的实验摘要」填实验编号、公开名称、接收项目、任务、用途和有效时长。核对预览里的指标、模拟或实测模式、版本、需求及验收编号，再批准。私有标题、假设、路径和原始样本留在来源项目。
3. 在接收项目选择任务后重新查询，输入图表位置和结论，预览后确认保存。引用只写入本机记录，不自动修改论文文件或发送消息。从「追溯实验和验收」取回版本和证据编号。需要原始测量、关联文件和完整验收记录时，在来源项目点「查看原始测量和验收」。
4. 在来源项目撤销共享，或关闭任一端的跨项目能力。项目策略变化后原批准失效，重新开启需重新预览。来源或任务改动后提示复核。过期、撤销或待复核时不能再次引用。已经送达的外部历史无法由本机撤回。

也可在本机运行 `npm.cmd run harness -- workspace --project <当前项目> --file <动作文件> --data-dir <本机目录>`。每次保存一个 JSON 对象。以下示例需要替换项目、实验和任务编号。`expires` 是到期时刻的 Unix 毫秒数。

```json
{"action":"offer","experiment":"run-example","target":"paper","task":"writing-id","purpose":"writing","label":"计时对照","expires":1893456000000}
```

来源项目核对后将 action 换为 grant，并附上原预览的 `confirm`。接收项目先执行 `{"action":"browse","task":"writing-id","purpose":"writing"}`，可加 `query`。再填入授权返回的 id。

```json
{"action":"preview","task":"writing-id","purpose":"writing","grant":"grant-id","request_id":"figure-2","locator":"图 2","claim":"模拟计时对照"}
```

确认后将 action 改为 deliver，并附上同一预览的 `confirm`。同一请求号仅能保存同一引用。trace 使用 task、purpose 和 request_id。来源项目用 proof 和 experiment 核查原始证据，用 revoke 和 grant 撤销指定授权。共享及引用只对本机管理入口开放。

### 长期目标与自主等级

项目策略中声明 `"autonomy":{"maxLevel":3,"switchModels":["备用模型ID"]}`，按需降低上限。L1 以上还须设置 team 和 planning、development、testing 等实际使用的角色。不会从聊天的 Goal 开关推断授权。

通过本机 `npm.cmd run harness -- goal --project <项目> --file <动作文件> --data-dir <本机目录>` 创建和推进目标。下例展示创建动作。

```json
{
  "action":"create","id":"boundary","level":1,"goal":"修复边界并核对入口",
  "milestones":[{"id":"zero","goal":"修复零值","files":["src/value.mjs","test/edge.mjs"],
    "write":["src/value.mjs"],"check":"执行固定零值入口验收","sensitive":false}],
  "budget":{"actions":5,"seconds":600,"repeatFailures":2}
}
```

用 `{"action":"run","id":"boundary"}` 按已批准目标推进。一个动作是一项规划或一组候选开发与独立测试。墙钟从创建起计，含等待和暂停。角色调用另受团队和项目预算控制。里程碑分别从批准的原始输入生成独立候选，不能假定上个候选已合并。

| 等级 | 自动操作 | 停止或等待条件 |
| --- | --- | --- |
| L0 | 按文件和验收要求列出建议步骤，零模型调用 | 无执行权限 |
| L1 | 每个里程碑先只读调查和规划 | 执行前需要 approve 与本次 confirm |
| L2 | 在批准文件内生成隔离候选并验证 | 验证未通过则停止 |
| L3 | 在上次验证反馈基础上继续生成候选 | 重复失败、超限或需人决定即停止 |

每个敏感动作要单独确认。approve 仅批准当前隔离候选，不能用于合并、提交或外发。升级需另建并明确批准目标。测试适配器返回 `verdict`，值为 pass、fail 或 decision，只有 pass 才记录有效候选。需人工决定时接管并按新决定建目标。仅在确认尚未发出请求、额度暂不可用时，适配器可以返回 `deferSeconds`，不能同时返回更改或结果。等待期间 run 不会发新请求。到期后可再次运行，或在开发阶段用 switch 和获准的 model 切换。

在项目对话框「长期目标与检查点」输入 ID 或用 status 查看进度、用量、预估和回执。pause 暂停后续动作，takeover 人工接管，resume 解除暂停，cancel 取消。已派出的角色可完成当前调用，暂停期间不会再启动下一角色。调度进程仍在等待时，解除暂停会继续原请求。进程已退出时用 run 核对原回执。rollback 只切换到上一个已验候选，不写工作区。重启后 run 优先查原回执，无法核实的发送保留 uncertain，请核对原编号。纯监控不推进任务。撤销授权后停止新增操作，保留原记录。

### 角色协作与隔离候选

桌面端的[并行开发](parallel-development.md)可单独启用本机 Codex 执行，复用下述角色队列、授权文件副本和预算。它使用桌面选定的 Codex 模型，无需为此安装自定义适配器。已有团队的 CPU、内存、并行和调用上限仍限制调度。下文描述通用角色适配器的设置。

本机策略可添加 `team`，未配置时沿用单模型流程。下例路径与摘要需替换成本机已审核的独立 Node 适配器。用 `Get-FileHash -Algorithm SHA256 -LiteralPath <文件>` 得到摘要并转小写。为授权的每个角色指定可用模型。角色可选 planning、exploration、architecture、development、testing、review、research、experiment 和 acceptance。验收角色只提出建议，仍由人决定。

```json
{
  "cpu":4,"memoryMiB":4096,"gpus":["gpu0"],"parallel":2,"maxCalls":8,
  "roles":{"exploration":"reader","development":"writer","testing":"reader"},
  "models":[
    {"id":"reader","adapter":"<项目外绝对路径>.mjs","sha256":"<64位小写摘要>"},
    {"id":"writer","adapter":"<项目外绝对路径>.mjs","sha256":"<64位小写摘要>"}
  ]
}
```

用 `npm.cmd run harness -- team --project <项目> --file <请求文件> --data-dir <本机目录>` 在本机批准运行一组任务。请求示例如下。

```json
{
  "action":"run","id":"migration-1",
  "tasks":[
    {"id":"read","role":"exploration","owner":"reader1","goal":"定位边界","files":["src/value.mjs"],"cpu":1,"memoryMiB":128},
    {"id":"variant","role":"development","owner":"dev1","goal":"修改边界","tree":"left","files":["src/value.mjs"],"write":["src/value.mjs"],"after":["read"],"cpu":1,"memoryMiB":512}
  ]
}
```

关联相同 tree 的任务共享一个候选工作目录。读写需通过 after 排好顺序，不同候选使用不同 tree。指定 `gpu` 设备名时独占，内存和 CPU 是调度声明，操作系统未强制限制。每次角色执行占用项目任务预算和批次调用额度。本机审核的适配器负责只调用一次指定模型或独立测量程序。模型不可用或未通过检查时不自动换模型。

适配器通过标准输入读取 JSON，含 role、model、owner、goal、files（path 和 text）、write、previous 和 baseline。以 Node 权限选项运行，仅提供脚本读取许可，适配器必须可信且自行约束网络访问。输出一行 `BRIDGE_ROLE ` 加 JSON，含 summary、可选 tokens 和 edits（path 和 text），另输出一行 `ROLE_DONE`。只有 development 可返回非空 edits，Bridge 将其应用到获准文件的隔离副本。experiment 还要返回 measurement，含条件标识 conditions、单位 unit、至少三次正数 samples 和模式 mode。调度对照只核对条件与样本数量，科研收益结论仍需独立实验。

同一 ID 重试取回原回执。用 `{"action":"status","id":"migration-1"}` 查看负责人、资源、冲突和对照，改用 cancel 或 recover 可请求取消或核对退出状态。无法确认子进程停止时保留资源。候选目录在登记数据下的 candidates 子目录，按回执 key 隔离。集成前核对候选和冲突，另行审批变更。不会自动合并、提交或覆盖用户文件。关闭 team 前先核对在途回执。

### 规格修订、里程碑与 OpenSpec

本机执行 `npm.cmd run harness -- spec --project <项目> --file <动作文件> --data-dir <本机目录>`。动作文件为 JSON。先预览，检查变更范围、依赖和接口影响，再批准同一内容。例子中的 caller 需替换成已授权的调用方。

```json
{
  "action":"preview","expected":0,
  "spec":{
    "id":"api-migration","caller":"reviewer","goal":"迁移数值接口",
    "requirements":["零值保持为零"],"nonGoals":["不改命令行"],
    "decisions":["保留旧签名"],
    "interfaces":[{"target":"src/double.mjs#double","contract":"number -> number"}],
    "changes":[
      {"id":"core","goal":"实现接口","scope_files":["src/double.mjs"],"completion":["零值保持为零"],"milestone":"接口"},
      {"id":"consumer","goal":"复核调用方","owner":"human","depends_on":["core"],"completion":["样例核对"],"milestone":"迁移"}
    ]
  }
}
```

把动作改成 `approve` 并增加预览返回的 `confirm`。批准后可在项目面板查看规格、里程碑和差异，按返回的计划号与步骤号申请精确文件范围，仍需单独批准工单。新修订的 `expected` 为当前修订号。启用代码索引时，预览会附变动接口的调用路径和历史证据。所有变更验收后可用 `{"action":"archive","id":"api-migration","expected":1}`。用 `{"action":"get","id":"api-migration","revision":1}` 回看，省略 revision 取最新。

可选互操作以 [OpenSpec v1.0.0 的 spec-driven schema v1](https://github.com/Fission-AI/OpenSpec/blob/v1.0.0/schemas/spec-driven/schema.yaml) 为准。用 `{"action":"import","source":{"schema":"spec-driven","version":1,"artifacts":{...}}}` 解析，artifacts 按相对路径映射到原始 Markdown 字符串。支持原样保存 proposal.md、可选 design.md，解析 tasks.md 单行复选项、specs/能力名/spec.md 的 ADDED 或 MODIFIED 段落。需求用三级 Requirement 标题和含 MUST 或 SHALL 的正文，场景用四级 Scenario 标题，每个场景一组 WHEN 与 THEN。未知字段、未支持的段落、重复项或需求正文冲突都会报告。

把原始 source 放进 spec，保留解析出的需求正文，按项目实际权限补齐目标、决定、接口和变更映射。复选框只保留来源状态。批准后用 `{"action":"export","id":"api-migration","revision":1}` 取回该版关联的原始制品。只对关联了原始制品的版本提供导出，不推断原生计划的 OpenSpec 语义。全程无需安装 OpenSpec，也不写进项目目录。

### 有预算的实验和论文引用

在本机项目策略里添加 `research`。它包含 `runner` 和 `costPerPhase`。前者沿用固定检查配置，指定已审核的可执行程序、固定参数、`inputs`、`format: "marker"` 和完整行标志，保持 `remote: false`。后者是用户核定的每阶段成本上界，非负整数，与计划中的成本单位一致。请用可信的隔离程序，登记的脚本和参数可访问本机资源。停用时将 `research` 设为 `null`。

用 `npm.cmd run harness -- optimize --project <项目> --file <计划文件> --data-dir <本机目录>` 批准并执行一份本机 JSON 计划。下例使用模拟数据，参考文件须为有限数值数组。程序按批准的一维参数列表生成候选并记录逐项假设。可选的 `evidence` 传 `job_id` 与 `evidence_id`，须为当前工作区人工验收的算法变更。

```json
{
  "id":"tile-1","name":"tile search","hypothesis":"调整分块减少等待",
  "axis":"tile","baseline":16,"values":[8,32,64],
  "algorithm":"src/trace.cu","input":"test/data.json","reference":"test/reference.json",
  "conditions":{"mode":"simulated","device":"fixture","driver":"mock","compiler":"fixture",
    "flags":"-O2","precision":"fp64","warmup":2,"synchronization":"after each","repeats":3},
  "tolerance":0.00001,"minImprovement":0.05,"maxVariation":0.08,
  "budget":{"runs":4,"seconds":45,"cost":20},"stopOnGain":true
}
```

每次子进程从标准输入读取 JSON，含 `phase`、`axis`、`value`、`conditions`、`algorithm`、`input`。退出码应为零，单独一行打印配置标志，另打印一行 `BRIDGE_SAMPLE ` 加 JSON。原样返回 `phase`、`value` 和测量时核实的 `conditions`。精度阶段 `accuracy` 附数值数组 `values`，计时阶段 `timing` 附排除预热后的毫秒数组 `samples`。GPU 阶段还需报告实际 `measured_device`。设备同步、编译和预热由受信任的测量程序负责。禁止把参数当成命令执行。

预算中 `runs` 包含基线，每个阶段另占一次项目验证额度。精度为最大绝对误差。变异度取极差除以中位数。只有满足误差、重复次数及波动上限，中位数降幅达到约定且最慢样本仍快于基线最快样本的候选才保留。模拟、CPU 与 GPU 按模式单独归档。相同模式和计划 ID 重试只读取回执，未确认的阶段留给本机核对。

在项目「记忆与实验」可查待确认的私有实验记录。证据字符串对应登记目录内 `research/<证据字符串>.json`，原始输出和时间样本分别可查。新建「决定」，在论文引用中填入如 `{"type":"figure","locator":"图 2","experiments":["run-…"]}`，替换为真实记录 ID。支持 claim、equation、figure 和 table。改动输入、算法、来源实验或原始结果后重新查询，相关项会提示复核。

### 查询代码修改影响

本机策略顶层设置 `"codeIndex": {}` 启用。要关联 Git，在该对象的 `git` 字段填写已审核的项目外 Git 可执行文件绝对路径。打开桌面「项目任务与授权 → 代码影响与复验建议」，输入符号、相对文件名或 `文件#符号`。网页重新连接后可用 `get_change_impact`，传 `project_id`、`target` 和可选的 `depth`（1 至 8）。查询不会触发测试、模型或写入工程。设为 `null` 停用，原文件查阅和工单功能保持可用。

图中箭头从被改动的定义指向潜在使用方。每步都有路径、行号、文件版本和判断依据。用 `read_file` 传入相同版本复核。静态匹配来自文本，动态引用和重名分派只标推测。决策文档出现同名标识符仅说明提及。历史证据仍需按任务号调用 `get_task_evidence` 复核时效。Git 只对照登记根目录的暂存状态和工作文件字节，换行转换也会形成差异。未配置、无法确认仓库或命令不可用时没有 Git 关联。

每次查询重新枚举当前可读文件，文件版本未变时重用解析结果。索引保存在登记专属数据目录，保存符号和引用，不保存完整源码。策略变化后不复用旧索引。停用不会删除已落盘的数据。单文件最多 2 MiB，单次最多 5000 个文本文件、64 MiB，并限制符号数、行长和展开路径。出现 `truncated` 请结合项目搜索核对。词法分析可能遗漏宏、别名、多行定义和运行时绑定。

### 按工程配置验证和独立评审

本机配置 `checks` 按数组顺序执行。每项的 `executable` 为已审核的项目外程序绝对路径，`args` 为逐字参数，`inputs` 登记可读且不改动的验证文件。生成目录和缓存放在本次项目与 Bridge 数据目录以外的专用位置。非 Node 程序的执行权限取决于本机运行环境，请先审核脚本和加载的工程。构建失败或出现阻塞即停止后续检查。

| 工程 | toolchain | format | 固定参数举例和判据 |
| --- | --- | --- | --- |
| CMake | cmake | build | 先用 cmake 配置独立构建目录，再用 `--build` 和该目录。每次独立登记，退出码零只证明构建 |
| CTest | cmake | ctest | 用 ctest 的 `--test-dir` 和同一目录，英文汇总须非空、全通过且无跳过 |
| CUDA | cuda | build、marker | 固定 nvcc 参数编译，另用独立可信程序核对代表性输入和结果标志。无设备可返回 77 |
| Python | python | python-unittest | `["-I","-B","test/check.py"]`，标准 unittest 非空且全通过 |
| Node | node | node-test | `["--test","test/edge.mjs"]`，须有完整 TAP 计数 |
| 行为检查 | custom | marker | 成功退出并输出已登记的完整 `marker` 行。作为入口证据还要输出下节的观察行 |

可在配置顶层添加以下字段。它们分别控制变更规模和只读评审。各自设为 `null` 可停用。首次启用前先在本机核对数据接收方、项目授权和预算。下例只说明结构，请换成自己信任的本机模型端口和模型名。

```json
{
  "quality": {"mode":"warn","maxNewFiles":3,"maxAdded":300,"maxComplexity":15,"maxInterfaces":0,"planned":["src/main.ts#start"]},
  "review": {"model":"local-review","port":8080,"timeoutSeconds":60},
  "budget": {"maxReviews":2}
}
```

预算对象整体替换，保留已有上限时一起传入。规模策略的 `warn` 只提示，`block` 在超限或无法统计文件时阻止后续检查。按可读文本对比本次增删行，超出计算上限显示保守上界。分支和公开签名使用词法估计，`planned` 列出预计会改动的接口。宏、多行声明和注释需人工复核。

默认不调用评审模型。启用后工单会在批准前显示模型和端口。独立检查通过后，向本机 `127.0.0.1` 的 `/v1/chat/completions` 发送两次无工具、无会话继承的请求。请求仅含方案、受限变更片段、规模和检查摘要。先审规格，要求修改时不再审质量。仅接收指定 JSON 结论与批准路径中的问题，人工验收仍在桌面执行。评审与自动网页复核共用次数预算。每次调用前记账，未报告的用量或费用显示未知。启用评审时网页不能发起额外复验。请使用可信、独立、禁用工具且不会对外转发的本机服务。

### 记录实际入口

新申请的每条验收条件都有 `requirement_id`、`revision_id`。用 `requirement_keys` 按条件顺序指定不重复的短键，返工调整文字时沿用原键。不填时在同一返工链按原文匹配。若已有已确认的任务交接，一并提供 `task_id` 和 `handoff_id`（原交接票据）。缺失关联显示未知。桌面工单展示场景、实际入口、修订及检查。证据的 `assessment` 正向列出条件与当前回执，检查的 `requirement_ids` 列出影响范围。

在本机已审阅的单项检查里可加下列字段。仅对真正调用了这个入口的测试登记它。以下为 Node 顶层用例示例。

```json
"entry": {
  "path": "src/picker.mjs",
  "operation": "refresh",
  "scenario": "AGY 列表更新时菜单已打开",
  "caseName": "mounted menu",
  "expectedFailure": "stale open model selector"
}
```

入口必须在授权可读范围。测试从入口得到返回值后、断言之前调用 `t.diagnostic("bridge-entry src/picker.mjs#refresh")`。用例名须唯一。自定义 marker 程序另打印完整的 `bridge-entry src/picker.mjs#refresh` 行，不指定断言失败。测试程序及映射由本机审核，Bridge 无法独立证明这些声明的语义。辅助测试仍须通过，缺少已登记入口的条件还需人工复核。旧工单沿用原批准内容。

仅对需要修复前对照的 Node 检查指定 `expectedFailure`。先在旧版本运行同一用例，使用单行自定义断言消息，例如 `assert.ok(visible, "stale open model selector")`。再按下方步骤申请返工。在同一修订、相同输入、原失败版本上修复后，`before` 指回旧任务、轮次和证据。检查首次就通过、失败用例不匹配、只输出成功标志都不能构成这组对照。移除入口配置后新申请回到人工复核，策略变化会使未结申请需要重新核对。

### RaySimGPU 独立复核

在 `optimize` 计划的 `conditions.path_set` 中保存该批已枚举路径的 SHA-256 摘要（64 位小写十六进制）。固定路径表示、顺序和编码。测量程序应以实际路径计算并核对摘要，数值与计时两个阶段均在返回的 `conditions` 中包含它。旧计划仍可执行，缺少摘要时联合复核不采纳提速结论。Bridge 可检查登记与回执是否一致，无法证明测量程序确实枚举了全部路径。

在「记忆与实验」确认原基线与候选记录后按[操作说明](user-manual.md#核对旧失败和科研结论)复算。使用原计划登记的误差容差、波动和改善阈值。功率上界另算。检查文献时只验证本项目原证据包记录和获准 PDF 的版本，不自动读取新页面或启动新实验。

## 4. 申请、验收和返工

选「由 Gemini 按需派单」时，先让主控用 `get_project_context` 核对目标、正在执行的任务及允许范围。直接定位资料可用 `find_files`、`search_code`，按返回的文件版本用 `read_file` 读取行区间或 PDF 物理页。续查传回 `next` 的字段。公式、图、表应使用 `format=image` 核对原页。直接读取不创建 Codex 任务。

申请示例使用 `propose_change`。本轮有 Bridge 分配的 `request_id` 和 `dispatch_key` 时，工具应原样一并传回。相同标识不能再用于另一份申请或普通只读派单。

```json
{
  "project_id": "smoke",
  "proposal_id": "fix-zero-01",
  "goal": "修复 double(0) 的边界错误",
  "scope_files": ["src/double.mjs"],
  "constraints": ["不得修改测试文件"],
  "acceptance_criteria": ["零值测试通过", "复核负数的处理"],
  "check_ids": ["unit"],
  "criterion_checks": [["unit"], []]
}
```

1. 网页先获得本地草稿号。丢失回执时仅传 `project_id` 和 `proposal_id` 查询。相同申请重试复用原记录，内容变化须用新标识。
2. 在「工单」核对项目、目标文件、检查程序与固定参数。确认执行沙箱允许写入后，勾选批准，点「批准并派发一次」。不接受时点「拒绝并关闭」。申请默认有效期 24 小时。
3. `get_task_result` 返回执行摘要。`verification_status` 是最近一次采集的检查结论。用 `get_task_evidence` 或「核对最新证据」检查实际版本、逐项结果、日志及 Diff。未映射或仅有辅助检查的条件需人工复核。检查通过后由本机填写人工依据并确认验收。
4. 复验只允许选用本机许可的检查 ID，保持同一个 `request_id` 和检查列表重试。原始代码或检查输入变化需重新核对。环境、授权、超时和证据不完整时先处理相应问题。
5. 有当前版本的明确代码失败证据时，可新建申请并提供 `parent_job_id`、`evidence_id`、新 `hypothesis`。需要重新批准。默认返工上限为 2，累计相同失败达到 2 次时停止继续尝试。保留原执行和每轮独立结果。

对于多步骤工作，`propose_plan` 的每项有 `id`、`goal`、`owner`、`depends_on`、`scope_files` 和 `completion`。执行步骤申请填写 `plan_id` 和 `step_id`。要关联自动检查，请把计划里的完成条件原样列入 `acceptance_criteria` 并指定检查项。漏列的条件会自动加入人工复核。前置项须先验收，主控或人工项由本机记录完成依据。计划不自动启动执行器。

验收时发生异常退出，重新打开「任务与授权」会按原工单和证据核对计划。证据不全或前置步骤已取消时，后续步骤保持阻塞。见[恢复验证记录](development/records/2026-12-15-plan-decisions.md)。

## 5. 预算、接力与记忆

- 受管网页操作按项目共享预算。默认上限为 10 次派发、2 次返工、12 次独立检查、1 次自动复核及 200 次工具调用。执行时间和 Codex Token 上限默认留空。达到自动操作上限后保留查询和回执，正在执行的任务仍按原截止时间处理。预算是新操作的准入限制，并发执行可能使最终总量超过预估。
- 面板分别显示已派任务的等待时间和执行检查时间。只有能确认的消耗才计入已知数，未知时长与用量单列。未知的 Gemini Token 无法从返回字节精确换算。核实没有未结束操作后才能「开始新预算周期」。旧账本归档，计划和幂等标识保留。
- 结果默认不触发网页发言。明确授权本轮自动复核时，只复核原聊天的原任务。收到网页授权卡、原轮不明确或其他对话已插入时先处理页面状态。网页成功取回结果只代表已交付，仍需核对验收证据。
- 「记忆与实验」支持检索、更正、删除和对照实验。只在当前注册下保存。来源、确认状态与关联版本分别记录。实验对照按输入、设备等环境、参数、结果状态及单位检查，只输出可比指标的右值减左值。未关联版本文件的结果会提示回查。失败、超时和条件不一致的记录仍可查阅。该功能需要支持 `node:sqlite` 和 FTS5 的运行时。
- 切换主控后先查看接力卡上的目标、决定、运行中任务号和下一步。读回执不会改变执行归属。不要为获取进度而重新派单。

## 6. 离线验证与真实验收

```powershell
npm.cmd run build:ui
npm.cmd test
node scripts/verify-long-task.mjs --seconds 5
node scripts/verify-long-task.mjs --desktop-worker --seconds 3900
node scripts/verify-long-task.mjs --web-receipt --seconds 5
npm.cmd run verify:long-task
npm.cmd run verify:long-task -- --web-receipt
npm.cmd run evaluate:harness -- cases
node scripts/evaluate-harness.mjs template seeded E gemini 001
node scripts/evaluate-harness.mjs report results.jsonl
```

按需选择一条长测命令。`verify:long-task` 省略时间参数时真等 4 小时，在临时目录用本地 Node 子进程模拟执行器。它验证同一任务跨过静默、视图重开和重试。加 `--desktop-worker` 可同时经过桌面后台的快照和托盘接口，模拟后台重建并统计被拦截的网页命令。

要核对默认情况下长任务完成后会不会自动追问 Gemini，使用 `--web-receipt`。它包含桌面后台、隔离的 SQLite 轮次记录和实际的回执读取逻辑，替换本机浏览器传输。检查 `receiptReads` 为本地读取次数，`finalChecks` 为请求核对原回答的次数，`webpage` 为原回答核对以外拦截的网页操作次数。最后三次读取均应保留待主控读取，且没有新发送。上述测试都不打开实体窗口、不运行 CUDA、不连接登录浏览器。实测条件见[长任务记录](development/records/2026-12-15-long-task.md)。

评测模板只向标准输出写一行 JSON。将同批每个组的独立观测填写到各自行中，保留失败与未知值，再对本地 JSONL 文件生成报告。不要把模板当作实验数据。

真实验收先在测试副本仅查资料，再做一次只读派单。核对资料定位产生 0 个任务，工具重试只有 1 个任务。随后再测受批修改，预置错误候选必须被独立检查拒绝，正确返工只增加 1 个新任务。最后用相同输入分别核对 AGY 与 Gemini 接力，保留网页正文、执行回执和证据编号。整组对照与隔离要求见[路线图](agent-harness-roadmap.md)。将真实结果按[开发记录流程](development/README.md)归档，省略账号、令牌和原始对话。
