# 内置中间件与无 Docker 部署评估（Embedded Deployment Assessment）

日期：2026-12-06　版本：AgentWorkShop v0.26.11（HEAD `5eb870e8`）
评估对象：DAQ 三件中间件（MQTT / TimescaleDB / 对象存储）的可替代性、桌面打包依赖、生产可用性
证据等级：代码级确认 + 本机实测（Windows 桌面打包端 `50392`、开发实例 `3010`、模拟器 `4011`）

---

## 一、结论（先看这三句）

1. **代码里三件中间件都已经有内置替代**：进程内队列（`InProcQueueAdapter`）、SQLite 时序库（`SqliteTimeSeriesAdapter`，WAL、支持 `queryTagged`/帧查询）、本地磁盘对象存储（`disk.adapter`）。
2. **但它们不是"一等后端"，而是"降级态"**：一旦真实 MQTT/Timescale 端口不可达，`degraded=true`，采集总控 `startAll()` 直接抛 `409 DAQ_INFRA_DEGRADED`，注释明确写着"手动 resume 也不能绕过启动屏障"。所以**当前版本要真采集，仍然必须 Docker（或外部 PG/MQTT）**。
3. **桌面打包端不携带 Postgres/MQTT 二进制**：`desktop/build.mjs` 只把 `docker-compose.yml` 打进产物，`daq.startInfrastructure: auto` 会去调宿主机的 `docker compose`。无 Docker 机器上，桌面端能启动、能建线起批，但采样恒为 0。

---

## 二、依赖矩阵

| 依赖 | 真实实现 | 内置替代 | 选择方式 | 实测行为 |
|---|---|---|---|---|
| MQTT broker | `eclipse-mosquitto:2`（compose） | `bus/inproc.adapter.ts`：有界环形队列 + 单消费泵 | `DAQ_MQTT_URL` 或 `daq.mqtt`；连不上自动回退 | 回退后 `backend='inproc'`，单进程内可用 |
| 时序库 | `timescale/timescaledb:pg16`（compose） | `storage/sqlite.adapter.ts`：`data/daq-timeseries.sqlite`，WAL | `DAQ_TSDB_URL` 或 `daq.timescale`；init 失败自动回退 | 桌面端实测 `layout.backend='sqlite-emulated'`，表已建、可写可查 |
| 对象存储 | `minio/minio`（compose） | `objectstore/disk.adapter.ts`：`data/daq-objects/` | `DAQ_OS_URL` 或 `daq.objectstore` | 不计入 `degraded`，图像帧降级不影响采集 |

补充事实：
- SQLite 适配器实现了 `query`、`queryTagged`、`queryTaggedPage`、`queryFrames`、`queryTaggedFrames`——**按批次/配方打标查询是支持的**，不是只能存不能查。
- SQLite 适配器**没有** rollup / 分层保留（`rollupEnabled:false`），跨保留期历史聚合不可用；这是内置后端与 Timescale 的实质差距。
- 进程内队列是**单进程**语义。桌面端 server 与 Agent 子进程都通过 HTTP 取数，因此单机场景够用；多机/多实例不行。

---

## 三、本轮实测证据（可直接引用）

### 3.1 桌面端确实在用内置 TSDB

```
GET /api/workshop/daq/storage
{"layout":{"backend":"sqlite-emulated","layout":"single",
 "rawRetentionH":720,"frameRetentionH":720,
 "rollup":{"enabled":false,...}}}
```

说明：桌面端连不上可用的 Timescale 时，已经**静默切到内置 SQLite** 并在其上建表运行。内置 TSDB 不是纸面能力。

### 3.2 同一状态下采集总控被硬拒

```
POST /api/workshop/daq/controller {"action":"start"}
409  数采基础设施降级,禁止启动采集:
     数采后端初始化失败,已降级并停采:Connection terminated unexpectedly。
     请先修复后端或调用 /api/workshop/daq/infra/reconnect。
```

同时 `GET /api/health` → `daq.degraded=true`；`GET /api/workshop/daq` → `running:false, samplesStored:0`。
但 `POST /dcw/lines/{id}/start` 仍返回 200（批次 `rr-2a95fa20`）——**批次门与采集门是两套门**，起批成功不代表在采样。

### 3.3 健康判定的"假绿"窗口

同一次启动里，先出现 `health.degraded=false, tsdbOnline=true`，而 `storage.backend` 已经是 `sqlite-emulated`。
原因：`degraded` 由端口探测决定（`infra.ts:243`），后端 init 失败只由 `markDaqInfraFailure()` 事后置位；两者有时序差。
**端口开 ≠ 后端可用**，这在 5432 被无关容器占用时尤其危险（本轮就是这么被坑的）。

### 3.4 桌面端配置面不可运维

- 把 `config.yml` 的 `daq.timescale` 改到 5434（独立库 `awshop_desktop`）后，桌面端连续两次卡在"初始化"，内置服务不监听。
- 回滚为默认 `5432 + 空口令 + awshop` 后，桌面端 70 秒内正常启动，`/api/health` 返回 `status=ok`。
- 结论：桌面端目前只认"默认值能跑"的那套配置，缺少配置校验与失败回退提示；用户手改 YAML 很容易把应用搞成打不开。

---

## 四、桌面打包到底依赖什么

| 项 | 是否随包 | 说明 |
|---|---|---|
| Electron 壳 + Nitro server | 是 | `.output/server/index.mjs` 与 `desktop/*` 一并打包 |
| `docker-compose.yml` | 是 | `desktop/build.mjs` 的 `EXTRA` 列表里 |
| Postgres / TimescaleDB 二进制 | **否** | 只能靠 Docker 镜像或外部实例 |
| MQTT broker 二进制 | **否** | 同上 |
| MinIO 二进制 | **否** | 且上游镜像已下架，compose 里这一项现在拉不起来 |
| SQLite（内置 TSDB） | 是 | Node 运行时自带，无需额外安装 |

因此"打包即用"目前成立的范围是：**UI + 业务库 + 内置 SQLite 存储**；"真实采集"不成立。

---

## 五、生产可用性判定

**评级：研究原型（TRL 5），不可直接投产。** 依据：

已通过（有实测）：
- 集成流水线 68 pass / 3 warn / 0 fail（跳过闭环块）；E1 三场景 100/100 合法写受理、100/100 结构越界拒绝、100/100 回读一致。
- 治理写入三态：交集内写入并回读一致；越产品层拦截；越基准限界拦截；配方窗口越界 400 且点名约束层。
- 五协议真实链路采样均 >0；MQTT 写入拿到 `transport-ack`，Modbus 写入拿到 `readback-verified`（确认级别被区分记录）。
- 工艺响应：线速 −6.1% → 膜厚 +3.05%（50 s 窗口，方向正确、幅度符合一阶滞后）。

阻断投产的问题（P0）：
1. **内置后端被 409 门判死**：无 Docker 即无采集，且提示语与"SQLite 仿真可用"自相矛盾。
2. **健康判定失真**：端口探测冒充后端可用，会出现"绿灯 + 0 样本"。
3. **桌面启动不稳**：改配置后卡"初始化"；需回滚才能启动；单实例锁表现不明确。
4. **配置面不可运维**：只能手改 YAML，无向导、无校验、无"恢复默认"入口。
5. **数据目录不隔离**：默认与开发实例共用 `awshop` 库；本轮已出现两个实例抢同一个库。
6. **安全默认值**：mosquitto 无鉴权、PG 口令落配置文件、admin 默认口令 `admin123`。

次要问题（P1）：
- SQLite 无 rollup/分层保留，长时间运行会退化为"只有原始样本"。
- 进程内队列不支持多实例。
- 控制台中文日志在 GBK 终端乱码（UTF-8 文件本身正常）。

---

## 六、无 Docker 改造方案（最小改动，按优先级）

### P0-1 引入 `daq.mode: embedded`

- 语义：`sqlite` + `inproc` + `disk` 视为**一等后端**，`degraded=false`，`startAll()` 放行，UI 显示 `Embedded` 徽标。
- 实现点：`infra.ts` 里把"端口不通"与"后端可用"解耦；`runtime-control.ts` 的 409 只对"选定后端不可用"生效。
- 验收：断网、无 Docker、无外部 PG/MQTT 的机器上，建线→起批→采样→查询全通，重启后 SQLite 数据仍在。

### P0-2 健康状态拆成两个字段

- `probe`: 端口/地址可达性。
- `backend`: 实际生效适配器（`timescale` / `sqlite-emulated` / `inproc` / `disk`）。
- `degraded` 只由 `backend` 是否满足当前 `mode` 决定，避免"假绿"。

### P0-3 桌面端首次启动向导

三选一：`Embedded（推荐，零依赖）` / `Docker（本机一键拉起）` / `External（填 URL）`。
选择结果写入 `config.yml`，不再依赖环境变量（本轮证明环境变量会让桌面端卡初始化）。

### P0-4 数据目录与库名隔离

- `data/daq-timeseries.sqlite`、`data/daq-objects/` 与业务库分目录。
- 每个 profile 独立库名（`awshop_<profile>`），避免与开发实例共用。

### P1 打包与运维

- 不捆绑 Postgres（体积与许可），Embedded 作默认；Docker 作为"高性能可选"。
- 增加 `aw doctor`：检查端口占用、后端类型、数据目录可写、Docker 可用性。
- 增加 `aw config set daq.*` 的命令行入口（配置里已提到，但桌面端未暴露）。

---

## 七、对论文表述的约束

可以写：
- "平台内置 SQLite 时序后端与进程内队列，可在无外部中间件时保存与查询带批次标签的样本。"

不能写（当前版本不成立）：
- "无依赖即可完整运行"——降级态停采是硬事实。
- "自动降级保障连续采集"——实际是"自动降级 + 停采"。

若要把"可移植部署"做成贡献，建议先落 P0-1/P0-2，再用一台干净机器做一次"零 Docker 安装→建线→采样→重启留存"的端到端计时实验，作为部署可用性的量化证据。

---

## 八、本轮验收补充结论

| 问题 | 结论 |
|---|---|
| 必须连 Docker 的 TSDB 吗 | 当前版本：真采集必须（Docker 或外部 Timescale）；内置 SQLite 可存可查，但被 409 门停采 |
| 有内置 TSDB 吗 | 有，`SqliteTimeSeriesAdapter`，已在桌面端实际生效（`backend=sqlite-emulated`） |
| 其他依赖是否都能内置 | MQTT → 进程内队列；对象存储 → 本地磁盘；三者代码齐备，缺的是"一等后端"的产品化 |
| 桌面打包能否零依赖采集 | 不能，包内无 PG/MQTT 二进制，且 409 门阻断 |
| 系统能否投产 | 不能，属研究原型；治理与采集链路可信，部署与运维面不达标 |
| 产线集成是否无误 | 业务链路无误（建线/建点/配方/起批/采集/治理写/批次查询均实测通过）；部署链路有硬伤 |
| 闭环优化思路 | 层级设计合理（权限/量程/软窗/单步+保持窗 + 证据分级 + HITL + 回滚兜底），但缺稳定性、扰动抑制与耦合矩阵验证；本轮只验证了单回路方向性响应 |
