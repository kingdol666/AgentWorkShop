# Session 作用域 / 扁平会话列表 / 双驱动 / 人工收口 实施与验收（2026-12-03）

## 0. 结论

本轮按 `docs/plans/2026-12-03-session-flatness-recovery-dual-drive-plan.md` 的 S0/G002/G004/G005/G007/G008 切片完成了第一版实现，并用真实构建 + 浏览器实操验证了核心问题：

- **四个模式已经按选中 session 隔离**：时间线、泳道、任务板、同屏都只显示当前 session 的 clone/任务/事件；切换 sidebar 的 Session A/B 后立即重渲染，未出现另一会话的流式帧或任务。
- **未选 session 自动建会话仍可用**；会话列表改为按频道分页拉取，频道行显示 `N 会话（M 进行中）`，侧栏不再全量拉整张频道清单。
- **双驱动可用**：消息模式无 `@` 默认投 Leader clone；`/task` 从消息模式会转任务接口并创建任务；任务模式支持显式 `assigneeId`。
- **人工收口可用**：会话任务面板新增“完成 / 终止”，后端走会话 manage 权限，支持级联取消子树、HITL 失效、审计说明。
- **移除 session worker 可用**：新增 DELETE API + 成员抽屉“移除”。
- **WS 传输层补了 session 鉴权**：私有 session 的帧/快照按 peer 可读 session 过滤；REST history/tasks 加 session 参数和访问校验。

仍有一个主计划项**未在本轮落地**：G006 的任务暂停/恢复（`paused_at` overlay）与用户回合级 interrupt/resume；本轮只做了 WS 断线重连后的 REST 对齐和离线提示。详见 §6。

## 1. 环境

- 仓库：`D:\codes\ABO\AgentWorkShop`，分支 `feat/session-scope-0.26.0`（基于 `main 01aaef3b`，含上一轮未提交 add-worker 工作树）。
- 构建：`pnpm build`（`NODE_OPTIONS=--max-old-space-size=8192`）。
- 运行：`PORT=4119`、生产构建 `.output/server/index.mjs`、home `D:/tmp/aw-session-live-home`。
- 验收账号：`ui-accept-20261203@aw.local`（admin；仅用于本地验收，密码不写入仓库）。
- 测试数据：Workspace `8a254e98-2ac5-4cdf-ae17-23cdc40a4c5e`；Channel `967f7614-05d3-414a-b3b8-9657bb02cca7`（mock Lead + WorkerA/B）；Session A/B 各 2 个、各含一个 mock 任务。

## 2. 会话列表（R1）

实现：

- `channel-sessions.repo.ts` 新增 `listVisiblePaged` / `countVisible`：SQL 内按 `channel_id + archived_at IS NULL + status + created_at/id 游标` 过滤，普通成员用 `visibility='channel' OR created_by=me OR active session_member` 谓词。
- `GET /channels/:id/sessions?paged=1&limit&status&cursor` 返回 `{items,total,active,closed,nextCursor,hasMore}`；旧调用不传 `paged` 仍返回数组，避免破坏既有契约。
- 新增 `GET /channels/:id/sessions/stats` 轻量计数；频道列表 DTO 增加 `sessionCount/activeSessionCount/canViewSessions`。
- 前端 `SessionMiniList` 改为扁平单列表 + 游标分页 + 30s stats 轮询（不再 15s 全量）；频道行显示 `N 成员 · N 会话（M 进行中）`。
- `ChatSessionHost` 改分页第一页 + stats；选中会话在列表外时用 `GET /sessions/:sid` 详情补齐，不再因分页把深链选中清空。
- `useSessionChat.loadAll/loadSessionSummary` 改用单会话详情，不再拉整张频道清单。

实机观察：

- 频道行：`15 成员 · 4 会话（4 进行中）`。
- 侧栏：`会话 4 · 4 进行中`，4 行 Session A/B 平铺；点击某行后 URL/选中态切换。
- 首屏不再为每个频道拉 session 明细；只拉当前频道第一页 + stats。

已知边界：`MultiChannelView` 每列选择器为了列内候选仍会拉该频道一次 session 列表；后续可换成 stats + 按需分页。

## 3. 四模式 session 隔离（R6）

实现：

- `AepEnvelope` 增加 `sessionId/scope`；`publish` 统一写入；`channel_events` 增加 `session_id` 并落库；`db-buffer` 写 session。
- `AgentRuntime.emitExternal` 用 `trustedSessionId` 给合成事件盖 `x-aw-session-id`；`getStatus/queueContext` 带 `sessionId`；`agent.status`/task/a2a/message/member/memory/HITL 订阅点统一传 session。
- `channel_agents` 增加 `session_id/clone_of_agent_id/session_role`，创建 clone 时写入；`addSessionAgent` 原子写 clone+memberMap；`wireMember` 优先用列取 trusted session。
- 迁移 `migrateSessionScopeColumns` 回填 clone 与历史事件；项目会话身份映射不回填；事件回填按允许类型避免把 chat/daq 误标。
- 前端 events store 增加 `bySession` 索引；`timeline(channelId, sessionId)`/`sessionEvents`；`useClusteredBlocks`/`useTranscriptHistory` 支持 session；TranscriptTimeline 切换会话补拉 session 历史。
- `entities` 增加 `AgentView.sessionId/TaskView.sessionId` 与 `sessionAgents/sessionTasks` selectors；泳道/任务板/Inspector/MemoryPanel/LiveAgentBar/TownView 按 session 过滤；任务板不再使用频道级 rootQueue。
- CenterPane 把 `sessionId` 传给全部视图；同屏每列有独立 session selector（本地 `selected` map），列头显示 session 标题。
- WS 传输层：`peerSessionScopes` 在订阅时按用户可读 session 计算；`publish`/ring 重放/成员快照按 peer 可读集合过滤；私有 session 不广播给未授权 peer。
- 未选 session：时间线/泳道/任务板显示“选择会话”空态，不展示频道混合数据。

实机观察（Session B 选中）：

- 时间线：只出现 `Lead·session·4 / WorkerA·session·5 / WorkerB·session·6` 与 `任务B-分析`；无 Session A 的任务或帧。切到 Session A 后只出现 `session·3` 与任务 A。
- 泳道：列头 3 名成员，只有 Session B 的 clone；事件流只显示 B。
- 任务板：`1 任务`，卡片 assignee `Lead·session·4`，没有 Session A 任务。
- 同屏：列头显示 `Session B`，下拉可选 A/B；列内事件只到 B。
- 底部频道级 Composer 在选中 session 的非对话视图中隐藏，避免误发频道级任务。

## 4. 双驱动（R5）

实现：

- `sendSessionMessage`：
  - `/task` 前缀 → 400 `TASK_ENDPOINT_REQUIRED`；
  - 无 Agent 目标且只 `@人类` → 人类闲聊天行；
  - 其余无目标 → Leader clone；缺失 Leader clone → 409 `SESSION_LEAD_UNAVAILABLE`。
- `submitSessionTask`：
  - 剥离 `/task` 前缀；
  - 无 `assigneeId` 时从 title/description/parts 解析 `@`，多个命中 → 400 `TASK_ASSIGNEE_AMBIGUOUS`；
  - 默认 Leader clone。
- Composer 保留 @ 候选 id，提交时传 `targetAgentId`；消息模式 `/task` 自动切任务并剥离前缀；占位/提示改为“默认 Leader / @Agent 即时消息 / /task 任务”。

实机观察：

- Session A 中消息模式输入 `/task UI双驱动验证` → 任务线从 1 变 2，出现“任务派发/任务结果”，任务归属 Session A；没有产生频道级任务。
- 任务面板 root 卡片显示 assignee `Lead`，100% COMPLETED。

## 5. 人工收口 / 移除 worker（R4/R8）

实现：

- `POST /channels/:id/sessions/:sid/tasks/:tid/resolve`：`complete` 先取消未终态子树再直接 transition COMPLETED，写人工 artifact/history/closeReason；`terminate` 走 `cancelTaskTreeInternal`，abort runtime、取消 task 相关 HITL；权限走 `requireSessionManageable`。
- 任务面板每个 root 加“完成/终止”按钮 + 说明必填弹窗；完成后刷新任务线并触发 sessionsChanged。
- `DELETE /channels/:id/sessions/:sid/agents/:cloneId`：仅手工 active session、lead 不可移除、有未终态任务拒绝；原子删 memberMap/clone、停 runtime、清绑定、发 agent.member。
- 成员抽屉增加“移除”确认。

说明：本轮没有独立实机点“完成/终止”按钮（测试任务在 mock 下秒级完成）；API/UI 已实现并由 typecheck/lint 覆盖，建议下一轮用长任务/HITL 卡实际点一次。

## 6. 断线 / 恢复现状与未完成项

已做：

- `useSessionChat` 监听 WS 连接状态：重连成功后重新拉 messages/tasks/members/session detail/HITL snapshot，并清空半截 live blocks。
- SessionChatView 顶部显示“实时连接恢复中/已中断；任务仍在服务端执行，重连后按会话补齐”。
- 服务端既有 `Manager.restore` 的重投 leaf ASSIGNED/WORKING 逻辑保持不变。
- 根任务硬上限：独立 reaper 对所有 root（含 mode goal、SUBMITTED）检查 `createdAt + ROOT_BUDGET_MAX_MS`，超时以 `HARD_TIMEOUT` 收口；原有软 ROOT_TIMEOUT 仍保留。
- 任务终止可人工中断失控任务。

未完成（明确保留）：

1. **G006 任务暂停/恢复（paused_at overlay）**：没有新增 `paused_at/pause_reason/resume_count`，没有 pause/resume API，没有 scheduler/lease/queue 全路径门禁。
2. **用户回合级 interrupt/resume**：没有 `interruptCurrentTurn`、没有 partial output 持久化、没有 resume-of 消息；用户点停止仍只能通过 runtime stop/任务终止，不能保留半截回答继续。
3. **HITL platform_session_id 持久化**：WS publish 临时推导 `platformSessionId`，但 `hitl_requests` 未加列，重启后 pending 快照/HITL 历史不能按平台 session 过滤。
4. **外部受邀用户的完整双用户实机**：目录搜索/非成员 invite/accept 自动 join+mount 代码已写，但本轮只验证了目录搜索结果 UI，未用第二个真实账号走完整“接受→挂载→进入”。
5. **TownView 场景气泡/HUD**：agent 基线已按 session 过滤，事件气泡/HUD 计数仍有频道级读取，未逐项 session 化。
6. **同屏/任务板 session root queue**：任务板不再用频道 rootQueue，但没有新增 `GET /sessions/:sid/root-queue` 的权威投影；当前用本地过滤。
7. **WS 私有 session 过滤的单测**：实现已接入，但本轮没有专门的双 peer/私有 session 回放测试。

## 7. 门禁与证据

- 全量单测：`2762 tests / 2758 pass / 0 fail / 4 skipped / 61 suites`（`D:/tmp/aw-unit-scope3.log`）。
- `pnpm typecheck`：通过。
- `eslint`（全部改动 ts/vue）：通过。
- `pnpm build`：通过（`D:/tmp/aw-build-scope3.log`）。
- 实机：4119 最终构建 + 测试 admin；会话列表/时间线/泳道/任务板/同屏与 `/task` 已按上述观察验证。
- 说明：本报告不宣称安全扫描通过；Mimosa 未在本轮作为发布门禁执行。
- 本轮未提交、未改版本号、未打包发布。
