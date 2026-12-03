# 会话扁平化、受邀接入、断线续跑与双驱动开发计划

> 状态：**已实施并发布（2026-12-03，v0.26.0）**；S0/G001–G009 按计划落地；第三轮补齐 30 秒 `SessionRecoveryService` 对账与 `GET /sessions/:sid/recovery`、暂停 root 不再占执行位且恢复重排队尾、HITL `platform_session_id` 落库/过滤。
> 实施报告：`evidence/2026-12-03-session-scope-implementation/REPORT.md`、`evidence/2026-12-03-g006-recovery/REPORT.md`、`evidence/2026-12-03-session-flatness-release/REPORT.md`
> 基线：`main` `01aaef3b`（0.25.0）+ 0.26.0 工作树
> 依据：`evidence/2026-12-03-session-runtime-acceptance/REPORT.md`
> 关联：`docs/design/agentteam-task-queue-supervision-continuity-memory.md`
> 版本：0.26.0

---

## 0. 先给结论

本轮需求可以拆成 6 条主线和 30 个可优化点。代码核查后，结论是：

1. **“只展示这个频道下的 session”在服务端已经是按 `channel_id` 查询，不是跨频道串数据**；真正的问题是**每次都把该频道全部 session（含已关闭）一次性加载**，并且 `loadSessionSummary`/`ChatSessionHost` 为了拿一条会话会拉整张清单，形成 O(N)+N+1 读放大。需要做的是**分页 + 计数聚合 + 选中会话详情化**，不是再造一个列表。
2. **受邀用户链路目前是断的**：邀请创建要求对方已是频道 active 成员；接受邀请也要求频道成员；接受后不会把频道挂到对方 workspace；邀请收件箱还按当前聚焦频道过滤。非成员即使收到邀请也无法接受。需要补“频道访问 + 自动挂载 + 全局邀请收件箱”，但**不能通过实例化 Channel 模板来解决**——模板实例化会新建一个 channel，和原 session 不是同一个，必须挂载**同一个 channelId**。
3. **消息/任务双驱动目前只对了一半**：`@Agent` 消息确实走 mailbox、不会隐式建任务；但没有 `@` 的消息只是“人类闲聊”，不会发给 Leader；任务模式不解析 `@`、也不传 `assigneeId`，永远落到 Leader clone；WebUI 没有 `/task` 语法。
4. **断线续跑已有底座但不完整**：mailbox 有 claim CAS、任务有 generation/lease fencing、服务重启会重投 leaf `ASSIGNED/WORKING` 的 assign；但没有任务级 `/resume`、没有“用户中断回合”的暂停语义、没有任务存活对账（消息 dead 后任务可能停在 WORKING），HITL 拒绝/统一应答路径也不会唤醒已死回合。
5. **人工收口缺失**：`POST /tasks/:id/complete` 只接受 assignee 的 agent token，人类 UI 不能标记完成；`SessionTaskPanel` 是只读的；`cancel` 只允许 channel owner，session owner 无法终止自己会话里的任务。并且 composer 发出的任务带 `mode:'goal'`，现有 root deadline 对 mode 根豁免，**这类任务天然没有 root 超时**，只能靠 stall 或人工，必须补硬上限和人工按钮。
6. **四个工作台模式确实没有 session 隔离**：`CenterPane` 只把 `chatSessionId` 传给 ChatSessionHost；时间线/泳道/任务板/同屏只拿 `channelId`，直接读 channel 级 events/tasks/agents。AEP 信封没有 `sessionId`，`channel_events` 没有 `session_id`，`agent.status` 也不带 session。结果就是同一频道多个 session 的流式输出、任务、成员在四个模式里混在一起。修复方向是**给事件/实体/查询补平台 session 维度 + 全视图接收 `selectedSessionId`**，不是为每个 session 再造 ChannelRuntime。

设计上建议保持：

- **一个 Channel 一个 ChannelRuntime**，**一个 session clone 一个 AgentRuntime**；不要为每个 session 复制 ChannelRuntime。
- ChannelRuntime 负责路由/订阅/调度；session 只持有 clone 集合、访问控制、绑定快照。
- 任务恢复用**可恢复暂停（paused overlay）**，不新增第 8 个 TaskState，避免把状态机、调度器、UI 全部改一遍。
- 受邀用户挂载**已存在的 channel**，绝不为了“加载模板”新建 channel。
- Session 隔离是**投影维度**：事件/实体带 `sessionId`，API 支持 session 查询，前端统一 selector；运行时对象仍是每 Channel 一个 ChannelRuntime、每 clone 一个 AgentRuntime。

### 0.1 评审修正（2026-12-03，必须先行）

架构评审确认方向可行，但原计划有 3 个阻塞项和 7 个主要缺口，实施顺序调整如下：

**阻塞项**

1. **WS 传输层必须按 session 鉴权，不能只靠前端过滤**：当前 `ChannelStream` 向所有 channel 订阅者广播全部帧；外部受邀成员加入后，会收到私有 session 的消息/任务/流式帧。必须在 `publish`、ring 重放、`channel.snapshot` 三个入口按 peer 的可读 session 过滤；REST 同样不能“不带 sessionId 就返回全频道”。
2. **`channel_agents.session_id` 必须先于 G005**：`wireMember`/lanes/remove API 依赖它。先做 `G008a`（三列 + 回填 + remove API），再做 G005；UI 清理放 `G008b`。
3. **任务列必须先于暂停/恢复**：`paused_at`/`hard_deadline_at`/`client_task_id` 在 G006 使用，必须在 G006 之前完成迁移；且新列如果在 `migrateLegacySchema` 的 tasks rebuild 之前加入，必须同步两处 `tasks_new` 列清单。

**主要缺口与修正**

- **暂停不是新状态，但必须门禁所有写入**：`applyEvent`、`complete`、`dispatch`、子任务汇总、stall 规则、root deadline 都必须检查 `paused_at`；暂停期间 abort 产生的 error 事件不得转 FAILED。必须枚举的门禁点：`processMessage` 开工、`TaskEngine.dispatch/create`、scheduler `roundIsCurrent/execute`、`rules.ts` stall、`onChildCompleted`、`complete/refuseTask`、queue 投影。
- **暂停根不能继续占 channel active root**：root queue 是频道级，暂停 WORKING root 会饿死其他 session 的 lead 根。暂停时把该根 demote 到队列尾部（或从 activeRoot 排除并显式标记 `blockedByRoot`），恢复时重新排队；`rootQueueSeq` 需可更新。
- **恢复必须换 lease 且做 CAS**：`redeliverAssign` 不轮换 generation/lease，不能直接用于暂停恢复/重启对账。新增 `reissueAssign`（takeLease generation+1 + 新 lease + 投递 + 原子 CAS 期望 generation/lease），旧 worker 迟到事件才真正被丢弃；reconcile 必须先 re-read 校验，再在同一同步段投递，跳过 paused/legacy/HITL/项目根。
- **暂停不能触发 legacy recovery hold**：`holdLegacyActiveTasks` 会把 `revoked_at` 或旧 fence 的 pending/consuming assign 标成 hold。暂停必须先作废旧 assign、换新 lease 且 `revokedAt=null`，或让 boot checker 跳过 `paused_at` 任务；否则一次崩溃会封锁整个 channel。
- **硬超时语义统一**：到期 → abort 当前回合 + `paused_at=now` + `pause_reason=HARD_DEADLINE`，不自动 FAILED/CANCELED；人工决定继续/终止/完成。更新测试 10。现有 6h “硬上限”实际不是硬：entry/reassign 的 soft deadline 刷新没有按 `createdAt+ROOT_BUDGET_MAX_MS` 封顶；必须封顶所有刷新，并在独立 reaper 对所有 root（含 mode）检查 `createdAt+MAX`。暂停时长是否计入硬上限要明确（建议计入），暂停时保存剩余 soft budget，恢复时按 `min(now+remaining, hard)` 重臂。
- **回合中断要能定位到具体 turn**：`AgentStatusView` 增加 `currentMessageId`/turn key；`interruptTurn` 只 abort 匹配的 message/task，新增 `user interrupt`/`task pause` reason 并加入 `interruptedWithoutSettlement`；中断前未启动的 pending 消息也要打标记。部分输出要落真实 `ROLE_AGENT` 消息（不能只靠 8k delta 本地变量），任务 turn 统一转 task pause，不建会话续跑。
- **人工完成要 abort 根自身回合并取消根 HITL**：只取消子树不够；root 的 supervise/assign turn 可能继续派发。完成/终止要按 task/agent 取消所有 HITL kind，并同步 finalize `hitl_requests`（`cancelled`），不能等 phantom sweep 标 `failed`。项目来源根要经 ProjectService/hook，不直接绕过。
- **HITL 需要平台 session 持久化**：`hitl_requests` 新增 `platform_session_id`（现有 `session_id` 是 harness 引擎会话）；暂停/终止按 task/agent 取消所有 HITL kind，不能只依赖 `cancelPendingForTask`。
- **Session Lead 不能靠 `memberMap[channel.leadAgentId]` 即时猜**：创建 session 时固化 `lead_base_id/lead_clone_id`（或 `session_role='lead'`），Leader 变更/缺失时返回 `SESSION_LEAD_UNAVAILABLE`；composer 用显式 audience/target，不靠“有没有 @”猜。
- **Session root queue 不能冒充 channel active root**：返回 `channelActiveRootId`、`sessionActiveRootId`（仅当 channel active root 属于本 session 时非空）、全局排队位次、`blockedByRootId`。
- **分页/权限细节**：session 列表用 `created_at` 游标（`last_active_at` 可变，不适合深分页）；事件历史返回 `hasMore`（limit+1 lookahead）；无 sessionId 的 events/tasks/queue 仅 owner/admin；普通成员必须带 sessionId 且通过 `requireSessionRead`。
- **项目会话不参与 clone 回填**：project 会话是身份映射（key=value），`channel_agents.session_id` 回填必须排除 `instance_kind='project'` 且 key=value 的行，否则 project leader 会被错误赋予平台 session。
- **HITL/记忆共享语义**：`scope='shared'`/team 记忆是 Channel 级，不盖当前 clone 的 session；只有 private/session 记忆才有 platform session。HITL 的可见性不能因 session 归因缺失而丢失，授权审批仍按原策略 fail-closed。
- **恢复次数拆分**：`auto_resume_count` 与人工 resume 分开；自动 reconcile 也计入上限，超过则 `paused_at=RECOVERY_EXHAUSTED`，不无限重投。`dead` assign 在恢复时直接暂停，不复活 poison task。
- **恢复要写时间线**：`markServerRestart` 只记 harness continuity；session task 用 `appendSessionSystemMessage`，channel 级任务需要等价系统消息；恢复事件只写一条，不每 30s 重复。
- **测试机 `mode:'loop'`**：硬上限作用于 root 总生命周期，但 loop 的 `maxIterations/maxDurationMs` 仍是主边界，需在文档/测试中说明。


**调整后的执行顺序**

```text
S0 单视图走通（events session_id + envelope + timeline + 私有 WS 过滤）
→ G002 列表分页/计数
→ G008a channel_agents 元数据 + remove API
→ G004 双驱动
→ G005 全视图 session 作用域
→ G007a 任务列 + 硬超时门禁
→ G006 暂停/恢复/对账
→ G003 外部邀请
→ G008b UI 清理
→ G009 全量验收
```

---

## 1. 需求理解与验收口径

### R1. 会话列表扁平化、按频道加载、显示下属 session 数量

需求原文拆解：

- 会话列表不要一次性全部加载；
- 用户点击“频道会话列表”中的某个频道后，只展示属于这个频道实例的 session；
- 在频道行上能看到该频道下属 session 数量；
- 扁平化管理。

**验收口径**

1. 首屏只请求频道清单 + 聚合计数，不请求任何 session 明细；频道行显示 `N 会话`（tooltip 可给 `进行中 X / 已关闭 Y`）。
2. 点击频道后只请求该 `channelId` 的 session 第一页；切换频道取消上一频道请求，不把上一频道结果合并进来。
3. 会话列表支持游标分页，默认 30、最大 100；滚动/“加载更多”只追加当前频道。
4. “我的 / 公开 / 邀请”在同一个频道内是**一个扁平有序列表**，行内 badge 表达可见性、状态、成员数；不再把不同频道的 session 聚到一个列表。
5. 打开某条 session 只请求该 session 详情 + 消息 + 任务，不再拉整张频道 session 清单。

**边界**：频道清单仍然属于 workspace 挂载范围；本需求不把 workspace 层级也扁平掉。

### R2. 公开 session 邀请外部用户，受邀者拿到频道和 session

需求原文拆解：

- 公开 session 可以邀请其他用户进入做群聊；
- 受邀用户也要有这个 session；
- 受邀用户的“频道会话列表”要加载对应的 Channel；
- 用户能通过频道列表里的 Channel 点进去找到这个 session；
- 没有则创建/加载，有则直接加入。

**关键澄清（架构事实）**

当前 `channel_templates` 是**创建蓝图**，`instantiate` 会 `createChannel()` 生成一个新 `channelId`，不会复制原 channel 的 session/members（`server/services/workshop/runtime/manager/channel-templates.ts:198-250`）。因此：

- 正确做法：把**同一个 `channelId`** 挂到受邀用户的 workspace（`ensureChannelWorkspaceMount`），再把该用户加入 session；
- 错误做法：给受邀用户实例化模板/新建 channel——他会得到另一个频道，永远看不到原 session。

**验收口径**

1. 对公开 session，邀请人可以邀请“非频道成员”的用户（通过用户目录搜索，而不是只列当前频道成员）。
2. 受邀用户接受时，按频道 `visibility/joinPolicy` 处理：
   - `public + open`：自动成为 active 频道成员；
   - `public + owner_approve`：生成频道加入申请，频道 owner 批准后才能激活 session 邀请；
   - `private`：只有频道 owner/admin 可以邀请并直接加入（普通 session owner 邀请外部用户必须走频道 owner 审批）。
3. 成为 active 频道成员后，自动挂载到受邀用户的默认 workspace（复用 `ensureChannelWorkspaceMount`），返回 `workspaceId/channelId/sessionId`。
4. 受邀用户的侧栏出现该频道和该 session；点击频道只看到该频道下他可见的 session；点击 session 若是 `invited` 则自动接受/加入，若已是 active 则直接打开。
5. 邀请收件箱是**全局**的（跨频道），不再只在当前聚焦频道显示；接受后前端刷新 workspace 并跳转到 `?channel=...&session=...`。
6. 非成员、跨频道、私有 session、产线无授权用户均不能通过该链路越权；产线频道沿用 `requireLineMode`。

### R3. 断线/中断后的续跑

需求原文拆解：

- 执行过程中断线；
- 用户中断回答；
- 继续对话时继续先前状态；
- 没做完的任务能接着做。

这里必须区分三层，不能用一个“重连”概念糊在一起：

| 层 | 现象 | 服务端状态 | 目标行为 |
|---|---|---|---|
| L1 传输断线 | WebSocket 断开/网络抖动 | 任务和回合继续执行 | 重连后按 seq/snapshot 补齐消息、任务、HITL；不重复执行 |
| L2 用户中断 | 用户点“停止回答”/中断任务 | 回合被 abort | 明确进入“可恢复暂停”，保留部分输出/任务进度；用户可“继续” |
| L3 进程/服务崩溃 | 服务重启、harness 进程死亡 | 回合丢失，任务可能 WORKING | 启动对账：健康 leaf 任务自动重投；不确定/有副作用的任务转暂停，等人工确认 |

**验收口径**

1. L1：断网 30s 再恢复，时间线不丢消息、不重复；运行中的任务仍只有一条执行链；HITL 弹窗恢复。
2. L2：用户中断后，回合状态显示“已中断”，保留已产生的部分输出；点击“继续”后，同一 session/agent 带着“上次未完成”的上下文继续；不会静默丢弃。
3. L3：`kill -9` 服务后重启，非终态 leaf 任务自动续跑并落一条“服务重启恢复”时间线；被判定为不确定的任务进入暂停，提供“继续/终止”，不自动重放有副作用的写操作。
4. 恢复必须幂等：重复点击继续、重复重连、旧 worker 迟到事件都不能产生第二次执行/第二次写。
5. 恢复要有上限：自动恢复次数、任务硬超时、重试次数三者共同兜底；超过上限必须人工裁决。

### R4. 人类手动标记完成/终止

**验收口径**

1. 会话 owner/管理员可以在会话任务面板对 root/子任务执行：
   - 标记完成（必须填写说明，落为人工交付物/审计事件）；
   - 终止（取消任务树，中断运行中的回合，作废待批 HITL）。
2. 标记完成对 root 任务：若有未终态子任务，先取消子树（确认文案明确写出数量），再把 root 置 `COMPLETED`，`closeReason=HUMAN_COMPLETE`；不允许留下“父完成、子还在跑”。
3. 终止 = 现有 `cancelTree` 语义 + 用户权限入口；不能只取消单个节点而留下子任务。
4. 终态任务重复操作幂等；已 `COMPLETED/FAILED` 的任务不能再“终止”，返回明确 409。
5. 所有人工收口写入任务 history、时间线系统消息和 session brief；不能只改数据库状态。
6. UI 每个操作都有就地二次确认；取消/终止是破坏性操作，遵循仓库既有的 `ConfirmPopover` 约定。

### R5. `@` 即时消息 与 `/task` 任务双驱动

**验收口径**

1. **消息模式**（默认）：
   - `@Agent` → 只走 mailbox/A2A immediate message，`requireReply=true`，不创建 task；
   - 无 `@` → 默认发给该 session 的 **Leader clone**（不是人类闲聊，也不是广播）；
   - 只 `@人类` → 人类群聊消息（保留多人会话的闲聊能力）；
   - 文本以 `/task` 开头 → 不走消息 API，转任务 API（见下）。
2. **任务模式**（composer 选中“任务”）：
   - 有 `@Agent` → 该 clone 为 assignee；
   - 无 `@Agent` → Leader clone；
   - 多个 `@Agent` → 失败关闭（400），要求明确一个 assignee，不能猜；
   - `@人类` 不参与 assignee 解析。
3. `/task` 语法：
   - 消息模式下输入 `/task <标题>\n<描述>`，客户端切到任务模式并去掉前缀后提交；
   - 任务模式下手写 `/task` 前缀也被剥离；
   - 空 `/task` → 400；
   - 服务端 message 路由对 `/task` 前缀 fail-closed（`TASK_ENDPOINT_REQUIRED`），防止别的客户端把任务当聊天发。
4. **下发任务只能走任务模式或 `/task`**；普通消息永远不产生 task。后端不提供“根据文本意图自动建任务”的路径。
5. 时间线要能区分“即时消息”和“任务派发/结果”：消息行没有任务卡，任务行有任务状态/结果卡。
6. 默认 Leader 必须来自 session 的 `memberMap[channel.leadAgentId]`（clone），不能落回频道基础 lead；否则消息会绕过 session 隔离。

### R6. 全工作台按选中 session 加载、渲染与实时消费

需求原文拆解：

- 四个模式（时间线 / 泳道 / 任务板 / 多频道同屏）都不能只按挂载 Channel 响应；
- 所有 Agent 工作台前端都要按用户选中的 session 做 load 渲染和实时渲染；
- 所有事件都要有 session 隔离；
- AgentRuntime 消费时要有对应 session 字段标识；
- 用户点击 session 后，各视图直接按 session 查询和渲染；
- 实时消费也要适配；
- 当前逻辑有问题，需要核查并修复。

**验收口径**

1. **选中态唯一**：页面只有一份 `selectedSessionId`（URL `?session=` 同步）；侧栏、顶部会话条、时间线、泳道、任务板、同屏、小镇、Inspector、LiveAgentBar 都读这一份。切换 session 不要求先回对话页。
2. **加载隔离**：每个视图按 `channelId + sessionId` 请求/过滤；不在前端“先拉全频道再自己猜”。历史 API（events/tasks/queue/agents/memory）支持 `sessionId` 参数，且只返回该 session 可读数据。
3. **实时隔离**：AEP 信封统一带 `sessionId`；`agent.*`、`task.*`、`a2a.message`、`hitl.*`、`agent.member`、`memory.saved` 进入视图前都按 session 过滤。不同 session 的流式 delta/工具块不能混进当前时间线/泳道。
4. **AgentRuntime 标识**：每个 session clone 的 runtime 有 `trustedSessionId`；回合内产生的状态/流式/工具/回复事件都带 `x-aw-session-id`，`agent.status` 的载荷也带 `sessionId`。
5. **无 session 不假装有数据**：未选中 session 时，四个模式显示“选择会话后查看”的诚实空态，不展示频道级混合数据；多频道同屏每列独立选择 session，未选择的列同样显示空态。
6. **四模式逐项**：
   - 时间线：只显示该 session 的持久事件 + 实时帧；向上翻页只在 session 范围内；
   - 泳道：只显示该 session 的 clone 成员；添加/移除/编辑/停止都作用于 session clone，不是频道基础成员；
   - 任务板：只显示该 session 的 task 树；root 队列展示“本会话根任务”，不把其他 session 的 active root 当成当前活跃根；
   - 多频道同屏：每列绑定该频道的选中 session，列头显示 session 标题；事件/任务/成员都按列 session 过滤。
7. **其余工作台面**：小镇（3D/2D 场景）、Inspector（成员/任务/记忆/统计）、右栏成员名册、底部 LiveAgentBar、任务/Agent 抽屉、HITL 铃铛都必须携带/展示 session 上下文；点击通知/任务能定位回对应 session。
8. **不改变运行时对象分层**：仍然是每 Channel 一个 ChannelRuntime、每 session clone 一个 AgentRuntime；本次是**投影/查询/订阅的作用域补齐**，不是复制 ChannelRuntime。

**边界**

- `chat.*`（v17 频道群聊）、`daq.*`/`dcw.*`/`device.*`/`ops.*` 是 Channel 级事实，不属于任何 session；session 视图默认不展示，频道级视图（如 LineOperationsPanel）保留并标注“频道级”。
- `hitl.payload.sessionId` 目前是 **harness 引擎会话 id**，不是平台 session；新增 `platformSessionId` 字段，避免同名冲突。
- 独立 `/town` 的 `allChannels` 模式仍可做频道级总览；工作台内的小镇视图必须 session 化。

---

## 2. 验收报告复核：可优化空间

| # | 现状/报告发现 | 代码锚点 | 影响 | 优先级 | 本轮动作 |
|---|---|---|---|---|---|
| O1 | 频道 session 列表无分页、无 status 过滤，包含 closed；每行 `sessionSummaryOf` 再查成员数，N+1 | `db/channel-session.repo.ts:64,130`; `sessions/index.get.ts:28-31`; `manager/session-sharing.ts:129-147` | 会话多时首屏慢、流量大 | P0 | 分页 + 聚合计数 + 批量 summary |
| O2 | `useSessionChat.loadAll` 为了拿当前 session 拉整张频道清单 | `app/composables/workshop/useSessionChat.ts:208-280` | 打开一条会话 O(N) | P0 | 改用 `GET /sessions/:sid` |
| O3 | `ChatSessionHost` 15s 轮询整张清单 | `app/components/workshop/ChatSessionHost.vue:59-95` | 持续读放大 | P0 | 轮询 stats，不轮询全量 |
| O4 | 频道行只有成员/忙/任务，没有 session 数 | `ChannelSessionList.vue:111-117`; `channels.get.ts:22-30` | 无法做下属数量 label | P0 | channel DTO 加聚合计数 |
| O5 | 邀请只允许 active 频道成员；接受也要求频道成员 | `manager/session-sharing.ts:190-195,225-239` | 外部用户收到邀请也无法接受 | P0 | 目录搜索 + 频道 join/mount |
| O6 | 接受邀请不挂载频道 | `session-sharing.ts:225-239`；对照 `channels/[id]/members/join.post.ts:30-37` | 接受了也看不到 | P0 | accept 内 `ensureChannelWorkspaceMount` |
| O7 | 邀请收件箱按当前频道过滤；频道未挂载时永远看不到 | `SessionMiniList.vue:33-50` | 邀请黑洞 | P0 | 全局邀请区 + 深链 |
| O8 | 非 owner 成员访问 `/channels/:id`、`/agents`、`/queue` 是 owner-only | `manager/access.ts:106-112`; `channels/[id]/index.get.ts:18` | 受邀者页面可能局部 403 | P1 | 读面按 active member 放宽或 UI 不请求 |
| O9 | 无 `@` 消息不投 Leader | `manager/a2a.ts:219-230`; 测试 `session-timeline-messages.test.ts:109-121` | 默认对话不符合新需求 | P0 | 服务端默认 Leader |
| O10 | `@` 只在正文匹配，composer 不传 target id | `a2a.ts:207-217`; `SessionComposer.vue:93-107`; `useSessionChat.ts:377-380` | 同名/改名歧义；任务无法指定 assignee | P0 | 显式 `toAgentId/assigneeId` |
| O11 | WebUI 无 `/task` 解析；任务模式不解析 `@` | `SessionComposer.vue:149-153`; `useSessionChat.ts:391-407` | 双驱动不成立 | P0 | 客户端解析 + 服务端参数 |
| O12 | 任务 complete 只接受 assignee agent token；session panel 只读 | `tasks/[id]/complete.post.ts:43-47`; `SessionTaskPanel.vue:43-85` | 人类无法收口 | P0 | 人类 resolve API + UI |
| O13 | 无任务 `/resume`、无暂停语义；消息 dead 后任务可能停在 WORKING | `manager/schedules.ts:16-79`; `message.repo.ts:136-143` | 断线后卡死 | P0 | paused overlay + resume + 对账 |
| O14 | 无回合级中断 API；`abortTask` 只管任务；runtime stop 释放 claim 但不收口任务 | `agent-runtime/state.ts:338-351`; `message.ts:536-544` | 用户中断不可恢复 | P0 | turn interrupt + partial 持久化 |
| O15 | `mode:'goal'` 任务不受 root deadline 约束 | `manager/tasks.ts:114-123`; `task-engine/policy.ts:103-109`; `scheduler-loop/tick.ts:75-82` | 任务可无限运行 | P0 | 所有 root 的硬上限 |
| O16 | 无移除 session worker API/UI；候选过滤靠名字含 `·session·` | `admin-agents.ts` addSessionAgent；`SessionChatView.vue:73-78` | 成员生命周期不完整；改名误判 | P1 | `channel_agents.session_id` + remove API |
| O17 | session clone 全部 role=worker，无明确 session lead 投影 | `agents/session-clone.ts:141-155` | 默认路由/UI 语义靠约定 | P1 | session_lead 投影 |
| O18 | root 队列按 channel 串行 | `task-engine/views.ts:119` | 多 session 根任务互相排队 | P2 | 暂不改；评估后另立项 |
| O19 | 取消 FAILED 任务 UI 允许、API 409 | `useTaskBoardMenu.ts:38-40`; `manager/tasks.ts:624-626` | UI 假动作 | P1 | UI 与 API 对齐 |
| O20 | HITL 拒绝/统一 respond 不补发 resume note；取消的 hitl_requests 异步 sweep | `decide.post.ts:176-185`; `hitl/pending.get.ts:33-35` | 回合死掉后任务卡住 | P1 | 决策全分支补 notice + 同步 finalize |
| O21 | 每 session 一个 ChannelRuntime | 报告结论 | 会复制 bus/scheduler/queue | 不做 | 保持每 Channel 一个 |
| O22 | AEP 信封没有 `sessionId`；前端靠 clone id 间接过滤 | `shared/workshop-protocol.ts:438-447`; `ws/publish.ts:14-28` | 非对话视图无法可靠隔离 | P0 | 信封/落库/快照统一加平台 session |
| O23 | `agent.status`/`queueContext` 不带 sessionId；`emitExternal` 合成 source 也没有 | `agent-runtime/state.ts:197-214,353-363` | 流式/工具/状态无法按 session 归因 | P0 | runtime 记录 trustedSessionId 并盖章 |
| O24 | `channel_events` 无 session_id；history 只按 agent/task 过滤 | `db/database/schema.ts:208-219`; `channels/[id]/events.get.ts:11-47` | 时间线翻页会拉出别的 session | P0 | 加列/索引 + 查询参数 |
| O25 | `events/tasks/agents/queue` 读面走 `getChannelForUser`（owner-only） | `events.get.ts:28`; `tasks/index.get.ts:22`; `agents/index.get.ts:25`; `queue.get.ts:17` | 受邀成员/普通成员看不到历史，实时快照有但刷新 403 | P0 | 改为 active member + session read |
| O26 | 时间线/泳道/任务板只接收 `channelId`，不接收 session | `CenterPane.vue:1-60`; `TranscriptTimeline.vue:29`; `AgentLanesView.vue:30`; `TaskBoardView.vue:32` | 四个模式全部显示频道混合数据 | P0 | props + selectors |
| O27 | 任务板使用 channel 级 `entities.tasks` 和 channel rootQueue | `useTaskBoardTasks.ts:17-30`; `TaskBoardView.vue:44-63` | 其他 session 的任务/根占位 | P0 | session filter + session root 投影 |
| O28 | 同屏/小镇/Inspector/LiveAgentBar 都是 channel/workspace 级 | `MultiChannelView.vue:35-55`; `TownView.vue:65-70`; `InspectorPanel.vue:19-23`; `LiveAgentBar.vue:30-45` | 工作台其余面继续泄漏 | P0 | 全量 session 化 |
| O29 | `hitl.sessionId` 是 harness 会话 id，语义冲突 | `shared/workshop-protocol.ts:220` | 前端可能拿它当平台 session | P0 | 新增 `platformSessionId` |
| O30 | session 选中态只传给 ChatSessionHost；切换视图丢失 | `app/pages/workshop/w/[wsId].vue:63-70`; `CenterPane.vue:22,41-48` | 用户点 session 后其他视图无响应 | P0 | 单一 `selectedSessionId` 贯通 |

**明确不做**

- 不把 ChannelRuntime 下沉到 session；不为每个 session 建独立 scheduler/bus/root queue。
- 不支持 session 直接换产线（跨线仍是 `SESSION_PRODUCT_NOT_BOUND` 安全边界）；换线走 Channel 级重建或新 session。
- 不自动重放有副作用的写操作；恢复必须重新走 HITL。
- 不做 token 级“从半个 token 继续”；回合恢复是**上下文级续跑**（保留部分输出 + 任务成果 + 重新执行未完成步骤）。

---

## 3. 目标架构

### 3.1 对象与职责

```text
Workspace
  └─ Channel (共享实例, 一个 channelId)
       ├─ ChannelRuntime (每 Channel 一个: 路由/订阅/广播/scheduler/懒装配)
       ├─ channel_members (owner/admin/member)
       └─ Session (对话/任务/共享边界)
            ├─ member_map: baseAgentId -> cloneId
            ├─ session_members: 人类 owner/member/invited
            ├─ AgentRuntime × N (每 clone 一个: process/mailbox/execLock/memory/turn)
            └─ Task tree (session_id 归属; root queue 仍 Channel 级)
```

新增两个**编排层**，不改变运行时对象数量：

- `SessionLeadResolver`：从 `memberMap[channel.leadAgentId]` 解析默认目标；消息/任务共用。
- `SessionRecoveryService`：聚合未终态任务、中断回合、pending HITL、最后 seq，给 UI 一个恢复快照；负责 L3 对账。

### 3.2 双驱动路由

```text
Composer
  ├─ 消息模式
  │    ├─ @Agent(cloneId) ──► POST /sessions/:sid/messages {toAgentId}
  │    │                       └─► Mailbox.enqueue ──► AgentRuntime turn (no task)
  │    ├─ 无 @ ─────────────► 同上, toAgentId = SessionLeadResolver()
  │    └─ 仅 @人类 ─────────► 人类闲聊行 (no agent turn)
  └─ 任务模式 / `/task`
       ├─ @Agent ───────────► POST /sessions/:sid/tasks {assigneeId}
       ├─ 无 @ ─────────────► assigneeId = SessionLeadResolver()
       └─ 多 @ ─────────────► 400 TASK_ASSIGNEE_AMBIGUOUS
```

服务端是权威：消息 API 永不建 task；任务 API 永不把普通消息当 task；`/task` 前缀在消息 API fail-closed。

### 3.3 会话列表数据流

```text
GET /channels ──► channel rows + sessionCount/activeSessionCount (聚合 SQL)
点击频道 ──► GET /channels/:id/sessions?limit=30&cursor=...&status=active
         └─► 只渲染该频道第一页; “加载更多”追加
打开 session ──► GET /channels/:id/sessions/:sid (详情)
             + GET messages/tasks/brief/recovery
```

### 3.4 受邀用户流

```text
A 邀请 B 加入公开 session S (channel C, public)
  ├─ B 已是 C active 成员: 只建 session invite
  └─ B 不是成员:
       ├─ C public + open: B 直接 active 加入 C
       ├─ C public + owner_approve: B 的频道加入申请 pending
       └─ C private: 只有 C owner/admin 可发邀请并直接加入
B 接受:
  1. 确保 C active 成员 (否则明确报 CHANNEL_JOIN_PENDING / CHANNEL_PRIVATE)
  2. ensureChannelWorkspaceMount(B, C)  ← 挂同一个 channelId
  3. session_members(B) invited -> active
  4. 返回 workspaceId/channelId/sessionId
前端:
  wsStore.load() → 选中 C → 打开 S (?channel=C&session=S)
```

### 3.5 恢复状态机

回合（turn）：

```text
idle ──user message──► running ──reply──► completed
                         │
                         ├─ user interrupt ──► interrupted ──resume──► running
                         ├─ watchdog/error ──► failed
                         └─ server crash ───► (no row) / interrupted marker
```

任务（task）不新增状态，用 `paused_at` 叠加：

```text
非终态 + paused_at IS NULL  = 正常执行/等待
非终态 + paused_at NOT NULL = 可恢复暂停
  pause:   abort turn + revoke lease + cancel pending HITL + paused_at=now
  resume:  paused_at=null + generation+1 + new lease + assign + resume brief
  human complete: children cancel + COMPLETED(HUMAN_COMPLETE)
  human terminate: cancelTree + CANCELED(HUMAN_TERMINATE)
```

### 3.6 全工作台 session 投影层

问题根因不是“ChannelRuntime 不够多”，而是**事件与实体投影缺少平台 session 维度**：对话页能隔离是因为每个 clone 只属于一个 session，前端按 clone id 过滤；其他四个模式直接读 `channelId` 级 events/tasks/agents，所以显示混合数据。

目标数据流：

```text
AgentRuntime (trustedSessionId = cs-xxx)
  └─ emit event + source.metadata['x-aw-session-id']=cs-xxx
       └─ ChannelBus
            └─ ws/publish({ sessionId: cs-xxx })
                 ├─ AepEnvelope.sessionId = cs-xxx
                 ├─ channel_events.session_id = cs-xxx (持久化/回放)
                 └─ 前端 events store: ring + bySession 索引
                      └─ 视图 selector: timeline(channelId, sessionId)
                                        tasks(channelId, sessionId)
                                        agents(channelId, sessionId)
```

四条规则：

1. **平台 session 只有一个名字**：`sessionId = cs-…`。harness 引擎会话 id 继续叫 `sessionId` 会冲突，HITL 载荷新增 `platformSessionId`；`AepEnvelope.sessionId` 明确为平台 session。
2. **每个事件都能回答“属于哪个 session”**：
   - task 事件 → `task.sessionId`；
   - agent 事件 → source metadata `x-aw-session-id`，缺失时用 `sessionIdOfAgent(channelId, agentId)`；
   - a2a.message → message 行的 `session_id` / metadata；
   - hitl → `sessionIdOfAgent`；
   - agent.member/memory.saved → 事件产生处带 session；
   - chat/daq/dcw/device/ops → 显式 `scope='channel'`，没有 sessionId。
3. **实体视图也带 session**：`AepSnapshot.agents/queue` 增加 `sessionId`；`TaskView` 增加 `sessionId`；消息快照从 metadata/行读取。这样前端 store 不需要为每个视图再请求一次。
4. **视图统一接收 `sessionId` prop**：没有 session 就不渲染频道混合数据；切换 session 触发 selector 重算/历史重拉，实时帧继续进 ring，但只进入当前 session 的 selector 结果。

**后端选择**：保留“每 Channel 一条 WS 订阅 + 全量快照”，在服务端 `publish`/history/query 上补 session 维度；不新增 per-session WS 连接（会放大连接数且切换 session 要重订阅）。如果后续单频道 session 规模过大，再加 `sub` 的可选 `sessionId` 过滤（P2）。

**为什么不是 per-session ChannelRuntime**：ChannelRuntime 的职责是路由/订阅/调度/bus；session 隔离是“事实的归属字段 + 查询投影”。复制 runtime 会产生多套 scheduler/root queue，且同一 Channel 的审批/日志不再单一事实源。

---

## 4. 数据模型与迁移

所有迁移必须是**幂等、可回滚、向后兼容**；沿用现有 `migrateAddColumn` 风格，契约版本同步 bump。

### 4.1 `channel_agents`（P1，支撑移除/候选过滤/lead 投影）

| 列 | 类型 | 说明 |
|---|---|---|
| `session_id` | TEXT | 该成员实例所属 session；base 成员为 NULL |
| `clone_of_agent_id` | TEXT | clone 对应的基础成员 id；base 为 NULL |
| `session_role` | TEXT | `lead`/`worker`；仅 session clone 使用，不改变频道 `role` |

迁移回填：遍历 `channel_sessions.member_map_json`，把每个 cloneId 回填 `session_id` 与 `clone_of_agent_id`；`session_role` 按 base 的 `channel.leadAgentId` 判定。
索引：`idx_channel_agents_session (channel_id, session_id)`。

用途：

- `addSessionAgent` 直接写三列；
- `agentCandidates` 用 `session_id IS NULL` 过滤，不再依赖名字含 `·session·`；
- session runtime 清单按 `session_id` 查询；
- 移除 clone 时精确清理；
- UI 可展示 session Lead；
- `wireMember` 直接用 `channel_agents.session_id` 设置 `trustedSessionId`，不再每次 `activeSessionOfMember` 扫全频道 session（`runtime-wiring.ts:90`），避免 O(N) 和错绑。

### 4.2 `tasks`（P0/P1）

| 列 | 类型 | 说明 |
|---|---|---|
| `paused_at` | TEXT | 非空 = 可恢复暂停；不新增 TaskState |
| `pause_reason` | TEXT | `USER_INTERRUPT`/`RUNTIME_STOP`/`SERVER_RESTART_UNCERTAIN`/`HITL_LOST` |
| `resume_count` | INTEGER DEFAULT 0 | 自动/人工恢复次数，超过上限要求人工 |
| `client_task_id` | TEXT | 会话任务幂等键；部分唯一索引 `(channel_id, session_id, client_task_id)` |
| `hard_deadline_at` | TEXT | 所有 root 的不可续期硬上限（含 mode 根） |

迁移：

- 旧任务 `paused_at=NULL`、`resume_count=0`；
- `hard_deadline_at` 对存量非终态 root 回填 `createdAt + ROOT_BUDGET_MAX_MS`；新任务创建时写入；
- `client_task_id` 仅新客户端写入，旧行 NULL 不冲突（SQLite 唯一索引允许 NULL）。

### 4.3 `messages`（P0/P1）

| 列 | 类型 | 说明 |
|---|---|---|
| `interrupted_at` | TEXT | 该回合被中断时落一条 agent 部分回复行 |
| `resume_of_message_id` | TEXT | 续跑消息指向被中断的原回合 |

索引：`idx_messages_session_interrupted (session_id, interrupted_at)`。
不新增 `session_turns` 表：中断回合用“部分回复消息 + metadata”表达，量小且可直接进时间线；正常回合不落额外行。

### 4.4 AEP 投影字段与 `channel_events`

| 位置 | 字段 | 说明 |
|---|---|---|
| `AepEnvelope` | `sessionId?: string` | 平台 session（`cs-…`）；缺失 = Channel 级事件（chat/daq/dcw/device/ops） |
| `AepEnvelope` | `scope?: 'channel' \| 'session'` | 显式作用域；`sessionId` 存在时恒为 `session`，避免前端用“有没有字段”猜 |
| `AepSnapshot.agents[]` / `queue[]` | `sessionId?: string` | clone 的所属 session；base 成员/lead 为 null |
| `AgentStatusView` | `sessionId?: string` | runtime 状态帧带平台 session |
| `AepHitlItem` | `platformSessionId?: string` | 新增；现有 `sessionId` 继续表示 harness 引擎会话 |
| `AepMemberEvent` | `sessionId?: string` | clone 成员变更带 session；base 成员为空 |
| `AepMemoryEvent` | `sessionId?: string` | 记忆写入带 session |
| `channel_events` | `session_id TEXT` | 事件落库归属；索引 `(channel_id, session_id, seq DESC)` |

迁移/回填 `channel_events.session_id`：

1. `task_id` 命中 → `tasks.session_id`；
2. `agent_id` 命中 → `channel_agents.session_id`（4.1 回填后）；
3. `a2a.message` → payload metadata `x-aw-session-id` 或 messages 行 `session_id`；
4. 其余保持 NULL（Channel 级历史，不回填猜测）。

### 4.5 索引/查询

- `channel_sessions (channel_id, archived_at, created_at DESC, id DESC)`：分页。
- `tasks (session_id, state)`：会话任务线/恢复快照。
- `session_members (user_id, status)` 已存在；全局邀请收件箱继续用。
- `workspace_channels` 不变。

### 4.6 兼容与回滚

- 全部新增列可空/有默认值；旧代码读新库不受影响。
- 功能由 `workshop.*` 配置开关控制（见 §9.3），关闭后走旧行为。
- 迁移失败回滚只回滚新增列/索引；不删历史数据。

---

## 5. API 设计

统一返回现有 `{ code, message, data }` 信封；错误用 `AppError(code, status)`。

### 5.1 会话列表与计数

| 方法/路径 | 说明 |
|---|---|
| `GET /api/workshop/channels` | 增加 `sessionCount`、`activeSessionCount`、`lastActiveAt`（按当前用户可见口径聚合） |
| `GET /api/workshop/channels/:id/sessions?limit=30&cursor=&status=active|closed|all&scope=mine|public|all` | 分页；只查该 channel；`total`/`activeTotal` 与 `items` 同口径 |
| `GET /api/workshop/channels/:id/sessions/stats` | 轻量计数：`total/active/closed/mine/public/invited` |
| `GET /api/workshop/channels/:id/sessions/:sid` | 现有详情；补 `canRead/canPost/canManage/canJoin/myRole/isMember/invited`，供 `loadSessionSummary` 使用 |

**分页实现要点**

- SQL 先按 `channel_id + archived_at IS NULL + status` 过滤，再按访问谓词过滤：
  - admin/channel owner：全部；
  - 普通成员：`visibility='channel' OR created_by=userId OR EXISTS(session_members active)`；
- 以 `(created_at, id)` 为游标，避免 offset 深分页；
- `total` 用同谓词 `COUNT(*)`，不要先查全量再 filter；
- `sessionSummaryOf` 的成员数改成一次 `GROUP BY session_id` 批量查询，agent 数直接解析 `member_map_json` 长度。

### 5.2 受邀用户

| 方法/路径 | 说明 |
|---|---|
| `GET /api/workshop/users/directory?q=&limit=10` | 已登录用户目录搜索，只返回 `id/name`，`q` 至少 2 字符；不能返回 email/token |
| `POST /api/workshop/channels/:id/sessions/:sid/members/invite` | 扩展：允许非频道成员；返回 `invited[]`、`skipped[]`、`channelJoin:{status:'active'|'pending'|'blocked'}` |
| `POST /api/workshop/sessions/invites/:sid/accept` | 扩展：确保频道访问→挂载→激活 session；返回 `{session, channelId, workspaceId, membership:'active'}` |
| `POST /api/workshop/sessions/invites/:sid/decline` | 不变 |

**权限规则**

- 邀请人仍需 `requireSessionManage`；
- 非成员邀请：
  - `channel.visibility=public && chat_enabled=1`：按 `joinPolicy` 处理；
  - `private`：要求 `requireChannelOwner`，并由 owner 明确加入；
  - 绑线频道：`requireLineMode(inviter/actor, lineId, 'readonly')`，受邀者也要有该线授权，否则拒绝；
- 频道 `pending` 时，session invite 保持 `invited`，accept 返回 409 `CHANNEL_JOIN_PENDING`，并提示等待 owner 批准；
- 频道 owner 批准后，通知受邀者重新接受（或由审批流程自动激活待接受邀请，二选一，默认通知重试，避免隐式授权）。

### 5.3 消息/任务双驱动

| 方法/路径 | 请求 | 行为 |
|---|---|---|
| `POST .../sessions/:sid/messages` | `{text, toAgentId?, clientMessageId?}` | `/task` 前缀 → 400 `TASK_ENDPOINT_REQUIRED`；无 agent target → Leader clone；仅人类 mention → 人类闲聊；有 target → mailbox |
| `POST .../sessions/:sid/tasks` | `{title, description?, parts?, assigneeId?, clientTaskId?, mode?, modeConfig?, budgetMinutes?}` | 剥离 `/task`；无 assignee 时解析首个 `@Agent`；无则 Leader；多 agent → 400；写 task + assign 消息 |
| `POST .../sessions/:sid/turns/interrupt` | `{agentId?}` | 中断当前回合；落部分回复；返回 `{messageId, interrupted}`；无活动回合 409 `NO_ACTIVE_TURN` |
| `POST .../sessions/:sid/turns/:messageId/resume` | `{}` | 向同一 agent 发送续跑消息，带 `resume_of_message_id`；若原回合已完成则 409 |
| `POST .../sessions/:sid/tasks/:tid/pause` | `{reason?}` | 暂停任务树/单任务；abort + revoke lease + HITL cancel |
| `POST .../sessions/:sid/tasks/:tid/resume` | `{}` | 续跑；`generation+1` + 新 lease + resume brief；终态 409 |
| `POST .../sessions/:sid/tasks/:tid/resolve` | `{action:'complete'|'terminate', note}` | 人工收口；complete 级联取消子树；terminate 取消树 |
| `GET .../sessions/:sid/recovery` | | 恢复快照：任务/中断回合/pending HITL/最后 seq/serverStartedAt |

**服务端约束**

- `sendSessionMessage` 不再有“无 target = 人类闲聊”的默认分支；只有“仅 @人类”才落人类行；
- `submitSessionTask` 的 default assignee 必须是 `SessionLeadResolver()` 返回的 clone，不能是 base lead；
- `clientTaskId` 幂等：相同 payload 返回原 task，不同 payload 409 `SESSION_TASK_IDEMPOTENCY_CONFLICT`；
- `resolve/ pause / resume` 都做状态 CAS，重复点击幂等或明确 409；
- **turn interrupt 要区分回合归属**：当前回合属于某个 task → 转 `pauseTask`（任务级暂停，保留任务进度）；属于 immediate message → 落部分回复并标记 interrupted。不能只 abort 回合而让任务停在 WORKING。
- **人工完成必须走专用 manager 方法，不能复用 agent 的 `completeTask()`**：后者有“子任务必须终态、leaf 必须有交付物、Lead 验收”等证据门；人类完成是先取消子树再直接 transition + 人工 note/audit。否则人工按钮会被证据门拒绝。
- 所有写操作先验 session/channel 权限，再读任务，防 404 探测。

### 5.4 会话扩员移除

| 方法/路径 | 说明 |
|---|---|
| `DELETE .../sessions/:sid/agents/:cloneId` | 移除 session worker；校验 clone 属于该 session、不是 lead、无未终态任务（或经确认后取消）、清理绑定/成员行/runtime |

候选过滤改为 `channel_agents.session_id IS NULL`；新增 clone 写 `session_id`。

### 5.5 工作台读面：session 参数与成员权限

| 方法/路径 | 变更 |
|---|---|
| `GET /api/workshop/channels/:id/events?sessionId=&agentId=&beforeSeq=&excludeTypes=` | 加 `sessionId` 过滤；历史 `beforeSeq` 只在 session 内翻页；鉴权从 `getChannelForUser` 改为 `requireChannelMember`，有 `sessionId` 时再 `requireSessionRead` |
| `GET /api/workshop/channels/:id/tasks?sessionId=` | 有 sessionId 时走 `manager.listSessionTasks`；无则保持频道级（仅 owner/admin 或显式频道总览）；读面允许 active member |
| `GET /api/workshop/channels/:id/agents?sessionId=` | 返回 DTO 加 `sessionId`；有 sessionId 时只返回该 session clone；读面允许 active member（config 仍仅 owner/admin） |
| `GET /api/workshop/channels/:id/queue?sessionId=` | 有 sessionId 时只返回该 session clone 的队列；读面允许 active member |
| `GET /api/workshop/channels/:id/sessions/:sid/root-queue` | 新增：该 session 的 root 队列只读投影（active/queued/completed）；避免前端拿 channel rootQueue 误判 |
| `GET /api/workshop/channels/:id/agents/:aid/memories?sessionId=` | 记忆读面加 session 过滤；session member 可读自己可见 session 的记忆 |
| `GET /api/workshop/channels/:id/memory/stats` 等 | 统计面加 `sessionId` 可选；无 session 时保持频道总览并显式标注 |

**原则**

- 频道级读面（events/tasks/agents/queue）不再使用 `getChannelForUser`（owner-only）；改为 active member + 可选 session 读权限。写面权限不变。
- `sessionId` 必须与 `channelId` 匹配；不匹配 404，不泄露其他频道存在性。
- 所有列表查询的 `total` 与 `items` 使用同一谓词；分页游标只在同一 session 范围内。
- WS 仍只订阅 channel；`publish` / ring 重放 / `channel.snapshot` 必须按 peer 可读 session 过滤（私有 session 不广播）；前端 selector 只做展示层二次过滤。`sub` 的可选 session 过滤可作为后续带宽优化，不替代鉴权。

### 5.6 错误码清单

| 错误码 | 场景 |
|---|---|
| `TASK_ENDPOINT_REQUIRED` | message API 收到 `/task` |
| `TASK_ASSIGNEE_AMBIGUOUS` | 任务模式多个 @Agent |
| `SESSION_LEAD_UNAVAILABLE` | session 没有 lead clone |
| `NO_ACTIVE_TURN` | 中断时没有运行中回合 |
| `TURN_ALREADY_COMPLETED` | 续跑已落定回合 |
| `TASK_NOT_PAUSED` | 恢复一个未暂停任务 |
| `TASK_PAUSED` | 任务暂停时收到执行事件/尝试完成 |
| `HUMAN_RESOLUTION_FORBIDDEN` | 非 session manager/channel owner |
| `HUMAN_COMPLETE_HAS_ACTIVE_CHILDREN` | 未确认级联取消 |
| `CHANNEL_JOIN_PENDING` | 频道加入待批 |
| `CHANNEL_PRIVATE` | 私有频道外部邀请 |
| `SESSION_AGENT_BUSY` | 移除仍有未终态任务的 clone |
| `SESSION_TASK_IDEMPOTENCY_CONFLICT` | clientTaskId 复用但 payload 不同 |

---

## 6. 前端设计

### 6.1 左栏 `ChannelSessionList.vue` + `SessionMiniList.vue`

- 频道行：`{{ sessionCount }} 会话` 与现有 `N 成员` 并列；进行中数量用 tooltip/小徽标。
- 频道行点击 = 选中/展开该频道；会话区只渲染当前 `channelId`。
- 点击会话只更新全局 `selectedSessionId` 与 URL，不强制切到 chat；当前在时间线/泳道/任务板/同屏时保持视图并立即按新 session 重渲染。
- 会话区改成一个扁平列表：
  - 置顶待接受邀请（带频道名，因为收件箱全局化）；
  - 其余按 `lastActiveAt DESC`；
  - 每行 badge：公开/私有、进行中/已关闭、成员数；
  - 底部“加载更多”，游标分页；切换频道重置。
- 删除 15s 全量轮询；改为 stats 轻轮询（30s）或 WS session 事件触发。
- 频道未挂载时不再显示该频道；受邀用户接受后 workspace reload 自动出现。

### 6.2 `ChatSessionHost.vue`

- 顶部选择器：首次只加载当前页（30 条）+ “加载更多”；搜索走服务端或本地已加载页。
- 计数使用 `stats`（`active/total`），不再为计数拉全量。
- 选中 session 变化只请求 `GET /sessions/:sid`。
- 15s 轮询改为 stats + 当前 session 详情/任务；不轮询整张清单。

### 6.3 `SessionChatView.vue`

- 顶部恢复条：
  - WS 断线：`连接中断，任务仍在服务端执行；正在重连…`（复用 `wsConn.state`）。
  - 恢复快照有未完成任务/中断回合：`检测到 N 个未完成任务 / M 个中断回合` + `[查看] [继续全部]`。
- 运行中显示 `停止` 按钮：调用 turn interrupt；停止后显示 `继续上次回答`。
- 任务线操作入口（与任务面板共用）：
  - `标记完成` 打开说明输入 + 二次确认；
  - `终止任务` 就地 ConfirmPopover，文案含“将取消 N 个子任务”。
- 关闭会话时若有未终态任务：明确提示“将取消 N 个任务”，避免静默取消。

### 6.4 `SessionComposer.vue`

- 模式仍为 消息/任务；新增：
  - 输入 `/task` 时显示命令提示，提交时切任务并剥离前缀；
  - 记住用户从补全列表选中的 Agent id（不是只插名字），提交时传 `targetAgentId`；
  - 多选 @Agent：消息取第一个（提示“仅发给第一位”），任务直接阻止并提示“任务只能指定一个 Agent”；
  - 占位/提示文案改为“默认发给 Leader；@Agent 只发即时消息；/task 下发任务”；
  - 任务模式默认 assignee 显示 Leader 名称。
- 保留仅 @人类 的群聊语义；不选任何对象时不再显示“人类闲聊”。

### 6.5 任务面板/抽屉

- `SessionTaskPanel` 每个 root 行增加 kebab 菜单：`标记完成 / 终止 / 查看详情`。
- `TaskInspectorDrawer`：
  - 非终态：`标记完成`、`终止`；
  - FAILED：`重试`（现有）、`终止`（不再显示完成）；
  - 终态：只读；
  - 展示 `pausedAt/closeReason/人工说明/剩余硬超时`。
- 所有删除/终止使用就地 `ConfirmPopover`；完成需要 note，note 为空禁用提交。

### 6.6 邀请

- `SessionInviteModal`：候选 = 频道成员 + 目录搜索结果；外部用户行标注“将加入频道（公开/需审批）”。
- `SessionMiniList` 顶部全局“邀请”区：不依赖当前频道；接受后 `wsStore.load()`，跳转 `?channel=&session=`。
- `NotificationCenter`：接受后若无挂载 workspace，先 reload workspace 再跳转；不再 dead-end 到 `/workshop`。

### 6.7 全工作台 session 作用域（R6）

**选中态**

- 页面把 `chatSessionId` 提升为 `selectedSessionId`，并继续与 `?session=` 双向同步；`CenterPane`、`RightPane`、`LeftPane`/`LiveAgentBar` 全部接收。
- 侧栏点击 session 只做“选中 + URL 更新”，不再强制 `view='chat'`；用户在时间线/泳道/任务板点时，视图保持并立即按新 session 重渲染。需要进入对话时通过“对话”视图/会话头进入。
- 切换频道时清空当前选中（现有行为保留）；切换视图不清空。
- 可选：`sessionByChannel`（`Record<channelId, sessionId>`）存最近选中，供多频道同屏/回到频道时恢复；URL 只保存当前频道。

**逐组件**

| 组件 | 变更 |
|---|---|
| `CenterPane.vue` | 新增 `sessionId` prop，传给全部子视图；`chat` 仍用同一份 |
| `TranscriptTimeline.vue` | props `{channelId, sessionId}`；`useClusteredBlocks` 增加 session 选项；`useTranscriptHistory` 带 session；无 session 显示选择提示 |
| `AgentLanesView.vue` | props 加 `sessionId`；`agents = entities.sessionAgents(channelId, sessionId)`；添加成员走 `addSessionAgent`，移除走 session agent API，编辑/停止只作用于 clone；无 session 不显示频道基础成员 |
| `TaskBoardView.vue` | props 加 `sessionId`；`useTaskBoardTasks(channelId, sessionId)`；任务/子任务/agent 名/根队列都按 session 过滤；根队列展示“本会话根任务”，不把其他 session 的 activeRoot 当当前根 |
| `MultiChannelView.vue` | props 加 `sessionByChannel`/`onSelectSession`；每列有 session 选择器/标题，事件、任务、成员、计数按列 session 过滤；未选择的列显示选择提示 |
| `TownView.vue` | props 加 `sessionId`；场景 agent/气泡/活动/HUD 计数只取该 session clone；`/town?allChannels` 保留频道级总览并显式标注 |
| `InspectorPanel.vue` | props 加 `sessionId`；成员/任务过滤；记忆面板带 session；统计分“本会话/频道”两段或只显示本会话 |
| `RightPane.vue` | 传 `sessionId` 给 Inspector；chat 视图下成员名册改用 session members（不是 channel roster）；产线作业面保持频道级并标注 |
| `LiveAgentBar.vue` | props 加 `sessionId`；只汇聚该 session clone 的 busy/queue；无 session 显示静默 |
| `Topbar.vue` | 频道名旁显示 session 标题/“未选择会话”；点击可切换 |
| `TaskInspectorDrawer` / `AgentInspectorDrawer` | 显示所属 session；跨 session 打开时提示/跳转对应 session |
| `HitlBell` / `NotificationCenter` | HITL 用 `platformSessionId` 分组/跳转；session 邀请/任务通知点击后定位到对应 `?channel=&session=` |

**空态与切换**

- 未选中 session：四个模式显示“选择会话后查看该会话的时间线/泳道/任务/同屏”，不渲染频道级混合数据；保留“查看频道总览”显式入口（可选，默认不展示）。
- 切换 session：视图 selector 立即重算；历史已加载的旧 session 数据留在 store（按 session 桶），切回不重复拉取；游标/分页按 session 独立。
- 实时帧到达：始终进 channel ring；`bySession` 索引决定是否进入当前视图。切换 session 不需要重连 WS。

**性能**

- `events` store 增加 `bySession` 索引，避免每个视图每帧对全 ring 过滤；与 `byAgent` 同构。
- 历史 `loadHistory/loadEarlier/loadLaneHistory` 带 sessionId；session 切换只拉该 session 的第一页。
- `channel.snapshot` 按 peer 的 session 授权投影（私有 session 的 agents/tasks/messages 不出现）；实体带 sessionId；后续可加 `sub` 的 session 过滤减少带宽。

---

## 7. 状态机、幂等与恢复协议

### 7.1 回合中断/续跑

1. `AgentRuntime` 增加 `interruptCurrentTurn(reason)`：abort 当前 `AbortController`，但不 stop runtime。
2. settle 路径在 `interruptedWithoutSettlement` 为真时：
   - 若已有部分回复：落一条 `ROLE_AGENT` 消息，`metadata['x-aw-interrupted']=true`，`interrupted_at=now`；
   - 不把原用户消息标 consumed 后静默丢弃；写 `resume_of_message_id` 供续跑；
   - 发 `agent.interrupted` 事件到频道流。
3. `resume`：向同一 clone 发 immediate message，`metadata['x-aw-resume-of']=<partial message id>`；prompt builder 把原请求 + 部分输出 + “继续未完成部分，不要重复已完成步骤”注入。
4. 若原回合已落定，resume 返回 409 `TURN_ALREADY_COMPLETED`，UI 改发普通消息。

### 7.2 任务暂停/恢复

- `pauseTask`：
  - 只允许非终态；已有 `paused_at` 幂等返回；
  - 对 root 连同子树标记；对每个 assignee 调 `abortTask`；
  - `takeLease` 换 generation + 撤销旧 lease（防止旧 worker 迟到事件）；
  - `cancelPendingForTask`（HITL 失效）；
  - 写 `paused_at/pause_reason`，发 `task.paused` 帧/时间线系统消息；
  - **不改变 state**（WORKING 仍是 WORKING），但所有执行路径看到 `paused_at` 必须拒绝开工；root queue 继续占位，避免自动推进。
- `resumeTask`：
  - 只允许 `paused_at != null`；
  - 清 paused，`generation+1` + 新 lease，`resume_count+1`；
  - 对 root：先恢复子任务（按原树），再 `redeliverAssign`；对 leaf：直接 `redeliverAssign` 但带新 fence；
  - assign parts 追加 resume brief：任务标题/描述/已完成 artifacts/子任务状态/最近 history/“先核对现场，不要重复有副作用的操作”；
  - 若有副作用类工具（产线写、配方下发），**恢复后第一次写必须重新走 HITL**，不复用旧审批。
- `resume_count > 3` 或 `hard_deadline_at` 已过：拒绝自动恢复，要求人工完成/终止/新建任务。

### 7.3 服务重启（L3）对账

`Manager.restore()` 现有逻辑保留并增强：

1. `resetConsuming()` → `recoverPendingChatDeliveries()`（不变）。
2. 非终态 root/leaf：
   - `paused_at != null` → 跳过，发恢复快照；
   - `ASSIGNED/WORKING` leaf 且无 pending assign → 自动 `redeliverAssign`（现有），但：
     - 先刷新 `hard_deadline_at`（若已过期则转暂停，不直接判死）；
     - `resume_count+1`；超过上限 → 暂停；
     - 发 `task.resumed` 事件（reason `SERVER_RESTART`）。
3. 父任务不重投，由 scheduler 汇总；但如果父任务 `WAITING` 且所有子任务终态，触发一次父任务推进。
4. 新增 `SessionRecoveryService.reconcile()`（30s）：
   - 扫描 `WORKING/ASSIGNED` 且 `paused_at IS NULL`、无 pending/consuming assign、assignee runtime 非 busy 的 leaf；
   - 连续 N 次（默认 2）无活动 → 自动 `redeliverAssign`；失败/消息 dead → 转暂停；
   - 避免 `message.dead` 后任务永远 WORKING。
5. 记录 `serverStartedAt`，UI 对恢复任务显示“服务重启后已续跑”。

### 7.4 Session 事件盖章协议

**AgentRuntime**

1. 构造时 `trustedSessionId` 已由 `wireMember` 的持久会话行提供（`runtime-wiring.ts:179-190`）；新增 `getSessionId()` 和 `currentSessionId`。
2. `processMessage` 算出 `sessionId` 后设置 `currentSessionId`，`finally` 清空；`emitExternal` 在合成 source 的 metadata 写入 `x-aw-session-id`。
3. `queueContext()`/`refreshStatus()` 返回 `sessionId`；`agent.status` 帧带平台 session。
4. 任务 assign/complete 消息与 `platformReply` 消息都写 `x-aw-session-id`（已有会话消息已带；补齐无会话戳的旧路径）。

**ChannelBus / WS publish**

1. `publish(manager, stream, type, payload, { agentId, taskId, sessionId })` 写 `AepEnvelope.sessionId` 与 `scope = sessionId ? 'session' : 'channel'`。
2. 各订阅点：
   - task：`task.sessionId`；
   - agent.status：`sessionIdOfAgent(e.agentId)`；
   - channel events：`source.metadata['x-aw-session-id'] ?? sessionIdOfAgent(agentId)`；
   - a2a.message：message metadata / `session_id`；
   - hitl：`sessionIdOfAgent(payload.agentId)`，payload 加 `platformSessionId`；
   - agent.member：事件载荷 `sessionId`；
   - memory.saved：事件载荷 `sessionId`；
   - root.queue：保持 Channel 级；session 视图用 `GET .../root-queue` 或本地 task 过滤；
   - chat/daq/dcw/device/ops：无 sessionId，显式 Channel 级。
3. `channel_events` 落库时写 `session_id`；`flushDbBuffer` 必须把信封 sessionId 一并写入。

**前端**

1. `AepEnvelope.sessionId` 进入 events store；ring 增加 `bySession` 索引（与 `byAgent` 同构），`timeline(channelId, sessionId)` 只读该桶。
2. `useClusteredBlocks` 增加 `sessionId` option，resetKey 包含 session；`loadHistory/loadEarlier/loadLaneHistory` 请求带 `sessionId`。
3. `AepSnapshot` 的 agents/queue/tasks/messages 按 sessionId 过滤后写入视图 selectors。
4. 任何视图不得直接读 `events.ring(channelId).items` / `entities.tasks[channelId]` 的裸数组；统一走 session selector（无 session 时返回空数组 + 选择提示）。

### 7.5 幂等矩阵

| 操作 | 幂等键/栅栏 | 重复结果 |
|---|---|---|
| 发消息 | `clientMessageId` + actor/session/payload hash | 返回原消息；payload 不同 409 |
| 发任务 | `clientTaskId` + session | 返回原 task；payload 不同 409 |
| 中断回合 | 当前 turn id | 已中断返回幂等 |
| 恢复任务 | task id + `paused_at` + generation | 已恢复返回当前 task；不重复 assign |
| 人工完成/终止 | task id + action | 同 action 幂等；不同 action 409 |
| WS 重连 | seq + snapshot | 快照对齐；重复帧按 id 去重 |
| 服务重启重投 | generation/lease | 旧 worker 事件丢弃 |

### 7.6 自动恢复策略

| 场景 | 默认策略 |
|---|---|
| WS 断线 | 不打断执行；重连补快照 |
| 用户点停止（会话回合） | 中断并保留部分输出；不自动续跑，等用户“继续” |
| 用户点暂停（任务） | 暂停任务树；不自动续跑 |
| 服务重启，健康 leaf | 自动重投一次，带 resume brief |
| 服务重启，消息 dead/租约异常 | 转暂停，要求人工 |
| 有副作用写操作 | 恢复后重新 HITL，不自动重放 |
| 超过恢复次数/硬上限 | 转暂停，只允许人工完成/终止/新建 |

---

## 8. 实施分期（建议按此顺序）

**需求 → 故事映射**

| 需求 | 主要故事 |
|---|---|
| R1 扁平列表/计数/按频道加载 | G002 |
| R2 外部受邀/挂载/加入 | G003 |
| R3 断线/中断/续跑 | G006 |
| R4 人工完成/终止/防无限 | G007 |
| R5 @ 即时消息 / `/task` 双驱动 | G004 |
| R6 全工作台 session 加载/渲染/实时隔离 | G005 |
| 会话成员元数据/移除 | G008 |
| 全量验收/发布 | G009 |

### G001 基线与复现（0.5 天）

- 在 `tests/` 增加失败用例：
  - 会话列表分页/计数；
  - 无 @ 消息应到 Leader；
  - 任务模式 @Worker 应到 worker；
  - `/task` 走任务 API；
  - 非成员受邀接受；
  - 全视图 session 隔离（同频道 A/B 两会话：timeline/lanes/board/split 只显示选中）；
  - AEP 信封/事件历史按 session；
  - 用户中断/恢复；
  - 人工 complete/terminate。
- 记录当前行为基线（报告已有），确保后续“先红后绿”。
- 不改产品代码。

**验收**：新增测试在旧代码上按预期失败；失败原因与本文档 O1–O30 对应。

### G002 会话列表扁平化/分页/计数（1.5 天）

- 迁移/索引：`channel_sessions` 分页索引。
- Repo：`listVisibleByChannel(channelId, user, {limit,cursor,status,scope})` + `countVisibleByChannel`。
- API：`GET /channels` 加 count；`GET /sessions` 分页；`GET /sessions/stats`；`GET /sessions/:sid` 补 access。
- 前端：`ChannelSessionList` 行 label；`SessionMiniList` 扁平 + 分页 + stats 轮询；`ChatSessionHost` 详情化；`useSessionChat.loadAll` 用详情。
- 测试：分页边界、跨频道隔离、私有 session 不可见、closed 过滤、计数一致。

**验收**：首屏无 session 明细请求；切换频道只出现该频道 session；行 label 数字与 stats 一致；打开会话不再拉整张清单。

### G003 受邀用户接入（2 天）

- 目录搜索 API + 邀请弹窗远程搜索。
- `inviteSessionMembers` 支持非成员（按频道策略）。
- `acceptSessionInvite`：频道 join/pending + `ensureChannelWorkspaceMount` + session active。
- 全局邀请收件箱（`SessionMiniList`/NotificationCenter）。
- UI：接受后 reload workspace、选中频道、打开 session；pending 状态提示。
- 权限测试：private/line/owner_approve/非成员/跨频道。

**验收**：B 未挂载 C 时收到邀请→接受→侧栏出现 C→点击 C 只看到 S→自动加入并打开；B 不能看到 C 的其他私有 session。

### G004 双驱动消息/任务（1.5 天）

- 服务端：Leader resolver；message 默认 Leader；`/task` fail-closed；task `assigneeId`/`@` 解析；`clientTaskId`。
- 客户端：composer 记录 target、`/task` 解析、多 @ 处理、提示文案。
- 测试：消息不建 task；任务不因普通消息产生；无 @ 到 Leader；@Worker 到 worker；多 @ 400；`@人类` 闲聊。
- UI 时间线区分消息/任务。

**验收**：同一条文本在消息模式与任务模式下行为完全不同；任务卡只由任务 API 产生；Leader 始终是 session clone。

### G005 全工作台 session 作用域（2.5 天）

- 协议：`AepEnvelope.sessionId`、`AepSnapshot.agents/queue.sessionId`、`AgentStatusView.sessionId`、`AepHitlItem.platformSessionId`。
- 落库：`channel_events.session_id` + 回填 + 索引；`ChannelEventRepo` 支持 session 过滤。
- Runtime：`trustedSessionId` 贯通 `emitExternal`/`queueContext`/`platformReply`；`agent.status` 带 session；`wireMember` 直接用 `channel_agents.session_id` 取 trusted session。
- WS：`publish` 统一传 sessionId；task/agent/message/member/memory/hitl 订阅点逐项盖章；`agent.member`/memory 事件载荷补 session。
- API：events/tasks/agents/queue 加 `sessionId` 参数；读面从 owner-only 放宽到 active member + session read；新增 session root-queue。
- 前端：`selectedSessionId` 贯通 CenterPane/RightPane/LeftPane；时间线/泳道/任务板/同屏/小镇/Inspector/LiveAgentBar/抽屉/通知全部 session 化；events store 增加 `bySession` 索引。
- 测试：同频道 A/B 两会话并行；四个模式只显示选中 session；实时帧不串；切换 session 立即重渲染；历史翻页不跨 session；受邀成员可读 history。

**验收**：在 A/B 两个 session 都有运行中任务时，用户在任一模式切换 A/B，页面只显示对应 session 的事件/成员/任务；没有“频道混合视图”；刷新页面后从 URL session 恢复同一视图。

### G006 断线/中断/续跑（2.5 天）

- `AgentRuntime.interruptCurrentTurn` + 部分回复持久化 + `agent.interrupted`。
- `pauseTask/resumeTask` + paused overlay + lease 轮换 + resume brief。
- `SessionRecoveryService` + boot reconcile + 30s 对账 + `GET recovery`。
- 前端：断线横幅、恢复条、停止/继续按钮、任务继续按钮。
- HITL：拒绝/统一 respond 也补 resume note；cancel 同步 finalize。
- 测试：WS 断线重连、kill -9 重启、用户中断续跑、dead message、重复恢复、旧 worker 迟到事件。

**验收**：三层断线场景全部可恢复；重复操作不产生第二次执行；有副作用任务恢复后重新 HITL。

### G007 人工收口与无限作业防护（1.5 天）

- `resolve` API（complete/terminate）+ 权限 + 审计 + 子树级联。
- 人工完成走专用 `humanCompleteTask`：不经过 agent `completeTask()` 的证据门；先取消未终态子树，再 transition + note/artifact。
- 所有 root（含 `mode:'goal'`）的 `hard_deadline_at` + scheduler 强制执行。
- UI：SessionTaskPanel/TaskInspectorDrawer 操作；note 输入；确认；剩余时间。
- 修正 UI 对 FAILED 的 cancel 假动作。
- 测试：complete root 级联、terminate tree、权限、幂等、硬超时。

**验收**：人类可在会话内完成/终止任意非终态任务；不会留下子任务；任务不会无限运行。

### G008 会话成员生命周期与元数据（1 天）

- `channel_agents.session_id/clone_of_agent_id/session_role` + 回填。
- 候选过滤改元数据；session Lead 投影到 members/runtime DTO。
- `DELETE .../agents/:cloneId` + UI 移除确认。
- 测试：remove 后 memberMap/runtime/绑定清理；lead 不可移除；有任务时拒绝/确认取消。

**验收**：追加/移除 worker 全生命周期闭环；改名不再影响候选识别。

### G009 全量验收与发布（1.5 天，按需）

- 单测全量、typecheck、lint、build、i18n/docs。
- 双用户实机：邀请/挂载/加入/群聊/任务/HITL。
- 断线演练：WS 断、用户中断、服务重启。
- 证据目录：`evidence/2026-12-xx-session-flatness-recovery/`。
- 版本 0.26.0、PR、tag、Release、安装包；npm 仍受账号 EOTP 限制时如实说明。

### P2（不在本轮排期）

- **P2-1 session-scoped root queue**：当前 root FIFO 按 channel，多个 session 的 root 会串行。要做需要 root queue key/activeRoot 维度改造 + 资源上限，风险高；先观测真实并发需求。
- **P2-2 per-session lead scheduler**：session clone 目前都是 worker；独立自治需要 session 级 SchedulerLoop，成本高。
- **P2-3 session 换产线**：保持禁止；换线走 Channel 级重建/新 session。

---

## 9. 配置、兼容与回滚

### 9.1 配置开关（`workshopSettings`）

| 开关 | 默认 | 说明 |
|---|---|---|
| `session_list_paged` | true | 分页/计数新路径；false 回旧全量 |
| `session_invite_external` | true | 允许邀请非频道成员；false 只允许成员 |
| `session_message_default_leader` | true | 无 @ 消息默认 Leader；false 回人类闲聊 |
| `session_task_resume` | true | 暂停/恢复/对账 |
| `session_human_resolve` | true | 人工完成/终止 |
| `session_hard_deadline_ms` | 6h | 所有 root 硬上限，不能续期 |
| `session_scoped_events` | true | 事件/实体带平台 sessionId，视图按 session 过滤；false 回频道级（调试用） |
| `session_view_strict` | true | 未选中 session 时四模式显示空态；false 显示频道总览（显式降级） |

### 9.2 兼容

- API 新增字段向后兼容；旧客户端忽略。
- 旧 session 无 `channel_agents.session_id`：迁移回填；迁移前候选仍可用名字过滤兜底，迁移后切换。
- 旧任务无 `paused_at`：视为正常；恢复逻辑不受影响。
- 旧 `mode:'goal'` 任务：回填 hard deadline；已运行超过 6h 的转暂停而非直接杀。
- 无 @ 消息语义变化会影响旧测试：更新测试并在 changelog 明确 breaking behavior。

### 9.3 回滚

- 每个开关独立回退；关闭后新列保留但不读写。
- 迁移只加列/索引，回滚不删数据。
- 若 G006 出问题，关闭 `session_task_resume`，回到“启动重投 + 人工 cancel”的旧行为。

---

## 10. 测试矩阵

### 10.1 单元/契约

- 会话列表：分页游标、status/scope、私有可见性、跨频道、计数一致、N+1 不回归（查询次数断言可选）。
- 邀请：非成员 public/open、owner_approve、private、line grant、重复邀请、接受幂等、pending 拒绝。
- 消息/任务：无 @ Leader、@Worker、多 @ 400、`@人类` 闲聊、`/task` 400、任务 assignee、clientTaskId 冲突。
- 恢复：pause/resume 状态、lease 轮换、重复 resume、dead message 对账、hard deadline。
- 人工收口：complete/terminate 权限、子树级联、终态幂等、FAILED 行为。
- 成员：add/remove clone、lead 保护、绑定清理、候选过滤。
- Session 投影：`AepEnvelope.sessionId` 对 agent.*/task.*/a2a.message/hitl.* 全覆盖；`channel_events.session_id` 写入/查询/回填；`AepSnapshot.agents/queue` 带 sessionId；`events.bySession` 与 `timeline(channelId, sessionId)` 等价性；无 session 返回空。
- 读面权限：active member 可读 events/tasks/agents/queue；非成员 403；sessionId 与 channelId 不匹配 404；私有 session 不可读。
- 事件隔离：同频道 A/B 两个 clone 的 delta/block/status/task/message 不串；HITL `platformSessionId` 正确。

### 10.2 集成/实机

1. 双用户：A 在公开频道 C 建 session S，邀请 B（B 无 workspace C）→ B 接受 → B 侧栏出现 C/S → 点击只看到 S → 加入 → 群聊。
2. B 被邀请到私有 session（非成员）→ 明确拒绝/需频道 owner。
3. 消息模式无 @ → Leader 回复；@Worker → Worker 回复且无 task 行；任务模式 @Worker → task assignee=clone。
4. `/task` 消息 → 任务卡；普通消息 → 无任务卡。
5. WS 断线 30s → 恢复；消息不丢不重；HITL 弹窗恢复。
6. 用户中断正在回答的回合 → 部分输出保留 → 继续 → 同一 agent 续跑。
7. 任务运行中 kill -9 服务 → 重启 → leaf 自动续跑；有副作用任务转暂停并重新 HITL。
8. 人工标记完成 root（有子任务）→ 子任务取消、root COMPLETED、时间线有说明。
9. 人工终止任务树 → 所有子任务 CANCELED、HITL 失效、runtime abort。
10. 任务硬超时（缩短配置到 1min 测试）→ 自动 FAILED/CANCELED，UI 可见。
11. 移除 worker → runtime/绑定/memberMap 清理；有任务时拒绝或确认取消。
12. 候选过滤：clone 改名后不再出现在 add-agent 列表。
13. 同频道 A/B 两会话并行：A 跑任务/流式输出时，切到 B 的时间线/泳道/任务板/同屏不出现 A 的帧/成员/任务；切回 A 数据完整。
14. 在四个模式中直接点击侧栏 session：视图不跳转，只重载选中 session；URL `?session=` 同步；刷新后恢复。
15. 多频道同屏：每列选择不同 session，列内事件/任务/成员互不串；未选择列显示空态。
16. 受邀的普通成员（非 owner）打开时间线/任务板：history REST 200，且只返回其可读 session；owner-only 管理面仍 403。

### 10.3 UI/E2E

- 窄屏抽屉：频道行 session 数、点击频道、会话分页、邀请全局区。
- Composer：`/task` 提示、@ 选择保留 id、多 @ 阻止、默认 Leader 文案。
- 任务面板：完成/终止确认、note 必填、失败态不显示完成。
- 断线/恢复：横幅、停止/继续、恢复条。
- 四模式 session 切换：时间线/泳道/任务板/同屏各切 A/B，断言 DOM 中只出现当前 session 的成员/任务/事件；切换不整页刷新。
- 其余面：小镇/Inspector/LiveAgentBar/右栏成员名册/抽屉按 session 显示；未选择 session 的诚实空态。
- 可访问性：按钮 aria、键盘操作、焦点回落。
- 截图证据：频道计数、扁平列表、邀请接受、双驱动、恢复条、人工收口。

### 10.4 真实 harness

- mock：确定性覆盖全部路由/恢复。
- omp + USTC：消息与任务各一轮；中断后续跑；注意 USTC 3h/$30 配额，避免长时间占用。
- HITL：恢复后写操作重新审批；denied 分支也能唤醒/暂停。

### 10.5 门禁

- `pnpm test:unit`（全量，允许既有 flake 重跑但如实记录）
- `pnpm typecheck`
- `eslint`（改动文件 + 全量）
- `pnpm build`（`NODE_OPTIONS=--max-old-space-size=8192`）
- `docs:check` / i18n（新增文案）
- 安全扫描：Mimosa incomplete/inconclusive 不得宣称通过；本轮不把安全扫描作为发布门禁的替代。

---

## 11. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 外部邀请造成权限扩张 | 私有/产线数据泄露 | 只允许 public/open 自动加入；private 必须频道 owner；产线 `requireLineMode`；默认 `session_invite_external` 可关 |
| 恢复重放造成重复写 | 工业现场风险 | 恢复 brief + 写操作重新 HITL + 工具幂等键 + lease/generation |
| 暂停任务占住 root 队列 | 其他 root 排队 | 暂停是显式人工状态；UI 提示；可终止；P2 再评估 session queue |
| 会话列表计数与可见性不一致 | 用户看到数量但点不开 | 计数和列表用同一 SQL 谓词；单测断言 |
| 无 @ 语义变更破坏旧行为 | 旧测试/用户习惯 | 配置开关 + changelog + 更新测试；保留 @人类 闲聊 |
| paused overlay 与现有状态机冲突 | 任务卡死/重复开工 | 所有开工入口检查 `paused_at`；终态仍走原 transition；测试覆盖 |
| 非 owner 成员页面局部 403 | 受邀用户体验断裂 | 只请求 session 面；owner-only 面隐藏/降级；必要时放宽只读 members/agents 投影 |
| 会话克隆元数据迁移遗漏 | 候选/移除错误 | 回填脚本 + 迁移校验 + 保留名字兜底一版 |
| 硬超时误杀长任务 | 产线长流程中断 | 默认 6h；可配置；到期转暂停而非直接 FAILED（人工可续） |
| HITL 恢复重复审批 | 体验差 | 已批且已执行的写不重复；未执行的写重新审批；记录 approval id |
| 事件 sessionId 缺失/旧数据 | 视图漏数据或串数据 | 信封/落库双写；旧事件回填；缺失时按 agent/task 反查，再不行归 Channel 级并显式标注 |
| 读面从 owner 放宽到 member | 配置/敏感信息泄露 | 只放宽 events/tasks/queue/agents 的只读 DTO；config/token 仍 owner/admin；负向权限测试 |
| 每视图按 session 过滤的性能 | 频繁全 ring 过滤卡顿 | `bySession` 索引 + memo；历史按 session 分页；避免每个 lane 全量过滤 |
| 多频道同屏的 session 选择复杂度 | 列间状态漂移 | `sessionByChannel` 单一 store；列头选择器只改该列；URL 只同步当前频道 |

---

## 12. 交付定义（DoD）

- [ ] R1–R6 全部有自动化测试 + 实机证据，不只 mock。
- [ ] 首屏/切换频道不再全量加载 session；频道行显示正确 session 数。
- [ ] 非成员受邀可完成“接受→挂载→加入→群聊”，权限边界有负向测试。
- [ ] 每个 AEP 事件/实体都有平台 session 归属；四模式及其他工作台面按选中 session 加载与实时过滤，无频道混合泄漏。
- [ ] 三层断线均有恢复路径；重复点击/重连/重启不产生第二次执行。
- [ ] 人类可在会话内完成/终止任务；root 完成不留活子任务；有审计说明。
- [ ] 消息/任务双驱动符合本文语义；任务只能由任务模式/`/task` 产生。
- [ ] 所有 root（含 mode goal）有不可续期硬上限；超过转暂停/失败，UI 可见。
- [ ] 全量单测/类型/lint/build/i18n/docs 通过；Mimosa 不宣称通过。
- [ ] 计划、证据、changelog、版本号、Release 说明一致。

---

## 13. 待确认的产品默认值（计划内已给推荐）

| 决策 | 推荐默认 | 备选 |
|---|---|---|
| 外部用户邀请范围 | 仅 public + chat_enabled；private 必须频道 owner | 所有频道都需 owner 审批 |
| 受邀者频道角色 | 普通 member（遵守 channel joinPolicy/产线授权） | 新增 guest 只读角色（成本高） |
| 无 @ 消息 | 发给 session Leader | 保留人类闲聊（与新需求冲突） |
| 仅 @人类 消息 | 人类群聊，不触发 Agent | 也发给 Leader |
| root 人工完成有活子任务 | 确认后取消子树，再完成 root | 拒绝直到子任务收口 |
| FAILED 任务人工处理 | 只允许重试/终止，不允许“完成” | 允许强制完成（审计风险） |
| 服务重启恢复 | 健康 leaf 自动续跑一次；有副作用重新 HITL | 全部转人工 |
| 用户中断回合 | 暂停，等用户“继续” | 自动重试（会违背用户意图） |
| 未选中 session 的四模式 | 诚实空态 + “选择会话”提示，不显示频道混合数据 | 默认显示频道总览（需显式开关） |
| 多频道同屏的 session | 每列独立选择，列头显示 session 标题 | 只跟随当前频道（不满足 R6） |
| HITL 的平台 session 字段 | 新增 `platformSessionId`，保留 `sessionId` 为 harness 会话 | 改名会破坏旧消费者 |
| 历史读面权限 | active member + session read 可读 events/tasks/queue/agents 只读面 | 保持 owner-only（受邀用户看不到历史） |

以上默认值如无异议，按本计划实施；如需调整，只需改对应开关/验收用例，不影响整体架构。
