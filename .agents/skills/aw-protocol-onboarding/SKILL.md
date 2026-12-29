---
name: aw-protocol-onboarding
description: AgentWorkShop 协议与异构数据接入 skill。当用户给出厂家接口文档、MQTT/Modbus/OPC UA/MES REST/串口协议说明,需要在已运行实例上自动生成数采/写控节点配置、用模拟端点跑通镜像采集、验证入库与导出,并在协议或数据类型不支持时开发插件适配、热加载应用、再从虚拟端点无缝割接到真实产线时使用。触发词:协议接入、接口文档接节点、模拟跑通、镜像采集、插件适配、热加载、虚拟转真实、按文档建节点。不适用于:纯频道编排(见 aw-line-onboarding)、全系统回归(见 aw-system-acceptance)。
---

# AgentWorkShop 协议与异构数据接入(MCP 插件适配版)

确定性主路径:**连接与实例判定 → 文档点位蓝图 → 澄清门(A/B/C) → 能力匹配 → 连通预检与测试线配置 → 模拟端点镜像跑通 → 导出正确性验收 →(按需)插件适配与热加载 → 虚拟到真实六步割接**。任何一步没有证据不进入下一步。全程以 MCP 一等工具驱动平台与模拟器,不要求本地运行脚本。

## MCP 连接与工具命名约定

- 正文的 `aw_status` 等名字是 MCP 工具原名;外部 harness 带 `mcp__<服务名>__` 前缀时按完整工具名匹配调用。
- 支持内置插件 `mcp-adapter` Streamable HTTP(默认 `http://127.0.0.1:3920/mcp`,Bearer 用接入令牌或平台用户 token)与 stdio `aw mcp`(`mcp/aw-mcp-server.mjs`),两者工具面完全一致。
- 模拟器 REST 与影子托管也走 `aw_sim_start` 等模拟器 MCP 工具,不需要外部 Agent 直连模拟器端口或执行 shell。驱动字段细节参考本 skill 的 `references/protocol-matrix.md`,插件兜底接口见 `references/plugin-fallback.md` 与 `references/production-safety.md`。

## 最高红线:运行中的实例一律按生产对待

- 先只读探查:`aw_status`、`aw_system_health`、`aw_channel_list`、`aw_line_list` 看实例负载与既有资源。只要存在运行中实例且没有明确证明是本次专属的全新隔离实例,就按 `treatAsProduction=true` 附加模式作业。
- **禁止**:重启/停止平台宿主、杀进程、在同一数据目录或同一端口再启实例、擅自停/启 DAQ 采集总控(`aw_daq_controller` stop/pause)、改删非本次创建 id 的既有线/节点/配方/频道、为让插件生效去重启生产进程。
- **命名空间隔离代替进程重启**:专用测试线(名称前缀 `PROTO-<时间戳>`、`simulated: true`)+ 独立节点名前缀 + 本次创建 id 清单;收尾只按清单逆序删除(`confirm:true`)。
- **虚拟/真实数据隔离**:数采样本与帧没有 `environment` 列,隔离靠 `line/run`;虚拟预演绝不写进物理生产主线,复用同线割接时记录切换时间窗与批次 id 并在分析时排除虚拟段。
- **虚拟/真实端点安全预检开关**:环回 HTTP `test-driver` 受 SSRF 保护强制 `allowPrivateHost=false`;隔离测试实例可在宿主启动 env 设 `AW_TEST_DRIVER_ALLOW_PRIVATE=1`,生产实例不为此改环境变量重启。

### 0. 连接检查(只读)

调 `aw_status` 确认 `mcpEnabled=true`、`base` 与 `mcpUrl`;未鉴权先 `aw_login`。用 `aw_user_me` 确认当前用户 `role`(建 DAQ/DCW 节点和 `test-driver` 需要 `admin`/`editor` 角色;`driverConfig` PATCH 也限 admin)。总闸未开时引导用户到「系统设置 → MCP 集成」或 MCP 插件面板开启,或设 `AW_MCP_ENABLED=true`,禁止绕过。

### 1. 文档 → 点位蓝图(缺字段不猜)

文档格式前提:平台不内置 PDF/Word/Excel 解析,先用 Agent 自带文档工具或请用户转成 Markdown/CSV/JSON 点位表,扫描件先 OCR;不要把"能读文档"当平台内核能力。

逐点提取并生成 `blueprints[]`:`{ name, direction: 'read'|'write', protocol, driver, address, dataType, unit, min, max, stepLimit, intervalMs, holdIntervalMs?, decimals?, expectedValue, sourceRef }`。必问缺失项:量程 `min/max`、单位、SP(可写→DCW) 还是 PV(只读→DAQ)、单步上限 `stepLimit`、采样周期、认证与凭据归属、期望判据。

| 资料类型 | 提取要点 |
| --- | --- |
| Modbus 寄存器表 | `host/port/unitId/register/area/dataType/byteOrder`;SP 建 DCW、PV 建 DAQ,量程换算到工程量纲 |
| OPC UA 节点表 | `endpoint`、每点 `ns=;s=` `nodeId`、`securityMode`、证书策略 |
| MQTT 主题表 | 遥测 `topic` + `jsonPath`(同报文多字段用 `fields`);命令 `topic` + `jsonKey` 或 `jsonTemplate`、`qos` |
| MES REST 文档 | `readMap/writeMap/historyMap`、`authType` 与 `secretRef`、分页 `nextCursorPath`;`driver` 为 `mes-rest`(直取)或 `http`(镜像) |
| HTTP 轮询 | `url`、headers、标量 `jsonPath`;向量/图像形态由模板 `signalKind` 决定 |
| 串口/私有总线 | 帧格式/校验/应答;先查内置或插件驱动,不支持走第 5 步适配 |

各协议完整字段矩阵与「内置支持还是需插件」边界见 `references/protocol-matrix.md`。**蓝图的值只来自文档、设备 export 或用户确认**,不要把文档散文直接塞进 `driverConfig`。

### 1.5 澄清门:蓝图 → 系统字段对照(任何写操作前强制)

蓝图提完不等于可以建节点。把蓝图与系统真实配置字段对表,缺失项分三类列问题清单问用户,禁止代答:
- **A 文档缺口**:文档写"待定/客户确定"的采样周期、`stepLimit`、QoS、冷却/保持周期;每问附建议默认值与后果。
- **B 系统必需而文档没写**:测试线命名与归属、`observe/manual/auto` 执行模式、Agent 作业模型(harness/`provider`/`model`)、HITL 档位、`templateRef`、保写 `holdIntervalMs`。
- **C 意图确认**:一期点位范围、哪些进分析窗、是否镜像入时序库还是参数直取、验收判据以哪份为准、MES 接入选镜像/直取/并用。

产出 `clarifications[]`:`{ no, category, question, options, answer(用户原文), mapsTo('具体字段路径如 dcw.X.stepLimit') }`。提问纪律:每轮 ≤4 问先问阻塞项,每问带选项与推荐及理由;**用户选不推荐项时如实照做并标注风险,不悄悄替换成推荐模型/参数**。没有澄清记录不进第 3 步写操作。

### 2. 能力匹配:内置优先,插件兜底

用 `aw_daq_list` 的 `drivers`/`driverAvailable` 与 `aw_dcw_snapshot` 的 `drivers` 查当前平台真实可用驱动(插件驱动带 `plugin:true` 标识,同时看 `aw_plugin_list` 确认插件启用):
1. **驱动 kind 是否存在且可用**:内置含 `modbus-tcp/modbus-rtu/opcua/mqtt/http/mock` 等(以接口返回 `drivers` 为准),写侧 `mes-rest` 见 DCW `drivers`;厂家私有协议不在列表才考虑插件。
2. **载荷形态能否落到 `scalar/vector/image`**:
   - 标量:声明式 `jsonPath` / Modbus 映射优先。
   - 向量:JSON 数组路径(`pointsPath` 或模板 vector `jsonPath`);MQTT 同主题多字段用 `fields` 一次展开。
   - 图像:端点回 `image/*` 字节或 JSON `{png:base64}`(以驱动 `protocol-matrix.md` 实际支持为准)。
   - 私有报文结构:先用声明式路径,套不上再 `registerDecoder`,再不够才写驱动。
3. **写侧封装是否够**:动态多值、二进制帧、校验和、会话状态等 `jsonKey/jsonTemplate` 不够 → `DcwWriteDriver` 插件面。
输出能力匹配表:`点位 → 内置驱动与模板 / 插件扩展面 / 核心扩展(超出 scalar/vector/image 如 text/file/audio) → 结论`。超出三种数据形态属核心扩展,必须如实告知用户,不假装插件能解决。

### 3. 测试线配置与连通预检(只操作本次命名空间)

1. **连通预检**:逐驱动调 `aw_daq_test_driver({ driver, driverConfig })`、`aw_dcw_test_driver({ driver, driverConfig })`;MES 现值预检用 `aw_mes_test_read({ driverConfig, domain? })`。任一失败即停,回报原始 `message`(400 参数字段错 / 超时 / 404 路径 / 连接拒绝),修正 `driverConfig` 后重跑。`mes-test-read` 只覆盖 `readMap` 现值面,`historyMap`-only 节点的验收须走一次真实取数验证。
2. **建专用测试线**:`aw_line_create({ name: 'PROTO-' + 时间戳, color?, description? })` 后 `aw_line_update({ id: lineId, simulated: true })`(创建接口若直接支持 `simulated:true` 可一次传入);保存 `lineId`。绝不拿物理生产主线跑试验。
3. **生成节点与配方(纯 MCP 批量或单步二选一)**:
   - 批量供给首选 `aw_onboarding_provision`(`lineId` 指向上一步测试线,`simulated: true`,`nodes` 数组填各点的 `kind/templateRef/driver/driverConfig/unit/min/max/decimals/stepLimit/intervalMs` 等,`startDaqController` 按用户授权决定是否开启全局总控——**生产实例上若 DAQ 总控原本未运行,先问用户再开,不得擅自 start 全局采集!** 工具默认参数先看 Schema,生产附加模式下显式控制)。driverConfig 取自 `aw_sim_export` 或已核实规约,`mes-rest` 嵌套 Map 由工具或你按下面字符串规则处理好。
   - 精细单步用 `aw_daq_create` / `aw_dcw_create`(`driver` 显式传,`templateRef` 从 `aw_daq_list`/`aw_dcw_snapshot` 的 `templates` 取;`lineId` 存在时服务端强制显式 `driver`)。
   - 参数限界用 `aw_param_list` / `aw_param_update` 核对并显式设 `stepLimit`(缺省会被推导为 `max(10^-decimals, 2% 量程)`,不是 fail-closed!)。
   - 配方用 `aw_recipe_create`(`params` 用节点 id 不用名字),需要更新参数时用 `aw_recipe_update`。

**驱动与协议实测踩坑契约(每条都是真坑,务必遵守)**:
- **`holdIntervalMs` 是保写心跳不是冷却**:周期性把当前设定值重下发到 PLC,设 <60s 会持续刷新在线写 60s 冷却锚点导致手动/治理写永久 429 饿死。文档"两次变更间隔 ≥N"是设备侧约束,平台面映射为 `holdIntervalMs: 0`(不周期重发)或 `≥120000`,并向用户解释差别。
- **HTTP 写驱动只发 POST**,回读只认**顶层** `bodyKey` 字段。厂家合同是 PUT 或嵌套应答信封时,在网关/适配层做方法别名与写应答平铺,不改平台核心,并写进割接清单。
- **MQTT 写控 ACK 分级**:`driverConfig` 如 `{ host, port, topic, qos, jsonKey|jsonTemplate, readTopic, readJsonPath }`;publish 成功只是 `transport-ack`(broker 受理),不等于设备执行证实。每个 MQTT 写控点配一个订阅设备确认/回读主题的 DAQ 兄弟节点做独立观测回读,或显式标 `ackMode` 说明。
- **MES `readMap/writeMap/historyMap` 在 `driverConfig` 里必须是 JSON 字符串**(`JSON.stringify` 后的字符串)!传对象会让驱动按 `"[object Object]"` 解析报「不是合法 JSON」。若工具内部有自动规范化以工具说明为准,手工构造时必须字符串化。
- **MES 分页 `historyMap` 必配 `response.nextCursorPath`**:漏配会被按"无游标=取完"只拉第一页(3h 窗 5000+ 行只回 500)。时间段/分页游标(`from`/`to` ISO/`pageSize`/`cursor`)由平台自动注入,不要硬编码死值进 query;调用期动态参数(如聚合 `interval`)用 `requestHook` 读 `param.xxx` 注入 query;`valuePath` 写行内值路径(如 `values.melt_pressure`)。
- **MES `secretRef` 零明文与打码防覆盖**:`secretRef` 指向凭据引用(环境变量链 `AW_MES_<REF大写折叠>_TOKEN`,或平台托管密钥 `aw_mes_secrets_list` 查引用、`aw_mes_secret_put` 写入凭据——先读工具 Schema 字段)。**节点视图里 `secretRef` 是打码值 `******`**:`aw_daq_update`/`aw_dcw_update` PATCH `driverConfig` 时显式给真值或不传 `secretRef` 字段,绝不用视图回包整包覆盖导致把真值改成 `******` 后 401!
- **history-only `mes-rest` 节点的 Agent 可见面授权**:旧 `kind:'dcw'` 绑定已废弃(报 `BINDING_KIND_DEPRECATED`);正道是建一个「授权配方」(把这些 mes 节点列为 params、不实际下发该配方)并给 Agent 绑定 `kind:'recipe'`(配方 id),因为 `mes_fetch` 可见面 = dcw 存量绑定 ∪ 绑定配方参数节点。`mes_fetch` 入参时间是 `from/to`(ISO 字符串),不是 `from_ms/to_ms`;大窗(≤7 天,`max_rows≤5000`)行级原文不灌进对话,走数据集分页统计。
- **本阶段默认不建业务 Channel**:在镜像采集与导出验收通过前不把未验证数据源拉进生产 Agent 作业面(确需验证绑定面时可建独立测试频道)。

### 4. 模拟通信跑通镜像采集(证明真值流进时序库/帧库)

1. **起模拟端点**:
   - 没有现成端点时,用 `aw-plc-sim-twin` 的纯 MCP 链:`aw_sim_twin_build({ mode: 'blueprint', blueprint, autoStart: true })` 自动拉起托管影子并生成带动力学的模拟设备(或 `aw_sim_start` + 逐设备 `aw_sim_node_create`,每个写操作带 `confirm: true`)。
   - 若已有模拟器端点,用 `aw_sim_nodes_list` / `aw_sim_node_get` 确认设备在线,必要时 `aw_sim_node_control({ nodeId, action: 'start', confirm: true })` 启动模拟设备。
2. **指向模拟端点并采集**:测试线节点 `driverConfig` 指向模拟器协议监听地址(优先用 `aw_sim_export` 的 `driverConfig` 或建节点时的 export 真值);确认采集总控状态(生产附加模式下按前面授权处理);确保测试线开跑(未开线不采样是平台设计)用 `aw_line_start` 或按线状态处理,等 2~3 个采样周期。
3. **镜像断言(纯 MCP 数值核对)**:
   - 标量:`aw_daq_samples({ id, from, to, limit })` 拉窗口样本——断言样本数 >0、时间戳在窗口内且单调递增、数值等于模拟端点构造值在容差内(排除恒 0/常量/上一批残留;用 `aw_sim_signal_manual` 改一个已知值再验证平台样本跟随,是最强的因果证据)。
   - 向量/图像:`aw_daq_frames` 检查帧数、点数或图像元数据;**向量点数双记**:原始端点 `rawPoints` 与平台模板 sink normalized 点数可能不同(如 raw=48、模板=64),这不是数据错误也不是逐点等价,交接记录必须写清 `rawPoints`、normalized 点数与 resample 配置。
   - 同一 MQTT 报文多字段 `fields` 展开的各子节点都要有样本且时间戳重合。
4. **本地可选校验脚本**(仅 cwd 是 AWS 仓库且有 shell 时可选运行):
   ```bash
   node scripts/onboarding/verify-mirror.mjs --node <nodeId> --kind scalar --expect '{"value":25.3,"tolerance":0.2}'
   node scripts/onboarding/verify-mirror.mjs --json
   ```
   纯 MCP 模式下用上面第 3 点的 MCP 数值断言即可,不必运行脚本。

### 5. 插件适配(仅当第 2 步判定内置不够)

按最小扩展面选择,详细接口签名与示例见 `aw-plugin-dev` skill 与它的参考文件:

| 缺口 | 扩展面 | 契约要点 |
| --- | --- | --- |
| 私有 JSON/二进制结构 → 标量/向量/图像 | `ctx.daq.registerDecoder(name, fn)` | 同步纯函数,`signalKind` 与模板一致 |
| 新传输协议(读) | `ctx.daq.registerDriver(driver)` | `available/sample/test` + `meta.configFields`;`subscribe` 推送可选且 stop 幂等 |
| 新传输协议(写) | `ctx.dcw.registerWriteDriver(driver)` | `write` 返回真实分级 `ack`(`readback-verified`/`echo-ack`/`transport-ack`/`unverified`),有回读就实现 `read/canRead` |
| 向量/图像后处理 | `ctx.daq.registerProcessor(kind, name, fn)` | 只处理帧!处理器不加工标量(标量逻辑写驱动/解码器) |
| 新节点模板 | `ctx.daq.registerTemplate(def)` | 内存态,重载不自动清退模板 |
| text/file/音频等新数据类型 | **核心扩展(非插件面)** | 如实告知用户需改核心协议/存储/UI |

落地与热加载(纯 MCP 可完成闭环):
- **MCP 受控文件路径**(平台已在 MCP 插件设置开启 `enable_plugin_file_write`,且当前会话用户为 admin):用 `aw_plugin_scaffold` 生成骨架、`aw_plugin_write_file` 写 `index.mjs`/`client.mjs`/`i18n.json`/`README.md`(均传 `confirm: true`;工具内部做目录白名单、`mcp-adapter` 自保护、builtin 同名保护、`node --check` 语法预检、原子写入,坏语法不会污染目录),写后工具自动触发宿主热重载。再用 `aw_plugin_reload` 手动触发一次状态文件 touch 重载(约 1~1.5s,只更新 `updatedAt` 不改启停表)。
- **本地文件路径**(Agent 有本地 shell/文件工具):把插件写到宿主实际扫描的 project 目录(源码检出为 `<cwd>/.AgentWorkShop/plugins/<name>/`,以宿主项目插件目录为准),保存后用 `aw_plugin_reload` 或 `aw_plugin_toggle` 触发重载。**保存代码本身不触发重载**——宿主只监听 `plugins-state.json` 的变更/mtime。
- **验证面**:`aw_plugin_list` 确认本插件 `enabled=true` 且 `failures` 无本插件(也查 `aw_plugin_get({ name })`);驱动是否出现查 `aw_daq_list` 的 `drivers`(或 DCW `aw_dcw_snapshot` 的 `drivers`)含新 `kind` 与 `plugin:true`;`aw_tools_list` 查插件注册的 Agent 工具注册项与 `available`;插件自注册 API 冒烟可用 `aw_request` 调 `/api/plugins/<name>/<path>`(注意鉴权模式为插件级 `auth`,裸 JSON 返回非信封)。
- 插件安全:插件不得绕过治理直写 PLC/DB;`ctx.omp.registerTool` 工具 handler 返回 `{ text, isError? }`,`riskClass` 有副作用标 `write` 绝不标 `read`;凭据进 `secretRef`/env 不进源码/KV/日志;`ctx.config.get` 传全键 `plugins.<name>.<key>`。builtin 插件改动 helper 模块可能被 ESM 缓存,且内置模板重载残留问题需维护窗口处理——生产环境需要重启才能生效的事项移交维护窗口,绝不重启生产实例。

### 6. 导出与入库正确性验收(不能只看"页面有数")

用 `aw_daq_samples` / `aw_daq_frames` 核对窗口数据(导出接口能力先读 `aw_daq_export` Schema):
- **值**:导出值 = 模拟端点构造值(容差内),不是 0/常量/残留;多信号各自对应正确点位。
- **量**:行数与采样周期匹配;向量点数符合约定(区分 raw 与 normalized);图像帧数 ≥ 预期且 `meta.objectKey` 可被内容端点取回、字节非空。
- **时间**:时间戳在请求窗口内且单调;同报文字段时间戳重合。
- **标识**:`line_id/product_id/recipe_id/run_id` 与当前测试线/活动批次一致(未开线时无批次打标是预期,先核对线/批次状态)。
- **清单与校验和**:若走本地导出 CSV 核对,标量列名形如 `ts_iso,ts_ms,value,state`(向量长表 `ts_iso,ts_ms,point_index,value`,以实际导出文件表头为准);manifest 若不含 sha256 与列名就自行计算 sha256 与行数——**永远不用"文件存在"代替"内容正确"**。

### 7. 虚拟 → 真实割接(六步逐步放行)

前置纪律:模拟端点全绿后执行;**先停线(`aw_line_stop`)→ 保存治理与绑定快照(`aw_dcw_snapshot`、`aw_param_list({limits:1})`、`aw_channel_tools_get`/`aw_agent_tool_bindings`)→ 开新批次或同步 recipe baseline**,再按顺序放行。真实物理割接**绝不跑 V2 越界写/V3 测试写或自动 HITL 冒烟**。

| 步 | 动作(MCP 工具) | 通过判据 |
| --- | --- | --- |
| 1 | 用真实端点参数调 `aw_daq_test_driver`/`aw_dcw_test_driver`/`aw_mes_test_read` 重跑连通预检 | 全绿;若环回/内网预检受 SSRF 或角色限制,记录由有权限环境完成的预检证据,不跳步假装已过 |
| 2 | 只读浸泡 ≥30min(先只接 PV/DAQ,治理不动) | 量程/单位/噪声/漂移符合文档;恒值/跳变先查接线和量纲;确认无旧节点遗留保写心跳干扰(`holdIntervalMs` 核查,换设备/换线前清理旧保写 `PATCH holdIntervalMs` 为 0/null 或停用旧测试节点,防旧节点周期重写覆盖新配方!) |
| 3 | 经人工批准维护窗口做单点最小步首验(`aw_param_write` ≤ `stepLimit` 小步或经 HITL 批准下发) | 「写控设定值 \| 设备实读 `aw_dcw_read` \| 独立观测镜像 `aw_daq_samples`」三方一致,且目标值 ≠ 写前值 |
| 4 | 其余节点用 `aw_daq_update` / `aw_dcw_update` 只替换 `driverConfig` 指向真实端点(不新建/删除节点) | 节点 id、配方、绑定、限界 `min/max/stepLimit` 零改动;`secretRef` 不被掩码覆盖;证书/字节序与首验一致 |
| 5 | 真实端点重跑只读连通(`aw_daq_test`/`aw_dcw_test`)与采集核对(`aw_daq_samples`) | 真实只读面全绿;物理首验已完成人工授权记录 |
| 6 | 输出割接清单与回退路径 | 含端点/凭据引用变更、首验三方对照、回滚到影子端点的旧 `driverConfig` 快照与窗口标记;**投用由产线负责人在界面 judge & taste 裁决**,MCP 不代宣告投产 |

## 治理红线

- 文档没写的字段不猜;量程/SP-PV 方向/凭据归属/命名空间/执行模式不明必走澄清门。
- 只改本次创建的 id;不重启、不杀进程、不换生产 home、不启第二个写者;不在生产擅自停开 DAQ 总控。
- 凭据只进 `secretRef`/env 或平台密钥托管;对话、日志、driverConfig 明文里不出现 token 密码。
- 写路径全部走平台治理网关(四层限界/频控/HITL);`auto` 与 `bounded_auto` 未经用户明确授权绝不切换。

## 验收清单

- [ ] 实例只读预检完成,全程按生产附加纪律(零停止/零重启/零改删非本次资源)
- [ ] 澄清门实跑:`clarifications[]` 含 A/B/C 三类问题、用户原文答复与 `mapsTo` 字段映射;无凭空假设的关键字段
- [ ] 蓝图逐点有来源;能力匹配表区分内置/插件/核心扩展三分类清楚
- [ ] 连通预检全绿(或向量/图像未预检项如实标注并由镜像验证覆盖);测试线带 `PROTO-` 前缀与 `simulated=true`
- [ ] 每个接入节点在窗口内有真实新鲜样本/帧;改已知模拟值后平台样本因果跟随;向量 `rawPoints` 与 normalized 双记
- [ ] 导出核对值/行数点数/时间戳单调/批次标识/objectKey 五项通过(非"文件存在"式假验收)
- [ ] (如有插件)热加载后 `aw_plugin_list` 无新增 failures,驱动与工具注册面可查且行为正确;未重启生产进程
- [ ] 割接按六步记录,真实端点只改 `driverConfig`,配方/限界/绑定未重建;清理只动本次 id;投用裁决交负责人
