Supplementary Data S1. Live runtime walk-through with a PLC simulator (Section 6.4)

Data_S1_walkthrough_records.csv
  One row per event on 2026-11-24. The whole-second UTC value is a
  record anchor: invocation start (1), batch start (2), approval decision (3),
  or scripted attempt start (4-9). It is not a common dispatch timestamp.
  request_bar and setpoint_before_bar are the requested and recorded prior
  holding-pressure setpoints in bar. batch_readback_bar is from the accepted
  batch's verification record and is separate from any later acquisition poll.
  A blank means no write was dispatched and a batch readback is not applicable
  (N/A in Table 10). Event 2 has a batch ID but its only parameter was rejected.
  part_weight_g is the unweighted mean of four retained 15-s bucket means,
  rounded to 0.01 g. Events 1-3 lack separate retained mass windows and have
  blank values (NR in Table 10). Event 4's mean describes an observation around
  a refusal; it is not a response to a write.
  previous_trial_age_s reports the cadence-check age for the two refusals
  (minimum interval 300 s), not time since a successful write. Event 3's age
  is reconstructed from its approval-decision time and event 2's batch start.
  Event 4's age is from the tool response and agrees with the interval from
  event 2, not event 3.
  approval_id and batch_id identify platform approval and dispatch records
  where applicable.

  event_type
    refused_before_approval: refused before an approval card was created
    approved_then_rejected_by_write_handler: operator approved; handler rejected
    approved_then_refused_before_dispatch: operator approved; cadence stopped dispatch
    dispatched_readback_verified: operator approved; dispatch and matching batch readback

Data_S1_part_mass_windows.csv
  Four 15-s buckets per available event (events 4-9), oldest first.
  The walk-through queried the most recent buckets after its 25-s wait.
  The retained window can include pre-event samples. bucket_start_utc is its recorded
  acquisition timestamp. mean_g, min_g, max_g, and sample_count are the
  recorded summaries of the part-mass channel. Recalculate part_weight_g
  as the arithmetic mean of mean_g for each event, without sample-count weighting.

The proposal rationale stated a part-mass target of 32.00-32.30 g. The
configured part-mass output window was 32.15-32.85 g. All six means reported
in Table 10 fall below both ranges.

The production console recorded the operator decisions. The process and setpoint
values came from a warm-started PLC simulator. This walk-through documents the
runtime behavior during those events. The authors retain the approval, batch,
and acquisition records used to prepare these files.
