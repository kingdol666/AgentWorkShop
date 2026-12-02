# R9B 真实场景全端验收 —— v0.24.5（2026-12-02）

## 结论摘要

| 面 | 判定 |
|---|---|
| 桌面更新功能 | **PASS**（0.24.5 已是最新；真实 429MB 下载/哈希/安装见上一轮） |
| 文档→节点/产线/配方/Channel/绑定 | **PASS**（V1–V6 12/0，V6 SKIP） |
| 多 harness 任务（aw-pi/omp/mock） | **PASS**（三条均 COMPLETED，真实数据交付） |
| AgentRuntime 热重载 | **PASS**（omp→aw-pi→omp，暗号跨引擎召回） |
| RAG 集成 | **PASS（读）** + **写入数据成功但工具回包缺陷**（64 KB、83 篇；直接检索 3 hits） |
| IDD 集成 | **新 API PASS；旧 closedloop 桥 FAIL（404，契约退役）** |
| 持久化（重启后） | **PASS**（会话/消息/记忆/经验/任务/图谱/旧本体均在） |
| HITL 治理写下发 | **FAIL（未完成）**：提案与审批 OK，批准后的自动续作/下发在 sidecar 重启中丢失；操作员手动写 34% 回读一致 |
| 稳定性 | **PARTIAL**：aw-pi 重回合/插件热重载/图谱整理触发多次 sidecar 重启，数据一致但过程被打断 |

> 模拟 PLC 证据，不是物理 HIL；V6 因无受保护夹具 SKIP；不宣称安全扫描通过。

## 0. 环境与账号

| 项 | 值 |
|---|---|
| 桌面安装版 | AgentWorkShop **0.24.5**（ProductVersion 0.24.5.0），安装于 `C:\Users\87287\AppData\Local\Programs\agentworkshop` |
| 运行时 home | `D:\tmp\aw-round9-home`（`AW_HOME`） |
| 桌面后端 | 起始 `:58000` → 重启后 `:64810` → 持久化复验 `:60122`（端口每次启动变化） |
| 测试账号 | **r9demo@aw.local / R9Demo-2026-Accept**（admin） |
| 模型/引擎 | aw-pi + USTC `deepseek-flash`（受管 `harness/aw-pi/auth.json` / `models.json`） |
| IDD | `D:\codes\myskills\idd-doe-impl`：backend `:3210`、frontend `:5180`、内置 RAG `:8764` |
| RAG | `D:\codes\ClaudeGPT\rag_project\rag-knowledge`：backend `:8770`、web `:6789`、Neo4j `:7687` |
| 隔离 PLC | `plc-node-simulator-twin-4053`：`:4053` API、Modbus `:37542/:37544`、MQTT `:61830`；归属证明 nonce 已复核 |
| 启动环境 | `AW_ALLOW_PRIVATE_OUTBOUND=1`（IDD/RAG 回环必需）+ `AW_TEST_DRIVER_ALLOW_PRIVATE=1` |

## 1. 更新功能复验

- 安装版 0.24.5 更新中心：**已是最新版本，检查于 15:45**（`../2026-12-02-v0245-updater/update-center-0.24.5.png`）。
- 真实链路（上一轮完成并留证）：0.24.4 发现 v0.24.5 → 系统代理完整下载 429,051,504 B → SHA-256 与 Release 清单一致 → 就地安装 → 0.24.5 current。见 `../2026-12-02-v0245-updater/REPORT.md`。
- 本轮未发现更新功能回归。

## 2. 文档驱动接入（新线/新节点/新配方/新 Channel）

输入文档：

- `../2026-12-02-round9-line-acceptance/R9-恒温搅拌罐站-协议点表.md`
- `../2026-12-02-round9-line-acceptance/R9-恒温搅拌罐站-作业文档.md`

配置：`D:/tmp/aw-round9-run/onboard-config-r9b.json`（按协议点表映射 Modbus 寄存器；显式 `allowSharedSignals:true` 允许与既有 R9 线共用同一隔离模拟点位）。

| 对象 | id/名称 |
|---|---|
| 产线 | `ln-45168e1a` **R9B-恒温搅拌罐站（文档复验）**（simulated） |
| DAQ | `dn-7522e4ea` 罐内温度PV；`dn-29ab33ff` 搅拌电机电流PV |
| DCW | `dw-ff1dbd7b` 夹套水阀开度SP（0–100%，步限 5）；`dw-d0adbf34` 搅拌频率SP（0–50Hz，步限 2） |
| 配方 | `rc-4f94e70a` R9B 保温基线配方 v1（2 参数） |
| 产品 | `pd-6ea728f8` R9B 默认产品 |
| 批次 | `rr-271de5e2`（活动） |
| Channel | `d252519e-e748-4074-ac4e-1a27eb25ad69` **R9B 罐温闭环实机作业** |

接入过程修复了一个编排器缺陷：`onboard.mjs` 未把 `allowSharedSignals` 转发给 `provision-line.mjs`，导致多线共用点位被错误拒绝；已加转发（`scripts/onboarding/onboard.mjs`）。

**V1–V6 复验（最终）**：**12 通过 / 0 失败**，V6 SKIP（无受保护夹具，不计入）。覆盖：数采落库（双节点）、越界拒（110%/55Hz）、合法写回读（阀 24.5→29.0、频率 30→31.8）、配方在册、频道绑线、成员数、IDD+RAG 插件启用与隔离。日志 `verify-r9b2.log`。

## 3. 多 harness 真实任务

Channel 成员：omp lead + 3 omp worker（模板）、`数据核验员(aw-pi)`（USTC）、`R9B-集成核验(aw-pi)`（重启后新建）、`机制验证员(mock)`。

| 任务 | 引擎 | 结果 | 关键证据 |
|---|---|---|---|
| R9B aw-pi 只读取数+记忆 | aw-pi/ustc | **COMPLETED** | `daq_query` TT 10min 最新 46.7°C / 均值 46.75°C；写入共享记忆 `r9b-tt101-latest-snapshot`（重启后仍在） |
| R9B omp 只读取数 | omp | **COMPLETED** | 搅拌电流 5min 最新 3.028A / 均值 3.037A，识别 40s 滞后 |
| R9B mock 机制冒烟 | mock | **COMPLETED** | 机制面通过 |
| RAG 知识库目录 | aw-pi/ustc | **COMPLETED（先 401 后成功）** | token 配置后 `kb_catalog` 返回 **64 个知识库**，`aw-industrial` 83 篇、`aw-docs` 可用 |
| RAG 文档写入+检索 | aw-pi/ustc | **COMPLETED 但工具回包异常** | `kb_doc_create` 返回 “No result provided”，但文档实际落盘；直接 RAG API 复验 create/index/two-stage 检索 **3 hits**（含 `R9B-TOK-*` 文档） |
| IDD 经验检索 | aw-pi/ustc | **COMPLETED（工具可用，上游 404）** | 旧 aw-pi 成员在 sidecar 重启后 `experience_recommend not found`；新成员可调用，但当前 IDD 已退役 `/api/experience/*` → 404；IDD `/api/diagnosis/list` 带 token 200（契约缺口，见 §3.1） |

### 3.1 IDD（token 配置后，新 aw-pi 成员）

- 新建 aw-pi 成员 `R9B-集成核验(aw-pi)` 的 `experience_recommend` 已可调用（不再 “not found”）。
- 调用返回 **HTTP 404**：当前运行的 `industrial-deep-diagnostic`（新 IDD，`app/backend/src/routes/diagnosis.routes.mjs`，挂载 `/api/diagnosis`）已**整体退役旧的 `/api/sentinel` / `/api/experience` 固定脚本 HTTP 契约**（源码注释：“旧的固定脚本 HTTP 集成（/api/sentinel 等）已整体退役”）。`idd-closedloop-bridge` 仍按旧契约调用，因此 404。
- 令牌与连通性已证：`GET /api/health` 200；`GET /api/diagnosis/list` 带 Bearer **200**（`success:true`），说明 IDD 本身与鉴权正常，缺口是**桥插件契约与新 IDD API 不匹配**（外部上游变更）。
- 结论：IDD 新 API 可用，但 `idd-closedloop-bridge` v0.1 需要适配 `/api/diagnosis/*`（或改走 IDD 的 MCP/诊断入口）；本轮不把旧桥 404 算作产线系统失败，但如实记录为集成缺口。

证据：`idd-fresh.log`、`one-tasks.jsonl`、`idd-api-probe.json`。

## 4. AgentRuntime 热重载

会话 `cs-907890b0`（R9B Runtime 热重载验收，product `pd-6ea728f8`）：

1. 创建会话（克隆 6 名成员），lead clone `1dc86e67…` 默认 omp。
2. `PATCH /sessions/{sid}/runtime/{agentId}` → `harness=aw-pi, provider=ustc, model=deepseek-flash`（revision 1）。
3. 发送“记住暗号 R9B-HOT-mx5v9j62” → **aw-pi 回复“已记住 R9B-HOT-mx5v9j62。”**
4. 热切回 `harness=omp`（revision 2），发送“暗号是什么？” → **omp 回复“R9B-HOT-mx5v9j62”**，历史跨引擎保留。

证据：`runtime-hot-reload.json`。

## 5. 产线治理写与 HITL（如实记录）

- **aw-pi 提案**：`recipe.propose` 入册 `2026-12-02 16:17:35`（阀位 29→34%，单参数 +5%）；审批卡 `ap-50d1e9f3` 在 sidecar 重启后丢失，**未完成下发**。
- **omp 提案**：`recipe.propose` 入册 `16:26:19`（29→34%）；审批卡 `ap-7df22384` **decide 返回 code 0（已批准）**，但审批后的 agent 续作/下发在 sidecar 重启中丢失，**阀位仍 29%**；该任务 `cd0ec1db` 最终 CANCELED。
- **操作员手动写**：`POST /api/workshop/dcw/dw-ff1dbd7b/write {value:34}` → `写入并回读一致:34 → raw 34, 回读 34`，`ack=readback-verified`，attempt `wat-5a8bb6fe-a86`。证明设备写/回读链路本身可用。
- 结论：**Agent propose + HITL 审批的面可用，但“批准后自动续作/下发”在 sidecar 重启下不可靠**，是本轮发现的高优先级缺陷，未声称该闭环通过。

## 6. 持久化（登录后可见）

重启前后快照（`persistence-before-restart2.json` / `persistence-after-restart2.json`）：

| 面 | 重启前 | 重启后 |
|---|---|---|
| 会话 `cs-907890b0` | 存在 | **存在**（4 条消息，暗号仍可检索） |
| 记忆（q=R9B） | 50 条 | **50 条**（含任务、对话、共享约定） |
| 经验统计 | 13（10 正/3 负，line scope） | **16**（自主闭环追加后持久化） |
| 任务 | 15 条（含 COMPLETED/CANCELED） | **15 条状态一致** |
| 图谱（新频道） | 5 实体/0 边/0 社区 | **5 实体**（revision 2） |
| 本体（新线） | 0（未建） | **0**；既有 R9 线 2 个本体（1 published + 1 retired）仍可见 |
| 旧 R9 图谱 | 332 实体/1267 边/3 社区 | 重启后仍在（UI 328/1265/3，截断视图） |

UI 截图（`ui/`）：工作区含 R9B Channel 与热重载会话、记忆中心、本体模型、图谱、运行时监控。

## 7. 本轮发现（缺陷/边界）

1. **sidecar 事件循环饥饿反复出现**：aw-pi 重回合、插件热重载（59s）、图谱整理均触发健康探针失联→看门狗重启；任务/审批卡/agent 续作会被中断。数据层可恢复，但过程不可靠。
2. **既有 aw-pi 成员的插件工具面在重启后丢失**：`kb_catalog`/`experience_recommend` 变 “not found”；**重启后新建的 aw-pi 成员工具面正常**（新成员 `kb_catalog` 成功）。疑似运行时工具快照未随插件宿主重启刷新。
3. **HITL 批准后的自动续作/下发丢失**（见 §5）：审批状态已落库，但 agent 续作未执行。
4. **工具空回包**：`kb_doc_create`、`recipe_propose` 成功但返回 “No result provided”，模型据此误判失败/拒绝；需工具层返回结构化结果。
5. 配置/契约边界：未设 `AW_ALLOW_PRIVATE_OUTBOUND=1` 时 RAG/IDD 回环被 SSRF 防护拒绝；RAG/IDD 需有效 token，未配置时 401。**IDD 新 API（`/api/diagnosis/*`）正常，但 `idd-closedloop-bridge` 仍调用已退役的 `/api/sentinel` / `/api/experience` 契约 → 404**；这是桥插件与新 IDD 的外部契约缺口，需要适配或改走新 API/MCP。
6. 新线未自动生成本体；本体是人工治理资产（旧线 published 本体可查看）。
7. V6 SKIP（无受保护夹具）；模拟器证据不是物理 HIL；未重新宣称安全扫描通过。

## 8. 附件索引

- 接入日志：`onboard-r9b.log`、`verify-r9b2.log`
- 任务结果：`tasks-awpi.json`、`tasks.json`、`integration-tasks.json`、`one-tasks.jsonl`
- 热重载：`runtime-hot-reload.json`
- 持久化：`persistence-before-restart2.json`、`persistence-after-restart2.json`
- 治理写：`hitl-write.json`（手动写）；审批/提案见 `ops-logs` 与任务历史
- UI：`ui/01-channels.png`、`ui/06-teams.png`、`ui/07-workspace.png`、`ui/03-memory.png`、`ui/04-ontology.png`、`ui/08-memory-graph.png`、`ui/05-monitor.png`
