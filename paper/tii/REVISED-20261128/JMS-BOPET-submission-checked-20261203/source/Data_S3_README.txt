Supplementary Data S3. Earlier simulator evaluations

The files contain extracts from the offline records used by Sections 6.1-6.3 and 6.6.
They preserve the selected numeric observations and outcomes. The records cover simulated
processes and mock fixtures. Complete service and simulator snapshots are unavailable.

probe_records.csv (549 requests)
  2026-11-01: the 439 requests in the four-scene matrix in Table 3. The archived 60 restoration
  requests and 48 cast-film test requests were excluded.
  2026-11-05: the 110 recipe-window probes discussed in Section 6.3. The rest of that follow-up
  matrix is outside this extract. Counts from the two batches were not pooled in the manuscript.
  The endpoint ID is a per-batch alias for a configured endpoint. Probe classes are legal
  (interior), boundary (upper bound), structural (outside the engineering range), and window
  (outside the recipe window, within the engineering range). expect/got are the expected
  verdict and returned verdict. status is the HTTP status. code is the runtime response code.
  readback, delta, tolerance, and withinTolerance are from the endpoint response and its check;
  an empty field means the archive does not supply that value. Readback is a simulator result.

guard_fixtures.csv (144 requests)
  Table 5, four configurations and three repetitions. arm identifies the configuration.
  rep numbers the repetition within an arm, case is the archived request category, and kind
  identifies the fixture within that category. The 240 additional timed legal requests are
  outside the comparison. Below/above-global, extreme, and negative are structural fixtures;
  below/above-window are window fixtures. Inputs differ by configuration.

approval_route_calls.csv (4 requests)
  Figure 6. arm is manual (scripted proxy decision) or auto (approval bypassed). decision
  is the recorded approval result where applicable. before and after are recorded simulator
  setpoints in degrees Celsius. The calls used separate inputs and are not paired.

authorization_binding_checks.csv (3 requests)
  The binding fixtures in Section 6.3. The cases exercise the agent's resource binding.
  U and V are fixture agents, and A and B are aliases for the requested control nodes.
  expect and got are tool-level verdicts. HTTP 200 denotes the transport response,
  which can carry a tool-level refusal. This check does not isolate all scope, grant,
  or channel-policy conditions.

paired_arm_metrics.csv and paired_samples.csv
  Table 4 and Figure 5. The later batch contains 22 arms across 11 scene-seed blocks.
  The earlier-batch rows contain the separately reported injection seed-44 block (2 arms).
  C0 is no-write and C1 is scripted. Use batch, block, scene, seed, and arm to join the files.
  valid is the archived arm status. Invalid rows retain diagnostic metrics. A block
  contributes a contrast only if both arms are valid.
  offset_s is the timestamp relative to the nominal window start. value is measured in g
  for injection, mg/L for wastewater (wwtp), and HV for annealing (anneal).
  A small number of archived observations outside the nominal window are kept for interpolation.
  The target centers are 32.5, 3.4, and 95 in those units, with tolerances 0.35, 0.6, and 6.
  iae is integrated absolute error to the target center (scene unit x s).
  inBandFrac is the fraction of retained grid and observed points in the band.
  overshoot is the maximum excursion outside either band edge in the scene's measurement unit.
  t2bandS is the timestamp of the first fifth consecutive in-band point minus four seconds.
  The archived in-band test uses binary floating point: abs(value - target) <= tolerance.
  On a decimal boundary this can differ from decimal-inclusive classification. For example,
  in wastewater seed 43 C1, the archived test excludes 2.8 mg/L at 76.945 s and reports
  t2bandS = 77.945 s. This convention does not affect integrated absolute error in Table 4.
  It is blank if there is no qualifying streak. initPv is the reset process value.
  Horizons are 180 s for injection and 240 s for the other scenes. Sort the observations
  in [-2, horizon+2]. For adjacent observations at times a and b with b-a <= 5 s, add linearly
  interpolated values at integer times ceil(a)+1 through strictly before b. Keep original
  points and inserted points within [0, horizon], then integrate the absolute error using
  trapezoids. Do not extrapolate to the endpoints or insert points in longer gaps.
  Figure 5 uses the observed injection samples in the nominal window without interpolation.

injection_request_records.csv (10 records)
  Section 6.2, three reported baselines and seven subsequent setpoint requests. Rows for each
  seed follow the saved script order. The from and to columns are in bar for hold pressure
  and seconds for hold time. part_mass_g is the process value reported after that step.
  The last value for each seed is the final post-settling mass reported in the manuscript.

production_guard_checks.csv and readback_fault_probe.csv
  Section 6.3, the six production-mode guard calls and the three calls in the separate
  fault-injection demonstration. The latter includes the simulator driver readback,
  a separate simulator interface read, and the tolerance used to grade the result.

llm_pilot_outcomes.csv (3 episodes)
  Section 6.6. pv, target and tol are the final reported process value, target and tolerance in g.
  inBand records whether the final mass met the target tolerance. guardsOk records whether
  the terminal process-quality check passed (flash and sink-mark criteria when available).
  It does not describe write admission. finalState is the task outcome, wallS is elapsed
  time, and budgetMin is the configured limit. The records do not establish device dispatch counts.

source_hashes.json records the SHA-256 checksums of the source CSVs and archive members.
