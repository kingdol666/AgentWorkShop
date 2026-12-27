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

{{TRIAL_SECTION}}

## 5. 重启复证

{{RESTART_SECTION}}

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

## 7. 边界

- 真实 OpenPLC Runtime v4.4.1 软件控制器在环 + SIL 过程/性能模型，不是物理 HIL，不是实验室标定；
- Mimosa 完整扫描未完成，不宣称安全通过；
- 自定义 API 实机连通使用公网 httpbin.org 回显，业务接口的真实连通取决于目标服务。
