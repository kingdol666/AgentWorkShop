# 证据来源与口径

日期：2026-11-29（本地时间；日志内为 UTC）。本文件说明每个证据文件从哪里来、能证明什么、
不能证明什么。

## 1. 运行环境

| 项 | 值 |
|---|---|
| 产线侧 | `D:\codes\ABO\bopet-line-twin`，独立工程，8 节点 / 252 点 / 51 可写 / 39 回路 |
| 产线进程 | 带归属证明的启动器，`--timescale 20`；本轮最终实例 pid 74468；端口 4760–4768 |
| 平台侧 | AgentWorkShop v0.22.1，隔离实例 `:3991`，数据目录 `D:/tmp/aw-bopet-drill-20261129/home` |
| 接入 | 只读交付文档包（`docs/00`–`05` + `points/*.csv`），由 `drill/prepare-aw.mjs` 生成配置 |
| 运行 ID | `2026-11-28T18-51-46-212Z`（18:51:46–18:55:10 UTC） |
| 时间倍率 | 20×；1 s 墙钟 = 20 s 过程时间 |

## 2. 本次调控运行的证据

| 文件 | 内容 | 能证明 | 不能证明 |
|---|---|---|---|
| `evidence/run-2026-11-28T18-51-46-212Z.json` | 完整运行摘要：390 个样本、5 次写入、四阶段快照、产线日志、平台锚点 | 运行的可复核数据 | 不是独立复现 |
| `evidence/run-2026-11-28T18-51-46-212Z.jsonl` | 逐样本原始记录（产线快照 + 平台 DAQ） | 曲线与表中每个数都能回溯 | — |
| `data/plant_journal.csv` | 产线侧 5 条写入（HMI + 4 平台） | 产线实际收到什么、来源地址、前值→新值、结果 | 不证明控制品质 |
| `data/aw_ledger.csv` | 平台 4 条锚点 | 平台实际下发了什么、何时 | 不证明产线已执行（需与产线日志配对） |
| `data/reconciliation.csv` | 按点位 + 数值 + 时间括号配对 | 4/4 平台写入配对；HMI 为 plant-only | 不证明因果 |
| `data/experiment.csv` | 0.5 s 墙钟采样的过程量 | 响应曲线、阶段统计 | 单次运行 |
| `data/profiles.csv` | 64 点断面（基线 / 扰动 / 最终） | 断面均匀性与规格带 | 模型输出，不是实测膜卷 |
| `data/summary.json` | 四阶段快照与元数据 | 表中数字 | — |
| `screenshots/bopet-final-overview.png` | 产线界面：320 m/min、25.00 µm、1.10%、4436 kg/h | 孪生界面的真实渲染 | 界面不是物理产线 |
| `screenshots/bopet-final-quality.png` | 质量页：64 点断面、2σ、质量指标 | 产品视图 | 同上 |
| `screenshots/bopet-final-records.png` | 记录页：5 条写入、对端地址、协议、前值→新值 | 产线侧记账 | 同上 |

## 3. 接入与治理证据（本轮之前同一条孪生线的演练）

| 文件 | 内容 |
|---|---|
| `evidence/onboard-run6.log` | 连通预检 241/241、供给 490/0、频道锻造 10/0 |
| `evidence/provision-summary.json` | 线 `ln-f6cbf6fc`、242 节点、配方 `rc-6d439338`（46 参数） |
| `evidence/verify-final.log` | 平台侧验收 293 通过 / 0 失败（V6 SKIP） |
| `evidence/reconcile-final.json` | 最终干净验收的 46/46 两侧配对 |
| `evidence/reconcile-run6.json` | 第 6 轮接入演练的 91/91 配对；含 HS2 237 °C 的 `source=agent` 配对 |
| `evidence/aw-hitl.json` | 冒烟步 3 张审批卡（`ap-07ef0fe0`、`ap-25350fe9`、`ap-70b63e5d`） |
| `evidence/plant-journal-session1.json` | HS2 235.5→237 °C 的产线侧 OPC UA 写入（seq 560）；平台账本对应锚点 source=`agent` |
| `evidence/plant-journal-session3.json` | 最终验收实例的产线侧写入（227 条外部写入，含 11 条故意非法写入） |
| `evidence/selftest-final.log` | 产线协议自检 79/0 |
| `evidence/check-docs-final.log` | 文档一致性 570/0 |
| `evidence/headless-final.log` | 过程模型 + PLC 层 69/0 |
| `evidence/接入决策记录.md` | 接入方只读文档后的 20 项决策 |
| `evidence/attestation.json` | 产线归属证明（nonce、pid、端口集） |

注意：这些接入/HS2 证据来自同一条孪生线的**上一轮实例**（pid 80460），不是本次调控运行的
pid 74468。论文里要分开写：接入与 HITL 是 6.7 节开头的 testbed 证据；调控运行是 6.7 节的
process-effect 证据。两者不能混成一次运行。

## 4. 能写 / 不能写

**能写：**

- 第二条独立实现的产线，8 节点、五协议、252 点，只凭文档接入。
- 平台验收 293/0；冒烟步 3 张审批卡，产线侧记录 agent 写入。
- 平台治理写入在产线侧被独立记录；4/4 与平台账本配对；时差 1–3 ms。
- 线速 300→320 m/min 使膜厚 25.00→24.41 µm；泵 245→261 rpm 使膜厚回到 25.00 µm，
  产量 +6.5%，单位能耗 −3.6%；控制带 0.8→0.5 µm 使 2σ 1.32→1.10%。
- 最终 64 点断面 24.77–25.42 µm，0 活动报警；瞬态过冲 25.87 µm 如实报告。

**不能写：**

- 真机、物理产线、hardware-in-the-loop。
- 控制品质提升、控制器基线比较、统计显著性。
- 语言模型自主完成本次纠正（本次是平台操作员写入口；agent 路径见 HS2）。
- 模型精度/标定（灰箱、未用真实产线数据标定）。
- V6 通过（仍是 SKIP）。

## 5. 本次运行的配置与孪生侧修正

**单步上限。** 为了让一次纠正能覆盖 16 rpm 的泵速差，本次运行把 `EXT_SP_PumpSpeed` 的单步上限
按文档 03 的建议值设为 20 rpm，并在平台的三层（节点 / 参数台账 / 配方）同时对齐；接入验收
那一轮用的是更保守的 2 rpm 探针安全值。论文里写的是“16 rpm step inside the documented 20 rpm
limit”，没有把 2 rpm 的验收配置混进来。

**报警回差。** 调控运行中发现孪生侧报警回差按传感器量程的 0.4% 计算：膜厚量程 0–200 µm
对应 0.8 µm 回差，低膜厚报警在恢复正常后仍会锁住。已改为按报警限的 0.2% 计算（膜厚约
0.05 µm），并使 `npm run check:model` 保持 69/0。该修正只影响报警显示，不影响过程模型、
写入校验或本文报告的过程值。

**温度/过程值。** 本包所有过程值来自 pid 74468 的最终实例（2026-11-28 18:51:46 UTC 起），
不是上一轮 pid 80460 的接入验收实例。接入与 HS2 证据明确标注为上一轮。

