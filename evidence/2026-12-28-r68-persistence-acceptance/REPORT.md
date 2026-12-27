# v0.38.2 数采样本统计持久化 + 全链路持久化验收（2026-12-28，R68）

> 用户反馈：「采样样本每次启动都会重置吗？……每次启动时候这个采样的样本数都不一样」
> 修复：PR #428（v0.38.2，`TsdbPort.persistedStats` 跨重启累计）；写存储指南时发现并修复 PR #430（v0.38.3，保留期清理先归档再删）
> 形态：桌面端（Electron 壳 + 内嵌后端，live-home `D:\tmp\aw-r66\live-home`）；OpenPLC Runtime v4.4.1 在环 + PlantSim SIL 性能孪生（1:1 realistic）；qwen-flash（USTC 网关）
> 证据边界：SIL 软测量，非物理 HIL、非实验室标定；Mimosa 完整扫描未完成，不宣称安全通过

## 1. 结论

- **问题复现（修复前）**：仪表盘「累计采集样本」读进程内计数器，每次启动从 0 重算——0.38.1 桌面启动 31 s 显示 247、1.5 min 显示 1,669，而时序库真实有 388,662 行；旧样本一直可查，丢的是统计口径。
- **修复后（0.38.2 桌面静默升级）**：启动 51 s `samplesStored` = 427,060 = 库内行数（drift 0），本次运行计数 728 单列；持久化审计 11/11（修复前 8/11）。
- **新发现并修复（PR #430，v0.38.3）**：默认配置下保留期清理（每 30 min）抢在归档（每 6 h）之前删除过期样本；归档按日写 manifest 只看日起点；`storage.dataDir` 设置页写入永不生效；`persistedStats` 每 30 s 全表 COUNT。
- 非产线游戏任务、产线候选评估、操作员授权单参数实体 trial、自定义 API、桌面 UI 在 0.38.2 上全部通过。

## 2. 修复前后对比

| 时点 | 版本 | 进程运行 | 仪表盘累计 | 时序库行数 | 说明 |
|---|---|---|---|---|---|
| 2026-12-28 00:48 | 0.38.0 | ~60 min | 72,723 | 386,968 | 进程内计数 |
| 2026-12-28 01:11 | 0.38.1 | 31 s | 247 | 388,662 | 刚重启 → 归零重算 |
| 2026-12-28 01:12 | 0.38.1 | ~1.5 min | 1,669 | 388k+ | 同屏「已打标样本 111,859」为持久计数 |
| **2026-12-28 01:58** | **0.38.2** | **51 s** | **427,060** | **427,060** | 从时序库恢复，drift 0 |

截图：`shots/dashboard-0381-before-fix.png`、`shots/dashboard-0382-after-fix.png`；数据：`data/baseline-BEFORE-0380-process-counter.json`、`data/snapshot-A-0382-after-fix.json`。

## 3. 持久化审计（11 项，用户要求逐项核对）

| # | 检查 | 修复前 0.38.1 | 修复后 0.38.2 |
|---|---|---|---|
| 1 | health 版本/就绪 | PASS | PASS 0.38.2 |
| 2 | `controller.samplesStored` == 时序库真实行数（跨重启累计） | **FAIL**（247 vs 388,662） | **PASS**（427,201 == 427,201，drift 0） |
| 3 | `samplesStoredSession` 为本次运行计数且 ≤ 累计 | PASS | PASS（869 ≤ 427,201） |
| 4 | 数采节点持久化（60 个） | PASS | PASS |
| 5 | 很久之前的样本仍可查（2026-12-27 12:00–13:00） | PASS | PASS（32 桶 / 887 样本） |
| 6 | `workshop.sqlite`：频道/消息/记忆/审计 > 0 且 API 可读 | PASS | PASS（10 频道 / 150 消息 / 259 记忆 / 957 审计…） |
| 7 | Agent–节点绑定持久化 | PASS | PASS（771 条） |
| 8 | 配方 + 下发批次持久化（v3 + 6 个含回滚/应用的 run） | PASS | PASS |
| 9 | HITL 历史持久化 | PASS | PASS（15 行） |
| 10 | `desktop-server.log` 跨重启追加（首启动条目仍在） | PASS | PASS |
| 11 | 产线运行窗重启后恢复 | PASS | PASS（rr-09d8b5f9 活动批次） |
| | **合计** | **8/11** | **11/11** |

数据：`data/persistence-audit-BEFORE-0381.json`、`data/persistence-audit-AFTER-0382.json`。

## 4. 0.38.2 桌面实机作业

| 项 | 结果 | 数据 |
|---|---|---|
| 自定义 API（Postman 式）套件 | 10/10 PASS（httpbin.org 真实回显：固定参数 + Agent 参数装配正确、固定参数覆盖被拒、`describe`/`list` 不泄露固定值、stats/rows 映射） | `data/custom-api-desktop-0382.json` |
| 非产线 workspace 游戏开发（主管 + 前端工程师） | 任务 COMPLETED：`game2/index.html` 7,424 B（单文件 Canvas 2D，零外网依赖，JS 语法自检）+ `README.md` 786 B；主管验收并把方法沉淀到频道共享记忆 | `data/game-dev-task-0382.json` |
| 产线 D1 候选评估（主管 + rd/quality/process） | 主管用 13 点模型折算 D1a–e：全部不满足守护带（门②需 ≥1.5 余量）或增益小于模型 RMSE → **裁定不发起 trial**（ar-48f57f66），质量专家独立重拟合复核同意（ar-3184ff72）；未下发任何设备写 | `data/d1-candidate-evaluation-0382.json` |
| 操作员授权单参数实体 trial（Z4 191→189） | dispatch → `recipe_trial`（HITL 卡 ap-e2128b7b 批准）→ 写入 OpenPLC 并回读 verified（run rr-f511f4b3，仅 1 个参数变化）→ `daq_wait_stable` → `dcw_judge` → keep/rollback（见 §4.1） | `data/d1a-trial-0382.json` |
| 桌面 UI（CDP，9 步） | 9/9 PASS（工作台、数据管理台自定义 API 卡与 Postman 查看器、设置页存储/提示词面板、权限页、DCW 配方页、记忆中心、AML 页、产线会话断线恢复消息） | — |
| 中途重启 → 快照 B | 见 §5 | `data/snapshot-B-0382-after-restart.json` |

### 4.1 单参数 trial 结论

主管 ar-48f57f66 给出的后续方向「先 Z4→189 单轮」由操作员以任务形式授权（人类决策），R68-P2 根任务 `0ae1580f` → 工艺专家子任务 `3f07e666`，全链在 0.38.2 桌面上完成：

| 环节 | 结果 |
|---|---|
| `recipe_trial` | 批次 **rr-f511f**，T0 02:13:33，HITL 卡 `ap-e2128b7b`（配方试验下发审批）批准；14 项里**仅 Z4 191→189** 变化，ACK 证实 1/1，回读 verified（raw 1890 → 189） |
| `daq_wait_stable` | since=T0、120 s 窗；写后 300 s 保护；逐节点稳定（工具因第 2 个确认窗未满报 300 s 超时，如实记录） |
| 回读 | 14 项设定值仅 Z4=189，其余 13 项 = v3，无意外漂移 |
| `dcw_judge` | **opt-846de0fc = keep**（target TS_MD，window 120 s；effect +0.008，CI [−0.025, +0.051]，MDE 0.148） |
| keep → v4 | `recipe_update` v4（HITL 卡 `ap-4bc84660`）02:20:00 生效；版本史 diff 仅「横拉 Z4 温度设定 191→189」，PLC 现值一致无需再 apply |
| 稳定窗实测 | TS_MD **232.31**（范围 232.3–232.4，监视阈 231.63 未触发）、指数 84.51、膜厚 26.1、产量 3.25、Haze 1.38、Δn 0.1319、报警 0 |
| 预测 vs 实测 | TS_MD 预测 232.27 → 偏差 **+0.04**（z4 系数 −0.172/2°C 实体独立验证，R67-4「z4 共线」解除）；模型给出的指数 +1.59 **未兑现**（≈0）→ 温度通道指数系数需下修，沉淀共享记忆 + 分析留痕 ar-06f47912 |

如实记录：任务文本里的「tension 10」是笔误（v3 实为 100 N），本轮未改；子任务一度停在「等待 v4 HITL 批准回执」（批准 02:20 已到），主管催办后收口，终态 COMPLETED。数据：`data/d1a-single-param-trial-0382.json`。

## 5. 重启复证

采集进行中（60 节点）强制停止并重新启动桌面端（02:23:39 stop → 02:23:40 launch → 02:28 ready）：

| 快照 | 时点 | 进程运行 | `samplesStored` | `samplesStoredSession` | 时序库行数 |
|---|---|---|---|---|---|
| B0 | 重启前 02:23:25 | 1,528 s | 457,509 | 31,177 | 457,526 |
| B | 重启后 02:28:51 | **311 s** | **463,248** | **5,529** | **463,248** |

累计量从 457,509 继续涨到 463,248、与库内行数一致（drift 0），没有归零；最早样本仍是 2026-12-27 11:35（本地）。重启后配方 v4（Z4=189）、R68-P2 两个任务（COMPLETED）、活动运行窗、HITL 历史（17 行）、日志追加均保持。

重启后首次审计 10/11：`samplesStored` 463,491 比库内 463,470 **高 21**——控制器按「请求行数」累加，而队列重投的重复样本被时序库首写胜出忽略，30 s TTL 刷新后才回落；已在 PR #431 改为按真实插入行数累计（回归测试 2 项，旧代码 0/2 → 2/2）。

数据：`data/snapshot-B0-before-restart.json`、`data/snapshot-B-0382-after-restart.json`、`data/persistence-audit-B-after-restart-0382.json`。

## 6. 本轮问题台账

| # | 问题 | 处置 |
|---|---|---|
| D1 | 累计样本统计读进程内计数器，重启归零 | 修复：PR #428（v0.38.2） |
| D2 | 保留期清理抢在归档前删除过期样本（默认 30 天/30 天） | 修复：PR #430（v0.38.3）——清理先归档完整 UTC 日再删，失败保留源数据 |
| D3 | 归档 manifest 只看日起点，截止落在一天中间时当日剩余部分永不归档；迟到旧行不归档 | 修复：PR #430——只归档完整日 + `.late` 增量块 |
| D4 | `storage.dataDir` 设置页写入（`overrides` 层）被路径解析器忽略 | 修复：PR #430——`storageDataDirOverride` 先读 `overrides` |
| D5 | `persistedStats` 每 30 s 全表 COUNT（大库周期性卡顿） | 修复：PR #430——进程内缓存 + 写入增量，删除后对账一次 |
| D6 | 归档整日同步 gzip 阻塞事件循环 | 修复：PR #430——分页让出事件循环 + 线程池 gzip |
| D7 | 仪表盘只显示累计值，本次运行数需悬停才可见 | 修复：0.38.3 量规并排显示「+N 本次运行」 |
| D8 | 自定义 API 与数据持久化没有指南页；权限指南缺 manager 档；README/站点更新要点为超长段落、截图停留在 v0.25.0 | 文档 PR：新增两篇中英指南、权限指南补 manager、README/站点布局刷新 |
| D9 | 自定义 API 数据管理面板文案为硬编码中文（英文界面混排） | 记录，未在本轮修复 |
| D10 | 时序库无 `(ts_ms)` 索引：保留期/归档范围删除仍需扫描 | 记录，未在本轮修复（R57 规模以上建议补索引） |
| D11 | 控制器按请求行数累计入库计数，队列重投的重复样本让累计数短暂高于真实行数（重启后实测 +21） | 修复：PR #431——`writeSamples` 返回真实插入行数（SQLite / Timescale） |

## 7. 边界

- 真实 OpenPLC Runtime v4.4.1 软件控制器在环 + SIL 过程/性能模型，不是物理 HIL，不是实验室标定；
- Mimosa 完整扫描未完成，不宣称安全通过；
- 自定义 API 实机连通使用公网 httpbin.org 回显，业务接口的真实连通取决于目标服务。

## 8. 发布与升级复证（v0.38.2 → v0.38.3）

| 项 | 结果 |
|---|---|
| PR #430 / #431 / #432 / #433 | 全部合并 main（`53b4bd1d` / `f7b452bd` / `12646b74` / `70c392fb`）；PR #433 CI quick-gate + build-smoke 绿 |
| tag / GitHub Release | `v0.38.3`（19:36:12Z；`agentworkshop-0.38.3.tgz` 59,944,416 B、`AgentWorkShop-Setup-0.38.3-win-x64.exe` 438,982,365 B、`SHA256SUMS-0383.txt`） |
| npm | `agentworkshop@0.38.3`：8,672 文件 / 59.9 MB / shasum `f7dbf85c…`；`latest` 已传播 |
| 桌面静默升级 | 0.38.2 → 0.38.3，`/S` 安装 exit 0（03:21:09 开始 → 03:34:24 结束；DisplayVersion 0.38.3），03:34:26 启动，16 s 后 health `0.38.3 ready` |
| 持久化审计（`r69-persistence-audit.mjs`） | **14/14 PASS**：`samplesStored` 528,206 == 库 528,206（drift 0，无虚高）、`samplesStoredSession` 95、60 节点、旧样本可查（32 桶 / 887）、摘要含 `sampleRetentionH` 720 / `frameRetentionH` 720、`POST /api/workshop/storage/archive {dryRun:true}` → `ok:true, dryRun:true, plan:[]` 删行 0（528,206 = 528,206）、workshop.sqlite（12 频道 / 167 消息 / 302 记忆 / 977 审计）、771 绑定、配方 v4 + 20 run（7 个核对 run 含 `rr-f511f4b3`）、HITL 17 行、日志首启条目保留、运行窗 `rr-09d8b5f9` 活动 |
| 快照 | C0（0.38.2，uptime 3,436 s）`samplesStored` 527,905 / 库 527,915 / 本次运行 70,186 → D（0.38.3，uptime 22 s）528,196 == 库 528,196（drift 0）/ 本次运行 85；最早样本 2026-12-27T03:35:39Z 仍在 |
| 仪表盘（CDP 实拍） | 侧栏 `v0.38.3`；量规「累计采集样本 **528393** `+282 本次运行`」（`shots/dashboard-0383.png`、`data/dashboard-check-0383.json`） |

数据：`data/snapshot-C0-before-upgrade-0382.json`、`data/snapshot-D-after-upgrade-0383.json`、`data/persistence-audit-AFTER-0383.json`、`data/dashboard-check-0383.json`。
