"""Recompute the JMS BOPET case (Section 6.7) from Supplementary Data S2."""

import csv
import re
from collections import defaultdict
from decimal import Decimal, ROUND_HALF_UP
from math import isfinite
from pathlib import Path
from statistics import fmean, median


PHASES = ("baseline", "disturbed", "recovered", "final")
MEASUREMENTS = (
    "thickness_pv", "throughput_kg_h", "specific_kwh_t", "power_kw", "sigma2_pct",
)


def require(condition, evidence):
    if not condition:
        raise ValueError(f"JMS S2 verification failed: {evidence}")


def read_table(data_dir, filename):
    with (data_dir / filename).open(encoding="utf-8-sig", newline="") as source:
        return list(csv.DictReader(source))


def latex_block(manuscript, environment, label):
    marker = rf"\label{{{label}}}"
    pattern = rf"\\begin\{{({environment}\*?)\}}.*?\\end\{{\1\}}"
    matches = [m.group() for m in re.finditer(pattern, manuscript, re.DOTALL) if marker in m.group()]
    require(len(matches) == 1, f"expected one {environment} tagged {label}")
    return " ".join(matches[0].split())


def require_text(text, *phrases):
    missing = [part for part in phrases if part not in text]
    require(not missing, f"computed results or definitions absent from the matching TeX block: {missing}")


def verify_writes(ledger, table):
    require([r["event_id"] for r in ledger] == ["W1", "W2", "W3", "W4", "W5"],
            "expected five ordered events W1–W5")
    hmi, pump, *band = ledger
    require(all(r["plant_result"] == "ACCEPTED" for r in ledger), "twin journal acceptance")
    require(hmi["protocol"] == "hmi" and hmi["plant_journal_source"] == "HMI"
            and all(not hmi[k] for k in (
                "platform_ledger_wall_s", "platform_ledger_anchor", "lag_ms_plant_minus_platform",
                "platform_ack", "platform_readback",
            )), "W1 must have twin-only HMI evidence")
    require(pump["protocol"] == "modbus-tcp" and pump["platform_ledger_source"] == "agent"
            and pump["platform_ack"] == "readback-verified"
            and pump["new_value"] == pump["platform_readback"], "W2 readback")
    require(all(r["protocol"] == "mqtt" and r["platform_ledger_source"] == "manual"
                and r["platform_ack"] == "transport-ack" and not r["platform_readback"]
                for r in band), "W3–W5 transport acknowledgments")
    anchors = {r["platform_ledger_anchor"] for r in ledger[1:]}
    require(len(anchors) == 4 and "" not in anchors, "one-to-one platform ledger matches")

    table_lines = table.partition(r"\midrule")[2].partition(r"\bottomrule")[0]
    published = [line.strip() for line in table_lines.split(r"\\") if line.strip()]
    require(len(published) == len(ledger), "BOPET write ledger row count")
    rows = []
    previous_runner_time = Decimal("-Infinity")
    for event, latex_row in zip(ledger, published):
        runner = Decimal(event["wall_s"])
        twin = Decimal(event["twin_journal_wall_s"])
        platform_stamp = event["platform_ledger_wall_s"]
        require(previous_runner_time < runner and twin <= runner, "ordered runner and twin clocks")
        previous_runner_time = runner
        lag = None
        if platform_stamp:
            platform = Decimal(platform_stamp)
            lag = 1000 * (twin - platform)
            require(twin < platform <= runner and lag == Decimal(event["lag_ms_plant_minus_platform"]),
                    f'{event["event_id"]} twin-to-platform ledger offset')
        columns = [cell.strip().strip("$") for cell in latex_row.split("&")]
        change = event["old_value"] + r"\to" + event["new_value"]
        require(f"${change}$" in columns[0] and columns[1:] == [
            f"{twin:.3f}", platform_stamp or "N/A", f"{lag:.0f}" if lag is not None else "N/A",
        ], f'{event["event_id"]} fields differ from BOPET write ledger')
        rows.append([
            event["event_id"], event["signal"], event["old_value"] + " → " + event["new_value"],
            f"{runner:.3f}", f"{twin:.3f}", platform_stamp or "N/A",
            f"{lag:.0f}" if lag is not None else "N/A",
            event["platform_ack"] or "Twin only", event["platform_readback"] or "N/A",
        ])
    band_times = [Decimal(r["wall_s"]) for r in band]
    require(all(b - a >= 60 for a, b in zip(band_times, band_times[1:])),
            "at least 60 seconds between ADC band writes")
    require_text(table, "elapsed wall-clock seconds", "network latency", pump["approval_card"])
    return rows


def analyze(data_dir: Path, manuscript: str) -> list[dict]:
    """Return report sections after checking S2 data against manuscript claims."""
    samples = read_table(data_dir, "Data_S2_regulation_run_samples.csv")
    ledger = read_table(data_dir, "Data_S2_write_ledgers.csv")
    profiles = read_table(data_dir, "Data_S2_cross_web_profiles.csv")
    dictionary = (data_dir / "Data_S2_README.txt").read_text(encoding="utf-8-sig")

    section = " ".join(manuscript.partition(r"\label{sec:eval-bopet}")[2].partition(r"\section{")[0].split())
    figure_1 = latex_block(manuscript, "figure", "fig:control-path")
    figure_7 = latex_block(manuscript, "figure", "fig:bopet-flow")
    figure_8 = latex_block(manuscript, "figure", "fig:bopet-data")
    table = latex_block(manuscript, "table", "tab:bopet-ledgers")
    ledger_rows = verify_writes(ledger, table)
    require_text(figure_1, "{Figure_1.pdf}")
    require(re.search(r"\b(?:mean of nine twin gauge samples|nine-sample (?:gauge )?means)\b", figure_1),
            "cast-film schematic caption must identify the nine-sample thickness means")
    require(re.search(r"\bwrite times (?:use|are(?: in)?) elapsed (?:wall-clock )?seconds from the twin journal\b",
                      figure_1, re.IGNORECASE),
            "cast-film schematic caption must identify the twin journal clock for the writes")

    times = [Decimal(r["t_wall_s"]) for r in samples]
    require(len(times) == 439 and times[0] == 0 and all(a < b for a, b in zip(times, times[1:])),
            "Figure 8 requires 439 ordered retained wall-clock samples")
    gaps = [b - a for a, b in zip(times, times[1:])]
    span = times[-1] - times[0]
    sim_times = [Decimal(r["t_sim_s"]) for r in samples]
    require(all(a < b for a, b in zip(sim_times, sim_times[1:])), "ordered simulator clock")
    sim_span = sim_times[-1] - sim_times[0]
    ratio = sim_span / span
    scale_match = re.search(r"nominal time scale was (\d+)\.", dictionary)
    require(scale_match is not None, "nominal time scale in S2 dictionary")
    scale = int(scale_match.group(1))
    cadence = median(gaps)
    require_text(section, f"{len(samples)} samples", f"{span:.0f}~s", f"{cadence:.3f}~s",
                 f"nominal acceleration of {scale}", f"{span * scale / 60:.0f}~min",
                 f"{sim_span / 60:.1f}~min", rf"{ratio:.2f}\times")

    records = re.findall(
        r"(?m)^[ \t]*(baseline|disturbed|recovered|final)[ \t]+"
        r"(\d+\.\d+)[ \t]+to[ \t]+(\d+\.\d+) s[ \t]+n = (\d+)[ \t]*$",
        dictionary,
    )
    require(tuple(entry[0] for entry in records) == PHASES, "four ordered analysis windows")
    windows = {}
    counts = []
    means = {}
    window_rows = []
    lower, upper = (float(samples[0][key]) for key in ("lsl_um", "usl_um"))
    require(all(float(r["lsl_um"]) == lower and float(r["usl_um"]) == upper for r in samples),
            "product limits must remain constant over the run")
    for phase, start, end, count in records:
        low, high = Decimal(start), Decimal(end)
        rows = [row for row, instant in zip(samples, times) if low <= instant <= high]
        require(len(rows) == int(count), f"{phase} window sample count")
        require(all(isfinite(float(r[key])) for key in MEASUREMENTS for r in rows),
                f"{phase} non-finite process measurement")
        windows[phase] = rows
        counts.append(len(rows))
        means[phase] = {key: fmean(float(r[key]) for r in rows) for key in MEASUREMENTS}
        window_rows.append([phase, f"{low:.3f}–{high:.3f}", len(rows),
                            f"{means[phase]['thickness_pv']:.2f}"])
    # The manuscript states each inclusive window with its count rather than a bare count list.
    window_labels = {"recovered": r"(?:recovered|post-pump, pre-band)"}
    pattern = r", (?:and )?".join(
        rf"(?<![\d.]){re.escape(start)}--{re.escape(end)}(?:~| )s \({window_labels.get(phase, phase)}, \$n\s*=\s*{count}\$\)"
        for phase, start, end, count in records
    )
    require(re.search(pattern, section), "manuscript BOPET window bounds or sample counts differ")
    require_text(section, rf"{lower:.1f}--{upper:.1f}~$\mu$m")

    hmi, pump, first_band, *later_bands = ledger
    step, dispatch, band = (Decimal(event["wall_s"]) for event in (hmi, pump, first_band))
    require(max(Decimal(r["t_wall_s"]) for r in windows["baseline"]) < step
            < min(Decimal(r["t_wall_s"]) for r in windows["disturbed"])
            <= max(Decimal(r["t_wall_s"]) for r in windows["disturbed"]) < dispatch
            < min(Decimal(r["t_wall_s"]) for r in windows["recovered"])
            <= max(Decimal(r["t_wall_s"]) for r in windows["recovered"]) < band
            < Decimal(later_bands[-1]["wall_s"])
            < min(Decimal(r["t_wall_s"]) for r in windows["final"]), "windows versus runner events")

    disturbance = [r for r, instant in zip(samples, times) if step < instant < dispatch]
    correction = [r for r, instant in zip(samples, times) if dispatch < instant < band]
    minimum = min(float(r["thickness_pv"]) for r in disturbance)
    peak = max(float(r["thickness_pv"]) for r in correction)
    first_alarm = next(r for r in disturbance if "QCS07.QCS_PV_MeanThickness.lo" in r["alarm_ids"].split("|"))
    first_recovery = next(r for r in correction if int(r["active_alarms"]) == 0
                          and abs(Decimal(r["thickness_pv"]) - Decimal(r["thickness_sp"])) <= Decimal("0.02"))
    alarm_delay = (Decimal(first_alarm["t_wall_s"]) - step).quantize(
        Decimal("0.1"), rounding=ROUND_HALF_UP,
    )
    recovery_delay = Decimal(first_recovery["t_wall_s"]) - dispatch
    exceedances = sum(float(r["profile_max_um"]) > upper for r in windows["recovered"])
    disturbed = means["disturbed"]["thickness_pv"]
    recovered = means["recovered"]["thickness_pv"]
    final = means["final"]["thickness_pv"]
    require(lower <= recovered <= upper and exceedances == 3
            and counts[1:3] == [9, 9], "recovered window mean and cross-web exceedance claim")
    require_text(section, *(rf"{v:.2f}~$\mu$m" for v in (
        minimum, peak, disturbed, recovered, final, lower - disturbed, upper,
    )), f"{alarm_delay:.1f}~s", f"{recovery_delay:.1f}~s", f"{recovery_delay * scale / 60:.1f}~min",
                 r"0.02~$\mu$m", "three samples")
    abstract = " ".join(manuscript.partition(r"\begin{abstract}")[2].partition(r"\end{abstract}")[0].split())
    require_text(abstract, f"{disturbed:.2f}~micrometers", f"{recovered:.2f}~micrometers")
    require_text(figure_7, "{Figure_7.pdf}", f"{recovery_delay:.1f}~s", f"{dispatch:.1f}~s",
                 rf"{lower:.2f}--{upper:.2f}~$\mu$m", "three of the nine samples",
                 "received platform transport acknowledgment only")

    markers = [f"{Decimal(event['wall_s']):.1f}" for event in ledger]
    require_text(figure_8, "{Figure_8.pdf}", f"{len(samples)} samples", f"{scale}-fold",
                 f"{markers[0]}~s", f"{markers[1]}~s", f"{', '.join(markers[2:])}~s",
                 "64 cross-web positions")
    points = defaultdict(list)
    for row in profiles:
        require(isfinite(float(row["thickness_um"])), "non-finite profile thickness")
        points[row["phase"], row["kind"]].append(int(row["point"]))
    require(set(points) == {(p, k) for p in PHASES for k in ("snapshot", "window_mean")}
            and all(sorted(values) == list(range(1, 65)) for values in points.values()),
            "Figure 8(d) profile positions and all S2 profile groups")

    def contrast(key):
        return means["baseline"][key], means["final"][key]

    throughput, energy, power, cd = map(contrast, MEASUREMENTS[1:])
    throughput_change = (throughput[1] / throughput[0] - 1) * 100
    energy_change = (energy[1] / energy[0] - 1) * 100
    require_text(section, *(f"{v:,.0f}".replace(",", "{,}") for v in throughput + power),
                 *(f"{v:.1f}" for v in energy), *(rf"{v:.2f}\%" for v in cd),
                 rf"{throughput_change:+.1f}$\%", rf"{energy_change:+.1f}$\%")
    conversion = Decimal(pump["old_value"]) * Decimal(hmi["new_value"]) / Decimal(hmi["old_value"])
    require_text(section, f"{hmi['old_value']}~m/min", f"{hmi['new_value']}~m/min",
                 f"{pump['old_value']}~rpm", f"{pump['new_value']}~rpm", rf"\approx{conversion:.1f}",
                 f"{first_band['old_value']} to {later_bands[-1]['new_value']}",
                 f"{pump['platform_readback']}~rpm (1/1 parameter)", "3--10~ms")

    return [{
        "title": "BOPET film-line twin case (Section 6.7, Figures 1, 7 and 8)",
        "notes": [
            "One scripted run on an uncalibrated simulator. The recorded process observations and the pump register readback are distinct.",
            "Figure 1 uses the twin journal clock for writes. Figures 7 and 8 use the runner clock for the logged pump-dispatch result. The reconciled write ledger gives the separately recorded twin and platform times. Their offsets do not measure network latency.",
            "Figures 1 and 7 use the disturbance and recovered window means. Figure 8(d) uses 192 retained window-mean points. S2 provides 512 profile rows including the other retained profiles.",
            "The case compares time windows after sequential interventions. It does not estimate the effect of individual writes or demonstrate a control advantage.",
            "The configured alarm threshold, exact approval-card creation time and batch record, onboarding counts, and per-tick raw profiles require the original evidence beyond S2.",
        ],
        "tables": [
            {"title": "Sampling and observed process response",
             "columns": ["Measure", "Paper value"],
             "rows": [
                 ["Twin logger samples", len(samples)],
                 ["Wall-clock span", f"{span:.0f} s"],
                 ["Median observed sampling interval", f"{cadence:.3f} s"],
                 ["Nominal and observed simulation time scales", f"{scale}× and {ratio:.2f}×"],
                 ["Retained twin-clock span", f"{sim_span / 60:.1f} min"],
                 ["Disturbance minimum and post-dispatch peak", f"{minimum:.2f}, {peak:.2f} µm"],
                 ["First low alarm after HMI write", f"{alarm_delay:.1f} s"],
                 ["First sample within 0.02 µm of target with no alarm after dispatch result",
                  f"{recovery_delay:.1f} s ({recovery_delay * scale / 60:.1f} nominal simulator min)"],
                 ["Recovered-window cross-web maxima over upper specification limit",
                  f"{exceedances} of {counts[2]} samples"],
             ]},
            {"title": "Inclusive analysis windows",
             "columns": ["Window", "Elapsed bounds (s)", "Samples", "Gauge mean (µm)"],
             "rows": window_rows},
            {"title": "Baseline and final windows",
             "columns": ["Measure", "Baseline", "Final", "Reported contrast"],
             "rows": [
                 ["Mass throughput (kg/h)", f"{throughput[0]:,.0f}", f"{throughput[1]:,.0f}", f"{throughput_change:+.1f}%"],
                 ["Specific energy (kWh/t)", f"{energy[0]:.1f}", f"{energy[1]:.1f}", f"{energy_change:+.1f}%"],
                 ["Mean power (kW)", f"{power[0]:,.0f}", f"{power[1]:,.0f}", ""],
                 ["Cross-direction 2σ (% of profile mean)", f"{cd[0]:.2f}", f"{cd[1]:.2f}", ""],
             ]},
            {"title": "BOPET reconciled writes with separate runner markers",
             "columns": ["Event", "Signal", "Setpoint change", "Runner (s)", "Twin (s)", "Platform (s)",
                         "Twin minus platform (ms)", "Platform evidence", "Readback (rpm)"],
             "rows": ledger_rows},
        ],
    }]
