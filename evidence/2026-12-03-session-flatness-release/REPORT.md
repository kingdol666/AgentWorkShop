# 0.26.0 会话作用域、断线续跑与双驱动发布验收（2026-12-03 第三轮）

> 计划：`docs/plans/2026-12-03-session-flatness-recovery-dual-drive-plan.md`
> 基线：`main` `01aaef3b`（0.25.0）+ 0.26.0 工作树
> 版本：0.26.0
> 前序报告：`evidence/2026-12-03-session-scope-implementation/REPORT.md`、`evidence/2026-12-03-g006-recovery/REPORT.md`

## 1. 结论

计划中最后三项缺口已补齐并发布：**30 秒 `SessionRecoveryService` 周期对账 + `GET /sessions/:sid/recovery`**、**暂停 root 不再占频道执行位且恢复重排队尾**、**HITL `platform_session_id` 落库/过滤**。第三轮回归还发现并修复了「停滞规则会把暂停任务催办/自动收口」的真实缺陷。

发布门禁：单测 2,788 / 2,784 通过 / 0 失败 / 4 跳过；typecheck、ESLint、i18n 4,123/4,123、docs 102/0、生产构建与启动冒烟见 §3。实机在隔离 home 上用本机 `aw-pi / Gemma-4-12B` 完成普通会话与模拟产线两条链路（消息/任务双模式），并核对了会话记忆隔离、团队共享摘要与产线候选经验。

**边界：模拟器证据不是物理 HIL；本轮未跑 Mimosa，因此不宣称安全通过；未做真实 HITL 审批单（注册→落库链路由确定性测试覆盖）。**

## 2. 本轮新增与修复

### 2.1 `SessionRecoveryService`（30 s）

- 新文件 `server/services/workshop/runtime/manager/session-recovery.ts`；`ManagerSchedules` 懒装配并在 `restore()` 完成后启动，`shutdown` 停止；timer `unref`，不阻止进程退出。
- 只处理 `session_id` 非空的会话任务；跳过终态、暂停、项目、仍有未终态子任务的父任务、pending/consuming assign、待批 HITL、busy 运行时。
- 判定：
  - assign 已 `dead` → `pauseTaskTree(..., 'RECOVERY_EXHAUSTED')`，**不复活 poison task**；
  - 无死信但超过 `stuckMs`（默认 10 min）→ `autoReissueAssign` 换 generation/lease 重投；
  - 自动恢复次数达上限（默认 2）→ 暂停等人工处置。
- 台账表 `task_recovery_attempts(task_id, channel_id, session_id, attempts, last_attempt_at, last_reason)`，与人工 `resume_count` 分开；每次恢复只写一条会话系统消息。
- API：`GET /api/workshop/channels/:id/sessions/:sid/recovery`（`requireSessionRead`），返回最近一次对账摘要、间隔/阈值、会话内非终态任务与自动恢复次数。
- 回归：`tests/session-recovery-service.test.ts`（6 例，含 dead/上限/pending/busy/暂停/项目/频道任务边界与状态查询）。

### 2.2 暂停 root 队列公平

- `rootQueue()` 只把**未暂停**的最早非终态 root 作为 `activeRoot`；暂停 root 仍出现在队列投影，但不再占执行位（此前会饿死其他 session 的 lead root）。
- `resumeTask()` 恢复 root 时写入新的 `root_queueSeq`（队尾），不会抢回正在执行的 root；`TaskPatch`/UPDATE 语句补齐 `root_queue_seq`。
- 回归：`tests/task-pause-resume.test.ts` G006-7/G006-8。

### 2.3 调度停滞规则暂停豁免

- 复现：`paused_at` 是叠加层，`state` 仍是 `WORKING`；`ruleEngine` 只按 state 过滤，会在 stall 超时后先 `notify`，下一轮再 `complete/cancel`。
- 修复：`rules.ts` 对 `task.pausedAt` 直接跳过；回归 `tests/scheduler-paused-skip.test.ts`（3 轮快照零决策）。
- 该缺陷不在上一轮报告中，属于本轮新增实测发现。

### 2.4 HITL 平台 session

- `hitl_requests.platform_session_id` 由注册期可信运行时 session 写入，与 harness `session_id` 分列；可选 lookup 缺失/抛错时落 `NULL`，绝不拿 harness session 冒充。
- pending/history 支持按平台 session 过滤；暂停/终止按 task/agent 取消待批 HITL 并同步 finalize。
- 回归：`tests/hitl-persistence.test.ts`（missing/unavailable/trusted 三态 + 终态留行 + 拒绝留行 + 决策旁路 finalize）。

### 2.5 导航修复

- 切到无会话频道不再保留旧 `session` 深链（旧行为会 404 且没有 composer）；回归 `tests/chat-session-host-contract.test.ts`。
- 从 `channel+session` 深链进入后，侧栏换频道会在同一次导航里替换 `channel` 并移除 `session`，不再被旧 URL 压住。

## 3. 门禁

| 门禁 | 结果 |
|---|---|
| 全量单测 | **2,788 项 / 2,784 通过 / 0 失败 / 4 跳过**（两路并发，最终代码） |
| typecheck（Vue + Nuxt） | PASS |
| ESLint | PASS（RSI 红线 + `eslint .`，含 resolved 重复导入修复） |
| i18n | 4,123 / 4,123，未解析 0 |
| docs 一致性 | 102 / 0 |
| 生产构建 | PASS（`NODE_OPTIONS=--max-old-space-size=8192 pnpm run build`，含 post-build zod 校正） |
| 启动冒烟 | PASS 6/6 |

## 4. 实机验收（隔离 home：`D:/tmp/aw-cua-fresh-20261203`）

- **普通会话**：无 `@` 消息由会话 Leader 回复且**任务表 0 条**；切任务模式后三批次对账任务 `COMPLETED / 100%`。
- **模拟产线**：OMP 远程模型额度耗尽（`OMP_LLM_422`）后，同一会话热切换到本机 `aw-pi / Gemma-4-12B`；消息模式读取 120 个温度样本（48.7 °C），巡检任务产物给出阀位 PLC 回读 37 %，与独立 Modbus 只读回读一致；**无控制写入**。任务自动产生 1 条 `line` 作用域候选经验，`deployedOnly` 查询为 0。
- **会话/记忆隔离**：A 的私有检索命中测试条目；B 同查询不命中，但能召回团队任务摘要；私有标记不出现在共享行。
- **流式渲染**：长回复在回合结束前已显示部分正文，结束后收拢为一条完整消息，任务线数量不变。
- **UI**：桌面（Electron，隔离 home）与 Web 同一实例；刷新后任务卡与结果块从历史恢复；同屏两列各自选会话互不影响。

## 5. 边界与未覆盖

- 产线为回环 Modbus 模拟器，不是物理 PLC/HIL；本轮没有真实设备写入。
- USTC 额度失败是外部配额问题，相关回合记为外部失败，不计平台通过。
- 未用真实 harness 审批单验证 `platform_session_id` 非空（注册→行写入有确定性测试）。
- 未运行 Mimosa 扫描；不宣称安全通过。
- 旧数据副本（24 会话 / 26k 事件）冷启动出现过健康接口超时，根因未定位；新隔离 home 冷启动正常。
- Windows 上 `managed-mcp-client` 套件在并行全量下出现过 libuv teardown 断言（单跑通过），属于测试进程退出竞态，见门禁记录。

## 6. 发布

- 提交：`f7805fa5`（代码/测试/文档/证据）、`f8b9ca9e`（论文子集与基准数据）；PR #347 合并到 `main`，合并提交 `d5bae181`。
- 标签：`v0.26.0`；GitHub Release：https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.26.0 （`agentworkshop-0.26.0.tgz` + `SHA256SUMS.txt` 已上传；`AgentWorkShop-Setup-0.26.0-win-x64.exe` 已由同一 tarball 安装后在本机成功构建，因 GitHub `uploads.github.com` 多次 TLS/连接重置，**未上传到 Release**）。
- npm：`npm publish` 返回 **EOTP**（账号级一次性密码），0.26.0 **未发布到 npm**；Release 内 tarball 仅用于离线安装/校验，需账号持有人完成 2FA 后重发。
- 本机 `main` 工作树已快进到 `d5bae181`（版本 0.26.0）。
- 论文入库范围：`journal-of-manufacturing-systems`、`JMS-BOPET-submission-checked-20261203`、`jms-bopet-evidence-20261129`、`overleaf-source`（73 个文件，约 36 MB）；`bench/result` 全部实验数据。其余按日期命名的 1.3 GB 迭代快照未入库（仓库 `.git` 已 2.9 GB，超出合理推送体积），需要时可按需补充。

## 7. 复现

- 安装与启动：`pnpm install` → `NODE_OPTIONS=--max-old-space-size=8192 pnpm run build` → `AW_MODE=home AW_HOME=<dir> BACKUP_DISABLED=1 NUXT_SESSION_PASSWORD=<env> node .output/server/index.mjs`。
- 门禁：`pnpm run test:unit`、`pnpm typecheck`、`pnpm run lint`、`pnpm run i18n:check`、`pnpm run docs:check`、`pnpm run test:boot-smoke`。
- 恢复对账：`GET /api/workshop/channels/:id/sessions/:sid/recovery`；`AW_SESSION_RECOVERY_DISABLED=1` 可跳过周期对账（手动对账 API 不受影响）。
