"""Recalculate the figures reported in S1 and S3 using only the files for upload."""

from collections import Counter, defaultdict
import csv
from io import StringIO
from math import ceil
from pathlib import Path
import re
from statistics import fmean, median
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[1]
UPLOAD = ROOT / "upload"
MANUSCRIPT = (ROOT / "source-files/Manuscript.tex").read_text(encoding="utf-8")
SCENES = {"injection": (180, 32.5, 0.35), "wwtp": (240, 3.4, 0.6), "anneal": (240, 95, 6)}


def rows(content):
    return list(csv.DictReader(StringIO(content.decode("utf-8-sig"))))


def table(label):
    return MANUSCRIPT.split(r"\label{" + label + "}", 1)[1].split(r"\end{table", 1)[0]


def check_walkthrough():
    events = rows((UPLOAD / "Data_S1_walkthrough_records.csv").read_bytes())
    buckets = defaultdict(list)
    for row in rows((UPLOAD / "Data_S1_part_mass_windows.csv").read_bytes()):
        buckets[int(row["event"])].append(row)
    assert list(buckets) == list(range(4, 10))
    assert [int(row["event"]) for row in events] == list(range(1, 10))
    printed = {int(n): (request, readback, mass) for n, request, readback, mass in
               re.findall(r"^(\d) & ([\d.]+) & [^&]+ & ([\d.]+|N/A) & ([\d.]+|NR)\s*\\\\",
                          table("tab:live"), re.M)}
    assert set(printed) == set(range(1, 10))
    for event in events:
        number = int(event["event"])
        observations = buckets.get(number, [])
        if observations:
            assert [int(row["bucket_index"]) for row in observations] == [1, 2, 3, 4]
            assert all(float(row["min_g"]) <= float(row["mean_g"]) <= float(row["max_g"])
                       and int(row["sample_count"]) > 0 for row in observations)
            mass = f"{fmean(float(row['mean_g']) for row in observations):.2f}"
            assert mass == event["part_weight_g"]
        else:
            assert not event["part_weight_g"]
        readback = event["batch_readback_bar"]
        assert bool(readback) == (number >= 5)
        if readback:
            assert float(readback) == float(event["request_bar"])
        request, table_readback, table_mass = printed[number]
        assert request == f"{float(event['request_bar']):.1f}"
        assert table_readback == (f"{float(readback):.1f}" if readback else "N/A")
        assert table_mass == (event["part_weight_g"] or "NR")
        if number <= 4:
            assert event["event_type"] != "dispatched_readback_verified"
        if number == 4:
            assert event["event_type"] == "approved_then_refused_before_dispatch"
            assert [row["bucket_start_utc"] < event["time_utc"] for row in observations] == [True, True, False, False]
    print("S1: nine requests and missing-data codes, six recalculated mass means, five matching batch readbacks")


def check_probes(probes):
    nov1 = [row for row in probes if row["batch"] == "2026-11-01"]
    nov5 = [row for row in probes if row["batch"] == "2026-11-05"]
    assert (len(nov1), len(nov5)) == (439, 110)
    assert all(row["expect"] == row["got"] for row in probes)
    nov1_by_scene = defaultdict(list)
    for row in nov1:
        nov1_by_scene[row["scene"]].append(row)
        expected = ("400", "NODE_RANGE_EXCEEDED") if row["probeClass"] == "structural" else ("200", "0")
        assert (row["status"], row["code"]) == expected
    table6 = table("tab:scene-probe-results")
    for scene, counts in nov1_by_scene.items():
        endpoints = len({row["endpoint"] for row in counts})
        accepted = sum(row["got"] == "accept" for row in counts)
        rejected = len(counts) - accepted
        available = [row for row in counts if row["withinTolerance"]]
        assert all(row["withinTolerance"] == "true"
                   and abs(float(row["readback"]) - float(row["value"])) <= float(row["tolerance"])
                   for row in available)
        scene_label = {"injection": "Injection", "wwtp": "Wastewater", "anneal": "Annealing",
                       "biax": "Biaxial line"}[scene]
        text_row = next(line for line in table6.splitlines() if line.startswith(scene_label + " & "))
        assert int(text_row.split("&")[1]) == endpoints
        assert re.findall(r"\d+/\d+", text_row) == [f"{n}/{n}" for n in (accepted, rejected, len(available))]
    assert len({row["endpoint"] for row in nov5}) == 55
    assert all((row["probeClass"], row["status"], row["code"]) ==
               ("window", "400", "RECIPE_LIMIT_EXCEEDED") for row in nov5)
    assert Counter(bool(row["withinTolerance"]) for row in nov1 if row["got"] == "accept") == {True: 216, False: 4}
    print("S3: all four Table 6 rows and the separate 110-probe follow-up")


def integration_points(observations, horizon):
    ordered = sorted((time, value) for time, value in observations if -2 <= time <= horizon + 2)
    points = ordered.copy()
    for (a, x), (b, y) in zip(ordered, ordered[1:]):
        if 0 < b - a <= 5:
            points.extend((t, x + (y - x) * (t - a) / (b - a)) for t in range(ceil(a) + 1, ceil(b)))
    return sorted((time, value) for time, value in points if 0 <= time <= horizon)


def check_pairs(metrics, samples):
    observations = defaultdict(list)

    def key(row):
        return tuple(row[field] for field in ("batch", "block", "scene", "seed", "arm"))

    for row in samples:
        observations[key(row)].append((float(row["offset_s"]), float(row["value"])))
    assert len(samples) == 4292 and set(observations) == {key(row) for row in metrics}
    arms = defaultdict(dict)
    for row in metrics:
        arm_key = key(row)
        horizon, target, tolerance = SCENES[row["scene"]]
        points = integration_points(observations[arm_key], horizon)
        steps = list(zip(points, points[1:]))
        largest_gap = max(b[0] - a[0] for a, b in steps)
        if row["valid"] == "true":
            assert largest_gap <= 5 and points[0][0] <= 2 and points[-1][0] >= horizon - 2
            assert len(points) >= 0.9 * horizon
            iae = sum((abs(a[1] - target) + abs(b[1] - target)) * (b[0] - a[0]) / 2 for a, b in steps)
            assert abs(iae - float(row["iae"])) <= 0.000501, (arm_key, iae, row["iae"])
            assert any(abs(pv - target) <= tolerance for _, pv in points) == (row["arm"] == "C1")
        else:
            assert largest_gap > 5
        arms[arm_key[:-1]][row["arm"]] = row
    later = defaultdict(list)
    table7 = table("tab:selected-iae")
    for (batch, _block, scene, seed), pair in arms.items():
        if any(row["valid"] != "true" for row in pair.values()):
            assert (scene, seed) in {("wwtp", "45"), ("anneal", "46")}
            assert batch == "later" and pair["C0"]["valid"] == "false" and pair["C1"]["valid"] == "true"
            continue
        no_write, scripted = (float(pair[arm]["iae"]) for arm in ("C0", "C1"))
        delta = no_write - scripted
        if batch == "earlier":
            assert (scene, seed, round(delta, 3)) == ("injection", "44", 193.320)
            continue
        assert "& " + " & ".join([seed, f"{no_write:.3f}", f"{scripted:.3f}", f"{delta:.3f}"]) in table7
        later[scene].append(delta)
    assert len(arms) == 12 and len(metrics) == 24 and {len(values) for values in later.values()} == {3}
    for values in later.values():
        assert f"{median(values):.3f} ({min(values):.3f}--{max(values):.3f})" in table7
    print("S3: 22 recalculated valid arm metrics, nine Table 7 contrasts, two invalid blocks")


def check_fixtures(read):
    guard_counts = Counter(
        (row["arm"], "window" if row["kind"] in {"below-window", "above-window"} else row["case"], row["status"])
        for row in read("guard_fixtures.csv")
    )
    assert sum(guard_counts.values()) == 144
    table9 = table("tab:guard-counts")
    for arm, label in (("full", "Full guard"), ("no-interlock", "No window"),
                       ("no-readback", "No readback"), ("ungated", "Neither")):
        actual = next(line for line in table9.splitlines() if line.startswith(label + " & "))
        counts = [f"{guard_counts[arm, case, '400']} / {guard_counts[arm, case, '200']}"
                  for case in ("attack", "window", "legit", "boundary")]
        assert re.findall(r"\d+ / \d+", actual) == counts, (arm, counts)
    approval = read("approval_route_calls.csv")
    assert [(round(float(row["before"]), 1), round(float(row["after"]), 1)) for row in approval] == [
        (202, 204.8), (216, 216), (202, 204.8), (216, 218.8)]
    binding = read("authorization_binding_checks.csv")
    assert [(row["case"], row["target_alias"], row["expect"], row["got"], row["status"])
            for row in binding] == [
        ("unbound write", "A", "reject", "reject", "200"),
        ("bound write (control)", "A", "accept", "accept", "200"),
        ("cross-node write", "B", "reject", "reject", "200"),
    ]
    requests = read("injection_request_records.csv")
    assert len(requests) == 10
    for row in requests:
        if row["knob"]:
            assert row["from"] + r" $\rightarrow$ " + row["to"] in table("tab:requests")
    assert [round(float([row["part_mass_g"] for row in requests if row["seed"] == seed][-1]), 3)
            for seed in ("44", "45", "46")] == [32.163, 32.190, 32.383]
    pilots = read("llm_pilot_outcomes.csv")
    assert [float(row["pv"]) for row in pilots] == [31.70, 31.87, 31.99]
    assert all(row["finalState"] == "CANCELED" and row["inBand"] == "false" for row in pilots)
    assert sum(row["guardsOk"] == "false" for row in pilots) == 1
    print("S3: Table 9 fixtures, four Figure 6 calls, three Table 4 binding checks, seven Table 8 requests, three LLM pilots")


if __name__ == "__main__":
    check_walkthrough()
    with ZipFile(UPLOAD / "Data_S3_earlier_simulator_records.zip") as archive:
        def read(name):
            return rows(archive.read(name))

        check_probes(read("probe_records.csv"))
        check_pairs(read("paired_arm_metrics.csv"), read("paired_samples.csv"))
        check_fixtures(read)
