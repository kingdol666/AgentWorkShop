# R70 + 统一工业工作台 v0.39.0 最终候选实机验收记录（2026-12-29）

> 范围：对 `main` @ `4ba5961b`（PR #448–#453 与前端美化 PR #451 合并后的 0.39.0 候选）进行隔离环境实机验证。控制器为真实 **OpenPLC Runtime v4.4.1**（IEC 61131-3 `BopetLinePLC`，Modbus TCP :502 / OPC UA :4840），过程模型为 **PlantSim SIL**（host :5080）；AgentWorkShop 以隔离 home `D:/tmp/aw-r70-final/home`、生产构建 `.output/server/index.mjs`、端口 `127.0.0.1:3992` 运行。**这是软件控制器在环 / SIL 证据，不是物理 HIL、标定或生产准入/安全认证**；Mimosa 扫描仍未完成完整审计（`scanner_enobufs`），不宣称安全通过。

## 1. 冻结候选与运行环境

- 代码基线：`main` @ `4ba5961bf444fcd0c3d964abbe85fad0290e6fe9`，版本 `0.39.0`（package.json / config.yml / 文档版本面一致）。
- 浏览器/界面：Chromium headless 1440×1000 与 390×844，中文/英文。
- 模型：USTC `qwen-flash`（`aw-pi`）。最终合并候选复测时上游返回 `404 status code (no body)`（任务 `998dc942-b0c2-43e1-8497-27e4986c9ecc` 与 `468dc875-f775-41c8-816b-36981b1f66a1` 均以 `AWPI_LLM_ERROR` 失败）；此前同一 R70 代码基线（`bf33582b` / `0acc2418`）已完成真实模型作业，下面按实际时间与构建分别标明，不把上游失败记为通过。

## 2. L1–L8 结果矩阵

| 项 | 状态 | 实测结果与证据 |
|---|---|---|
| **L1 数采/保留** | **PASS（16/16）** | 隔离 home 上暂停采集边界 `samplesStored=COUNT(*)=32043`（本次运行计数单独 7855）；重复入库同时间戳样本两次仅插入 1 行；实际非空归档写出 gzip 文件并删除 1 行；dry-run 删行 0；14 项持久化/节点/绑定/频道/消息/记忆/审计/配方/运行窗/HITL/日志/设置检查通过（[l1-audit.json](data/l1-audit.json)）。E3 性能基准（2×50 万样本+帧，5 轮配对中位数，暂停采集后复测）窄窗走 `idx_daq_samples_ts`/`idx_daq_frames_ts` PASS，样本/帧归档范围查询分别快 95.2%/95.5% PASS，插入中位数分别 -60.3%/-32.4% PASS（预算内）；旧库首次建索引约 0.74–0.95 s 属实测值，仓库未登记数值启动预算，migration 项如实记为 `BLOCKED` 而非 PASS（[e3-benchmark.json](data/e3-benchmark.json)）。 |
| **L2 参数与下发** | **PASS（实测正例+负例回归）** | 真实 OpenPLC 配方 v4 开跑下发 14/14 独立回读证实（`ack verified 14 / failed 0`，[line-start-final2.json](data/line-start-final2.json)）；真实人工单点 direct 写入 `dw-b8cbb700 78→77` 独立回读证实并生成 `th-ef43a227` 档案，随后整批恢复 v4 14/14 证实（[l2-direct-final.json](data/l2-direct-final.json)）。定义-only update/revert 实机通过：版本 1→2→3，设备写尝试计数 372→372（+0），调控投影为 `closed/not_applicable/committed/complete`（[l2-definition.json](data/l2-definition.json)）。回读超时/回显/失败、运行门拒绝、`dcw_judge(rollback)` 未执行等负例由 `r70-tuning-history` / `r70-tuning-record` / `r21-close-loop` 与 quick-gate 单测覆盖；本轮未完成稳定/响应统计窗，相关档案 outcome 如实为 `unassessed`。 |
| **L3 Channel 协作** | **局部 PASS / 最终重试被上游 404 阻断** | 在 `bf33582b` 上前端/R70 兼容基线实机通过 28/28：Lead 派发两个子任务给不同 Worker 克隆、Catalog→Review 证据传递、三方交付物、完成时间线归因、无 HITL、没有 shell/文件系统工具执行（[generic-real-model-passing-predecessor.json](data/generic-real-model-passing-predecessor.json)）。最终合并候选 `4ba5961b` 重试在首个模型调用即收到上游 404，任务 FAILED、未产生子任务（[generic-final-attempt.json](data/generic-final-attempt.json)）；多 Agent 故障/隔离矩阵另由 `r70-isolation-fixes` 与全量 quick-gate 覆盖。 |
| **L4 RSI 两轮复用** | **PASS（真实模型，前序构建）/ 最终重试 404** | 真实 `qwen-flash` 在会话 `cs-fb932ad1`、任务 `f2d250f9-c3f1-4514-8034-e97da6f4de64` 调用 `tuning_history_query` 得到 `lookupId=tlookup-f00d0aee-afa`、记录 `th-90303098`，随后调用 `recipe_trial` 传 `history_lookup_id/history_record_ids`；人工批准卡 `ap-fae1401f` 后批次 `rr-6cce1178` 独立回读 1/1。档案 `th-f1d141e0` 的 `historyRefs=[{lookupId:tlookup-f00d0aee-afa,recordId:th-90303098}]` 非空，重启后仍存在（[l4-round1-record-detail.json](data/l4-round1-record-detail.json)、[l4-round1-task-result.json](data/l4-round1-task-result.json)、[restart-final.json](data/restart-final.json)）。合并候选上重试任务因上游 404 失败（[l4-task-result.json](data/l4-task-result.json)）。 |
| **L5 持久化/崩溃** | **PASS（四断点 + 重启）** | 独立故障夹具注入四断点：审批后未执行→`not_sent`、定义提交后未下发→`not_sent` 且定义保留、发送边界后结果未持久化→`unknown` 且 dispatch=null、评估追加幂等且重建投影哈希一致；全程设备写尝试增量 0（[l5-crash.json](data/l5-crash.json)）。旧库回填 dry-run 不改源、apply 幂等跳过已有记录（[backfill-dry-run-idempotent.json](data/backfill-dry-run-idempotent.json)、[backfill-apply-summary.json](data/backfill-apply-summary.json)）。真实服务杀进程重启：累计样本数从 TSDB 恢复、本次运行计数归零、活动线窗/档案/L4 任务/历史引用保留，重启后只读漂移巡检自动运行（[restart-final.json](data/restart-final.json)）。 |
| **L6 授权与内容** | **PASS（12/12 + 回归）** | 实机矩阵：管理员授权列表 200、缺参数/坏游标/非法环境 400、外部用户列表 403、详情/备注 404 隐藏、备注同 `clientRequestId` 幂等 200、不同内容 409、授权备注落库（[l6-matrix.json](data/l6-matrix.json)）。跨频道/会话任务与 mail 隔离、A2A 元数据净化、历史注入边界由 `r70-isolation-fixes`、`r70-tuning-history-api/tool` 回归覆盖。 |
| **L7 漂移与恢复** | **PASS（真实漂移+14/14 恢复+自动巡检）** | OpenPLC Runtime 重启后只读看门狗自动检出活动线 8 点/5 点漂移，首次人工恢复尝试被写保持窗/步限制拒绝（失败记录 `th-0c3da479`，证明不会伪装成功），修复后第二次人工确认恢复 `rr-f1124fc5` 14/14 独立回读证实，随后 `in_sync` 且 drift=0（[drift-before-recovery.json](data/drift-before-recovery.json)、[recovery-attempt2.json](data/recovery-attempt2.json)、[recovery-after-poll.json](data/recovery-after-poll.json)）。最终候选启动/重启时无需页面请求即自动完成首轮巡检（`restart-final.json`）。离线/陈旧回显/停线迟到读/换段护栏由 `r70-drift-watchdog` 3/3 回归。 |
| **L8 UI/模板/文档** | **PASS（Web 6/6 + Prefab 5/5；桌面见 §3）** | 真实浏览器 Chromium：`/dcw/ln-46b49cc0` 历史面板渲染、配方筛选、20 条档案、详情回读/状态展示；390px 无横向溢出；英文界面标题 Tuning history、Data Studio 显示 Custom API（[l8-ui.json](data/l8-ui.json)、[shots/](shots/)）。模板目录返回中英 2 项且 GET 不创建；显式创建草稿、发布不可变 revision 1、绑定固定 revision/contentHash 到新会话 runtime 全部通过（[l8-prefab.json](data/l8-prefab.json)）。`typecheck`、`lint`、`i18n:check`、`docs:check`、`readme:lint` 与 GitHub `quick-gate`/`build-smoke` 通过。 |

## 3. 发布与桌面更新

- 0.39.0 版本面与发布说明已同步到 README/README-zh、CHANGELOG、VitePress 站点与 CLI/插件/SDK 文档。
- 桌面安装版更新与最终实机复验记录将在发布产物上传后补记到本节（安装退出码、健康版本、页面操作与截图）。

## 4. 明确边界与未完成项

1. **上游模型 404**：最终合并候选复测时 USTC 网关返回 404，导致最终 SHA 上的真实模型 L3/L4 重试失败；通过的模型证据来自同一 R70 逻辑的前序构建，不冒充最终 SHA 重跑通过。
2. **Mimosa 安全扫描**：仍为 `scanner_enobufs` 未完成，不宣称安全通过。
3. **物理 HIL 与生产准入**：全部控制器证据为 OpenPLC 软件控制器 + PlantSim SIL，不是物理 PLC/HIL、实验室计量标定或生产安全准入。
4. **E3 启动预算**：仓库此前未登记数值启动/维护预算，旧库首次建索引 ~0.74–0.95 s 仅作实测记录；查询与插入收益已按同机同 journal 配对验证。
5. **统计评估**：实机 trial/apply 档案 outcome 为 `unassessed`；稳定/响应窗统计评估未在本轮实机完成，相关判别与负例由单测覆盖。

## 5. 复现命令与数据

- 实机脚本与临时产物位于 `D:/tmp/aw-r70-final/`；本目录 `data/` 与 `shots/` 保存脱敏/合成证据（无账号密钥、无外部系统凭据）。
- 关键校验：`npm run typecheck`、`npm run lint`、`npm run i18n:check`、`npm run docs:check`、`npm run readme:lint`、`npm run test:unit`、`node scripts/backfill-tuning-history.mjs --dry-run|--apply`、`/api/workshop/dcw/tuning-history` 系列 API。
