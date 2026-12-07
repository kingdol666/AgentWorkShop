# 二轮验收记录：零 Docker 冷启动 + 产线/非产线作业

- 日期:2026-12-06 22:58 – 23:55
- 构建:HEAD `5eb870e8` / v0.26.11,桌面安装版(`%LOCALAPPDATA%\Programs\agentworkshop`)

## 1. 冷启动（Docker 全停）

| 步骤 | 结果 |
|---|---|
| Docker 依赖 | `docker ps --filter name=awshop` 为空（mosquitto/timescale 均已停） |
| 强退桌面端 | 4 个 GUI 进程 + 后端 PID 32104 全部退出，端口短暂占用后释放 |
| 重新启动 EXE | 22:58:07 启动，22:59:54 健康检查通过（约 47 s） |
| 新进程 | GUI 48608/50020/72668/72972；后端 24512（22:58:07 创建） |
| 启动后状态 | `status=ok`，`daq.degraded=false`，`mode=embedded`，`startedBy=embedded` |
| 时序后端 | `sqlite-emulated`（`data/daq-timeseries.sqlite`） |
| 连接重检 | `POST /daq/infra/reconnect` 返回 `embedded / degraded=false` |

结论：无 Docker、无外部 MQTT/Timescale/MinIO 时，桌面端可自行启动并完成内置服务连接。

## 2. 产线作业（第二轮，真实 modbus-tcp）

- 产线 `ln-52438f8f` / 产品 `pd-88fd3fea` / DAQ `dn-e07e4816` / DCW `dw-ae509f1d` / 配方 `rc-6e7f5b1c`
- 频道 `b48e85db-62bb-4f15-9c97-9e836e1b99c7`，Agent `21be2503-d937-466e-899b-8c30dd8e4a87`
- 批次已启动，工艺窗口 `191.6–208.4 ℃`
- 采样：30 s 内 29 点，均值 200.159 ℃（199.1–201.1）
- `line_status`：运行中，批次 `rr-81f9a`，已打标 30 样本
- `daq_query`：返回真实 modbus-tcp 节点数据（含时间窗与降采样说明）
- 受治理写入：`207.9 ℃` → `ack=readback-verified`，readback 207.9
- 越界写入：`250 ℃` → `400 RECIPE_LIMIT_EXCEEDED`（有效区间 191.6–208.4）
- `param_proposal`：`cold_start`，输出 doNothing（无 validated 经验时不硬编方向）

## 3. 非产线作业（通用频道）

- 频道 `e9f7b973-23a8-43ec-9f81-7d14d65fae23`，Agent `4f704f89-ed7e-43cc-9ede-e76f1096b5f7`
- 工具清单 148 项，包含 `line_status`，但调用被拒：`通用频道不开放产线工业工具。`
- 记忆写入：`save_memory(title/content/scope=shared)` 成功，返回 dedupKey
- 记忆检索：`search_memory("二轮验收")` 命中 2 条（shared score 0.94 / private 0.912）

结论：通用频道可执行非产线知识/记忆类作业，工业工具在调用层被硬门拦截。

## 4. 数据持久化

- 重启前节点 `dn-d140912d` 仍可查询 120 个分钟桶，时间范围 21:38–23:37，**跨越 22:58 重启**
- 旧产线 `ln-266ddaba` 仍在产线列表，当前共 12 条线
- 说明业务库与 SQLite 时序库在冷启动后完整保留

## 5. Pipeline 回归

| 运行 | 结果 | 说明 |
|---|---|---|
| integrated（重启前，同构建） | **67 pass / 4 warn / 0 fail — PASS** | run `20261206142428-1i48`，5 协议采样、治理 100%、兜底回滚 120 s、双拉线 24.88 μm 达标 |
| quick（重启后，seed 42） | 51 pass / 6 warn / **0 fail**，判定 FAIL | 2 个 phase 因 warn 触发硬门 |

quick FAIL 的两个根因（均有明确证据，不是产线作业失败）：

1. **可辨识性冷却窗**：上一轮 integrated 对同一节点的干预被判“欠功效（不可辨识）”，其建议试验窗未过期（≈0–2 min），quick 立即复用同一 seed/节点再次激励被门禁拦下。这是防止重复欠功效试验的安全设计。
2. **biax 合成设备 inspect 自检**：`driver tests: … inspect✘`，其余 8 个设备通过；属 biax 合成 HTTP 设备的自检项，不影响真实 5 协议采样（integrated 中 http 采样正常）。

## 6. 本轮确认的缺陷

| 级别 | 问题 | 证据 |
|---|---|---|
| 中 | `save_memory` 缺 `title` 时抛 TypeError（`reading 'replace'`），应返回 400 参数校验 | 工具调用返回“记忆写入被拒绝: Cannot read properties of undefined…” |
| 中 | 空库登录返回 500（应 401）；首次启动期强杀会损坏 `users.sqlite` | `database disk image is malformed` |
| 低 | embedded 日志仍写“降级进程内队列/降级本地磁盘” | 启动日志 |
| 说明 | 通用频道拦截全部 `aml_*` 工具（`isProductionTool` 将 `aml_` 归为产线工具） | 若建模频道另有专用模式则属设计；否则应放开 |

## 7. 判定

- 零 Docker 冷启动：**通过**
- 内置服务连接检查：**通过**
- 产线作业（建线/节点/配方/频道/Agent/数采/受治理写/越界拒绝）：**通过**
- 非产线作业（模式门 + 记忆写入/检索）：**通过**
- 数据持久化：**通过**
- 全量 integrated pipeline：**PASS（67/0）**
- quick pipeline：核心 51 项 0 fail，但因安全冷却窗与 biax 自检 2 个 phase warn 判 FAIL；需换 seed/等待冷却窗或在干净 home 复跑才能全绿
