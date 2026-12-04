# v0.26.10 第二轮全功能端到端验收（2026-12-05）

版本：`0.26.10` / main `104cdb40`
环境：Windows 10.0.26200 x64；Node 24.19；BOPET-1 孪生 4760（20×）；隔离实例 `:4096`；本机桌面 `:59636`（0.26.10）

## 结论

产线闭环调控、非产线团队协作、AgentRuntime 元数据热改、记忆/经验 RSI 均真实跑通并留下数值证据。版本 0.26.10 已发 GitHub Release；**npm 0.26.10 仍未发布**（账号凭据 401/404，非打包问题）。本轮同时暴露 4 个非阻塞产品缺口：长任务子任务 `history_json` 为空、`recipe_apply` 整批下发的非目标参数副作用、根任务预算过期后 `complete_task` 被短时拒绝且 `deadline_at` 未回写、`kb_agent` 内部 MCP 工具被权限墙拦截。

## 版本与发布

- 本地 `package.json` = `0.26.10`，`main@104cdb40`；tag `v0.26.10`（annotated `d93ffbc8` → commit `9b3f3dce`）。
- GitHub Release `v0.26.10`：已发布、非草稿、非预发布。
- npm registry：`latest` 仍为 **0.26.9**；`npm view agentworkshop version` = `0.26.9`。
- `npm publish /d/tmp/aw-rel-02610/agentworkshop-0.26.10.tgz`（47,490,577 B，6913 files）重试结果：
  - `PUT https://registry.npmjs.org/agentworkshop` → **E404**（not found / no permission）
  - `npm whoami` → **E401**
  - 环境 `NPM_TOKEN` 长度 40 但已失效；`~/.npmrc` 仅 `//registry.npmjs.org/:_authToken=${NPM_TOKEN}`。需要 `kingdol` 的有效 publish token（或交互式 `npm login` + OTP），不能绕过 2FA/权限。
- 本机桌面 0.26.10：`http://127.0.0.1:59636/api/health` 返回 `version=0.26.10`，窗口正常。

## 环境与产线协议

- 4096 实例 `0.26.10`，home `D:/tmp/aw-v269-full/home-final`，BOPET 孪生 4760 以 20× 时间尺度运行；产线 `ln-8c2b98fc` 活动批次 `rr-ae50ed47`。
- 接入文档：`BOPET-1 线对外接口文档包 v1.0.0`；孪生线 `simulated=true`、五协议。
- DAQ 节点 **196/196 online**，按驱动分布：

| 协议 | 节点数 |
|---|---:|
| OPC UA | 75 |
| Modbus TCP | 72 |
| Modbus RTU | 24 |
| MQTT | 14 |
| HTTP | 11 |

- DCW 写控节点 **46**；DAQ produced 144,961 / consumed 298,686 / **dropped 0** / samples 143,341 / frames 1,618；MQTT、Timescale、对象存储均 online，`degraded=false`；产线已打标样本 194,903。

## 产线案例：BOPET 闭环调控 + 团队协同

任务 `782a7e75-ae9f-49e9-9cfd-c15e148e5cb1`（goal，预算 20 min），最终 **COMPLETED**（01:24:13），交付物 1,202 B，根任务 history 64,433 B / 200 条。

团队与子任务：

| 子任务 | 执行 | 状态 | 证据 |
|---|---|---|---|
| `6773591d` 基线读数 | 数据分析师 `a436f7c8` | COMPLETED | history 141,787 B / 167 条 |
| `cb11ea44` HS2 234 下发→观测→233 复位 | 工艺工程师 `4c3f7537` | COMPLETED | artifact 4,361 B（完整执行报告） |
| `52e2cf02` 234 五分钟独立复测 | 数据分析师 | COMPLETED | artifact 1,923 B |
| `e5467289` 233 复位五分钟独立复测 | 数据分析师 | COMPLETED | artifact 2,263 B |

信息通信：lead→数据分析师、lead→工艺工程师、数据分析师→工艺工程师、工艺工程师→lead、数据分析师→知识调优工程师均有真实消息；不是单 Agent 自答。

HITL（5 张卡全部由人类批准）：

| 审批 | 动作 | 时间 |
|---|---|---|
| `ap-ccdc6048` | `recipe_update` v2→v3：HS2 233→234 | 01:00:23 创建，01:00:24 批准 |
| `ap-1027fef5` | `recipe_apply` v3 整批下发（批次 `rr-b90b7`） | 01:00:33 创建，01:00:34 批准 |
| `ap-c075f45a` | `recipe_update` v3→v4：HS2 234→233 | 01:04:03 创建，01:12:10 批准 |
| `ap-48ec6a46` | `recipe_apply` v4 复位（批次 `rr-2182a`） | 01:12:15 创建，01:12:16 批准 |
| `ap-d35e5114` | `recipe_trial` LCS08 补偿（批次 `rr-59917`） | 01:20:32 创建，01:20:35 批准 |

调控数值（真实设备回读 + DAQ）：

| 指标 | 基线 00:52–00:57 | 234 窗口 01:01–01:05 | 复位 01:12–01:17 |
|---|---:|---:|---:|
| HS2 设定（配方/PLC 回读） | 233 / 233 °C | 234 / 234 °C | 233 / 233 °C |
| HS2 上部实测均值 | 233.612 °C | **234.682 °C（+1.07）** | **233.554 °C**（剔首桶 233.517） |
| 平均膜厚 | 25.001 µm | 25.000 µm | 25.001 µm |
| 膜厚范围 | 24.9825–25.010 | 24.9969–25.0247 | 24.9973–25.003 |

- 下发后 13 s 内采样到 HS2 实际上升（`:4096` sampler：v3 窗口 234.57–234.86 °C），复位后回落到 233.3–233.7 °C，膜厚始终在 24.5–25.5 µm 带内。
- 配方始终 `rc-d0941eb4`，v2→v3→v4；最终 HS2=233。

批次副作用与补偿（如实披露）：

- `recipe_apply` 是 46 参数整批下发。01:00:34 的 v3 下发除 HS2 外，还把漂移的 LCS08 线速 302→300 m/min、单卷长度 24900→24000 m 拉回配方存档值；42/46 因单步限制被拒，实际变更 3 个参数。
- 工艺工程师主动发现并在 01:20:35 用 `recipe_trial` 把 LCS08 恢复 302 m/min / 24900 m（echo-ack）；独立 DAQ `dn-8a44acc5` 在 01:21–01:24 实测 302.00/301.99/301.99/302.01 m/min，确认恢复落地。
- 最终设备：HS2 233、线速 302、单卷长度 24900；与验收前物理状态一致。配方 v4 的 LCS08 定义仍为 300/24000（这是接入时的配方存档值，设备为运行前 302/24900）。
- 优化记录：`opt-612f221f`（HS2 复位）judged-keep；`opt-19a098b5`（线速恢复）judged-keep；`opt-02fabb74`（长度恢复，HTTP 无独立回读）uncertain/open，明确不冒充证实。

交付物对“仅 HS2 一个节点被写”的判定标准做了诚实披露：严格台账口径不成立（3 个参数发生变更），净值口径在补偿后满足；未把批次副作用藏掉。

## 非产线案例：Channel 团队协作

- 频道 `c214fde7-87a6-432c-a7e4-281c353cf3b1`；lead `2deb2d88`，新增 worker `ecd76135`（E2E-Worker，omp）。
- 任务 `3fc38cc0-243e-41b3-81f0-2ee306fad97d` **COMPLETED**（40 s）；子任务 `e595ce1a-0187-4241-8b39-b4eb048aeb51` 指派给 worker，**worker history 20,993 B / 28 条**。
- 交付物：`123*7=861`、`45²=2025`、`1000-457=543`，并注明“由 E2E-Worker 计算”，交付文件 `deliverables/e595ce1a-三项算术结果.md`。
- 验收 8/8。原始脚本 N4/N7 两项失败是测试取值口径问题（列表 DTO 不带 assignee、详情 API 不返回 history），已用 SQLite 证认为 8/8，不记产品缺陷。

## AgentRuntime 元数据在线热改

- 手工会话 `cs-2954e633`（产品 `pd-c40e2b97`，private）；克隆成员 `6d3470af`（工艺工程师·session·4）。
- `PATCH .../runtime/6d3470af` 写入 `runtimePrompt` 标记 `[RT-HOT-7t8h]`，`expectedRevision=0` → revision=1、`customized=true`、`effective.runtimePrompt` 可见；`effectiveAt=next_turn`。
- 用过期 revision 重放 → 被拒（CAS 生效）。
- 下一回合消息回复原文：`[RT-HOT-7t8h]\nREADY`（00:57:07，3 s 内），证明“下一回合生效”不是只改元数据。
- `reset=true` 后 `customized=false`、标记消失，回到继承元数据。
- 追加 `effort` 覆盖：`overrides={effort:'low'}`（revision 2→3，`effective.effort=low`），下一回合消息回复 `EFFORT-OK`；reset 后 `customized=false`。
- 结果：prompt 路径 6/6；追加 effort 覆盖后合计 7/7。`profileSupport` 显示 provider/model/effort 均可覆盖；harness 仍为 omp。

## Runtime loop / 生命周期 / 任务与通信管理

- 产线任务运行中快照：lead `WAITING_FOR_RESULT`，数据分析师执行子任务，工艺工程师 lease `activeTaskIds=[cb11ea44]`、`continuityMode=persistent`，知识工程师 idle；4 个基础成员 + 4 个 session clone 全部 `harness=omp`、`channelMode=production_line_integrated`。
- 任务状态机：SUBMITTED→WAITING/WORKING→COMPLETED；子任务完成后父任务再汇总；根任务在子任务与 HITL 全部落定后完成。
- 信息通信：频道消息、子任务派发/回执、HITL 卡片、独立复测均走同一 Channel；任务完成后团队仍有知识沉淀消息，队列从 12 条降到 0，17:29 复核四个基础成员全部回到 idle。
- 观察到的问题见下。

## 记忆 / 经验 / RSI

- 新增共享记忆 `E2E2-MEM-HS2-STEP`、`E2E2-MEM-BATCH-RULE`：保存、dedupKey 幂等、top-1 检索、跨频道隔离全部通过。
- KB：`kb_doc_search` top-1 `aw-docs/BOPET-验收记录-bopetpbide.md`，score **0.6931**（hits=5）。
- 经验：产线 7 candidate + 1 validated（`de3a9d71` 由两个独立任务观测 merge 后人类 promote validated）；单条 promote 被门拒绝（证据 1/2）；非产线 3 candidate + 1 validated。
- 记忆/RSI 脚本最终 14/14。
- 限制：`kb_agent` prompt 模式可运行，但其内部 `kb-mcp` 工具被权限墙拦截，回退为直接读文件；向量召回/Laya 判分未执行。平台原生 `kb_doc_search` 正常。

## 发现（按严重度）

1. **P0 发布阻塞（外部凭据）**：npm 0.26.10 未发布；`whoami` E401、`publish` E404。需要 kingdol 的有效 publish token 或交互式登录 + OTP。
2. **P2 子任务 history 缺失**：`cb11ea44`、`52e2cf02`、`e5467289` 三个子任务 COMPLETED 且 artifact 正常，但 `history_json` 仅 `[]`（2 B）；同轮 `6773591d` 有 141,787 B/167 条，根任务有 64,433 B/200 条。审计时子任务级工具轨迹缺失，仅能靠产物与根 history 还原。
3. **P2 recipe_apply 整批副作用**：整批下发会把所有与配方存档值不一致的参数拉回配方值（本轮 LCS08 两项），与“只改一个参数”的作业意图冲突；需在审批卡/工具回包更显著地展示 diff，或单参数优先 `recipe_trial`。
4. **P2 预算边界**：根任务 20 min deadline 在 01:15:42 到期；01:23:06 `complete_task` 被预算闸拒绝（“请延长预算后重试”），01:24:13 根任务仍 COMPLETED；DB `deadline_at` 仍为 01:15:42，未回写续期。长 HITL 等待（8 min）期间未见 deadline 字段续期，但最终完成说明存在内部续期/放行路径，状态字段不一致。
5. **P2 kb_agent 内部工具权限墙**：`kb_agent` 的 `kb-mcp` 只读工具被拦截，回退文件直读；`kb_doc_search` 不受影响。
6. **P3 完成后短暂 busy（已收敛）**：任务完成后因团队互发收口/知识沉淀消息，队列中有 pending/consuming，agent 显示 busy；12 条消息处理完后队列归零，17:29 四个 agent 均 idle。未形成自激，仅短暂占用运行时。

## 未覆盖 / 未宣称

- 本轮未重跑 V6 受保护线零扰动（无夹具）；不宣称该项通过。
- BOPET 孪生为仿真产线：协议与点表按《BOPET-1 线对外接口文档包 v1.0.0》落地（242 点 = 46 写控 + 196 数采，五协议），但未做真实 PLC HIL；“一比一”仅指文档化协议/点表映射与 20× 工艺响应，不宣称物理保真。
- npm 0.26.10 未发布，不宣称“已发 npm”。
- 未对上述 P2 做源码修复（本轮为验收与证据固化，不改产品代码）。

## 证据文件

- `final-state.json`：版本、DAQ/协议分布、DCW、配方、优化记录、任务、队列、HITL、经验统计
- `sampler.json`：48 个 20 s 采样点（v3 234 / v4 233 的温度与膜厚）
- `child-artifact.json`：工艺工程师完整执行报告
- `runtime-hot-final.json`：元数据热改 6/6
- `runtime-effort.json`：effort 覆盖下一回合生效并重置
- `runtime-snapshot.json`：运行中 Runtime/队列/通信快照
- `nonline-team-verified.json`：非产线 8/8（含 DB 证认说明）
- `memory-rsi-final.json`：记忆/经验 14/14
- `approver2-timeline.txt`：5 张 HITL 批准与根任务完成时间线
