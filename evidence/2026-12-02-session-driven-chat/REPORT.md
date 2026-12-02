# 会话驱动改造：每个对话/任务都有 session 依托（2026-12-02）

## 0. 需求与验收目标

- 开始对话时默认是「新对话」：未选中会话时，人类把消息发给 Agent → **自动新建会话并把前端当前会话切到它**（ChatGPT 式懒惰建会话，而不是进页面就克隆成员）。
- 每个任务都必须有会话驱动：任务根行、assign 消息、子任务、任务结果行都带 `session_id`。
- 时间线、任务线都按**当前选中会话**从后端数据库拉取，并实时渲染；切换会话即切换内容。
- 纯人类闲聊（无 @Agent）仍只进群聊，保持「0 次 Agent 执行」的既有契约。
- 历史无会话数据用**一个脚本**迁移成随机会话（只读历史），保证旧数据在新对话页可见。

## 1. 修复前复现（真实运行）

在任何会话都未选中（群聊）时，用底部 Composer 的「任务」模式向 lead 下发任务：

1. 任务确实创建并执行完成（任务板/时间线视图可见），但对话页仍停在群聊欢迎态，**没有任何会话承载它**；
2. 会话下拉里没有新会话，聊天时间线/任务线都读不到这条任务；
3. 任务行 `tasks.session_id` 为 NULL（REST 直派只给 assign 消息盖了 session 戳，任务行没落列）；
4. 会话内 composer 只有「消息」入口，选中会话后无法再下发任务；
5. 会话内提交任务后焦点落在 `body`，全局数字快捷键（`1`=时间线）会被误触发，页面从会话详情跳到时间线；
6. `ChatSessionHost` 的 `immediate` 频道 watcher 在任何重挂载时把父层选中清空，会话被意外打回群聊。

## 2. 设计与实现

### 2.1 数据与归属

- **会话 = 对话容器**：`channel_sessions` 一行；消息/任务/投递/记忆都以 `session_id` 归属。
- **任务行落会话**：`submitChannelTask` 新增 `sessionId`；缺省时若 assignee 是会话 clone，按成员关系派生。任务根行、assign 消息、子任务（`dispatch` 继承父任务）都带会话。
- **显式 session 校验**：session 必须属于该 channel 且 `active`；基础成员自动映射到本会话 clone，跨会话成员直接 409，防串线。
- **任务结果**：root 任务完成时 `publishSessionTaskResult` 按 `task.sessionId` 落「任务结果」时间线行（此前靠 assignee 反推）。

### 2.2 新 API（会话驱动入口）

| 方法 | 路径 | 语义 |
|---|---|---|
| POST | `/api/workshop/channels/:id/sessions/start` | 建会话 + 首条消息/任务（一次请求）；首条失败自动回收空会话 |
| POST | `/api/workshop/channels/:id/sessions/:sid/tasks` | 会话内提交任务（任务行/assign/子任务继承 session_id） |
| GET | `/api/workshop/channels/:id/sessions/:sid/tasks` | 会话任务线（session_id 命中 + 本会话 clone 兜底） |

- `start` 支持 `kind=chat|message|task`；集成产线未显式给产品时，频道只绑一个产品则自动沿用，0/多产品仍要求显式选择。
- 会话消息入口 `POST /sessions/:sid/messages` 增加可选 `toAgentId`：基础成员/ clone 均可寻址，缺省 @ 解析后投 lead clone。

### 2.3 前端

- **全局 Composer**（未选中会话）：
  - 任务模式 → `sessions/start(kind=task)`；
  - 消息模式 → `sessions/start(kind=message)`；
  - 群聊模式且正文 @Agent → `sessions/start(kind=chat)`；无 @ → 仍走群聊入站口（0 次执行）。
  - 成功后 emit `session-started`，页面设置 `chatSessionId` 并切到对话视图，侧栏/会话条同步刷新。
- **会话页**：
  - 会话 composer 增加「消息 / 任务」切换；任务首行=标题、其余=描述，提交后任务线立即可见；
  - 任务线：root 任务卡片（状态/进度/子任务数），点击进任务抽屉；选中即拉、10s 轮询、WS `task.status`/`task.progress` 防抖重拉；
  - 时间线：沿用会话消息流 + WS 增量，回执/任务结果实时落行；
  - 提交/切换会话后把焦点交还 composer；全局数字快捷键增加 IME/输入面守卫；
  - 宿主首次挂载不再清空父层选中；频道 id 瞬时 undefined 不再清空会话（只在切到另一个有效频道时回群聊）。

### 2.4 历史迁移脚本

`scripts/migrate-sessionless-conversations.mjs`（`npm run migrate:sessions`）：

- 每棵 root 任务树 → 一个 `closed` 历史会话（无 clone，只读）；任务树 + `task_id` 消息回填；
- 其余无会话消息按时间间隔（默认 6h）切段 → 历史会话；
- 群聊消息按同一间隔切段，投递台账与来源信箱消息跟随；
- 已带 `x-aw-session-id` / `x-aw-task-id` metadata 的旧消息先归位，避免被误切新会话；
- 幂等（只处理 `session_id IS NULL`）、`--dry-run` 事务回滚、默认 `VACUUM INTO` 备份、全部参数绑定。

## 3. 验证

### 3.1 门禁

- 全量单测：**2,749 tests / 2,745 pass / 0 fail / 4 skip**（新增 8 个：会话起始/任务线隔离/焦点守卫/迁移端到端）；
- typecheck 通过；eslint 通过；docs 102/0；生产构建通过。

### 3.2 API 实机（隔离 home，端口 4119）

- `sessions/start(kind=task)`：返回 `sessionId`，任务行 `sessionId` 一致，assign 消息 `sessionId` 一致，任务目标映射到 lead clone；会话任务线仅含本会话任务。
- 第二个会话 `kind=chat`：消息与回执只落自己的 session；会话一的消息数不受影响。
- 会话一追加任务：任务线 1→2；会话二任务线仍为 0。
- 两个 root 任务完成：会话一时间线出现两条「任务结果」，`sessionId` 均正确。

### 3.3 UI 实机（生产构建，浏览器）

- 群聊「任务」模式下发 → 自动创建「UI 验收：调试任务」会话、下拉切到新会话、任务线/消息流立即渲染（截图 `ui-session-taskline.png`）。
- 群聊「消息」模式 @Agent（`@验收 Lead …`）→ 自动创建新会话并选中，人类消息与 mock 回执落在该会话时间线（会话数 9→10，全局 composer 隐藏）；**无 @ 的普通群聊消息**仍只进频道群聊（会话数不变、下拉仍为群聊、消息出现在群聊日志）。
- 会话内「消息」模式发送 → 4.5s 内出现人类消息 + mock 回执（10 条消息），无需刷新；会话保持选中，焦点在 textarea。
- 会话内「任务」模式发送 → 任务线 5→6，5s 内状态从 0% 执行中到 100% 已完成，任务结果行落时间线；会话未被清空。
- 切换会话：会话一（2 root / 4 消息）、迁移历史会话（1 root / 1 消息、已关闭只读）、会话三（4 root / 12 消息）内容互不串。
- 迁移后侧栏出现「历史对话 · 迁移验收：零散历史消息」「迁移验收：历史任务」；选中后任务线/消息流正确，composer 只读（截图 `ui-migrated-session.png`）。
- 焦点守卫：提交后 `document.activeElement` 为 TEXTAREA；在 composer 输入 `1` 只进入文本，不切时间线。

### 3.4 迁移实机

- R9B 真实库副本：10 频道 → 46 个历史会话、54 个任务、561 条消息全部回填，剩余 NULL = 0；复跑创建 0、回填 0。
- **R9B 实际 home 已应用迁移**（`D:/tmp/aw-round9-home/data/workshop.sqlite`，自动备份 `….pre-session-migration-2026-12-02T14-33-02-265Z.bak`）：同样 46 会话 / 54 任务 / 561 消息，0 剩余；重启 0.24.8 桌面端健康（`0.24.8 / ok / ready`，端口 55740），会话总数 48（46 迁移 + 2 既有）。重启后出现 1 条无 session 的「平台通告：服务重启,挂起审批已失效」——这是发给基础成员的系统通告，不是对话；新会话驱动代码上线后仍可能有此类系统级无会话消息，属正常边界。
- 隔离验收 home：2 个历史会话、1 个任务、2 条消息回填，UI 可见且只读。

## 4. 边界与未做

- 群聊里**无 @Agent** 的纯人类消息仍进频道群聊（产品既有契约：0 次 Agent 执行），不会建会话；要建会话必须发给 Agent/提交任务。
- 会话 composer 的任务模式固定 `goal`（循环/流水线参数仍由群聊底部 Composer 提供）；会话内 @人类成员不会产生定向通知（会话消息入口以 Agent 为目标；群聊保留人类 mention）。
- 迁移出的历史会话是 `closed`、无成员 clone，**只读**；不可在原会话继续对话（要续聊请新建会话）。
- 独立的「时间线 / 任务板」诊断视图仍是频道级；本次会话隔离作用于对话页的时间线与任务线。
- 未做安全扫描结论（Mimosa 未完成扫描，不宣称通过）；未改版本号/未发布。

## 5. 关键文件

- 后端：`runtime/manager/tasks.ts`、`runtime/manager/a2a.ts`、`runtime/manager/helpers.ts`、`api/workshop/channels/[id]/sessions/start.post.ts`、`.../[sid]/tasks.{get,post}.ts`、`.../[sid]/messages.post.ts`、`ws/subscriptions.ts`
- 前端：`Composer.vue`、`console/Dock.vue`、`pages/workshop/w/[wsId].vue`、`ChatSessionHost.vue`、`SessionManageView.vue`、`useWorkspaceShell.ts`、`useWorkshopApi.ts`
- 迁移：`scripts/migrate-sessionless-conversations.mjs`
- 测试：`tests/session-conversation-start.test.ts`、`tests/sessionless-conversation-migration.test.ts`、`tests/session-view-focus-guard.test.ts`
