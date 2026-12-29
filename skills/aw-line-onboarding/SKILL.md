---
name: aw-line-onboarding
description: AgentWorkShop 产线接入与作业频道锻造 skill。当用户给出 MES API 文档、PLC 协议接入文档或产线背景资料,需要自动接入产线(建线/建节点/设上下限/连通性测试)、创建配方并绑定 Agent、按作业场景(闭环优化找工艺区间/纯数据分析诊断/工艺稳定性微调)自动创建最佳适配频道时使用。触发词:接入产线、MES 接入、PLC 接入、新产线上线、建作业频道、闭环优化频道、诊断频道。支持内置 MCP 适配插件与 stdio MCP 纯工具接入。不适用于:单节点绑定细节深潜(见 aw-node-bind)与 AML 训练双模式闭环深潜(见 aw-opt-channel)。
---

# AgentWorkShop 产线接入与作业频道锻造(MCP 插件适配版)

从文档或口述规约到「可作业的频道」:**点位与量程提炼 → 澄清确认 → 连通性预检 → 产线供给(线+DAQ/DCW 节点+限界+配方)→ 场景化频道锻造 → V1–V6 验收 → 交接或真实割接**。

分工铁律:**你(外部 Agent)负责读文档、选场景、按规约与 export 组装 `driverConfig`;所有平台与模拟器读写一律优先走 MCP 一等工具/组合工具(`aw_*`),纯 MCP 模式不需要仓库本地脚本**。

## MCP 连接与工具命名约定

- 正文的 `aw_status` 等名字是 MCP 工具原名;外部 harness 带 `mcp__<服务名>__` 前缀时按完整工具名调用。
- 两种等价连接:内置插件 `mcp-adapter` Streamable HTTP(默认 `http://127.0.0.1:3920/mcp`,Bearer 用插件接入令牌或平台用户 token `ut-...`)或 stdio `aw mcp`(`mcp/aw-mcp-server.mjs` 端口自发现)。工具面完全一致。

- 小上下文模型可选精简连接:在 MCP URL 后追加 `?groups=core,lines,nodes,sim,onboarding`(或所需分组 id 列表),只对该会话生效,不改变全局设置和其它已连会话。

## 对产线负责的两条铁律(高于一切步骤)

1. **不确定必问,禁止猜测**:缺字段或两可决策停下来问用户——必问:①量程/单位/`stepLimit` 缺失(直接关系四层限界安全);②SP(可写 DCW)/PV(只读 DAQ) 判定不明;③MES 认证方式与凭据归属(`bearer/header/none`、`secretRef` 归属,禁止明文乱塞);④场景目标(找区间?诊断?微调?判据是什么);⑤治理档位(首绑一律 `manual`,用户明确要求才 `auto`);⑥执行引擎与模型(用 `aw_harness_list`/`aw_harness_models` 给真实可选值)。
2. **测试线自动裁决,投用由负责人裁决**:测试写、越界探针与自动 HITL 冒烟裁决**只允许在 `simulated: true` 的隔离测试线**进行,即便通过也只证明模拟链路;真实设备任何写入必须经授权维护窗口和人工审批。**投用必须由产线负责人在界面 judge & taste 裁决**,本 skill 只交付到"可投用"并附复核清单。

## 生产实例纪律(高于执行方式)

- 运行中的实例一律按生产对待:禁重启宿主、禁杀进程、禁同端口/同 home 再启实例、禁擅自停/启全局 DAQ 总控或停启既有产线。本地可选预检脚本仅在 AWS 源码仓库内使用:
  ```bash
  node scripts/onboarding/preflight.mjs --json
  ```
- 纯 MCP 预检用 `aw_status` + `aw_system_health`(看 `/api/health` 的 `activeChannels/wiredAgents`) + `aw_line_list` + `aw_channel_list` 判断负载。
- 配置作业用**命名空间隔离**:专用测试线(`PROTO-` 前缀或明确测试名,`simulated: true`)+ 本次创建 id 清单;不改不删既有资源。受保护演示线(如既有 `ln-d7e0a2a2` 及其节点/配方/批次)**只读参照,绝不写入或删除**。
- 环回/内网 `test-driver` 预检受 SSRF 强制 `allowPrivateHost=false` 约束;隔离测试实例可由宿主 env `AW_TEST_DRIVER_ALLOW_PRIVATE=1` 放行,调用方在 `driverConfig` 里自填无效。

## 前置条件

- **MCP 集成开关已启用**:Web「系统设置 → MCP 集成 → 启动 MCP 集成」打开(或 MCP 插件面板一键开启 / env `AW_MCP_ENABLED=true`);`aw_status` 的 `mcpEnabled=false` 时除 `aw_status` 外工具全拒,先引导开启,不绕过。
- 已鉴权:Bearer 带有效平台用户 token 自动带身份;接入令牌模式未配服务账号时先 `aw_login`。实例未初始化管理员引导走 `/setup`(首注册即 admin),MCP 不代注册。
- 文档格式:平台不内置 PDF/Word/Excel 解析;先用 Agent 自带工具读取或请用户转 Markdown/CSV/JSON。

### 0. 连接检查

调 `aw_status` 确认 `mcpEnabled=true` 并记录 `base`/`mcpUrl`;未鉴权先 `aw_login`;用 `aw_user_me` 记录角色(建节点/`test-driver` 需 admin/editor,改 `driverConfig` 需 admin)。查非本次运行实例干扰项(锁文件旧进程等)只读处理,绝不删锁或杀进程。

### 1. 输入识别与点位提取(每驱动字段只来自文档/export/确认)

| 资料类型 | 驱动选择 | 提取要点(必需字段) |
| --- | --- | --- |
| Modbus 寄存器表 | `modbus-tcp` / `modbus-rtu` | `host, port(502), unitId(1), register, area(holding), dataType, byteOrder`;量程→`min/max`,精度→`decimals` |
| OPC UA 节点表 | `opcua` | `endpoint, nodeId(ns=;s=…), securityMode` |
| MQTT 主题表 | `mqtt` | `host, port(1883), topic`;读 `jsonPath`(同报文多字段 `fields`),写 `jsonKey`/`jsonTemplate`+`qos` |
| HTTP 轮询 | `http` | `url, headersJSON, jsonPath`;写侧只发 POST、回读顶层 `bodyKey`;向量/图像形态看模板 `signalKind` |
| MES REST | `mes-rest`(直取)或 `http`(镜像) | 直取:`baseUrl, authType(bearer/header/none), secretRef` + JSON 字符串 `readMap/writeMap/historyMap`;镜像:数采 `http` 定时拉最新值入库 |

同时提取:工程量程 `min/max`、`stepLimit`(建议 ≤量程/20)、`intervalMs`(1~5s 常见)、`holdIntervalMs`(0 或 ≥120000,详见下)。字段不全先列「待补点位/澄清清单」问用户,不手抄猜测。协议驱动字段以 `aw_daq_list` 的 `drivers` 与 `aw_dcw_snapshot` 的 `drivers` 实时返回为准;复杂协议匹配与插件兜底详见姊妹技能 `aw-protocol-onboarding`。

**驱动高危语义(实测踩坑)**:
- `holdIntervalMs` 是**保写心跳**(周期重发设定值刷新 60s 写冷却锚点),设 <60s 会让手动/治理写永久 429;「变更间隔 ≥N」映射为 `holdIntervalMs: 0` 或 `≥120000` 并向用户说明。
- **无 `stepLimit` 供给会按 `max(10^-decimals, 2% 量程)` 推导**(不是安全 fail-closed);供给期必须显式给 `stepLimit`。
- 节点 `driver` 必须显式传:漏 `driver` 会落默认 mock——mock 写入"成功"且 journal 有痕但真实设备零触达,交付前必须做「配方 | 设备 | 镜像回读」三方对照防 mock 假接。
- `mes-rest` 的 `readMap/writeMap/historyMap` 在 `driverConfig` 里必须是 **JSON 字符串**(`JSON.stringify` 结果,对象会变 `"[object Object]"` 报错);分页 `historyMap` 必配 `response.nextCursorPath`,时间段/游标由平台注入(`from/to` ISO),`valuePath` 写行内路径;`requestHook` 注入动态参数(如 `param.interval`)。大窗 ≤7 天、`max_rows≤5000`,行级原文走数据集不灌对话。
- 凭据零明文:`secretRef` 配 env 链(`AW_MES_<REF大写折叠>_TOKEN`)或平台密钥托管(`aw_mes_secrets_list` 查引用,`aw_mes_secret_put` 传 `{ ref, value }` 写入);节点视图里 `secretRef` 是 `******` 掩码,PATCH 时显式给真值或不带该字段,绝不回写掩码。
- `mes-test-read` 只覆盖 `readMap` 现值面;`historyMap`-only 节点的连通验收须做一次真实取数(`aw_agent_tool_invoke` 代成员调 `mes_fetch` 或供给后验证),`mes_fetch` 时间参数是 `from/to` ISO 字符串。
- history-only mes 节点的 Agent 取数授权:**授权配方**把 mes 节点列为 params(不实际下发),再给 Agent 绑 `kind:'recipe'`(配方 id);旧 `kind='dcw'` 绑定已废弃(`BINDING_KIND_DEPRECATED`)。

### 2. 连通性验证(未全绿不供给)

- 逐驱动调 MCP 预检:DAQ 类 `aw_daq_test_driver({ driver, driverConfig })`、DCW 类 `aw_dcw_test_driver({ driver, driverConfig })`、MES 现值 `aw_mes_test_read({ driverConfig })`。
- 任一失败即停:原样回报 `message`(超时/拒绝/404/SSRF 拒),修正 `driverConfig` 后重跑。vector/image 端点若 `test-driver` 标量探测不适用,如实记「未预检,供给后由镜像帧验证覆盖」。
- **无真实设备可连时先建虚拟预演孪生**:走 `aw-plc-sim-twin` 的 `aw_sim_twin_build`(模式 B 蓝图或模式 A 既有线)自动拉起托管影子(端口 `4006..4056` 非 4010,nonce 自证)并取 `exports` 的 `driverConfig`;**禁用整包替换型预设**(`film-line/cast-film-physics/biax-line`)做共存试验;内置增量预设只作只读蓝图参考(`aw_sim_preset_blueprint`)。

### 3. 产线供给(线 + 节点 + 限界 + 配方,纯 MCP)

**首选组合工具 `aw_onboarding_provision`**(幂等复用与顺序由代码保证):
- 传 `lineName` + `simulated: true`(或用户明确指定的专用测试 `lineId`),`nodes` 数组每项 `{ name, kind: 'daq'|'dcw', templateRef, driver, driverConfig, unit, min, max, decimals, stepLimit, intervalMs, holdIntervalMs, warnLow, warnHigh, semantics }`,可选 `productName`/`recipeName`/`recipeParams`(项形如 `{ nodeName: "DCW节点名", value, min?, max?, stepLimit? }`,工具自动把 `nodeName` 映射为 DCW 控制节点 id `dw-...`)/`daqWindows`。节点 `name`/`kind`/`driver` 必填,`templateRef` 显式给最稳(不给时工具按单位+名称在模板目录唯一匹配,歧义报错不瞎猜)。注意平台配方里 `recipe.params[].nodeId` 是 DCW id(`dw-`),`daqWindows[].nodeId` 才是 DAQ id(`dn-`)。
- 供给后自动启动数采总控由参数控制(生产附加模式下先确认总控原状态,原未运行须先问用户再开);`startLine` 默认不自动开线时由下一步显式控制。
- **保存返回摘要 `{ lineId, dcw, daq, productId, recipeId }`**(节点名→id 映射供阶段 4 `$DAQ:名字` 等引用解析)。

**精细分步等价路径**(定位问题或需要逐点控制时):
`aw_line_create` + `aw_line_update({ id, simulated: true })` → `aw_dcw_create`(`templateRef`/`driver`/`driverConfig`/`min`/`max`/`decimals`/`stepLimit`/`holdIntervalMs` 全显式;节点创建自动生成同名参数映射,用 `aw_param_list({ lineId, limits: 1 })` 核对,勿重复建映射)与 `aw_daq_create`(写清 `semantics` 如"…质量输出";向量/图像模板 `signalKind` 匹配) → `aw_param_update` 微调映射限界 → `aw_product_create` → `aw_recipe_create` → `aw_daq_controller({ action: 'start' })`。
- **产品 `paramLimits` 顺序坑**:`paramLimits` 键必须是已存在的参数 key(节点建完才有),空线先传会 400;节点未建时先建产品不带 `paramLimits`,节点建成后再 `aw_product_update` 收窄。
- **自定义 DAQ 模板**:`POST /api/workshop/daq/templates` 类接口若用 `aw_request` 建模板,注意 `unit` 必填、注册表会忽略传入 key 生成新 key(`ct-*`),必须用**返回的 key** 拼 `daq-<key>` 作 `templateRef`(优先从 `aw_daq_list` 的 `templates` 直接选现成模板)。

### 4. 场景化频道锻造(按场景选最佳适配)

**首选组合工具 `aw_channel_forge`**(模板实例化→插件开关→绑定→线域授权→种子任务一条龙;入参字段以工具 Schema 为准,`scenario` 取 `optimize|diagnose|tuning`,`provision` 传阶段 3 摘要,新建频道必须给 `name`;`provision` 传阶段 3 返回摘要,`bindings` 每项用 `{ memberRole: "lead"|"worker"|"worker:N", target: "$RECIPE" 或 "$DCW:名字" 或 "$DAQ:名字" 或 "$PARAM:key", nodeKind: "recipe"|"dcw"|"daq", mode: "manual" }`,内部解析为真实 id 并按幂等查重)。

场景决策矩阵:

| `scenario` | 适用工况 | 模板倾向(以 `aw_channel_template_list` 实存在册为准) | 治理档位 `controlPolicy` | Agent 绑定 | 种子任务与 KPI 要点 |
| --- | --- | --- | --- | --- | --- |
| `optimize` | 闭环优化找工艺区间:目标带明确、允许试验 | 通用优化类模板(`chtpl-generic-optimize-default` 等) | `hitl_governed` | 执行角色绑配方 `kind:'recipe'` 首绑 `manual`;分析角色绑 `daq` 只读 | 基线建档 → 带硬安全限与预算寻优设计/回灌循环 → 外推点走 HITL → 收敛后按 `aw-opt-channel` 版本化固化配方;KPI:指标入带且重复稳定、预算不超、约束零违例 |
| `diagnose` | 纯数据分析诊断:只读零写 | 线医生只读档(如 `chtpl-line-doctor-default`) | `recommendation_only` | **仅绑 `daq` 只读,零 dcw/recipe 写绑定** | 拉时窗数据 → 初筛异常 → 窗口批筛与历史案例检索 → 出根因报告(含数据证据与置信口径);零写故无工艺误动风险 |
| `tuning` | 工艺稳定性微调:规格边缘抖动 | 通用优化类模板 | `hitl_governed` | **全部强制 `manual`**,`step` ≤量程/20 | 基线 → 单变量小步激励(settle ≥60s)→ 读 Δ 判向 → 劣化即回退;KPI:均值向规格中心收敛、方差不放大、连续反向即停并升级人工 |

**手工逐点等价路径**:`aw_channel_template_instantiate`(`id`, `name`, `toolProfile`/`controlPolicy` 按模板与场景;注意 `hybrid_twin` 等需冻结 `scene` 时必须传完整 `scene` 否则 `BINDING_LINE_MISMATCH`,不填 `lineId` 绑定时用 `aw_channel_line_bind`)→ `aw_channel_plugins_put`(`plugins: [{name, enabled}]` 团队级插件开关;按需含诊断/知识桥插件,`aw_plugin_list` 先核对插件已启用装载)→ `aw_channel_agents` 取成员实例 `id`(主键可能是 `id` 或 `agentId` 双兼容取值)→ `aw_agent_tool_bind`(`agentId` 为成员实例 id,首绑 `manual`)→ `aw_task_create` 种子任务。

**种子任务观测纪律**:`seedTask` 是异步根任务,API 成功 ≠ Agent 已执行;用 `aw_task_list({ channelId })` 轮询到明确终态(`SUBMITTED`/在飞不算完成)。冷启动未推进先报告未执行,再可用 `aw_message_send` 向目标频道发工作消息作 fallback,并单独记录该消息对应任务/回执结果。若工具未推进先查 `aw_tools_list` 与频道工具策略 `aw_channel_tools_get` 确认相关工具 `available=true`(被 Channel `selected` 白名单排除的工具即使引擎缓存也调不动)。

### 5. 验收(未全绿不宣告完成)

**纯 MCP 主路径:调 `aw_line_verify`**(`{ lineId, mode: 'readonly' | 'test-write', confirmTestWrite?: boolean }`),逐项核对返回 `checks`(V1–V6)与 `overallPass`:
- **V1 数采落库**:本线 DAQ 在窗口内有真实样本(等价抽查 `aw_daq_samples`,注意窗口参数是 epoch ms `from/to`,传 `fromMs/toMs` 会被静默忽略);MES `historyMap`-only 节点不在 V1 数采面,须另做 `mes_fetch` 30 分钟窗口实测取数(经 `aw_agent_tool_invoke` 代绑定成员调用并断言非错且有行数)补验。
- **V2 越界写拒** 与 **V3 合法写回环**:`aw_line_verify` 代码强制只有 `simulated=true` 且 `mode='test-write'` + `confirmTestWrite:true` 才执行,否则自动 `skipped`——物理/未标模拟线**绝不强跑这两项**,改只读核对四层限界 `aw_param_list({ lineId, limits: 1 })` 与 `aw_param_read`。
  - 写步进先读 `stepLimit` 定 delta(激励步长 ≤ `stepLimit`,超限被 409 拒是治理正确行为);平台相邻 DCW 写频控 ≥60s 会拒太密的写,遇频控被拒如实记录节拍原因,不绕门。
  - 无回读能力的协议(如 MQTT 命令主题):记录 ACK 口径 `transport-ack`(broker 受理不冒充设备证实),用独立观测 DAQ 节点样本验证物理量跟随到目标值。
- **V4 配方与参数映射**:配方在册(`aw_recipe_list` / `aw_recipe_versions`),参数引用节点 id 正确(传名字会报「节点已删除」误导错)。
- **V5 频道与插件生效**:用 `aw_channel_get`、`aw_channel_agents`、`aw_channel_plugins_get`、`aw_channel_line_bind` 对应读取接口核对绑线、成员与插件开关符合场景矩阵。
- **V6 受保护资产零扰动与写审计基线**:核对受保护演示线/既有节点未被本次改动(journal/审计锚点;若做 journal 基线比对,**切换前基线必须非空**,空集不能当保护通过!);本次写审计查 `aw_dcw_journal`。
- **业务场景抽真(可选但有价值)**:
  - IDD/诊断工具(场景启用诊断插件且管理员开了 `results_enabled` 时):用 `aw_agent_tool_invoke` 代成员调 `diag_results`(支持 `q/intent/category/tag/scene/harness/min_score/sort/limit/offset/brief` 过滤)与 `diag_result_get`;`diag_result_annotate` 是 lead-only + 属主校验,worker 调被拒是正确权限行为。结果库默认关,开启属管理员数据边界决策。
  - 本体邻接:目标线已发布本体时用 `ontology_scene_inspect` 或 `aw_agent_tool_invoke` 调 `ontology_node_neighbors`(`entityKey`/`hops` 1–3/`direction` `both|out|in`)核对 `nodes/edges/hop/orientation` 结构化返回。
- **本地可选一键脚本**(仅当 cwd 是 AWS 源码仓库且用户批准本地脚本副作用时;副作用包括改线/建节点/启动总控,V2/V3 写测试):
  ```bash
  node scripts/onboarding/onboard.mjs <统一配置.json> --skip-connectivity
  node scripts/onboarding/verify-line.mjs <配置.json>
  ```
  本地脚本路径与纯 MCP 路径二选一,不要两边重复建资源导致重名或重复下发。

### 6. 治理红线与回滚

- `driverConfig` 只来自文档/设备 export/用户确认;缺失必问;`secretRef` 零明文。
- 首绑 `manual` 强制逐动作审批;`recipe_propose` 始终建审批卡,`line_start/line_stop` 始终走 HITL;`recipe` 下发间隔频控(`opIntervalMs` 缺省 60s)锚点是**审批时刻**,未批准不计时;切 `auto` 须用户明确确认后复核联锁/步长/运行门/频控/审计仍生效(`aw_agent_tool_binding_patch` 带 `confirm:true`)。
- 不碰受保护演示线与既有资源;删除/回滚只针对本次创建的 id 清单,**按逆序**:先解绑(`aw_agent_tool_unbind`/`aw_agent_tool_bindings` 查 id)→ 删配方(`aw_recipe_delete`)/产品(`aw_product_delete`)→ 删节点(`aw_daq_delete`/`aw_dcw_delete`)→ 频道(`aw_channel_delete`)→ 线(`aw_line_delete`,非必要不带 `purge`),删除类工具全部要求显式 `confirm: true`。
- 量程类失败发生在写入期四层限界时,保留联锁 400 报文作证据,不做破坏性回滚。

### 7. 割接真实设备(虚拟预演 → 落地)

标准路径 = **模拟孪生预演跑通 → 停线 → 备份绑定/治理快照 → 替换端点 → 开新批次/同步配方基线 → 六步放行**(详细六步表见 `aw-protocol-onboarding` 第 7 节,核心步骤如下):

1. 割接前先 `aw_line_stop`(注意 HITL 治理)并保存 `aw_dcw_snapshot`、`aw_param_list({ limits: 1 })` 与旧 `driverConfig` 快照;检查并清理旧保写心跳(换设备/换线前把不再用的旧节点 `holdIntervalMs` 缴械为 0/null,防旧节点周期重写覆盖新配方)。
2. 真实端点预检全绿(第 2 步同样工具,真实网络可达);只读浸泡 ≥30min(仅 PV/DAQ)确认量纲/噪声/漂移正常;`secretRef` 用真值或不动该字段。
3. 授权维护窗口内由人工批准做**单点最小步首验**(`aw_param_write` ≤`stepLimit` 小步,基于设备实读值不是配方存储旧值),核对「设定 | 设备回读 `aw_dcw_read` | 镜像 `aw_daq_samples`」三方一致且目标值 ≠ 写前值。
4. 其余节点用 `aw_daq_update` / `aw_dcw_update` **只换 `driverConfig` 端点**(治理限界/`stepLimit`/绑定/配方零改动,不重建节点);注意 `driver`/`driverConfig` PATCH 需要 admin 角色;视图打码字段不要盲传。
5. 真实端点只读采集与导出核对通过;**虚拟与真实样本无 environment 列,记录割接时间窗与新批次 id**,分析时按窗口排除虚拟段;不在旧批次上直接换端点混写。
6. 输出割接清单(端点与凭据变更、首验三方记录、回滚到旧 `driverConfig` 的步骤),**投用由产线负责人在界面裁决**。

## 验收清单

- [ ] `aw_status.mcpEnabled=true` 且鉴权有效;预检按生产附加纪律执行(零重启/零杀进程/未误碰共享实例或共享 4010)
- [ ] 连通预检全绿(未预检的向量/图像项如实标注并在镜像帧验证覆盖);测试线 `simulated=true` 标识明确
- [ ] 产线/节点/参数/产品/配方 id 摘要落袋;`stepLimit` 显式配置、`driver` 显式非误 mock、`holdIntervalMs` 未饿死写闸;产品 `paramLimits` 在建节点后设置
- [ ] `aw_line_verify` 按线类型执行:模拟测试线授权项通过,物理线测试写全部 skipped 且只读限界核对通过;V6 保护线零扰动且 journal 基线非空
- [ ] 频道场景(`optimize/diagnose/tuning`)与治理档位/绑定矩阵/插件开关匹配;种子任务观察到明确终态或 fallback 单独取证
- [ ] MES 接入时:Map 字段 JSON 字符串化、`nextCursorPath` 已配、`secretRef` 未写掩码、history-only 授权配方绑定生效且实测取数通过
- [ ] 工具注册面 `aw_tools_list` 所需工具 `available=true`;诊断结果库(如启用)与本体邻接抽查有真实回包
- [ ] 交付说明含:新建/复用清单、绑定矩阵、HITL 策略、逆序回滚路径与投用复核清单;投用裁决交产线负责人
