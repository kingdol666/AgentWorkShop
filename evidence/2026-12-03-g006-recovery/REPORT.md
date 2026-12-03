# G006 断线/中断/续跑 与人工收口 实施验收报告（2026-12-03 第二轮）

> 计划：`docs/plans/2026-12-03-session-flatness-recovery-dual-drive-plan.md`
> 基线：`main` `01aaef3b`（0.25.0）+ 未提交工作树
> 结论：G006 任务暂停/恢复、硬上限转暂停、服务重启不自动重投、回合中断/续跑、HITL 平台会话列、session root-queue、Town session 过滤、前端停止/继续与任务暂停按钮均已落地并通过门禁与实机验收。**未提交/未改版本号/未打包发布。**

## 1. 本轮落地

### 1.1 数据层

- `tasks` 新增（`migrations-task-recovery.ts`，晚于 tasks legacy rebuild）：
  `paused_at` / `pause_reason` / `resume_count` / `hard_deadline_at` / `client_task_id`；
  唯一部分索引 `idx_tasks_client_task_id(channel_id, session_id, client_task_id)`；`idx_tasks_paused`；
  存量非终态 root 回填 `hard_deadline_at = created_at + ROOT_BUDGET_MAX_MS`。
- `hitl_requests` 新增 `platform_session_id`（`migrations-hitl-session.ts`）+ 索引；
  与既有 `session_id`（引擎会话）分列存储。
- TaskRepo COLS/INSERT/UPDATE 全量映射修复；`rows.ts` 行类型同步。
- 迁移幂等：重复 `initWorkshopDb` 不报错（单测 G006-6）。

### 1.2 任务暂停/恢复（paused overlay，不新增 TaskState）

- `TaskEngine.pauseTaskTree(taskId, by, reason)`：子树逐节点非终态才暂停；已暂停幂等；
  换 generation+lease（旧 worker 迟到事件全部失效）；`consumePendingByTask` 作废残留 assign；
  写 `paused_at/pause_reason`，**state 不变**；广播 `TASK_PAUSED`。
- `TaskEngine.resumeTask(taskId, by)`：仅 paused 可恢复；清 paused + generation+1 + resume_count+1；
  叶子重投 assign（含 resume brief：任务/已完成 artifacts/子任务状态/最近 history/防重复副作用提示）；
  非叶子不重投，等子任务完成回调推进；`resume_count > 3` 或 `hard_deadline_at` 已过 → 409。
- `clearPause(taskId)`：人工收口前置（不重投、不换 lease）。

执行路径门禁（paused 时）：

| 路径 | 行为 |
|---|---|
| `transition(WORKING/ASSIGNED)` | 409 `TASK_PAUSED`（终态迁移不受限） |
| `applyEvent(artifact/status/error)` | 静默丢弃（abort 的 error 不会把任务转 FAILED） |
| `complete()` | 409，要求先恢复或人工收口 |
| `redeliverAssign()` | 409 |
| `dispatch()` | 409（暂停树内不得再拆子任务） |
| `onChildCompleted/onChildResolved` | 暂停父任务不再被推回 WORKING |
| `AgentRuntime.processMessage` | 相关投递直接消费并跳过开工 |
| `scheduler.enforceRootDeadlines` | 跳过 paused root；硬上限到期优先转暂停（不 FAILED） |
| `manager.runRestore` | 跳过 paused，不自动重投 |
| `rescueStaleRoots` | 跳过 paused |
| `rootQueue` | paused root 继续占位（不自动推进） |

硬上限语义：`hard_deadline_at` 优先（可运维收紧），缺省 `created_at + ROOT_BUDGET_MAX_MS`；
到期 → abort 当前回合并 `paused_at=now / pause_reason=HARD_DEADLINE`，人工决定继续/终止/完成。

### 1.3 回合中断/续跑

- `AgentRuntime.interruptCurrentTurn(reason)`：abort 当前回合但不停 runtime；`getCurrentTurn()` 返回 messageId/taskId。
- settle 路径识别 `user interrupt`：保存部分输出为 `ROLE_AGENT` 消息（metadata `x-aw-interrupted`、
  `x-aw-resume-of=<原消息>`、`x-aw-interrupt-reason`），发 `agent.interrupted` AEP 帧，标记原消息消费。
- 任务回合被中断 → 同步 `pauseTaskTree(..., 'USER_INTERRUPT')`，任务不再悬空。
- `POST /sessions/:sid/messages` 支持 `resumeOf`：注入“从中断处继续，不要重复已完成步骤”并落 `x-aw-resume-of`。

### 1.4 API / 前端

- 新增：
  - `POST /channels/:id/sessions/:sid/tasks/:tid/pause`
  - `POST /channels/:id/sessions/:sid/tasks/:tid/resume`
  - `POST /channels/:id/sessions/:sid/interrupt`
  - `GET  /channels/:id/sessions/:sid/root-queue`（active/queued/completed + `blockedByRootId`）
  - `GET /hitl/pending|history` 增加 `sessionId` 过滤
- 前端：
  - 会话任务卡显示 `已暂停` + `继续`，运行中显示 `暂停`；
  - 回合执行条显示 `停止`；中断后显示 `继续` + “上次回合已中断，部分输出已保留”；
  - `useSessionChat` task 签名包含 pausedAt/resumeCount（修复“暂停后卡片不刷新”）；
  - `agent.status busy/idle` 进入会话状态（静默回合也能停止）；
  - Town 场景/气泡/HUD/频道坞按选中 session 过滤（Channel 级事件不受影响）。

## 2. 门禁

| 门禁 | 结果 |
|---|---|
| `tsc --noEmit` | PASS |
| ESLint（全部变更文件） | PASS |
| 单测全量 | **2770 tests / 2766 pass / 0 fail / 4 skipped** |
| `nuxi build` | PASS |

新增测试：
- `tests/task-pause-resume.test.ts`（6/6）：暂停叠加层、全路径门禁、resume brief/lease、恢复上限与硬上限、clearPause、迁移幂等（含 HITL 列）。
- `tests/ws-session-privacy.test.ts`（2/2）：`peerCanReceiveSession` 私有会话帧隔离；`filterSnapshotBySessions` 裁剪 agents/tasks/queue/messages 并移除 Channel rootQueue。

## 3. 实机验收（`node .output/server/index.mjs`，端口 4119，`AW_MODE=home`）

### 3.1 双账号全链（stage1：23/23 PASS）

- 建频道（mock lead/worker）→ 建私有会话 → 克隆映射。
- 任务进入 WORKING → 暂停（state 不变、pausedAt 落库、列表可见）→ 6.5s 后仍在 WORKING/0%（不自动推进）→ 恢复 → COMPLETED。
- 会话 root-queue：activeRootId=本任务、blockedByRootId=null。
- 消息模式回合 → 中断（interrupted=true + messageId）→ 部分输出消息落库（`x-aw-interrupted`/`x-aw-resume-of`）→ resumeOf 消息续跑 → 收到回执。
- 会话事件流含 `task.paused` / `task.resumed` / `agent.interrupted`。
- 外部用户 B（非频道成员）被邀请 → accept 后自动 join + workspace 挂载 → 可读会话/事件；另一私有会话仍 403。

### 3.2 重启持久化（stage2：6/8，2 项为测试脚本时序问题）

- 暂停任务重启后仍 WORKING+pausedAt；该任务 pending/consuming assign = 0（不自动重投）；一个调度周期后不推进。
- 跨会话队列：S2 root 的 `blockedByRootId` 正确指向 S1 的 active（paused）root。
- 恢复后 COMPLETED；排队 root 随后获得执行并 COMPLETED。
- 2 项失败说明：脚本给“硬上限任务”同时把 `deadline_at` 设到过去，且该任务在 paused root 占位期间仍被直接执行并完成（见 §4），导致断言命中 COMPLETED；硬上限路径改由 stage3 独立验证。

### 3.3 硬上限（stage3：3/3 PASS）

- `hard_deadline_at` 到期 → 任务转 `paused_at` + `pause_reason=HARD_DEADLINE`（不是 FAILED）。
- `resume` 返回 409 `TASK_HARD_DEADLINE`。
- 人工 terminate → CANCELED。

### 3.4 浏览器 UI（真机 IAB）

- 任务卡：运行中 → 点 `暂停` → 实时变为 `已暂停` + `继续`（无需刷新）；点 `继续` → 实时变回 `执行中`。
- 回合：发消息后出现 `停止` → 点击后出现 `继续` + “上次回合已中断，部分输出已保留” → 点 `继续` 收到回复，按钮消失。
- 会话列表/任务线/时间线按选中 session 渲染（前轮已验，本轮回归无退化）。

## 4. 明确未完成 / 边界

1. **未提交、未改版本号、未打包发布**：等待授权后执行（建议 0.26.0）。
2. **SessionRecoveryService 周期对账（30s）未新增**：服务重启的 boot 恢复已覆盖（跳过 paused、健康 leaf 重投）；运行期 dead-message 自动转暂停仍靠现有 stall/规则，未单独建 30s 服务。
3. **HITL pending 行端到端**：`platform_session_id` 列、写入与 pending/history 过滤已接；但 mock 场景不产生真实审批，尚未用真实 harness 审批单验证该列非空。
4. **人工直发 session root 不遵守 Channel FIFO**：本任务验收中发现，暂停 root 占位期间，同频道另一直发 root 仍被执行（既有语义：root 队列闸门在 lead dispatch 路径，不在人工直发）。本轮未改，避免改变既有派发语义；如需严格 FIFO 应作为单独变更加闸。
5. 浏览器验收未做第二账号 UI（同浏览器 cookie 共享）；双账号链路由 REST 全链覆盖。

## 5. 复现

- 服务：`AW_MODE=home AW_HOME=D:/tmp/aw-session-live-home BACKUP_DISABLED=1 PORT=4119 NUXT_SESSION_PASSWORD=<env> node .output/server/index.mjs`
- 验收脚本（仓库外）：`D:/tmp/aw-accept-stage1.cjs`、`stage2-pre/post`、`stage3`；账号凭据在 `D:/tmp/aw-accept-creds.json`（验收后删除）。
- 构建产物注意：Windows 下 Nitro 输出目录的符号链接需转为 junction（`D:/tmp/aw-fix-output-links.cjs`），并按 `output/package.json` 纠正 zod 版本（`D:/tmp/aw-fix-output-versions.cjs`）；这是本机构建产物修复，不涉及源码。
