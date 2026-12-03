# Session → Runtime 绑定与可变面实机验收（2026-12-03）

## 0. 结论

- **未选 session 自动建会话已实机通过**：桌面端 0.25.0 在 mock 非产线 Channel 直接下发任务，自动创建 `cs-892b0af7`、克隆 2 个成员、任务 `51fe980b` 完成；URL 自动带 `?session=`。
- **每个 session 的 AgentRuntime 是独立对象**：`GET /sessions/:sid/runtime` 返回每个 clone 的 `runtimeObjectId`（= clone id）、`sessionId`、`baseAgentId`、harness、effective provider/model、active；mock 会话 2/2、产线 R9C 4/4、新增 worker 均独立。
- **注意：没有“每 session 一个 ChannelRuntime”**。当前实现是 **每 Channel 一个 ChannelRuntime**（路由/订阅/调度/懒装配），**每 session clone 一个 AgentRuntime**。这是两种不同层级的对象，字面要求“每个 session 都有 ChannelRuntime”不成立；从架构上也不建议把 ChannelRuntime 复制到 session（会重复 bus/scheduler/root queue）。
- **可变面实机结果**：
  - 给活动手工会话 **追加 worker**：已补齐 `POST /sessions/:sid/agents` + UI“添加 Agent 到会话”；非产线与产线会话均实测成功；产线新增 worker 会复制同线绑定。
  - **换绑节点**：per-runtime 绑定增/删成功（DAQ 节点 A 添加→节点 B 添加→删除 A）。
  - **换绑 AgentPrefab**：per-runtime `prefabBinding` 成功，revision 0→1，effective.prefab 生效，下一回合任务 COMPLETED。
  - **同线产品/配方范围**：session binding override 成功（snapshot→override，mutable=true），reset 回快照成功。
  - **换绑产线**：session 级**不支持直接换线**；跨线产品被 403 `SESSION_PRODUCT_NOT_BOUND`，代码还有 `SESSION_PRODUCT_LINE_MISMATCH` 闸门。换线必须走 Channel 级 line rebind（影响全 Channel）或新建 session。
  - **移除 session worker**：本轮未提供 API/UI（生命周期缺口）。

## 1. 实机环境

- 桌面安装版：0.25.0（CDP 9333，backend 50718，home `D:/tmp/aw-round9-home`）。
- Web 最新构建：`http://127.0.0.1:4119`（home `D:/tmp/aw-session-live-home`，0.25.0 + 本轮 add-worker 工作树）。
- 测试账号：`session-accept-20261202@aw.local`（admin；密码仅聊天交付）。
- 证据目录：`evidence/2026-12-03-session-runtime-acceptance/`。

## 2. 未选 session 自动建会话（真实 UI）

操作：桌面端进入 `R9-CA验收-mx5okizq`（mock lead + mock worker），不选 session，切“任务”模式，输入任务并发送。

结果：

- URL 自动变为 `?session=cs-892b0af7`；页面切到会话时间线。
- 任务 `51fe980b-dd07-40c8-9bc4-efe630f68772` → `COMPLETED` / 100%。
- 会话 2 个 clone：
  - `14af068d-73cc-4e53-933c-a877040655a2`（ca-lead·session·1，assignee）
  - `df7d6e59-a932-4039-a2d9-cae43eff60b5`（ca-worker-renamed·session·2）
- 两个 runtime 的 `sessionId` 都等于 `cs-892b0af7`，`harness=mock`，`active=true`。
- 时间线渲染：任务派发卡 + 任务结果卡；消息行 `to=14af068d`（clone），不是频道 base id。

证据：`ui-autocreate-task.png`、`ui-autocreate.json`。

## 3. AgentRuntime 元数据与对象边界

API：`GET /api/workshop/channels/:id/sessions/:sid/runtime`

`SessionRuntimeView` 字段（`server/services/workshop/sessions/runtime-service.ts:57`）：

`runtimeObjectId`、`sessionId`、`baseAgentId`、`agentId`、`name`、`role`、`harness`、`baseHarness`、`revision`、`customized`、`effective{provider,model,effort,runtimePrompt,prefab}`、`overrides`、`manageable`、`active`、`editableFields`。

实机：

- mock 会话 `cs-892b0af7`：2 个 AgentRuntime，ID 分别等于两个 clone id。
- R9C 产线会话 `cs-9091292c`：4 个 omp clone，全部 `provider=ustc`、`model=deepseek-flash`、`active=true`。
- 新增 `Line Extra Worker·session·1`（`71a0bb13-78d2-4bea-8408-e1c7a21d2a48`）后 runtime 清单 5 个，新增项 sessionId/baseAgentId/harness 正确。
- 运行时监控 `/api/workshop/runtime` 在 R9B 会话后显示：
  - `activeChannels` = `[d252519e-...]`（**1 个 ChannelRuntime**）
  - `wiredAgents` = base lead `3b7b9a6d-...` + mock clone `1bf771dc-...`（**每 clone 一个 AgentRuntime**）

结论：`runtimeObjectId` 就是 clone id，稳定跨重启；元数据按 clone 持久化，不共享。

## 4. Session 扩员（新增能力）

### 4.1 实现

- 新增 `POST /api/workshop/channels/:id/sessions/:sid/agents`，body `{ baseAgentId }`。
- Manager `addSessionAgent`：
  - 仅 `manual` 且 `active` 会话；
  - 基础成员必须属于本 Channel、enabled、非项目 leader、非既有 session clone；
  - 原子创建 clone + `channel_sessions.member_map_json` 更新；
  - 产线会话复制基础成员的同线绑定；
  - 发 `agent.member added` 事件；返回 `{member, runtime}`；
  - 重复追加 409 `SESSION_AGENT_EXISTS`；clone/项目 leader 409 `SESSION_AGENT_INVALID`。
- UI：会话头“更多 → 添加 Agent 到会话”，弹窗列频道基础成员；成功后 `loadAll` 刷新成员/任务/时间线。
- 单测：`tests/session-sharing.test.ts` 新增 1 项（memberMap + runtime 元数据 + 重复/非法拒绝）。

### 4.2 实机

非产线 `cs-17febc41`：

- 基础成员 `Session Extra Worker`（`dba0052d-a98b-4699-8b9c-5356bcc3ea80`，mock）
- 追加结果：clone `58ea842c-2a88-4705-95bf-52711b29f00a`（`Session Extra Worker·session·1`）
- `memberMap[dba0052d] = 58ea842c`；runtime 清单 2 项，新增项 active=true。
- UI 截图：`ui-add-agent-modal.png`、`ui-member-runtime-drawer.png`。

产线 `cs-9091292c`：

- 基础成员 `Line Extra Worker`（`250000c4-ab90-444c-8be8-65239312827c`，mock）
- 先给 base 绑 DAQ `dn-cb2cec00`，再追加到会话
- clone `71a0bb13-78d2-4bea-8408-e1c7a21d2a48` 的绑定仓库成功复制：`nb-9d6193b2 / dn-cb2cec00 / daq / auto`
- 给 clone 派任务 `eca9e550-4434-4ee3-98ba-538559673438`，mock runtime `COMPLETED/100`。
- **结论**：活动会话可扩员；新 worker 有独立 runtime 与绑定面。

## 5. 节点换绑（per-runtime）

对象：R9B 会话 `cs-907890b0` 的 mock clone `1bf771dc-6094-48a3-b5f8-796d57354f09`。

操作（真实 API，UI 抽屉可读）：

1. 添加 DAQ `dn-7522e4ea` → `nb-9d3f8e4c`
2. 添加 DAQ `dn-29ab33ff` → `nb-89368409`
3. 删除 `nb-9d3f8e4c`
4. 结果只剩 `nb-89368409` / `dn-29ab33ff`

结论：per-runtime 节点换绑可用；作用域仍受 Channel 产线约束（跨线节点会被 403 `LINE_SCOPE_MISMATCH`）。UI 中 `SessionRuntimeBindings` 提供增/删/模式切换与会话产线范围。

证据：`mutations.json`、`ui-runtime-bindings-modal.png`。

## 6. AgentPrefab 换绑（per-runtime）

1. 创建并发布 Prefab `prefab-5079d7b6` revision 1（contentHash `51a4ef9c...`）。
2. `PATCH /sessions/cs-907890b0/runtime/1bf771dc...`：
   `{ expectedRevision: 0, overrides: { prefabBinding: { prefabId, revision: 1, slotValues: {} } } }`
3. 结果：
   - `revision=1`、`customized=true`
   - `effective.prefab = {prefabId, revision:1, name:'会话换绑验收 Prefab', bindingVersion, contentHash}`
   - `overrides.prefabBinding` 持久化
4. 下一回合派任务 `05bf2305-28d4-46d2-a5e6-b3787523561a` → mock runtime `COMPLETED`，说明换绑后 runtime 可执行。

结论：Prefab 按 AgentRuntime 换绑成功，`next_turn` 生效；不影响同会话其他 clone。

## 7. 会话产线范围（session binding）

- 同线产品/配方 override：`PATCH /sessions/cs-907890b0/binding`
  `{productId:'pd-6ea728f8', recipeIds:['rc-4f94e70a']}`
  → `source=override`、`mutable=true`、`overrideRevision=1`；reset 后回 `snapshot`、`mutable=false`。
- 跨线产品 `pd-f07343a2`（R9 线）→ **403 `SESSION_PRODUCT_NOT_BOUND`**。
- 代码闸门：`session-binding-service.ts` 要求 `product.lineId === channel.lineId`；跨线还有 `SESSION_PRODUCT_LINE_MISMATCH`；Channel 产品集本身也拒绝多线产品。
- 结论：**session 级换产线不支持**。换线应新建 session，或做 Channel 级 line rebind（影响整个 Channel 的后续会话/成员），不能把单个 session 悄悄换到另一条线。

## 8. 设计评估

### 8.1 对象分层

| 对象 | 粒度 | 职责 | 代码 |
|---|---|---|---|
| ChannelRuntime | **每 Channel 一个** | 路由、订阅、广播、懒装配、scheduler/bus | `runtime/channel-runtime.ts:27`，`manager/state.ts:95,609` |
| AgentRuntime | **每 session clone 一个** | 独立进程/mailbox/execLock/记忆/回合 | `runtime/agent-runtime/*`，`manager/state.ts:97` |
| Session | 对话/任务/共享边界 | `memberMap: base→clone`、visibility、binding scope | `agents/session-clone.ts`、`channel-session.repo.ts` |
| SessionRuntimeOverrides | per clone | harness/provider/model/effort/prompt/prefab | `sessions/runtime-service.ts`、`session-runtime.repo.ts` |

### 8.2 合理性

**合理的部分**

- ChannelRuntime 作为 Channel 级路由/调度/bus 是合适的；把它复制到每个 session 会产生多套 scheduler/root queue/bus，消息可能重复投递，Channel 级授权/日志也失去单一事实源。
- AgentRuntime 作为 session clone 的隔离单元是合适的：独立进程/mailbox/记忆/会话上下文，能并行、能单独热切换。
- per-clone 可变面（model/prefab/bindings）用 revision CAS + `next_turn` 热切换，兼顾运行中不打断与配置可改。
- Session 绑定范围用“创建快照 + override”两层，允许同线产品/配方运行期调整，同时保留审计基线。

**不完全满足字面要求**

- **没有 per-session ChannelRuntime**。`runtimeStatus` 的 `activeChannels` 是 Channel id 集合，不是 session id；`ChannelRuntime` 视图没有 sessionId。字面上的“每个 session 都有对应 ChannelRuntime”不成立。
- **Root 任务队列是 Channel 级**：`TaskEngine.rootQueue(channelId)`（`task-engine/views.ts:119`），不同 session 的根任务共享同一 Channel 的 root queue，可能串行。若需要“每 session 独立并行任务根”，需要 session 级 scheduler/queue，这是实质改造。
- **Session lead 也是 worker 角色**：session 克隆统一 `role=worker`，Channel 的 lead/scheduler 仍在基础成员上；session 内部的“lead”编排依赖提示词/任务指派，不是独立 SchedulerLoop。多 session 完全自治目前不是硬隔离。
- **换线不灵活**：session 不能换到另一条产线；这是安全边界，不是 bug。若业务要求“同一对话跨线”，应新建 session 或显式设计 line-scope override（会破坏 trusted snapshot 语义）。
- **移除 worker 未提供**：本轮只做了追加；移除需要取消任务/卸载 runtime/清理绑定，尚未开放 API/UI。

### 8.3 结论

当前设计对“工业治理 + 多会话并行对话”是**合理且偏保守**的：

- **优点**：AgentRuntime 粒度独立、元数据可审计、per-runtime 热切换/扩员/换节点/换 Prefab 都能落地；ChannelRuntime 保持单一路由/调度事实源。
- **限制**：不是 per-session ChannelRuntime；root task queue 仍 Channel 级；session 不能换线；无移除 worker。这些是架构边界，不是当前实现的偶发 bug。

若目标是“每个 session 完全独立自治（独立 ChannelRuntime/scheduler/root queue）”，需要新设计：
1. Session-scoped scheduler/queue（或至少 session-scoped root lease）；
2. session-level lead runtime（不再是 worker clone）；
3. line-scope override 与 trusted snapshot 的冲突处理；
4. 资源上限/公平调度（每 Channel N 个 session 并发 scheduler 会放大进程/LLM 成本）。

## 9. 门禁

- 全量单测：**2,761 tests / 2,757 pass / 0 fail / 4 skip**
- typecheck、eslint（含 RSI 红线）通过
- 本轮新增/修改代码未改版本号、未提交、未发布；桌面仍为已发布 0.25.0（不含 add-worker UI）。Web 4119 为当前工作树构建。

## 10. 证据

- `ui-autocreate-task.png` / `ui-autocreate.json` — 未选 session 自动建会话 + runtime
- `ui-add-agent-modal.png` / `ui-add-agent.json` — 追加 worker
- `ui-member-runtime-drawer.png` — runtime 元数据抽屉
- `ui-line-runtime-drawer.png` — 产线 clone runtime
- `ui-runtime-edit-modal.png` / `ui-runtime-bindings-modal.png` — 运行配置/绑定/Prefab/会话范围
- `mutations.json` — 节点换绑、Prefab 换绑、跨线 403
- 运行日志：`D:/tmp/aw-ui-autocreate-runtime.log`、`D:/tmp/aw-ui-add-worker.log`、`D:/tmp/aw-desktop-mutations.log`、`D:/tmp/aw-runtime-unit.log`、`D:/tmp/aw-runtime-lint.log`
