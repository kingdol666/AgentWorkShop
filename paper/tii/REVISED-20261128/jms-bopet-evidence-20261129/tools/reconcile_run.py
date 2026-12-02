"""Match the plant-side write journal against the platform ledger for the
BOPET regulation run.  Only tag/value/time-bracket matching is used.

Run:  python -I tools/reconcile_run.py
Out:  data/reconciliation.csv, data/reconciliation.json
"""
from __future__ import annotations

import csv
import json
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"

NODE_MAP = {
    ("PLC02", "EXT_SP_PumpSpeed"): "dw-45b69165",
    ("QCS07", "QCS_SP_ControlBand"): "dw-81bdc688",
}


def parse(iso: str) -> float:
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp() * 1000


def main():
    plant = list(csv.DictReader((DATA / "plant_journal.csv").open(encoding="utf-8")))
    ledger = list(csv.DictReader((DATA / "aw_ledger.csv").open(encoding="utf-8")))
    rows = []
    used = set()
    for p in plant:
        node_id = NODE_MAP.get((p["node"], p["tag"]), "")
        anchor = ""
        ledger_at = ""
        lag = ""
        matched = "plant-only"
        p_at = parse(p["wall_iso"])
        for i, a in enumerate(ledger):
            if i in used or a["node_id"] != node_id:
                continue
            if float(a["prev"]) != float(p["prev"]) or float(a["new"]) != float(p["value"]):
                continue
            lag_ms = p_at - parse(a["at_iso"])
            if abs(lag_ms) > 5000:
                continue
            used.add(i)
            anchor = a["anchor"]
            ledger_at = a["at_iso"]
            lag = round(lag_ms, 1)
            matched = "matched"
            break
        rows.append({
            "plant_seq": p["seq"],
            "plant_wall": p["wall_iso"],
            "protocol": p["protocol"],
            "node": p["node"],
            "tag": p["tag"],
            "prev": p["prev"],
            "new": p["value"],
            "anchor": anchor,
            "ledger_at": ledger_at,
            "lag_ms": lag,
            "matched": matched,
        })

    with (DATA / "reconciliation.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)

    matched = [r for r in rows if r["matched"] == "matched"]
    lags = sorted(float(r["lag_ms"]) for r in matched)
    summary = {
        "plant_writes": len(rows),
        "platform_writes": sum(1 for r in rows if r["protocol"] != "hmi"),
        "plant_only": sum(1 for r in rows if r["matched"] == "plant-only"),
        "matched": len(matched),
        "unmatched_platform": sum(1 for r in rows if r["protocol"] != "hmi") - len(matched),
        "lag_ms": {"min": lags[0], "median": lags[len(lags) // 2], "max": lags[-1]},
    }
    (DATA / "reconciliation.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
