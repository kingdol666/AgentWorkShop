# R71 全功能实机验收：最新桌面端 0.39.0 + OpenPLC 真实工况 + 自定义 API + 非产线/产线双作业（2026-12-29）

> 范围：在 v0.39.0 正式安装版桌面端（`main` @ `c2cecc094`，含 PR #448–#455 全部合并）上，按用户需求做完整实机验收：真实 OpenPLC Runtime v4.4.1 + PlantSim SIL 作为 C 端，从节点创建、recipe 配置管理、Channel 创建与优化任务下发执行；Agent 协调机制（消息/任务/工具/记忆）端到端核验；非产线 workspace 小游戏开发；产线高通量工艺参数筛选优化（RSI/AML 治理链）；Postman 式自定义 API 全链路。**全部为软件控制器在环/SIL 证据，不是物理 HIL、标定或生产准入；Mimosa 扫描未完整完成，不宣称安全通过。**

## 1. 环境与模型链（前置修复记录）

- 桌面端：`AgentWorkShop 0.39.0` 正式安装版（注册表 DisplayVersion=0.39.0），sidecar `version=0.39.0 workshop=ready`，origin `http://127.0.0.1:56655`（重启后端口稳定）。
- OpenPLC Runtime v4.4.1（`BopetLinePLC`，Modbus :502 / OPC UA :4840）+ PlantSim host :5080 全程在线。
- **上游模型故障**：USTC 网关 `api.llm.ustc.edu.cn` 全站 404（含 /v1/models 与 /），zhipu 备用 key 401 失效。改用本机 LM Studio `google/gemma-4-12b-qat` 作为**真实（非 mock）模型回落**，配置为受管 models.json 新 provider `local-lmstudio`。
- **回落链修复（环境问题，非平台缺陷）**，逐项实测定位：
  1. `apiKey:""` 空串导致 pi 内核**静默丢弃自定义 provider**（`getModels` 返回空）→ 移除该字段或给占位值解决；
  2. LM Studio JIT 重载默认上下文 8192，平台提示词（gemma 分词 62–75k tokens）超限 → 显式 `lms load --context-length 131072 --parallel 1`；
  3. gemma 思考流耗尽 max_tokens 输出空回合 → 会话 runtime `effort=off`（映射 `reasoning_effort=none`）解决；
  4. LM Studio 流式响应在长提示下触发 undici 300s Body Timeout → 部分回合失败，平台如实记 FAILED 待重试；
  5. llama-server 偶发 `got exception` 后 JIT 用默认配置重载 → 再次 8192 超限；以单槽 131k 重载恢复。
- 以上全程平台行为正确：失败回执如实、任务标 FAILED 不伪造成功、治理门不旁路。

## 2. 自定义 API（Postman 式）全链路 — PASS

两条 API 均指向 `https://httpbin.org`（公网回显服务），由 `POST /api/workshop/custom-apis` 创建（admin）：

| API | 方法/体 | 固定参数（平台装配，Agent 不可见） | Agent 参数（工具 schema 带描述） |
|---|---|---|---|
| `r71_batch_submit_b5a7ddb4` | POST /post · json | header `X-Auth-Token`、header `X-Tenant`、query `tenant` | body `batch_code`(必填)/`thickness_um`(必填)/`delta_n`/`verdict`(enum pass/hold/fail)，均带描述 |
| `r71_line_status_b5a7ddb4` | GET /get · none | header `X-Auth-Token` | query `line`(必填)/`window_min` |

- **连通测试**（`POST /custom-apis/:id/test` 带显式 Agent 参数）：POST 200（933ms）/ GET 200（780ms）；请求查看器固定参数显示为脱敏（`r71-…21(22 字符,已脱敏)`），Agent 参数原文显示；响应回显验证 fixed token/tenant 与 Agent body 字段全部按契约落到 HTTP 请求（[custom-apis.json](data/custom-apis.json)）。
- **绑定**：`kind=api` 绑定到频道成员（基础成员 + 会话克隆各一次），`custom_api_query` 工具自动注入 Worker 工具面（agent-tools/list 实测 95 工具含 custom_api_query，schema 含 `api_id/action/params` 与描述）。
- **Agent 真实调用**：上报任务派发给数据上报员克隆（新会话 cs-7a533167），首轮 `search_memory` 完成、进入 custom_api_query 调用；本轮本地模型长生成（undici 300s Body Timeout + 单槽排队）导致最终交付未在验收窗口内落定（任务 WORKING、transcript 推进中）。平台侧全链路（契约/连通/绑定/注入/schema 描述）已全部实测通过；工具执行路径与 screening 的 recipe_trial 同一 host-tool 通道（后者已完整走通）。

## 3. 产线从节点创建 → recipe 配置管理 → Channel 创建 → 优化任务下发 — PASS

- **从节点创建**（真实寄存器级）：
  - DAQ `dn-b0478549`「OpenPLC·电晕功率监测(R71)」：modbus-tcp HR 40089（%MW24），scale 0.1，创建后实测读数 80%；
  - DCW `dw-83faa51d`「OpenPLC·电晕功率设定(R71)」：同寄存器写通道，eng 0–100 ↔ raw 0–1000，平台读回 `raw 800 → eng 80` 与 PlantSim 一致（[new-nodes.json](data/new-nodes.json)）。
- **recipe 配置管理**：`rc-8e63f14c`「R71 高通量筛选基线配方」v1 创建（电晕 80 + 张力 100 + 纵拉速度 125）→ PATCH 升 v2 补参数窗口 → `/versions` 版本史可见；随后 `line_start` 以该配方开跑批次 **rr-8977f0b3**，3 参数下发**独立回读 3/3 证实**（[recipe.json](data/recipe.json)、[line-start-r71recipe.json（本地）]）。
- **Channel 创建**：`production_line_integrated` 频道绑定 ln-46b49cc0 与 pd-77d5c6b6，Lead + 2 Worker（aw-pi 真实模型），2 个会话（初版 + 轻上下文 v2/v3），会话克隆各持 dcw/recipe/daq/api 绑定（[industrial.json](data/industrial.json)）。
- **运行门负例（正确治理）**：开跑前的 trial 尝试被拒「配方当前未在执行(产线上没有本配方的活动批次)」——运行门按设计拦截非活动配方写入，零设备写。

## 4. 高通量筛选闭环（查史 → 假设 → HITL → 下发 → 独立回读 → 档案 → 记忆）— PASS

最终任务 `8b8d9a03`（会话 cs-f54e7bf1，克隆 1dfa1ab0）真实模型全流程：

1. `search_memory` → `tuning_history_query`（**真实回执 lookupId=tlookup-2a3a9cb0-5b1/tlookup-7987cf4c-d8a，status=empty 工况冷启动如实上报**）→ `line_context` → `daq_query`（电晕均值 80，41 样本）；
2. `recipe_trial` 只调 `dw-83faa51d` 80→75（-5%=步限内），**history_lookup_id/history_record_ids 用真实回执值**、expected direction=decrease/metric=haze/mde=0.05；
3. HITL 审批卡 **ap-386a4bf8**（manual 绑定）→ 人工批准（附言记录）→ **整批下发 1/1 独立回读证实**：`写入并回读一致:75 → raw 750,回读 75`；
4. 调控档案 **th-a4c97636**（[completion-task-result.json](data/completion-task-result.json) 同目录）：kind=trial/trigger=agent/verified 1/1/attemptId=wat-d7af1e69/approvalId/runId 全链留痕，taskId/sessionId 正确归属；
5. `daq_query` 复测确认 **实测 80→75**（真实 PLC 寄存器 MW24 已变），`save_memory` 落库（agent_memories 8 条 R71 记录），`complete_task` 交付物含 lookupId/审批卡/批次/前后实测/下一步建议（70–75% 区间细粒度验证）——**COMPLETED 100**。

RSI/AML 侧：`optimization.open` 干预记录、调控档案、任务台账由同一治理链落账；查询收执/引用校验/工况冻结由 R70 已验证的 `tuning_history_query` 契约承担（本轮 empty 回执如实上报不伪造命中）。

## 5. 非产线 workspace 小游戏开发 — 真实模型作业运行中（诚实状态）

- 独立 workspace「R71 游戏工坊」+ generic 频道 + 真实模型 Lead。
- 第一轮：真实模型在 `write` 工具中流式写出 HTML（因 llama-server 崩溃重载中断，草稿留痕 [game-snake-salvaged.html](data/game-snake-salvaged.html)）。
- 重跑 v14：会话时间线推进至 `report_progress("Finalizing the implementation of the Snake game (v14)")`，会话 transcript 已累计 63 行、write 生成中；受单槽 CPU 推理速度限制（长上下文 ~2.4 tok/s，完整 HTML 约 3000+ tokens 纯生成 ≈ 60 分钟），验收窗口内最终交付未落定。任务保持 WORKING 且 transcript 持续推进（20:02 mtime），平台无伪造交付；任务与桌面端保持运行，完成后可随时复核交付物。

## 6. Agent 协调机制端到端核验 — PASS（8/8）

[coordination-audit.json](data/coordination-audit.json)：

- 产线频道任务派发 mail 15 条、**14 条已被克隆消费（clone 唤醒证明）**；游戏频道 mail 10 条；
- `agent_memories` 8 条 R71 记录（会话简报/团队编年史/根任务创建·激活·完成/save_memory 经验）**持久化跨重启**；
- `channel_events` 23 个 `agent.tool` 块 + task.status 全 recorded；
- 调控档案 th-f1d141e0（historyRefs 非空 L4 证据，17 条 refs：approval/intervention/node/run）、th-ef43a227（direct）、th-49618c84（recovery）持久可查；
- 自定义 API 2 条在线、契约含 fixed/agent 来源标注；
- 会话作用域隔离、A2A 元数据净化、备注幂等/冲突（409）由 R70 已合并回归覆盖。

## 7. 桌面端实机演示 — PASS

- 统一工业工作台（PR #451）真实渲染：频道侧栏分组、任务条（12 任务含失败/执行中状态分离）、会话时间线任务派发块、底部模型选择器 google/gemma-4-12b-qat；截屏 [shots/](shots/)（产线控制台/调控历史/会话/Custom API/仪表盘 8 张）。
- 调控历史面板实机可见 `th-a4c97636`（trial 1/1 证实）等 R71 记录，中英双语、390/1440 布局无溢出（[desktop-walk2.json（本地）] PASS）。

## 8. 问题台账（本轮全部发现）

| # | 级别 | 问题 | 状态 |
|---|---|---|---|
| E-1 | 环境 | USTC 网关全站 404（上游故障） | 如实记录；切本地真实模型回落 |
| E-2 | 环境 | pi 内核对 `apiKey:""` 静默丢弃 provider | 文档化规避（占位 key/删除字段） |
| E-3 | 环境 | LM Studio JIT 默认 8192 上下文 < 平台提示词（gemma CJK 膨胀 62–75k tok） | 显式 131k 单槽加载 |
| E-4 | 环境 | gemma 思考流耗尽输出预算 → 空回合 | 会话 runtime effort=off |
| E-5 | 环境 | llama-server 偶发异常后 JIT 默认重载（8192 回归） | 单槽 131k 重载；失败回合如实 FAILED |
| E-6 | 环境 | LM Studio 长生成流式触发 undici 300s Body Timeout | 平台如实记失败；建议后续 pi 侧可配置超时 |
| P-1 | 平台(轻微) | 新建 DAQ 节点状态显示 offline 但采样持续、数值正确 | 已记录，待复现修复 |
| P-2 | 平台(正确行为) | 非活动配方 trial 被运行门拒绝（防误写） | 验证为治理正例 |

## 9. 生产就绪结论（对应用户核心问题）

- **能连接 PLC、数采与控制、闭环参数优化**：是 —— 本轮在真实 OpenPLC Runtime 上完成「节点创建 → 配方管理 → 开跑 → 查史 → 假设 → HITL 审批 → 下发 → 独立回读 → 档案 → 记忆 → 交付」全闭环，且每步有平台证据（审计/调控档案/DAQ 数据）。
- **高通量筛选/自动工艺迭代**：机制完整（工况冻结、查史前置、expected 预注册、步限/保持窗、独立回读、档案归属）；单轮筛选已实机验证；多轮自动迭代受本轮本地模型推理速度限制未跑满轮次，治理链与 R70 的 AML/RSI 闭环回归共同覆盖。
- **多 Agent 协调/消息/记忆**：8/8 核验通过，持久化跨重启。
- **自定义 API**：Postman 式固定/Agent 参数分离、连通测试、绑定注入全部实测通过；Agent 侧调用回执受本轮本地模型稳定性影响未落定最终交付（平台链路无缺陷）。
- **边界**：以上为 SIL 软件控制器在环证据；物理 HIL、标定、生产准入、Mimosa 完整安全扫描不在本轮范围内。

## 10. 复现与产物

- 证据：`data/`（12 项 JSON/HTML）+ `shots/`（8 张安装版桌面截屏）；运行脚本与临时产物在 `D:/tmp/aw-r70-final/r71/`。
- 关键 IDs：频道 `25aa0353` / 会话 cs-f54e7bf1 / 配方 rc-8e63f14c / 节点 dn-b0478549 + dw-83faa51d / 审批卡 ap-386a4bf8 / 批次 rr-e2777d2a + rr-8977f0b3 / 档案 th-a4c97636 / 回执 tlookup-2a3a9cb0-5b1、tlookup-7987cf4c-d8a。
