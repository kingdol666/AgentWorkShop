# 数据持久化与存储

AgentWorkShop 的每一类运行数据都落在数据目录里的确定位置，重启、关机、升级后仍在：采集样本进时序库，频道 / 会话 / 消息 / 记忆 / 审计进 SQLite，节点、绑定、配方与下发批次进 JSON 仓库，桌面端日志按追加写。本页说明每类数据在哪里、重启后怎么恢复、保留期与归档怎么工作，以及统计数字从哪里来。

## 数据目录在哪里

| 运行形态 | 配置根 | 默认数据目录 |
|---|---|---|
| CLI / Web | `AW_HOME`，缺省 `~/.AgentWorkShop` | `<配置根>/data` |
| 桌面端 | `AW_DESKTOP_HOME`，其次 `AW_HOME`，缺省 `~/.AgentWorkShop` | `<配置根>/data` |
| 源码仓内 | 向上找到的 `<项目>/.AgentWorkShop` | `<配置根>/data` |

- 设置项 `storage.dataDir`（重启生效）可以把数据目录指到别的磁盘：绝对路径直接用，相对路径相对配置根。留空即默认。
- 环境变量 `AW_DATA_DIR` 优先级最高，适合隔离试用。
- 桌面端以家目录作为后端的工作目录；Web 端与桌面端共用同一个家目录时由 `.runtime/data.lock` 保证单写者。

## 每类数据落在哪里

| 数据 | 位置 | 说明 |
|---|---|---|
| 采集样本、向量/图像帧 | `daq-timeseries.sqlite`（表 `daq_samples`、`daq_frames`） | 时序库，见下节 |
| 频道、成员、会话、消息、记忆、分析报告、HITL、审计 | `workshop.sqlite` | 主库，上百张表（`channels`、`channel_sessions`、`messages`、`agent_memories`、`analysis_reports`、`approval_history`、`audit_log`…） |
| 用户与令牌 | `users.sqlite` | 独立于主库 |
| 数采节点 / 自定义 API / 设备孪生 | `daqs.json`、`custom-apis.json`、`device-twins.json` | JSON 仓库 |
| Agent ↔ 节点绑定 | `agent-node-bindings.json` | JSON 仓库 |
| 配方 / 下发批次 / 写 journal / 活动运行窗 | `dcw-recipes.json`、`dcw-runs.json`、`dcw-writes.json`、`line-runs.json` | 批次环形保留 200 条、写 journal 3000 条；SQL 镜像在 `workshop.sqlite` |
| 导出 | `daq-exports/`、`api-exports/`、`mes-exports/` | 每次导出一个子目录 + manifest |
| 归档 | `archives/`（可用 `storage.archiveDir` 改） | gzip JSONL + `manifest.json` |
| 自动备份 | `backups/` | 三个 SQLite + 顶层 JSON |
| 日志（桌面端） | `<家目录>/logs/desktop-server.log` | 追加写，跨重启累积 |

JSON 仓库统一走原子写入（先写 `.tmp-<pid>` 再改名）；读到损坏文件时会把原文件改名保留为 `<name>.corrupt-<时间>`，然后用默认值启动，不会用半截数据覆盖原文件。

## 时序库

- 默认后端是本地 SQLite（`data/daq-timeseries.sqlite`，WAL 模式）；配置 `DAQ_TSDB_URL`（或 `daq.mode` 的外部基础设施）可切到 TimescaleDB，业务代码不改。
- 样本主键是 `(node_id, ts_ms)`，同键首写胜出；值不同的重复写入会被计数丢弃而不是静默更正。
- 每条样本带 `ingested_at`（入库时间）：保留期清理要求事件时间与入库时间都过期，离线补采的旧点不会被误删。

### 累计样本统计口径

仪表盘「累计采集样本」与数采控制卡「入库」读取的是时序库里的真实行数（`TsdbPort.persistedStats`），启动和首次访问即从库里恢复，写库成功后递增，所以每次重启看到的累计量不会归零。v0.38.2 之前的版本读的是进程内计数器，重启后从 0 重算——数据一直都在库里，变的只是统计口径。

需要区分两个口径：

| 字段 | 含义 | 用在哪 |
|---|---|---|
| `samplesStored` | 时序库已持久化样本总数，跨重启累计 | 仪表盘累计 KPI、数采控制卡「入库」 |
| `samplesStoredSession` | 本进程启动以来入库的样本数 | 数采管线漏斗（已发布 / 已消费 / 已入库三根柱同为本次运行口径） |

两者都在 `GET /api/workshop/daq` 的 `controller` 与 `meta` 里返回。保留期清理或归档删除了行之后，累计数会随之减少——这是真实行数，不是只增不减的计数器。

## 保留期、归档与清理

| 设置项 | 默认 | 含义 |
|---|---|---|
| `daq.tsRetentionH` | 720（30 天） | 原始样本保留窗口；清理在启动时和每 30 分钟执行 |
| `daq.frameRetentionH` | 720 | 向量/图像帧保留窗口 |
| `storage.archiveAfterDays` | 30（0 = 关闭） | 归档阈值：到期样本先写成 gzip JSONL 再从热库删除 |
| `storage.archiveDir` | 空 = `<数据目录>/archives` | 归档目录 |
| `storage.archiveRetentionDays` | 365（0 = 永久） | 归档文件保留天数 |
| `storage.cacheRetentionDays` | 7（0 = 不清理） | 缓存 / 临时文件 / 旧导出清理阈值 |
| `storage.keepExports` | 50 | 每个导出目录最多保留的导出数 |
| `storage.autoMaintenanceEnabled` | true | 后台定时维护开关 |
| `storage.maintenanceIntervalMs` | 21 600 000（6 小时） | 定时维护间隔（10 分钟 – 24 小时） |
| `storage.vacuumAfterArchive` | true | 归档删除后执行 SQLite VACUUM |

### 归档在保留期清理之前

v0.38.3 起，保留期清理与归档的先后关系是确定的：只要归档开启（默认），清理任务先把「完整早于保留截止」的 UTC 日归档成功，再由归档器删除刚写盘的那批行；归档失败时过期数据原样留在热库，下一轮再试——不会出现被清理抢在归档前直接删掉的情况。

- 只归档完整的 UTC 日：截止点落在一天中间时，这一天的数据等到整日过期后再归档，热库里多留最多 24 小时。
- 已归档日里后来到达的旧行（离线补采回放等）写进 `.late-<时间戳>.jsonl.gz` 增量块后再删除，同样不丢数。
- 归档阈值晚于保留期时以保留期为准（保留期是硬上限，到期数据必须先归档）；归档关闭（`storage.archiveAfterDays = 0`）时恢复为按保留期直接分批删除。
- 归档按 5 000 行分页、页间让出事件循环，gzip 走线程池：大日块归档期间采集写入与健康探针照常运行。

### 归档文件格式

每个日块一个文件：`daq_samples-<YYYY-MM-DD>.jsonl.gz`（UTC 日），每行一条原始记录 JSON。`manifest.json` 记录每个块的 `kind`、`dayStartMs` / `dayEndMs`、`cutoffMs`、`file`、`rows`、`bytes`、`sha256`、`createdAt`；写入顺序是先文件、再 manifest、最后删除，任何一步失败都保留源数据。预演（dry-run）只返回计划不落盘。

## 其它数据的保留期

主库也有定期清理（每 24 小时，可用 `retention.disabled` 或 `AW_RETENTION_DISABLED` 关闭）：消息 30 天、`audit_log` 90 天、`approval_history` 180 天、`analysis_reports` 与优化器运行记录 365 天；Agent 记忆 `memory.expire_days` 180 天、会话记忆 14 天。这些是默认值，按合规要求调整。

## 备份

`backups/` 每 24 小时自动备份一次（启动后 2 分钟首跑），保留 7 份（`backup.interval_hours`、`backup.keep`；`backup.disabled` 或 `BACKUP_DISABLED` 关闭）：`workshop.sqlite`、`users.sqlite`、`daq-timeseries.sqlite` 三个库在 WAL checkpoint 后复制，顶层 JSON 平铺复制，对象存储子树整体复制。

## 日志

桌面端把后端的标准输出/错误追加到 `<家目录>/logs/desktop-server.log`（默认只记 ≥800 ms 的慢请求与 5xx，设置 `AW_API_LOG_ALL=1` 记全部）；CLI / Web 形态的日志是标准输出上的 JSON 行，由运行环境决定去向。

## 管理与排查

设置页「数据存储与归档/清理」面板提供用量统计、归档与清理（含预演）；对应管理员接口：

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/workshop/storage/summary` | 用量：时序库行数与大小、各目录占用、归档与缓存、生效设置 |
| POST | `/api/workshop/storage/archive` | 归档：`{ olderThanDays?, dryRun?, maxDays?, vacuum? }` |
| POST | `/api/workshop/storage/cleanup` | 清理：`{ dryRun?, cacheRetentionDays?, keepExports?, archiveRetentionDays? }` |
| POST | `/api/workshop/storage/maintenance` | 归档 + 清理 + 用量一次完成：`{ dryRun?, olderThanDays?, maxDays? }` |

```bash
# 预演：看会归档哪些日块，不落盘不删除
curl -X POST http://localhost:3001/api/workshop/storage/archive \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"dryRun":true,"olderThanDays":30}'
```

排查「样本数不对」时先对三处：`GET /api/workshop/storage/summary` 里的时序库行数、`GET /api/workshop/daq` 的 `samplesStored`、以及是否刚执行过归档/清理（累计数会随删除减少）。

## 验收

持久化口径在真实桌面端验证：采集进行中静默升级并重启，累计样本数从时序库恢复且与库内行数一致；旧样本、频道、绑定、配方批次、HITL 历史、日志跨重启可查（见版本更新日志 v0.38.2 / v0.38.3）。自动化回归：`tests/r68-daq-persisted-samples-total.test.ts`、`tests/r69-storage-archive-before-retention.test.ts`、`tests/r66-storage-maintenance.test.ts`。
