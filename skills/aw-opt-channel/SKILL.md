---
name: aw-opt-channel
description: AgentWorkShop 场景优化闭环 Channel 创建 skill。当需要创建带 AML 孪生 profile 的优化频道、组建 lead/worker 剧组并绑定节点工具、跑 exploration 探索闭环、训练 AML 模型并经门禁绑定切到 aml 模式、直至 production 投用时使用。通过内置 MCP 适配插件(Streamable HTTP)或 stdio 工业 MCP 工具执行,覆盖频道模板实例化到双模式闭环验收的标准化流程。
---

# AgentWorkShop 场景优化闭环 Channel 创建(MCP 插件适配版)

从零建一个能跑双模式闭环寻优的频道:优化频道(`aml_optimization` profile)→ 剧组(lead+worker)→ 节点与配方授权 → exploration 探索与配方固化 →(可选)AML 数据集/训练/门禁 → 绑定切 `aml` 模式 → production 投用。全流程纯 MCP 工具完成。

## 试调间隔、等待及复盘

1. 由已绑定的成员查询 `line_context`。确认生效的产线、配方、批次和稳态策略。先查 `tuning_history_query` 和 `param_experience_query`，核对上次动作、回读、目标、反证及环境。严禁把孪生试验直接迁移到生产。
2. 等待下发响应。以 P25 软件孪生为例，至少等 300 秒，再检查最近 120 秒速度极差与漂移、膜厚、张力、成品率和报警。窗口可与等待时间重叠。现场按滞后实测设定。时间未到就给出下次复查时间，结束当前写入尝试。禁止轮询写工具、换会话或改成直接写绕过等待。
3. 换卷、报警、断采、未稳定或上轮未复盘时只读观察。用 `daq_query` 核对同批前后窗、逐点绝对误差与极值，完成 `dcw_judge` 并总结。不得追逐瞬时读数或用均值偏差冒充逐点平均绝对误差。
4. 达标则保持并在不重叠的窗口独立验证。否则只在允许的工艺范围内提出最小必要变更，携带历史回执和记录引用，预登记目标并重新审批。无可信证据就停止探索。稳态门禁只判断是否允许下一轮，不能替代现场联锁、复测和批准。

## MCP 连接与工具命名约定

- 正文的 `aw_channel_list` 等名字为 MCP 工具原名;外部 harness 若显示为 `mcp__<服务名>__` 加工具名,按完整工具名匹配调用。
- 接入任选其一(工具面一致):内置插件 `mcp-adapter` Streamable HTTP(默认 `http://127.0.0.1:3920/mcp`,Bearer 用插件接入令牌或平台用户 token),或 stdio 直连 `aw mcp`(`mcp/aw-mcp-server.mjs`,自动端口发现)。
- 纯 MCP 主路径:频道、绑定、任务、AML 数据/作业、门禁、配方与判定全部走 MCP 工具,不要求本地挂载源码脚本。

## 前置条件

- **MCP 集成开关已启用**:「系统设置 → MCP 集成 → 启动 MCP 集成」打开(或 MCP 插件面板一键开启 / env `AW_MCP_ENABLED=true`)。`aw_status.mcpEnabled=false` 时除 `aw_status` 外所有工具被拒,先引导开启,不绕过。
- 已鉴权:客户端 Bearer 已带有效平台用户 token,或先 `aw_login(email, password)`。实例未初始化管理员先走 Web `/setup`。
- 产线、DCW/DAQ 节点与配方已就绪且治理基线清楚(量程、`stepLimit`、四层限界);没有就先走 `aw-node-bind`。模拟孪生预演先用 `aw-plc-sim-twin` 起隔离影子(避免在物理线上探索)。
- 明确优化目标(PV 目标带/规格限、守卫约束、试验预算)与控制策略 `controlPolicy`(`recommendation_only` 仅建议 / `hitl_governed` 人审治理,缺省推荐 / `bounded_auto` 有界自动,高危须用户明确授权)。

### 0. 连接检查与工具面核对

1. `aw_status` 确认 `mcpEnabled=true`;未鉴权先 `aw_login`。`aw_user_me` 确认当前用户角色与权限。
2. `aw_tools_list` 或 `aw_agent_tools_list`(传目标成员 `agentId` 查成员可用面)核对优化族工具已注册且 `available=true`;若缺工具先查插件启停(`aw_plugin_list` 看 `failures`),不要在工具未注册时硬派任务。

### 1. 创建优化频道(模板路径优先)

**A. 模板路径(推荐,自带场景纪律与工具面)**

1. `aw_channel_template_list` 找内置模板 `chtpl-aml-optimization-default`(工艺优化通道)。
2. `aw_channel_template_instantiate` 参数:`{ id, name, toolProfile: 'aml_optimization', controlPolicy: 'hitl_governed', optimizationMode: 'exploration', lineId?, scene?, objective? }`(具体可传字段以工具 Schema 与模板契约为准)→ 返回 `{ channelId, leadAgentId }`。
   - **场景谱系坑**:若是 hybrid/绑定冻结场景,实例化时必须传冻结的 `scene`(含 `sceneId`/`sceneVersion`/`lineId`/`productId`/`recipeId`),否则 profile 落到模板默认通用场景导致后续 `BINDING_LINE_MISMATCH`。场景三元组 `lineId/productId/recipeId` 必须同属一条线/产品链。
   - **不要重复建 lead**:模板实例化自带 lead(及执行成员),**绝不再对这种频道跑 `aw_team_provision`**(deploy 会 409「channel 已存在 lead」/`LEAD_EXISTS`)。查成员与实例 id 用 `aw_channel_agents({ id: channelId })`(成员主键为 `id`),找 `role === 'worker'` 或对应职责的成员实例。
   - 如需调整频道 LLM、插件或工具白名单:用 `aw_channel_update`(`llm:{provider,model,effort}` 或 `null`)、`aw_channel_plugins_put`、`aw_channel_tools_get`/`aw_channel_tools_put`;查询 LLM 目录用 `aw_harness_list` 与 `aw_harness_models`,成员换模型用 `aw_member_llm_bind`(保留原 config 其它键),成员自定义纪律用 `aw_member_personalization_patch`。

**B. 手工路径(需要自定义剧组且不走模板时,与 A 二选一)**

`aw_channel_create({ name, scenarioPrompt })` 后,需要绑产线与产线模式时用 `aw_channel_update({ id: channelId, channelMode: 'production_line_integrated' })` 与 `aw_channel_line_bind({ id: channelId, lineId })`;再 `aw_team_provision({ channelId, lead: {name, harness, config}, worker: {name, harness, config} })` → 返回 `leadInstanceId`/`workerInstanceId`(频道实例 id)。注意只有 `production_line_integrated` 模式频道才获得产线作用域工业上下文与治理面;`generic` 频道选了 `lineId` 也不等于获得产线工具权限。

### 2. 节点、配方与产线授权(首绑 manual 是治理底线)

- 节点清单从 `aw_dcw_snapshot` 与 `aw_daq_list` 按 `lineId` 过滤;参数映射与四层限界用 `aw_param_list({ lineId, limits: 1 })` 核对 `stepLimit` 已显式设置。
- 绑定成员实例用 `aw_agent_tool_bind({ agentId: 成员实例id, nodeId, kind: 'dcw'|'daq'|'recipe'|'line-recipe', mode: 'manual' })`:
  - `agentId` 必须是**频道成员实例 id**(模板 id 会 400 `AGENT_ID_NOT_MEMBER`);绑定**配方**用 `kind: 'recipe', nodeId: recipeId`(Agent 写配方提议以配方授权为前提;只绑 dcw 不绑 recipe 时某些 `recipe_*` 面不可见)。
  - **首绑 `manual`**:exploration 探索工具(`optimization_explore`)本身有界步长与可辨识性闸,通常可在用户授权后给探索成员配 `auto` 以避免每轮激励都挂 HITL;而常规 DCW 控制与配方下发首绑必须 `manual`,切 `auto` 必须由用户明确授权后用 `aw_agent_tool_binding_patch({ id: 绑定id, mode: 'auto', confirm: true })` 执行并复核联锁/步长/频控/审计仍在。`manual→auto` 传 body `confirm:true` 是平台硬要求。
  - 查已有绑定用 `aw_agent_tool_bindings({ agentId })`,避免重复绑定 409。
- 线域权限:若频道非 admin 属主作业需要 operate grant,用 `aw_permissions_list` 查后用 `aw_permissions_put` 给用户配该线 `operate`(admin 操作;`lineId` 级细查也可用 `aw_line_permissions_get`)。

### 3. 双模式门控负向校验(必做,报错才是对的)

在 `exploration` 且未绑定 AML 模型时,直接调孪生寻优工具验证 fail-closed:
- `aw_agent_tool_invoke({ agentId: 成员实例id, tool: 'mpc_optimize', args: { ... } })` 必须返回业务错误(isError / 明确拒绝文本,如「当前为探索模式:Channel 尚未绑定 AML 模型」或 `EXPLORATION_MODE_NO_MODEL` 类语义)。
- 若未绑定模型却能直接跑 MPC 下发,说明 profile 档位或治理门异常,**停止后续作业**并回报;不要改参数绕过它。
- 用 `aw_twin_profile_get({ channelId })` 记录初始 `optimizationMode='exploration'`、`controlPolicy` 与 `boundModelId=null` 基线。

### 配方试验的证据要求

1. 先读当前配方、现场回读、单位和报警。用 `tuning_history_query` 选择同线、同产品、同配方、同环境、同工况记录。传 `detail="full"`、`limit=5` 查看原始假设和判定窗。用 `param_experience_query` 辅助查证。负例用于排除重复动作，环境不明或不同的记录仅供审计。
2. 试验前固定目标。目标范围型任务给 `recipe_trial` 传 `expected={target_node_id, direction:"band", lower, upper}`、假设及同会话的 `history_lookup_id` 和 `history_record_ids`。只变更工艺许可的参数，附上步长、回退条件与耦合指标。配方冻结基线和实际写前值分开核对。
3. 等待过程稳定，对照短窗、足够长的独立复测和分段误差。查看张力峰值、换卷、膜厚、良率及报警，不拿平均值抵消瞬态风险。卷长用 m，张力用 N。覆盖不全就继续采集。短于采样周期的风险应在控制器锁存。
4. 用 `dcw_judge` 提交原目标节点、同单位 `target_value` 与正的 `target_tolerance`、窗口及证据。开区间以原登记值为准。缺证据保持观察。任何约束失败停止试探，按授权恢复并独立回读。仅有显著变化、keep 或单次达标都不能证明可部署。不得从离散样本外推连续最优区间。

### 4. 探索闭环(exploration)与配方版本化固化

1. **下目标型任务**:`aw_task_create({ channelId, title, parts: [{ text: 任务书 }], mode: 'goal', modeConfig: { goalCriteria: '<PV>连续两轮复测在目标带内,守卫零违例,判定已提交' } })`。任务书纪律:读设备实读值归因 → 机理决策 → 治理链写入(参数/配方窗内,激励步长 ≤ `stepLimit`)→ 等物理响应(τ 级 settle,长等待是工艺要求) → 复测 → 判定;禁止臆造数字。向频道追加工作消息或冷启动唤醒用 `aw_message_send`(向频道发消息),轮询终态用 `aw_task_list({ channelId })`(不把 `SUBMITTED`/在飞当完成)。
2. **旁观与留痕核查**:
   - 实测样本用 `aw_daq_samples` / `aw_daq_frames`(也可 `aw_agent_tool_invoke` 代成员调 `daq_query`),样本点序旧→新,末元素最新。
   - 探索与优化记录用 `aw_optimizations_list`(按 `lineId` 过滤)与 `aw_optimization_get` 看单条详情,写审计看 `aw_dcw_journal`。
   - 配方写提议触发 HITL 时用 `aw_hitl_pending` 查卡;**仅限隔离模拟测试线且在用户授权的测试语义下**才用 `aw_hitl_respond` 裁决——轮询用全局待审队列(整包审批卡可能不挂在发起频道上,只按 `channelId` 过滤会漏卡!);生产审批必须由负责人在界面完成。
   - 判定回填:`aw_optimization_judge({ id, verdict: 'keep'|'rollback'|'uncertain', reason })`;`rollback` 会触发平台双人复核审批链,属正常治理。注意单步回读一致不等于步进有效(须有目标值 ≠ 写前值的证据)。
3. **保存最佳配方(每个优化目标一份,先版本化收敛参数再标良好批次——顺序不可反)**:
   - 平台语义:**`mark-good` 固化的是批次起点快照,试验过程中改的参数不会自动进良好版**!所以正确顺序是:
     a) 先 `aw_recipe_update({ id: recipeId, description: '<目标+收敛关键设定点+日期>', params: [收敛后参数绑定] })`(params 变更自动版本化入史;`aw_recipe_versions` 可查版本史);
     b) 再 `aw_recipe_mark_good({ id: recipeId, runId: 收敛批次id })` 标记 `lastGoodRunId`(回退基准目标)。
     若目标是另存独立配方供多目标并存,则先 `aw_recipe_create` 带收敛 params 与目标 description 创建新配方,再对该配方 `mark-good`。
   - 用 `aw_recipe_list({ productId })` 核对不同目标对应不同 `description` 的配方且 params 与目标一致,不出现「三个目标共用一套参数」。
   - 回退基准恢复可用 `aw_recipe_revert`(`toLastGood: true` 或指定 `version`,附 `reason`)或 `aw_recipe_rollback_good`;投用与自动化升档由产线负责人在界面裁决。

### 5. 升级 AML 模式(可选,证据齐全且门禁全过才做)

1. **训练环境/数据前置**:
   - 数据集构建需要 beat 对齐网格在 history+horizon 上连续覆盖(留足余量,如 beat 2000ms×40 步≈80s 数据,窗口留 130s+)且必须是**已完结批次**(先关当前 run/开新批次,如 `aw_line_stop` 后 `aw_line_start` 或 `aw_run_close`);同规格 10 分钟内重复构建会触发去重熔断直接返回既有 ds-id(设计行为,直接复用勿当失败)。
   - 帧节点(向量/图像)与无回读镜像的裸 DCW 不要直接当控制/状态标量列;数据集 `control` 角色取数采节点(SP 回读镜像),若场景 spec 控制变量绑的是 DCW 节点 id,须把 spec 控制量 nodeId 重映射到对应 DAQ 镜像节点并同步重写方程引用,否则按 nodeId 对齐会出现全列 MISSING→物理 NaN。
   - 建数据集用 `aw_aml_dataset_create`(字段以 Schema 为准,如 `lineId/productId/recipeId/nodes:[{nodeId, role:'control'|'target'|'feature'}]` 等),用 `aw_aml_dataset_get` 与 `aw_aml_dataset_preview` 核对质量报告(覆盖率/缺口门/manifest),再用 `aw_aml_datasets` 复查在册。
2. **训练与晋升门禁**:
   - 用 `aw_aml_job_create` 提交训练作业(如 hybrid residual 灰箱作业,参数按工具 Schema,可附 `physicsSpec`),轮询 `aw_aml_job_get({ id })` 与 `aw_aml_job_logs` 到明确终态(失败读日志定位,不盲目 retry;确需重试用 `aw_aml_job_retry`)。也可走训练计划 `aw_aml_training_plans` 查询或 `aw_aml_overview` 看 AML 总览。
   - `aw_model_promote({ id, toStage: 'shadow' })` 晋升影子;用 `aw_agent_tool_invoke` 调 `twin_gate_evaluate` 过模型门禁(谱系一致/UQ 不确定度覆盖/OOD/物理判据),并用 `aw_aml_model_get` 查模型详情与门禁摘要。
   - 小样本 stage-A 物理参数标定易退化:锁定物理系数(`min=max` 固定系数,只放开时间常数 τ 等可辨识参数);G1/G2 门禁不过或 VirtualTrial UQ 缺失→OOD 拒签是 fail-closed 安全设计,如实报告不硬推。
3. **绑定切 aml 模式**:`aw_twin_profile_patch({ channelId, boundModelId: '<模型id>' })` —— 绑定即自动 `exploration→aml`;谱系不一致或门禁未过会 409 拒绝(**fail-closed 是保护,如实报告,绝不绕过**);解绑传 `boundModelId: null` 自动回落 `exploration`。用 `aw_twin_profile_get` 确认 `optimizationMode === 'aml'` 且 `boundModelId` 符合预期。
4. **生产投用**:`aw_model_promote({ id, toStage: 'production' })`(平台会做 ONNX 深检);复测 PV 在带内且留痕完整后,是否切 `bounded_auto` 由用户/产线负责人明确裁决,Agent 不得自行升档。

### 6. 本体先验与复合验收(有已发布本体时)

- 用 `ontology_scene_inspect({ lineId })` 与 `aw_ontology_list({ lineId })` 查看目标线已发布本体(只读);发布过本体时 Profile 可携带本体先验耦合进训练与约束面,`aw_agent_tool_invoke` 调优化/互审工具后的 crosscheck 留痕与 `aw_optimizations_list` 台账用于核对「模型声称有效应但本体无因果路径」的拦截证据。
- 本地源码模式可选验收脚本(仅当 cwd 为 AWS 仓库且有 shell 时运行,纯 MCP 模式跳过):
  ```bash
  npx tsx --tsconfig .nuxt/tsconfig.server.json scripts/e2e-model-loop-live.mjs
  npx tsx --tsconfig .nuxt/tsconfig.server.json scripts/e2e-ontology-live.mjs
  ```
  脚本结果只作本地补充证据,不替代上面 MCP 实机查询回包;外部依赖或环境未覆盖项如实标注。

## 治理红线

- 写入只经治理链(四层限界 + 频控 + HITL + 优化留痕);绝不直写 PLC 或改库,绝不为了跑通而把治理档位偷偷切 `auto`/`bounded_auto`。
- 模型未过门禁不绑定;409 谱系/门禁拒绝是保护不是障碍。`hitl_governed` 下审批等待(最长约 180s)是正常流程,禁止催促、并发轰炸或开多个重复提案(配方单飞互斥会拒重复提案)。
- 数据集与试验节拍尊重平台频控(相邻 DCW 写 ≥60s、配方试验默认 ≥300s/线,以平台实时配置为准);早拒可能消费 write_intent 或配额,重试前先读原始 message。
- 投用裁决属于产线负责人;模拟孪生上的闭环 PASS 不宣称物理产线 HIL 收益或安全认证。

## 验收清单

- [ ] `aw_status.mcpEnabled=true` 且会话已鉴权;频道 `toolProfile='aml_optimization'`,初始 `optimizationMode='exploration'`
- [ ] 成员实例 id 绑定正确(非模板 id);配方/节点绑定矩阵明确,首绑 `manual`(切 `auto` 有用户明确授权记录)
- [ ] exploration 未绑模型时 `mpc_optimize` fail-closed 负向断言通过
- [ ] 探索轮次有样本、优化记录与判定回填;任务 `aw_task_list` 到 COMPLETED 且 goalCriteria 达成
- [ ] 最佳配方按「先 `aw_recipe_update` 版本化收敛参数 → 后 `mark-good`」固化,多目标配方 `description` 可区分
- [ ] (若升级 AML)数据集完结批次与 beat 网格合格;shadow/production 门禁通过后才绑定;`aw_twin_profile_get` 显示 `mode='aml'` 且 `boundModelId` 正确;未授权不切 `bounded_auto`
- [ ] 工具注册面 `available=true`;有已发布本体时本体先验与 crosscheck 留痕可查
