# R49 注塑产线参数闭环优化控制 — 架构修复与实机验收报告

日期：2026-12-16（本地 +08:00）
环境：隔离 `AW_HOME=D:/tmp/aw-r49-line-demo/home`；源码 Electron 桌面壳 + 重新构建的 `.output`；隔离 PLC 模拟器 `127.0.0.1:4037`（5 设备/五协议/25 信号）；真实模型 `aw-pi + ustc/qwen-flash`；不触碰用户真实 `~/.AgentWorkShop`。

## 1. 架构审查发现与修复（18 个文件）

1. **Session 配方冻结尾死**：`recipe_update`/`recipe_rollback` 后同会话后续操作命中旧快照不匹配。修复：更新后同步内存 Session scope 版本/内容 hash，并持久化 `session_binding_overrides` 覆盖行；现场验证 `recipe_update` 后覆盖行落库、回合继续可用。
2. **停线竞态**：Agent 写入在停线后仍可能下发。修复：写入工具层、配方批内（`requireActiveLine`）与 `DcwController.write` 咽喉层三重停线守卫；停线负例实测零审批卡拒绝。
3. **试验批次 run_id 查不到 DAQ 数据**：试验批次 `rr-*` 样本实际打标在活动产线批次。修复：`resolveRunSampleScope` 解析嵌套试验/历史批次时间窗 + 线/产品/配方标签取数；`daq_query` 与 `runData` 共用；实测完整试验 run_id 返回样本 3 点/均值 32.28g。
4. **试验批次快照不完整 / lastGood 指错批次**：trial 只写覆盖参数却把 partial snapshot 落账；judge keep 升错活动主线。修复：冻结合并后的完整 11 参数快照；`OptimizationRecord.recipeRunId` 关联 trial 批次，judge keep 精确 markGood 到试验批次；实测 `lastGoodRunId=rr-8b64f2e8` 且快照 11 参数。
5. **预检与执行层不同源**：预检未含单步上限/试验节拍，可能建出必拒审批卡。修复：挂卡前预检镜像 `assertStepLimit` 与 `trialCadenceError`；实测 +9bar 超步长、<60s 节拍均挂卡前拒绝且待审卡 0。
6. **lineQuery 多通道截断**：共享 limit 截断最新桶。修复：改用 `queryTaggedLatest` 逐节点取窗口末尾。
7. **可辨识性 pending 门失效**：探索写入未带 target/settle 永远 unassessed。修复：`DcwWriteMeta` 增加 targetNodeId/settleMs 贯通到干预台账，verdict=pending 收口门生效。
8. **recipe 判定不回填学习闭环**：`dcw_judge` 只改优化记录。修复：`OptimizationRecord.interventionId` 关联台账；judge 对未判行回填 identifiable/no_resolvable/underpowered，触发经验反射/建议归因/本体证据；已有引擎判读不被覆盖。实测 5 条 `system:ledger` experience 记忆落库 + 分析报告 ar-92e1cb9c + 共享记忆/知识手册。
9. **自动回退策略对 recipe v2 绑定失效**：`resolvePolicy` 只认 dcw 绑定。修复：按 recipe / line-recipe 绑定解析 approve_rollback/auto_rollback；实测记录 `policy=approve_rollback`。
10. **行级 manual HITL 绕过**：纯 dcw 绑定+line manual 未钳位。修复：`lineManual` 独立于 recipe 绑定计算并纳入 needsApproval。
11. **本体守卫仅 optimizer 路径**：recipe trial/propose/apply 与控制器配方下发未过本体守卫。修复：工具预检 + `writeRecipeParams` 控制器层兜底（含 AML 未就绪测试兼容）。
12. **落盘与关联补齐**：写咽喉返回 interventionId 挂回优化记录；配方/回退批次 `requireActiveLine`；测试夹具适配停线守卫。

## 2. 质量门禁

- `pnpm typecheck`：✅ 通过
- `pnpm lint`（含 RSI 红线）：✅ 通过
- `pnpm docs:check`：107 通过 / 0 失败；i18n parity ✅；cssvars ✅；readme lint ✅
- `pnpm test:unit`：3356 tests，3347 pass，0 fail，9 skipped
- `pnpm build`：✅ 完成（`.output` 45.4 MB）

## 3. 实机闭环作业（真实桌面操控 + 真实模型）

真人/桌面操作：CUA 登录 → 进入 Workspace → 进入控制台 → 输入并发送作业指令 → 在 HITL 卡片批准 6 次、驳回并附指导 1 次 → 查看最终会话。截图见 `07/09/10/11/14/15/16/17-*.png`。

真实 Agent 流程：`aw-pi + ustc/qwen-flash` 自主使用 `my_industrial_nodes / line_context / daq_query / recipe_trial / dcw_journal / dcw_judge / recipe_update / analysis_save / save_memory`，完成 5 步单变量闭环后收口根任务 COMPLETED。

| 阶段 | 保压设定(bar) | 审批/批次 | 稳态克重(g) | 缩痕(%) | 飞边(%) | 熔温(℃) |
|---|---:|---|---:|---:|---:|---:|
| 基线 01:29~01:39 | 45.0 | 主线 rr-5f611c02 | 31.253 | 2.139 | 0.02 | 246.7 |
| 试验 1 | 46.8 | ap-631f4f7e / rr-ae096375 | 31.36 | 2.03 | 0.01 | ~246.7 |
| 试验 2 | 51.3 | ap-5b0bcb29 / rr-d9f85412 | 31.58 | 1.86 | 0.01 | ~246.7 |
| 试验 3 | 55.8 | ap-246b56f4 / rr-5fd6a4da | 31.81 | ~1.65 | 0.01 | ~246.7 |
| 试验 4 | 60.3 | ap-3ae35e18 / rr-f8b2471c | 32.05 | 1.43 | 0.01 | ~246.7 |
| 试验 5 | 64.8 | ap-12a561e7 / rr-8b64f2e8 | **32.27** | **1.24** | **0.011** | **246.7** |
| 固化 | 64.8 | ap-126c1420 → 配方 v2 | — | — | — | — |

- 每次试验：pending 卡片 → CUA 界面人工批准 → OPC UA 下发并独立回读证实 1/1 → 130~150s 工艺窗 → DAQ 复测 → `dcw_judge keep`。
- 人工驳回 1 次：`ap-27401639`（+1.8bar 步幅过小）附指导要求按 4.5bar 重提，Agent 按指导修订 `46.8→51.3` 并获批。
- 单步上限发现：初始工艺参数映射 `stepLimit=1.8bar` 比节点 4.5bar 更紧，首步被预检挂卡前拒绝；演示配置按量程/20 对齐为 4.5bar 后按最大步幅推进，治理层仍生效。
- 系统兜底 sweep 在未达标多步逼近中多次将记录判为 rollback（越监控窗起点状态）；策略为 `approve_rollback` 未自动写设备，Agent 以趋势证据 `dcw_judge keep` 复核并继续，属于观察项（后续可优化监控窗触发条件）。

## 4. 独立验收断言

`verify-r49.mjs` 输出 `final-verification.json`：**28/28 通过**，含：
- 模拟器 5 设备五协议运行；平台 11 DCW + 14 DAQ；活动批次与持续打标；控制器运行。
- 12 路标量 DAQ 在线新鲜（<20s）；平台 60s 采集均值 vs 模拟器暴露真值流同期均值：克重差 -0.0026g、缩痕 -0.0026%、飞边 +0.0009%、熔温 -0.086℃。
- OPC UA 保压设定平台回读=模拟器值 64.8bar。
- 最终稳态窗口：克重 32.276g（窗口 32.15~32.85）、缩痕 ~1.3%、飞边 ~0.01%、熔温 246.6℃。
- 配方 v2、`lastGoodRunId=rr-8b64f2e8`（完整 11 参数快照）、每 trial 只写 1 参数且 ACK verified。
- 5 条 Agent 干预台账 `readback-verified` + `recipe_run_id` 对齐 + 判定 `identifiable_effect`；5 条优化记录关联 recipeRunId/interventionId/approve_rollback/keep。
- 7 张审批历史（6 approved + 1 denied 附指导），当前待审批 0。
- 学习闭环：5 条 `system:ledger` 经验记忆、分析报告 `ar-92e1cb9c`、共享记忆与频道知识手册。
- 负例证据：超单步 0 卡拒绝、下发节拍 13s 0 卡拒绝、停线 0 卡拒绝。
- 停线/重启恢复：`POST /lines/:id/stop` 后 Agent 下发被运行门拒绝；`POST /lines/:id/start` 以 v2 配方重新开跑，11/11 参数 readback-verified，保压 64.8bar 持久生效（`post-restart-state.json`）。

## 5. 证据文件

- `final-verification.json`、`acceptance-manifest.json`
- `negative-overstep-preflight.json`、`negative-trial-cadence.json`、`negative-stopped-line.json`
- `post-restart-state.json`
- `snapshots/001...020/`（全过程 API/DB 状态快照）
- `07/09/10/11-*-hitl-card.png`、`13/14-*summary/chat*.png`、`15-line-dcw-page.png`、`16-daq-page.png`

## 6. 边界声明

- 产线为五协议 PLC 模拟器（非物理 HIL）；真实协议链路（Modbus TCP/RTU、OPC UA、MQTT、HTTP）与物理模型运行在隔离本机实例。
- 桌面端为源码 Electron 壳 + 重新构建的 `.output`（非 0.31.0 旧安装包）；未做桌面安装包重打包。
- Mimosa 安全扫描本轮未完成，不宣称安全扫描通过。
- 修复代码位于 `D:/tmp/aw-portable-0303` 工作树（基于 main 0.31.0 + 本轮 18 个文件修改，未提交/未推送）；证据目录 `evidence/2026-12-16-r49-closedloop-live/` 未提交。
