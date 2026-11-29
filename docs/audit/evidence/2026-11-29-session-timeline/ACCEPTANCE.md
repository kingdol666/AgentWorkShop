# 对话页会话消息流 + 成员实例抽屉（运行实例编辑/热重载）验收 — 2026-11-29

范围：`/workshop/w/:wsId?view=chat` 的会话详情。代码未提交（工作树改动）。

## 1. 用户报告的问题与根因

| # | 现象 | 根因（代码/数据证据） | 修复 |
|---|------|----------------------|------|
| 1 | 人类 `@worker` 后 worker 完成，却没有任何面向人类的消息 | `sendSessionMessage` 无条件投 lead clone，正文 `@` 被忽略；worker 只由 lead 转派任务，成果只落 task artifact | 新增 `session-target.ts`（clone 名 + 基础成员名→clone，最早 `@` 优先/同位置取长名）；命中即投该 clone，回执经 `requireReply` 平台代投落时间线 |
| 2 | root 任务完成时间线无任何行 | 任务完成只写 artifact / 任务事件，`messages` 表没有对应行 | `publishSessionTaskResult`：会话 root 任务 `COMPLETED` 即落一条事件行（`x-aw-task-result`，state=consumed、不经信箱、不触发回合、每任务幂等一行） |
| 3 | Agent 已在时间线回复，徽标仍「待消费」 | `platformReply` 落库缺省 `state=pending`（事件型行被当队列行） | 显式 `state:'consumed'`（事件型 = 落库即终态） |
| 4 | 繁忙频道历史被截断；任务派发被渲染成「人类」 | 前端从频道最近 500 行按 from/to 猜会话归属；`task-assign` 的 from 为空 | 服务端 `GET /channels/:id/sessions/:sid/messages` + `listBySession`（`session_id` 列 OR 本会话 clone from/to，全部参数绑定；`(createdAt,id)` → `julianday()+rowid` 游标）；前端「加载更早」保持视口 |
| 5 | 新消息/回执滞后（最长 10s） | 会话视图无 WS 订阅，只有 10s 轮询 | 复用页面已建立的 WS 频道流：按 seq 增量扫描 `a2a.message`（只扫新增尾巴），按 `x-aw-session-id`/clone from/to 过滤后 upsert；回执帧 `x-aw-in-reply-to` 即时把源消息收 `consumed`；WS 未连显示「重连中」 |
| 6 | 运行实例表占据会话正文，无法按成员编辑 | `SessionRuntimePanel` 平铺全表 | 删除该组件，新增 `SessionMemberDrawer`：成员 chip / 消息署名打开；展示 runtimeObjectId/harness/模型/prefab/revision/customized/状态/warnings/runtimePrompt；「编辑运行配置」复用 `SessionRuntimeEditModal`（CAS + next_turn），「重建运行实例」走 rebuild |

### 期间发现的额外缺陷（修复并加护栏）

- **vue-i18n 裸 `@`**：新增提示文案含未转义 `@`，intlify 在首次 `t()` 抛 SyntaxError，导致 `SessionManageView` setup 失败、整块会话页空白；生产构建只显示 `SyntaxError: 10`（错误码）。改为 `{'@'}`，并新增 `tests/locale-message-syntax.test.ts` 静态护栏（剔除 `{'@'}` 后禁止残留 `@`）。

## 2. 变更文件

服务端：
- `server/services/workshop/runtime/manager/session-target.ts`（新）
- `server/services/workshop/runtime/manager/a2a.ts`
- `server/services/workshop/runtime/manager/state.ts`
- `server/services/workshop/runtime/manager/runtime-wiring.ts`
- `server/services/workshop/db/message.repo.ts`
- `server/api/workshop/channels/[id]/sessions/[sid]/messages.get.ts`（新）
- `server/api/workshop/channels/[id]/messages/index.get.ts`

前端：
- `app/components/workshop/SessionMemberDrawer.vue`（新）
- `app/components/workshop/SessionManageView.vue`
- `app/components/workshop/ChatSessionHost.vue`
- `app/components/workshop/console/CenterPane.vue`
- `app/composables/workshop/useWorkshopApi.ts`
- `i18n/locales/zh-CN.ts` / `i18n/locales/en.ts`
- 删除 `app/components/workshop/SessionRuntimePanel.vue`

测试：
- `tests/session-timeline-messages.test.ts`（新，3 条）
- `tests/locale-message-syntax.test.ts`（新，1 条）
- `tests/session-runtime-ui-contract.test.ts`（契约更新为成员抽屉）

## 3. 门禁结果

- 全量单测：`tests 2556 / pass 2554 / fail 0 / skipped 2`（`npm run test:unit`）
- 类型检查：`node scripts/typecheck.mjs` → 通过
- ESLint（全部改动文件）：0 error
- i18n：zh 4041 / en 4041，unresolved 0（PARITY OK）
- CSS 变量：162 引用全部有定义
- 生产构建：`npm run build` → `✨ Build complete!`（`.output`）

## 4. 实机 E2E（隔离实例，端口 3998，`AW_MODE=home`，mock harness）

产物目录：`D:/tmp/aw-session-ui-20261129`（home/instance.log/e2e-api.json/e2e-ui.json/screens）。

### API 腿（`e2e-api.mjs`）— 全绿

1. `channel.created`
2. `worker.created`
3. `session.created`（members: 调度主管·session·1 / 工艺工程师·session·2）
4. `message.routed-to-mentioned-clone`：`@工艺工程师·session·2` → `toAgentId` 即该 clone，`toAgentName` 回传
5. `agent-reply.persisted`：回执 `state=consumed`、`sessionId` 对齐、`x-aw-in-reply-to` 关联，人类消息收敛 `consumed`
6. `task.submitted` → `task.completed`
7. `task-result.persisted`：`x-aw-task-result=true`、from=worker clone、state=consumed、正文含交付物
8. `runtime.read-and-rebuild`：`manageable=true/active=true/rebuildQueued=true`
9. `session-scope.excludes-other-session`：另一会话消息 0 泄漏
10. `history.paging-cursor`：`before+beforeId` 翻页与首屏无重复

### UI 腿（`e2e-ui.mjs`，系统 Chrome + puppeteer-core，1440×900）— 全绿

1. `ui.loaded`：`/workshop/w/:wsId?view=chat&channel=…&session=…` 直达会话详情（此前裸 `@` 导致整页空白的问题已消失）。
2. `ui.message-kinds`：同一列表内出现「人类 / Agent 回执 / 任务派发 / 任务结果」；人类消息行显示投递目标 `工艺工程师·session·2`。
3. `ui.member-drawer`：点成员 chip 打开抽屉，含「运行实例 / runtime 对象 / harness / 编辑运行配置 / 重建运行实例」。
4. `ui.runtime-edit-hot-reload`：抽屉内编辑 `runtimePrompt` 并保存 → `revision 0 → 1`、`customized=true`、`effective.runtimePrompt` 含标记文本，返回 `effectiveAt=next_turn`（当前回合不打断）。
5. `ui.runtime-rebuild-clicked`：重建运行实例（ConfirmPopover 确认）成功；随后 API reset 恢复继承。
6. `ui.realtime-message`：页面不刷新，API 新发会话消息 **39ms** 出现在列表（WS 增量；对照组第二次 40ms）。
7. `ui.realtime-reply`：Agent 回执同样无刷新实时出现。

### 截图（`screens/`）

- `u1-session-timeline.png`：人类 / Agent 回执 / 任务派发 / 任务结果 四形态 + 状态徽标 + 实时点
- `u2-member-drawer.png`：成员实例抽屉（运行实例元数据 + 编辑/重建/打开成员流 + next-turn 说明）
- `u3-runtime-edit-modal.png`：编辑运行实例（runtime 对象 id / harness / next_turn 提示 / 附加运行提示）
- `u4-realtime-live.png`、`u5-after-reply.png`：WS 实时新增的人类消息与 Agent 回执（无刷新）

### 说明与边界

- 当前回合不打断：保存/重建都在下一条消息回合生效（系统既有语义，未改动执行器）。
- 事件型时间线行（平台代投回执、任务结果）`state=consumed`，不经信箱、不触发任何 Agent 回合。
- 「任务结果」行只对 **root** 完成任务生成（子任务由父任务代表），每个 root 幂等一行。
- 群聊视图仍以 `chat_messages` 为事实源；任务模式派发的结果行出现在**会话消息流**（本页），不会额外写入群聊气泡。
- 运行实例全表（原 `SessionRuntimePanel`）已删除，管理入口收敛为成员抽屉；抽屉复用既有 CAS 编辑弹窗与重建接口。

## 5. 复现方式

```
# 构建
npm run build
# 起隔离实例（示例端口 3998）
AW_MODE=home AW_HOME=<隔离目录> PORT=3998 NUXT_SESSION_PASSWORD=<32+字符> BACKUP_DISABLED=1 \
  node .output/server/index.mjs
# API 腿 / UI 腿（脚本在验收工作目录，未提交；含 token/cookie 的原始 JSON 不提交）
node e2e-api.mjs
node e2e-ui.mjs
```
