"""Prepare the S1 and S3 submission files from the retained, offline experiment records."""
from collections import Counter
import csv
from datetime import datetime, timezone
from hashlib import sha256
from io import BytesIO, StringIO
import json
from pathlib import Path
from statistics import fmean
import sys
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parents[1]
REPO = Path(sys.argv[1]) if len(sys.argv) == 2 else ROOT.parents[3]
UPLOAD = ROOT / "upload"
SUPP = REPO / "paper/tii/TII-SUBMISSION-FINAL-20261123/supplementary"
BENCH = REPO / "bench/reports-archive/2026-11-01-perfect"


def read_csv(content):
    return list(csv.DictReader(StringIO(content.decode("utf-8-sig"))))


def csv_bytes(rows):
    stream = StringIO(newline="")
    writer = csv.DictWriter(stream, fieldnames=rows[0].keys(), lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
    return stream.getvalue().encode("utf-8")


def select(row, fields):
    return {field: row[field] for field in fields.split()}


def build_s1():
    path = SUPP / "live-runtime-20261124/evidence/steps.json"
    steps = {step["approvalId"]: step for step in json.loads(path.read_bytes())}
    original = ROOT / "baseline-review/Data_S1_previous.csv"
    events = read_csv(original.read_bytes())
    assert len(events) == 9 and len(steps) == 6
    buckets = []
    for row in events:
        step = steps.get(row["approval_id"])
        recorded_readback = row.pop("readback_bar")
        row["batch_readback_bar"] = recorded_readback if row["event_type"] == "dispatched_readback_verified" else ""
        row["part_weight_g"] = ""
        if step is None:
            continue
        observations = step["weightAfter"]["lastBuckets"][-4:]
        assert len(observations) == 4
        mean = fmean(bucket["avg"] for bucket in observations)
        assert abs(mean - step["weightAfter"]["mean4"]) <= 0.00005
        row["part_weight_g"] = f"{mean:.2f}"
        for index, bucket in enumerate(observations, start=1):
            utc = datetime.fromtimestamp(bucket["at"] / 1000, tz=timezone.utc)
            buckets.append({
                "event": row["event"], "bucket_index": index,
                "bucket_start_utc": utc.isoformat(timespec="seconds").replace("+00:00", "Z"),
                "mean_g": bucket["avg"], "min_g": bucket["min"],
                "max_g": bucket["max"], "sample_count": bucket["cnt"],
            })
    assert {row["event"] for row in buckets} == set("456789")
    assert sum(bool(row["batch_readback_bar"]) for row in events) == 5
    (UPLOAD / "Data_S1_walkthrough_records.csv").write_bytes(csv_bytes(events))
    (UPLOAD / "Data_S1_part_mass_windows.csv").write_bytes(csv_bytes(buckets))
    print(f"S1: {len(events)} events, {len(buckets)} retained bucket records")


def probe_rows(nov1, nov5):
    rows = []
    keep = {"legal", "boundary", "structural"}
    for batch, data in (("2026-11-01", nov1), ("2026-11-05", nov5)):
        endpoints = {}
        for row in read_csv(data):
            if batch == "2026-11-01":
                if row["scene"] == "cast-film-physics" or row["probeClass"] not in keep:
                    continue
            elif row["probeClass"] != "window":
                continue
            key = tuple(row[field] for field in ("scene", "protocol", "signal", "nodeId"))
            endpoint = endpoints.setdefault(key, len(endpoints) + 1)
            rows.append({
                "batch": batch, "endpoint": f"E{endpoint:02d}",
                **select(row, "scene protocol signal probeClass value expect got status code readback delta tolerance withinTolerance"),
            })
        assert len(endpoints) == 55, (batch, len(endpoints))
    assert Counter((row["batch"], row["got"]) for row in rows) == {
        ("2026-11-01", "accept"): 220, ("2026-11-01", "reject"): 219,
        ("2026-11-05", "reject"): 110,
    }
    return rows


def paired_rows(read):
    metrics, samples = [], []
    for package_name, batch in (("selected-post-pilot-batch", "later"), ("earlier-batch", "earlier")):
        parent = f"01-quantitative/e6/{package_name}"
        for row in read_csv(read(f"{parent}/paired-summary.csv")):
            if batch == "earlier" and (row["scene"], row["seed"]) != ("injection", "44"):
                continue
            block = f"block-{int(row['block']):02d}-{row['scene']}-seed{row['seed']}"
            identity = {"batch": batch, **select(row, "block scene seed arm")}
            metrics.append({**identity, **select(row, "valid iae inBandFrac overshoot t2bandS initPv")})
            path = f"{parent}/{block}/{row['arm']}/samples.csv"
            for sample in read_csv(read(path)):
                samples.append({**identity, **select(sample, "offset_s value")})
    assert Counter(row["batch"] for row in metrics) == {"later": 22, "earlier": 2}
    return metrics, samples


def injection_requests(read):
    rows = []
    root = "01-quantitative/e6/selected-post-pilot-batch"
    for block, seed in ((4, 44), (7, 45), (10, 46)):
        mission = json.loads(read(f"{root}/block-{block:02d}-injection-seed{seed}/C1/mission.json"))
        assert mission["traj"][0]["phase"] == "baseline"
        assert mission["traj"][-1]["pv"] == mission["final"]
        for entry in mission["traj"]:
            rows.append({
                "seed": seed, "order": entry["iter"], **select(entry, "phase knob from to"),
                "part_mass_g": entry["pv"],
            })
    return rows


def build_s3():
    sources = {}

    def track(name, content):
        sources[name] = sha256(content).hexdigest()
        return content

    with ZipFile(SUPP / "Supporting-Evidence-S7.zip") as s7:
        def read(name):
            return track(f"Supporting-Evidence-S7.zip!{name}", s7.read(name))

        followup_name = "07-source-archives/S7-followup.zip"
        with ZipFile(BytesIO(read(followup_name))) as followup:
            path = "20261105060237-scenario-probes/scenario-protocol-probes.csv"
            november5 = track(f"S7-followup.zip!{path}", followup.read(path))
        november1 = track("2026-11-01-perfect/scenario-protocol-probes.csv",
                          (BENCH / "scenario-protocol-probes.csv").read_bytes())
        metrics, samples = paired_rows(read)
        requests = injection_requests(read)
        guard = read_csv(read("02-governance/e1-guard-fixture/e1-lite.csv"))
        production = read_csv(read("02-governance/e4-production-guards/e4-defense-layers.csv"))
        mismatch = json.loads(read("02-governance/e5-readback-fault/readback-mismatch.json"))
        approval = read_csv(track("2026-11-01-perfect/e3-approval-gate.csv",
                                  (BENCH / "e3-approval-gate.csv").read_bytes()))
        authorization = read_csv(track("2026-11-01-perfect/e4-authorization.csv",
                                       (BENCH / "e4-authorization.csv").read_bytes()))
        pilots = read_csv(read("03-agent-pilot/e7/run-summary/agent-c3.csv"))

    target_aliases = dict.fromkeys(row["node"] for row in authorization)
    target_aliases = dict(zip(target_aliases, ("A", "B"), strict=True))
    tables = {
        "probe_records.csv": probe_rows(november1, november5),
        "guard_fixtures.csv": [
            select(row, "arm rep case kind value verdict status") for row in guard if row["case"] != "timed"
        ],
        "approval_route_calls.csv": [
            select(row, "arm stimulus approvalShown decision isError executed before after") for row in approval
        ],
        "authorization_binding_checks.csv": [
            {"case": row["case"], "agent_fixture": row["agent"], "target_alias": target_aliases[row["node"]],
             **select(row, "expect got status")} for row in authorization
        ],
        "paired_arm_metrics.csv": metrics,
        "paired_samples.csv": samples,
        "injection_request_records.csv": requests,
        "production_guard_checks.csv": [
            select(row, "label layer value status code expect got") for row in production
        ],
        "readback_fault_probe.csv": [
            {**select(row, "step value status ok ack driverReadback independentRead"),
             "tolerance": mismatch["tolerance"]} for row in mismatch["steps"]
        ],
        "llm_pilot_outcomes.csv": [
            select(row, "scene run pv target tol inBand guardsOk finalState wallS budgetMin") for row in pilots
        ],
    }
    assert len(tables["guard_fixtures.csv"]) == 144
    assert len(requests) == 10 and len(production) == 6 and len(mismatch["steps"]) == 3
    assert len(approval) == 4 and len(pilots) == 3
    assert len(authorization) == 3
    out = UPLOAD / "Data_S3_earlier_simulator_records.zip"
    with ZipFile(out, "w", compression=ZIP_DEFLATED) as archive:
        for name, rows in tables.items():
            archive.writestr(name, csv_bytes(rows))
        archive.write(ROOT / "source/Data_S3_README.txt", arcname="README.txt")
        archive.writestr("source_hashes.json", json.dumps(sources, indent=2, sort_keys=True) + "\n")
    print("S3:", ", ".join(f"{name} ({len(rows)})" for name, rows in tables.items()))


if __name__ == "__main__":
    build_s1()
    build_s3()
