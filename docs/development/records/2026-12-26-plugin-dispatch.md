# 关闭主控或执行器后保留未发送的预览与工单状态

## 1. 修改动机

用户关闭 AGY、Gemini 或 Codex 后，已在编辑的内容应能继续保留，未发送的消息不能妨碍其他操作。

## 2. 原有问题

底层虽然会拒绝新执行，部分上游路径仍可能先消耗预览、写入待核对状态或创建已派发的工单。Codex 反向咨询 AGY 还可以独立进入命令行探测。

## 3. 根因定位

沿 `claimContext` 的意图持久化、桌面 `dispatchTask`、MCP `codex_dispatch` 和反向 `consult` 检查副作用顺序。在隔离测试中，替换底层执行器后桌面发送未被提前拒绝。模拟 MCP 请求虽在底层被拒，但工单列表有 1 条，预期为 0。

## 4. 方案与取舍

在意图写入、桌面派单和正向 MCP 工单创建前复核目标开关。反向咨询和对话列表先检查 AGY，再进入探测。只建草稿、控制在途工作、旧回执和审计记录保持可用。保留底层再次检查，以免执行器在两次检查之间被停用。不能确认时仍走原核对流程，禁止自动重派。

## 5. 核心模块

`src/backend/task-context.mjs`、`app-service.mjs`、`agy-server.mjs` 和 `codex-server.mjs`。回归在 `tests/backend/task-context.test.mjs` 和 `tests/backend/codex-server.test.mjs`。延续[适配器记录](2026-12-25-plugin-adapters.md)。

## 6. 验证与实际结果

两条新增回归在修复前分别失败。修复后原预览可在重新启用时使用一次，停用状态不增加工单，明确要求的草稿仍保留。反向模拟探测次数为零。两组专项分别 167/167 和 43/43，有重叠，不累加。另在 Node 24 下通过加载钩子禁止 `src/desktop` 与 `src/ui` 导入，在临时目录创建两个 MCP 服务并准备 AGY 模拟输入和 Codex exec 计划，命中禁用路径 0 次。P08 记录初检因威胁模型标题层级不符失败，改为背景的子节后校验通过。

扩大的 Ubuntu 24.04 WSL 组从 Windows 挂载盘运行时 58/59，主控切换测试报告临时守护进程启动超过 10 秒。核实父进程、参数与临时目录后停止遗留的测试子进程。将相同代码、依赖和测试素材复制到 WSL 临时目录，在本地文件系统复跑 59/59，保留原超时。未证实跨文件系统开销是唯一原因。

Windows 并行跑跨系统验证时的一轮全量 576 项，通过 572、跳过 3、失败 1。看板拆分 UTF-8 日志用例等待文件长度异常提示超时。保留原断言和时限，单独重跑 1/1 通过。该轮中途补入了 MCP 保护，最终结果以单独全量重跑为准。

最终独立运行 `npm.cmd run build:ui` 成功。`npm.cmd test` 共 577 项，通过 574 项，失败 0 项，跳过 3 项。跳过项为 Unix 打包桌面运行时、Unix 用户级原生扩展通道与套接字保护用例。此前超时的看板用例在全量中通过。该结果覆盖 P01 至 P08 及本次两项入口修复。

Windows 跳过的 3 项在同机 Ubuntu 24.04 WSL 下另跑 `node --test tests/backend/desktop-package.test.mjs`，整文件 4/4，无跳过。Native Messaging 使用临时主目录、模拟扩展来源与两轮本地帧交换，未操作真实 Chrome 配置。

## 7. 限制与风险

预检与实际发起之间仍有并发窗口。停用和明确撤权的语义不同，已受理的任务按原编号监督。跨物理机、登录态、真实模型长跑、原生 Mac 与实际分发待授权或对应设备。上述测试未执行真实外部任务。

## 8. Git 提交与可复现实验

基线 `9d1c95768e162bf06d66224c85cb76bafc3b0a1f`，本轮未提交。先在 Windows 运行以下命令。全量测试使用四个逻辑处理器，只限定测试进程树。

```powershell
node --test --test-concurrency=3 tests/backend/task-context.test.mjs tests/backend/skill-index.test.mjs tests/backend/engine-manager.test.mjs tests/backend/overseer-manager.test.mjs tests/backend/job-service.test.mjs tests/backend/gemini-web.test.mjs tests/contract/context-features.test.mjs
node --test --test-concurrency=2 tests/backend/agy-server.test.mjs tests/backend/codex-server.test.mjs tests/backend/active-controller-switch.test.mjs tests/backend/friction-store.test.mjs tests/backend/token-usage.test.mjs tests/backend/task-context.test.mjs
node --test --test-name-pattern="the board resumes a split" tests/contract/board-code.test.mjs
[System.Diagnostics.Process]::GetCurrentProcess().ProcessorAffinity=15
npm.cmd run build:ui
npm.cmd test
```

同机 Ubuntu 使用原生 Linux 临时目录中的隔离副本，运行下列命令。测试通过临时项目和本机回环通信，不使用真实模型。

```sh
node --test --test-concurrency=2 tests/backend/agy-server.test.mjs tests/backend/codex-server.test.mjs tests/backend/active-controller-switch.test.mjs tests/backend/task-context.test.mjs tests/backend/task-workflows.test.mjs tests/backend/plugin-runtime.test.mjs tests/backend/plugin-feedback.test.mjs tests/backend/official-packs.test.mjs tests/backend/content-sdk.test.mjs
```

无界面导入检查使用 Windows Node 24，命令如下。

```powershell
@'
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const forbidden=[];
const hooks=registerHooks({load(url,ctx,next){
  if(/\/src\/(desktop|ui)\//.test(url)){forbidden.push(url.split('/').at(-1));throw Error('desktop import');}
  return next(url,ctx);
}});
const dir=await mkdtemp(join(tmpdir(),'bridge-isolated-'));
try {
 const {Storage}=await import('./src/backend/storage.mjs');
 const {createAgyServer}=await import('./src/backend/agy-server.mjs');
 const {createCodexServer}=await import('./src/backend/codex-server.mjs');
 const {adapter}=await import('./src/backend/adapter-access.mjs');
 const store=new Storage(dir);
 const servers=[createAgyServer({env:{},store}),createCodexServer({env:{},store})];
 const prepared=await adapter(dir,'agy',{cwd:dir,sessionId:'test',prompt:'check',first:true,relay:false});
 assert.match(prepared.plan,/check/);
 assert.equal((await adapter(dir,'codex',{mode:'exec'})).plan.driver,'exec');
 await Promise.all(servers.map(s=>s.close()));
 assert.deepEqual(forbidden,[]);
 console.log('backend-only imports OK; desktop & UI loads:',forbidden.length);
} finally {hooks.deregister();await rm(dir,{recursive:true,force:true});}
'@ | node --input-type=module
```
