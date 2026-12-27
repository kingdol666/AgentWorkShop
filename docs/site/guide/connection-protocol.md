# 连接协议与频道绑定

本页是接入一条产线并交给 Agent 作业的完整操作顺序：连通性预检 → 建产线 → 建数采/写控节点 → 开线采集 → 产品与配方 → 受治理下发 → 创建并绑定频道 → Agent 绑定与授权 → 停线拆除。每个请求体都取自 2026-12-08 在隔离实例加五协议模拟器上的实跑记录，只把地址、端口和名称换成示意值；设备层是模拟器，不代表物理 HIL 或产线投用批准。

协议矩阵、字节序与结构化解码见[六协议数采与数控](./daq-protocols.md)；写控的量程/步长/回读分级见[数控读写](./dcw-read-write.md)；权限模型见[产线级权限](./line-permissions.md)。

## 适用范围与约定

- `$API` 是实例地址，`$TOKEN` 是登录返回的 `data.token`，请求头统一带 `Authorization: Bearer $TOKEN`。响应信封是 `{code, message, data}`，`code` 为 `0` 表示成功。
- 建产线、建节点、改节点接入参数只有 `admin` 能做；改绑产线、切换频道模式限频道属主或管理员。第 10 步讲如何给普通用户授权。
- 内网与环回地址受 SSRF 防护约束：`test-driver` 连内网目标需要服务端设置 `AW_TEST_DRIVER_ALLOW_PRIVATE=1`（请求体里的 `allowPrivateHost` 会被服务端覆盖）；HTTP 数据源未配置 `allowPrivateHost` 时沿用放行旧行为，显式配置为非 `true` 即拒绝内网目标，全局放行开关是 `AW_ALLOW_PRIVATE_OUTBOUND=1`。这两个开关只用于隔离测试实例。
- 本页的 11 步由 `scripts/onboarding/verify-protocol-doc.mjs` 逐步校验：对已证明归属的模拟器重放每一步，断言 HTTP 状态、信封 `code` 与关键字段。接口改动让文档过期时，这个脚本会失败并指出是哪一步。

```bash
curl -s $API/api/health
# {"code":0,"data":{"status":"ok","daq":{"degraded":false,"mqttOnline":true,"tsdbOnline":true},...}}

curl -s -X POST $API/api/users/login -H "Content-Type: application/json" \
  -d '{"email":"admin@example.com","password":"<密码>"}'
# data.token 即 $TOKEN
```

## 驱动配置速查

同一设备通常建一对节点：过程量（PV）建数采节点，设定值（SP）建写控节点。两者各自带一份 `driverConfig`，键名按协议如下（`/` 表示二选一）。

| 协议 | `driver` | 数采节点 `driverConfig` | 写控节点 `driverConfig` | 写控回读（可选） |
|---|---|---|---|---|
| Modbus TCP | `modbus-tcp` | `host` `port` `unitId` `register` `registerType` `dataType` `byteOrder` | 同左，`register` 指向设定值寄存器 | 自带（写后同址回读） |
| Modbus RTU | `modbus-rtu` | 同上，`port` 指向串口网关 | 同左 | 自带 |
| OPC UA | `opcua` | `endpoint` `nodeId` | 同左，`nodeId` 指向可写节点 | 自带 |
| MQTT | `mqtt` | `host` `port` `topic` `jsonPath` | `host` `port` `topic` 加 `jsonKey` 或 `jsonTemplate` | `readTopic` `readJsonPath` |
| HTTP | `http` | `url` `jsonPath` | `url`（向其 POST JSON） | `readUrl` `readJsonPath` |

```text
modbus-tcp  {"host":"192.168.1.10","port":502,"unitId":1,"register":40001,"registerType":"holding","dataType":"float32","byteOrder":"big"}
modbus-rtu  {"host":"192.168.1.11","port":502,"unitId":2,"register":40001,"registerType":"holding","dataType":"float32","byteOrder":"big"}
opcua       {"endpoint":"opc.tcp://192.168.1.20:4840","nodeId":"ns=2;s=Line1.Oven.TempSP"}
mqtt(写)    {"host":"192.168.1.30","port":1883,"topic":"plant/line1/oven/sp","jsonKey":"setpoint"}
mqtt(读)    {"host":"192.168.1.30","port":1883,"topic":"plant/line1/oven/pv","jsonPath":"data.temp"}
http(写)    {"url":"http://192.168.1.40/api/valve/sp","jsonPath":"value"}
http(读)    {"url":"http://192.168.1.40/api/valve/pv","jsonPath":"value"}
```

## 第 1 步：连通性预检

建节点前先直测驱动（不经节点）。只有 `admin` 与 `editor` 角色可调用。连通失败时 HTTP 状态仍是 200、`code` 仍是 `0`，要看 `data.test.ok`。

```bash
curl -X POST $API/api/workshop/daq/test-driver \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"driver":"modbus-tcp","driverConfig":{"host":"192.168.1.10","port":502,"unitId":1,"register":40001,"registerType":"holding","dataType":"float32","byteOrder":"big"}}'
# 成功:{"code":0,"data":{"test":{"ok":true,"message":"连接成功,读取 40001 = 150.0","sampleValue":150.0,"latencyMs":16}}}
# 失败:{"code":0,"data":{"test":{"ok":false,"message":"Modbus 连接失败: connect ECONNREFUSED ..."}}}
```

## 第 2 步：创建产线

```bash
curl -X POST $API/api/workshop/dcw/lines \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"涂布一线","description":"1 号涂布线","simulated":true}'
# data.line.id 即 $LINE_ID
```

- `simulated` 省略时为 `false`；模拟验收线必须显式传 `true`。
- 非 `admin` 调用返回 403 `FORBIDDEN_ROLE`。

## 第 3 步：创建数采与写控节点

数采节点（过程量）：

```bash
curl -X POST $API/api/workshop/daq \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"烘箱温度PV","lineId":"'$LINE_ID'","driver":"modbus-tcp","templateRef":"daq-temp-tc","unit":"℃","min":0,"max":250,"decimals":1,"intervalMs":1000,"semantics":"烘箱实际温度","driverConfig":{"host":"192.168.1.10","port":502,"unitId":1,"register":40003,"registerType":"holding","dataType":"float32","byteOrder":"big"}}'
# data.node.id 即 $DAQ_ID
```

写控节点（设定值）：

```bash
curl -X POST $API/api/workshop/dcw \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"烘箱温度SP","lineId":"'$LINE_ID'","driver":"modbus-tcp","templateRef":"dcw-temp-sp","unit":"℃","min":100,"max":200,"decimals":1,"stepLimit":2,"holdIntervalMs":30000,"semantics":"烘箱温度设定","driverConfig":{"host":"192.168.1.10","port":502,"unitId":1,"register":40001,"registerType":"holding","dataType":"float32","byteOrder":"big"}}'
# data.node.id 即 $DCW_ID
```

- `templateRef` 必填。内置数采模板键是 `temp-tc`、`pressure-tx`、`tension-cell`、`line-encoder`、`vision-cam`、`power-meter`、`thickness-scan`、`ccd-image`，写控是 `temp-sp`、`speed-sp`、`tension-sp`、`pressure-sp`，引用写成 `daq-<键>` 或 `dcw-<键>`。模板不限制驱动，只补默认单位、量程、预警阈值和语义。
- 节点带了 `lineId` 就必须显式写 `driver`，否则 400：缺省会落到 `mock` 假驱动。演示节点请显式传 `driver:"mock"`。
- `unit` 不能为空，无量纲填 `"-"`。
- 写控节点省略 `stepLimit` 时取 `max(10^-decimals, 量程的 2%)`：量程 100~200、1 位小数的节点默认 `2`。省略 `holdIntervalMs` 表示不做保写心跳，`writeLockSeconds` 默认 `60`。
- 数采节点带未知 `driverConfig` 键会被 400 拒绝并打印允许键；写控节点目前不校验未知键，拼错的键会被静默忽略，请对照上表核对（见已知限制）。
- 建好后修改 `driver`、`driverConfig`、量程、步长等字段同样只有 `admin` 可以（403 `DAQ_CONFIG_ADMIN_ONLY` 或 `DCW_CONFIG_ADMIN_ONLY`）。

## 第 4 步：启动采集

```bash
curl -X POST $API/api/workshop/daq/controller \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"start"}'
# data.controller: running / nodesOnline / samplesStored(时序库累计,跨重启保持) / samplesStoredSession(本次运行) / dropped

curl -s "$API/api/workshop/daq/$DAQ_ID/samples?bucketMs=1000&limit=5" -H "Authorization: Bearer $TOKEN"
# data.points: [{"at":1796662366000,"avg":149.5,"min":149.5,"max":149.5,"cnt":1},...]
```

数采节点只在**自己所属产线的活动批次窗口内**采集：采集总控显示运行中但产线没开跑时，节点是 `offline`、没有 `lastError`、样本为空，这不是驱动故障，做完第 6 步开线后自动出数。未挂产线的节点不采集。MQTT 走常驻订阅，同样要等开跑后才入库。

## 第 5 步：产品与配方

```bash
curl -X POST $API/api/workshop/dcw/products \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"NCM811 正极极片","lineId":"'$LINE_ID'"}'
# data.product.id 即 $PRODUCT_ID

curl -X POST $API/api/workshop/dcw/recipes \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"基线配方 v1","productId":"'$PRODUCT_ID'","lineId":"'$LINE_ID'","params":[{"nodeId":"'$DCW_ID'","value":150,"min":100,"max":200,"stepLimit":2}],"daqWindows":[{"nodeId":"'$DAQ_ID'","min":140,"max":160}]}'
# data.recipe.id 即 $RECIPE_ID(data.recipe.version 从 1 起)
```

`params` 里每个写控节点的 `min`、`max`、`stepLimit` 是配方层的限界，与节点层按安全规约取交集；`daqWindows` 是运行期对该数采节点的监控窗口，越窗会告警。

## 第 6 步：开跑与回读

```bash
curl -X POST $API/api/workshop/dcw/lines/$LINE_ID/start \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"recipeId":"'$RECIPE_ID'"}'
# data.run.ackSummary: {"verified":3,"unverified":2,"failed":0,"total":5}

curl -s $API/api/workshop/dcw/lines/$LINE_ID -H "Authorization: Bearer $TOKEN"     # data.state: active / runId / taggedSamples
curl -X POST $API/api/workshop/dcw/$DCW_ID/read -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{}'
# data.read: {"ok":true,"value":150,"raw":150,...}
```

- 开跑会把配方参数逐个下发，每个参数在 `data.run.results` 里有一条回执，`ack` 分三档：`readback-verified`（独立回读一致）、`transport-ack`（MQTT 发布只拿到 broker 确认）、`echo-ack`（HTTP 写响应回显一致，不算独立回读）。
- 全部参数都没下发成功时返回 409 `LINE_START_FAILED`，并自动停线收窗，不会假开跑。
- 回读按协议不同：Modbus 与 OPC UA 节点 `read` 直接读到值；MQTT 节点要配置 `readTopic`，HTTP 节点要配置 `readUrl`，否则 `data.read.ok` 为 `false`，批次写的验证结论是 `unverified`。
- 只有传输层回执的 MQTT、HTTP 写控节点如果配了 `holdIntervalMs`，保写心跳会挂起（`holdBlocked: true`），直到配置 `holdObserve.daqId` 用同址数采节点的过程量证实生效；不需要保写就让它保持为空。

## 第 7 步：受治理下发

开跑后可以单点写设定值，所有下发都经过同一道写咽喉：

```bash
curl -X POST $API/api/workshop/dcw/$DCW_ID/write \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"value":152}'
```

```json
{"code":0,"message":"ok","data":{"outcome":{"ok":true,"raw":152,"readback":152,"ack":"readback-verified","message":"写入并回读一致:152 → raw 152,回读 152(标定后物理值 152)","attemptId":"wat-...","anchorId":"anc-..."}}}
```

被拒绝时按下表顺序判定，命中即返回：

| HTTP | `code` | 触发条件 |
|---|---|---|
| 400 | `VALIDATION_ERROR` | `value` 不是有限数值 |
| 403 | `LINE_FORBIDDEN`、`LINE_READONLY` | 对该产线没有授权，或只有「仅查看」 |
| 400 | `NODE_RANGE_EXCEEDED`、`RECIPE_LIMIT_EXCEEDED`、`PARAM_LIMIT_EXCEEDED`、`PRODUCT_LIMIT_EXCEEDED` | 超出节点、配方、参数映射或产品某一层的限界（各层取交集） |
| 409 | `STEP_LIMIT_EXCEEDED` | 本次变化量超过 `stepLimit`，消息里注明限制来自节点还是配方 |
| 409 | `EXPLORATION_SAFE_STEP_REQUIRED` | 节点显式关闭了步长（`stepLimit: null`）时发起探索步 |
| 429 | `WRITE_INTERVAL_NOT_ELAPSED` | 距上一次**改变了值的成功写入**不足 60 秒 |
| 429 | `WRITE_FREQUENT` | 处于保写保持窗（`writeLockSeconds` 大于 60 时才观察得到） |

60 秒写入间隔从配方下发那一刻算起：刚开跑就手动写同一个节点会被 429 拒绝，消息里给出剩余秒数。可辨识性门禁是另一道闸：对同一节点在建议试验窗内重复同幅激励，Agent 工具会返回「可辨识性门禁」说明并建议等待。

## 第 8 步：创建并绑定频道

频道是 Agent 作业的容器。绑了产线的频道用 `production_line_integrated` 模式，会装配产线工业工具；不绑产线的通用频道用 `generic` 模式，不能使用产线工业工具。

模板实例化（推荐，自带一套团队成员）：

```bash
curl -X POST $API/api/workshop/channel-templates/chtpl-generic-optimize-default/instantiate \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"涂布一线优化组","channelMode":"production_line_integrated","bindLineId":"'$LINE_ID'","controlPolicy":"hitl_governed"}'
# data.channelId 即 $CHANNEL_ID;data.agents 是成员实例(含 role)
```

直接创建（自带一个 lead）：

```bash
curl -X POST $API/api/workshop/channels \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"涂布一线值班组","channelMode":"production_line_integrated","lineId":"'$LINE_ID'","leadAgent":{"name":"值班长","harness":"claude"}}'
# data.channelId / data.leadAgentId
```

- `leadAgent.harness` 取 `GET /api/workshop/harnesses` 返回的 `id`，例如 `mock`（进程内剧本，用于联调）或 `claude`、`opencode`、`codex` 这类已配置的真实引擎。
- 给了 `lineId` 时 `channelMode` 默认就是 `production_line_integrated`。绑产线要求调用者对该线至少有「仅查看」权限，否则 403 `LINE_FORBIDDEN`；产线不存在返回 404。
- 绑线或改绑**不会**改变频道模式：先建成 `generic` 再绑产线的频道仍是通用频道，调用产线工业工具会得到 `PROFILE_DENIED`，要再 PATCH 模式才会切换。
- 模板清单在 `GET /api/workshop/channel-templates`（内置模板加用户保存的模板；`chtpl-generic-optimize-default` 是通用闭环优化团队）。

改绑产线与切换模式：

```bash
curl -X PUT $API/api/workshop/channels/$CHANNEL_ID/line -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"lineId":"'$LINE_ID'"}'          # {"lineId":null} 解绑
curl -X PATCH $API/api/workshop/channels/$CHANNEL_ID -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"channelMode":"generic"}'        # 再改回 production_line_integrated 即恢复
```

绑定产品（集成产线的会话必须选一个已绑定产品）：

```bash
curl -s $API/api/workshop/channels/$CHANNEL_ID/products -H "Authorization: Bearer $TOKEN"
# {"channelId":"...","productIds":[],"revision":0}
curl -X PUT $API/api/workshop/channels/$CHANNEL_ID/products \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"expectedRevision":0,"productIds":["'$PRODUCT_ID'"]}'
# 成功后 revision 变 1
```

- `expectedRevision` 与当前不一致返回 409 `CHANNEL_PRODUCT_BINDING_STALE`，重新读取后再提交。
- 产品必须属于频道所绑的产线，否则 400 `CHANNEL_PRODUCTS_LINE_MISMATCH`。
- 频道没绑产品时发起会话返回 400 `SESSION_PRODUCT_REQUIRED`。

## 第 9 步：Agent 绑定

绑定决定频道里的哪个 Agent 实例能读哪个节点、能操作哪个配方。`agentId` 是**频道成员实例的 id**（`GET /api/workshop/channels/$CHANNEL_ID/agents` 每一项的 `id`），不是 Agent 模板 id。

```bash
curl -s $API/api/workshop/channels/$CHANNEL_ID/agents -H "Authorization: Bearer $TOKEN"
curl -X POST $API/api/workshop/agent-tools/bindings -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"agentId":"'$AGENT_ID'","nodeId":"'$DAQ_ID'","kind":"daq","mode":"auto"}'
curl -X POST $API/api/workshop/agent-tools/bindings -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"agentId":"'$AGENT_ID'","nodeId":"'$DCW_ID'","kind":"dcw","mode":"manual"}'
curl -X POST $API/api/workshop/agent-tools/bindings -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"agentId":"'$AGENT_ID'","nodeId":"'$RECIPE_ID'","kind":"recipe","mode":"manual"}'
curl -X PATCH $API/api/workshop/agent-tools/bindings/$BINDING_ID -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"mode":"auto","confirm":true}'
```

- `kind` 有四种：`daq`（读数采节点）、`dcw`（点位写授权）、`recipe`（单配方操作权，`nodeId` 传配方 id）、`line-recipe`（整条产线的配方管理权，`nodeId` 传产线 id）。
- 数采绑定可以直接 `auto`。`dcw`、`recipe`、`line-recipe` 三种写绑定**一律以 `manual` 创建**：请求体写 `mode:"auto"` 不会报错，但会被忽略，响应里带 `modeForced:"manual"` 和一句 `notice`。
- 之后把写绑定切到 `auto` 必须带 `confirm:true`，否则 400 `MODE_CONFIRM_REQUIRED`。`manual` 表示每次下发都要人工批准，批准入口是 `GET /api/workshop/agent-tools/approvals` 与 `POST /api/workshop/agent-tools/approvals/<id>/decide`（请求体 `{"approved":true,"comment":"…"}`）。
- 频道绑了产线时，节点必须属于同一条产线，否则 403 `LINE_SCOPE_MISMATCH`。`DELETE /api/workshop/agent-tools/bindings/<id>` 解除绑定。

## 第 10 步：产线授权

自助注册默认关闭（403 `REGISTRATION_CLOSED`），账号由管理员创建，再到权限管理页或接口逐线授权：

```bash
curl -X POST $API/api/users -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"操作员小王","email":"wang@example.com","password":"<初始密码>","role":"user","status":"active"}'
curl -X PUT $API/api/workshop/permissions -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"userId":"'$USER_ID'","grants":[{"lineId":"'$LINE_ID'","mode":"operate"}]}'
# 撤销:{"userId":"...","grants":[{"lineId":"...","mode":null}]}
```

- 三种状态：无权（产线数据不出服务端）、`readonly`（只读数采）、`operate`（可下发、可操作）。
- 只有 `admin` 不受授权约束；`editor` 和普通用户一样按线授权。没授权时写设定值返回 403 `LINE_FORBIDDEN`，只有 `readonly` 时返回 403 `LINE_READONLY`。
- 即使授了 `operate`，普通用户也不能建产线、建节点或改接入参数。
- 任何登录用户都可以建**不绑产线**的频道；绑产线要有该线权限。

## 第 11 步：停线与拆除

```bash
curl -X POST $API/api/workshop/dcw/lines/$LINE_ID/stop -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{}'
# 依赖顺序拆除:绑定 → 频道 → 配方 → 产品 → 写控节点 → 数采节点 → 产线
curl -X DELETE $API/api/workshop/agent-tools/bindings/$BINDING_ID -H "Authorization: Bearer $TOKEN"
curl -X DELETE $API/api/workshop/channels/$CHANNEL_ID -H "Authorization: Bearer $TOKEN"
curl -X DELETE $API/api/workshop/dcw/recipes/$RECIPE_ID -H "Authorization: Bearer $TOKEN"
curl -X DELETE $API/api/workshop/dcw/lines/$LINE_ID -H "Authorization: Bearer $TOKEN"
```

停线后该线节点置 `offline`，采集窗口关闭。删除配方会保留历史批次与已打标样本（响应里的 `dataRetention` 会说明保留了什么）；写日志和已关闭的批次记录按设计留存，不随节点删除。

## 排错速查

| 现象 | 原因 | 处理 |
|---|---|---|
| 节点 `offline`、无 `lastError`、样本为空 | 产线没有活动批次，采集被门控 | 先完成开跑，采集自动恢复 |
| `test-driver` 返回 200 但 `test.ok` 为 `false` | 连通失败，错误在 `message` 里 | 核对地址、端口、寄存器、字节序 |
| 开跑返回 409 `LINE_START_FAILED` | 全部参数都没下发成功 | 检查写控节点的 `driverConfig` 与设备状态 |
| 写入返回 429 `WRITE_INTERVAL_NOT_ELAPSED` | 距上一次生效写入不足 60 秒（含配方下发） | 等消息里给出的秒数 |
| 写入返回 409 `STEP_LIMIT_EXCEEDED` | 变化量超过单步限制 | 分多步逼近，或由管理员调整步长 |
| `read` 返回 `ok:false`（MQTT、HTTP 节点） | 没配 `readTopic` 或 `readUrl` | 补回读通道，或接受 `unverified` 结论 |
| 写绑定建出来就是 `manual` | 写绑定默认人工批准 | 用带 `confirm:true` 的 PATCH 切换 |
| 会话返回 400 `SESSION_PRODUCT_REQUIRED` | 集成产线频道没绑产品 | 先做第 8 步的产品绑定 |
| 频道调用工业工具返回 `PROFILE_DENIED` | 频道是 `generic` 模式 | 绑产线并切到 `production_line_integrated` |

## 已知限制

- 写控节点创建时不校验 `driverConfig` 的未知键（数采节点会校验）。按速查表逐键核对，拼错的键不会报错。
- 模板实例化传入的 `controlPolicy` 保存在频道的混合档位里，`GET /api/workshop/channels/<id>` 不回显这个字段。
- `PATCH` 把频道改成 `production_line_integrated` 时即使没绑产线也会成功，此后补绑即可。
- 本页的实测证据来自模拟器，物理产线割接还需要维护窗口、只读浸泡和急停验收，见[产线集成](./line-integration.md)。
