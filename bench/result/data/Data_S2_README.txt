Supplementary Data S2. BOPET film-line twin regulation run

Run 2026-11-29T06-11-15-360Z (start 2026-11-29 06:11:15 UTC, 14:11:15 local time, UTC+8).
The twin's nominal time scale was 20. The retained series spans 231.049 wall-clock seconds
and 4547.2 simulator seconds (an observed ratio of 19.68). The platform used version 0.22.1 with write
guards active. The pump proposal and approval decision came from scripts. The approval used the
platform's decision path through a proxy. The four files in S2 are the sampled series, the
reconciled write table, the cross-web profiles, and this dictionary.

All elapsed wall-clock times use the first retained sample (06:11:15.629 UTC) as t = 0.
The inclusive windows below select twin samples for reported means. Sample counts describe
serial observations within the same run. The gauge means in Figures 1 and 7 use the disturbed
and recovered windows of thickness_pv. The Figure 7 equipment crops instead show two composite
replays using retained samples at 37.911 and 73.050 s. At each logger tick, the runner also
fetched the latest platform value. Both thickness series originate from the same simulated gauge.

  baseline     1.643 to  12.573 s   n = 20
  disturbed   37.056 to  42.056 s   n = 9
  recovered   72.596 to  77.596 s   n = 9
  final      223.250 to 231.250 s   n = 15

Data_S2_regulation_run_samples.csv   439 rows, one per retained sample (nominal cadence 0.5 s)
  t_wall_s                     wall-clock seconds elapsed since the first retained sample
  iso                          sample timestamp in UTC (ISO 8601)
  t_sim_s                      simulated seconds since the twin started
  phase                        logger phase at sampling: pre, baseline, disturbance, correction,
                               recovery, band or final; analysis windows use t_wall_s
  line_sp, line_pv             line-speed setpoint and process value (m/min)
  pump_sp, pump_pv             melt-pump speed setpoint and process value (rpm)
  thickness_sp, thickness_pv   target and measured mean thickness (um)
  sigma2_pct                   cross-direction 2 sigma of thickness (% of profile mean)
  profile_min_um, profile_max_um   extrema of the 64-point cross-web profile (um)
  usl_um, lsl_um               upper and lower product specification limits (um)
  band_um                      automatic die-control (ADC) band (um)
  throughput_kg_h, power_kw, specific_kwh_t   twin-reported mass throughput, power and specific energy
  active_alarms, alarm_ids     count and identifiers of active twin alarms
  aw_thickness_um, aw_sigma_pct, aw_pump_rpm, aw_line_m_min, aw_throughput_kg_h
                               corresponding platform data-acquisition observations, separate from write readback

Data_S2_write_ledgers.csv   5 rows, one per write event
  event_id                     W1: local twin HMI speed step; W2: approved pump dispatch;
                               W3-W5: successive ADC-band writes through the platform operator route
  wall_s, iso                  experimental runner's recorded event time (elapsed seconds, UTC timestamp).
                               For W2 this is when the dispatch result was logged. Figure 8 uses these event times.
  twin_journal_wall_s          elapsed seconds at the twin's own write-journal entry
  platform_ledger_wall_s       elapsed seconds at the matched platform ledger entry; blank for W1
  signal, node_tag, protocol, route   process variable with unit, node/tag, communication interface and write path
  old_value, new_value         recorded before and requested setpoint values in the signal unit
  platform_ack                 returned evidence grade: readback-verified or transport-ack (transport acknowledgment)
  platform_readback            matching setpoint value returned through the platform for W2 (rpm)
  approval_card                platform approval-card identifier for W2
  platform_ledger_anchor, platform_ledger_source   platform ledger identifier and recorded caller class
  plant_journal_source         origin recorded by the twin journal (HMI or loopback connection address)
  plant_result                 acceptance state recorded by the twin journal
  lag_ms_plant_minus_platform  twin entry time minus platform entry time (ms); difference between recorded
                               timestamps, not network latency. W1 has no corresponding platform entry.

Data_S2_cross_web_profiles.csv   512 rows
  phase                        baseline, disturbed, recovered or final
  kind                         snapshot (one profile at the phase marker) or window_mean
                               (pointwise mean over the applicable window above)
  point                        cross-web measurement index, 1-64
  thickness_um                 measured or pointwise mean thickness (um)

Each combination of phase and kind has 64 points. Fig. 8(d) plots only the 64 window_mean rows
for each of the baseline, disturbed and recovered phases (192 rows total), before the later
ADC-band writes. The final window and snapshot profiles are included for reference.

SP = setpoint; PV = process value; ADC = automatic die control; HMI = human-machine interface;
CD = cross-direction; USL/LSL = upper/lower specification limit; um = micrometre; rpm = revolutions
per minute. All process values originate from the twin or its platform acquisition. The twin's
own journal records accepted writes separately from the platform's command evidence.
The supplied profiles are phase snapshots and window aggregates, not the 64 raw profile
points for every tick. The underlying per-sample profiles and the separate approval, batch,
journal and capture records are retained by the authors; this supplement does not include
those raw records.
