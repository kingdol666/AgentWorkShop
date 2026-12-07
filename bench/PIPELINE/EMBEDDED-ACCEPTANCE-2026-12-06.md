# 零 Docker 内置中间件 · 端到端验收记录

- 日期:2026-12-06
- 构建:HEAD `5eb870e8` / v0.26.11,`.output` 19:50 构建
- 验收对象:桌面端安装版(embedded)+ 集成 pipeline(integrated, seed 42)

## 1. 部署形态:零 Docker

| 项 | 结果 |
|---|---|
| 桌面端 `GET /api/workshop/daq/infra` | `mode=embedded, startedBy=embedded, degraded=false` |
| 时序库 `GET /api/workshop/daq/storage` | `backend=sqlite-emulated`(单机,720h 原始/帧保留) |
| 队列 / 对象存储 | 进程内队列 + 本地磁盘 `data/daq-objects/` |
| Docker 依赖 | `awshop-daq-mosquitto`、`awshop-ts-5434` 已 `docker stop`;`docker ps --filter name=awshop` 为空 |
| 停容器后采集 | `samplesStored` 2069 → 2075 持续增长,`dropped=0` |

结论:MQTT / Timescale / MinIO 三件外部中间件已由内置实现替代,启动不再探测 1883/5432/9000,也不需要 Docker。
"自动选端口"在 embedded 下不再涉及依赖端口;应用端口在冲突时改用空闲口(本次实例 3099 被占后启用 3101,桌面端自选 50392)。

## 2. 桌面端产线作业(真实模拟器,modbus-tcp)

- 产线 `ln-266ddaba` / 产品 `pd-17c42590` / DAQ `dn-d140912d` / DCW `dw-65fed52b` / 配方 `rc-2846a1c1`
- 频道 `9620460c-cff5-40fe-abcd-1985251569b7`(production_line_integrated),Agent `e5322499-33ce-43a8-9ebb-ed3aeb1f947d`
- 受治理写入:`238.1 ℃` → `ack=readback-verified, raw=238.1, 回读=238.1`
- 越界写入:`250 ℃` → `400 RECIPE_LIMIT_EXCEEDED`(有效窗口上限 238.6)
- `line_status` → "运行中,批次 rr-3e7de,已打标 640 样本"
- 采样:单节点 112 点、均值 201.18 ℃,持续在线

## 3. 非产线频道(模式门)

- 通用频道 `27f740f3-7446-48be-8a4d-0c052f671f01`,Agent `a970bf0f-2bd2-4abf-8203-7f1c2f8d3126`
- 工具清单可见 `line_status`,但调用返回:`通用频道不开放产线工业工具。`
- 说明:工具面按频道模式在**调用时**硬门控,不是简单隐藏。

## 4. 经验机制

- `param_proposal` → `cold_start`,输出 `doNothing` 并注明"没有 validated+deployed 经验,不硬编方向"
- 经验统计接口可用:`improvement-stats` / `parameter-experience` / `memories/experience-stats`
- 结论:冷启动门与"不伪造经验"约束生效;需积累 trial 才会产生经验条目。

## 5. 集成 Pipeline(桌面端 embedded 实例)

- 运行:`20261206142428-1i48`(base 50392)
- 结果:**pass 67 / warn 4 / fail 0 / skip 0 — PASS**
- 关键 KPI:
  - 5/5 节点真实协议采样(modbus-tcp/opcua/mqtt/http/modbus-rtu)
  - 治理拦截率 100%(F5 越界写入 9/9 拒绝,误拦 0)
  - 写入 p50 39.8 ms(含真实协议事务)
  - 工具级闭环:3 次迭代收敛,34.4 s
  - 系统兜底:触发 + 自动回滚,120.15 s,基线 186.2 → 176.88 恢复
  - 双拉线:9 设备 / 30 SP,3 个执行节点 3 次受治理写入 → 厚度 24.88 μm 达标(25.0±0.7)
  - 审计:参数账本 10 条、审计 169 条、运维日志 126 条
  - 团队记忆:dedupKey 幂等刷新通过

## 6. 打包状态

- 桌面安装版 `%LOCALAPPDATA%\Programs\agentworkshop\resources\backend\.output` 与仓库同源(19:50 构建),已实测 embedded 生效。
- 本地另有 npm 安装副本 `E:\codes\aw-pack-test\node_modules\agentworkshop`(20:11 构建)。
- **未执行**:npm publish / GitHub Release 上传(缺发布凭据)。当前发布物需用同一 `.output` 重新打包后上传。

## 7. 实测发现的真实缺陷

1. 全新 home 首次启动时,强杀进程会损坏 `users.sqlite`(报 `database disk image is malformed`),随后登录 500、注册被判定"已有管理员"而关闭。建议:启动期禁止强杀 + 增加 SQLite 完整性检查/自动重建。
2. 内置模式下日志仍打印"降级进程序列/降级本地磁盘",文案会误导排障,建议改为"内置后端"。
3. 空库登录返回 500(应为 401),属错误码缺陷。
