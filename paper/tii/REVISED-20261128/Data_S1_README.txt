Supplementary Data S1. Recorded events of the live runtime walk-through (Section 6.4)

One row per event, in chronological order; times are UTC on 2026-11-24.
request_bar, setpoint_before_bar, readback_bar: holding-pressure setpoint in bar.
part_weight_g: mean of the four most recent 15-s buckets of the part-weight channel,
                sampled 25 s after the event (a later process observation, not a command receipt).
previous_trial_age_s: age of the previous recipe trial on the line at the time of the
                decision (the trial cadence is 300 s); given for the two cadence refusals.
approval_id:     platform identifier of the operator approval.
batch_id:        platform identifier of the dispatch batch.

event_type
  refused_before_approval                 preflight refused the request; no approval card was created
  approved_then_rejected_by_write_handler operator approved; the write handler rejected the step
  approved_then_refused_before_dispatch   operator approved; dispatch refused by the trial cadence
  dispatched_readback_verified            operator approved; dispatched; readback verified

The walk-through used a later build of the runtime than the November experiments and a
warm-started simulated plant. It documents implemented behavior and adds no
process-effect sample. The underlying platform records (approval history,
per-parameter results, write history, and sampled series) are retained by the authors.
