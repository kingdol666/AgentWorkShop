---
name: aw-node-bind
description: AgentWorkShop 真实场景节点参数绑定 skill。当需要为产线创建写控制(DCW)与数采(DAQ)节点、绑定真实/模拟 PLC 执行点、建立工艺参数映射、配置产品与配方并开跑采集窗时使用。通过内置 MCP 适配插件(Streamable HTTP)或 stdio 工业 MCP 工具执行(共享同一工具面),覆盖从模拟器蓝图取数到写读回环验收的标准化全流程。
---

# AgentWorkShop 真实场景节点参数绑定(MCP 插件适配版)

把一个真实(或模拟器)产线场景接入平台:建产线 → 建 DCW 执行节点 → 建 DAQ 观测节点 → 核对自动生成的参数映射与限界 → 配置产品与配方 → 开跑采集窗 → 写读回环验收 →(可选)授权给 Agent。全程纯 MCP 一等工具可完成,不依赖本地脚本或 `aw_request` 手拼路径。

## MCP 连接与工具命名约定

- 正文中的 `aw_status` 等名字为 MCP 工具原名;外部 harness 若带 `mcp__<服务名>__` 前缀暴露,按前缀后的完整工具名调用。
- 接入方式(两者工具面完全一致,优先用已配置的连接):
  - **内置插件 `mcp-adapter` Streamable HTTP**:`http://127.0.0.1:<port>/mcp`(默认端口 3920,实际以插件面板 `url` 为准);客户端 Bearer 用插件接入令牌(会话内先 `aw_login`)或平台用户 token(`ut-...`,直接透传身份)。
  - **stdio 直连**:MCP 客户端配置 `command: node`、`args: [<包根>/mcp/aw-mcp-server.mjs]`(自动端口发现;`aw mcp` 命令同源)。
- 小上下文模型可选精简连接:在 MCP URL 后追加 `?groups=core,lines,nodes,sim,onboarding`(或所需分组 id 列表),只对该会话生效,不改变全局设置和其它已连会话。

## 前置条件

- **MCP 集成开关已启用**:「系统设置 → MCP 集成 → 启动 MCP 集成」打开(或 MCP 插件面板一键开启 / env `AW_MCP_ENABLED=true`);`aw_status` 返回 `mcpEnabled=false` 时除 `aw_status` 外所有工具被拒,先引导开启,不要绕过。
- 平台实例运行中且已鉴权;涉及建 DCW/DAQ 节点与连通预检的路由要求平台用户具备相应角色(DCW/DAQ 创建与 `driverConfig` 修改为 **admin** 专属;普通 `operate` grant 可改 DAQ 报警限与周期,不能改 `driverConfig`)。
- 场景来源明确:模拟器预设/影子孪生,或真实 PLC 的 Modbus/OPC UA/MQTT/HTTP 地址与寄存器规约。受保护演示线(如既有演示资产)只读参照,非用户明确授权绝不写入或删除。

### 0. 连接检查与现有拓扑盘点

1. `aw_status`:确认 `mcpEnabled === true`;`authed` 为 false 或 `user` 为空时先 `aw_login(email, password)`。实例未初始化管理员时提示走 Web `/setup`,不代注册。
2. 盘点现状:`aw_line_list` 看产线与运行态;`aw_dcw_snapshot` 拿 DCW `nodes/templates/drivers/recipes/products/lines`;`aw_daq_list` 拿 DAQ `nodes/drivers/controller`。复用既有线前先确认无漂移节点,避免盲目叠加。

### 1. 获取执行点规约(禁止手抄 driverConfig)

- **模拟器来源(纯 MCP)**:
  - 看预设蓝图(dry-run 不改现场):`aw_sim_preset_blueprint({ key, simBase? })` 与 `aw_sim_presets_list`。
  - 对正在运行的模拟器设备取接入真值:`aw_sim_export({ nodeId, simBase? })`(或先 `aw_sim_nodes_list` 找设备 id),返回的 `items[]` 里每项带 `signal`、`driver`、`driverConfig`、量程——**平台节点 `driverConfig` 必须从这里逐项对应拷贝**。
  - 模拟器未运行时:用 `aw_sim_start` + `aw_sim_twin_build` 生成隔离托管影子孪生(见 `aw-plc-sim-twin`),或请用户在目标模拟器应用预设后再 `aw_sim_export`。只有目标确为托管影子且用户同意时才用 `aw_sim_preset_apply` 并传 `confirm:true`。
- **真实 PLC 来源**:严格按厂家规约组装 `driverConfig`(modbus-tcp:`host/port/unitId/register/area/dataType/byteOrder`;opcua:`endpoint/nodeId/securityMode`;mqtt:`host/port/topic/jsonPath` 或写侧 `jsonKey/qos`;http:`url/headersJSON/bodyKey`)。字段两可时停下来问用户,不猜。

### 2. 建产线(测试线显式标 simulated)

- `aw_line_create { name, color?, description? }` → 取 `lineId`(返回可能为 `{ line }` 或平铺对象,先取 `line?.id ?? id` 兼容,后续步骤用实际返回字段)。创建接口还支持 `simulated: true`、`controlMode` 等,若 legacy `aw_line_create` 只透传名称/颜色/描述,立即用 `aw_line_update { id: lineId, simulated: true }` 标为模拟测试线(改 `controlMode` 到 `auto` 属于高危升档,平台要求 body `confirm:true` 且仅 admin 可执行)。
- 治理隔离:虚拟预演节点全部落在专用测试线或 `simulated=true` 线,不与物理生产主线混用。

### 3. 连通性预检(全绿才建节点)

对每份候选 `driver` + `driverConfig`:
- 数采类用 `aw_daq_test_driver({ driver, driverConfig })`;写控类用 `aw_dcw_test_driver({ driver, driverConfig })`;若驱动是 `mes-rest` 用 `aw_mes_test_read({ driverConfig })`(接口与权限细节以工具返回为准)。
- 注意 `test-driver` 与建节点权限:预检要求平台用户为 `admin` 或 `editor` 角色;环回 `127.0.0.1` HTTP 预检受服务端 SSRF 保护强制 `allowPrivateHost='false'`,仅隔离测试环境可由管理员在宿主进程设 `AW_TEST_DRIVER_ALLOW_PRIVATE=1` 放行,调用方自填 `allowPrivateHost` 无效。
- 任一预检失败即停:原样回报 `HTTP 400`/超时/拒绝 message,修正 `driverConfig` 后重跑,不带病供给。向量/图像端点若因标量探测不适用预检,记录"未预检,由供给后镜像样本/帧验证覆盖"。

### 4. 建 DCW 执行节点与参数映射

对每个控制点/SP 调 `aw_dcw_create`:
- 参数:`templateRef`(必填,从 `aw_dcw_snapshot` 的 `templates` 选真实 ref,如 `dcw-temp-sp`/`dcw-speed-sp`/`dcw-pressure-sp`)、`name`、`lineId`、**显式 `driver`**(必填显式给;带 `lineId` 时平台拒绝隐式 mock 驱动,但显式写 `mock` 会让平台写入"成功"而真实设备零触达——非 mock 意图绝不填 `mock`!)、`driverConfig`、`unit`、`min`、`max`、`decimals`(量化精度)、`stepLimit`、`holdIntervalMs`、`semantics`。
- **保写周期红线**:`holdIntervalMs` 是保写心跳(周期性重下发设定值刷新 60s 写冷却锚点),**必须 ≥60000 且建议 120000+ ms**;设成 2s 之类会让后续手动/Agent 写入永久 429 被拒。
- **stepLimit 红线**:显式传安全单步上限(建议 ≤ 量程/20,且满足工艺约束);缺省推导可能把步长放大到 2% 量程,供给期必须显式设。
- 节点建成即自动生成同名工艺参数映射。用 `aw_param_list({ lineId, limits: '1' })`(字符串或数字按 Schema 传)核对映射 key、上下限与四层限界剖面;**不要重复为同一节点建第二条映射**。只有"无执行节点的参数映射/access 路径"才用 `aw_param_create`。
- 后续调限界/步幅用 `aw_param_update({ id, min?, max?, stepLimit?, ... })`(参数映射层)或 `aw_dcw_update` 改节点层字段(节点 `min/max/stepLimit/driver/driverConfig` 等仅 admin 可改);四层写入限界为「参数基准 ∩ 产品限界 ∩ 配方窗 ∩ 节点量程」,任一层收紧即生效。

### 5. 建 DAQ 观测节点与启动采集

- 每个观测点/PV 调 `aw_daq_create`:`templateRef`(从 `aw_daq_list` 的 `templates` 选,如 `daq-temp-tc`)、`name`、`lineId`、显式 `driver` 与 `driverConfig`、`unit/min/max/decimals`、`warnLow/warnHigh`(报警线)、`intervalMs`(采样周期,常见 1000~5000ms)、`semantics`(写清物理含义如"…膜厚质量输出",供场景编译 target 词表推断;向量/图像帧节点标明形态且别当标量喂给场景状态)。
- 启动数采:`aw_daq_controller({ action: 'start' })`(可选 `defaultIntervalMs`)。采集总控是内存态,宿主实例重启后须显式拉起;总控未 running 时不采样是设计行为,不是节点坏了。
- 向量/图像帧落库检查用 `aw_daq_frames`(区别于标量 `aw_daq_samples`);数据导出按需用 `aw_daq_export`。

### 6. 产品、配方与开跑(顺序敏感)

1. `aw_product_create({ lineId, name, description? })` → `productId`。
   - **`paramLimits` 顺序坑**:`paramLimits` 的键引用**已存在的工艺参数 key**(由 DCW 节点创建自动生成);节点未建时传 `paramLimits` 会 400「先创建写控节点生成参数面」。正确顺序:先建 DCW/DAQ 节点 → 建产品(先不带 `paramLimits` 亦可)→ 需要收窄产品层限界时用 `aw_product_update({ id: productId, paramLimits })`(只可在平台已有参数基础上收窄)。查产品列表用 `aw_product_list({ lineId })`。
2. `aw_recipe_create`:
   - `{ productId, name, description, params: [{ nodeId, value, min?, max?, stepLimit? }], daqWindows: [{ nodeId, min?, max? }] }`。
   - `params[].nodeId` 填 **DCW 控制节点 id(`dw-...`,不是参数映射 id `pp-...`)**,`daqWindows[].nodeId` 填 **DAQ 数采节点 id(`dn-...`)**;一律用节点 id 不用名字;`stepLimit` 在配方参数上同步显式配置(缺 `stepLimit` 的配方在优化下发期会 fail-closed 报 `EXPLORATION_SAFE_STEP_REQUIRED`)。
   - `description` 是配方元字段,一句话写清目标工况与设定点(如「目标:膜厚 50±2μm;线速 99;模口温度 260℃;来源:节点首绑基线」),方便多目标配方区分。
   - `daqWindows` 是批次内越限报警监控窗,绑定 DAQ 观测节点 id。
3. `aw_line_start({ lineId, recipeId })` 开跑:逐参数下发并返回 `run.results` 回执——**逐条检查回执**,任何一条失败先停查原因,不当作开跑成功。批次查看用 `aw_runs_list`,结束当前批次用 `aw_run_close`(关批次后才形成可供 AML 数据集使用的完结批次)。

### 7. 回环验收(硬性;区分模拟线与物理线)

1. **数采落库**:`aw_daq_samples({ id, limit: 20 })` —— 点序**旧→新,末元素=最新**(窗口截断保留最新段);时间参数是 epoch 毫秒 `from/to`(不是 `fromMs/toMs`,传错名会被静默忽略)。向量/图像用 `aw_daq_frames` 看帧元数据。
2. **写读回环**:`aw_param_write({ id, value })`(工程量纲目标值,改动幅度 ≤ `stepLimit`、相对当前实读值小步;相邻 DCW 写间隔受 60s 治理频控约束,写前先用 `aw_param_read` 取当前值算 delta)→ 等待保持与响应 → `aw_param_read({ id })` 与 `aw_dcw_read({ id: nodeId })` 回读,偏差应在 `decimals` 量化精度内。回读一致还须断言「目标值 ≠ 写前实读值」,排除 7→7 空操作假通过。写审计核对用 `aw_dcw_journal({ lineId, limit: 20 })`。
3. **越界限界负例**:
   - **仅限 `simulated=true` 的隔离模拟测试线**:对参数写一个超量程或超 `stepLimit` 的值,必须被拒(HTTP 400/409,报文点名四层约束层之一或步长门)。被拒是联锁生效的证据,不是故障。
   - **物理产线/未标 simulated 线禁止做越界写与测试写探针**:只读核对 `aw_param_list({ limits: 1 })` 的四层限界剖面与配置值;物理写入只在授权维护窗口由人工批准执行最小步首验。可直接调 `aw_line_verify` 由代码强制该安全门(非 `simulated` 线自动把 V2/V3 标 `skipped`)。
4. 协议无读回能力的点(如 MQTT commandTopic):用独立订阅确认主题的 DAQ 节点做观测回读,平台 ACK 口径为 `transport-ack` 时不冒充 `readback-verified`。

### 8. (可选)授权给频道 Agent

- 获取频道成员实例 id:用 `aw_channel_agents({ id: channelId })`(或先 `aw_channel_list` 选频道);成员对象主键取 `id`(部分版本/接口形态回退看 `agentId`,以列表元素 `role` 匹配 lead/worker)。**必须传频道内实例 id,传全局模板 agent id 会 400 `AGENT_ID_NOT_MEMBER`**。新建剧组才用 `aw_team_provision`;模板实例化频道自带 lead,不要重复 deploy 导致 409 `LEAD_EXISTS`。
- 绑定节点用 `aw_agent_tool_bind({ agentId: 实例id, nodeId, kind: 'dcw'|'daq'|'recipe', mode: 'manual' })`:
  - **首绑一律 `manual`**(逐动作 HITL 审批);`recipe` 绑定时 `nodeId` 放配方 id。查询已有绑定用 `aw_agent_tool_bindings`,改档 `manual→auto` 用 `aw_agent_tool_binding_patch` 且须用户明确授权并传 `confirm: true`。
- 治理验证:首绑 `manual` 后用 `aw_agent_tool_invoke` 调 `dcw_control`/`recipe_propose` 会挂起审批卡;HITL 审批卡用 `aw_hitl_pending` 查询——仅限隔离模拟测试线且在用户授权的测试冒烟语义下才用 `aw_hitl_respond` 裁决,生产卡必须由负责人在界面裁决。

## 治理红线

- `driverConfig` 只来自设备 export/模拟器 export/厂家规约/用户确认,永不手抄寄存器猜测;`secretRef` 打码值(`******`)绝不写回。
- 一切写入走平台写控网关与四层限界/写锁/频控/HITL;DAQ 永不下发;不绕过治理直连 PLC 或改数据库。
- 不重启宿主实例、不杀进程、不改删非本次创建的资源;失败回滚按已记录 id 逆序(先配方、再节点、最后线,删除工具需传 `confirm:true`)。
- `400` 越界被拒、`409` 重名/步长或频控冲突、`401/403` 权限不足是治理与契约信号:先读原始 `message` 定位,禁止靠重试轰炸或切 `auto` 绕过。

## 验收清单

- [ ] `aw_status` 显示 `mcpEnabled=true` 且会话已鉴权;测试线与物理线隔离清晰
- [ ] `driverConfig` 全部取自 `aw_sim_export` 或经用户确认的厂家规约;连通预检全绿(或如实标注向量/图像未预检项)
- [ ] 产线/DCW/DAQ/参数映射/产品/配方 id 全部落袋记录;节点 `driver` 显式非 mock(除非明确 mock 演练)
- [ ] `stepLimit` 显式配置;`holdIntervalMs` 为 0 或 ≥60000(建议 120000+);产品 `paramLimits` 在建节点后设置
- [ ] 数采总控 running 且产线开跑;`line_start` 逐条回执成功;`aw_daq_samples` 窗口内有新鲜样本
- [ ] 写→读回环偏差 ≤ decimals 精度且目标值 ≠ 写前值;模拟线越界写被拒并点名约束层(物理线只读核对限界剖面)
- [ ] (可选授权)成员实例 id 绑定、首绑 `manual`;交付说明列出全部资源 id、绑定矩阵与回滚路径
