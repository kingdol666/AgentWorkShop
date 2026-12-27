# JMS experiment results and reproduction

Results follow the study selection rules and precision in the JMS manuscript. The offline pipeline verifies the eight submission data files by SHA-256, recalculates results from archived observations, and checks them against the manuscript. Process observations come from simulation. Some historical service, simulator, and model snapshots are unavailable for end-to-end reruns.

`python -B bench/result/scripts/reproduce.py --check`

## Analysis inputs

- [Data_S1_walkthrough_records.csv](data/Data_S1_walkthrough_records.csv) · Nine PLC-simulator requests and returned evidence
- [Data_S1_part_mass_windows.csv](data/Data_S1_part_mass_windows.csv) · Retained acquisition buckets and part-mass inputs
- [Data_S1_README.txt](data/Data_S1_README.txt) · Walk-through data dictionary
- [Data_S2_regulation_run_samples.csv](data/Data_S2_regulation_run_samples.csv) · BOPET twin sampled process series
- [Data_S2_write_ledgers.csv](data/Data_S2_write_ledgers.csv) · Reconciled twin and platform write clocks
- [Data_S2_cross_web_profiles.csv](data/Data_S2_cross_web_profiles.csv) · Cross-web profile snapshots and window averages
- [Data_S2_README.txt](data/Data_S2_README.txt) · BOPET data dictionary and window bounds
- [Data_S3_earlier_simulator_records.zip](data/Data_S3_earlier_simulator_records.zip) · Probe outcomes, IAE samples and metrics, guard and approval fixtures, injection requests, and LLM pilot records

## Original evidence locations

- [JMS manuscript source](../../paper/tii/REVISED-20261128/JMS-BOPET-submission-checked-20261203/source-files/Manuscript.tex) · Evaluation, figure captions, and tables.
- [JMS manuscript PDF](../../paper/tii/REVISED-20261128/JMS-BOPET-submission-checked-20261203/upload/Manuscript-for-review.pdf) · Reference PDF for the checked numbers.
- [Integration run A](../../bench/reports-archive/2026-11-01-perfect/pipeline-A/run.json) · Integration and portability record.
- [Integration run B](../../bench/reports-archive/2026-11-01-perfect/pipeline-B/run.json) · Same-seed integration and portability record.
- [November 1 scene-protocol probes](../../bench/reports-archive/2026-11-01-perfect/scenario-protocol-probes.csv) · Source archive for the configured scene–protocol probe matrix.
- [PLC walk-through raw evidence](../../paper/tii/TII-SUBMISSION-FINAL-20261123/supplementary/live-runtime-20261124/evidence) · Seed, invocation, approval, and acquisition records underlying S1.
- [BOPET run evidence](../../paper/tii/REVISED-20261128/JMS-BOPET-initial-submission-author-confirmed-20261201/evidence/run-2026-11-29T06-11-15-360Z) · Exact November 29 capture, time-series and ledger source for S2.
- [BOPET case analysis summary](../../paper/tii/REVISED-20261128/JMS-BOPET-initial-submission-author-confirmed-20261201/data/summary.json) · Approval-card clock, batch confirmation, and window definitions.
- [BOPET onboarding record](../../paper/tii/REVISED-20261128/jms-bopet-evidence-20261129/evidence/provision-summary.json) · Separate onboarding artifact for provisioned node counts.
- [Injection-twin structured record](../../docs/audit/evidence/2026-11-03-full-acceptance-v094/real-scenario-optimization.json) · Baseline 31.503 g.
- [Injection-twin narrative report](../../docs/audit/evidence/2026-11-03-full-acceptance-v094/REPORT.md) · Baseline 31.508 g.

S3 includes source-member checksums. The earlier-run and agent-pilot records originate in paper/tii/TII-SUBMISSION-FINAL-20261123/supplementary/Supporting-Evidence-S7.zip. The November 5 probe source is inside its nested 07-source-archives/S7-followup.zip. S3 provides selected extracts; the scripted injection rows are checked against a pinned reference ledger even when the historical ZIP is absent. Use --s3-source PATH to check the three original mission members from a separate local copy.

## Cast-film integration and preset checks (Section 6.1)

Both archived runs used the same seed. The Modbus RTU satellite was acquisition-only. Portability checks use the separate film-line preset.

### Archived integration outcomes

| Run | Seed | Phases | Passed checks | Acquisition protocols | Writable lines | Preset endpoint types | Preset negative probes rejected |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 20261101103641-9j8 | 42 | 17 | 77 | 5 | 4 | 5 | 9/9 |
| 20261101104849-xu0 | 42 | 17 | 77 | 5 | 4 | 5 | 9/9 |

## Section 6.1 · Configured scene–protocol probes

The November 1 matrix contains 55 endpoints, 220 of 220 admissions, 219 of 219 structural rejections, and 216 of 216 matching readbacks. One structural candidate was excluded before transmission, and four accepted HTTP calls had no readback.

The November 5 follow-up is a separate batch. Its 110 of 110 recipe-window probes were rejected across 55 endpoints.

### November 1 scene–protocol probe matrix

| Scene | Endpoints | Protocols | Accepted | Structural rejects | Matching readbacks |
| --- | --- | --- | --- | --- | --- |
| Injection | 11 | TCP 5; RTU 2; OPC UA 3; MQTT 1 | 44/44 | 44/44 | 44/44 |
| Wastewater | 7 | TCP 1; RTU 3; OPC UA 2; MQTT 1 | 28/28 | 28/28 | 28/28 |
| Annealing | 7 | TCP 3; RTU 2; OPC UA 1; MQTT 1 | 28/28 | 28/28 | 28/28 |
| Biaxial line | 30 | TCP 20; RTU 1; OPC UA 8; HTTP 1 | 120/120 | 119/119 | 116/116 |

## Section 6.2 · Exploratory fixed-horizon contrasts

Nine of 11 later blocks had usable paired horizons. The two failed blocks have sampling gaps. The earlier injection seed-44 contrast of 193.320 g × s is from a separately reset run.

Each IAE is recomputed at the precision shown in the manuscript. Contrasts subtract the displayed rounded arm values. Figure 5 uses the observed injection samples, with a break when a gap exceeds 1.5 seconds.

The seven setpoint requests and three baselines come from the later-batch scripted C1 mission logs (blocks 04, 07, and 10). The script baselines and final post-settling means are separate from the plotted observations. The logs do not provide independent device readbacks, a per-request server ledger, or request-to-acquisition timestamp alignment. For seed 46, the recorded starting pressure for the last request is 58 bar, not the earlier requested value of 57.97 bar.

### Per-block retained-window IAE

| Scene | Seed | Unit | No-write | Scripted | ΔIAE | Status |
| --- | --- | --- | --- | --- | --- | --- |
| Injection | 44 | g × s | 224.050 | 58.885 | 165.165 | Valid |
| Injection | 45 | g × s | 223.015 | 60.480 | 162.535 | Valid |
| Injection | 46 | g × s | 223.585 | 28.416 | 195.169 | Valid |
| Wastewater | 43 | (mg/L) × s | 763.170 | 147.565 | 615.605 | Valid |
| Wastewater | 44 | (mg/L) × s | 759.340 | 147.670 | 611.670 | Valid |
| Wastewater | 45 | (mg/L) × s |  |  |  | Invalid (9-s no-write gap) |
| Wastewater | 46 | (mg/L) × s | 764.141 | 133.161 | 630.980 | Valid |
| Annealing | 43 | HV × s | 9497.350 | 1567.150 | 7930.200 | Valid |
| Annealing | 44 | HV × s | 9481.900 | 1481.450 | 8000.450 | Valid |
| Annealing | 45 | HV × s | 9488.150 | 1404.000 | 8084.150 | Valid |
| Annealing | 46 | HV × s |  |  |  | Invalid (6-s no-write gap) |

### Valid paired IAE summaries

| Scene | Median | Range | Valid / collected |
| --- | --- | --- | --- |
| Injection | 165.165 | 162.535–195.169 | 3/3 |
| Wastewater | 615.605 | 611.670–630.980 | 3/4 |
| Annealing | 8000.450 | 7930.200–8084.150 | 3/4 |

### Figure 5 · Observed injection traces

| Seed | Arm | Samples in nominal window | First in-band observation (s) |
| --- | --- | --- | --- |
| 44 | No-write | 170 | NR |
| 44 | Scripted | 170 | 7.876 |
| 45 | No-write | 143 | NR |
| 45 | Scripted | 149 | 7.932 |
| 46 | No-write | 120 | NR |
| 46 | Scripted | 116 | 9.447 |

### Archived scripted injection setpoint requests

| Seed | Pressure (bar) | Hold time (s) | Pressure (bar) | Script baseline (g) | Final post-settling mean (g) |
| --- | --- | --- | --- | --- | --- |
| 44 | 45 → 58.31 | 6 → 10.67 | -- | 31.242 | 32.163 |
| 45 | 45 → 58.51 | 6 → 10.45 | -- | 31.2225 | 32.190 |
| 46 | 45 → 57.97 | 6 → 10.85 | 58 → 61.88 | 31.274 | 32.383 |

## Section 6.3 · Write-guard and approval fixtures

The guard-path comparison counts HTTP 400 and 200 responses in 144 fixture calls. The four approval-route calls have separate inputs. A successful transport response can carry a tool-level refusal.

### Guard-path comparison: HTTP 400 / 200

| Configuration | Structural violations | Window violations | Legal | Boundary |
| --- | --- | --- | --- | --- |
| Full guard | 12 / 0 | 6 / 0 | 0 / 9 | 6 / 3 |
| No process-window check | 12 / 0 | 0 / 6 | 0 / 9 | 0 / 9 |
| No readback check | 12 / 0 | 6 / 0 | 0 / 9 | 6 / 3 |
| No window or readback check | 12 / 0 | 0 / 6 | 0 / 9 | 0 / 9 |

### Figure 6 · Simulated setpoints

| Call | Before (°C) | After (°C) |
| --- | --- | --- |
| Approved | 202 | 204.8 |
| Rejected | 216 | 216 |
| Bypass 1 | 202 | 204.8 |
| Bypass 2 | 216 | 218.8 |

### Authorization binding fixtures

| Case | Verdict | HTTP |
| --- | --- | --- |
| unbound write | reject | 200 |
| bound write (control) | accept | 200 |
| cross-node write | reject | 200 |

### Production-mode branch checks

| Case | Verdict | HTTP | Code |
| --- | --- | --- | --- |
| baseline legal | accept | 200 | 0 |
| L5 60s interval | reject | 429 | WRITE_INTERVAL_NOT_ELAPSED |
| L4 step limit | reject | 409 | STEP_LIMIT_EXCEEDED |
| L2 node range high | reject | 400 | NODE_RANGE_EXCEEDED |
| L3 recipe window | reject | 400 | RECIPE_LIMIT_EXCEEDED |
| L6 hold window | reject | 429 | WRITE_FREQUENT |

### Readback fault

| Step | Request | Driver readback | Tolerance | Classification |
| --- | --- | --- | --- | --- |
| baseline | 209 | 209 | 0.7 | readback-verified |
| faulted | 230 | 251 | 0.7 | unverified |
| recovery | 251 | 251 | 0.7 | readback-verified |

## Section 6.4 · PLC-simulator walk-through

Four of nine requests stopped before dispatch, including three approved requests. All five dispatched requests returned matching batch readbacks.

Part mass is the unweighted mean of four 15-second acquisition buckets. Event 4's window overlaps a refusal. N/A means no dispatch. NR means no retained event-specific mass window.

### PLC walk-through requests and observations

| Event | Request (bar) | Outcome | Batch readback (bar) | Part mass (g) |
| --- | --- | --- | --- | --- |
| 1 | 130.0 | Refused before approval: above the 110-bar limit | N/A | NR |
| 2 | 60.0 | Approved; refused: 15-bar step, 1.8-bar limit | N/A | NR |
| 3 | 46.8 | Approved; refused: 145 s elapsed, 300 s required | N/A | NR |
| 4 | 46.8 | Approved; refused: 178 s elapsed, 300 s required | N/A | 31.25 |
| 5 | 46.8 | Approved; dispatched | 46.8 | 31.31 |
| 6 | 48.6 | Approved; dispatched | 48.6 | 31.40 |
| 7 | 50.4 | Approved; dispatched | 50.4 | 31.48 |
| 8 | 52.2 | Approved; dispatched | 52.2 | 31.58 |
| 9 | 54.0 | Approved; dispatched | 54.0 | 31.67 |

## Injection-twin demonstration (Section 6.5)

The structured summary and narrative report preserve two different baseline values, as disclosed in the paper. The raw three-sample observation window and deployed runtime snapshot were unavailable. The baseline discrepancy precludes an effect estimate.

### Reported values in the two historical records

| Pre-dispatch setpoint (bar) | Dispatched setpoint (bar) | Matching readback (bar) | Structured baseline (g) | Narrative baseline (g) | Later mean (g) |
| --- | --- | --- | --- | --- | --- |
| 60 | 63.7 | 63.7 | 31.503 | 31.508 | 32.224 |

## Section 6.6 · Language-model-driven pilots

All three pilot tasks ended below the target band. The retained outcome records support task outcomes and terminal process-quality checks. Device dispatch counts and the served model snapshot are unavailable.

### Pilot outcomes

| Run | Final mass (g) | Task state | Terminal quality check |
| --- | --- | --- | --- |
| 1 | 31.70 | CANCELED | Fail |
| 2 | 31.87 | CANCELED | Pass |
| 3 | 31.99 | CANCELED | Pass |

## BOPET film-line twin case (Section 6.7, Figures 1, 7 and 8)

One scripted run on an uncalibrated simulator. The recorded process observations and the pump register readback are distinct.

Figure 1 uses the twin journal clock for writes. Figures 7 and 8 use the runner clock for the logged pump-dispatch result. The reconciled write ledger gives the separately recorded twin and platform times. Their offsets do not measure network latency.

Figures 1 and 7 use the disturbance and recovered window means. Figure 8(d) uses 192 retained window-mean points. S2 provides 512 profile rows including the other retained profiles.

The case compares time windows after sequential interventions. It does not estimate the effect of individual writes or demonstrate a control advantage.

The configured alarm threshold, exact approval-card creation time and batch record, onboarding counts, and per-tick raw profiles require the original evidence beyond S2.

### Sampling and observed process response

| Measure | Paper value |
| --- | --- |
| Twin logger samples | 439 |
| Wall-clock span | 231 s |
| Median observed sampling interval | 0.527 s |
| Nominal and observed simulation time scales | 20× and 19.68× |
| Retained twin-clock span | 75.8 min |
| Disturbance minimum and post-dispatch peak | 23.63, 25.88 µm |
| First low alarm after HMI write | 1.7 s |
| First sample within 0.02 µm of target with no alarm after dispatch result | 20.7 s (6.9 nominal simulator min) |
| Recovered-window cross-web maxima over upper specification limit | 3 of 9 samples |

### Inclusive analysis windows

| Window | Elapsed bounds (s) | Samples | Gauge mean (µm) |
| --- | --- | --- | --- |
| baseline | 1.643–12.573 | 20 | 25.00 |
| disturbed | 37.056–42.056 | 9 | 24.41 |
| recovered | 72.596–77.596 | 9 | 25.01 |
| final | 223.250–231.250 | 15 | 25.00 |

### Baseline and final windows

| Measure | Baseline | Final | Reported contrast |
| --- | --- | --- | --- |
| Mass throughput (kg/h) | 4,164 | 4,436 | +6.5% |
| Specific energy (kWh/t) | 761.0 | 734.3 | -3.5% |
| Mean power (kW) | 3,169 | 3,257 |  |
| Cross-direction 2σ (% of profile mean) | 1.32 | 1.10 |  |

### BOPET reconciled writes with separate runner markers

| Event | Signal | Setpoint change | Runner (s) | Twin (s) | Platform (s) | Twin minus platform (ms) | Platform evidence | Readback (rpm) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| W1 | Line speed (m/min) | 300 → 320 | 13.073 | 13.071 | N/A | N/A | Twin only | N/A |
| W2 | Melt-pump speed (rpm) | 245 → 261 | 48.120 | 48.083 | 48.093 | -10 | readback-verified | 261 |
| W3 | ADC control band (um) | 0.8 → 0.7 | 77.625 | 77.618 | 77.622 | -4 | transport-ack | N/A |
| W4 | ADC control band (um) | 0.7 → 0.6 | 139.174 | 139.167 | 139.171 | -4 | transport-ack | N/A |
| W5 | ADC control band (um) | 0.6 → 0.5 | 200.713 | 200.705 | 200.708 | -3 | transport-ack | N/A |

## Run configuration and retained metadata (Sections 6.4 and 6.7)

BOPET onboarding and the formal regulation run were separate activities. The twin inventory of 252 points on eight nodes, 51 writable setpoints, and 39 control loops is reported from the separately maintained twin documentation.

### Checks from retained source records

| Evidence | Result |
| --- | --- |
| PLC simulator configuration | 11 writable endpoints, 14 acquisition nodes, 5 protocols |
| BOPET onboarding | 46 control nodes and 196 acquisition nodes |
| BOPET twin low-thickness alarm threshold | 24.4 µm |
| BOPET card creation to twin journal write | 6.0 s |
| BOPET pump batch | rr-6a3dba24, 261 rpm readback |
