"""Build Supplementary Data S2 from the extracted BOPET regulation-run records.

Run: python -I tools/make_supplement_s2.py

The sampled series and profile table are copied byte for byte. The write
table joins the experimental runner's events to the two reconciled ledgers.
"""
import csv
import json
import shutil
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
UPLOAD = ROOT / "upload"

SIGNALS = {
    "plant-hmi": (
        "Line speed (m/min)",
        "LCS08.LCS_SP_LineSpeed",
        "hmi",
        "local HMI write (plant side)",
    ),
    "agentworkshop-recipe": (
        "Melt-pump speed (rpm)",
        "PLC02.EXT_SP_PumpSpeed",
        "modbus-tcp",
        "recipe_propose -> approval card -> batch dispatch",
    ),
    "agentworkshop-operator": (
        "ADC control band (um)",
        "QCS07.QCS_SP_ControlBand",
        "mqtt",
        "operator governed write (platform console API)",
    ),
}


def read_csv(name):
    with (DATA / name).open(encoding="utf-8", newline="") as source:
        return list(csv.DictReader(source))


def build_write_table(writes, reconciliation):
    changes = {}
    for row in reconciliation:
        tag = f"{row['node']}.{row['tag']}"
        change = (tag, Decimal(row["prev"]), Decimal(row["new"]))
        if change in changes:
            raise ValueError(f"Duplicate reconciled write for {change}")
        changes[change] = row

    table = []
    for index, write in enumerate(writes, start=1):
        signal, tag, protocol, route = SIGNALS[write["side"]]
        change = (tag, Decimal(write["from"]), Decimal(write["to"]))
        journal = changes.pop(change)
        table.append(
            {
                "wall_s": write["t_wall_s"],
                "iso": write["iso"],
                "event_id": f"W{index}",
                "signal": signal,
                "node_tag": tag,
                "protocol": protocol,
                "route": route,
                "old_value": write["from"],
                "new_value": write["to"],
                "platform_ack": write["ack"],
                "platform_readback": write["readback"],
                "approval_card": write["card_id"],
                "platform_ledger_anchor": journal["anchor"],
                "platform_ledger_source": journal["ledger_source"],
                "plant_journal_source": journal["source"],
                "plant_result": journal["result"],
                "lag_ms_plant_minus_platform": journal["lag_ms"],
                "twin_journal_wall_s": journal["plant_t_s"],
                "platform_ledger_wall_s": journal["ledger_t_s"],
            }
        )
    if changes:
        raise ValueError(f"Reconciled write missing from runner events: {next(iter(changes))}")
    return table


def write_readme(summary, sample_count, write_count, profile_count):
    start = datetime.fromisoformat(summary["started_at"].replace("Z", "+00:00"))
    local_start = start.astimezone(timezone(timedelta(hours=8)))
    windows = "\n".join(
        f"  {phase:10s} {lower:7.3f} to {upper:7.3f} s   "
        f"n = {summary['stats'][phase]['thickness_um']['n']}"
        for phase, (lower, upper) in summary["windows_s"].items()
    )

    readme = f"""Supplementary Data S2. BOPET film-line twin regulation run

Run {summary['run']} (start {start:%Y-%m-%d %H:%M:%S} UTC, {local_start:%H:%M:%S} local time, UTC+8).
The twin's nominal time scale was {summary['time_scale']}. The platform used version 0.22.1 with write
guards active. The pump proposal and approval decision came from scripts. The approval used the
platform's decision path through a proxy. The four files in S2 are the sampled series, the
reconciled write table, the cross-web profiles, and this dictionary.

All elapsed wall-clock times use the first retained sample as t = 0. The inclusive windows below
select twin samples for reported means. Sample counts describe serial observations within the
same run. The gauge means in Figure 1 use the disturbed and recovered windows of the twin's
thickness_pv signal. At each logger tick, the runner also fetched the latest platform value.
Both series originate from the same simulated gauge.

{windows}

Data_S2_regulation_run_samples.csv   {sample_count} rows, one per retained sample (nominal cadence 0.5 s)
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

Data_S2_write_ledgers.csv   {write_count} rows, one per write event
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

Data_S2_cross_web_profiles.csv   {profile_count} rows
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
own journal records accepted writes separately from the platform's command evidence. The
underlying approval, batch and capture records are retained separately by the authors.
"""
    (UPLOAD / "Data_S2_README.txt").write_text(readme, encoding="utf-8", newline="\n")


def main():
    summary = json.loads((DATA / "summary.json").read_text(encoding="utf-8"))
    samples = read_csv("experiment.csv")
    profiles = read_csv("profiles.csv")
    writes = build_write_table(read_csv("writes.csv"), read_csv("reconciliation.csv"))

    shutil.copyfile(DATA / "experiment.csv", UPLOAD / "Data_S2_regulation_run_samples.csv")
    shutil.copyfile(DATA / "profiles.csv", UPLOAD / "Data_S2_cross_web_profiles.csv")
    with (UPLOAD / "Data_S2_write_ledgers.csv").open("w", newline="", encoding="utf-8") as output:
        writer = csv.DictWriter(output, fieldnames=list(writes[0]), lineterminator="\n")
        writer.writeheader()
        writer.writerows(writes)
    write_readme(summary, len(samples), len(writes), len(profiles))
    print(json.dumps({"run": summary["run"], "samples": len(samples), "writes": len(writes), "profiles": len(profiles)}))


if __name__ == "__main__":
    main()
