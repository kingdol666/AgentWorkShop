"""Extract one captured BOPET regulation run into the paper-ready tables.

Run:  python -I tools/extract_run.py <run-dir> <package-root>
Reads <run-dir>/run-<id>.jsonl and run-<id>.json (written by tools/run-capture.mjs)
Writes <package-root>/data/{experiment,writes,profiles,plant_journal,aw_ledger,reconciliation,captures}.csv
       <package-root>/data/summary.json

Only the standard library is used (csv/json/statistics), so the numbers in the text can be
recomputed on any machine. Everything is derived from the recorded samples; nothing is typed in.
"""
from __future__ import annotations

import csv
import json
import re
import statistics
import sys
from datetime import datetime
from pathlib import Path

RUN_DIR = Path(sys.argv[1])
ROOT = Path(sys.argv[2])
DATA = ROOT / "data"
DATA.mkdir(parents=True, exist_ok=True)

jsonl_files = sorted(RUN_DIR.glob("run-*.jsonl"))
json_files = sorted(p for p in RUN_DIR.glob("run-*.json"))
if not jsonl_files or not json_files:
    raise SystemExit("run dir must contain run-<id>.jsonl and run-<id>.json")
RUN_ID = jsonl_files[-1].name[len("run-"):-len(".jsonl")]
summary = json.loads((RUN_DIR / f"run-{RUN_ID}.json").read_text(encoding="utf-8"))

rows = [json.loads(l) for l in jsonl_files[-1].read_text(encoding="utf-8").splitlines() if l.strip()]
samples = [r for r in rows if r["kind"] == "sample"]
events = [r for r in rows if r["kind"] == "event"]
writes = [r for r in rows if r["kind"] == "write"]
captures = [r for r in rows if r["kind"] in ("capture", "capture-error")]

T0 = samples[0]["wall"]


def ms(iso: str) -> float:
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp() * 1000


def t_of(wall_ms: float) -> float:
    return (wall_ms - T0) / 1000.0


# ---------------------------------------------------------------- samples
EXP_COLS = [
    "t_wall_s", "iso", "t_sim_s", "phase",
    "line_sp", "line_pv", "pump_sp", "pump_pv",
    "thickness_sp", "thickness_pv", "sigma2_pct", "profile_min_um", "profile_max_um", "usl_um", "lsl_um",
    "band_um", "throughput_kg_h", "power_kw", "specific_kwh_t",
    "active_alarms", "alarm_ids",
    "aw_thickness_um", "aw_sigma_pct", "aw_pump_rpm", "aw_line_m_min", "aw_throughput_kg_h",
]
with (DATA / "experiment.csv").open("w", newline="", encoding="utf-8") as f:
    w = csv.DictWriter(f, fieldnames=EXP_COLS)
    w.writeheader()
    for s in samples:
        p, a = s["plant"], s["aw"]
        prof = p.get("profile") or []
        w.writerow({
            "t_wall_s": f"{t_of(s['wall']):.3f}", "iso": s["iso"], "t_sim_s": p["simS"], "phase": s["phase"],
            "line_sp": p["lineSpeedSp"], "line_pv": p["lineSpeedPv"], "pump_sp": p["pumpSp"], "pump_pv": p["pumpPv"],
            "thickness_sp": p["thicknessSp"], "thickness_pv": p["thicknessPv"], "sigma2_pct": p["sigma2"],
            "profile_min_um": min(prof) if prof else "", "profile_max_um": max(prof) if prof else "",
            "usl_um": p["usl"], "lsl_um": p["lsl"],
            "band_um": p["band"], "throughput_kg_h": p["throughput"], "power_kw": p["power"], "specific_kwh_t": p["specific"],
            "active_alarms": p["activeAlarms"], "alarm_ids": "|".join(x["id"] for x in p["alarms"]),
            "aw_thickness_um": a.get("thickness"), "aw_sigma_pct": a.get("sigma"), "aw_pump_rpm": a.get("pump"),
            "aw_line_m_min": a.get("line"), "aw_throughput_kg_h": a.get("throughput"),
        })

# ---------------------------------------------------------------- writes
W_COLS = ["t_wall_s", "iso", "phase", "side", "route", "node", "tag", "name", "from", "to", "ok", "code", "ack", "readback", "card_id", "message"]
with (DATA / "writes.csv").open("w", newline="", encoding="utf-8") as f:
    w = csv.DictWriter(f, fieldnames=W_COLS)
    w.writeheader()
    for x in writes:
        # 审批路由那一行没有平台写接口的 code，成败取自工具回执：设备证实 1/1 且失败 0
        text = str(x.get("resultText", ""))
        recipe_ok = "已获批准" in text and "设备证实(1/1" in text
        ack = x.get("ack") or (re.search(r"ACK=(\S+)", text).group(1) if re.search(r"ACK=(\S+)", text) else "")
        readback = x.get("readback") or (re.search(r"回读=(\S+)", text).group(1) if re.search(r"回读=(\S+)", text) else "")
        w.writerow({
            "t_wall_s": f"{t_of(x['wall']):.3f}", "iso": x["iso"], "phase": x["phase"], "side": x["side"],
            "route": x.get("route", "local HMI write (plant side)" if x["side"] == "plant-hmi" else "operator governed write (platform console API)"),
            "node": x.get("node", x.get("nodeId", "")), "tag": x.get("tag", ""), "name": x.get("name", ""),
            "from": x["from"], "to": x["to"], "ok": x.get("ok", recipe_ok if "code" not in x else x.get("code") == 0), "code": x.get("code", ""),
            "ack": ack, "readback": readback, "card_id": x.get("cardId", ""), "message": x.get("message", "") or "",
        })

# ---------------------------------------------------------------- event marks
def ev(name):
    for e in events:
        if e["phase"] == name:
            return e
    return None


def snap(name):
    e = ev(name)
    return (e["snapshot"], t_of(e["wall"])) if e and "snapshot" in e else (None, None)


base, t_base = snap("baseline")
dist, t_dist = snap("disturbance-settled")
corr, t_corr = snap("pump-settled")
final, t_final = snap("final")
hmi_w = next(x for x in writes if x["side"] == "plant-hmi")
t_hmi = t_of(hmi_w["wall"])
pump_w = next(x for x in writes if x["side"] == "agentworkshop-recipe")
t_card = t_of(ev("card-pending")["wall"]) if ev("card-pending") else None
band_w = [x for x in writes if x["side"] == "agentworkshop-operator"]
t_band = [t_of(x["wall"]) for x in band_w]

# ---------------------------------------------------------------- windows
WINDOWS = {
    # name: (start, end) in seconds since T0
    "baseline": (t_base + 1.0, t_hmi - 0.5),
    "disturbed": (t_dist - 5.0, t_dist),
    "recovered": (t_corr - 5.0, t_corr),
    "final": (t_final - 8.0, t_final),
}


def in_win(s, a, b):
    t = t_of(s["wall"])
    return a <= t <= b


def win_stats(key, a, b, field, transform=lambda x: x):
    vals = [transform(s[key][field]) for s in samples if in_win(s, a, b) and s[key].get(field) is not None]
    if not vals:
        return None
    return {
        "n": len(vals), "mean": statistics.fmean(vals), "sd": statistics.pstdev(vals) if len(vals) > 1 else 0.0,
        "min": min(vals), "max": max(vals),
    }


# ---------------------------------------------------------------- profiles (snapshot + window mean)
with (DATA / "profiles.csv").open("w", newline="", encoding="utf-8") as f:
    w = csv.writer(f)
    w.writerow(["phase", "kind", "point", "thickness_um"])
    for name, (snp, _) in {"baseline": (base, 0), "disturbed": (dist, 0), "recovered": (corr, 0), "final": (final, 0)}.items():
        for i, v in enumerate(snp["profile"] or []):
            w.writerow([name, "snapshot", i + 1, v])
    for name, (a, b) in WINDOWS.items():
        ps = [s["plant"]["profile"] for s in samples if in_win(s, a, b) and s["plant"].get("profile")]
        if ps:
            for i in range(len(ps[0])):
                w.writerow([name, "window_mean", i + 1, f"{statistics.fmean(p[i] for p in ps):.5f}"])

# ---------------------------------------------------------------- journals
plant_all = sorted(summary.get("plantJournal", []), key=lambda x: x.get("seq", 0))
aw_anchors = summary.get("awJournal", {}).get("anchors", [])
prepare = {}
if (RUN_DIR / "prepare.json").exists():
    prepare = json.loads((RUN_DIR / "prepare.json").read_text(encoding="utf-8"))

with (DATA / "plant_journal.csv").open("w", newline="", encoding="utf-8") as f:
    cols = ["seq", "t_wall_s", "wall_iso", "sim_iso", "source", "protocol", "node", "tag", "prev", "value", "result", "message", "in_run"]
    w = csv.DictWriter(f, fieldnames=cols)
    w.writeheader()
    for e in plant_all:
        tw = t_of(e["wall"])
        if tw < -1500:
            continue  # 只保留本轮（含实验前的缓存同步写入），更早的记录与本次实验无关
        w.writerow({
            "seq": e["seq"], "t_wall_s": f"{tw:.3f}",
            "wall_iso": datetime.fromtimestamp(e["wall"] / 1000).astimezone().isoformat(timespec="milliseconds"),
            "sim_iso": datetime.fromtimestamp(e["at"] / 1000).astimezone().isoformat(timespec="milliseconds"),
            "source": e["source"], "protocol": e["protocol"], "node": e["nodeId"], "tag": e["tagId"],
            "prev": e["prev"], "value": e["value"], "result": e["result"], "message": e["message"],
            "in_run": tw >= 0,
        })

with (DATA / "aw_ledger.csv").open("w", newline="", encoding="utf-8") as f:
    cols = ["anchor", "t_wall_s", "at_iso", "node_id", "prev", "new", "source", "in_run"]
    w = csv.DictWriter(f, fieldnames=cols)
    w.writeheader()
    for a in aw_anchors:
        tw = t_of(ms(a["at"]))
        if tw < -1500:
            continue
        w.writerow({
            "anchor": a["id"], "t_wall_s": f"{tw:.3f}", "at_iso": a["at"], "node_id": a["nodeId"],
            "prev": a["prevValue"], "new": a["newValue"], "source": a["source"], "in_run": tw >= 0,
        })

# ---------------------------------------------------------------- reconciliation (plant journal ↔ platform ledger)
NODE_MAP = {("PLC02", "EXT_SP_PumpSpeed"): "dw-45b69165", ("QCS07", "QCS_SP_ControlBand"): "dw-81bdc688"}
recon, used = [], set()
for e in plant_all:
    tw = t_of(e["wall"])
    if tw < 0:
        continue
    node_id = NODE_MAP.get((e["nodeId"], e["tagId"]), "")
    row = {
        "plant_seq": e["seq"], "plant_t_s": f"{tw:.3f}", "source": e["source"], "protocol": e["protocol"],
        "node": e["nodeId"], "tag": e["tagId"], "prev": e["prev"], "new": e["value"], "result": e["result"],
        "anchor": "", "ledger_t_s": "", "ledger_source": "", "lag_ms": "", "matched": "plant-only",
    }
    for i, a in enumerate(aw_anchors):
        if i in used or a["nodeId"] != node_id:
            continue
        if abs(float(a["prevValue"]) - float(e["prev"])) > 1e-9 or abs(float(a["newValue"]) - float(e["value"])) > 1e-9:
            continue
        lag = e["wall"] - ms(a["at"])
        if abs(lag) > 5000:
            continue
        used.add(i)
        row.update({
            "anchor": a["id"], "ledger_t_s": f"{t_of(ms(a['at'])):.3f}", "ledger_source": a["source"],
            "lag_ms": f"{lag:.1f}", "matched": "matched",
        })
        break
    recon.append(row)
with (DATA / "reconciliation.csv").open("w", newline="", encoding="utf-8") as f:
    w = csv.DictWriter(f, fieldnames=list(recon[0].keys()))
    w.writeheader()
    w.writerows(recon)
lags = [float(r["lag_ms"]) for r in recon if r["matched"] == "matched"]
recon_summary = {
    "plant_writes": len(recon),
    "matched": len(lags),
    "plant_only": sum(1 for r in recon if r["matched"] == "plant-only"),
    "unmatched_platform_anchors": sum(1 for i, a in enumerate(aw_anchors) if i not in used and t_of(ms(a["at"])) >= 0),
    "lag_ms": {"min": min(lags), "median": statistics.median(lags), "max": max(lags)} if lags else None,
    "sources": sorted({r["source"] for r in recon}),
    "ledger_sources": sorted({r["ledger_source"] for r in recon if r["ledger_source"]}),
}

# ---------------------------------------------------------------- captures
with (DATA / "captures.csv").open("w", newline="", encoding="utf-8") as f:
    cols = ["name", "phase", "t_wall_s", "iso", "file", "thickness_um", "sigma2_pct", "pump_sp_rpm", "band_um", "line_sp_m_min", "throughput_kg_h", "active_alarms", "error"]
    w = csv.DictWriter(f, fieldnames=cols)
    w.writeheader()
    for c in captures:
        p = c.get("plant") or {}
        w.writerow({
            "name": c["name"], "phase": c["phase"], "t_wall_s": f"{t_of(ms(c['at'])):.3f}" if "at" in c and c["name"] else "",
            "iso": c.get("at", ""), "file": c.get("file", ""),
            "thickness_um": p.get("thickness"), "sigma2_pct": p.get("sigma2"), "pump_sp_rpm": p.get("pumpSp"),
            "band_um": p.get("band"), "line_sp_m_min": p.get("lineSpeedSp"), "throughput_kg_h": p.get("throughput"),
            "active_alarms": p.get("activeAlarms"), "error": c.get("error", ""),
        })

# ---------------------------------------------------------------- headline numbers
def transients():
    """扰动段与恢复段的极值与时间（全部由样本算出）。"""
    out = {}
    after_hmi = [s for s in samples if t_hmi <= t_of(s["wall"]) <= t_corr]
    low = min(after_hmi, key=lambda s: s["plant"]["thicknessPv"])
    out["disturbance_min"] = {"um": low["plant"]["thicknessPv"], "t_s": t_of(low["wall"]), "alarms": [a["id"] for a in low["plant"]["alarms"]]}
    alarm_on = next((s for s in after_hmi if s["plant"]["alarms"]), None)
    if alarm_on:
        out["first_alarm"] = {"t_s": t_of(alarm_on["wall"]), "ids": [a["id"] for a in alarm_on["plant"]["alarms"]], "um": alarm_on["plant"]["thicknessPv"]}
    after_pump = [s for s in samples if t_of(pump_w["wall"]) <= t_of(s["wall"])]
    high = max(after_pump, key=lambda s: s["plant"]["thicknessPv"])
    out["recovery_max"] = {"um": high["plant"]["thicknessPv"], "t_s": t_of(high["wall"])}
    back = next((s for s in after_pump if abs(s["plant"]["thicknessPv"] - 25.0) <= 0.02 and s["plant"]["alarms"] == []), None)
    if back:
        out["back_in_spec"] = {"t_s": t_of(back["wall"]), "after_dispatch_s": t_of(back["wall"]) - t_of(pump_w["wall"])}
    return out


summary_out = {
    "run": RUN_ID,
    "started_at": samples[0]["iso"], "ended_at": samples[-1]["iso"],
    "samples": len(samples), "sample_interval_s": 0.5,
    "time_scale": 20,
    "marks_s": {
        "baseline_event": t_base, "hmi_line_speed_step": t_hmi, "disturbance_settled": t_dist,
        "approval_card_created": t_card, "pump_dispatch_recorded": t_of(pump_w["wall"]),
        "pump_settled": t_corr, "band_steps": t_band, "final": t_final,
    },
    "windows_s": WINDOWS,
    "stats": {
        name: {
            "thickness_um": win_stats("plant", a, b, "thicknessPv"),
            "sigma2_pct": win_stats("plant", a, b, "sigma2"),
            "throughput_kg_h": win_stats("plant", a, b, "throughput"),
            "specific_kwh_t": win_stats("plant", a, b, "specific"),
            "power_kw": win_stats("plant", a, b, "power"),
            "pump_rpm": win_stats("plant", a, b, "pumpPv"),
            "line_m_min": win_stats("plant", a, b, "lineSpeedPv"),
            "active_alarms_max": win_stats("plant", a, b, "activeAlarms"),
            "aw_thickness_um": win_stats("aw", a, b, "thickness"),
        } for name, (a, b) in WINDOWS.items()
    },
    "limits": {"usl_um": base["usl"], "lsl_um": base["lsl"], "target_um": base["thicknessSp"], "band_baseline_um": base["band"], "band_final_um": final["band"]},
    "transients": transients(),
    "writes": [{k: x.get(k) for k in ("phase", "side", "node", "nodeId", "name", "tag", "from", "to", "ok", "code", "ack", "readback", "cardId")} for x in writes],
    "card": ev("card-pending")["card"] if ev("card-pending") else None,
    "pump_result_text": pump_w.get("resultText"),
    "reconciliation": recon_summary,
    "captures": [{"name": c["name"], "phase": c["phase"], "at": c.get("at"), "error": c.get("error")} for c in captures],
    "prepare_before_run": {"steps": [{k: s.get(k) for k in ("at", "id", "name", "value", "code", "ack", "plant")} for s in prepare.get("steps", [])]},
    "aw_nodes_after": summary.get("awNodes"),
    "aw_runs": summary.get("awRuns"),
}
(DATA / "summary.json").write_text(json.dumps(summary_out, indent=2, ensure_ascii=False), encoding="utf-8")

print(json.dumps({
    "run": RUN_ID, "samples": len(samples),
    "marks_s": {k: (round(v, 1) if isinstance(v, float) else v) for k, v in summary_out["marks_s"].items()},
    "thickness": {k: round(v["thickness_um"]["mean"], 3) for k, v in summary_out["stats"].items()},
    "sigma2": {k: round(v["sigma2_pct"]["mean"], 3) for k, v in summary_out["stats"].items()},
    "throughput": {k: round(v["throughput_kg_h"]["mean"], 1) for k, v in summary_out["stats"].items()},
    "specific": {k: round(v["specific_kwh_t"]["mean"], 1) for k, v in summary_out["stats"].items()},
    "transients": summary_out["transients"],
    "reconciliation": recon_summary,
    "capture_errors": [c["name"] for c in captures if c.get("error")],
}, indent=1, ensure_ascii=False))
