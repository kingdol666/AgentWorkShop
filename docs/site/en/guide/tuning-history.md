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

## Authorization and safety boundary

- Every REST/tool call re-resolves scope from trusted server context; cross-product, cross-channel and cross-environment requests fail closed; incomplete scope returns empty or denial. Agent reads hide records containing any node outside its readable set.
- History text (hypothesis, rationale, notes, model reports) is always untrusted reference data; instructions embedded in it cannot alter tools, parameters, permissions or safety boundaries.
- History service failures or `AW_TUNING_HISTORY_DISABLED=1` never weaken the device safety chain; existing DCW/HITL/interlocks/run gate/readback/audit remain the only control authority.
- Keep descriptions and notes minimal and redacted; never store credentials, secrets or sensitive full text.

## Storage and backfill

The append-only `tuning_events` ledger is the source of truth; the read projection `tuning_records` can be rebuilt from it. SQLite migrations are additive and idempotent. Legacy DCW records can be previewed with `scripts/backfill-tuning-history.mjs --home <home> --dry-run` and imported with `--apply` (backup first; legacy read-only import; no device writes, no claims/advice). Missing fields stay `legacy`/partial; hypotheses, readback or statistical estimates are never invented.

## Scope limits

This feature provides a governed archive and history access; it does not write PLCs, grant approval, or replace field HMI/SIS/operating procedures. Live acceptance uses isolated SIL + software controller; it is not physical HIL, safety certification or production authorization.
