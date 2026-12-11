# 产线协议接入与工况作业手册（模拟孪生 → 供给 → Channel → 数采/数控 → 轨迹）

本手册把仓库内已有的 onboarding 脚本与 skill 串成一条可复现的链路，用于**新协议/新点位**的接入演练与验收。
所有示例都以隔离实例（`AW_MODE=home` + 独立 `AW_HOME` + 独立端口 + 模拟器影子树）为前提；
物理产线接入必须走 `aw-line-onboarding` 的真实设备阶段与停线/割接纪律，不能直接套用本文的 V2/V3 写测试。

## 0. 前置与隔离

- Node.js 24（`node:sqlite`）、仓库根已构建 `.output`：`node bin/aw.mjs build`。
- 新实例：`AW_MODE=home`、`AW_HOME=<空目录>`、`AW_DATA_DIR=<空目录>/data`、`NITRO_HOST=127.0.0.1`、独立 `NITRO_PORT`。
- 模拟器源码在 `plc-node-simulator/`，根 `pnpm install` 已装好依赖。
- 模拟器影子树必须独立：`--sim-port 4034 --shadow <临时目录>`，禁止占用共享 :4010 或他人影子树。
- MCP/Agent 工具面不是必需：本文的 HTTP 脚本在未开 MCP 时也能完成供给与验收。

常用 skill（执行细节以此为准）：

- `.agents/skills/aw-line-onboarding/SKILL.md`：协议 → 点位 → 节点 → 频道 → V1–V6。
- `.agents/skills/aw-plc-sim-twin/SKILL.md`：文档/平台节点 → 模拟孪生（SV/PV 动力学）。
- `.agents/skills/aw-protocol-onboarding/SKILL.md`：逐协议 driverConfig 与连通性。
- `.agents/skills/aw-live-acceptance-round/SKILL.md`：隔离实例、证据与报告规范。

## 1. 协议 → 孪生蓝图（模拟优先）

蓝图最小形状（`sim-twin.mjs` 头注为准）：

```json
{
  "devices": [{
    "id": "r29-extruder",
    "name": "R29 挤出主机",
    "protocol": "modbus-tcp",
    "port": 37562,
    "unitId": 1,
    "signals": [
      { "id": "line-speed-sp", "name": "线速SP", "unit": "m/min", "min": 20, "max": 60, "decimals": 1, "kind": "sp", "initial": 35 },
      { "id": "thickness-pv", "name": "膜厚PV", "unit": "um", "min": 0, "max": 100, "decimals": 2, "kind": "pv",
        "dynamics": { "base": 40, "tau": 5, "noise": 0.15, "follows": [{ "sp": "线速SP", "gain": -0.35 }] } }
    ]
  }]
}
```

- `kind:'sp'` 生成可写设定值；`kind:'pv'` 生成随 SP 变化的测量值（`follows` 为因果耦合）。
- 量程/单位/精度只能来自协议文档或用户确认；缺失时停下来问，禁止猜测。
- `protocol` 支持 `modbus-tcp / modbus-rtu / mqtt / opcua / http`；寄存器地址由模拟器导出，不要手抄。

## 2. 启动孪生并自证归属

```bash
node scripts/onboarding/sim-twin.mjs \
  --blueprint <blueprint.json> --sim-port 4034 --spawn \
  --shadow <临时目录>/simulator
```

产物（末行 JSON）：`{ simBase, shadowDir, devices, totalSignals, bundlePath, endpoints }`。
`bundlePath` 是后续 `provision-line/verify-line` 的归属证明，必须原样传给
`AW_ONBOARD_ATTESTATION`；没有它脚本会拒绝接入（防止误连到别人的实例）。

导出驱动配置：

```bash
curl -s http://127.0.0.1:4034/api/nodes/<deviceId>/export
```

`items[].driverConfig` 直接喂给平台；`items[].signal` 是信号名，不是 `name`。

## 3. 平台供给（线 + DCW/DAQ + 配方 + 批次）

`provision-line.mjs` 输入：

```json
{
  "line": { "name": "R29 验收产线", "description": "模拟孪生 Modbus TCP", "simulated": true },
  "nodes": [
    { "kind": "dcw", "name": "线速SP", "driver": "modbus-tcp", "driverConfig": { "...": "来自 export" },
      "unit": "m/min", "min": 20, "max": 60, "decimals": 1, "stepLimit": 2, "holdIntervalMs": 120000,
      "templateRef": "dcw-temp-sp" },
    { "kind": "daq", "name": "膜厚PV", "driver": "modbus-tcp", "driverConfig": { "...": "来自 export" },
      "unit": "um", "min": 0, "max": 100, "decimals": 2, "intervalMs": 1000, "templateRef": "daq-temp-tc" }
  ],
  "recipe": { "name": "R29 基线配方", "params": [{ "node": "线速SP", "value": 35, "min": 20, "max": 60, "stepLimit": 2 }] },
  "product": { "name": "R29 光学膜" },
  "startLine": true
}
```

```bash
AW_BASE=http://127.0.0.1:<port> AW_TOKEN=<token> \
AW_ONBOARD_ATTESTATION=<bundlePath> \
node scripts/onboarding/provision-line.mjs <config.json>
```

末行摘要：`{ lineId, dcw:{<名称>:<id>}, daq:{<名称>:<id>}, recipeId, productId, reused }`。
脚本会启动全局采集总控（缺省 5s 间隔），并开跑批次；失败时按脚本输出逐项定位。

## 4. 接入验收（V1–V3 等价检查）

| 检查 | 端点 | 判据 |
| --- | --- | --- |
| 数采落库 | `GET /api/workshop/daq/:id/samples?limit=10` | `data.points` 非空且随时间推进（响应字段是 `points`，点是 `{ at, value, state }`，`at` 为 epoch ms） |
| 越界拒绝 | `POST /api/workshop/dcw/:id/write {"value": <超上限>}` | 400（四层限界），设备值不变 |
| 合法写回读 | `POST /api/workshop/dcw/:id/write {"value": <步长内>}` → `POST /api/workshop/dcw/:id/read` | 回读与目标一致（±精度） |
| 因果跟随 | 写后等待 τ 的 2–3 倍，再查 PV samples | PV 向预期方向移动（孪生动力学，不代表物理保真） |
| 配方在册 | `GET /api/workshop/dcw/recipes` | 参数按节点名解析、窗口/步长正确 |
| 频道绑线 | `POST /api/workshop/channels {lineId,...}` | `channelMode=production_line_integrated`，成员可见线上下文 |

采集总控：`POST /api/workshop/daq/controller {"action":"start"}`（幂等）；状态/依赖：
`GET /api/workshop/daq/infra`（Docker/embedded 模式、MQTT/Timescale/对象存储在线与否、端口重定位）。

## 5. AgentChannel 与工况作业

1. 建频道时直接带 `lineId`（或后续绑定）：频道绑定 = 全员只读线上下文；写仍按节点授权。
2. 加成员：`POST /api/workshop/channels/:id/agents`，`harness` 可选 `mock`（机制验证）或 `aw-pi`（真实模型）。
   `aw-pi` 的受管模型目录是 `<AW_HOME>/harness/aw-pi/models.json`，`config:{provider,model}` 指向其中条目。
3. 群聊 / 任务派发：`POST /api/workshop/channels/:id/chat/messages`（`mentions` 用成员实例 id）
   或 `POST /api/workshop/channels/:id/tasks`。`@` 投递会落到**会话 clone**，断言回复时按 `senderName` 前缀匹配，不要拿模板 id 比对。
4. 线读取工具：`line_context`（实时状态/活动配方/闭环状态）、`ops_log`、`recipe_log`、`dcw_journal`；
   写/判/回退工具为 `dcw_control`、`dcw_judge`、`dcw_rollback`（受权限模型 v2 与 HITL 约束）。
   先用只读任务验证 Agent 能读到线名/配方，再考虑写权限。
5. 写操作：`manual` 来源需人工/HITL；自动来源受 stepLimit/保持间隔/权限模型约束。
   任何写失败都必须 fail-closed，不允许把“API 200”当作设备已生效。

## 6. 轨迹与日志

- 数控写入：`dcw_write_attempts` / `GET /api/workshop/dcw/:id/param-ledger`，记录 actor、来源（manual/agent/optimizer）、旧值/新值/回读结果。
- 数采样本：`daq_samples`（`node_id, ts_ms, value, state, line_id, product_id, recipe_id, run_id`）。
- 产线日志：`GET /api/workshop/ops-logs?lineId=<id>`；审计：`GET /api/workshop/audit`。
- 前端页面：`/dcw`（数控）、`/daq`（数采/基础设施）、`/logs`（日志）、`/optimizer`（优化/RSI）、
  `/analysis`（分析）、`/operations`（值班/操作面）。
- Agent 可读性：绑定线后 `line_context` 返回当前批次/配方/参数窗口；只读工具不会产生写轨迹。

## 7. RSI / 闭环优化边界

- 优化侧入口：`/optimizer` 页与 `/api/workshop/optimization/{profiles,bindings,runs,solve}`。
- 闭环成立的前提：线在跑、DAQ 有样本、配方有 stepLimit、优化档案已发布并绑定到节点/线。
- `optimization` 结果不等于物理最优；模拟孪生只验证流程、治理与数据链，不能宣称工艺收益。
- 写回必须经权限模型/HITL 与回读证实；越界、步长超限、离线一律拒绝并留痕。

## 8. 本次隔离验收记录（0.27.0）

- Web：项目工作目录/分组/IDE/归档 21/21；见 `D:/tmp/aw-r29-web-e2e/<时间戳>/report.json`。
- 桌面：Electron 桥、原生目录框取消、项目会话、IDE 落盘、打开目录 10/10；见 `D:/tmp/aw-r29-desktop-e2e/<时间戳>/report.json`。
- aw-pi + `ustc/qwen-flash`：真实群聊回合、工具痕迹、健康检查 10/10；见 `D:/tmp/aw-r29-qwen-accept.mjs` 运行记录。
- 产线（模拟孪生 Modbus TCP）：孪生 4 信号 → 2 DCW + 2 DAQ + 配方 + 批次；样本、写入/回读、PV 跟随、轨迹、日志与 qwen-flash `line_context` 只读汇报；见 `D:/tmp/aw-r29-line-e2e/<时间戳>/report.json`。
- Docker/embedded：`GET /api/workshop/daq/infra` 与 `/daq` 页的基础设施状态面；Docker 模式按数据目录派生独立 compose 项目，不接管既有容器。
- 边界：Windows 主机、模拟设备、mock/真实模型混合；未做物理 HIL、未做真实 MES 凭据接入、未宣称 Mimosa 全量安全结论。
