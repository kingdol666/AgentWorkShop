# R70 调控历史与 RSI 闭环：隔离 SIL 实机作业与验收记录（2026-12-28）

> 范围：在隔离 home `D:/tmp/aw-r70/home` 上启动当前 `main` 生产构建，使用 OpenPLC Runtime v4.4.1 软件控制器在环 + PlantSim SIL、真实模型 `qwen-flash`（USTC）执行真实作业，记录已执行事实与未执行项。**不是物理 HIL、不是实验室计量标定、不是生产准入/安全认证。** Mimosa 本轮仍因 `scanner_enobufs` 未完成完整扫描，不宣称安全通过。

## 1. 候选与运行环境

- 代码基线：`main` @ `04d42447`（含 R70 PR #435–#440、实机收口 PR #441 与 #442）。
- 第一轮实机作业运行于 PR #441 合并后的构建 `94bec7ee`；第二轮实机作业运行于 PR #442 合并后的构建 `04d42447`。因此本次是**连续两版构建的实机验证**，不是单 SHA 冻结候选 L1–L8 全量验收。
- 平台：本机生产构建 `node .output/server/index.mjs`，端口 `127.0.0.1:3991`；隔离 home `D:/tmp/aw-r70/home`。
- 控制器/SIL：OpenPLC Runtime v4.4.1（Modbus TCP :502 / OPC UA :4840）+ PlantSim host server（:5080）；产线 `ln-46b49cc0`，产品 `pd-77d5c6b6`，配方 `rc-5fd3765f`（v4，基线 Z4 189°C），环境标签 `sil`。
- 模型：`qwen-flash`（provider `ustc`），真实 Agent 回合；人工审批由本地 admin 账号在隔离环境执行。
- 工具策略：频道原为 `selected`（34 项启用，`tuning_history_query` 未启用）；经授权 PUT 更新为 35 项启用（审计 `tool_policy.update`，[tool-policy-change.json](data/tool-policy-change.json)）。

## 2. 已执行的实机作业与结果

### 2.1 旧库回填与幂等性（局部 L5）

- 首次对真实复制 home 执行 `scripts/backfill-tuning-history.mjs --home ... --apply`：先写数据库备份 `workshop.sqlite.r70-backup-2026-12-28T08-23-20-296Z`，导入 legacy 记录；备份库 0 条记录 → 回填后 legacy 18 条。
- 修复脚本自动定位 `.nuxt/tsconfig.server.json` 后（PR #441），直接运行无需 `TSX_TSCONFIG_PATH`：再次 dry-run 扫描 11 runs / 9 versions，`createdRuns=0`、`createdVersions=0`、`skippedExisting=19`（[backfill-apply-summary.json](data/backfill-apply-summary.json)、[backfill-dry-run-idempotent.json](data/backfill-dry-run-idempotent.json)）。
- 未执行：故障夹具四断点重启、投影重建对照、完整归档/删除语义复核。

### 2.2 漂移检测与人工确认恢复（局部 L7）

- 软件控制器重启后，只读看门狗检出活动窗口漂移 8 项（`recipe.drift.detected`，审计 id 981；含螺杆 78→70、Z2 198→185、Z3 216→195、Z4 191→180、主线速度 322.5→300 等；[audit-live-excerpt.json](data/audit-live-excerpt.json)）。
- 操作员通过既有配方 apply 治理链恢复：批次 `rr-cf0b2b67`，`recipe.dispatch.ack` 证实 14/14、失败 0（审计 id 997/998）；随后 `recipe.drift.cleared`（审计 id 999）；[recovery-apply.json](data/recovery-apply.json)。
- 未执行：离线/陈旧回显夹具、去重告警矩阵、待批期间换段失效、部分恢复失败、重启前后逐时间点取证；本次仅覆盖真实重启漂移与一次人工恢复正例。

### 2.3 真实作业 R70-1 / R70-2（策略启用前/后）

- R70-1（旧会话 `cs-ef0b781b`，clone `b62d6426…`）：真实 qwen-flash 报告其工具面缺少 `tuning_history_query`。复核数据库确认频道 `selected` 策略当时未启用该工具（`channelEnabled=false`），并不是工具注入代码丢失；随后操作员 PUT 启用（[preflight-task1-result.json](data/preflight-task1-result.json)）。
- R70-2（同会话）：真实 qwen-flash 调用 `tuning_history_query`，得到真实回执 `lookupId=tlookup-b70f7a74-16f`、`status=empty`（同频道当前无记录），未编造 `th-*`（[preflight-task2-result.json](data/preflight-task2-result.json)）。
- **实机发现并修复的缺陷**：R70-1 的提示词上下文曾注入其它频道/无频道历史档案（`th-32dfff56`、`th-3e8aba2c`、`th-1479c311`），与工具严格同频道作用域不一致，存在跨频道提示词泄露。PR #441 将 `recentTuningRecordNotes` 收敛为复用 Agent 可信作用域 + 当前工况查询；同时修正 `tuning_history_query` 的产线工具分类与回填脚本 tsconfig 自动解析。修复后新会话 `cs-f7c87f5d` 的 aw-pi 会话记录中不再出现这些旧渠道/无频道 ID（[round1-round2-model-tool-evidence.json](data/round1-round2-model-tool-evidence.json)）。

### 2.4 R70 L4 第一轮：真实查史 + 人工审批 + 受治理单点 trial

- 会话 `cs-f7c87f5d`（新克隆 `00f00039-68de-4ad0-bad2-4d9ce50ba3bf`），任务 `633db5ca-8f16-4080-bec2-99cef0677824`。
- 真实工具序列：`tuning_history_query` → `my_industrial_nodes` → `recipe_trial` → `poll_messages` → `complete_task`。
- 查询回执：`lookupId=tlookup-44998f4c-94d`、`status=empty`、当前工况 `ck_v1_c2a4b7b618cf1b17157f7f32`；节点 `dw-42926931` 当前 189°C，stepLimit=2（[round1-task-result.json](data/round1-task-result.json)）。
- manual 绑定挂 HITL：审批卡 `ap-ce9150ce`（1 参数：Z4 189→190°C），人工显式批准后执行；试验批次 `rr-d1fdb255`；审计 `optimization.open`、`dcw.write.agent`、`recipe.dispatch.ack` 1/1、`recipe.trial`（[round1-record-events-lookup.json](data/round1-record-events-lookup.json)、[audit-live-excerpt.json](data/audit-live-excerpt.json)）。
- 形成档案 `th-90303098`：`kind=trial`、`status=dispatched`、`completeness=complete`、`outcome=unassessed`；`changes` 含 189→190；`dispatch` 含独立回读 `independentReadback=true`、`verified=1/1`、run `rr-d1fdb255`、approval `ap-ce9150ce`；`hypothesis` 与人工批准链保留；无 `recipe_update`。
- 注意：该记录生成时 PR #442 尚未合并，`task_id` 为空（`session_id=cs-f7c87f5d`）；PR #442 已修复可信任务归属并从执行租约传递，下面第二轮回执已带 `task_id`。
- 当前限制：本轮 outcome 为 `unassessed`（未执行稳定窗/统计评估），不能宣称统计改善或已完成 L2 全闭环。

### 2.5 R70 L4 第二轮：同频道历史查询 + 真实模型 no-op 决策

- 新会话 `cs-db4409e6`（新克隆 `89692a2a-741b-4c41-9094-d2f4b51c2b67`，不携带第一轮会话上下文），任务 `b1d2bfa7-b932-4a92-816e-e118e487f2f2`；任务提示不含 `th-90303098` 或第一轮结果。
- 真实工具序列：`tuning_history_query`（17:15:11）→ `daq_query`（错误把数控节点传给数采工具，被真实拒绝）→ `line_context`（17:20:27）→ `save_memory`（17:20:40）→ `complete_task`（17:20:58）。全程未调用任何写工具。
- 查询回执 `tlookup-58018687-68d`：`status=ok`，`record_ids=["th-90303098"]`，`session_id=cs-db4409e6`，`task_id=b1d2bfa7-b932-4a92-816e-e118e487f2f2`，`started_at=completed_at=2026-12-28T17:15:11.176+08:00`（[round1-round2-model-tool-evidence.json](data/round1-round2-model-tool-evidence.json)）。这验证了 PR #442 的 `taskId` 归属修复。
- 模型决策（[round2-task-result.json](data/round2-task-result.json)）：命中 `th-90303098` 后，指出其效果 `unassessed`、判定 `pending`，且 `line_context` 显示 Z4 配方目标 189°C、下发值 190°C 尚未回收；继续 trial 会叠加未归因变更，因此选择**不执行任何写入**，待 `dcw_judge`/统计回填得到 keep/rollback 后再决定下一步。该决策发生在查询结果之后，构成“查史前置 → no-op 决策”的真实因果链。
- 环境观察：17:15:21 工具返回后到 17:20:21 之间模型响应出现约 5 分钟延迟，随后回合继续并完成；未据此宣称平台故障，属于本轮真实运行观察。
- **未执行**：第二轮获批候选的 `recipe_trial`（含非空 `historyRefs` 写入档案）及“另一候选工况”的完整两轮候选闭环；因此只满足计划 §7 L4 的 no-op 因果分支持证，不宣称 L4 全项完成。

### 2.6 实机发现并修复的第二个代码缺口（PR #442）

- 第一轮档案 `task_id` 为空；进一步代码核对发现 `tuning_history_query` 回执/引用校验只读 `currentToolInvocation()` 的 `taskId`，而正常执行租约在 `currentExecutionScope()` 中；同时 `recipe_update` / 仅定义回退的 `captureDefinitionChange` 与 `beginRollbackAction` 未携带可信 `channelId/sessionId/taskId`，会使 Agent 定义变更档案落到无频道范围而对后续 Agent 查询不可见。
- PR #442 引入 `trustedTaskIdOf` / `trustedTuningAttribution`，统一查询回执、引用校验、trial/apply/rollback/propose 与 update 定义变更的归属；R70 回归 38/38、typecheck、ESLint 与双 CI 通过。第二轮 lookup 实测 `task_id` 正确落库；定义变更归属由新增单测覆盖，尚未在真实作业中执行一次 `recipe_update` 实机复验。

## 3. L1–L8 验收矩阵（如实状态）

| 项 | 状态 | 本轮事实与缺口 |
|---|---|---|
| L1 数采/保留 | 未执行 | 未跑 14 项持久化审计、TSDB 同边界对账、非空隔离归档、E3 50 万样本基准 |
| L2 参数与下发 | 局部 | 真实 manual trial + 独立回读 1/1；未做定义 update/rollback 双阶段、统计窗/评估、回读失败/运行门/部分失败负例 |
| L3 Channel 协作 | 未执行 | 本轮为单 Worker 直接任务；未跑 Lead dispatch/父子任务、双 Worker 互发、重连/取消/超时矩阵 |
| L4 RSI 两轮复用 | 局部 | 第一轮真实 trial 形成 `th-90303098`；第二轮同频道查史 `status=ok` 并做出 no-op 决策（无写入）；缺第二轮候选获批 + 非空 `historyRefs` 实机闭环与跨工况重查 |
| L5 持久化/崩溃 | 局部 | 旧库回填与幂等 dry-run 已实机；未做四断点崩溃注入、投影重建对照、完整重启一致性与归档语义 |
| L6 授权与内容 | 仅单测/契约 | API/工具双频道、伪造引用、过期、换工况、字节预算有回归测试；本轮未跑完整实机跨域矩阵；实机发现并修复了提示词越界注入 |
| L7 软件控制器漂移与恢复 | 局部 | 真实重启漂移 8 项检测（审计）+ 人工确认恢复 14/14（审计/批次 JSON）；未跑离线/陈旧回显、去重、换段失效、部分失败负例 |
| L8 UI、模板和文档 | 未执行 | 未做 Web/桌面 zh/en + 390/1440px 浏览器实拍、旧/新会话冻结绑定 UI 走查、桌面端升级后复验；仅 R70 UI 组件契约/i18n/文档检查通过 |

## 4. 发布与生产边界

- 未执行版本号升级（仍为 0.38.3）、CHANGELOG/README/站点发布面同步、npm/GitHub Release 打包发布或 Windows 桌面安装包构建/升级；这些均需在完整 §7 验收通过并另行获得发布/桌面升级授权后执行。
- 本报告只证明隔离 SIL/软件控制器在环下已执行的真实工作流与证据；不构成物理 HIL、现场安全认证或生产准入。Mimosa 扫描未完整结束，不宣称安全通过。
