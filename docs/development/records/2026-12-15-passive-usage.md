# 查看任务时只读用量缓存

## 1. 修改动机

长任务期间可以随时看状态。多窗口、托盘或切换主控不应唤醒另一个主控，也不应为确认额度产生模型对话。

## 2. 原有问题

快照、任务完成后的更新和主动刷新混在一起时，界面刷新可能触发探测。失败时如果写入新的采样时间，旧数值看起来像刚取回来。

## 3. 根因定位

给引擎与 AGY 查询入口装计数桩，对比空闲快照、并发观察、切换至 Gemini、同时手动刷新及刷新报错。检查失败前后采样时间和主动调用数，区分本地文件读取与出站请求。

## 4. 方案与取舍

缩短轮询周期不能解决额外探测。采用被动缓存、执行回传与显式刷新分离的流程，同一时刻共享正在进行的刷新。失败时保留上次实际采样时间并标识失败。

## 5. 核心模块

`src/backend/app-service.mjs`、`overseer-manager.mjs`、`engine-manager.mjs`、`src/shared/schemas.mjs`、`src/ui/app.ts` 和 `src/ui/types.ts`。保留手动查询入口和旧版快照的兼容字段。

## 6. 验证与实际结果

`node --test tests/backend/app-service.test.mjs` 通过。并发被动读取不唤醒 AGY，明确刷新可按需查询，同一批重复刷新合并。模拟失败未改变旧采样时间。未对真实账户发起额度请求。

## 7. 限制与风险

缓存可能过期也可能为空。只展示可确认的时间与数据，Gemini 的响应字节不是精确 Token。实际数值以账户官方面板为准。

## 8. Git 提交与可复现实验

未提交，基线 `b145c9c`。用 `node --test --test-name-pattern='quota|passive views' tests/backend/app-service.test.mjs tests/backend/overseer-manager.test.mjs`，比较手动刷新前后计数及上次成功采样的时间。
