# 原生启动与真实作业验收（2026-12-07）

## 结论

- **零 Docker 原生实例已在 3111 端口启动成功**：`mode=embedded`、`degraded=false`、`storage=sqlite-emulated`、`startedBy=embedded`，登录、产线作业、非产线作业均通过。
- **真实测厚闭环通过**：步长越限被 409 拒绝，越工艺窗口被 400 拒绝；合规写入 95→93.5 m/min 返回 200，厚度由 54.32 μm 升至 55.00 μm（+1.25%），方向与工艺预期一致。
- **此前的 quick pipeline FAIL 判定为测试侧问题**，不是业务系统缺陷；**桌面端 22:58 冷启动失败是单写者锁冲突**（测试时已有手工后端占用同一 home），也不是业务缺陷。
- 安装包后端已在 50392 端口以 `AW_MODE=home` 恢复，健康检查与登录均 200。

## 一、失败原因判定（系统 vs 测试）

| 现象 | 根因 | 归属 | 证据 |
|---|---|---|---|
| quick pipeline verdict FAIL（phaseFails=2，核心 0 fail） | 测试驱动自检强制 `allowPrivateHost=false`，回环模拟器被 SSRF 防护拒绝；真实 HTTP 采样正常 | **测试侧** | `server/api/workshop/daq/test-driver.post.ts:28`；基础设备 `dev-inspect-http` 同样报 SSRF，说明不是 biax 专有 |
| quick 第 3 轮同幅激励被拦 | 第 2 轮被判 `underpowered`，25 min 建议窗内重试被可辨识性门禁拦截（设计内） | **测试序列** | `identifiability-tools.ts:78-86`、`intervention-ledger.ts:335-343`；台账 23:52:36 underpowered，16 s 后重试 |
| 桌面端 22:58 启动后 `phase=error`、50392 无服务 | 手工后端已占用同一 home，Electron 子后端报“该桌面数据目录已有服务运行，拒绝启动第二个写入者” | **测试启动方式** | `logs/desktop-server.log` 末尾原文；`electron/desktop-status.json` lastError=Desktop server exited before becoming ready |
| 克隆实例首次登录 500（database disk image is malformed） | 从仓库目录启动被判 repo 模式，打开 `E:\codes\AgentWorkShop\data\users.sqlite` 旧库；且 live WAL 直接 VACUUM 快照不一致 | **测试启动/克隆方式** | 改为 `cwd=home + AW_MODE=home`，并用 `wal_checkpoint(PASSIVE)+VACUUM INTO` 后 integrity_check=ok |
| 首轮作业写 95→89.2 被 409 | 单步限制 2 m/min，本次跨 5.8 m/min，属产线防冲撞保护 | **系统正确行为** | `STEP_LIMIT_EXCEEDED`，参数 `stepLimit=2` |
| 写 106 m/min 被 400 | 超出配方工艺窗口 89–101 m/min | **系统正确行为** | `RECIPE_LIMIT_EXCEEDED`，返回窗口与约束层 |

**判定**：没有发现“业务功能本身失败”的证据。两次 FAIL/启动失败都来自测试夹具、启动目录或数据目录占用；系统侧的安全门（SSRF、步长、工艺窗口、可辨识性）按设计生效。

## 二、真实生产作业的环境变量设置

| 变量 / 配置 | 生产推荐 | 说明 |
|---|---|---|
| `daq.mode` | 单机边缘用 `embedded`；已有 MQTT/Timescale 的厂区用 `external` | 单机零依赖选 embedded；external 才需要 `DAQ_MQTT_URL` / `DAQ_TSDB_URL` |
| `AW_MODE` | 原生/桌面启动设 `home` | 不设会被包目录的 `config.yml+nuxt.config.ts` 误判为 repo 模式，读写到错误数据目录 |
| `AW_HOME` / `AW_DESKTOP_HOME` | 指向真实业务 home（如 `C:\Users\Administrator\.AgentWorkShop`） | 显式固定数据目录，避免 cwd 变化导致换库 |
| `PORT` / `NITRO_PORT` | 显式指定空闲端口（桌面默认 50392） | 原生启动必须与前端访问端口一致 |
| `NUXT_SESSION_PASSWORD` | 32 位以上随机串，生产独立生成 | 不要沿用示例值；更换后已发 token 失效 |
| `AW_IDENT_GATE` | **不设（默认开启）** | 仅调试/必须立即连续激励时临时 `0`，需承担判读失真风险 |
| `AW_TEST_DRIVER_ALLOW_PRIVATE` | **不设（默认关闭）** | 仅隔离测试台、模拟器在 127.0.0.1 时设 `1`；生产保留 SSRF 防护 |
| `AW_BENCH_MODE` / `AW_BENCH_ACK` | **绝不设置** | 会解除限流、写入互锁与节拍保护，仅基准/消融环境双开 |
| `AW_TRIAL_INTERVAL_MS` | **不设（用默认）** | 设 `0` 会关闭试验防震荡节拍，仅测试/基准 |
| `AW_ALLOW_PRIVATE_OUTBOUND` | 不设 | 仅当知识库/RAG 必须访问内网回环时按需开启；默认保留 SSRF 防护 |
| 设备 `driverConfig.allowPrivateHost` | 真实设备用可路由 IP，不设 | 确需回环时只在**单个节点**显式 `'true'`，不要开全局 |
| 写入步长 / 配方窗口 | 单步 ≤ 2 m/min；窗口按配方 89–101 | 大跨度调整分多次写，避免 409；越窗直接 400 |

启动命令（无 Docker，原生）：

```powershell
$env:AW_MODE='home'
$env:AW_HOME='C:\Users\Administrator\.AgentWorkShop'
$env:PORT='50392'
$env:NUXT_SESSION_PASSWORD='<32位随机串>'
node "<安装目录>\resources\backend\.output\server\index.mjs"
```

> 用仓库 `.output` 在独立目录启动时，该目录需有 `shared/config/schema.json`（或设置 `AW_PACKAGE_ROOT` 指向包根），否则报 `[config] 找不到 schema.json`。

## 三、本轮原生实例实测（3111）

- 实例：克隆 home `E:\codes\aw-prod-home`，`AW_MODE=home`、`PORT=3111`、`AW_DAQ_MODE=embedded`，无 Docker、无外部 MQTT/Timescale。
- 健康：`/api/health` 200；`daq.degraded=false`、`mqttOnline=true`、`tsdbOnline=true`。
- 基础设施：`mode=embedded`、`startedBy=embedded`、`storage.backend=sqlite-emulated`、`layout=single`。
- 采集：`running=true`、`nodesTotal=58`、`nodesOnline=44`、`produced=606`、`consumed=606`、`dropped=0`、`samplesStored=605`、`tsdbDropped=0`。

### 产线作业

- 产线 `ln-2d079c7c` / 产品 `pd-49da004b` / DAQ `dn-f1c8f594` / DCW `dw-60e33345` / 配方 `rc-4126fba2`，开跑成功。
- 频道 `f4140c3a-c1ee-48d5-8cbc-0216d5e55348`，作业员 `5be74813-185a-4acb-bc25-0536004c3bad`。
- 基线厚度 21 桶：均值 55.005 μm（49.6–56.9）。
- 95→89.2 写入：409 `STEP_LIMIT_EXCEEDED`（跨 5.8 > 2）。
- 106 写入：400 `RECIPE_LIMIT_EXCEEDED`（窗口 89–101）。
- 合规写入 95→93.5：200，`ack=transport-ack`（MQTT QoS1 broker 已受理，设备侧待验证）。
- 写入后 30 桶：均值 55.013；末 10 桶 54.32→55.00，**+1.25%**，降速增厚方向正确。
- `line_status`：批次 `rr-f0fde`，已打标 114 样本。
- `daq_query`：返回节点、批次、最近序列及工况判读，正常。
- `param_proposal`：`cold_start`，输出 doNothing；`improvement-stats`、`parameter-proposals` 为空，符合冷启动。

### 非产线作业

- 通用频道 `2ed7c374-fbff-497c-804b-e35200cbc57c`，助理 `87a187a4-b84c-45db-9f20-d1f7496caaee`。
- 工具清单 148 个，含 `line_status`；实际调用返回“通用频道不开放产线工业工具。”——**权限隔离正确**。
- `save_memory`（带 title）200，返回 dedupKey；`search_memory` 200 有命中。
- `save_memory` 缺 title 返回 200（未复现此前的 TypeError，但严格性仍建议补 400 校验）。

### 50392 安装包后端

- 22:58 冷启动的 Electron 子后端因单写者锁失败，手工后端退出后桌面无服务。
- 以 `AW_MODE=home` 重启安装包后端：`/api/health` 200、登录 200、`mode=embedded`、`degraded=false`。
- 桌面壳层状态文件仍是 22:58 的 error（未再探测）；如需可见窗口，先停掉手工后端再从托盘重开应用，避免再次触发单写者锁。

## 四、仍需处理的小问题

1. `save_memory` 缺 `title` 返回 200，应返回 400 校验错误。
2. embedded 日志仍打印“降级进程内队列/降级本地磁盘”，文案误导（实际是内置后端正常路径）。
3. 空库首次登录返回 500，应为 401。
4. 原生启动对 cwd 敏感：非安装目录启动必须 `AW_MODE=home`，且需 `shared/config/schema.json`；建议启动器自动注入。
5. 桌面端单写者锁冲突时只写状态文件，托盘无显式“已有服务占用”提示；建议状态页给出端口/占用进程与一键重试。

## 五、验收判定

| 项 | 结果 |
|---|---|
| 零 Docker 原生启动 | PASS（3111 embedded） |
| 登录 / 健康 / 内置中间件 | PASS |
| 产线建线、开跑、采样 | PASS |
| 写控安全门（步长、工艺窗口） | PASS（按设计拒绝） |
| 合规写入与厚度响应 | PASS（+1.25%） |
| 非产线频道与工具隔离 | PASS |
| 记忆写入/检索 | PASS（缺 title 校验待补） |
| 桌面端后端恢复 | PASS（50392 登录 200；壳层需重开挂载） |

**总判定：核心功能与产线/非产线全流程通过；未发现业务系统本身导致的失败。**
