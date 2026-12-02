# 数字—证据对照

写论文或答复审稿人时，逐条按这张表引用，不要凭记忆改数。

| 论文中的说法 | 数值 | 证据文件 |
|---|---|---|
| 八个节点 / 五协议 / 252 点 / 51 可写 / 39 回路 | 8 / 5 / 252 / 51 / 39 | `../bopet-line-twin/docs/00-文档包说明.md`、`docs/points/*.csv`、`Figure_7.pdf` |
| 连通预检 | 241 / 241 | `evidence/onboard-run6.log` |
| 供给节点 / 配方参数 | 242 节点（196 数采 + 46 写控）/ 46 参数，490 步 0 失败 | `evidence/provision-summary.json` |
| 平台验收 | 293 通过 / 0 失败（V1 196、V2 46、V3 46、V4 2、V5 3；V6 SKIP） | `evidence/verify-final.log` |
| 冒烟审批卡 | 3 张，全部 approved | `evidence/aw-hitl.json` |
| HS2 agent 写入 | 235.5 → 237 °C；平台账本 source=`agent`；产线侧 OPC UA 记录 | `evidence/aw-hitl.json`、`evidence/plant-journal-session1.json`（seq 560）、`evidence/reconcile-run6.json`（agent 配对） |
| 本次运行写入 | 5 写（1 HMI + 4 平台），全部 ACCEPTED | `data/writes.csv`、`data/plant_journal.csv` |
| 平台锚点 | 4 个：`anc-07f6a94c`、`anc-eb1e68eb`、`anc-7684992e`、`anc-975472ca` | `data/aw_ledger.csv` |
| 两侧配对 | 4 / 4；HMI 为 plant-only；lag −2 ms（−3…−1） | `data/reconciliation.csv`、`data/reconciliation.json` |
| 泵写回读 | 245 → 261 rpm，readback-verified 261 | `data/writes.csv`、`evidence/run-2026-11-28T18-51-46-212Z.json` |
| MQTT 写确认等级 | 3 条 transport-ack；随后 DAQ 2σ 观测到 1.10% | `data/writes.csv`、`data/experiment.csv` |
| 基线膜厚 / 2σ / 产量 / 单耗 | 25.00 µm / 1.32% / 4164 kg/h / 761.9 kWh/t | `data/summary.json`、`Table 11` |
| 扰动后膜厚 / 2σ / 产量 / 单耗 | 24.41 µm / 1.32% / 4164 kg/h / 765.8 kWh/t；1 条低膜厚报警 | 同上 |
| 泵纠正后膜厚 / 产量 / 单耗 | 25.02 µm / 4436 kg/h / 734.1 kWh/t；0 报警 | 同上 |
| 最终膜厚 / 2σ / 产量 / 单耗 | 25.00 µm / 1.10% / 4436 kg/h / 734.4 kWh/t；0 报警 | 同上 |
| 瞬态过冲 | 25.87 µm（ADC 积分回退） | `data/experiment.csv`（`thickness_pv` 最大值） |
| 最终 64 点断面 | 24.77–25.42 µm | `data/profiles.csv`（`phase=final`） |
| 平台采到的膜厚 | 与产线曲线同量级（DAQ 显示分辨率 0.01 µm） | `data/experiment.csv` 的 `aw_thickness_um` |
| 平台采到的 2σ | 最终约 1.0–1.2%，围绕产线 1.10% 波动 | `data/experiment.csv` 的 `aw_sigma2_pct` |
| V6 | SKIP，不计为通过 | `evidence/verify-final.log` |
| 平台版本 | AgentWorkShop v0.22.1 | `/api/health`（当时记录）；表 5 行 |

## 不能写的数

- 不要写 “46/46 是本次调控运行的对账”：46/46 是上一轮干净验收；本次是 4/4。
- 不要写 “293/0 是本次调控运行”：293/0 是接入验收；本次运行是 5 次写入、4 个锚点。
- 不要写 “agent 自主纠正”：本次纠正写入是平台操作员入口；agent 路径是 HS2 冒烟步。
- 不要写 “物理产线/真机”：全部是数字孪生。
