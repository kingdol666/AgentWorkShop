# 会话共享 + 对话页重构 + 流式事件渲染（2026-12-03）

## 0. 需求

1. **多用户进入频道**：频道成员能被拉进同一会话；共享时间线、共同渲染事件。
2. **会话公开 / 邀请**：会话可 `channel` 公开（频道成员可发现/加入）；私有会话通过邀请，受邀人接受后进入。
3. **没有会话就没有对话**：所有人类消息、任务都必须由 session 承载；未选中会话时发送第一条消息自动建会话并选中。
4. **固定会话派发**：按选中 session 发送任务/消息；从 session 找到对应 clone AgentRuntime/ChannelRuntime 并投递；实例消费循环执行，业务分层。
5. **前端重构**：参考 ChatGPT/Claude Desktop 的阅读节奏与交互；时间线/任务线/流式事件/工具块/HITL 统一渲染；点击会话列表切换并重新加载。
6. **实机演示**：启动项目、真实多用户操作、流式观察。

## 1. 后端设计

### 1.1 数据模型（增量迁移，不改 SCHEMA 契约）

- `channel_sessions.visibility`: `private`（默认）| `channel`（频道公开）。
- `session_members(session_id,user_id,role,status,invited_by,created_at,joined_at)`:
  - `role`: owner | member
  - `status`: invited | active | declined | left
- 首次引入列时回填：真实用户创建者 → `owner/active`；`created_by='migration'` 的历史会话 → `visibility='channel'`（只读历史）。
- 迁移：`migrations-session.ts: migrateSessionSharing()`；`session-member.repo.ts`。

### 1.2 访问控制

`ManagerSessionSharing`（`session-sharing.ts`）与 `ManagerAdminAgents` 的本地守卫共同回答「谁可读/写/管理」：

- 频道成员资格：owner/admin/active channel member；
- 读：创建者/active 会话成员/频道 owner-admin，或 `visibility='channel'` 的频道成员；
- 写（消息/任务）：active 成员/创建者/owner-admin；公开会话需**先加入**（`SESSION_JOIN_REQUIRED`）；
- 管理（改名/关闭/归档/公开切换/运行实例/绑定）：创建者/会话 owner/频道 owner-admin；
- 私有非成员：列表不可见、直接读 403 `SESSION_FORBIDDEN`。

`createChannelSession` 从「仅频道 owner」放宽为「频道 active 成员」，并自动写入创建者 owner 成员行；关闭/归档/运行实例等管理动作改为会话创建者也可执行。

### 1.3 共享 API

| 方法 | 路径 | 语义 |
|---|---|---|
| GET | `/channels/:id/sessions` | 可见会话（含 public 未加入）+ 每行 `visibility/isMember/myRole/canRead/canPost/canManage/canJoin/ownerName/humanMemberCount/agentCount` |
| GET | `/channels/:id/sessions/:sid/members` | 人工成员（active/invited/declined/left）+ clone Agent 名册 + 访问能力 |
| POST | `/channels/:id/sessions/:sid/members/invite` | 邀请频道 active 成员；写 `session_invites:<sid>:<uid>` 通知 |
| POST | `/channels/:id/sessions/:sid/members/join` | 公开会话加入 |
| POST | `/channels/:id/sessions/:sid/members/leave` | 成员离开；创建者 409 |
| PATCH | `/channels/:id/sessions/:sid/visibility` | 公开/私有切换 |
| GET | `/workshop/sessions/invites` | 我的待接受邀请 |
| POST | `/workshop/sessions/invites/:sid/accept` | 接受（成为 active 成员） |
| POST | `/workshop/sessions/invites/:sid/decline` | 拒绝 |

会话语义变更：`sendSessionMessage` 无 Agent 目标 = **人类闲聊**（落 session mailbox、`state=consumed`、不触发回合）；有 `toAgentId`/`@Agent` 才投给会话 clone。任务继续走 `submitSessionTask` → 任务行/assign/子任务都带 `session_id`。

### 1.4 多用户进入频道

- `channels.listVisibleToUser` 本就包含 active 成员频道；
- `ensureChannelWorkspaceMount` / `mountChannelToWorkspace` 允许 active 成员把频道挂到自己的 workspace（此前仅频道 owner，导致成员加入后在 console 看不到）；
- 加入/批准路由自动挂载到该用户的默认 workspace；退出/移除自动卸载；
- 频道加入仍是 `公开 + open/owner_approve` 或 owner 批准；会话邀请只面向已在该频道的成员。

### 1.5 运行时派发

- `sendSessionMessage`：`requireSessionPost` → `@`/显式目标解析为**本会话 clone** → `sendImmediateMessage` → `route` 到该 clone 的 mailbox → `wakeAgent`；clone 的 AgentRuntime 消费循环执行。
- `submitSessionTask`：`requireSessionPost` → `submitChannelTask(assigneeId=clone, sessionId)` → 任务行/assign 消息带 session；clone 运行时消费 assign；root 完成由 `publishSessionTaskResult` 落时间线。
- 管理者/运行时/任务线各自独立：共享/访问层不碰 runtime 生命周期；运行时层不猜会话归属。

## 2. 前端设计

### 2.1 会话页结构

- 移除「群聊」对话面：未选中会话 = **新对话欢迎态**（`SessionWelcome.vue`）；发送第一条消息由全局 Composer 调 `/sessions/start` 创建会话并选中。
- `SessionChatView.vue`：编排数据/动作；子组件：
  - `SessionHeader.vue`：标题内联改名、状态/公开/私有、成员/Agent 头像栈、邀请、上下文、更多（改名/公开/关闭/离开）。
  - `SessionTaskPanel.vue`：可折叠任务线（root 任务状态/进度/子任务数/执行者）。
  - `SessionThread.vue`：ChatGPT/Claude 式阅读节奏（自己右对齐浅泡、他人左对齐、Agent 无气泡身份色、任务卡、系统行、实时执行、HITL）。
  - `SessionComposer.vue`：消息/任务、@ 自动补全（Agent+人类）、加入公开会话 CTA、Enter/Ctrl+Enter。
  - `SessionInviteModal.vue`：搜索频道成员、多选邀请、跳过原因。
  - `SessionContextDrawer.vue`：brief / 下一步 / 未决 / 交付物 / 注入预览。
- `useSessionChat.ts`：REST 首屏 + 10s 对账 + WS 增量；`BlockClusterer` 聚合 `agent.delta/block/status/message` 为实时执行块；最终 `a2a.message`/任务结果到达后清实时块；`task.*` 防抖重拉任务线；HITL 按 clone 过滤。
- `SessionMiniList.vue`：新对话 / 我的会话 / 公开会话 / 会话邀请（接受/拒绝）；15s 轻轮询保证其他用户新建/公开会话可见。
- URL `?session=<id>` 与选中双向同步：点击会话/刷新/分享/前进后退都定位同一会话；`SessionChatView` 以 `:key="sessionId"` 重挂载，切换即完整重载。

### 2.2 视觉

- 阅读宽度 `820px`，标题 15.5px、正文 13.8px/1.68、标签 9-11px；浅色画布 + 低对比分隔线 + 品牌色只用于强调；
- 人类/Agent/任务/系统/实时/审批六种形态各自排版；悬停出现复制；连续同发送者 5 分钟内折叠；
- 实时执行区显示 Agent 名 + 运行中 + EventBlock（流式文本/工具/状态）；最终消息落定后由正式行替换；
- 移动端：单列、输入 16px、头像 26px、右侧动作收敛。

## 3. 实机验收

### 3.1 门禁

- 全量单测：**2,753 tests / 2,749 pass / 0 fail / 4 skip**
- typecheck、eslint、docs 102/0、i18n parity 4092/4092、生产构建通过。

### 3.2 多用户共享 API（隔离 home，端口 4119）

测试账号：owner `session-accept-20261202@aw.local`、协作成员 `session-member-20261202@aw.local`、公开成员 `session-public-20261202@aw.local`（密码只在聊天交付，不写入仓库）。

- 私有会话：邀请前第二用户列表不可见；邀请后 `GET /sessions/invites` 出现；接受后 role=member、canPost=true；能看到 owner 首条消息；第二用户发言后 owner 能看到，署名 `协作成员`；未受邀第三用户列表不可见、直接读 **403 SESSION_FORBIDDEN**。
- 公开会话：第三用户 `canRead=true / canJoin=true / canPost=false`；加入后可发言；成员列表 owner+公开成员；owner 能看到第三用户消息。
- 私有→公开切换后，第三用户列表出现该会话。
- 频道成员资格：第二用户 join 后其默认 workspace `channelIds` 自动包含该频道（11 成员频道，自动挂载）；退出/移除会卸载。

### 3.3 UI 实机

- 新对话欢迎态截图 `ui-welcome.png`：无群聊、三张建议卡、发送即建会话/邀请成员提示。
- 新对话发送人类消息：自动创建会话、选中、URL `?session=cs-7ef67033`、时间线只有人类消息（无 Agent 执行）。
- 会话页截图 `ui-session-chat.png`：标题/状态/私有/成员头像/邀请/上下文/任务线/人类右泡/Agent 左行/composer。
- 多用户共享截图 `ui-shared-session.png`：owner、公开成员、协作成员三条人类消息 + 任务派发/任务结果卡 + 任务线。
- 会话切换+刷新：`?session=cs-ccc3aed5` 切换后内容变化；刷新后仍选中同一会话、同一消息。
- 流式截图 `ui-live-stream.png`：本地 LM Studio（`local/google/gemma-4-12b`）+ aw-pi clone；4.5s 出现「UTSC流式验收·session·2 正在执行」EventBlock（status/思考/流式文本），6s 后正式 Agent 消息落定，实时块清空。
- 邀请弹窗：显示可邀请的频道成员，多选后邀请成功，成员数 2→3。
- 第二用户登录后：频道在侧栏可见（自动挂载）、我的会话/公开会话分组、会话邀请卡片（接受/拒绝）；接受后直接打开共享会话。
- USTC 尝试：aw-pi + ustc 在本轮触发 `harness 失败熔断(budget ×3)`（外部额度/凭据问题），未作为验收通过；流式证据改用本机 LM Studio 本地模型，仍走同一 aw-pi 内核/同一事件链。

## 4. 边界

- 会话共享的前提是**先成为频道成员**；频道加入仍是 public+open / owner 批准（owner 可在成员面板批准），未新增「按邮箱直接拉频道」的通讯录邀请 UI。
- HITL 审批卡已在会话时间线实现（批准/拒绝；提问跳运行时），但本轮无真实 dcw/HITL 场景触发，未做 live 宣称。
- 群聊 `chat_messages` 仍保留为频道级历史/API 面，但对话页不再渲染；历史可用迁移脚本归入会话。
- 会话 composer 的任务模式默认 lead clone；要指定其他 Agent 用消息 `@` 或群聊底部 Composer。
- 会话活动上限默认 8；本轮验收前清理了历史活动会话，生产可通过 `workshop.max_active_sessions_per_channel` 调整。
- 未改版本号、未提交、未发布；桌面安装版 0.24.8 不含本轮新前端。

## 5. 关键文件

- 后端：`db/session-member.repo.ts`、`db/channel-session.repo.ts`、`db/database/migrations-session.ts`、`runtime/manager/session-sharing.ts`、`runtime/manager/a2a.ts`、`runtime/manager/admin-agents.ts`、`runtime/manager/admin-channel.ts`、`runtime/manager/access.ts`、`api/workshop/channels/[id]/sessions/**`、`api/workshop/sessions/invites/**`、`api/.../members/{join,approve}`。
- 前端：`components/workshop/session-chat/*`、`composables/workshop/useSessionChat.ts`、`ChatSessionHost.vue`、`console/SessionMiniList.vue`、`Composer.vue`、`composer/ComposerToolbar.vue`、`pages/workshop/w/[wsId].vue`、`NotificationCenter.vue`。
- 测试：`tests/session-sharing.test.ts`、`tests/session-conversation-start.test.ts`、`tests/session-timeline-messages.test.ts`、`tests/chat-session-host-contract.test.ts`。

## 6. 证据

- `ui-welcome.png` — 新对话欢迎态
- `ui-session-chat.png` — 会话页（aw-pi 最终回复）
- `ui-live-stream.png` — 流式执行块
- `ui-shared-session.png` — 多用户共享时间线 + 任务线
- `D:/tmp/aw-sharing-acceptance.json` — 多用户 API 验收原始输出
