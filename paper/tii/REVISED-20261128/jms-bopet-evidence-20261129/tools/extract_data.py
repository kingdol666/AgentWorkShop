"""Extract the final BOPET regulation run into tidy CSVs for the paper figures.

Run:  python -I tools/extract_data.py
Reads:  <twin>/drill/experiment/out/run-*.json[l]  (latest complete run)
Writes: data/experiment.csv, data/profiles.csv, data/writes.csv,
        data/plant_journal.csv, data/aw_ledger.csv, data/summary.json
"""
from __future__ import annotations

import csv
import json
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
DATA.mkdir(exist_ok=True)
RUN_DIR = Path(r"D:/codes/ABO/bopet-line-twin/drill/experiment/out")

runs = sorted(RUN_DIR.glob("run-*.json"))
if not runs:
    raise SystemExit("no run-*.json found")
run_json = runs[-1]
run_id = run_json.stem.removeprefix("run-")
jsonl = RUN_DIR / f"run-{run_id}.jsonl"
summary = json.loads(run_json.read_text(encoding="utf-8"))

rows = [json.loads(line) for line in jsonl.read_text(encoding="utf-8").splitlines() if line.strip()]
samples = [r for r in rows if r.get("kind") == "sample"]
events = [r for r in rows if r.get("kind") == "event" and r.get("snapshot")]
writes = summary.get("writes", [])

t0_ms = samples[0]["wall"]
t0_iso = samples[0]["iso"]


def iso(ms: int) -> str:
    return datetime.utcfromtimestamp(ms / 1000).isoformat(timespec="milliseconds") + "Z"


# Phase boundaries from the write records.
def write_ms(w):
    return w["wall"]


marks = []
for w in writes:
    if w.get("side") == "plant-hmi":
        marks.append(("throughput-step", write_ms(w)))
    elif w.get("phase") == "correction":
        marks.append(("pump-correction", write_ms(w)))
    elif w.get("phase") == "band":
        marks.append((f"band-{w['to']}", write_ms(w)))
marks.sort(key=lambda x: x[1])


def phase_of(ms: int) -> str:
    name = "baseline"
    for label, at in marks:
        if ms >= at:
            name = label
    return name


# experiment.csv
fields = [
    "t_wall_s", "iso", "phase", "sim_s", "state",
    "line_sp", "line_pv", "pump_sp", "pump_pv",
    "thickness_sp", "thickness_pv", "sigma2_pct", "min_um", "max_um", "lsl_um", "usl_um",
    "band_um", "throughput_kg_h", "power_kw", "specific_kwh_t", "active_alarms",
    "aw_thickness_um", "aw_sigma2_pct", "aw_pump_rpm", "aw_line_m_min", "aw_throughput_kg_h",
]
with (DATA / "experiment.csv").open("w", newline="", encoding="utf-8") as f:
    w = csv.DictWriter(f, fieldnames=fields)
    w.writeheader()
    for s in samples:
        p = s["plant"]
        a = s.get("aw", {})
        w.writerow({
            "t_wall_s": round((s["wall"] - t0_ms) / 1000, 3),
            "iso": s["iso"],
            "phase": phase_of(s["wall"]),
            "sim_s": round(p["simS"], 2),
            "state": p["state"],
            "line_sp": p["lineSpeedSp"], "line_pv": round(p["lineSpeedPv"], 4),
            "pump_sp": p["pumpSp"], "pump_pv": round(p["pumpPv"], 3),
            "thickness_sp": p["thicknessSp"],
            "thickness_pv": round(p["thicknessPv"], 4),
            "sigma2_pct": p["sigma2"],
            "min_um": p["min"], "max_um": p["max"],
            "lsl_um": p["lsl"], "usl_um": p["usl"],
            "band_um": p["band"],
            "throughput_kg_h": round(p["throughput"], 2),
            "power_kw": round(p["power"], 2),
            "specific_kwh_t": round(p["specific"], 2),
            "active_alarms": p["activeAlarms"],
            "aw_thickness_um": a.get("thickness"),
            "aw_sigma2_pct": a.get("sigma"),
            "aw_pump_rpm": a.get("pump"),
            "aw_line_m_min": a.get("line"),
            "aw_throughput_kg_h": a.get("throughput"),
        })

# profiles.csv (64-point cross-direction profiles at phase snapshots)
with (DATA / "profiles.csv").open("w", newline="", encoding="utf-8") as f:
    w = csv.writer(f)
    w.writerow(["phase", "point", "thickness_um"])
    for e in events:
        for i, v in enumerate(e["snapshot"]["profile"]):
            w.writerow([e["phase"], i, v])

# writes.csv
with (DATA / "writes.csv").open("w", newline="", encoding="utf-8") as f:
    cols = ["t_wall_s", "iso", "phase", "side", "node", "tag", "from", "to", "ok", "code", "ack", "readback", "message"]
    w = csv.DictWriter(f, fieldnames=cols)
    w.writeheader()
    for x in writes:
        w.writerow({
            "t_wall_s": round((x["wall"] - t0_ms) / 1000, 3),
            "iso": x["iso"],
            "phase": x["phase"],
            "side": x["side"],
            "node": x.get("node") or x.get("name"),
            "tag": x.get("tag", ""),
            "from": x.get("from"),
            "to": x.get("to"),
            "ok": x.get("ok", x.get("code") == 0),
            "code": x.get("code", ""),
            "ack": x.get("ack", ""),
            "readback": x.get("readback", ""),
            "message": x.get("message", ""),
        })

# plant journal (exactly the run's writes; the twin was restarted for this run)
with (DATA / "plant_journal.csv").open("w", newline="", encoding="utf-8") as f:
    cols = ["seq", "wall_iso", "sim_iso", "source", "protocol", "node", "tag", "prev", "value", "result", "message"]
    w = csv.DictWriter(f, fieldnames=cols)
    w.writeheader()
    for e in sorted(summary.get("plantJournal", []), key=lambda x: x["seq"]):
        w.writerow({
            "seq": e["seq"], "wall_iso": iso(e["wall"]), "sim_iso": iso(e["at"]),
            "source": e["source"], "protocol": e["protocol"], "node": e["nodeId"], "tag": e["tagId"],
            "prev": e["prev"], "value": e["value"], "result": e["result"], "message": e["message"],
        })

# platform ledger, filtered to the run window
aw_start = datetime.fromisoformat(t0_iso.replace("Z", "+00:00")).timestamp() * 1000
with (DATA / "aw_ledger.csv").open("w", newline="", encoding="utf-8") as f:
    cols = ["anchor", "at_iso", "node_id", "prev", "new", "source"]
    w = csv.DictWriter(f, fieldnames=cols)
    w.writeheader()
    for a in summary.get("awJournal", {}).get("anchors", []):
        at_ms = datetime.fromisoformat(a["at"]).timestamp() * 1000
        if at_ms < aw_start:
            continue
        w.writerow({
            "anchor": a["id"], "at_iso": a["at"], "node_id": a["nodeId"],
            "prev": a["prevValue"], "new": a["newValue"], "source": a["source"],
        })

# summary with the headline numbers
def phase_snapshot(name):
    for e in events:
        if e["phase"] == name:
            return e["snapshot"]
    return None


out = {
    "run": run_id,
    "started_at": t0_iso,
    "ended_at": summary["endedAt"],
    "samples": len(samples),
    "phases": {k: v for k, v in marks},
    "baseline": phase_snapshot("baseline"),
    "disturbed": phase_snapshot("disturbance-settled"),
    "corrected": phase_snapshot("pump-settled"),
    "final": phase_snapshot("final"),
    "writes": writes,
    "plant_journal": summary.get("plantJournal", []),
    "aw_anchors": summary.get("awJournal", {}).get("anchors", []),
}
(DATA / "summary.json").write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8")
print(json.dumps({
    "run": run_id, "samples": len(samples), "writes": len(writes),
    "baseline": {k: out["baseline"][k] for k in ("thicknessPv", "sigma2", "throughput", "specific")},
    "disturbed": {k: out["disturbed"][k] for k in ("thicknessPv", "sigma2", "throughput", "specific")},
    "corrected": {k: out["corrected"][k] for k in ("thicknessPv", "sigma2", "throughput", "specific")},
    "final": {k: out["final"][k] for k in ("thicknessPv", "sigma2", "throughput", "specific")},
}, indent=2))
