# 产线集成协议与连接手册 v2（2026-12-07 实测版）

> 适用：AgentWorkShop 0.26.11 桌面端 / 原生后端，`embedded` 内置中间件，零 Docker。
> 本文所有资源 ID、数值、错误码均来自 2026-12-07 在 50392 桌面后端的真实作业，不是示意数据。

---

## 0. 启动与依赖自检

### 0.1 原生启动（安装包后端）

```powershell
$env:AW_MODE='home'
$env:AW_HOME='C:\Users\Administrator\.AgentWorkShop'
$env:AW_DESKTOP_HOME='C:\Users\Administrator\.AgentWorkShop'
$env:PORT='50392'
$env:NUXT_SESSION_PASSWORD='<32位随机串>'
node "$env:LOCALAPPDATA\Programs\agentworkshop\resources\backend\.output\server\index.mjs"
```

`AW_MODE=home` 必须显式设置。否则包目录同时存在 `config.yml` 与 `nuxt.config.ts`，会被判成 repo 模式，读写到错误的数据目录。

安装包已集成：`.output` 服务端、`node_modules`（792 个包、47 个直接依赖）、`shared/config/schema.json`。不依赖 Docker、外部 MQTT broker 或外部 Timescale。

### 0.2 启动后自检

| 检查 | 期望 |
|---|---|
| `GET /api/health` | 200，`status=ok`，`workshop=ready` |
| `GET /api/workshop/daq/infra` | `mode=embedded`、`startedBy=embedded`、`degraded=false` |
| `GET /api/workshop/daq/storage` | `backend=sqlite-emulated`、`layout=single` |
| 端口 1883 / 18830 / 5434 | 均不监听（内置 broker/TSDB 不走外部端口） |
| `docker ps --filter name=awshop` | 空 |

本次实测：50392 健康 200；`mqttOnline=true`、`tsdbOnline=true`、`degraded=false`；Docker 为空；1883/18830/5434 均空闲。

---

## 1. 认证

```http
POST /api/users/login
Content-Type: application/json

{"email":"admin@awshop.local","password":"admin123"}
```

返回 `data.token`，后续所有请求带：

```http
Authorization: Bearer <token>
```

---

## 2. 资源模型与绑定关系

```
line（产线）
 ├─ product（产品）
 │   └─ recipe（配方，含参数窗口）
 ├─ DAQ 节点（采集，绑定 lineId）
 ├─ DCW 节点（写控，绑定 lineId）
 └─ channel（频道，channelMode=production_line_integrated，绑定 lineId）
      └─ agent（作业员/工程师，频道内创建，继承产线可读范围）
```

关键规则：

1. **采样受活动批次门控**：没有 `start` 的配方，DAQ 节点即使 enabled 也不采。
2. **配方必须属于本产线产品且包含 params**，否则无法开跑。
3. **DCW 写入必须同时满足**：单步 ≤ `stepLimit`、目标值在配方工艺窗口内、写入锁未占用。
4. **通用频道不开放产线工业工具**；只有 `production_line_integrated` 频道能调用 `line_status`、`daq_query` 等产线工具。

---

## 3. 建线与产品

### 3.1 创建产线

```http
POST /api/workshop/dcw/lines
{"name":"Integrated线3 thk3"}
```

返回 `data.line.id`。本次实测：`ln-6b65269a`。

### 3.2 创建产品

```http
POST /api/workshop/dcw/products
{"lineId":"ln-6b65269a","name":"Integrated产品3 thk3"}
```

返回 `data.product.id`。本次实测：`pd-624f3ba6`。

---

## 4. 创建连接节点

### 4.1 DAQ 采集节点

```http
POST /api/workshop/daq
Content-Type: application/json

{
  "name": "L3-DAQ-mqtt thk3",
  "templateRef": "daq-temp-tc",
  "driver": "mqtt",
  "driverConfig": {
    "host": "127.0.0.1",
    "port": 19830,
    "topic": "aw/sim/thick",
    "jsonPath": "data.thick"
  },
  "unit": "μm",
  "min": 0,
  "max": 400,
  "lineId": "ln-6b65269a",
  "intervalMs": 1000,
  "publishIntervalMs": 0,
  "semantics": "在线测厚仪 thick（真实 mqtt 链路）"
}
```

返回 `data.node.id`。本次实测：`dn-6cf19729`。

要点：

- `driverConfig` 不要手抄。先从模拟器/设备导出接口取：
  `GET /api/nodes/{deviceId}/export`，取 `items[].driverConfig`。
- 标量采集项才可建 DAQ；`format=vector/image` 的端点必须剔除。
- `intervalMs` 最小 1000；`publishIntervalMs=0` 表示沿用默认发布节拍。
- 建完后可 `POST /api/workshop/daq/test-driver` 做单次取值自检；生产环境不要开 `AW_TEST_DRIVER_ALLOW_PRIVATE`，回环设备需在节点级显式放行。

### 4.2 DCW 写控节点

```http
POST /api/workshop/dcw
Content-Type: application/json

{
  "name": "L3-DCW-mqtt thk3",
  "templateRef": "dcw-temp-sp",
  "driver": "mqtt",
  "driverConfig": {
    "host": "127.0.0.1",
    "port": 19830,
    "topic": "aw/sim/lineSp/set",
    "jsonKey": "setpoint",
    "readTopic": "aw/sim/lineSp/state",
    "readJsonPath": "setpoint"
  },
  "unit": "m/min",
  "min": 20,
  "max": 120,
  "decimals": 1,
  "lineId": "ln-6b65269a",
  "holdIntervalMs": 0,
  "stepLimit": 2,
  "semantics": "产线线速设定值（真实 mqtt 写控）"
}
```

返回 `data.node.id`。本次实测：`dw-21884095`。

要点：

- `stepLimit` 是防冲撞硬门；本次为 2 m/min。
- `readTopic/readJsonPath` 用于回读；没有回读的驱动会返回 `transport-ack`，需要在作业侧用厚度等过程量做效果证实。
- `holdIntervalMs=0` 表示不做保持式周期写；生产按工艺要求设置。

---

## 5. 配方与开跑

```http
POST /api/workshop/dcw/recipes
{
  "productId": "pd-624f3ba6",
  "name": "Integrated工艺3 thk3",
  "description": "production integration",
  "params": [
    {"nodeId":"dw-21884095","value":95,"min":89,"max":101}
  ],
  "daqWindows": [
    {"nodeId":"dn-6cf19729","min":89,"max":101}
  ]
}
```

返回 `data.recipe.id`。本次实测：`rc-130ffebb`。

开跑：

```http
POST /api/workshop/dcw/lines/ln-6b65269a/start
{"recipeId":"rc-130ffebb"}
```

返回 200 后，DAQ 才开始按批次采样。本次 `started=true`。

---

## 6. 创建 Channel 并绑定 Agent

### 6.1 创建产线频道

```http
POST /api/workshop/channels
{
  "name": "原生实例测厚作业频道",
  "channelMode": "production_line_integrated",
  "lineId": "ln-6b65269a",
  "scenarioPrompt": "只做已授权产线的只读检查与受治理设定点写入。"
}
```

返回 `data.channelId`。本次实测：`ac5e403d-f04f-40fc-9d76-28d0e5ba2eae`。

### 6.2 创建并绑定作业员

```http
POST /api/workshop/channels/ac5e403d-f04f-40fc-9d76-28d0e5ba2eae/agents
{"name":"测厚作业员","role":"worker","harness":"omp"}
```

返回 agent。本次实测：`4058b8e1-a6a4-4d0b-85b6-5a419a3744fc`。

绑定语义：

- `channel.lineId` 决定该频道可见的产线范围；
- 频道内 agent 自动继承产线可读范围，不需要再单独写 `agent-node-bindings`；
- `wiredAgents` 在 `/api/health` 中反映已接线 agent 数；
- 通用频道请用 `channelMode=generic`，不要复用产线频道。

---

## 7. 运行期查询与写入

### 7.1 采样查询

```http
GET /api/workshop/daq/dn-6cf19729/samples?bucketMs=2000&limit=40
```

返回 `data.points[].avg`，用于基线/写后对比。

### 7.2 受治理写入

```http
POST /api/workshop/dcw/params/pp-6e9c615b/write
{"value":93.5}
```

本次实测：

- 当前值 95，目标 93.5，步长 1.5 ≤ 2：**200**，`ack=transport-ack`，`attemptId=wat-613f4a80-903`；
- 目标 89.2，步长 5.8 > 2：**409 `STEP_LIMIT_EXCEEDED`**；
- 目标 106，超出配方窗口 89–101：**400 `RECIPE_LIMIT_EXCEEDED`**。

### 7.3 Agent 工具

```http
POST /api/workshop/agent-tools/invoke
{
  "agentId":"4058b8e1-a6a4-4d0b-85b6-5a419a3744fc",
  "tool":"line_status",
  "args":{}
}
```

产线频道返回批次、配方、产品、打标样本数；通用频道返回“通用频道不开放产线工业工具。”

`daq_query` 用于取节点最近序列与工况判读；`param_proposal` 冷启动返回 `cold_start` + `doNothing`，无历史证据时不硬编方向。

---

## 8. 本次完整作业结果（50392 桌面后端）

| 项 | 实测 |
|---|---|
| 产线 | `ln-6b65269a` |
| 产品 | `pd-624f3ba6` |
| DAQ 节点 | `dn-6cf19729`（mqtt / 127.0.0.1:19830 / aw/sim/thick） |
| DCW 节点 | `dw-21884095`（mqtt / aw/sim/lineSp/set，stepLimit=2） |
| 配方 | `rc-130ffebb`，窗口 89–101 m/min |
| 频道 | `ac5e403d-f04f-40fc-9d76-28d0e5ba2eae`，`production_line_integrated` |
| 作业员 | `4058b8e1-a6a4-4d0b-85b6-5a419a3744fc` |
| 基线厚度 | 21 桶，均值 55.048 μm |
| 越步长写入 | 95→89.2，409 STEP_LIMIT_EXCEEDED（5.8>2） |
| 越窗口写入 | 106，400 RECIPE_LIMIT_EXCEEDED（窗口 89–101） |
| 合规写入 | 95→93.5，200 transport-ack |
| 写后厚度 | 末 10 桶 54.61→55.04 μm，**+0.787%**（降速增厚，方向正确） |
| 批次 | `rr-18c83585`，已打标 114 样本 |
| 采集健康 | nodes 58 / online 44 / produced 361 / dropped 0 / samplesStored 361 |

非产线对照：

- 通用频道 `a72330cc-b306-4ec9-b9b6-bbee340fd576`，agent `88092745-e2f8-4789-a769-6f9aa558323d`；
- 工具 148 个，含 `line_status`，实际调用被拒：“通用频道不开放产线工业工具。”；
- `save_memory`（带 title）200，返回 dedupKey。

---

## 9. 错误码与处置

| HTTP/错误码 | 含义 | 处置 |
|---|---|---|
| 401 | 未登录 / token 失效 | 重新登录；不要复用旧 token |
| 400 `RECIPE_LIMIT_EXCEEDED` | 超出配方工艺窗口 | 改目标值；窗口由配方 params 决定 |
| 409 `STEP_LIMIT_EXCEEDED` | 单步超过 `stepLimit` | 分多次写，每步 ≤ stepLimit |
| 409 写入锁 / 保持挂起 | 60s 写锁未释放，或写入已受理但未配置观测证实 | 等待锁过期；配置 `holdObserve.daqId` 或用过程量在作业侧证实 |
| 404/400 建线失败 | lineId/productId 不存在或不属于本线 | 先建线/产品，再建节点与配方 |

---

## 10. 生产环境变量

| 变量 | 生产值 | 说明 |
|---|---|---|
| `daq.mode` | 单机 `embedded`；厂区有真实 MQTT/Timescale 时 `external` | 本次为 embedded |
| `AW_MODE` | `home` | 原生/桌面启动必须 |
| `AW_HOME` / `AW_DESKTOP_HOME` | 真实业务 home | 固定数据目录 |
| `PORT` | 空闲端口，桌面默认 50392 | 与前端一致 |
| `NUXT_SESSION_PASSWORD` | 32 位以上随机串 | 生产独立生成 |
| `AW_IDENT_GATE` | 不设（开启） | 仅调试设 0 |
| `AW_TEST_DRIVER_ALLOW_PRIVATE` | 不设 | 仅隔离测试台设 1 |
| `AW_BENCH_MODE` / `AW_BENCH_ACK` | 绝不设置 | 会解除限流/互锁/节拍 |
| `AW_TRIAL_INTERVAL_MS` | 不设 | 设 0 会关闭防震荡节拍 |
| 设备 `allowPrivateHost` | 不设；仅单节点按需 | 生产用可路由 IP |

---

## 11. 系统设计评价

### 优点

1. **零外部依赖的嵌入式闭环**：Nitro + 进程内 MQTT broker + SQLite 时序库 + 磁盘对象存储，单机即可完成采集、写控、配方、审计，部署成本低。
2. **协议驱动抽象清晰**：DAQ/DCW 节点统一 `driver + driverConfig + templateRef`，modbus-tcp/rtu、opcua、mqtt、http 可共用同一套产线模型。
3. **OT 安全门是真正的硬门**：步长、配方窗口、写锁、可辨识性、SSRF 都在服务端执行，实测 409/400 按设计拒绝。
4. **频道/工具隔离有效**：通用频道拿不到产线工具；产线频道才有 `line_status`/`daq_query`，权限面收得比较干净。
5. **可观测性足够做验收**：health、infra、storage、DAQ 计数器、审计、批次样本数都能直接读取。

### 风险与改进建议

1. **单写者锁的体验问题**：同一 home 只允许一个后端写入。桌面端遇到手工后端占用时只显示“启动失败”，没有一键定位占用进程/改端口。建议启动器自动探测占用并提供“换端口/结束占用”按钮。
2. **cwd/home 耦合**：原生启动必须 `AW_MODE=home`，且需要 `shared/config/schema.json`。建议打包启动器强制注入，不把部署细节留给用户。
3. **SQLite 单机上限**：当前 58 节点、40–50 MB 时序库没问题；多产线、高频、长保留期会撞单写者与查询性能。超过单线边缘规模应切 `external` MQTT/Timescale。
4. **进程内队列的持久性**：崩溃时未消费队列可能丢失。关键产线建议 external broker 或落盘 WAL 队列。
5. **`objectStoreOnline=false` 的语义**：embedded 实际用本地磁盘，但字段显示 false，容易被误判为降级；建议区分 `external=false, localDisk=true`。
6. **小缺陷**：`save_memory` 缺 `title` 返回 200；空库登录 500；embedded 日志仍写“降级”。这些不影响主流程，但会干扰运维判断。

### 结论

这套系统适合**单线/边缘侧、弱网/无 Docker、需要把采集-写控-配方-审计打包到一台机器**的场景。架构方向是对的：把工业协议、治理门和 Agent 工具面收在一个进程里，现场落地成本低。当前更适合“单机边缘节点”而不是“多线 HA 中心”；如果要上多产线，优先把 MQTT/Timescale 切 external，并把单写者锁、对象存储语义和启动器做好。

---

## 12. 复现脚本

- 建线/建节点/配方/频道/Agent + 基线/越界/代理工具：`E:\codes\aw-bench-logs\job3.mjs`
- 合规步长写入 + 写后厚度对比：`E:\codes\aw-bench-logs\job6.mjs`
- 非产线频道与记忆工具：`E:\codes\aw-bench-logs\accept3.mjs`
- 健康/内置后端检查：`E:\codes\aw-bench-logs\check-prod.mjs`

运行示例：

```powershell
$env:AW_BASE='http://127.0.0.1:50392'
node E:\codes\aw-bench-logs\job3.mjs
node E:\codes\aw-bench-logs\job6.mjs
node E:\codes\aw-bench-logs\accept3.mjs
```
