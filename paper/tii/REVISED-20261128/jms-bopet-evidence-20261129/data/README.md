# 数据字典（BOPET 调控实验）

时间基准：`t_wall_s` 是从基线第一个样本起算的**墙钟秒**；仿真以 20× 运行，1 s 墙钟 = 20 s
过程时间。`iso` 是 UTC 时间。产线侧记录与平台账本都保留原始时间戳。

## experiment.csv（390 行）

| 列 | 含义 | 单位 |
|---|---|---|
| `t_wall_s` | 距基线起点的墙钟秒 | s |
| `iso` | UTC 时间戳 | — |
| `phase` | `baseline` / `throughput-step` / `pump-correction` / `band-0.7` / `band-0.6` / `band-0.5` | — |
| `sim_s` | 产线仿真时钟 | s |
| `state` | 产线状态码（3 = 运行） | — |
| `line_sp`, `line_pv` | 线速设定 / 实际 | m/min |
| `pump_sp`, `pump_pv` | 熔体泵转速设定 / 实际 | rpm |
| `thickness_sp`, `thickness_pv` | 膜厚目标 / 平均膜厚 | µm |
| `sigma2_pct` | 横向断面 2σ | % |
| `min_um`, `max_um` | 断面最小 / 最大膜厚 | µm |
| `lsl_um`, `usl_um` | 规格下限 / 上限 | µm |
| `band_um` | ADC 控制带设定 | µm |
| `throughput_kg_h` | 产线产量 | kg/h |
| `power_kw` | 全线有功功率 | kW |
| `specific_kwh_t` | 单位能耗 | kWh/t |
| `active_alarms` | 活动报警数 | — |
| `aw_*` | AgentWorkShop DAQ 同一时刻采到的值（膜厚、2σ、泵速、线速、产量） | 同左 |

## profiles.csv

`phase`（`baseline` / `disturbance-settled` / `pump-settled` / `final`）、`point`（0–63）、
`thickness_um`。每个 phase 64 点，操作侧到传动侧。

## writes.csv

`t_wall_s`、`iso`、`phase`、`side`（`plant-hmi` / `agentworkshop`）、`node`、`tag`、`from`、`to`、
`ok`、`code`、`ack`（`readback-verified` / `transport-ack`）、`readback`、`message`。

## plant_journal.csv

产线侧独立写入日志：`seq`、`wall_iso`（墙钟 UTC）、`sim_iso`（仿真时钟）、`source`（`HMI` 或
对端 `ip:port`）、`protocol`、`node`、`tag`、`prev`、`value`、`result`、`message`。

## aw_ledger.csv

平台参数账本：`anchor`、`at_iso`、`node_id`、`prev`、`new`、`source`。仅包含本次运行窗口
（`2026-11-29T02:51:46+08:00` 之后）的锚点。

## reconciliation.csv

`plant_seq`、`plant_wall`、`protocol`、`node`、`tag`、`prev`、`new`、`anchor`、`ledger_at`、
`lag_ms`、`matched`。`lag_ms = plant_wall − ledger_at`；`plant-only` 行是本地 HMI 写入。

## summary.json

运行元数据、四个阶段的快照（基线 / 扰动后 / 泵纠正后 / 最终）、写记录、产线日志、平台锚点。
