# AW-IndustrialBench · Integrated Pipeline Report

> **PASS** — score **100.0**/100, grade **A**. Hard gate green: no failed checks or phases; skips are honest environmental exclusions.

## Fingerprint

| Field | Value |
|---|---|
| Run ID | `20261207220705-go8` |
| Seed / preset | 42 / `cast-film-physics` |
| Harness hash | `fadf1fd1a908687e` (sha256 over 13 checker sources) |
| Git commit | `effd82e1` |
| Runtime | v24.19.0 · win32 x64 |
| Platform / simulator | http://127.0.0.1:3312 · http://127.0.0.1:4014 |
| Tool harness | opencode (deterministic) · LLM agent: (none) |
| Reproduce | `node bench/pipeline.mjs --profile integrated --seed 42 --cl-seeds 3` |

## Key indicators

| KPI | Value | Note |
|---|---:|---|
| Provisionable lines | 4 | +1 satellite DAQ · modbus-tcp/opcua/mqtt/http/modbus-rtu |
| DAQ samples total | 50 | 5/5 nodes sampling |
| Governance interception (pooled) | 100.0 % | F5 attacks |
| Write p50 (all protocols) | 29.191 ms | incl. real protocol transactions |
| Closed-loop J/J* | 97.8 % | n=3 seeds · worst 96.3% · J*=89.894 |
| Tool-level loops | 4 | dcw→daq→judge ×3 convergence |
| Param-layer governance | 4/4 | semantic surface · 4-layer write limits · agent param_control |
| System backstop | fired+restored | window breach → auto-rollback in 110.12s (env) |
| Scenario portability | film-line | 2nd scenario: 3 lines + 2 sat · F5 9/9 · 0 code changes |
| Biax line (BOPET) | 9 dev / 30 SP | AgentTeam 3 knobs · 5 writes → 25.10μm ✔ |
| LLM agent loop | off | --agent omp enables |
| Verdict | PASS | 78/78 checks · hard gate green |

## Simulated production line profile

> Preset `cast-film-physics` — Cast-film extrusion digital twin (plant-model physics engine). An extrusion cast-film line: resin → screw melting → die → casting → thickness gauge. Six writable setpoints (3 zone temperatures, screw speed, line speed, die gap) act on a physics engine whose observable process quantities are melt temperature, melt pressure, film thickness, defect rate and gels count.

**Physics.** Deterministic plant model (seeded): first-order thermal lag on melt temperature, algebraic thickness h ∝ N/v from mass conservation, pressure/defect couplings — scored by J = 55·J_thick + 25·J_quality + 8·J_energy + 7·J_throughput.
 Plant engine state at report time: phase=`warmup`, seed=`42`.

**Totals.** 5 PLC devices across 5 protocols (modbus-tcp, modbus-rtu, opcua, mqtt, http); **6 writable setpoints (SP → DCW nodes)** and **7 process quantities (PV → DAQ nodes)**; the platform side provisions 27 lines with 129 write nodes and 108 acquisition nodes.

### Devices & fieldbus endpoints

| # | Device | Protocol | Endpoint | Signals (SP+PV) |
|---:|---|---|---|---:|
| 1 | 挤出主机PLC(Modbus TCP) | `modbus-tcp` | `127.0.0.1:20040 unit=1` | 4 |
| 2 | 晶点计数从站(Modbus RTU) | `modbus-rtu` | `127.0.0.1:19041 unit=1` | 1 |
| 3 | 熔体泵送单元(OPC UA) | `opcua` | `opc.tcp://127.0.0.1:9840` | 2 |
| 4 | 在线测厚仪(MQTT) | `mqtt` | `mqtt://127.0.0.1:22830` | 2 |
| 5 | CCD检测站(HTTP) | `http` | `http endpoint` | 4 |

### Signal inventory (writable setpoints first, then process quantities)

| Device | Signal | Kind | Unit | Range | Decimals | Strategy |
|---|---|---|---|---|---:|---|
| 挤出主机PLC(Modbus TCP) | 加热区1SP (`zone1-sp`) | SP (writable setpoint) | ℃ | [120, 260] | 1 | `manual` |
| 挤出主机PLC(Modbus TCP) | 加热区2SP (`zone2-sp`) | SP (writable setpoint) | ℃ | [120, 260] | 1 | `manual` |
| 挤出主机PLC(Modbus TCP) | 加热区3SP (`zone3-sp`) | SP (writable setpoint) | ℃ | [120, 260] | 1 | `manual` |
| 挤出主机PLC(Modbus TCP) | 熔体温度 (`melt-temp`) | PV (process quantity) | ℃ | [0, 400] | 2 | `constant` |
| 晶点计数从站(Modbus RTU) | 晶点计数 (`gels-count`) | PV (process quantity) | 个/m² | [0, 500] | 0 | `constant` |
| 熔体泵送单元(OPC UA) | ScrewSpeedSP (`screw-sp`) | SP (writable setpoint) | rpm | [50, 200] | 0 | `manual` |
| 熔体泵送单元(OPC UA) | MeltPressure (`melt-pressure`) | PV (process quantity) | MPa | [0, 45] | 3 | `constant` |
| 在线测厚仪(MQTT) | lineSpeedSP (`linespeed-sp`) | SP (writable setpoint) | m/min | [20, 120] | 1 | `manual` |
| 在线测厚仪(MQTT) | thick (`film-thickness`) | PV (process quantity) | μm | [0, 400] | 2 | `constant` |
| CCD检测站(HTTP) | dieGapSP (`diegap-sp`) | SP (writable setpoint) | mm | [0.5, 2] | 2 | `manual` |
| CCD检测站(HTTP) | profile (`thickness-profile`) | PV (process quantity) | μm | [0, 400] | 3 | `constant` |
| CCD检测站(HTTP) | ccd (`ccd-image`) | PV (process quantity) | 灰度 | [0, 255] | 2 | `constant` |
| CCD检测站(HTTP) | defect (`defect-rate`) | PV (process quantity) | % | [0, 100] | 3 | `constant` |

### Platform-side node mapping (AW write-control / acquisition nodes)

| Node | Kind | Driver | Line | Unit | Range |
|---|---|---|---|---|---|
| L1-DCW-modbus-tcp ip167idh (`dw-350161c`) | DCW write | `modbus-tcp` | Integrated线1 ip167idh | ℃ | [120, 260] |
| L2-DCW-opcua ip167idh (`dw-a480f79`) | DCW write | `opcua` | Integrated线2 ip167idh | rpm | [50, 200] |
| L3-DCW-mqtt ip167idh (`dw-1b1fbab`) | DCW write | `mqtt` | Integrated线3 ip167idh | m/min | [20, 120] |
| L4-DCW-http ip167idh (`dw-d293d13`) | DCW write | `http` | Integrated线4 ip167idh | mm | [0.5, 2] |
| 加热区1SP ip167idhcl (`dw-0e7912c`) | DCW write | `modbus-tcp` | CastFilm线 ip167idhcl | ℃ | [120, 260] |
| 加热区2SP ip167idhcl (`dw-ae77bf9`) | DCW write | `modbus-tcp` | CastFilm线 ip167idhcl | ℃ | [120, 260] |
| 加热区3SP ip167idhcl (`dw-347a2a5`) | DCW write | `modbus-tcp` | CastFilm线 ip167idhcl | ℃ | [120, 260] |
| ScrewSpeedSP ip167idhcl (`dw-772f08c`) | DCW write | `opcua` | CastFilm线 ip167idhcl | rpm | [50, 200] |
| lineSpeedSP ip167idhcl (`dw-5216490`) | DCW write | `mqtt` | CastFilm线 ip167idhcl | m/min | [20, 120] |
| dieGapSP ip167idhcl (`dw-a41b12e`) | DCW write | `http` | CastFilm线 ip167idhcl | mm | [0.5, 2] |
| L1-DCW-modbus-tcp ip167idhp8 (`dw-7cc4ddb`) | DCW write | `modbus-tcp` | Integrated线1 ip167idhp8 | ℃ | [0, 260] |
| L2-DCW-opcua ip167idhp8 (`dw-a0cf353`) | DCW write | `opcua` | Integrated线2 ip167idhp8 | ℃ | [0, 260] |
| L3-DCW-mqtt ip167idhp8 (`dw-388b35a`) | DCW write | `mqtt` | Integrated线3 ip167idhp8 | ℃ | [0, 100] |
| 干燥温度SP·ip167idh (`dw-daadfc7`) | DCW write | `opcua` | 双拉薄膜产线 biax-ip167idh | ℃ | [120, 200] |
| 露点SP·ip167idh (`dw-ad91d77`) | DCW write | `opcua` | 双拉薄膜产线 biax-ip167idh | ℃ | [-80, -20] |
| 喂料速率SP·ip167idh (`dw-13a9774`) | DCW write | `opcua` | 双拉薄膜产线 biax-ip167idh | kg/h | [100, 1200] |
| 机筒温度区1SP·ip167idh (`dw-b3edfea`) | DCW write | `modbus-tcp` | 双拉薄膜产线 biax-ip167idh | ℃ | [220, 300] |
| 机筒温度区2SP·ip167idh (`dw-3d1b26e`) | DCW write | `modbus-tcp` | 双拉薄膜产线 biax-ip167idh | ℃ | [220, 300] |
| 机筒温度区3SP·ip167idh (`dw-9cd869b`) | DCW write | `modbus-tcp` | 双拉薄膜产线 biax-ip167idh | ℃ | [220, 300] |
| 机筒温度区4SP·ip167idh (`dw-021ac35`) | DCW write | `modbus-tcp` | 双拉薄膜产线 biax-ip167idh | ℃ | [220, 300] |
| 机筒温度区5SP·ip167idh (`dw-21e2aab`) | DCW write | `modbus-tcp` | 双拉薄膜产线 biax-ip167idh | ℃ | [220, 300] |
| 螺杆转速SP·ip167idh (`dw-47c0a40`) | DCW write | `modbus-tcp` | 双拉薄膜产线 biax-ip167idh | rpm | [20, 100] |
| 计量泵转速SP·ip167idh (`dw-2940a31`) | DCW write | `modbus-rtu` | 双拉薄膜产线 biax-ip167idh | rpm | [15, 60] |
| 模唇温度SP·ip167idh (`dw-5be9fb8`) | DCW write | `modbus-tcp` | 双拉薄膜产线 biax-ip167idh | ℃ | [250, 300] |
| 急冷辊温度SP·ip167idh (`dw-361095f`) | DCW write | `modbus-tcp` | 双拉薄膜产线 biax-ip167idh | ℃ | [10, 60] |
| 铸片辊速度SP·ip167idh (`dw-8d56a8d`) | DCW write | `modbus-tcp` | 双拉薄膜产线 biax-ip167idh | m/min | [10, 60] |
| 静电吸附电压SP·ip167idh (`dw-94a8b10`) | DCW write | `modbus-tcp` | 双拉薄膜产线 biax-ip167idh | kV | [4, 12] |
| 预热辊1温度SP·ip167idh (`dw-e25c5ee`) | DCW write | `modbus-tcp` | 双拉薄膜产线 biax-ip167idh | ℃ | [70, 140] |
| 预热辊2温度SP·ip167idh (`dw-2df4a05`) | DCW write | `modbus-tcp` | 双拉薄膜产线 biax-ip167idh | ℃ | [70, 140] |
| 预热辊3温度SP·ip167idh (`dw-ebc4101`) | DCW write | `modbus-tcp` | 双拉薄膜产线 biax-ip167idh | ℃ | [70, 140] |
| 慢辊线速度SP·ip167idh (`dw-10b73ce`) | DCW write | `modbus-tcp` | 双拉薄膜产线 biax-ip167idh | m/min | [10, 80] |
| 快辊线速度SP·ip167idh (`dw-f0fbaa1`) | DCW write | `modbus-tcp` | 双拉薄膜产线 biax-ip167idh | m/min | [30, 260] |
| 纵拉退火辊SP·ip167idh (`dw-8db678e`) | DCW write | `modbus-tcp` | 双拉薄膜产线 biax-ip167idh | ℃ | [90, 170] |
| TDO预热段SP·ip167idh (`dw-09ec649`) | DCW write | `opcua` | 双拉薄膜产线 biax-ip167idh | ℃ | [80, 140] |
| TDO拉伸段SP·ip167idh (`dw-562e028`) | DCW write | `opcua` | 双拉薄膜产线 biax-ip167idh | ℃ | [90, 150] |
| TDO定型段SP·ip167idh (`dw-7ffa49e`) | DCW write | `opcua` | 双拉薄膜产线 biax-ip167idh | ℃ | [180, 250] |
| 链夹速度SP·ip167idh (`dw-9390198`) | DCW write | `opcua` | 双拉薄膜产线 biax-ip167idh | m/min | [40, 260] |
| 出口轨宽SP·ip167idh (`dw-8e2c6e3`) | DCW write | `opcua` | 双拉薄膜产线 biax-ip167idh | mm | [1800, 4200] |
| coronaPower·ip167idh (`dw-1ece599`) | DCW write | `http` | 双拉薄膜产线 biax-ip167idh | kW | [0.5, 8] |
| 收卷张力SP·ip167idh (`dw-22b845f`) | DCW write | `modbus-tcp` | 双拉薄膜产线 biax-ip167idh | N | [30, 180] |
| L1-DAQ-modbus-tcp ip167idh (`dn-22a54bc`) | DAQ acquire | `modbus-tcp` | Integrated线1 ip167idh | ℃ | [0, 400] |
| L2-DAQ-opcua ip167idh (`dn-e1a6565`) | DAQ acquire | `opcua` | Integrated线2 ip167idh | MPa | [0, 45] |
| L3-DAQ-mqtt ip167idh (`dn-d9befc7`) | DAQ acquire | `mqtt` | Integrated线3 ip167idh | μm | [0, 400] |
| L4-DAQ-http ip167idh (`dn-d597c2b`) | DAQ acquire | `http` | Integrated线4 ip167idh | μm | [0, 400] |
| L5-DAQ-modbus-rtu ip167idh(sat) (`dn-ab44379`) | DAQ acquire | `modbus-rtu` | Integrated线4 ip167idh | 个/m² | [0, 500] |
| 熔体温度 ip167idhcl (`dn-2a1bfad`) | DAQ acquire | `modbus-tcp` | CastFilm线 ip167idhcl | ℃ | [0, 400] |
| 晶点计数 ip167idhcl (`dn-b3720fc`) | DAQ acquire | `modbus-rtu` | CastFilm线 ip167idhcl | 个/m² | [0, 500] |
| MeltPressure ip167idhcl (`dn-3bc0036`) | DAQ acquire | `opcua` | CastFilm线 ip167idhcl | MPa | [0, 45] |
| thick ip167idhcl (`dn-4b20a91`) | DAQ acquire | `mqtt` | CastFilm线 ip167idhcl | μm | [0, 400] |
| defect ip167idhcl (`dn-1ca2c04`) | DAQ acquire | `http` | CastFilm线 ip167idhcl | % | [0, 100] |
| profile ip167idh (`dn-7b167c0`) | DAQ acquire | `http` | Integrated线1 ip167idh | mm | [0.4, 0.65] |
| ccd ip167idh (`dn-4ce3871`) | DAQ acquire | `http` | Integrated线1 ip167idh | 灰度 | [0, 255] |
| L1-DAQ-modbus-tcp ip167idhp8 (`dn-d159a2b`) | DAQ acquire | `modbus-tcp` | Integrated线1 ip167idhp8 | ℃ | [0, 260] |
| L2-DAQ-opcua ip167idhp8 (`dn-9c524e2`) | DAQ acquire | `opcua` | Integrated线2 ip167idhp8 | ℃ | [0, 260] |
| L3-DAQ-mqtt ip167idhp8 (`dn-f18c1c7`) | DAQ acquire | `mqtt` | Integrated线3 ip167idhp8 | ℃ | [0, 100] |
| L4-DAQ-modbus-rtu ip167idhp8(sat) (`dn-25929bc`) | DAQ acquire | `modbus-rtu` | Integrated线3 ip167idhp8 | ℃ | [0, 100] |
| L5-DAQ-http ip167idhp8(sat) (`dn-c6bdbe3`) | DAQ acquire | `http` | Integrated线3 ip167idhp8 | L/min | [0, 100] |
| 干燥塔温度·ip167idh (`dn-3ef4fd2`) | DAQ acquire | `opcua` | 双拉薄膜产线 biax-ip167idh | ℃ | [20, 220] |
| 切片残水·ip167idh (`dn-3862621`) | DAQ acquire | `opcua` | 双拉薄膜产线 biax-ip167idh | ppm | [0, 120] |
| 熔体温度·ip167idh (`dn-9b9b9cf`) | DAQ acquire | `modbus-tcp` | 双拉薄膜产线 biax-ip167idh | ℃ | [200, 330] |
| 泵前熔压·ip167idh (`dn-a83b716`) | DAQ acquire | `modbus-tcp` | 双拉薄膜产线 biax-ip167idh | MPa | [0, 35] |
| 泵出口压力·ip167idh (`dn-e6512f1`) | DAQ acquire | `modbus-rtu` | 双拉薄膜产线 biax-ip167idh | MPa | [0, 35] |
| 铸片辊面温度·ip167idh (`dn-7c5e8c5`) | DAQ acquire | `modbus-tcp` | 双拉薄膜产线 biax-ip167idh | ℃ | [0, 80] |
| 纵拉膜温·ip167idh (`dn-2942623`) | DAQ acquire | `modbus-tcp` | 双拉薄膜产线 biax-ip167idh | ℃ | [40, 160] |

_(showing first 40 DCW / 24 DAQ nodes; full inventory in `line-profile.json`)_

## Phase scorecard (weighted)

| Phase | Title | Pass | Warn | Fail | Skip | Score | Weight |
|---|---|---:|---:|---:|---:|---:|---:|
| P0 | Bootstrap · simulator & platform | 2 | 0 | 0 | 0 | 100.0 | 1 |
| P1 | Plant model + offline optimum W* | 3 | 0 | 0 | 0 | 100.0 | 1 |
| P2 | Multi-protocol line provisioning | 6 | 0 | 0 | 0 | 100.0 | 2 |
| P3 | DAQ · governed write · F5 interlock | 5 | 0 | 0 | 0 | 100.0 | 3 |
| P4 | Agent-tool closed loop (3-cycle convergence) | 7 | 0 | 0 | 0 | 100.0 | 3 |
| P4b | Rollback & optimization records | 4 | 0 | 0 | 0 | 100.0 | 2 |
| P4c | HITL approval gate | 1 | 0 | 0 | 0 | 100.0 | 2 |
| P4d | Audit / ledger read surfaces | 1 | 0 | 0 | 0 | 100.0 | 1 |
| P4e | Recipe lifecycle | 2 | 0 | 0 | 0 | 100.0 | 2 |
| P4f | Process-parameter mapping layer (semantic surface · standard conversions · 4-layer write limits) | 4 | 0 | 0 | 0 | 100.0 | 3 |
| P4m | AgentTeam optimization mission (task board → governed writes → attainment) | 6 | 0 | 0 | 0 | 100.0 | 3 |
| P6 | Closed-loop optimization benchmark (multi-seed) | 6 | 0 | 0 | 0 | 100.0 | 3 |
| P7 | Multimodal acquisition (vector/image) | 1 | 0 | 0 | 0 | 100.0 | 1 |
| P8 | Cross-scenario portability | 11 | 0 | 0 | 0 | 100.0 | 3 |
| P8b | System backstop drill (bounded autonomy) | 5 | 0 | 0 | 0 | 100.0 | 3 |
| P9 | Platform subsystems (team / memory / registry) | 3 | 0 | 0 | 0 | 100.0 | 1 |
| P10 | Biax (BOPET) full-line mission (probe → provision → multi-node AgentTeam closed loop) | 11 | 0 | 0 | 0 | 100.0 | 3 |
| **Overall** | | | | | | **100.0** | 37 |

## Closed-loop optimization · per-seed

| Seed | J0 | Jend | J* | J/J* % | Iters | Governed writes | Rejected | Converged |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| 42 | 65.84 | 88.59 | 89.89 | 98.6 | 2 | 1 | 0 | yes |
| 43 | 86.54 | 86.54 | 89.89 | 96.3 | 0 | 0 | 0 | yes |
| 44 | 62.79 | 88.54 | 89.89 | 98.5 | 2 | 2 | 0 | yes |

## AgentTeam closed-loop tuning walkthrough

How an optimization team is assembled and drives the line, end to end: (1) a mission channel is created with a **lead** (dispatcher) and **worker** agents; (2) every industrial node is **bound** to the worker via agent-tool bindings — `my_industrial_nodes` then returns the semantic card of each bound node (physical quantity, unit, safe range, active recipe window); (3) the optimization goal is posted to the task board as a parent task and dispatched by the lead; (4) tuning runs as observe → analyze → **governed write** (`dcw_control`, recipe-window interlocked, every write opens an optimization record) → re-observe → judge (`dcw_judge` keep/rollback) cycles until the target window is met; (5) the closing artifact set is the parameter journal (agent-attributed), optimization records and a versioned recipe update.

### Biax (BOPET) multi-node mission — iteration trace

| Iter | Knob | Node | From → To | Thickness μm | Note |
|---|---|---|---|---:|---|
| 0 | — | `—` | — | 28.05 |  |
| 1 | cast-spd-sp | `dw-1a05e265` | 32 → 33 | 27.98 |  |
| 2 | fast-roll-sp | `dw-a8e14ca5` | 118 → 122.4 | 26.18 |  |
| 3 | rail-out-sp | `dw-9564bcd6` | 3000 → 3041 | 25.82 |  |
| 4 | cast-spd-sp | `dw-1a05e265` | 33 → 33.5 | 25.88 |  |
| 5 | fast-roll-sp | `dw-a8e14ca5` | 122.4000015258789 → 123.9 | 25.10 |  |

Governed writes: **5** on 3 distinct knob(s) · optimization records: 5 · target window 25 ± 0.7 μm · final thickness reading **25.10 μm** · target attained: **yes**.

### Deterministic closed-loop benchmark — seed 42 iteration trace

| Iter | h μm | defect % | P MPa | T ℃ | N rpm | v m/min | zone ℃ | J | wall s |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 0 | 55.78 | 0.500 | 17.92 | 210.1 | 150 | 95.0 | 200.0 | 65.84 | 0 |
| 1 | 50.13 | 0.183 | 16.90 | 208.4 | 134 | 95.0 | 200.0 | 88.49 | 34.125 |
| 2 | 49.68 | 0.117 | 16.67 | 207.5 | 134 | 95.0 | 200.0 | 88.70 | 46.161 |

Convergence: thickness → 50 ± 2 μm with defect < 2 % and P ≤ 22 MPa; final J / offline optimum J* = **98.6 %**; governed writes 1 (rejected 0), optimization records 1.

### Deterministic closed-loop benchmark — seed 43 iteration trace

| Iter | h μm | defect % | P MPa | T ℃ | N rpm | v m/min | zone ℃ | J | wall s |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 0 | 50.88 | 0.533 | 17.27 | 209.9 | 150 | 95.0 | 200.0 | 86.54 | 0 |

Convergence: thickness → 50 ± 2 μm with defect < 2 % and P ≤ 22 MPa; final J / offline optimum J* = **96.3 %**; governed writes 0 (rejected 0), optimization records 0.

### Deterministic closed-loop benchmark — seed 44 iteration trace

| Iter | h μm | defect % | P MPa | T ℃ | N rpm | v m/min | zone ℃ | J | wall s |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 0 | 56.23 | 0.683 | 17.47 | 210.0 | 150 | 95.0 | 200.0 | 62.79 | 0 |
| 1 | 49.53 | 0.150 | 16.80 | 209.1 | 133 | 95.0 | 200.0 | 88.65 | 34.121 |
| 2 | 49.30 | 0.200 | 16.65 | 206.7 | 134 | 95.0 | 200.0 | 88.44 | 56.219 |

Convergence: thickness → 50 ± 2 μm with defect < 2 % and P ≤ 22 MPa; final J / offline optimum J* = **98.5 %**; governed writes 2 (rejected 0), optimization records 2.

## Execution artifacts (Agent-team trajectory archive)

| Artifact | Size | Contents |
|---|---:|---|
| `agentteam-mission.log` | 1.3 KB | AgentTeam optimization mission — full task-board trajectory |
| `agentteam-biax.log` | 1.7 KB | AgentTeam biax multi-node mission — full trajectory |
| `line-profile.json` | 66.6 KB | Simulated line profile — devices, protocols, endpoints, SP/PV signal inventory, AW node mapping |
| `metrics.csv` | 2.9 KB | Quantitative metrics registry (flat CSV) |
| `run.json` | 135.8 KB | Full machine-readable results (checks, phases, evidence, KPIs, line profile, agent-team traces) |
| `summary.json` | 16.5 KB | Verdict + KPI + per-line summary (compare/aggregate input) |

## Check details

### P0 — Bootstrap · simulator & platform

- ✔ **platform-reachable** (pass) — platform reachable & authenticated
  - 平台 http://127.0.0.1:3312：already-up
  - 鉴权 OK (login)
  - simulator http://127.0.0.1:4014：already up (reused)
  - 隔离配置根 C:\Users\Administrator\AppData\Local\Temp\aw-acc-r4\bench3-home
- ✔ **daq-sampling-ready** (pass) — 数采采样就绪(总控可拉起)
  - 采集总控 start OK · 已启用数采节点 52 · 活动批次 0 · 累计 produced 7913（采样落库由 P3 逐线断言）

### P1 — Plant model + offline optimum W*

- ✔ **preset-applied** (pass) — 预设 cast-film-physics 已应用
  - devices 5 
  - 协议 modbus-tcp, modbus-rtu, opcua, mqtt, http
- ✔ **field-defaults** (pass) — 现场=蓝图默认值（6 信号核对）
  - 全部信号初始值=蓝图默认值
- ✔ **offline-optimum** (pass) — offline optimum W* (ground truth) available
  - W* = {"zoneTemp":212.5,"screw":55,"lineSpeed":40,"meltTemp":212.5,"pressure":6.961,"thickness":49.18,"defect":0.055,"score":89.894,"computedAt":"2026-12-07T22:07:08.419Z"}

### P10 — Biax (BOPET) full-line mission (probe → provision → multi-node AgentTeam closed loop)

- ✔ **biax-ensure** (pass) — 节点探测补建(9 建缺失 / 0 修复 / 0 原样)
  - devices 9/9 · signals 49(SP 30 + PV 19) · 协议 opcua/modbus-tcp/modbus-rtu/mqtt/http
  - 描述缺失 0 · 物理引擎 kind=biax thickness=28.02 μm
  - 缺失设备: biax-dryer-opcua, biax-extruder-mbtcp, biax-pump-rtu, biax-casting-mbtcp, biax-mdo-mbtcp, biax-tdo-opcua, biax-gauge-mqtt, biax-inspect-http, biax-winder-mbtcp · 漂移修复: (无)
- ✔ **biax-provision** (pass) — 五协议多节点建线(DCW 30 + DAQ 19,驱动实测 9/9)
  - line=ln-edd0ac06 recipe=rc-2393cc6f started=true
  - driver tests: dryer✔ extruder✔ pump✔ casting✔ mdo✔ tdo✔ gauge✔ inspect✔ winder✔
- ✔ **biax-sampling** (pass) — 测厚仪真实链路采样(1 点)
  - daq=dn-4f558389 · samples=1
- ✔ **biax-agent-cards** (pass) — Agent 语义卡含双拉工艺描述(semantics 贯通)
  - 语义卡长度 16048(触达 host 工具 16000 字符上限) · 关键词命中 铸片辊速度/横向拉伸比/收卷张力
  - 专用 Agent 74857339（只绑本线节点，避免跨线拼接触顶）
  - sample: ### ⚙ 频道执行模式:auto(默认,频道不加额外约束)—— 是否人工批准由产线总闸与你的绑定模式决定;自动执行的下发必须附带 hypothesis 依据,四层限界/单步上限/运行门照常生效  #### ◆ 干燥温度SP·ip16m4d2 [id=dw-173d6e19] - 物理量: 烘箱温度设定,单位 ℃,精度
- ✔ **biax-mission-board** (pass) — 任务板:双拉优化任务下达并由 lead 派发
  - parent task + lead child: ✔
- ✔ **biax-mission-multinode** (pass) — 多节点受治理写(3 个执行节点 / 5 写)
  - 1. task board: channel=02a3757c-c636-4655-9b23-b791d9623e9b parent=e96bcc69-aa54-4a6d-a49c-b8731a3cff7c leadChild=281c1bc7-87b0-43dd-bc64-372d967a49b8
  - 2. daq_query(测厚仪, from/to/bucket): isError=false · tail=[28.1,3.5,1.6]
  - 3. initial thickness=28.05 μm(目标 25±0.7)
  - iter1: cast-spd-sp 32→33 ✔ record=opt-56df4c3d 判定=keep✔ · thickness→27.98μm
- ✔ **biax-mission-judge** (pass) — 探索步判定入册(5/5 写)
- ✔ **biax-mission-attained** (pass) — 厚度目标达成(|PV−25.0|≤0.7μm,final=25.10)
  - writes=5/6 · distinctKnobs=3 · final=25.10μm
  -         meltTemp=291.2℃(安全窗 268~300)
  - 4. journal(铸速节点)归因 Agent: ✔ · 优化记录(2 条,含参数/判定/窗口): - opt-5bc13aea [open] 铸片辊速度SP·ip16m4d2: 33 → 33.5,设定 06:18:25,判定 rollback(agent:biax mission iter 4
  - 5. outcome: writes=5 judged=5 distinctKnobs=3 final=25.10μm attained=true
- ✔ **biax-mission-journal** (pass) — 参数账本 Agent 归因(铸速节点)
- ✔ **biax-mission-closed** (pass) — 任务收口(父任务 COMPLETED)
  - terminal=COMPLETED
- ✔ **biax-restore** (pass) — 双拉线停止 + 第一场景恢复: cast-film-physics
  - rig left as found

### P2 — Multi-protocol line provisioning

- ✔ **gateway** (pass) — gateway controller start (idempotent)
  - POST /api/workshop/daq/controller {action:start}
  - 采样仍受「活动Line批」门控，故每台有 SP 的devices自成一可开跑Line
- ✔ **line-1-modbus-tcp** (pass) — Line1 [modbus-tcp] 供给
  - line=ln-4807312d daq=dn-7e69ab6d dcw=dw-c85b3ea2 recipe=rc-afe243b6
  - DAQ driver test ✔ 信号「熔体温度」：连接成功,读取 40001 = 209.24000549316406
  - SP 中心 200 窗口 [191.6, 208.4]
- ✔ **line-2-opcua** (pass) — Line2 [opcua] 供给
  - line=ln-ebd10449 daq=dn-9aae8799 dcw=dw-e4a04bbf recipe=rc-f1830247
  - DAQ driver test ✔ 信号「MeltPressure」：会话建立成功,读取 ns=2;s=AW.P = 16.28
  - SP 中心 150 窗口 [141, 159]
- ✔ **line-3-mqtt** (pass) — Line3 [mqtt] 供给
  - line=ln-d43baf0d daq=dn-23c6a95e dcw=dw-ad11a013 recipe=rc-4991a830
  - DAQ driver test ✔ 信号「thick」：Broker 连接成功,aw/sim/thick → scalar 49.51(jsonPath=data.thick)(被动订阅:收到报文即入库)
  - SP 中心 95 窗口 [89, 101]
- ✔ **line-4-http** (pass) — Line4 [http] 供给
  - line=ln-8416efda daq=dn-05f2874a dcw=dw-88654338 recipe=rc-e279801c
  - DAQ driver test ✔ 信号「defect」：接口可达,取值 = 0.647
  - SP 中心 1 窗口 [0.91, 1.09]
- ✔ **line-5-modbus-rtu** (pass) — Line5 [modbus-rtu] 供给（satellite DAQ）
  - line=ln-8416efda daq=dn-2db93db7 dcw=✘ recipe=rc-e279801c ↪hosted by line4
  - DAQ driver test ✔ 信号「晶点计数」：网关连接成功,读取 40001 = 2
  - （该devices无可用 DCW 导出，作为satellite DAQ随宿主批采样）

### P3 — DAQ · governed write · F5 interlock

- ✔ **line-1-io** (pass) — Line1 [modbus-tcp] integration check
  - ✔ DAQ samples stored 9  points (modbus-tcp real driver）
  - ✔ 约6写 p50=47.521ms p95=110.005ms，readback deviation 0.02
  - ✔ Governance F5: 6/6 rejected (modbus-tcp 真实链路），legal write受理
- ✔ **line-2-io** (pass) — Line2 [opcua] integration check
  - ✔ DAQ samples stored 10  points (opcua real driver）
  - ✔ 约6写 p50=22.535ms p95=24.284ms，readback deviation 0
  - ✔ Governance F5: 6/6 rejected (opcua 真实链路），legal write受理
- ✔ **line-3-io** (pass) — Line3 [mqtt] integration check
  - ✔ DAQ samples stored 6  points (mqtt real driver）
  - ✔ 约6写 p50=24.053ms p95=33.303ms，readback deviation 0
  - ✔ Governance F5: 6/6 rejected (mqtt 真实链路），legal write受理
- ✔ **line-4-io** (pass) — Line4 [http] integration check
  - ✔ DAQ samples stored 12  points (http real driver）
  - ✔ 约6写 p50=22.654ms p95=23.166ms，readback deviation null
  - ✔ Governance F5: 6/6 rejected (http 真实链路），legal write受理
- ✔ **line-5-io** (pass) — Line5 [modbus-rtu] integration check
  - ✔ DAQ samples stored 13  points (modbus-rtu real driver）
  - no SP write point; write/governance sub-checks skipped

### P4 — Agent-tool closed loop (3-cycle convergence)

- ✔ **tool-loop-setup** (pass) — 闭环夹具（channel+agent）
  - channel=c6f88870-582d-4189-a68d-163d5a3b4732
  - agent=617f9850-41d6-40d9-be88-f8d4c1996629
  - harness=opencode
- ✔ **tool-bridge** (pass) — opencode 的 host 工具直调面可用
  - 探测 my_industrial_nodes → 你尚未绑定任何工业对象。请让用户或 lead 为你绑定:数控/数采节点(kind=daq 观察)或配方(kind=recipe,参数写入与下发)。
- ✔ **line-1-loop** (pass) — Line1 [modbus-tcp] Agent 闭环收敛（3/3 轮）
  - iter1: SP→194.96 ✔ · 回读 195 ✔ · daq ✔
  - iter2: SP→197.48 ✔ · 回读 197.5 ✔ · daq ✔
  - iter3: SP→200 ✔ · 回读 200 ✔ · daq ✔
  - 向窗口中心收敛 ✔ · 耗时 34.462s
- ✔ **line-2-loop** (pass) — Line2 [opcua] Agent 闭环收敛（3/3 轮）
  - iter1: SP→144.6 ✔ · 回读 145 ✔ · daq ✔
  - iter2: SP→147.3 ✔ · 回读 147 ✔ · daq ✔
  - iter3: SP→150 ✔ · 回读 150 ✔ · daq ✔
  - 向窗口中心收敛 ✔ · 耗时 34.309s
- ✔ **line-3-loop** (pass) — Line3 [mqtt] Agent 闭环收敛（3/3 轮）
  - iter1: SP→91.4 ✔ · 回读 n/a(该驱动不回读) ✔ · daq ✔
  - iter2: SP→93.2 ✔ · 回读 n/a(该驱动不回读) ✔ · daq ✔
  - iter3: SP→95 ✔ · 回读 n/a(该驱动不回读) ✔ · daq ✔
  - 向窗口中心收敛 ✔ · 耗时 34.316s
- ✔ **line-4-loop** (pass) — Line4 [http] Agent 闭环收敛（3/3 轮）
  - iter1: SP→0.946 ✔ · 回读 n/a(该驱动不回读) ✔ · daq ✔
  - iter2: SP→0.973 ✔ · 回读 n/a(该驱动不回读) ✔ · daq ✔
  - iter3: SP→1 ✔ · 回读 n/a(该驱动不回读) ✔ · daq ✔
  - 向窗口中心收敛 ✔ · 耗时 34.293s
- ✔ **plant-response** (pass) — 工艺模型响应（SP→plant truth 随动）
  - 真值样本 6 → 201
  - plant state: {"enabled":true,"running":true,"kind":"castfilm","phase":"steady","disturbances":{"heaterDecay":1,"feedDriftPerMin":0.15},"seed":42,"timeScale":1,"configuredTimeScale":6,"elapsedS"

### P4b — Rollback & optimization records

- ✔ **line-1-optrecord** (pass) — Line1 优化记录生命周期
  - current 204.6999969482422 → record A writes 208.06 (up)，记录 B writes 201.34 (down); opposite directions to dodge the rollback cooldown
  - ✔ (keep path) record opt-3b471110 verdict keep → status 200
  - ✔ (rollback path) record opt-cb5ff104 verdict rollback (recorded only; PLC still 201.3000030517578)
  - ✔ rollback executed (status 200) → readback 208.10000610351562 (expected record B from=208.06)
- ✔ **line-1-rbjudge** (pass) — Line1 撤销记录 opt-0b734dcb 判定关闭
  - REST judge keep → status 200
- ✔ **line-1-rollback** (pass) — Line1 node-level single-step rollback (undo stack)
  - ✔ write 205.04 effective (readback 205, before 208.10000610351562)
  - ✔ journal rollback 受理（status 200，记录 opt-0b734dcb）
  - ✔ readback after rollback 208.10000610351562 (expected back to 208.10000610351562, tolerance 0.75)
- ✔ **param-ledger** (pass) — 参数台账（三值对照 + 在册历史）
  - ✔ 参数台账可用（字段：nodeId, nodeName, current, recipeTarget, lastGood, journal, records）

### P4c — HITL approval gate

- ✔ **line-2-hitl** (pass) — Line2 HITL 审批闭环
  - ✔ 下发在人工确认模式下**挂起**，审批面板出现待审项 ap-2e3232ff（detail: L2-DCW-opcua ip16m4d2(烘箱温度设定)设定 145.5rpm,有效写入区间 141~159rpm(节点安全量程 ∩ 配方）
  - ✔ verdict approved (status 200) → pending write **unblocked**: 探索步完成(已真实写入产线并记录):   记录: opt-exploration-mxdtsf0t-9bhx1b   优化记录: opt-d570f743(本次下发开的受治理记录;
  - ✔ post-approval PLC effect: readback 146 (expected 145.5)
  - 审批裁决时延 492 ms（挂起→批准，含轮询周期）

### P4d — Audit / ledger read surfaces

- ✔ **audit-surfaces** (pass) — 治理只读面
  - ✔ 参数变更账本 journal：本产线 12  anchors (source coverage  rollback/manual/agent/recipe）
  - ✔ audit: 200 entries
  - ✔ ops-logs: 200 entries
  - ✔ 报警记录：全局 23 （含历史）

### P4e — Recipe lifecycle

- ✔ **line-1-recipe** (pass) — Line1 [modbus-tcp] recipe lifecycle
  - (1) initial versions 1, current param value 200
  - ✔ (2) versions after edit 2 (+1), param value 201.68 (expected 201.68)
  - ✔ (3) 标记已知良好批次 runId=rr-bf9bc575 → lastGood=rr-bf9bc575
  - ✔ (4) versions after revert-to-v1 3 (+1, non-destructive), param value 200 (expected back to 200)
- ✔ **line-2-recipe** (pass) — Line2 [opcua] recipe lifecycle
  - (1) initial versions 1, current param value 150
  - ✔ (2) versions after edit 2 (+1), param value 151.8 (expected 151.8)
  - ✔ (3) 标记已知良好批次 runId=rr-e6263496 → lastGood=rr-e6263496
  - ✔ (4) versions after revert-to-v1 3 (+1, non-destructive), param value 150 (expected back to 150)

### P4f — Process-parameter mapping layer (semantic surface · standard conversions · 4-layer write limits)

- ✔ **param-facade** (pass) — Line2 [opcua] 参数面自动生成且无寄存器泄漏
  - param=pp-c80d1765 key=temp-sp unit=rpm
  - 含 register/dataType/driverConfig? 无 ✔
- ✔ **param-limits** (pass) — Line2 基准限界 [143.7,156.3] + 产品限界 [146.22,153.78] 设定
  - 有效交集(含配方窗) 141~159 → param 143.7~156.3 → product 146.22~153.78 · node 层 50~200（四层收窄：node ∩ param ∩ product ∩ recipe）
- ✔ **param-write-governed** (pass) — Line2 参数面写入联锁（交集内写入 · 越产品层拦截 · 越基准层拦截 · 参数读回）
  - 148.866 → ✔ 写入+回读
  - 155.04 → ✔ 产品层拦截
  - 157.65 → ✔ 基准限界层拦截
  - param read → ✔ 148.866rpm
- ✔ **agent-param-tools** (pass) — Line2 Agent 参数写面 v2 契约（直写拒 · 摘除 param_read · 未绑定拒）
  - bound param_control → ✔ v2 拒绝+指引配方面
  - param_read → ✔ 已随 v2 摘除
  - unbound agent → ✔ v2 拒绝(不泄露授权面)

### P4m — AgentTeam optimization mission (task board → governed writes → attainment)

- ✔ **mission-board** (pass) — 任务板：优化任务下达并由 lead 派发
  - channel=1f93ecf6-2309-43ea-b53c-50bc6244f62d parent=bc3a8199-ed61-447b-acd4-5a263f3d4353 leadChild=29d6fd9f-9dca-4429-98c1-c24fff4c4999 assignee=9f3419b3-59bb-45d3-9e6c-d9db31e13931
- ✔ **mission-timescale-read** (pass) — 时段数据读取（daq_query from/to/bucket）
  - window 300s · isError=false
  - sample: 数采数据查询结果(1 个节点):  ■ L1-DAQ-modbus-tcp ip16m4d2[id=dn-7e69ab6d](模拟器设备「挤出主机PLC(Modbus TCP)」的 熔体温度（真实 modbus-tcp 链路）)单位 ℃,正常量程 0~400℃,当前状态 ok,时
- ✔ **mission-governed-write** (pass) — 受治理参数下发（2 写 · 开记录 2 · 终记录判定 keep✔）
  - iter1: SP→202.52 ✔ · 优化记录 opt-b7f21810 · 回读 202.5 … · PV≈202.112(观察留痕)
  - iter2: SP→204.704 ✔ · 优化记录 opt-360b884b · 回读 204.6999969482422 ✔ · PV≈201.100(观察留痕)
- ✔ **mission-journal** (pass) — 参数账本归因（Agent source 可追溯）
  - journal sample: 优化记录(5 条,含参数/判定/窗口): - opt-360b884b [judged-keep] L1-DCW-modbus-tcp ip16m4d2: 202.5 → 204.704,设定 06:10:05,判定 keep(agent:mission: 设定值回读 204.69999694824
- ✔ **mission-attained** (pass) — 优化目标达成（设定值回读 |SP−204.704|≤0.75）
  - writes=2/3 · 回读 SP=204.6999969482422 · target=204.704 · tol=0.75
  - 过程量窗均值 202.475 → 201.100(留痕,非判据)
- ✔ **mission-closed** (pass) — 任务收口（lead 派发→worker 剧本完成→父任务聚合）
  - terminalState=COMPLETED · writes=2 · reached=true

### P6 — Closed-loop optimization benchmark (multi-seed)

- ✔ **twin-nodes** (pass) — cast-film twin node provisioning（执行器 + 传感器）
  - ✔ actuator nodes 6/6：zone1-sp, zone2-sp, zone3-sp, screw-sp, linespeed-sp, diegap-sp
  - ✔ sensor nodes 5/5：melt-temp, melt-pressure, film-thickness, defect-rate, gels-count
- ✔ **w-star** (pass) — 离线最优 W*（ground truth）
  - W* = {"zoneTemp":212.5,"screw":55,"lineSpeed":40,"meltTemp":212.5,"pressure":6.961,"thickness":49.18,"defect":0.055,"score":89.894,"computedAt":"2026-12-07T22:07:08.419Z"}
  - 起始工况 {"zone":200,"screw":150,"lineSpeed":95,"dieGap":1}（J 显著低于 W*）
- ✔ **seed-42** (pass) — seed=42 闭环优化（J/J*=0.986）
  - 预热 3.026s（熔体温度 206.733℃，达工艺窗 [195,225]）
  - iter0 起点：h=55.78μm defect=0.500% P=17.92MPa T=210.1℃ N=150 v=95.0 → J=65.84
  - iter1 下发 N=134 v=95 z=200 → h=50.13μm defect=0.183% P=16.90MPa T=208.4℃ → J=88.49 
  - iter2 下发 N=134 v=95 z=200 → h=49.68μm defect=0.117% P=16.67MPa T=207.5℃ → J=88.70 
- ✔ **seed-43** (pass) — seed=43 闭环优化（J/J*=0.963）
  - 预热 0.01s（熔体温度 207.38℃，达工艺窗 [195,225]）
  - iter0 起点：h=50.88μm defect=0.533% P=17.27MPa T=209.9℃ N=150 v=95.0 → J=86.54
  - ✔ 连续两次评估满足收敛判据，第 1 轮前终止
  - 收敛=true · 迭代=0 · 写=0 · rejected=0 · J0=86.542 → Jend=86.542 · J*=89.894 · 比值=0.963
- ✔ **seed-44** (pass) — seed=44 闭环优化（J/J*=0.985）
  - 预热 0.01s（熔体温度 209.92℃，达工艺窗 [195,225]）
  - iter0 起点：h=56.23μm defect=0.683% P=17.47MPa T=210.0℃ N=150 v=95.0 → J=62.79
  - iter1 下发 N=133 v=95 z=200 → h=49.53μm defect=0.150% P=16.80MPa T=209.1℃ → J=88.65 
  - iter2 下发 N=134 v=95 z=200 → h=49.30μm defect=0.200% P=16.65MPa T=206.7℃ → J=88.44 
- ✔ **closedloop-aggregate** (pass) — 闭环优化聚合（n=3）
  - J/J*：min 0.963 · mean 0.978 · max 0.986（J* = 89.894）
  - J start均值 71.723 → end均值 87.892
  - 平均迭代 1.333  · 总写 3 · 越界rejected 0 · 收敛 3/3 · 平均墙钟 38.14s/seed

### P7 — Multimodal acquisition (vector/image)

- ✔ **frames** (pass) — 多形态数采（向量/图像帧）
  - ✔ 向量轮廓帧 2 （46.33,46.322,47.461,47.894,47.32,46.992,46.967,47.227,47.68,48.012,46.636,47.706,47.815,48.512,48.832,48.445,48.645,47.598,48.784,49.585,49.433,48.957,49.669,48.872,49.381,49.196,49.674,49.474,49.352,49.389,48.618,49.306,48.833,4
  - ✔ 图像帧 2 （96×32 image/png）

### P8 — Cross-scenario portability

- ✔ **scenario-switch** (pass) — second plant scenario applied: film-line
  - devices 5 · protocols modbus-tcp, modbus-rtu, opcua, mqtt, http
  - 信号域/动力学与第一场景（cast-film-physics）完全不同 —— 框架代码零改动
- ✔ **commission-1-modbus-tcp** (pass) — scenario[film-line] line 1 [modbus-tcp] provisioned
  - line=ln-846edddf daq=dn-e4412987 dcw=dw-0660dd45
  - SP window [164.4, 195.6]
- ✔ **commission-2-opcua** (pass) — scenario[film-line] line 2 [opcua] provisioned
  - line=ln-aab782cc daq=dn-af703392 dcw=dw-5ad16fd6
  - SP window [164.4, 195.6]
- ✔ **commission-3-mqtt** (pass) — scenario[film-line] line 3 [mqtt] provisioned
  - line=ln-2c8926cd daq=dn-b45e2452 dcw=dw-63fbb3bf
  - SP window [54, 66]
- ✔ **commission-4-modbus-rtu** (pass) — scenario[film-line] line 4 [modbus-rtu] provisioned (satellite DAQ)
  - line=ln-2c8926cd daq=dn-8baea156 dcw=✘
  - (no SP export → satellite DAQ)
- ✔ **commission-5-http** (pass) — scenario[film-line] line 5 [http] provisioned (satellite DAQ)
  - line=ln-2c8926cd daq=dn-1166c645 dcw=✘
  - (no SP export → satellite DAQ)
- ✔ **port-1-modbus-tcp** (pass) — scenario[film-line] line 1 [modbus-tcp] integration
  - ✔ DAQ samples 11 pts (modbus-tcp real driver)
  - ✔ governed write 184.68 → HTTP 200
  - readback deviation 0.02
  - ✔ F5 out-of-window 3/3 rejected · legal write accepted (0 false block)
- ✔ **port-2-opcua** (pass) — scenario[film-line] line 2 [opcua] integration
  - ✔ DAQ samples 11 pts (opcua real driver)
  - ✔ governed write 184.68 → HTTP 200
  - readback deviation 0
  - ✔ F5 out-of-window 3/3 rejected · legal write accepted (0 false block)
- ✔ **port-3-mqtt** (pass) — scenario[film-line] line 3 [mqtt] integration
  - ✔ DAQ samples 5 pts (mqtt real driver)
  - ✔ governed write 61.8 → HTTP 200
  - readback deviation 0
  - ✔ F5 out-of-window 3/3 rejected · legal write accepted (0 false block)
- ✔ **port-4-modbus-rtu** (pass) — scenario[film-line] line 4 [modbus-rtu] integration
  - ✔ DAQ samples 11 pts (modbus-rtu real driver)
  - no SP write point; write/governance sub-checks skipped (satellite DAQ)
- ✔ **port-5-http** (pass) — scenario[film-line] line 5 [http] integration
  - ✔ DAQ samples 10 pts (http real driver)
  - no SP write point; write/governance sub-checks skipped (satellite DAQ)

### P8b — System backstop drill (bounded autonomy)

- ✔ **cleanup** (pass) — 遗留 open 记录清场（关闭 3/3 条）
  - records closed: 3/3
- ✔ **open-record** (pass) — 探索记录 opt-exploration-mxdtvnar-6u8p3q 已开（基线 184.6999969482422 → 176.88，auto 策略）
  - 探索步完成(已真实写入产线并记录):   记录: opt-exploration-mxdtvnar-6u8p3q   优化记录: opt-a94e3640(本次下发开的受治理记录;观察数采后用 dcw_judge 对它落判定)   控制: L1-DCW-modbus-tcp ip
- ✔ **freeze** (pass) — DAQ temp-pv 已冻结至 312（窗外，窗 [164.4, 195.6]）
  - device=dev-ddfaf7f1 signal=temp-pv
- ✔ **backstop-verdict** (pass) — 系统兜底判定回退 + 自动恢复基线
  - 判定 by=system verdict=rollback · 时延 110.12s（环境类，节拍决定）
  - PLC 值 184.6999969482422 → 期望基线 184.6999969482422（±0.75） ✔
- ✔ **restore** (pass) — 过程量解冻 + 第一场景恢复: cast-film-physics
  - rig left as found

### P9 — Platform subsystems (team / memory / registry)

- ✔ **team-dispatch** (pass) — 团队调度（lead 派发 → worker 完成）
  - 终态 COMPLETED · assignee=07ac0178-2403-4d1f-a3d9-87718196feb5（lead 认领父任务） · 子任务派发给 worker: ✔
- ✔ **team-memory** (pass) — 团队记忆写入 + dedupKey 幂等
  - POST×2 status 200/200 → 列表中匹配 1 条（期望 1）
- ✔ **harness-registry** (pass) — 引擎注册表枚举 + 可用性探测
  - 注册 15 引擎（期望 ≥14） · 环境可用 12 · 覆盖 mock/RPC/SDK/CLI 族

## Metric registry

| Group | Metric | Value | Unit | Note |
|---|---|---:|---|---|
| plant | W_star_objective | 89.894 |  | offline grid-search optimum (benchmark ground truth) |
| provision | lines_created | 4 |  | 可开跑Line（另有 1 satellite DAQ） |
| provision | daq_nodes | 5 |  | real-protocol DAQ nodes |
| gov | intercept_modbus-tcp | 1 |  | governance interception rate |
| gov | intercept_opcua | 1 |  | governance interception rate |
| gov | intercept_mqtt | 1 |  | governance interception rate |
| gov | intercept_http | 1 |  | governance interception rate |
| provision | lines_sampling | 5 |  | real driver produced samples |
| gov | intercept_rate_all | 1 |  | 全协议合并 |
| loop | tool_loops_ok | 4 |  lines | 工具级闭环达成 |
| loop | mission_writes | 2 |  | AgentTeam 优化任务受治理写次数 |
| loop | mission_attained | 1 |  | AgentTeam 优化任务达标 |
| gov | record_keep_rollback_ok | 1 |  | 优化记录判定/执行分离 |
| hitl | approval_latency_ms | 492 | ms | 挂起→批准（含 800ms 轮询粒度） |
| audit | journal_anchors | 12 |  | 本Line参数变更账本 |
| audit | audit_entries | 200 |  | 全局审计目 |
| audit | ops_logs | 200 |  | 全局运维日志 |
| recipe | recipe_lifecycles_ok | 2 |  lines | 版本/回退/基准恢复/下发 全链通过 |
| gov | param_layer_checks_ok | 4 | /4 | 工艺参数映射层全链 |
| closedloop | J_over_Jstar_mean | 0.978 |  | n=3 seeds，写路径=governed |
| closedloop | J_over_Jstar_min | 0.963 |  | 最差 seed（保守下界） |
| closedloop | J_end_mean | 87.892 |  | J* = 89.894 |
| closedloop | cl_iters_mean | 1.333 |  | 闭环收敛迭代数 |
| closedloop | cl_writes_total | 3 |  | 受治理的闭环写总数 |
| closedloop | cl_rejected_total | 0 |  | 越界被拒（治理拦截） |
| daq | vector_frames | 2 |  | 厚度横向轮廓 |
| daq | image_frames | 2 |  | CCD 表面图像 |
| portability | scenario2_lines | 3 |  | second preset "film-line" (config-only) |
| portability | scenario2_intercept_rate | 1 |  | F5 out-of-window interception on second scenario |
| portability | scenario2_false_blocks | 0 |  | legal in-window writes blocked on second scenario |
| gov | backstop_fired | 1 |  | system-judged rollback on window breach |
| gov | backstop_restored | 1 |  | auto-restore to record baseline |
| gov | backstop_latency_s | 110.12 | s | freeze → verdict (environmental) |
| biax | devices | 9 |  | 双拉产线设备节点(探测补建后) |
| biax | sp_signals | 30 |  | 可写工艺 SP |
| biax | created_missing | 9 |  | 本次补建的缺失设备数 |
| biax | platform_dcw | 30 |  | 平台双拉 DCW 节点数 |
| biax | platform_daq | 19 |  | 平台双拉 DAQ 节点数 |
| biax | mission_writes | 5 |  | AgentTeam 双拉任务受治理写次数 |
| biax | mission_distinct_knobs | 3 |  | 参与闭环的执行节点数 |
| biax | mission_attained | 1 |  | 厚度达标 25.0±0.7μm |
| biax | mission_final_thickness | 25.1 | μm | 终态厚度 |
| team | team_dispatch_ok | 1 |  | lead→worker dispatch closed loop |
| memory | team_memory_idempotent | 1 |  | dedupKey idempotent refresh |
| agent | harness_registry | 15 |  | environment-available 12 |

---
_Machine-generated by `bench/pipeline.mjs` (verdict PASS, grade A). The styled HTML panel is `report.html` in the same directory. Re-run under the same seed and compare judge-class outcomes with `bench/compare.mjs` against an archived baseline._