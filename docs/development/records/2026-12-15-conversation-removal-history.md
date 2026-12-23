# 历史回溯　分开移除本地列表和删除原会话

## 1. 修改动机

用户想从左栏管理聊天。一个 Codex 会话可能被多个对话引用，清理列表时要能明确选择保留或删除各来源。

## 2. 原有问题

只移除 Bridge 的条目无法证明网页或原会话也已删除。聊天切换、共享引用、网页侧栏折叠及旧成功提示都会影响判断。

## 3. 根因定位

对照[网页说明](../../gemini-web-control.md)中 4.2.17 的行为，复核当前桌面删除控制器和扩展回归，检查原目标、当前占用、菜单行和删除后的新增证据。历史用户页面的 DOM 及失败时间无法确认。

## 4. 方案与取舍

默认只移除本地条目。按来源显式选择并二次核对。共享、运行中、静态目标变化和证据模糊时保留原记录。分别观察每个来源的结果，避免把一次点击推断成全部成功。历史取舍按实现回溯。

## 5. 核心模块

`src/desktop/conversation-removal.mjs`、`src/ui/conversation-removal.ts`、`src/desktop/gemini-channel.mjs`、`chrome/gemini/deletions.js`、`tests/backend/conversation-removal.test.mjs`。

## 6. 验证与实际结果

2026-12-15，Windows 隔离用例覆盖首选保留、共享引用、任务租约、CLI 失败、折叠侧栏、重复链接、草稿、批量确认和过期提示。相关定向组合 26/26 通过。仅在临时记录和模拟网页操作，没有删除真实项目、聊天或原会话。

## 7. 限制与风险

跨来源删除没有统一回滚。真实网页改版或登录切换仍可能需要人工核对。历史记录中没有可确认的实机全链路成功率。

## 8. Git 提交与可复现实验

本条日期为回溯日。基线 `b145c9c`，相关文件未提交，原始变更哈希无法确认。运行 `node --test tests/backend/conversation-removal.test.mjs tests/contract/studio-first-snapshot.test.mjs`。选择默认删除选项应仅移除本地记录，有共享引用的会话不应被联动删除。
