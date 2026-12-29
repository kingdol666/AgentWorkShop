# R72 真实场景集成作业：桌面端 + OpenPLC 参数下发、闭环优化、调控历史与 Agent 学习（2026-12-29）

> 范围：在本机安装版 AgentWorkShop 桌面端 0.39.0（隔离 home `D:/tmp/aw-r72/home2`，后端同源 `main` @ `bfcf4e6d` + R72 分支）上，以 **真实 OpenPLC Runtime v4.4.1**（Modbus TCP `:502` / OPC UA `:4840`）+ **PlantSim SIL**（host `:5080`）为控制器与过程，使用真实 `ustc/qwen-flash` 模型完成「PLC 连接 → 节点/配方 → 开跑/参数下发/独立回读 → 闭环优化 → 调控历史记录与按需检索 → Agent 跨会话学习经验 → 固化最佳参数并整批下发」。**本报告为软件控制器在环 / SIL 证据，不是物理 HIL、实验室标定或生产准入；Mimosa 安全扫描未在本轮执行。**

## 1. 环境与运行形态

| 项 | 值 |
|---|---|
| 控制器 | OpenPLC Runtime v4.4.1（native Windows），IEC 61131-3 `BopetLinePLC`，50 ms 扫描；Modbus TCP `127.0.0.1:502`、OPC UA `opc.tcp://127.0.0.1:4840/openplc/opcua` |
| 过程模型 | PlantSim SIL（`D:/codes/ABO/openplc-bopet-case`，host `:5080`，时间模式 `accelerated`），0–100% 电晕 / 横拉 Z3 定型温度 / 收卷张力等真实寄存器读写 |
| 桌面端 | 安装版 AgentWorkShop **0.39.0**（`%LOCALAPPDATA%\Programs\agentworkshop`），`--remote-debugging-port=9350`；隔离 home `D:/tmp/aw-r72/home2`；sidecar `origin=http://127.0.0.1:59660`，`ready/online` |
| 代码基线 | `main` @ `bfcf4e6d`（v0.39.0，PR #457 后）；工作分支 `feat/r72-real-scenario-acceptance`（仅证据/发布文件） |
| 真实模型 | `ustc / qwen-flash`（`aw-pi` harness，`effort=low`，`thinkingLevel=low`）；真实模型回合，非 mock |
| 产线/产品 | 产线 `ln-46b49cc0`「OpenPLC·BOPET-1 双向拉伸薄膜产线」；产品 `pd-77d5c6b6`「OpenPLC·BOPET P25 25µm 基准膜」 |
| 频道 | `d457b911-4176-4f21-b9e4-4841ef1d0a88`「R72 真实场景闭环优化」（`production_line_integrated`，绑定产线/产品；工具策略 `all`，172 工具可用，worker 126 有效含 `tuning_history_query`） |
| 团队 | Lead「R72 生产主管」+ 工艺调优员 + 质量复核员（均为 `aw-pi` + `ustc/qwen-flash`）；每个会话独立克隆并逐克隆重绑（recipe `rc-99a7b3e4`、dcw `dw-d549f7b0` / `dw-02f6c69d` / `dw-b23306d9`、daq `dn-98f68bd2` / `dn-3086212e`） |
| HITL 绑定 | `recipe` / `dcw` 首绑强制 `manual`：每次 trial/update/apply 均生成人工审批卡，经桌面端 Computer Use 由 admin 批准/拒绝 |

## 2. PLC 连接与节点创建（真实寄存器）

- **连接验证**：OpenPLC Modbus `:502`、OPC UA `:4840` 在线；PlantSim host `:5080` 连接 Modbus/OPC UA 正常（`lastError=null`），PLC 状态进入 `state=3 运行`（先经 SCADA HMI `start` 命令由 `0 停机 → 2 升温 → 3 运行`）。
- **新建 DAQ 节点**：`dn-98f68bd2`「R72·电晕功率监测」，`modbus-tcp`，holding register `40089`（`%MW24`，`scale=0.1`），line `ln-46b49cc0`；创建后持续采样，实测 `value=80 %`、`state=ok`、`quality=good`。
- **新建 DCW 节点**：`dw-02f6c69d`「R72·电晕功率设定」，`modbus-tcp` 同寄存器 `40089`，`eng 0–100 ↔ raw 0–1000`、`stepLimit=5`、`writeLockSeconds=60`；读回 `readValue=80 %` 与 PLC 寄存器 raw `800` 一致。
- **既有响应指标节点**：`dn-3086212e`「OpenPLC·雾度」（HR `40167`，`%`，2 位小数），用于闭环效果复测与统计判读。
- 证据：[data/setup-nodes-recipe.json](data/setup-nodes-recipe.json)、[data/daq-nodes.json](data/daq-nodes.json)、[data/line-state.json](data/line-state.json)。

## 3. 配方与产线开跑（参数整批下发 + 3/3 独立回读）

- **配方**：`rc-99a7b3e4`「R72 闭环优化基线配方」v1，归属产品 `pd-77d5c6b6` / 产线 `ln-46b49cc0`，参数：
  - `dw-d549f7b0` 横拉 Z3 温度设定 = **216 °C**（窗口 140–220，stepLimit 2）
  - `dw-02f6c69d` 电晕功率设定 = **80 %**（窗口 0–100，stepLimit 5）
  - `dw-b23306d9` 收卷张力设定 = **100 N**（窗口 50–250，stepLimit 5）
- **冷启动负例（fail-closed）**：PLC 停机状态下首次 `line_start` 未满足 live gate（`state=3`），3 参数全部被拒并自动收窗，档案 `th-35e128f7`（apply/failed，verified 0/3）；随后经 SCADA HMI 启动 PLC 到 `state=3`。
- **开跑成功**：`POST /dcw/lines/ln-46b49cc0/start`，批次 **`rr-c69d4e33`**，3/3 参数写入并独立回读一致：
  - `dw-d549f7b0`：216 → raw 2160，回读 216；
  - `dw-02f6c69d`：80 → raw 800，回读 80；
  - `dw-b23306d9`：100 → raw 1000，回读 100。
  - 档案：`th-8c26d550`（apply，verified 3/3，complete）。
- 证据：[data/line-start-r72.json](data/line-start-r72.json)、[data/recipe-versions.json](data/recipe-versions.json)、[data/tuning-history-details.json](data/tuning-history-details.json)。

## 4. 闭环优化：第 1 轮（冷启动查史 → 小步试验 → 人工审批 → 独立回读 → 统计判定）

- 会话 `cs-5eddba7d-987b-492a-98fd-6bde7eaaaa52`（克隆 `5df904c6-3dae-44a1-ab68-ae5581e5a59e`），任务 **`23dfdd95-9384-4e55-8028-59c497cbbe2e`** → **COMPLETED 100**。
- 真实工具序列：`tuning_history_query`（`lookupId=tlookup-8168d9b8-f03`，`status=empty`，如实上报冷启动）→ `line_context` → `daq_query`（雾度/电晕）→ `recipe_trial`（Z3 **216→218 °C**，+2 °C 步限内；`expected={direction:decrease, metric:haze, mde:0.02}`）→ 人工审批 → `daq_wait_stable`（60 s×2 窗，Δ=0.000%）→ `daq_query` → `dcw_judge` → `save_memory` → `complete_task`。
- **审批与下发**：审批卡 **`ap-ac8dbfab`** 经桌面端 Computer Use 人工批准并填写中文意见；整批下发 1/1 独立回读证实（`218 → raw 2180，回读 218`），批次 **`rr-d2bdb690`**；优化记录 `opt-6598602c`。
- **档案**：**`th-615993da`**（trial，judged，completeness=complete，outcome=`inconclusive`，taskId/sessionId/channelId 完整归属）；变更 216→218；`dispatch.verified=1/1`；`judgments` keep 1 条；`assessments` 1 条（前窗均值 **1.17947** → 后窗均值 **1.16056**，effect **−0.018918**，CI **[−0.020526, −0.016784]**，MDE **0.002887**，统计 verdict `underpowered`）。
- **记忆**：`save_memory`（scope=shared）写入 `r72-round1 冷启动 Z3 试验结论` 等语义记忆，channel scope 可跨会话检索。
- 证据：[data/task-taskA.json](data/task-taskA.json)、[data/tuning-history-details.json](data/tuning-history-details.json)、[data/memories.json](data/memories.json)、[data/lookups.json](data/lookups.json)。

## 5. 闭环优化：第 2 轮（查史 + 记忆学习 → 带真实 historyRefs 的试验 → 诚实 no-effect 判定）

- 会话 `cs-ef5272c3-fefd-465b-910b-60f488600e95`（克隆 `e2378a6b-a15b-420d-a058-673616edcaa6`），任务 **`0f5255da-858d-4b20-a1f8-a045993c7e30`** → **COMPLETED 100**。
- **学习证据**：
  - `tuning_history_query` → `lookupId=tlookup-e6bc92ed-16f`，`status=ok`，命中第 1 轮记录 **`th-615993da`**；
  - `search_memory` 命中共享记忆 `r72-round1 冷启动 Z3 试验结论`；Agent 在回复与交付物中总结「方向有效可同向推进，但统计功效不足，本轮 +1 °C 小步并以雾度实降为固化前提」。
- **治理节拍正例**：首次 `recipe_trial` 因「距上次试验 282 s < 300 s」被节拍频控拒绝，Agent 等待约 20 s 后重试成功。
- **试验与独立回读**：`recipe_trial` Z3 **218→219 °C**，`history_lookup_id=tlookup-e6bc92ed-16f`、`history_record_ids=[th-615993da]`；审批卡 **`ap-d5709a91`** 经桌面端 CUA 批准；整批下发 1/1 独立回读证实（`219 → raw 2190，回读 219`），批次 **`rr-d48a649e`**；优化记录 `opt-8055ca34`。
- **档案**：**`th-28b7996b`**（trial，judged，completeness=complete，outcome=`unassessed`）；**`historyRefs=[{lookupId: tlookup-e6bc92ed-16f, recordId: th-615993da}]`**（非空，真实回执引用）；`daq_wait_stable` 60 s×2 后雾度稳定 **1.16%**（Δ 0.000%，前窗均值 1.163% → 后窗 1.16%，无下降）；`dcw_judge` verdict=**uncertain**（无可分辨效应）。
- **诚实收口**：按裁决规则不执行 `recipe_update`，配方仍为 v1=216 °C 定义；`save_memory` 写入 `r72-round2 Z3 218→219 试验结论与固化决策`；`complete_task` 建议人工裁决在已验证的 218 °C 固化 v2。
- 证据：[data/task-taskB.json](data/task-taskB.json)、[data/tuning-history-details.json](data/tuning-history-details.json)、[data/memories.json](data/memories.json)。

## 6. 闭环收口：第 3 轮（人工裁决固化最佳参数 → recipe_update v2 → 整批 apply 3/3 → 独立回读）

- **固化定义**：工艺调优员克隆（session·7，`91034efc-...`）经 `tuning_history_query`（`lookupId=tlookup-a91e1f3f-c79`，命中 `th-28b7996b` + `th-615993da`）后调用 `recipe_update`（Z3=**218 °C**，引用两条历史记录）；审批卡 **`ap-5f829d50`** 经桌面端 CUA 批准。
  - 配方 **`rc-99a7b3e4` 升版 v1 → v2**（12:49:29，actorName=R72 真实场景闭环优化/R72 工艺调优员·session·7，版本描述引用 lookupId 与两条记录）；
  - 档案 **`th-697b4a3d`**（update，closed/completeness=complete，definition committed，v1→v2）；`historyRefs=[{tlookup-a91e1f3f-c79, th-615993da}, {tlookup-a91e1f3f-c79, th-28b7996b}]`。
- **授权面收窄（正例）**：首次 `recipe_apply` 因配方 3 参数中 `dw-b23306d9` 不在 worker 的 `dcw` 绑定面被拒（「只对已绑定节点下发」），Agent 向 Lead 报告阻塞；补绑 `dw-b23306d9`（dcw）后重试成功。
- **整批下发**：`recipe_apply`（`lookupId=tlookup-66cbb63a-47e`，命中 `th-697b4a3d` / `th-28b7996b` / `th-615993da`），审批卡 **`ap-155c0ddc`** 经桌面端 CUA 批准；批次 **`rr-1f48a0c7`**，**3/3 独立回读证实**：
  - `dw-d549f7b0` 218 → raw 2180，回读 218；
  - `dw-02f6c69d` 80 → raw 800，回读 80；
  - `dw-b23306d9` 100 → raw 1000，回读 100。
  - 档案 **`th-fa387541`**（apply，judged，outcome=`no_resolvable_effect`，completeness=complete，dispatchRecipeVersion=2，runIds `rr-1f48a0c7`，approvalIds `ap-155c0ddc`）；`historyRefs` 3 条（lookup `tlookup-66cbb63a-47e` + 3 个真实档案 ID）；随后写后复测雾度 1.16% 保持稳定并判 keep（与配方定义一致，无质量劣化）。
- **并发防重**：另一并发会话的下发审批卡 `ap-567f6622`（session·8）在人工确认 v2 已由 `ap-155c0ddc` 完成 3/3 下发后被**拒绝**（`approval.reject`），避免重复写设备。
- **最终状态**：配方 v2 参数 `Z3=218 °C / 电晕 80 % / 收卷张力 100 N`；PLC 回读 `Z3=218 °C`；PlantSim 雾度 `1.16 %`、电晕 `960 W`、运行状态 `state=3`。
- 证据：[data/recipe-versions.json](data/recipe-versions.json)、[data/tuning-history-details.json](data/tuning-history-details.json)、[data/hitl-requests.json](data/hitl-requests.json)、[data/audit-log.json](data/audit-log.json)。

## 7. 调控历史记录与按需检索（执行中与事后）

- R72 配方历史查询（API/工具同一数据源）执行中与事后均可检索到 7 条档案：`th-fa387541`(apply, judged, no_resolvable_effect) · `th-697b4a3d`(update, closed) · `th-28b7996b`(trial, judged/uncertain, historyRefs 1) · `th-615993da`(trial, judged/keep, assessed/underpowered) · `th-8c26d550`(apply 3/3) · `th-b174c4b0`(apply 3/3) · `th-35e128f7`(apply failed 0/3)。
- 查询回执 `tuning_history_lookups` 全部留痕：`tlookup-8168d9b8-f03`(empty，task 23dfdd95) → `tlookup-e6bc92ed-16f`(ok:[th-615993da]，task 0f5255da) → `tlookup-a91e1f3f-c79`(ok:[th-28b7996b,th-615993da]，task 41241aa5) → `tlookup-66cbb63a-47e`(ok:[th-697b4a3d,th-28b7996b,th-615993da]) → `tlookup-3e70bfa6-c9e`(ok:[同三记录]，task a832f451)。
- 引用关系 `tuning_record_refs`：trial/update/apply 的 historyRefs 均落库并在档案详情可读；`th-28b7996b`、`th-697b4a3d`、`th-fa387541` 的非空引用可回溯到真实 lookup 与记录。
- **Agent 学习经验落库（semantic，channel scope）**：`r72-round1 冷启动 Z3 试验结论`、`r72-round1 结果：Z3 216→218°C 试验 keep（雾度 1.185→1.160%）`、`r72-round2 Z3 218→219 试验结论与固化决策`、`r72-round3 Z3=218 固化 v2 并整批下发收口结论`、`R72 防重复试验：提案前先查 ops_log/recipe_log 写入台账`、`r72-round1 教训：DAQ 离线时 trial 判读只能 uncertain`、`R72 配方下发权限链：无节点绑定则 A/B 双阻塞`。
- 审计动作计数（12:00 后）：`dcw.write.agent` 5、`recipe.dispatch.ack` 3、`optimization.judge` 3、`approval.approve` 4、`approval.reject` 1、`recipe.update.agent` 1、`recipe.apply` 1、`recipe.trial` 2、`optimization.open` 3、`dcw.write.rejected` 6（含授权/闸门拒绝）、`dcw.write.manual` 6（开跑/停线）。
- 证据：[data/lookups.json](data/lookups.json)、[data/tuning-record-refs.json](data/tuning-record-refs.json)、[data/memories.json](data/memories.json)、[data/audit-log.json](data/audit-log.json)、[data/tuning-history-list.json](data/tuning-history-list.json)。

## 8. 桌面端实机与 Computer Use 作业

- 启动安装版 0.39.0 桌面端（隔离 home，CDP `9350`），通过 **Computer Use** 在登录表单输入账号/密码并进入工作台；在仪表盘「待我审批」中定位并打开 HITL 卡片，逐项核对卡面参数与假设，填写中文审批意见并点击「批准」：
  - 第 1 轮试验 `ap-ac8dbfab`：Z3 216→218 °C（审批卡见 [shots/cua-hitl-detail.png](shots/cua-hitl-detail.png)，批准后见 [shots/cua-hitl-approved.png](shots/cua-hitl-approved.png)）；
  - 第 2 轮试验 `ap-d5709a91`：Z3 218→219 °C（[shots/cua-hitl-approved-round2.png](shots/cua-hitl-approved-round2.png)）；
  - 第 3 轮定义更新 `ap-5f829d50`：v1→v2 保存 Z3=218（[shots/cua-hitl-approved-update.png](shots/cua-hitl-approved-update.png)）；
  - 第 3 轮整批下发 `ap-155c0ddc`：v2 三参数 219→218 等（[shots/cua-hitl-approved-apply.png](shots/cua-hitl-approved-apply.png)）。
- 桌面 UI 走查（CDP 截图 1440×1000）：仪表盘、产线运营（含 R72 配方）、**调控历史面板（选择 R72 配方后显示 7 条档案**，含 `th-fa387541` 3/3、`th-697b4a3d`、`th-28b7996b`、`th-615993da` 等）、数采中心（R72 电晕节点）、第 1 轮/第 2 轮会话工作台（右侧交付物摘要含 lookupId/历史引用/审批卡/回读/雾度/判定/记忆）；断言 6/6 PASS（[data/ui-verify.json](data/ui-verify.json)）。
- 截图：
  - [shots/desktop-01-dashboard.png](shots/desktop-01-dashboard.png)
  - [shots/desktop-02-line-console.png](shots/desktop-02-line-console.png)
  - [shots/desktop-03-tuning-history.png](shots/desktop-03-tuning-history.png)
  - [shots/desktop-04-daq-nodes.png](shots/desktop-04-daq-nodes.png)
  - [shots/desktop-05-round1-session.png](shots/desktop-05-round1-session.png)
  - [shots/desktop-06-round2-session.png](shots/desktop-06-round2-session.png)
  - [shots/cua-login.png](shots/cua-login.png)、[shots/cua-hitl-panel.png](shots/cua-hitl-panel.png)、[shots/cua-hitl-detail.png](shots/cua-hitl-detail.png)、[shots/cua-hitl-approved*.png](shots/)
- HTML 可视化汇总：[REPORT.html](REPORT.html)（截图画廊 + 指标卡 + 时间线 + 数据表）。

## 9. 问题、治理正例与边界（诚实记录）

| # | 类别 | 事实 | 处置/归因 |
|---|---|---|---|
| O-1 | 环境/前置 | OpenPLC 冷启动为 `state=0 停机`；BOPET 产线当前未配置名称含「运行命令」的 DCW 控制节点，`line_start` 的运行字写入路径无法解析到节点，首次 trial 全部被 live gate 拒绝（档案 `th-35e128f7` 0/3 失败并自动收窗） | 经 SCADA HMI `start` 命令（`cmd_run=1`）将 PLC 从 0→2 升温→3 运行后，`line_start` 3/3 成功。属环境前置/部署配置边界；治理侧 fail-closed 正确，未自动旁路 |
| O-2 | 治理正例 | 第 2 轮首次 `recipe_trial` 触发 300 s 试验节拍频控（282 s < 300 s）被拒 | Agent 等待后重试成功；证明节拍门有效 |
| O-3 | 治理正例 | 第 3 轮 `recipe_apply` 因 `dw-b23306d9` 不在 worker 的 `dcw` 绑定面被拒（仅允许已绑定节点） | 补绑 `dw-b23306d9` 后重试；证明授权面收窄与 Agent-Lead 协作升级有效 |
| O-4 | 并发治理 | 并发会话产生重复下发审批卡 `ap-567f6622` | 人工核对已有 3/3 下发后拒绝该卡（`approval.reject`），避免重复写设备 |
| O-5 | 统计诚实 | 第 1 轮 keep 但统计 verdict=`underpowered`（effect −0.0189，CI 不含 0），档案 outcome=`inconclusive`；第 2 轮雾度平台期 1.16% → 1.16%，判 uncertain，未强迫 recipe_update | 平台分开处置/效果、不伪造改善；最终人工裁决固化已验证 218 °C |
| O-6 | 稳健性边界 | 桌面端在 HITL 待批期间被重启时，启动「幻影清账」将 DB 残留待批 `ap-bf642898` 置 `failed`（fail-closed，未自动批准），对应任务滞留 WORKING 且 root queue 被占用；人工取消旧任务并重新提交后恢复 | 未修复；建议后续为平台工具审批单补充 taskId/sessionId 并让启动清账联动收口/重投任务。本轮所有有效试验均在稳定运行窗口完成 |
| O-7 | 轻微观察 | 新建 DAQ 节点创建初期曾短暂呈现 `state=offline` 而 `quality=good/value=80`（R71 已记 P-1 类似现象），随后恢复 `ok/good` | 记录观察；本轮未定位到稳定复现路径 |
| O-8 | 环境 | 桌面端首次长时间运行期间进程曾退出一次（无明确 crash 证据）；重启后重登并稳定完成全部审批与作业；另 OpenPLC/host 后台进程在 12:29 前后曾退出一次，已重启并全程保持连接 | 记为环境观察/编排影响；非平台可复现缺陷 |

**结论边界**：本轮完成「真实 OpenPLC 寄存器节点创建 → 配方与开跑 3/3 下发 → 两轮真实模型闭环试验（含非空 historyRefs、统计判定、历史/记忆学习）→ 人工裁决固化 v2 并整批 3/3 独立回读」全链，且执行中/事后均可通过 `tuning_history_query`、调控历史面板与档案详情获取过程记录；但全程为 OpenPLC 软件控制器 + PlantSim SIL，不是物理 HIL/标定/生产安全准入。

## 10. 门禁与发布

- 全量门禁（待发布前执行并回填）：`unit`、`typecheck`、`lint`、`i18n:check`、`docs:check`、`readme:lint`、`build`、`boot-smoke`。
- 版本 0.39.1 发布与桌面端升级验证见 `data/release-verification.json` 与本报告后续更新（npm / GitHub Release / SHA256SUMS / 安装器静默升级 / 0.39.1 桌面实机复核）。

## 11. 复现与产物索引

- 数据：[data/](data/)（环境、节点、配方、开跑、任务、档案、lookup、记忆、审计、HITL、UI 校验 JSON）
- 截图：[shots/](shots/)（CUA 登录/审批/批准 8 张 + 桌面页面 6 张）
- 现场脚本/临时产物：`D:/tmp/aw-r72/`（隔离 home `home2`、setup/submit/watch/export/ui-capture 脚本）
- 外部环境：OpenPLC Runtime v4.4.1（`%LOCALAPPDATA%\OpenPLC Runtime`）+ BOPET PlantSim host（`D:/codes/ABO/openplc-bopet-case`）
