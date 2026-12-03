"""Recalculate the JMS simulator probes, contrasts, fixtures, and walk-through.

Adapted from the paper's check_supplements.py. This module works from the
archived observations and runs without an AgentWorkShop installation.
"""

import csv
import json
import re
from collections import Counter, defaultdict
from contextlib import nullcontext
from datetime import datetime
from decimal import Decimal
from hashlib import sha256
from io import StringIO
from math import ceil
from pathlib import Path
from statistics import fmean, median
from zipfile import ZipFile


SCENES = {
    "injection": ("Injection", 180, 32.5, 0.35, "g × s"),
    "wwtp": ("Wastewater", 240, 3.4, 0.6, "(mg/L) × s"),
    "anneal": ("Annealing", 240, 95, 6, "HV × s"),
    "biax": ("Biaxial line", None, None, None, None),
}
PROTOCOLS = {
    "modbus-tcp": "TCP", "modbus-rtu": "RTU", "opcua": "OPC UA",
    "mqtt": "MQTT", "http": "HTTP",
}

S3_SOURCE = Path("paper/tii/TII-SUBMISSION-FINAL-20261123/supplementary/Supporting-Evidence-S7.zip")
# Pinned against the original later-batch C1 mission.json files, not the S3 extract.
# Each entry gives the block, source-member SHA-256, baseline, and ordered
# (signal, starting value, requested value, reported part mass) steps.
INJECTION_MISSIONS = {
    "44": ("4", "83c5b0588f100b439af6c9baabafa526e2570de353e43fffc64d39a416ad402d", "31.242", (
        ("hold-pressure-sp", "45", "58.31", "31.916666666666668"),
        ("hold-time-sp", "6", "10.67", "32.163333333333334"),
    )),
    "45": ("7", "286abb461bea1c6e7d894aa2119ea2ec1d677ee9a9b212caf33116dd618ca59d", "31.2225", (
        ("hold-pressure-sp", "45", "58.51", "31.94333333333333"),
        ("hold-time-sp", "6", "10.45", "32.19"),
    )),
    "46": ("10", "240cd45af1cc589004ddf670aa1a8edd194c9a1e71b7683bf459ce9fc3423915", "31.274", (
        ("hold-pressure-sp", "45", "57.97", "31.893333333333334"),
        ("hold-time-sp", "6", "10.85", "32.13333333333333"),
        ("hold-pressure-sp", "58", "61.88", "32.38333333333333"),
    )),
}


def csv_rows(content):
    return list(csv.DictReader(StringIO(content.decode("utf-8-sig"))))


def check(actual, expected, label):
    if actual != expected:
        raise ValueError(f"{label}: expected {expected!r}, got {actual!r}")


def tex_table(manuscript, label):
    match = re.search(r"\\label\{" + re.escape(label) + r"\}(.*?)\\end\{table\*?\}", manuscript, re.S)
    if match is None:
        raise ValueError(f"Missing manuscript table {label}")
    return match.group(1)


def tex_row(table, first_cell):
    pattern = r"^" + re.escape(str(first_cell)) + r" & (.+?) \\\\\s*$"
    match = re.search(pattern, table, re.M)
    if match is None:
        raise ValueError(f"{first_cell}: manuscript table row not found")
    return match.group(1).split(" & ")


def contains(text, fragment, label):
    if " ".join(fragment.split()) not in " ".join(text.split()):
        raise ValueError(f"{label}: manuscript lacks {fragment!r}")


def verify_mass_series(text, values, topic):
    first, second, third = map(re.escape, values)
    pattern = rf"(?<![\d.]){first},\s+{second},?\s+and\s+{third}(?:~|\s+)g\b"
    if not re.search(pattern, text):
        raise ValueError(f"{topic}: manuscript lacks the ordered mass series {', '.join(values)} g")


def section(title, notes, *tables):
    return {"title": title, "notes": notes, "tables": list(tables)}


def table(title, columns, rows):
    return {"title": title, "columns": columns, "rows": rows}


def walkthrough(data_dir, manuscript):
    events = csv_rows((data_dir / "Data_S1_walkthrough_records.csv").read_bytes())
    buckets = defaultdict(list)
    for row in csv_rows((data_dir / "Data_S1_part_mass_windows.csv").read_bytes()):
        buckets[int(row["event"])].append(row)
    check(sorted(buckets), list(range(4, 10)), "S1 mass windows")
    check([int(evt["event"]) for evt in events], list(range(1, 10)), "S1 event IDs")
    check(Counter(row["event_type"] for row in events), {
        "refused_before_approval": 1,
        "approved_then_rejected_by_write_handler": 1,
        "approved_then_refused_before_dispatch": 2,
        "dispatched_readback_verified": 5,
    }, "S1 outcomes")
    tex = tex_table(manuscript, "tab:live")
    result = []
    for event in events:
        number = int(event["event"])
        start, request = Decimal(event["setpoint_before_bar"]), Decimal(event["request_bar"])
        previous_age = event["previous_trial_age_s"]
        if previous_age:
            delta = datetime.fromisoformat(event["time_utc"]) - datetime.fromisoformat(events[1]["time_utc"])
            check(int(delta.total_seconds()), int(previous_age), f"S1 event {number} cadence")
        observations = sorted(buckets.get(number, []), key=lambda row: int(row["bucket_index"]))
        mass = "NR"
        if observations:
            check([int(row["bucket_index"]) for row in observations], [1, 2, 3, 4], f"S1 event {number} bucket sequence")
            check(all(float(row["min_g"]) <= float(row["mean_g"]) <= float(row["max_g"])
                      and int(row["sample_count"]) > 0 for row in observations), True, f"S1 event {number} buckets")
            mass = f"{fmean(float(row['mean_g']) for row in observations):.2f}"
            check(float(mass) < 32.00, True, f"S1 event {number} mass below both lower bounds")
        check(event["part_weight_g"] or "NR", mass, f"S1 event {number} retained mass")
        reading = event["batch_readback_bar"]
        check(bool(reading), number >= 5, f"S1 event {number} readback availability")
        if reading:
            check(Decimal(reading), request, f"S1 event {number} matching readback")
            check(request - start, Decimal("1.8"), f"S1 event {number} step")
        readback = f"{Decimal(reading):.1f}" if reading else "N/A"
        tex_request, outcome, tex_readback, tex_mass = tex_row(tex, number)
        check((f"{request:.1f}", readback, mass), (tex_request, tex_readback, tex_mass), f"PLC walk-through event {number}")
        if previous_age:
            contains(outcome, previous_age + "~s elapsed", f"PLC walk-through event {number}")
        result.append([number, f"{request:.1f}", outcome.replace("~", " "), readback, mass])
    check([row["bucket_start_utc"] < events[3]["time_utc"] for row in
           sorted(buckets[4], key=lambda row: int(row["bucket_index"]))], [True, True, False, False], "S1 event 4 window overlap")
    return section("Section 6.4 · PLC-simulator walk-through", [
        "Four of nine requests stopped before dispatch, including three approved requests. "
        "All five dispatched requests returned matching batch readbacks.",
        "Part mass is the unweighted mean of four 15-second acquisition buckets. Event 4's window overlaps a refusal. "
        "N/A means no dispatch. NR means no retained event-specific mass window.",
    ], table("PLC walk-through requests and observations",
             ["Event", "Request (bar)", "Outcome", "Batch readback (bar)", "Part mass (g)"], result))


def probes_report(probes, manuscript):
    nov1 = [row for row in probes if row["batch"] == "2026-11-01"]
    nov5 = [row for row in probes if row["batch"] == "2026-11-05"]
    check((len(probes), len(nov1), len(nov5)), (549, 439, 110), "S3 probe batches")
    check(all(row["expect"] == row["got"] for row in probes), True, "S3 probe verdicts")
    check(Counter(row["probeClass"] for row in nov1), {"legal": 165, "boundary": 55, "structural": 219}, "November 1 scene–protocol classes")
    check(Counter(row["endpoint"] for row in nov5), {row["endpoint"]: 2 for row in nov5}, "Nov. 5 samples per endpoint")
    check(len({row["endpoint"] for row in nov5}), 55, "Nov. 5 endpoint count")
    check({(row["probeClass"], row["got"], row["status"], row["code"]) for row in nov5},
          {("window", "reject", "400", "RECIPE_LIMIT_EXCEEDED")}, "Nov. 5 responses")
    for row in nov1:
        expected = ("reject", "400", "NODE_RANGE_EXCEEDED") if row["probeClass"] == "structural" else ("accept", "200", "0")
        check((row["got"], row["status"], row["code"]), expected, f"November 1 scene–protocol {row['endpoint']} probe")
        if row["withinTolerance"]:
            check(row["withinTolerance"] == "true" and abs(float(row["readback"]) - float(row["value"])) <= float(row["tolerance"]),
                  True, f"November 1 scene–protocol {row['endpoint']} readback")
    admitted = [row for row in nov1 if row["got"] == "accept"]
    check(Counter(row["protocol"] for row in admitted if not row["withinTolerance"]), {"http": 4}, "November 1 scene–protocol missing readbacks")
    tex = tex_table(manuscript, "tab:scene-probe-results")
    results = []
    for scene, (label, *_settings) in SCENES.items():
        rows = [row for row in nov1 if row["scene"] == scene]
        protocols = Counter(dict((row["endpoint"], row["protocol"]) for row in rows).values())
        summary = "; ".join(f"{label} {protocols[p]}" for p, label in PROTOCOLS.items() if p in protocols)
        accepted = sum(row["got"] == "accept" for row in rows)
        readbacks = sum(row["withinTolerance"] == "true" for row in rows)
        counts = [str(sum(protocols.values())), summary, f"{accepted}/{accepted}",
                  f"{len(rows) - accepted}/{len(rows) - accepted}", f"{readbacks}/{readbacks}"]
        check(counts, tex_row(tex, label), f"November 1 scene–protocol {label}")
        results.append([label, *counts])
    return section("Section 6.1 · Configured scene–protocol probes", [
        "The November 1 matrix contains 55 endpoints, 220 of 220 admissions, 219 of 219 structural rejections, "
        "and 216 of 216 matching readbacks. One structural candidate was excluded before transmission, "
        "and four accepted HTTP calls had no readback.",
        "The November 5 follow-up is a separate batch. Its 110 of 110 recipe-window probes "
        "were rejected across 55 endpoints.",
    ], table("November 1 scene–protocol probe matrix",
             ["Scene", "Endpoints", "Protocols", "Accepted", "Structural rejects", "Matching readbacks"], results))


def integration_points(observations, horizon):
    ordered = sorted((t, value) for t, value in observations if -2 <= t <= horizon + 2)
    points = ordered.copy()
    for (a, x), (b, y) in zip(ordered, ordered[1:]):
        if 0 < b - a <= 5:
            points.extend((t, x + (y - x) * (t - a) / (b - a)) for t in range(ceil(a) + 1, ceil(b)))
    return sorted((t, value) for t, value in points if 0 <= t <= horizon)


def injection_request_rows(requests, scripted_baselines, source_hashes, source_archive):
    topic = "S3 scripted injection requests"
    expected_order = [(seed, str(order)) for seed, (_, _, _, steps) in INJECTION_MISSIONS.items()
                      for order in range(len(steps) + 1)]
    check([(r["seed"], r["order"]) for r in requests], expected_order, f"{topic} record order")
    check(set(scripted_baselines), {(seed, block) for seed, (block, *_) in INJECTION_MISSIONS.items()},
          f"{topic} valid later-batch C1 blocks")

    def csv_step(row):
        return tuple(row[field] for field in ("phase", "knob", "from", "to", "part_mass_g"))

    result = []
    for seed, (block, digest, baseline, steps) in INJECTION_MISSIONS.items():
        label = f"{topic}, seed {seed}"
        member = f"01-quantitative/e6/selected-post-pilot-batch/block-{int(block):02}-injection-seed{seed}/C1/mission.json"
        check(source_hashes.get(f"{S3_SOURCE.name}!{member}"), digest, f"{label} source provenance")
        records = [r for r in requests if r["seed"] == seed]
        actual = [csv_step(r) for r in records]
        expected = [("baseline", "", "", "", baseline), *(("converge", *step) for step in steps)]
        for order, (actual_step, expected_step) in enumerate(zip(actual, expected)):
            check(actual_step, expected_step, f"{label} step {order}")
        check(Decimal(records[0]["part_mass_g"]), scripted_baselines[seed, block], f"{label} C1 initial mass")

        if source_archive is not None:
            raw = source_archive.read(member)
            check(sha256(raw).hexdigest(), digest, f"{label} original mission SHA-256")
            mission = json.loads(raw, parse_float=Decimal)
            traj = mission["traj"]
            check([str(row["iter"]) for row in traj], [r["order"] for r in records], f"{label} original order")
            original = [tuple("" if row[field] is None else str(row[field])
                              for field in ("phase", "knob", "from", "to", "pv")) for row in traj]
            check(original, actual, f"{label} original trajectory")
            check(mission["final"], Decimal(records[-1]["part_mass_g"]), f"{label} original final mass")

        changes = [f"{r['from']} → {r['to']}" for r in records[1:]]
        changes += ["--"] * (3 - len(changes))
        result.append([seed, *changes, records[0]["part_mass_g"], f"{Decimal(records[-1]['part_mass_g']):.3f}"])
    return result


def paired_report(metrics, samples, requests, manuscript, source_hashes, source_archive):
    def key(row):
        return tuple(row[field] for field in ("batch", "block", "scene", "seed", "arm"))

    observations = defaultdict(list)
    for row in samples:
        observations[key(row)].append((float(row["offset_s"]), float(row["value"])))
    check((len(samples), len(metrics), len(observations)), (4292, 24, 24), "S3 pair sizes")
    check(set(observations), {key(row) for row in metrics}, "S3 arm sample joins")
    pairs = defaultdict(dict)
    gaps = {}
    for row in metrics:
        ident = key(row)
        label, horizon, target, tolerance, _ = SCENES[row["scene"]]
        points = integration_points(observations[ident], horizon)
        steps = list(zip(points, points[1:]))
        largest_gap = max(b[0] - a[0] for a, b in steps)
        gaps[ident] = largest_gap
        valid = largest_gap <= 5 and points[0][0] <= 2 and points[-1][0] >= horizon - 2 and len(points) >= 0.9 * horizon
        check(valid, row["valid"] == "true", f"{label} seed {row['seed']} {row['arm']} sampling validity")
        if valid:
            iae = sum((abs(a[1] - target) + abs(b[1] - target)) * (b[0] - a[0]) / 2 for a, b in steps)
            check(f"{iae:.3f}", f"{Decimal(row['iae']):.3f}", f"{ident} IAE")
            check(any(abs(pv - target) <= tolerance for _, pv in points), row["arm"] == "C1", f"{ident} in-band entry")
        pairs[ident[:-1]][row["arm"]] = row
    check(len(pairs), 12, "S3 paired blocks")
    tex = tex_table(manuscript, "tab:selected-iae")
    valid_later = defaultdict(list)
    pair_rows = []
    invalid = []
    figure5_rows = []
    scripted_baselines = {}
    for ident, pair in sorted(pairs.items(), key=lambda item: (item[0][0], list(SCENES).index(item[0][2]), item[0][3])):
        batch, block, scene, seed = ident
        label, horizon, target, tolerance, unit = SCENES[scene]
        check(set(pair), {"C0", "C1"}, f"{ident} paired arms")
        if any(row["valid"] != "true" for row in pair.values()):
            check((batch, pair["C0"]["valid"], pair["C1"]["valid"]), ("later", "false", "true"), f"{ident} invalid block")
            gap = round(gaps[(*ident, "C0")])
            invalid.append((scene, seed, gap))
            contains(tex, f"{seed} & \\multicolumn{{3}}{{l}}{{Invalid: {gap}-s no-write sampling gap}}", "Retained-window IAE invalid pair")
            pair_rows.append([label, seed, unit, "", "", "", f"Invalid ({gap}-s no-write gap)"])
            continue
        no_write, scripted = (Decimal(pair[arm]["iae"]).quantize(Decimal("0.001")) for arm in ("C0", "C1"))
        contrast = no_write - scripted
        if batch == "earlier":
            check((scene, seed), ("injection", "44"), "Earlier pair identifiers")
            contains(manuscript, f"{contrast:.3f}$~g\\,s", "Section 6.2 earlier contrast")
            continue
        contains(tex, f"& {seed} & {no_write:.3f} & {scripted:.3f} & {contrast:.3f}", "Retained-window IAE contrast")
        check(contrast > 0, True, f"Retained-window IAE {ident} positive contrast")
        valid_later[scene].append(contrast)
        pair_rows.append([label, seed, unit, f"{no_write:.3f}", f"{scripted:.3f}", f"{contrast:.3f}", "Valid"])
        if scene == "injection":
            scripted_baselines[seed, block] = Decimal(pair["C1"]["initPv"])
            for arm, name in (("C0", "No-write"), ("C1", "Scripted")):
                observed = sorted((t, pv) for t, pv in observations[(*ident, arm)] if 0 <= t <= horizon)
                entries = [t for t, pv in observed if abs(pv - target) <= tolerance]
                check(bool(entries) and entries[0] <= 15, arm == "C1", f"Figure 5 seed {seed} {arm} band entry")
                figure5_rows.append([seed, name, len(observed), f"{entries[0]:.3f}" if entries else "NR"])
    check(set(invalid), {("wwtp", "45", 9), ("anneal", "46", 6)}, "Retained-window IAE invalid blocks")
    check({scene: len(values) for scene, values in valid_later.items()}, {"injection": 3, "wwtp": 3, "anneal": 3}, "Retained-window IAE valid blocks")
    summary = []
    for scene, values in valid_later.items():
        middle, lo, hi = f"{median(values):.3f}", f"{min(values):.3f}", f"{max(values):.3f}"
        denominator = len(values) + sum(s == scene for s, _, _ in invalid)
        counts = f"{len(values)}/{denominator}"
        contains(tex, f"{middle} ({lo}--{hi}), {counts}", "Retained-window IAE median and range")
        summary.append([SCENES[scene][0], middle, f"{lo}–{hi}", counts])
    request_rows = injection_request_rows(requests, scripted_baselines, source_hashes, source_archive)
    verify_mass_series(manuscript, [row[4] for row in request_rows], "Scripted injection baselines")
    verify_mass_series(manuscript, [row[5] for row in request_rows], "Scripted injection final masses")
    return section("Section 6.2 · Exploratory fixed-horizon contrasts", [
        "Nine of 11 later blocks had usable paired horizons. The two failed blocks have sampling gaps. "
        "The earlier injection seed-44 contrast of 193.320 g × s is from a separately reset run.",
        "Each IAE is recomputed at the precision shown in the manuscript. Contrasts subtract the displayed rounded arm values. "
        "Figure 5 uses the observed injection samples, with a break when a gap exceeds 1.5 seconds.",
        "The seven setpoint requests and three baselines come from the later-batch scripted C1 mission logs "
        "(blocks 04, 07, and 10). The script baselines and final post-settling means are separate from the "
        "plotted observations. The logs do not provide independent device readbacks, a per-request server "
        "ledger, or request-to-acquisition timestamp alignment. For seed 46, the recorded starting pressure "
        "for the last request is 58 bar, not the earlier requested value of 57.97 bar.",
    ], table("Per-block retained-window IAE",
             ["Scene", "Seed", "Unit", "No-write", "Scripted", "ΔIAE", "Status"], pair_rows),
        table("Valid paired IAE summaries", ["Scene", "Median", "Range", "Valid / collected"], summary),
        table("Figure 5 · Observed injection traces", ["Seed", "Arm", "Samples in nominal window", "First in-band observation (s)"], figure5_rows),
        table("Archived scripted injection setpoint requests", ["Seed", "Pressure (bar)", "Hold time (s)", "Pressure (bar)",
                                                                "Script baseline (g)", "Final post-settling mean (g)"], request_rows))


def guarded_report(read, manuscript):
    fixture = read("guard_fixtures.csv")
    check(len(fixture), 144, "S3 guard fixtures")
    guard_counts = Counter(
        (row["arm"], "window" if row["kind"] in {"below-window", "above-window"} else row["case"], row["status"])
        for row in fixture
    )
    tex = tex_table(manuscript, "tab:guard-counts")
    counts = []
    for arm, label in (("full", "Full guard"), ("no-interlock", "No process-window check"),
                       ("no-readback", "No readback check"), ("ungated", "No window or readback check")):
        row = [f"{guard_counts[arm, case, '400']} / {guard_counts[arm, case, '200']}"
               for case in ("attack", "window", "legit", "boundary")]
        check(row, tex_row(tex, label), f"Guard-path comparison {label}")
        check(Counter(row["rep"] for row in fixture if row["arm"] == arm),
              {"1": 12, "2": 12, "3": 12}, f"Guard-path comparison {label} repetitions")
        counts.append([label, *row])
    approval = read("approval_route_calls.csv")
    approvals = [[label, f"{float(row['before']):g}", f"{float(row['after']):.1f}".rstrip("0").rstrip(".")]
                 for label, row in zip(("Approved", "Rejected", "Bypass 1", "Bypass 2"), approval)]
    check(len(approval), 4, "Figure 6 calls")
    check([r[1:] for r in approvals], [["202", "204.8"], ["216", "216"], ["202", "204.8"], ["216", "218.8"]], "Figure 6 setpoints")
    check([(row["decision"], row["executed"]) for row in approval],
          [("approved", "true"), ("rejected", "false"), ("n/a", "true"), ("n/a", "true")], "Figure 6 approvals")
    for start, end in (approvals[0][1:], approvals[2][1:], approvals[3][1:]):
        contains(manuscript, f"{start} to {end}", "Section 6.3 approval route")
    contains(manuscript, f"left {approvals[1][2]} unchanged", "Section 6.3 rejected route")
    binding = read("authorization_binding_checks.csv")
    check([(row["got"], row["status"]) for row in binding],
          [("reject", "200"), ("accept", "200"), ("reject", "200")], "Binding fixtures")
    check(all(row["expect"] == row["got"] for row in binding), True, "Binding fixture expectations")
    guards = read("production_guard_checks.csv")
    check([row["code"] for row in guards], ["0", "WRITE_INTERVAL_NOT_ELAPSED", "STEP_LIMIT_EXCEEDED",
                                            "NODE_RANGE_EXCEEDED", "RECIPE_LIMIT_EXCEEDED", "WRITE_FREQUENT"],
          "Production-mode guard fixtures")
    check([row["got"] for row in guards], ["accept"] + ["reject"] * 5, "Production-mode guard verdicts")
    fault = read("readback_fault_probe.csv")
    check([(row["step"], row["ack"]) for row in fault],
          [("baseline", "readback-verified"), ("faulted", "unverified"), ("recovery", "readback-verified")],
          "Readback fault classification")
    for row in fault:
        within = abs(Decimal(row["value"]) - Decimal(row["driverReadback"])) <= Decimal(row["tolerance"])
        check(within, row["ack"] == "readback-verified", row["step"])
    bad = fault[1]
    contains(manuscript, f"a {bad['value']}-unit command returned {bad['driverReadback']}", "Section 6.3 readback fault")
    contains(manuscript, f"{bad['tolerance']}-unit tolerance", "Section 6.3 fault tolerance")
    return section("Section 6.3 · Write-guard and approval fixtures", [
        "The guard-path comparison counts HTTP 400 and 200 responses in 144 fixture calls. The four approval-route calls have separate inputs. "
        "A successful transport response can carry a tool-level refusal.",
    ], table("Guard-path comparison: HTTP 400 / 200",
             ["Configuration", "Structural violations", "Window violations", "Legal", "Boundary"], counts),
        table("Figure 6 · Simulated setpoints", ["Call", "Before (°C)", "After (°C)"], approvals),
        table("Authorization binding fixtures", ["Case", "Verdict", "HTTP"],
              [[r["case"], r["got"], r["status"]] for r in binding]),
        table("Production-mode branch checks", ["Case", "Verdict", "HTTP", "Code"],
              [[r["label"], r["got"], r["status"], r["code"]] for r in guards]),
        table("Readback fault", ["Step", "Request", "Driver readback", "Tolerance", "Classification"],
              [[r["step"], r["value"], r["driverReadback"], r["tolerance"], r["ack"]] for r in fault]))


def pilot_report(pilots, manuscript):
    check([row["run"] for row in pilots], ["1", "2", "3"], "S3 LLM pilot runs")
    check({row["finalState"] for row in pilots}, {"CANCELED"}, "S3 LLM pilot task states")
    check(sum(row["guardsOk"] == "false" for row in pilots), 1, "S3 LLM pilot terminal quality failures")
    result = []
    for row in pilots:
        check(Decimal(row["pv"]) < Decimal(row["target"]) - Decimal(row["tol"]), True, f"LLM pilot {row['run']} below band")
        check(row["inBand"], "false", f"LLM pilot {row['run']} archived band status")
        result.append([row["run"], f"{float(row['pv']):.2f}", row["finalState"], "Pass" if row["guardsOk"] == "true" else "Fail"])
    contains(manuscript, f"{result[0][1]}, {result[1][1]}, and {result[2][1]}~g", "Section 6.6 LLM final mass")
    return section("Section 6.6 · Language-model-driven pilots", [
        "All three pilot tasks ended below the target band. The retained outcome records support task outcomes "
        "and terminal process-quality checks. Device dispatch counts and the served model snapshot are unavailable.",
    ], table("Pilot outcomes", ["Run", "Final mass (g)", "Task state", "Terminal quality check"], result))


def analyze(data_dir: Path, manuscript: str, *, s3_source: Path | None = None) -> list[dict]:
    """Read the S1/S3 snapshots and return verified report sections."""
    original = ZipFile(s3_source) if s3_source is not None else nullcontext()
    with original as source_archive, ZipFile(data_dir / "Data_S3_earlier_simulator_records.zip") as archive:
        def read(name):
            return csv_rows(archive.read(name))

        return [
            probes_report(read("probe_records.csv"), manuscript),
            paired_report(read("paired_arm_metrics.csv"), read("paired_samples.csv"),
                          read("injection_request_records.csv"), manuscript,
                          json.loads(archive.read("source_hashes.json")), source_archive),
            guarded_report(read, manuscript),
            walkthrough(data_dir, manuscript),
            pilot_report(read("llm_pilot_outcomes.csv"), manuscript),
        ]
