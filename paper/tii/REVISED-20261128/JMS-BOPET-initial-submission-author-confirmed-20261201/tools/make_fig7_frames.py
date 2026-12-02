"""Build the two archived UI frames used by Fig. 7 from the recorded run.

The twin interface is live, so a screenshot taken today would show today's
numbers. For a paper figure the frames must show the archived values at the
two capture instants. This script takes two full snapshots captured from the
twin at the same operating points (300/320 m/min, pump 245/261 rpm) and
overwrites every value that the two segment drawings display with the value
recorded in the run JSONL at the capture time. The result is a static
snapshot that the interface can render through ``?frame=<name>``.

Usage:
    python -I tools/make_fig7_frames.py [--web <twin>/web/frames]

The twin's static server only serves files under ``web/``; ``--web`` copies
both fixtures there for the capture step. The canonical copies stay in
``figures/fig7_parts/frames`` and are checksummed in the Figure 7 manifest.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
RUN = ROOT / "evidence" / f"run-{json.loads((DATA / 'summary.json').read_text(encoding='utf-8'))['run']}"
FRAMES = ROOT / "figures" / "fig7_parts" / "frames"

# capture names in the recorded run -> fixture name
WANTED = {"fig7-before": "D-s5-en", "fig7-after": "P-s5-en"}


def load_jsonl(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def nearest_sample(samples: list[dict], wall: float, t0: float) -> dict:
    return min(samples, key=lambda row: abs((row["wall"] - t0) / 1000 - wall))


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def patch(snapshot: dict, sample: dict) -> dict:
    plant = sample["plant"]
    line = snapshot["line"]
    quality = line["quality"]
    nodes = snapshot["nodes"]
    plc02 = nodes["PLC02"]["tags"]
    qcs = nodes["QCS07"]["tags"]
    lcs = nodes["LCS08"]["tags"]

    # plant-level values recorded at the capture instant
    line["lineSpeedSp"] = plant["lineSpeedSp"]
    line["lineSpeedPv"] = plant["lineSpeedPv"]
    line["throughputKgH"] = plant["throughput"]
    line["totalPowerKw"] = plant["power"]
    line["specificKwhT"] = plant["specific"]
    line["activeAlarms"] = plant["activeAlarms"]
    quality["mean"] = plant["thicknessPv"]
    quality["profile"] = plant["profile"]
    quality["sigma2pct"] = plant["sigma2"]
    quality["min"] = plant["min"]
    quality["max"] = plant["max"]
    quality["lsl"] = plant["lsl"]
    quality["usl"] = plant["usl"]
    quality["target"] = plant["thicknessSp"]
    quality["adcActive"] = 1

    # tags read by the extruder drawing
    plc02["EXT_SP_PumpSpeed"]["v"] = plant["pumpSp"]
    plc02["EXT_PV_PumpSpeed"]["v"] = plant["pumpPv"]
    plc02["EXT_PV_Throughput"]["v"] = plant["throughput"]
    # cast speed follows the line speed; keep the model value of the base
    # snapshot and scale it by the recorded line-speed ratio
    base_speed = plc02["EXT_PV_CastSpeed"]["v"]
    plc02["EXT_PV_CastSpeed"]["v"] = base_speed * plant["lineSpeedPv"] / (line["lineSpeedPv"] or 1)

    # tags read by the gauge drawing
    qcs["QCS_PV_MeanThickness"]["v"] = plant["thicknessPv"]
    qcs["QCS_PV_Profile"]["v"] = plant["profile"]
    qcs["QCS_PV_Sigma2Pct"]["v"] = plant["sigma2"]
    qcs["QCS_PV_MinThickness"]["v"] = plant["min"]
    qcs["QCS_PV_MaxThickness"]["v"] = plant["max"]
    qcs["QCS_PV_TargetThickness"]["v"] = plant["thicknessSp"]
    qcs["QCS_SP_TargetThickness"]["v"] = plant["thicknessSp"]
    qcs["QCS_SP_ControlBand"]["v"] = plant["band"]
    qcs["QCS_PV_AdcActive"]["v"] = 1

    # line controller mirrors
    lcs["LCS_SP_LineSpeed"]["v"] = plant["lineSpeedSp"]
    lcs["LCS_PV_LineSpeed"]["v"] = plant["lineSpeedPv"]
    lcs["LCS_PV_Throughput"]["v"] = plant["throughput"]
    lcs["LCS_PV_TotalPower"]["v"] = plant["power"]
    lcs["LCS_PV_SpecificEnergy"]["v"] = plant["specific"]
    lcs["LCS_PV_ActiveAlarms"]["v"] = plant["activeAlarms"]

    snapshot["sim"]["elapsedS"] = plant["simS"]
    snapshot["sim"]["state"] = plant["state"]
    snapshot["sim"]["paused"] = False
    snapshot["alarms"] = [
        {
            "id": alarm["id"],
            "nodeId": alarm["id"].split(".")[0],
            "tagId": alarm["id"].split(".")[1],
            "text": alarm["text"],
            "severity": alarm["severity"],
            "raisedAt": snapshot["sim"]["simTime"],
            "active": True,
            "ack": False,
            "value": alarm["value"],
            "limit": alarm["limit"],
        }
        for alarm in plant["alarms"]
    ]
    # the static frame needs no session history or journal pages
    snapshot["history"] = {}
    snapshot["events"] = []
    snapshot["writes"] = []
    snapshot["faults"] = []
    return snapshot


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--web", type=Path, default=None, help="twin web/frames directory to copy into")
    args = parser.parse_args()

    run_record = json.loads((RUN / f"run-{RUN.name.removeprefix('run-')}.json").read_text(encoding="utf-8"))
    samples = load_jsonl(RUN / f"run-{RUN.name.removeprefix('run-')}.jsonl")
    samples = [row for row in samples if row["kind"] == "sample"]
    t0 = datetime.fromisoformat(run_record["startedAt"]).timestamp() * 1000
    captures = {row["name"]: row for row in json.loads((RUN / "captures.json").read_text(encoding="utf-8"))}

    summary = json.loads((DATA / "summary.json").read_text(encoding="utf-8"))
    assert summary["run"] in RUN.name, (summary["run"], RUN.name)

    produced = {}
    for fixture, capture in WANTED.items():
        capture_at = datetime.fromisoformat(captures[capture]["at"]).timestamp()
        sample = nearest_sample(samples, capture_at - t0 / 1000, t0)
        base = json.loads((FRAMES / f"base-{'before' if fixture.endswith('before') else 'after'}.json").read_text(encoding="utf-8"))
        snapshot = patch(base, sample)
        out = FRAMES / f"{fixture}.json"
        out.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        produced[fixture] = {
            "capture": capture,
            "sample_t_s": round((sample["wall"] - t0) / 1000, 3),
            "sha256": sha(out),
            "values": {
                "line_speed_sp": snapshot["line"]["lineSpeedSp"],
                "pump_sp": snapshot["nodes"]["PLC02"]["tags"]["EXT_SP_PumpSpeed"]["v"],
                "pump_pv": round(snapshot["nodes"]["PLC02"]["tags"]["EXT_PV_PumpSpeed"]["v"], 3),
                "mean_um": snapshot["line"]["quality"]["mean"],
                "lsl_um": snapshot["line"]["quality"]["lsl"],
                "active_alarms": snapshot["line"]["activeAlarms"],
            },
        }
        print(fixture, produced[fixture])

    if args.web:
        args.web.mkdir(parents=True, exist_ok=True)
        for fixture in WANTED:
            (args.web / f"{fixture}.json").write_bytes((FRAMES / f"{fixture}.json").read_bytes())
        print("copied to", args.web)


if __name__ == "__main__":
    main()
