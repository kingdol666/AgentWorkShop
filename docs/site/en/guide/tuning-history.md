# Tuning history (RSI closed-loop archive)

Tuning history links each parameter-tuning action into a verifiable record: **who acted under which condition, with which history and hypothesis, what was requested, whether the device independently read back the value, what process/statistical effect was observed, and how it was disposed of and why**. History is low-trust reference data — never an instruction, authorization, limit or approval — and never replaces current measurements or existing governance gates.

## What is recorded

- **Scope and condition**: line, product, environment (`sil` / `production` / `unknown`), recipe, baseline version, baseline parameter snapshot and monitoring windows. Versions/baselines are frozen at action time and are never rewound to the latest recipe.
- **Kinds**: `trial` (candidate dispatch without a recipe version), `apply` (batch dispatch), `update` (definition version bump without device write), `rollback` (definition-only or unified rollback), `direct` (governed single-point adjustment).
- **Separated facts**: `changes` (planned deltas), `dispatch` (per-node ACK, independent readback and status), `judgments` (keep / rollback / uncertain disposition), `assessments` (effect / CI / MDE / statistical verdict), `lessons` (append-only operator notes) and `refs` (run / opt / intervention / claim / report).
- **Disposition is not effect**: `keep` is a coarse disposition, not proof of improvement; `no_resolvable_effect` does not mean zero change or equivalence; missing assessment stays `unassessed`. Partial/unknown readback is never displayed as fully verified.

## Two access paths

1. **Read-only Agent query**: `tuning_history_query` searches only the current condition inside the trusted scope by default; pass `include_other_conditions=true` to include other conditions, clearly labeled as not directly transferable. It returns a `lookupId` receipt and matching `th-*` records. `recipe_trial` / `recipe_apply` / `recipe_update` / `recipe_rollback` / `recipe_propose` may pass `history_lookup_id` + `history_record_ids` to cite valid history. A receipt is valid for 30 minutes within the same agent/channel/session/task/node/condition scope; expired, cross-scope or fabricated references are not marked as reused and never change existing control/approval gates.
2. **Human view and notes**: the line detail page's Tuning History panel groups records by condition and shows dispatch/readback, judgments, statistical effect and linked evidence. Users with line `operate` permission can append notes (append-only, idempotent via `clientRequestId`, audited). Agent tokens cannot call the human note endpoint.

## Review a tuning trial on a simulated line

Use an isolated OpenPLC software simulation. Verify the local simulator endpoint, the Channel's line binding and the session's product binding. The agent needs the relevant tools and permissions.

1. **Check the current condition.** Use `line_context` to verify the active run, product, recipe revision and target node. Record the baseline metric, time window, unit and latest timestamp with `daq_query`. Stop if samples are stale or the run differs.
2. **Look up history within the task.** Use `tuning_history_query` for the same condition. Keep this query's `lookupId` and the returned `th-*` records. Ask `param_experience_query` for prior claims and use `operation_provenance` to trace the intervention and DAQ evidence. If there are no matches, record a first trial and omit historical references.
3. **Verify dispatch.** State the target, expected direction, minimum meaningful change and stop conditions. Submit a governed `recipe_trial` and obtain any approvals required by the active policy. Compare the request, write journal, independent readback and timestamps. Stop and record the reason for a rejection, missing readback or mismatch.
4. **Assess the effect.** Once the process stabilizes, verify the observation window with `daq_query` and locate the associated intervention. For an optimization record linked to an intervention, pass its `opt-*` ID as `record_id` and the measured DAQ point as `target_node_id` to `dcw_judge` after the `window_seconds` interval has elapsed. If the target is missing or analysis is incomplete, the decision alone provides no estimate of the effect. Record the keep or rollback decision separately from the effect estimate and confidence interval. Flag underpowered, confounded or unassessed results. If the baseline must be restored, follow the approval process and verify the restored value independently.
5. **Check reuse in another task.** Query again and compare the run, node, recipe version, readback and effect. Pass only relevant records returned in the new query as `history_record_ids` and its receipt as `history_lookup_id`. Repeat the lookup after restart and verify the references under Tuning history on the line detail page. Current authorization still applies.

## Authorization and safety boundary

- Every REST/tool call re-resolves scope from trusted server context; cross-product, cross-channel and cross-environment requests fail closed; incomplete scope returns empty or denial. Agent reads hide records containing any node outside its readable set.
- History text (hypothesis, rationale, notes, model reports) is always untrusted reference data; instructions embedded in it cannot alter tools, parameters, permissions or safety boundaries.
- History service failures or `AW_TUNING_HISTORY_DISABLED=1` never weaken the device safety chain; existing DCW/HITL/interlocks/run gate/readback/audit remain the only control authority.
- Keep descriptions and notes minimal and redacted; never store credentials, secrets or sensitive full text.

## Storage and backfill

The append-only `tuning_events` ledger is the source of truth; the read projection `tuning_records` can be rebuilt from it. SQLite migrations are additive and idempotent. Legacy DCW records can be previewed with `scripts/backfill-tuning-history.mjs --home <home> --dry-run` and imported with `--apply` (backup first; legacy read-only import; no device writes, no claims/advice). Missing fields stay `legacy`/partial; hypotheses, readback or statistical estimates are never invented.

## Scope limits

This feature provides a governed archive and history access; it does not write PLCs, grant approval, or replace field HMI/SIS/operating procedures. Live acceptance uses isolated SIL + software controller; it is not physical HIL, safety certification or production authorization.
