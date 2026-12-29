---
name: aw-doc-to-project
description: AgentWorkShop 人审编排 skill——从产线工况文档到可作业 Project。当用户给出产线工况文档/需求说明,需要"一键搭建"整套作业系统但仍保留意图澄清/蓝图审签/投用裁决时使用:先模拟 PLC 节点协议(影子模拟器),再连接建节点/产线,按需创建多个 Channel 并完成绑定,创建 Project 把 Channel 绑定编组、下发依赖链任务跑通。内置三门 ask 机制(意图澄清/蓝图审签/投用裁决)——先弄清用户真实意图、经人工确认后才自动构建。触发词:工况文档、一键搭建、自动构建、建项目、频道编组、多Channel协同、把频道绑定到项目、跑通产线作业、按文档建整套系统。支持 MCP 适配插件或 stdio MCP 纯工具驱动。不适用于:单协议细节深潜(见 aw-protocol-onboarding)、单频道锻造细节(见 aw-line-onboarding)、模拟器内部机制(见 aw-plc-sim-twin)。
---

# 从产线工况文档到可作业 Project(MCP 插件适配版)

本 skill 是**人审编排层**:三门 ask(意图澄清/蓝图审签/投用裁决)在这里把关;底层构建全部用 MCP 工具完成(模拟孪生 `aw_sim_twin_build`、供给 `aw_onboarding_provision`、锻造 `aw_channel_forge`、验收 `aw_line_verify`、Project 编排 `aw_project_create` 等 Project 工具)。纯 MCP 模式不要求外部 Agent 挂载 AWS 源码仓库或运行本地脚本。

## MCP 连接与工具命名约定

- 正文里的 `aw_status` 等名字是 MCP 工具原名;外部 harness 若带 `mcp__<服务名>__` 前缀暴露,按前缀后的完整工具名调用。
- 连接任选(工具面一致):内置插件 `mcp-adapter` Streamable HTTP(默认 `http://127.0.0.1:3920/mcp`,Bearer 用插件接入令牌或平台用户 token),或 stdio `aw mcp`(`mcp/aw-mcp-server.mjs`,端口自发现)。
- 三门 ask 通过你所在 harness 的用户提问工具(或直接向用户发问并停下等回复)完成;不得自问自答。

- 小上下文模型可选精简连接:在 MCP URL 后追加 `?groups=core,lines,nodes,sim,onboarding`(或所需分组 id 列表),只对该会话生效,不改变全局设置和其它已连会话。

## 人在回路的三门 ask 铁律(高于一切步骤,每门必须有人类明确答复才能过)

1. **Gate A 意图澄清**:文档读完先用自己的话向用户复述理解,再分轮提问(每轮 ≤4 问,先问阻塞项)。必问清单:①点位量程/单位/单步上限缺失;②SP(可写→DCW)/PV(只读→DAQ) 判定不明;③一期范围(哪些点位进系统);④每个频道的作业场景(找区间 optimize / 诊断 diagnose / 微调 tuning)与验收判据;⑤是否组 Project、几个频道、职责如何分;⑥治理档位(首绑 `manual` 是缺省,用户明确要求才 `auto`);⑦执行引擎 `leaderHarness` 选型(下面解释 mock 与真 LLM 差别)。用户答复**原文记录**进 `clarifications[]`,不代答不改写。
2. **Gate B 蓝图审签**:把完整构建蓝图(下方五清单)呈现给用户,**用户明确批准后才允许创建任何资源**——预检、列表、健康检查等只读操作除外。执行中凡超出蓝图的新增资源或蓝图变更(节点增删/依赖重排/频道数变化),先补充说明并重新取得确认。
3. **Gate C 投用裁决**:跑通验收后输出交接声明(落袋 id/绑定矩阵/HITL 策略/回退路径);**是否投入使用由产线负责人裁决**——本 skill 只交付到"可投用",不得代用户宣告投产,也不得用测试自动审批冒充独立验收。

## 失败处置通则

- `400` 看 `message` 定位字段(多为量程/`stepLimit`/`templateRef`/`dependsOn`/`acceptanceCriteria` 缺失或形状不符);`401` 鉴权/缺用户 token;`403` 角色/产线 grant/属主不足;`409` 重名、在飞写、版本冲突或互斥;超时先查实例是否被其它作业占用(`aw_system_health`),**绝不重启宿主实例**。
- 任一阶段红即停,回报原始 `message` 与已完成资源 id;已创建资源记录 id 清单,修正后从当前阶段幂等续跑或按 id 逆序清理(删除工具均需 `confirm:true`)。

### 0. 环境判定与连接检查(只读,不受 Gate B 约束)

1. 调 `aw_status`:确认 `mcpEnabled === true` 与 `base`/`mcpUrl`。
   - **MCP 集成开关前置**:平台 Web「系统设置 → MCP 集成 → 启动 MCP 集成」打开(或 MCP 适配插件面板一键开启,或宿主进程 env `AW_MCP_ENABLED=true`)。未启用时返回 `mcpEnabled=false`,除 `aw_status` 外所有工具调用都会被拒——引导用户开启,不要绕过。
2. 鉴权与身份:会话未鉴权(`authed=false`/`user` 为空)先 `aw_login`;用 `aw_user_me` 记录当前用户 `id/name/role`。
3. 生产实例纪律:调 `aw_system_health` 看 `/api/health` 的 `wiredAgents/activeChannels`,再 `aw_line_list` 与 `aw_channel_list` 看既有资源。**只要实例有活跃作业或未证明为本次全新隔离实例,一律按生产附加模式**:新资源只用 `PROTO-` 前缀的专用测试线(标 `simulated:true`),不改不删既有资源;禁停启宿主、禁杀进程、禁停共享采集总控、禁碰共享模拟器 `4010` 写操作。
4. 文档为 PDF/Word/Excel 时先用 Agent 自带文档工具读取或请用户转 Markdown/CSV(平台不内置办公文档解析)。

### 1. 文档理解与意图澄清(Gate A)

从工况文档提取:工序链 → 点位表(每点:名称/SP 或 PV/协议类型/地址规约/量程 `min,max`/单位/`stepLimit`/采样周期/精度/`holdIntervalMs`)→ 优化或诊断目标与判据 → 约束与联锁 → 频道分工与 Project 依赖关系。
- 逐条对照必问清单提问,产出 `clarifications[]`:`{ no, category: '文档缺口'|'系统必需'|'意图确认', question, answer原文, mapsTo: '具体配置字段' }`。
- 引擎选型说明(问 Gate A⑦ 时如实告知):`mock` = 进程内确定性编排骨架(工具/治理门全真实,编排动作需驱动剧本或人推进,适合先验证骨架);`omp` 等真 harness = 真实 LLM 计划与派发(产能受本机模型可用性与能力约束;用 `aw_harness_list` 探测 `available` 再用 `aw_harness_models` 查可用 `provider/model`)。**无 `clarifications` 记录不得进蓝图。**

### 2. 构建蓝图审签(Gate B)

把五清单完整蓝图呈给用户审签(签字确认后落档保存,作为后续资源核对基准):

| 清单 | 内容 | 核对工具(只读) |
| --- | --- | --- |
| ① 节点表 | 名称/`sp→dcw` 或 `pv→daq`/协议/量程/单位/`stepLimit`(建议 ≤量程/20)/`intervalMs`/`holdIntervalMs`(0 或 ≥60s,建议 120000+)/`decimals`/报警窗 | `aw_dcw_snapshot`(templates/drivers)、`aw_daq_list` |
| ② 模拟方案 | `aw_sim_twin_build` 模式 B `blueprint`(`devices[].signals[]` 含 `kind`/`min`/`max`/`dynamics`;托管影子端口窗口 `4006..4056` 非 4010,缺省自动分配) | `aw_sim_status` |
| ③ 频道清单 | 每频道:场景(`optimize`/`diagnose`/`tuning`)/模板/`harness`/`llm`/绑定矩阵(首绑 `manual`)/插件开关/种子任务 | `aw_channel_template_list`、`aw_harness_list` |
| ④ Project 编组 | 项目名/`objective`/`leaderHarness`/`mode`/`routingPolicy`;成员频道+charter;交付物(`acceptanceCriteria`);工作项依赖链(如 W1 分析→W2 调优→W3 建模 `dependsOn`);验收角色分离方案(谁提交、谁 L1 评审、谁 L2 批准) | `aw_project_blueprints_list` |
| ⑤ 治理档位 | `controlPolicy`/`channelMode`(`production_line_integrated`)/首绑 `manual`/频控与写节拍/测试写范围(仅模拟测试线) | `aw_param_list`(`limits` 剖面核对) |

### 3. 模拟 PLC 协议先行(蓝图批准后;纯 MCP 托管影子)

1. 把清单①映射为模式 B `blueprint`:`devices[].signals[]` 每点 `{ id, name, unit, min, max, decimals, kind: 'sp'|'pv', format?: 'scalar'|'vector'|'image', initial?, dynamics? }`;`sp` 生成可写寄存器/MQTT 命令主题/OPC UA 可写变量/HTTP 写端点,`pv` 生成一阶滞后/因果耦合/有界游走 hook(`vars` 键是信号 `name`)。
2. 调 `aw_sim_twin_build({ mode: 'blueprint', blueprint, autoStart: true, includeExports: true })` 一次完成:纯预检 → 自动拉起隔离托管影子模拟器(nonce+pid 归属自证) → 逐设备创建 → tick 活性自检 → 返回 `exports` 真实 `driverConfig`。
   - **预检零副作用**:任何 `min/max` 缺失、`follows[].sp` 未解析、协议端口越界或冲突都会在写设备前直接报错——按报错修蓝图重调即可。
   - **端口数学无需手算,禁止盲改**:broker 偏移惯例 `18830+(sim-port-4010)×1000`,故工具把托管端口窗口硬限制在 `4006..4056` 且非 `4010`(`port=4060` 会算出 broker `68830` 溢出而被拒)。若指定了 `port` 报占用,去掉 `port` 让工具自动分配空闲端口。
   - 活性 `liveness.pass=false` 时:先停止写入并用 `aw_sim_nodes_list` 双读确认;托管影子只能经 `aw_sim_stop({ port, confirm:true })`(内部强制 nonce+pid 自证,绝不按端口盲杀)停止后再重建。**禁用任何按端口盲杀或未经归属核对的本地脚本 restart 参数**。
   - 需要对某台模拟设备手动置数做演练时,用 `aw_sim_signal_manual({ nodeId, signalId, value, confirm: true, port })`(注意模拟器里 manual 会覆写该信号 strategy 为固定值,验证完需要恢复动力学可用 `aw_sim_signal_strategy` 写回 hook strategy)。
3. 取接入真值:每个信号的 `driver` 与 `driverConfig` 一律从返回的 `exports` 或后续 `aw_sim_export` 取,**永不手抄**;影子 Modbus 寄存器按信号序分配(`40001+i×2`),不接文档原寄存器号。

### 4. 产线供给、验证与多频道锻造(蓝图内执行)

- 连通预检:`aw_daq_test_driver` / `aw_dcw_test_driver` / `aw_mes_test_read` 对 `driverConfig` 逐驱动预检(环回 HTTP 预检若被 SSRF 拒,提示在隔离实例开 `AW_TEST_DRIVER_ALLOW_PRIVATE=1`;预检权限需 admin/editor)。失败的点先修端点不往下走。
- 产线供给:调 `aw_onboarding_provision`:
  - 新测试线传 `lineName: 'PROTO-...'`、`simulated: true`(工具内部建线并标模拟);用户明确指定复用既有专用测试线时才传 `lineId`。
  - `nodes` 数组由清单①+阶段 3 `exports` 组装(`kind: 'daq'|'dcw'`,显式 `driver`、`driverConfig`、`templateRef`、量程、`stepLimit`、`holdIntervalMs`);`productName`/`recipeName`/`recipeParams`(项用 `{ nodeName: "DCW节点名", value, stepLimit }` 指向本批 DCW 节点)建产品与首版配方;`startDaqController` 与 `startLine` 按蓝图治理决定(生产附加模式下开启全局总控前先确认原状态并获得用户同意)。
  - **保存工具返回的 `{ lineId, dcw, daq, productId, recipeId }` 映射**——后续 `$DAQ:名字`、`$DCW:名字`、`$RECIPE` 绑定解析都靠它。
- 单线验收:调 `aw_line_verify({ lineId, mode })`:先 `mode: 'readonly'` 看 V1 数采落库/V4 限界/V5 配方批次/V6 journal;只有确认 `simulated=true` 且用户在蓝图里批准了测试写时才用 `mode: 'test-write', confirmTestWrite: true` 跑 V2 越界拒与 V3 合法写回环(工具内部强制非 `simulated` 线跳过测试写,双重保险)。读返回 `overallPass` 与逐项 `checks`(`fail` 项修后重跑;频控导致的节拍阻塞如实标原因,不绕过)。
- 逐频道锻造(在 Gate B 批准的每个频道上各做一次):优先用组合工具 `aw_channel_forge`(`{ scenario: 'optimize'|'diagnose'|'tuning', templateId?, lineId, provision?, bindings?, plugins?, seedTask?, name? }`——入参字段以工具 Schema 为准;手工等价路径 = `aw_channel_template_list` 选模板 → `aw_channel_template_instantiate` → `aw_channel_line_bind`/`aw_channel_update` → `aw_channel_plugins_put` → `aw_channel_agents` 取成员实例 id → `aw_agent_tool_bind` 绑定 → `aw_task_create` 种子任务)。
  - 场景与治理速查:`diagnose` 用只读档模板(如 line-doctor 零写档,`controlPolicy:'recommendation_only'`,仅绑 `daq` 零写绑定);`tuning` 全部绑定强制 `manual`、`stepLimit` ≤量程/20;`optimize` 用 `hitl_governed` 首绑 `manual`,只有用户明确授权才切 `auto`。
  - 绑定主体 `agentId` 用 `aw_channel_agents` 返回的**成员实例 `id`**(不是模板 agentId);配方授权用 `kind:'recipe', nodeId: recipeId`。
  - `seedTask` 是异步根任务:创建成功只证明已提交,必须用 `aw_task_list({ channelId })` 轮询到明确终态(`COMPLETED` 等),`SUBMITTED`/在飞不算完成。冷启动停滞时先用 `aw_message_send` 向目标频道发送工作消息作 fallback,并把消息对应回执/任务结果单独取证记录,不得把"发了消息"说成"Agent 已完成"。

### 5. Project 编组与依赖链下发(纯 MCP 一等工具)

按蓝图清单④逐步执行(参数名以各工具 inputSchema 为准,先核对必填项):

1. **建项目与编组频道**:
   - `aw_project_create`(`{ name, objective, leaderHarness, mode: 'supervised', routingPolicy: 'technical' }` 等按 Schema)→ 记录 `projectId`。
   - `aw_project_channel_add` 逐个把基础频道绑进项目(`channelId` + `charter` 职责宪章),`aw_project_channels` 核对编组结果。
   - 需要跨组织模板复用时可用 `aw_project_instantiate` 或查 `aw_project_blueprints_list`,但已在 Gate B 审定的显式清单按上述原子工具逐步建,结果最可控。
2. **交付物与工作项依赖链**:
   - `aw_project_deliverable_add`(`name`、`required`、`ownerChannelId`、`acceptanceCriteria`,如 `['artifact_present']`)→ 拿 `deliverableId`(`aw_project_deliverables` 核对)。
   - `aw_project_work_item_add` 按依赖顺序建项:上游先建拿到 `wid`,下游 `dependsOn` 填上游 `wid` 数组(如 W1 分析→W2 调优→W3 建模);`brief` 写清输入、输出与判据,`execBudgetMinutes` 按蓝图给。`aw_project_work_items` 核对依赖图无误。
3. **激活与计划审批门(人类裁决门,不代批)**:
   - `aw_project_lifecycle({ id: projectId, action: 'activate' })` 激活项目(编排循环前提;暂停/恢复/终止用同工具 `action: 'pause'|'resume'|'terminate'` 等 Schema 枚举值)。
   - 若治理要求计划审签:`aw_project_plan_request_approval` 提交 `{version, plan:{facts, steps}}` 后,**owner/admin 计划审批必须由对应权限的人类批准**。查看 `aw_project_approvals`:若当前 MCP 会话用户本身具备批准权限且用户明确指示你代为确认本次计划,才可 `aw_project_approval_decide`;否则停下请用户在界面批准或用其本人会话确认,**绝不冒用他人身份或绕过审批**。平台自身也会拦截自审(`SELF_APPROVAL_FORBIDDEN`)。
4. **工作项派发与观测**:
   - 按依赖顺序调 `aw_project_work_item_dispatch` 派发就绪工作项 → 响应含 `instanceChannelId`(任务实例 Channel,任务级多会话);被 `DEPENDENCY_NOT_READY` 拒绝属**正确的依赖门拦截**(上游未完结/无成果/重试满),不是系统故障——先回去推上游。重试/取消用 `aw_project_work_item_retry` / `aw_project_work_item_cancel`。
   - 轮询 `aw_project_observability` 与 `aw_project_health`/`aw_project_report` 看工作项状态、attempts、成果物化与 `planProgress`;任务级明细配合 `aw_task_list`(注意实例 Channel 的 id 与基础频道 id 区分)。若 `mock` 编排引擎下根任务未推进,记得 `mock` 只有特定剧本(如 `[mock:complex]` 剧本标识)才自动拆子任务保持根任务在飞,骨架验证阶段可由驱动步骤或人推进编排动作。
5. **成果验收链(L1/L2 独立人审;同一人不许自审自批)**:
   - 成果自动物化为 draft 后:提交方调 `aw_project_result_submit`(附 `summary`),查 `aw_project_results` 确认状态;
   - 独立评审人 L1 调 `aw_project_result_review`(`decision: 'reviewed'`),再 `aw_project_result_request_acceptance` 发起验收;
   - 独立负责人 L2 通过 `aw_project_approval_decide` 批准项目验收审批。
   - **身份真实性铁律**:L1 评审与提交不得同一人,L2 批准也需独立 admin/owner(平台强制 `SELF_APPROVAL_FORBIDDEN`)。**当前 MCP 只有一个用户 token 时,绝不自己提交再用同一身份自审自批,也绝不伪造两个身份**:跑到需要另一独立角色时,输出当前成果 id 与待办审批链接/操作说明,明确标注「待独立人工 L1/L2 裁决」并停下等人类完成;本 skill 可以在只读核验人类已完成审批后继续下一步,但必须用 `aw_project_results`/`aw_project_observability` 回读到真实 approved 状态。

**项目内治理与节拍实战坑(实测钉死,排错必查)**:
- **项目内设备写双闸**:需 write_intent(`project_request_write_intent` 是 **lead-only** 宿主工具,经 `aw_agent_tool_invoke` 由项目任务实例 lead 调用发起)→ 产生审批后用 `aw_approvals_list` / `aw_approval_decide` 由 owner 批准 + 下发时 HITL 双闸。
- **意图绑定申请者,由谁申请由谁消费**:`project_request_write_intent` 绑定申请 agent(P0-5)——协作频道的 **lead 必须持写控+配方绑定并亲自执行写**,worker 的绑定服务常规作业;写执行者还须处于「项目来源任务」上下文(实例 lead 天然满足,基础频道 lead 在项目写场景受限)。
- **AML 档位是频道级,任务实例不继承**:训练/优化族工具(`aml_*`/`mpc_optimize` 等)由**基础频道 lead** 在基础频道执行,实例 lead 负责项目任务收口;派发实例仍有会话行/审计/交接价值。
- **四期递进档位参考**(同产线同节点按成熟度换档,用 `aw_twin_profile_patch` + `aw_twin_profile_get` 核对):分析=`line-doctor` 零写只读(无写面)→ 控制=`legacy`/`tuning` 或 generic 优化配方档(绑定 `manual` 触发 HITL)→ 训练=`aml_training` 数据集/训练档(零设备写)→ 自主优化=`aml_optimization` 探索模式(`optimization_explore` 有界步长+可辨识性闸;`dcw` 绑定须 `auto` 否则每次激励挂 HITL,切 `auto` 须用户明确授权)。
- **任务与父单收口规则**:实例内 `complete_task` 工具只吃 `summary`/`deliverable` 字符串;父任务收口要求全部子任务 `COMPLETED` 或 `superseded` 且交付物非空,不齐时平台拒收是正常治理。
- **数据集与写节拍**:数据集需 beat 对齐网格连续覆盖 history+horizon(如 beat 2000ms×40 步≈80s 留 130s 余量)且**已完结批次**(先 `aw_run_close` 或 `aw_line_stop` 再 `aw_line_start`);同规格 10 分钟内重复建数据集触发去重熔断返回既有 ds-id(直接复用勿当失败)。平台在线写相邻 DCW ≥60s、配方试验默认 ≥300s/线(以配置为准);**节拍早拒会消费已批准的 write_intent**,重试前须重新申请并获批——你的轮询驱动必须把「首次被拒(节拍/未就绪)」与「最终失败」分开记录,等待重试做循环,绝不把第一次 429/409 当成永久失败。

### 6. 跑通验收与交接(Gate C)

1. 依赖链按顺序推进至用户批准的范围(全链到项目 `completed` 或止于首项可交付成果);每步用 `aw_project_observability` 与 `aw_project_report` 取证。
2. **证据三面(全部来自本轮 MCP 实机返回)**:
   - 产线面:`aw_line_verify` 报告(V1–V6 各项 verdict 与 skip 原因)+ `aw_daq_samples` 样本抽查 + `aw_daq_export` 或帧检查;
   - 治理写面:`aw_hitl_history` 审批留痕 + `aw_dcw_read` 设备回读 + `aw_dcw_journal` 写审计(区分 `transport-ack` 与回读证实);
   - 编排面:`aw_project_observability` / `aw_project_events` / `aw_project_ledger` 工作项、attempts、成果与审批事件快照。
3. **交接声明(Gate C 输入,不代下投用结论)**:
   - 落袋 id 清单:线/节点/参数映射/产品/配方/频道/成员实例/绑定/项目/交付物/工作项/影子模拟器 `port` 全列出;
   - 绑定矩阵与治理档位:谁绑了哪些节点/配方、`manual`/`auto` 状态与 HITL 策略;
   - 回退路径:按 id 逆序清理顺序与治理回退手段(如 `aw_recipe_revert` `toLastGood` 回退良好版,停止线 `aw_line_stop`,影子实例 `aw_sim_stop` `confirm:true`),删除资源一律需人工确认后 `confirm:true`;
   - **投用复核清单**:物理边界、限界与步幅、HITL 档位、跨用户验收签名完整性、模拟 vs 物理边界声明——交由产线负责人做最终 judge & taste 裁决。模拟孪生证据必须显式标注为模拟器预演证据,不是物理 HIL 验收。

## 验收清单

- [ ] Gate A `clarifications[]` 含用户原文答复且覆盖量程/SP-PV/范围/场景判据/Project 分工/治理档位/引擎选型
- [ ] Gate B 五清单蓝图经用户明确批准后才发生首次写操作;超蓝图新增有补签记录
- [ ] 托管影子在 `4006..4056`(非 4010)运行且活性 `liveness.pass=true`,未触碰共享 4010;`driverConfig` 取自 `exports`/`aw_sim_export` 非手抄
- [ ] `aw_onboarding_provision` id 映射落袋;`aw_line_verify` 模拟线按授权通过(非模拟线测试写全部 skipped);V1 数采有新鲜样本
- [ ] 每频道场景/插件/绑定/首绑 `manual` 符合蓝图;种子任务轮询到终态或 fallback 已单独取证
- [ ] Project 频道/交付物/工作项 `dependsOn` 依赖链核对无误;计划审批经有权人批准(未由 Agent 自批冒充)
- [ ] 成果验收链 L1/L2 由不同身份真实完成并在平台回读到 approved(若缺第二身份已如实标「待独立人工裁决」而未假报完成)
- [ ] Gate C 交接声明含 id 清单/绑定矩阵/HITL 策略/回退路径/投用复核清单;模拟器证据与物理 HIL 边界显式区分
