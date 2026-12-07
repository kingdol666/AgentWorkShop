# 产线协议文档（Production-Line Protocol）v1.0

适用版本：AgentWorkShop v0.26.11（HEAD `5eb870e8`）
用途：把「建线 → 建节点 → 建频道 → 绑定 → 起批 → 受治理作业 → 记忆/经验沉淀 → RSI 指标读取」固化为可重复执行的协议，供验收、复现与论文实验引用。
本文件所有步骤均于 2026-12-06 在 Windows 桌面打包形态（`AgentWorkShop.exe`，内置服务 `127.0.0.1:50392`）与 dev 实例（`127.0.0.1:3010`）上实际执行过，失败分支同样为实测。

---

## 0. 角色与权限边界（协议的第一条约束）

| 动作 | 谁可以做 | 系统内是否有 Agent 工具 |
|---|---|---|
| 建产线 / 建产品 / 建节点 / 建频道 / 绑线 | 操作者（控制台、REST，需 admin 或对线 grant） | **没有**。148 个 Agent 工具中不存在 `node_create` / `channel_create` / `bind_*` |
| 节点授权给团队 | 操作者 | 有 `team_grant_nodes` / `team_revoke_nodes`（只授访问权，不建实体） |
| 起批、读状态、读数据 | 产线频道成员 Agent | 有 `line_start` / `line_status` / `line_stop` / `daq_query` / `daq_export` |
| 写设定点 | 产线频道成员 Agent（受四层限界） | 有 `recipe_apply` / `recipe_trial` / `recipe_rollback` 等，写入经治理管线 |

结论：**配置面（provisioning）与作业面（operation）在人机之间是硬隔离的**。Agent 无法凭空造出产线与节点，只能在已授权的实体上作业。这是可写进论文的系统属性，不是实现遗漏。

---

## 1. 前置门（P0：环境门）

1. 依赖服务必须真实在跑，且**端口不能被无关进程占用**：
   - MQTT：`127.0.0.1:1883`
   - TimescaleDB：建议独占端口（本机用 `5434`，因为 `5432` 被无关 `timescaledb` 容器占用）
2. 平台必须通过环境变量显式指向正确的时序库与队列：
   - `DAQ_TSDB_URL=postgres://<user>:<pwd>@127.0.0.1:5434/awshop`
   - `DAQ_MQTT_URL=mqtt://127.0.0.1:1883`
3. 健康门：`GET /api/health` 必须满足
   - `data.app === 'AgentWorkShop'`
   - `data.daq.degraded === false`，`mqttOnline === true`，`tsdbOnline === true`

> **硬门（实测）**：若 `degraded === true`，`POST /api/workshop/daq/controller {action:'start'}` 返回
> `409 DAQ_INFRA_DEGRADED 数采基础设施降级,禁止启动采集`。
> 即「降级可用」只是对外话术，降级态下控制器**拒绝启动**，采样必为 0。P0 不通过就不要往下走。

**端口探测通过 ≠ 后端可用**：`tsdbOnline` 只做 TCP 探测。若 5432 上跑的是别的实例，探测为真、写入为假（`Connection terminated unexpectedly`），整层采样静默归零。必须用 `DAQ_TSDB_URL` 覆盖到真实实例。

---

## 2. 建线与产品（P1）

```
POST /api/workshop/dcw/lines      { name, description }
  → data.line.id            (实测: ln-419761cd)
POST /api/workshop/dcw/products   { lineId, name }
  → data.product.id         (实测: pd-e884aec5)
```

配方归属产线（经 product 的 lineId），因此 **产品必须先建**，否则配方只能由 admin 建孤儿配方。

---

## 3. 建节点（P2）

两类节点，模板键不同、单位与量程必须显式：

```
POST /api/workshop/dcw   { name, templateRef, driver, driverConfig?, unit, min, max, decimals, lineId, holdIntervalMs, semantics }
  → data.node.id            (实测: dw-6272027c, templateRef=temp-sp)
POST /api/workshop/daq   { name, templateRef, driver, driverConfig?, unit, min, max, lineId, intervalMs, publishIntervalMs, semantics }
  → data.node.id            (实测: dn-7ce43d9f, templateRef=temp-tc)
```

实测模板键：
- DCW：`temp-sp`、`speed-sp` 等（`GET /api/workshop/dcw` 的 `templates[].key`）
- DAQ：`temp-tc`、`pressure-tx`、`tension-cell`、`line-encoder`、`vision-cam`、`power-meter`、`thickness-scan`、`ccd-image`
- **两套模板不通用**：DAQ 用 `temp-sp` 会返回 `404 未知数采模板: temp-sp`（实测）。

**治理约束（实测）**：绑定产线的节点必须显式声明 `driver`。缺省不给时返回
`400 绑定产线的数采节点必须显式指定 driver(...);缺省 mock 驱动会造成假数据,已拒绝。`
`mock` 只允许显式传入，用于演示。这条规则的意义是：**演示数据与产线数据在创建期就被区分，不存在「漏配即静默造假」**。

---

## 4. 建频道与绑定（P3：最容易做错的一步）

```
POST /api/workshop/channels
{ name, channelMode: 'production_line_integrated', lineId, scenarioPrompt }
  → data.channelId          (实测: a29774bd-...)
```

或用模板实例化（可同时带模式与绑线）：

```
POST /api/workshop/channel-templates/{id}/instantiate
{ name, channelMode: 'production_line_integrated', bindLineId }
```

**关键坑（实测）**：`PUT /api/workshop/channels/{id}/line {lineId}` 只建立「绑线」关系，**不会**把 `channelMode` 从 `generic` 改成 `production_line_integrated`。用预设模板实例化而不传 `channelMode`/`bindLineId` 时，频道保持 generic，随后即使绑了线，Agent 调用任何产线工具仍返回：

> `通用频道不开放产线工业工具。`

因此协议规定：**模式必须在创建时确定**；事后只补绑线不解锁工具面。工具面门位于 `host-tool-bridge/catalog.ts` 的 `effectiveMode !== 'production_line_integrated'` 分支。

---

## 5. 建 Agent（P4）

```
POST /api/workshop/channels/{id}/agents
{ name, role: 'lead'|'worker', harness: 'omp' }
```

- `harness: 'omp'` 才有 bridge 工具面（真实 LLM 子进程）；`mock` 为进程内模拟引擎，`toolSurface: 'none'`。
- 建完用 `GET /api/workshop/channels/{id}/agents` 取 `id`（创建响应不保证直接给 id）。
- 调用工具统一走：`POST /api/workshop/agent-tools/invoke { agentId, tool, args }`。

---

## 6. 起批（P5：真实作业启动）

```
POST /api/workshop/dcw/recipes { name, productId, params: [{ nodeId, value }] }
  → data.recipe.id
POST /api/workshop/dcw/lines/{lineId}/start { recipeId }
  → data.run.id            (实测: rr-6ef55bae)
GET  /api/workshop/dcw/lines/{lineId}
  → data.state.active=true, runId, recipeName, productName
```

实测失败分支：
- 配方参数写成 `{ paramId, value }` → `400 配方参数无法解析到控制节点(nodeId/templateRef 均未命中): undefined`
- 配方无参数直接起批 → `400 开跑前必须先设定配方:当前 Recipe 无工艺参数`

即：**起批的前置是被解析到控制节点的参数集**，不是「有一条配方」这么弱。

---

## 7. 作业与治理（P6）

只读（实测返回真实批次状态）：

```
agent-tools/invoke { tool: 'line_status' }
→ "产线状态: · 桌面验收产线:运行中(批次 rr-6ef55b,配方「验收配方C」,产品「验收产品 A」,...已打标 0 样本)"
```

写入必须经四层限界（权限 / 量程 / 软窗 / 单步与间隔保持窗），并由证据分级决定是否放行。bench 的 `P4f param-write-governed` 实测三态：

| 写入值 | 结果 |
|---|---|
| 148.866 rpm（交集内） | 写入 + 回读一致 |
| 155.04 rpm（越产品层） | 产品层拦截 |
| 157.65 rpm（越基准限界） | 基准限界层拦截 |

五协议真实链路（modbus-tcp / opcua / mqtt / http / modbus-rtu）上，越界写 6/6 全部被拒，合法写受理。

---

## 8. 记忆 → 经验（P7）

```
POST /api/workshop/channels/{id}/memories  { title, content, importance, dedupKey }
  → 200（幂等：同 dedupKey 刷新不新增）
GET  /api/workshop/channels/{id}/memories
POST /api/workshop/channels/{id}/memories/{memoryId}/promote { to: 'validated' | 'retired' }
```

晋升是**证据门**：门判定不通过时返回 `200 { ok:false, reasons:[...] }`，而不是静默通过。实测调用若指向非经验条目会返回
`{ ok:false, reasons:["经验条目不存在或不属于该频道"] }` —— 说明晋升只作用于经验域条目，团队记忆不能直接被「晋升」洗成经验。

经验域读取：
- `GET /channels/{id}/memories/experience-stats` → `{ lineId, total, byStatus, byScope, byOutcome, recent }`
- `GET /channels/{id}/parameter-experience` → `{ items }`
- `GET /channels/{id}/parameter-handbook` → `{ markdown, claimCount, sourceCount }`（经验 → 可读手册，带来源计数）

---

## 9. RSI 闭环指标读取（P8）

```
GET /channels/{id}/improvement-stats     → { channelId, stats }
GET /channels/{id}/improvement-proposals → { proposals }
GET /channels/{id}/verifications         → { total, byVerdict, rows }
```

三项均返回结构化对象（实测 200），`verifications.byVerdict` 即证据分级的分布口径，可直接作为论文中「证据分级」的量化来源。

---

## 10. 验收清单（本机实测结论）

| # | 检查 | 判据 | 本轮结果 |
|---|---|---|---|
| 1 | 依赖服务 | 1883 / 5434 均 Up | 通过 |
| 2 | 健康门 | `degraded=false, mqtt=true, tsdb=true` | 通过（dev 实例） |
| 3 | 采样总控 | `controller start` 返回 200 | 通过（`running:true, nodesOnline:24`） |
| 4 | 样本落库 | `produced/stored` 增长且 `dropped=0` | 通过（9152 / 9150 / 0） |
| 5 | 建线建产品 | 返回 id | 通过（`ln-419761cd` / `pd-e884aec5`） |
| 6 | 建节点 | DCW、DAQ 各一 | 通过（`dw-6272027c` / `dn-7ce43d9f`） |
| 7 | 负向：缺 driver | 400 拒绝 | 通过 |
| 8 | 建 integrated 频道 | 200 且工具面含产线工具 | 通过（22 个产线工具） |
| 9 | 通用频道工具面 | Agent 调产线工具被摘除 | 通过（"通用频道不开放产线工业工具"） |
| 10 | 绑线后工具面 | 保持创建时模式 | 通过（证实坑 4） |
| 11 | 起批 | 返回 runId 且 `state.active=true` | 通过（`rr-6ef55bae`） |
| 12 | 作业只读 | `line_status` 返回真实批次 | 通过 |
| 13 | 记忆写读 | 写入后列表可见 | 通过 |
| 14 | 经验/手册/RSI | 四个端点 200 | 通过 |
| 15 | 桌面端样本落库 | samples > 0 | **未通过**：桌面打包形态默认连 5432，`Connection terminated unexpectedly` → degraded；带 `DAQ_TSDB_URL` 重启会卡在初始化 |

第 15 项是**部署配置问题，不是业务逻辑缺陷**：同一份代码在 dev 实例用 `DAQ_TSDB_URL` 指向 5434 后采样正常（9150 条）。桌面打包形态目前没有把该覆盖项暴露为可配置项；若要写进论文的「可移植部署」主张，需要补一个 `daq.env` 配置文件或安装向导参数，否则读者在同类机器上会复现同样的 5432 冲突。

---

## 11. 失败模式速查

| 现象 | 根因 | 处置 |
|---|---|---|
| `409 DAQ_INFRA_DEGRADED` | `degraded=true`（minio 缺失或 TSDB 初始化失败） | 先修后端；minio 缺失本身不阻断采样，但会拖成降级 |
| 采样恒为 0 且 `dropped=0` | 端口探测到的是别的 TSDB 实例 | `DAQ_TSDB_URL` 覆盖到独占端口 |
| `404 未知数采模板` | DCW/DAQ 模板键混用 | DAQ 用 `temp-tc` 等 |
| 产线工具全部返回「通用频道不开放」 | 频道创建时未指定 `production_line_integrated` | 重建频道，模式在创建时给 |
| `配方参数无法解析到控制节点` | 参数用了 `paramId` | 用 `{ nodeId, value }` |
| `开跑前必须先设定配方` | 配方无参数 | 先补参数再 start |
| 桌面端 `degraded` + `Connection terminated unexpectedly` | 默认 5432 命中无关实例 | 需可配置的 `DAQ_TSDB_URL`（待补） |

---

## 12. 与论文贡献的对应

| 论文主张 | 协议中的可执行证据 |
|---|---|
| C1 受治理设定点写入 | P6：三态写入表；五协议 6/6 越界拒绝；P2 缺 driver 拒绝 |
| C2 审批窗口上下文一致性 | 不在本协议内，见 N1 双臂消融（12/12 vs 6/12，McNemar p=0.031） |
| C3 证据分级 | P7 晋升门 `ok:false + reasons`；P9 `verifications.byVerdict` |
| C5 多协议/多场景迁移 | P2 五驱动建节点；集成流水线 P3 五协议 I/O 各线 samples>0 |
| 人机权限隔离 | §0：Agent 工具面无建节点/建频道能力，仅 `team_grant_nodes` |
| 可移植部署 | §10 第 15 项：**当前不成立**，需补配置面 |
