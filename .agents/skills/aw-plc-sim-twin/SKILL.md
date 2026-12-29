---
name: aw-plc-sim-twin
description: AgentWorkShop PLC 模拟器孪生生成 skill。当需要根据平台既有产线节点(按线)或文档协议/API 输入输出内容,自动在 plc-node-simulator 中创建模拟孪生节点与模拟生产数据(hook 一阶滞后/因果耦合动力学)时使用;覆盖虚拟环境预演、无预设新场景快速建模拟产线、割接真实设备前的演练。触发词:模拟孪生、孪生节点、虚拟预演、模拟产线、割接前演练、文档建模拟器、模拟生产数据。支持内置 MCP 适配插件(Streamable HTTP)或 stdio MCP 接入。不适用于:真实设备接入(见 aw-line-onboarding)与内置预设场景(直接 applyPreset)。
---

# AgentWorkShop PLC 模拟器孪生生成(MCP 插件适配版)

把平台既有节点或文档点位蓝图镜像成 `plc-node-simulator` 模拟孪生设备:同一套语义名称/量程/精度,SV(SP) 可写、PV 带一阶滞后/因果耦合/噪声动力学。治理面(四层限界/HITL/分级/审计)与真实设备完全同构,割接只换 `driverConfig` 端点。

## MCP 连接与工具命名约定

- 正文里的 `aw_status` 等工具名指 MCP 工具原名。外部 harness 若以带前缀的形式暴露(如 `mcp__aw__` 加工具名),按前缀后的完整工具名匹配调用,不要臆造本地函数。
- 两种等价接入,工具面完全一致:
  1. **内置插件 `mcp-adapter` Streamable HTTP**(推荐):URL 形如 `http://127.0.0.1:3920/mcp`(实际端口以插件面板或 `aw_status` 返回的 `mcpUrl` 为准);客户端 `headers` 配 `Authorization: Bearer <插件接入令牌>`(随后会话内 `aw_login`)或直接 `Bearer <平台用户 token>`。
  2. **stdio MCP**:客户端拉起 `node mcp/aw-mcp-server.mjs`(或 `aw mcp`),自动发现本机实例端口。
- **纯 MCP 主路径**:本 skill 全程只需 MCP 工具(`aw_sim_start` 等模拟器工具访问模拟器,其余具名业务工具访问平台),**不要求当前工作目录是 AgentWorkShop 源码仓库,也不要求外部 Agent 能直连模拟器端口**——所有模拟器 REST 与影子进程托管都由插件侧 `rt` 执行。
- 本地脚本(仅当确认 cwd 是 AWS 源码仓库且用户允许本地脚本时可选)：`scripts/onboarding/sim-twin.mjs`。

## 前置条件与实例纪律

- **MCP 集成总闸开启**:平台「系统设置 → MCP 集成 → 启动 MCP 集成」打开(或 MCP 适配插件面板一键开启,或 env `AW_MCP_ENABLED=true`)。未开启时 `aw_status` 返回 `mcpEnabled=false`,除 `aw_status` 外所有工具被拒——先引导开启,禁止绕过。
- 鉴权:客户端 headers 已带有效平台用户 token 时会话自动带身份;用接入令牌连接且未配服务账号时先 `aw_login(email, password)`。实例从未初始化管理员时引导用户走 Web `/setup`(首注册即 admin),MCP 不代注册。
- **共享模拟器隔离铁律**:默认共享模拟器 `4010` 与他人的影子树**只读**。`aw_sim_start` 等模拟器写工具对非托管目标默认拒绝写操作;整包替换型预设(`film-line`/`cast-film-physics`/`biax-line`)会替换既有全部节点,绝不应用到非托管实例(工具层已硬拦截)。

### 0. 连接检查(只读)

调 `aw_status`:确认 `mcpEnabled === true`、`authed` 或已知 `user`,记录 `base`(平台地址)与 `mcpUrl`。未鉴权先 `aw_login`,仍失败停下向用户要凭据或请其配好 MCP Bearer header。
随后调 `aw_sim_status`:查看默认模拟器可达性与 `managedSimulators` 托管影子列表。若用户给了既有线 `lineId`,用 `aw_daq_list` 与 `aw_dcw_snapshot` 确认该线节点在册(空线提示先走 `aw-line-onboarding` 供给,或改用模式 B 蓝图)。

### 1. 模式选择与蓝图提炼(量程/SP-PV 不明必问,禁止猜测)

- **模式 A(`mode: 'from-platform'`)**:把平台某条线既有 DCW(SP) + DAQ(PV) 镜像成孪生设备。需 `lineId` 与可选 `dynamics` 对象(键为信号名,值 `{base, tau, noise, follows:[{sp, gain, at?}]}`;`follows[].sp` 支持 SP 信号名或信号 id,内部双解析,未解析会在写任何模拟器设备前直接报错,绝不生成退化常量动力学的假设备)。
- **模式 B(`mode: 'blueprint'`)**:从工况/接口文档直接构造。`blueprint` 形状:
  - 顶层 `{ devices: [...], mqttPort?: number }`;每个 device `{ id?, protocol, port?, unitId?, config?, signals: [...] }`。
  - `protocol` 五族:`modbus-tcp` / `modbus-rtu` / `mqtt` / `opcua` / `http`。
  - 每个 signal `{ id, name, unit?, min, max, decimals?, kind: 'sp'|'pv', format?: 'scalar'|'vector'|'image', initial?, code?, dynamics? }`。
  - `kind:'sp'` 缺省规则:id 以 `-sp` 结尾;不确定 SP 还是 PV 必须问用户,禁止猜。`min/max` 必填且 `min < max`(工具层缺量程直接拒绝,呼应"量程缺失不猜测"红线)。
  - 动力学:`pv` 带 `dynamics` 时 `base` 为标称输出、`follows[{sp, gain}]` 为相对 SP 标称值的增益耦合、`tau` 为一阶滞后秒数、`noise` 为噪声幅度;`pv` 无 `dynamics` 时有界随机游走;自定义多格式返回用 `code` hook(函数体可用变量 `now/dt/prev/state/v/min/max/rand/vars`,**`vars` 以信号 `name` 为键**;`vector` 返回 `{points:[...]}`、`image` 返回 `{png, width, height}`;禁用 `import/require/process/globalThis` 标识符)。
  - 注意 `code` 自定义首拍 `dt=0` 且 `state.v` 初始 `undefined`:内部 hook 模板已做 `Number.isFinite(state.v)` 回退保护,自定义代码也须用 `prev` 或常量兜底防 NaN 永久毒化。

### 2. 一键生成托管影子孪生(首选纯 MCP 路径)

直接调一次 `aw_sim_twin_build` 完成「影子拉起 → 纯函数预检 → 设备写入 → tick 活性自检 → 取回 export driverConfig」:

- 模式 A 参数:`{ mode: 'from-platform', lineId: '<线id>', dynamics?: {...}, autoStart: true }`(省略 `port` 自动在合法窗口分配空闲端口;或传 `port: 4024` 指定)。
- 模式 B 参数:`{ mode: 'blueprint', blueprint: {...}, autoStart: true, includeExports: true }`。
- **托管端口窗口由代码强制**:合法端口为整数 `4006..4056` 且 `!== 4010`(`brokerPort = 18830 + (port-4010)*1000` 须 ≤65535,OPC UA 基准端口 `5840` 偏移后须 ≥1024;`port=4060` 会让 broker 算到 `68830` 溢出,工具层直接拒绝)。`aw_sim_start` 绝不按端口盲杀进程,每个影子注入随机 nonce 并经 `/api/attestation` 校验 `nonce` 与 `pid` 双匹配才接管,热重载后自动按 nonce 重新认领。
- 若目标模拟器已在运行且属外部端点(如厂家 sandbox `http://127.0.0.1:4034`),传 `simBase` 时它对非托管目标是受保护写:需 `confirm: true` 且非共享保护态;**日常预演推荐省略 `simBase` 让插件自起隔离影子,零共享风险**。
- 需要分步控制时:
  1. `aw_sim_start` `{}`(或指定 `port`)→ 得 `simBase`、`brokerPort`。
  2. 对已建模拟器节点用 `aw_sim_nodes_list`(`detail:false` 精简清单)、`aw_sim_node_get`、`aw_sim_node_control`(`start`/`stop`)、`aw_sim_signal_manual`、`aw_sim_signal_strategy` 精细调试。
  3. 预查看内置预设用 `aw_sim_presets_list` 与 `aw_sim_preset_blueprint`(dry-run 只读,不改现场);只有确认作用于托管影子时才用 `aw_sim_preset_apply` 并传 `confirm: true`。

### 3. 活性自检判读与失败处置

- 看 `aw_sim_twin_build` 返回的 `liveness`:要求 `liveness.pass === true`(所有创建设备的 hook PV 在观测窗内有数值变化);若 `pass === false`,读 `deadIds` 与返回 `warning` 处理。
- 常见失败与处置:
  - **量程/协议/follows 报错**:工具在写任何设备前已完成预检,按错误消息修蓝图字段(`follows[].sp` 改成 SP 信号 `name` 或 `id`),直接重调。
  - **hook 被禁标识符拦截**:去掉 `process/import/require/globalThis` 等词(包括变量名子串误触,如 `myprocessVal` 不会触发 `\b` 词边界,但 `process` 独立词会)。
  - **活性自检冻结(设备 200 但 PV 不动)**:先停止一切写入,用 `aw_sim_nodes_list({detail:true})` 与 `aw_sim_signal_manual` 做双读/健康确认;若是托管影子,调用 `aw_sim_stop({ port, confirm: true })` 安全停止(工具内部强制 nonce+pid 自证,不会误杀他人进程),再用 `aw_sim_start({ port, fresh: true })` 重建并重跑生成。禁止手算端口找 PID 强杀共享机器进程。
  - **MQTT 端口占用或主题错位**:检查 `brokerPort` 是否等于目标模拟器的实际内置 broker 端口(托管影子以 `aw_sim_start` 返回的 `brokerPort` 为准);export 出的 `driverConfig.brokerUrl` 已是真实映射地址,接入平台时照用即可。

### 4. 取 export 真值接入平台(永不手抄 driverConfig)

对要接入平台的每个信号,用 `aw_sim_twin_build` 返回的 `exports[deviceId]`(精简 `items`,含 `signal/driver/driverConfig/unit/min/max`)或单独调 `aw_sim_export({ nodeId })` 取 `driverConfig`。Modbus 寄存器在影子中按信号序连续编址(`40001 + i*2` float32),**不采用文档原寄存器号**——平台 `driverConfig` 一律以 export 返回为准。

接入平台两条路径:
- 快速批量:`aw_onboarding_provision` 把各信号的 `driver` + `driverConfig` + 量程组装进 `nodes` 数组(`kind:'dcw'` 或 `'daq'`),一键建测试线(`simulated:true`)、节点、产品与配方并启动数采。
- 精细单点:先 `aw_daq_test_driver` / `aw_dcw_test_driver` 连通预检(若环回 HTTP 预检被 SSRF 拒,提示管理员在隔离测试实例设 `AW_TEST_DRIVER_ALLOW_PRIVATE=1`,勿在配置里瞎改 `allowPrivateHost`——平台强制覆盖为 `false`);再 `aw_daq_create` / `aw_dcw_create`(`templateRef` 从 `aw_dcw_snapshot` 的 `templates` 或 `aw_daq_list` 的 `templates` 选真值,`driver` 显式传,量程/`decimals` 显式给)。
随后用 `aw_daq_samples` 验证落库(点序旧→新,末元素为最新),用 `aw_dcw_write` 以 ≤ `stepLimit` 最小步写 SV、`aw_dcw_read` 回读一致,并观察跟随 PV 在 `tau + 10s` 内向预期方向变化。平台侧完整验收交 `aw-line-onboarding` 的 `aw_line_verify`。

### 5. 与真实割接的边界

模拟孪生只用于虚拟预演、协议与治理演练、数据分析链验证。割接真实设备前必须:停线(`aw_line_stop`)→ 保存绑定与限界快照(`aw_dcw_snapshot`、`aw_param_list({limits:1})`)→ 用 `aw_daq_update` / `aw_dcw_update` 只替换 `driverConfig` 指向真实端点(`secretRef` 视图打码为 `******`,PATCH 时显式给真值或不传该字段,绝不把掩码写回)→ 开新批次或同步配方基线。完整六步割接见 `aw-line-onboarding` 与 `aw-protocol-onboarding`。

## 治理红线

- 不碰共享模拟器 `4010` 与他人影子树的写操作;不使用整包替换型预设做共存试验。
- 不按端口盲杀进程、不用平台启动/停止命令(`aw start` 或停止脚本)重启宿主;影子启停只走 `aw_sim_start`/`aw_sim_stop` 归属自证路径。
- 量程、单位、SP/PV 方向只来自文档、设备 export 或用户确认;缺失必问,不猜。
- 孪生动力学是**教学级灰箱**(一阶滞后+线性增益),用于流程预演,不宣称物理保真;模拟器证据 ≠ 物理 HIL 或安全认证。

## 验收清单

- [ ] `aw_status` 返回 `mcpEnabled=true` 且会话已鉴权;未对共享 4010 做任何写操作
- [ ] 托管影子 `port` 落在 `4006..4056` 非 4010,`aw_sim_status` 显示该实例运行且归属自证通过
- [ ] `aw_sim_twin_build` 纯预检零未解析引用,`liveness.pass=true` 无 `deadIds`
- [ ] `exports` 或 `aw_sim_export` 已取回每个信号的 `driver` 与 `driverConfig`(非手抄)
- [ ] 平台侧抽查:数采样本非空;SV 最小步写回读一致;有 `dynamics` 时跟随 PV 因果方向与增益符合预期
- [ ] 若已割接真实端点,交接记录写明割接时间窗/批次、端点变更与治理快照,未在旧批次上直接混写
