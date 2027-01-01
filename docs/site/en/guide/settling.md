# Waiting for a process to settle

Wait for the response to the last action, verify stability, then review the trial before adjusting again. An expired timer alone does not prove that a line has settled.

## Migrating line control to 0.39.15

1. Inventory run registers, recipes, scheduled jobs and cleanup callers before upgrading. Remove run bits from ordinary recipes. The system no longer guesses a start or stop address from a label. Starting a batch without a mapped run bit can still apply the approved recipe. With a mapping, start the simulator locally first. A fresh read of 1 permits sampling takeover only. Reopening a batch or restarting the server does not reactivate a previous hold.
2. To use a dedicated run command, an administrator can set `AW_LINE_RUN_COMMANDS` to `{"ln-demo":"dw-run"}`. Alternatively, set `AW_LINE_RUN_COMMANDS_FILE` to the absolute path of a UTF-8 JSON file with the same contents. Replace example IDs, restrict the file to administrators and replace it atomically. Reserve a unique 0–1 Modbus TCP holding register for the line and bind the enabled control node directly to the lead in manual mode. Keep addresses unique across aliases and gateways.
3. The lead can request `line_stop` with `request_device_stop: true` and a reason. Check the line, batch, node and 1 → 0 transition on the approval. Readback of 0 confirms the command only. Keep monitoring until independent feedback confirms standstill. Close the batch separately with the default `line_stop`. The REST stop endpoint and `aw_line_stop` also close the batch only. Reconcile the final sample count after ingestion drains. Retain local interlocks and emergency stops.
4. Set `AW_LINE_FIELD_PVS` to e.g. `{"ln-demo":["dn-speed","dn-film"]}` or specify its absolute JSON path via `AW_LINE_FIELD_PVS_FILE`. Use only one source per mapping. List dependent scalar readings and keep diagnostics separate. Configure `AW_LINE_HOST_BASE_URLS` per line for multiple lines. Monitor fresh state, tripCode and the unique comm_ok flag. Field loss invalidates dependent readings even when the PLC responds. An unmonitored line has unknown field status. For integer states, `normalValues: [3]` is an example only. Use the equipment contract for actual codes.
5. Compare equal windows before and after dispatch. Review coverage, absolute error and concurrent interventions. A favorable review does not deploy a recipe.

## P25 software twin example

The P25 experiment held the speed setpoint at 300 m/min and allowed width to vary. One five-minute window averaged 299.924 m/min, yet the mean absolute error was 0.406 m/min. A roll change also produced a brief tension surge.

| Check | Example |
| --- | --- |
| Minimum wait | 300 seconds from line start or the last physical dispatch |
| Stability | Over the last 120 seconds, speed range ≤ 0.4 m/min and absolute difference of the two half-window means ≤ 0.15 m/min |
| Operating limits | Thickness 24.8–25.2 μm, tension 115–125 N, yield ≥ 97%. Also monitor line state, trip and alarm signals |
| Coverage | Each signal covers ≥ 80% of one-second buckets. Leading gap ≤ 2 seconds, internal gaps and freshness delay ≤ 3 seconds |
| Review | Judge the previous executed trial and retrieve its history, including counterevidence. Cite it in the next hypothesis |

The observation window can overlap the minimum wait. If a roll change starts at second 290 and the line recovers at second 310, check again no earlier than second 430. A stable off-target signal can be a valid baseline. Once the target is met, hold and verify it in a separate window.

## Configuration

An operator sets `AW_LINE_SETTLING_FILE` to an absolute path to an operator-owned UTF-8 JSON file outside Agent-writable workspaces. Use atomic replacements. Alternatively set `AW_LINE_SETTLING_POLICIES` to inline JSON. Do not set both. Replace all IDs with actual identifiers from this line.

```json
{
  "ln-example": {
    "minIntervalSec": 300,
    "windowSec": 120,
    "signals": [
      { "nodeId": "dn-speed", "maxRange": 0.4, "maxDrift": 0.15 },
      { "nodeId": "dn-film", "min": 24.8, "max": 25.2 },
      { "nodeId": "dn-tension", "min": 115, "max": 125, "maxGapMs": 1500 },
      { "nodeId": "dn-yield", "min": 97 },
      { "nodeId": "dn-trip", "min": 0, "max": 0 }
    ]
  }
}
```

- Configure an integer wait of 30–86400 seconds and a window of 30–900 seconds. Specify 1–12 unique DAQ signals. At least one needs a range or drift limit. All numeric bounds are inclusive. Decode alarm words according to the device protocol. Use `allowedValues` for discrete values. For example, the P25 twin allows running words 64 and 80 but rejects roll-change words 72 and 88.
- Checks read raw samples for the active line, product, recipe and production run. Missing or invalid data, truncated reads and more than 120000 points block dispatch. This example uses 200–500 ms sampling. Samples with good quality and a warning state still have to meet all explicit limits.
- Confirm the result with `line_context`. Unlisted lines retain their existing cadence. The independent trial interval `AW_TRIAL_INTERVAL_MS` (default 300000 ms) and per-recipe `opIntervalMs` (default 60000 ms) still apply.
- Check before approval and again at execution. The timer is shared across sessions. Do not retry writes in a loop. Review the previous action after an interrupted, partial or unverified dispatch. Stop and trusted recovery are independent of stability.

## Scope

Retrieve history with `tuning_history_query`, register the objective before dispatch, and judge the trial with `dcw_judge`. The guard only decides whether to allow another trial. The test procedure separately checks whole-window mean absolute error and subsequent verification. Validate process lag and limits per product. Hardware protection and latched alarms remain necessary.

## Sample gaps and control receipts

Set `maxGapMs` to an integer from 500 to 3000 milliseconds per signal. The default maximum gap is 3000 ms. The first sample must arrive within 2000 ms of the window start or the configured limit, whichever is shorter. Configure the polling interval separately. Allow for measured jitter and specify at least one process condition.

For example, test a 1500 ms gap limit on a twin with a 200 ms tension signal. An excessive gap blocks a new trial even if both adjacent readings are good. Wait for a fresh, continuous window. Sample quality alone cannot prove coverage.

Wait for both approval and the execution result. If equipment changes during a write, independently verify the old device and reauthorize the current binding. Compare whole-window MAE with the late-window mean. Local improvement can coexist with a rollback. Keep that counterexample. Closing the batch stops acquisition for the line. Confirm equipment shutdown independently.

## Reserve enough time before a roll change

With a 6000 m roll, the previous 120 seconds could be stable at 5982 m, seconds before the next change. At an upper bound of 310 m/min, a 300-second observation plus 60 seconds of margin gives a length limit of 6000 − 310 × 360 / 60 = 4140 m. Add a length signal such as `{ "nodeId": "dn-roll-length", "min": 0, "max": 4140 }` to the example and recheck after approval. Wait for a fresh stable window after the change. These numbers apply only to this software twin. Adapt the calculation to the roll, speed, approval delay and process. For variable lengths, prefer an explicit remaining-time signal from the PLC.

## Industrial handover

Submit a goal in a session bound to an active line, product and recipe. This example shows the `modeConfig` fields. The optional archive holds up to 50 external trials for a single parameter in common units, with unique source IDs and keep, rollback or uncertain decisions. It grants no access and does not replace the line ledger.

```json
{
  "industrialHandover": {
    "nodeId": "dn-speed",
    "target": 300,
    "tolerance": 0.3,
    "archive": [{ "id": "prior-1", "value": 4181, "verdict": "rollback" }]
  }
}
```

Use separate tasks for observation and target acceptance. Avoid numeric ± tolerance syntax in the handover body. Completion means a report was delivered. Readings must follow the active batch and recorded write, be at most three seconds old, and lie strictly inside both limits to count as in-band. Settling, instantaneous conformance, sustained performance and approval are distinct. Disabled policy cannot attest stability. Recheck line, environment, product, recipe revision, action and objective before reuse. A filtered history is insufficient to authorize adjustment.
