"""Recompute BOPET claims from the retained data and check source figures and S2.

Run: python -I tools/check_claims.py
"""
import base64
import csv
import hashlib
import json
import re
import sys
from collections import Counter
from datetime import datetime
from decimal import Decimal, ROUND_HALF_UP
from io import BytesIO
from pathlib import Path
from statistics import fmean, median
from xml.etree import ElementTree
from zipfile import ZipFile

import pymupdf
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
DATA, ART, SOURCE, UPLOAD = (ROOT / name for name in ("data", "figures", "source-files", "upload"))
RESULTS = []


def check(name, valid, detail=""):
    RESULTS.append(bool(valid))
    print(f"{'PASS' if valid else 'FAIL'}  {name}" + (f"  [{detail}]" if detail else ""))


def read_csv(path):
    with path.open(encoding="utf-8-sig", newline="") as source:
        return list(csv.DictReader(source))


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def sha(data):
    return hashlib.sha256(data).hexdigest()


def digest(path):
    return sha(path.read_bytes())


def compact(text):
    return " ".join(text.split())


def contains(name, text, *expected):
    missing = [part for part in expected if part not in compact(text)]
    check(name, not missing, f"missing={missing}" if missing else "")


def block(source, environment, label):
    pattern = rf"\\begin\{{({environment}\*?)\}}.*?\\end\{{\1\}}"
    return next((item[0] for item in re.finditer(pattern, source, re.S)
                 if rf"\label{{{label}}}" in item[0]), "")


def caption(source, label):
    found = re.search(r"\\caption\{(.*)\}\s*" + re.escape(rf"\label{{{label}}}"), source, re.S)
    return found[1] if found else ""


def image_digest(data):
    with Image.open(BytesIO(data)) as picture:
        return sha(picture.convert("RGB").tobytes())


def audit_figure_1(tex, section, writes, means, counts, reconciliation, summary):
    legend = block(tex, "figure", "fig:control-path")
    introduction = tex.partition(r"\section{Introduction}")[2].partition(r"\section{Related Work}")[0]
    with pymupdf.open(SOURCE / "Figure_1.pdf") as figure:
        labels = " ".join(figure[0].get_text().split())
    hmi, pump = writes[:2]
    contains("Figure 1 follows the archived HMI disturbance and matched pump dispatch",
             labels, "Set master speed", "Local HMI · HTTP", f"{hmi['from']} → {hmi['to']} m/min",
             "Write pump setpoint", "Platform · Modbus TCP", f"{pump['from']} → {pump['to']} rpm",
             f"Readback: {pump['readback']} rpm")
    contains("Figure 1 separates disturbed and later twin gauge window means from the pump readback",
             labels, f"Film thins {means['disturbed']:.2f} µm window mean",
             f"Film recovers {means['recovered']:.2f} µm window mean", "Thickness gauge", "Gauge observation")
    # The sequence bar prints the twin-journal write times and the wall-clock bounds of the two gauge windows.
    hmi_time, pump_time = (f"{float(row['plant_t_s']):.1f} s" for row in reconciliation[:2])
    window_spans = [f"{low:.1f}–{high:.1f} s"
                    for low, high in (summary["windows_s"]["disturbed"], summary["windows_s"]["recovered"])]
    contains("Figure 1 sequence bar gives the recorded write times and gauge window bounds",
             labels, hmi_time, pump_time, *window_spans)
    check("Figure 1 caption gives the verified sample count for both means",
          counts[1:3] == [9, 9] and "mean of nine twin gauge samples" in legend)
    check("Figure 1 caption distinguishes the twin-journal clock from the runner result clock",
          "elapsed wall-clock seconds from the twin journal" in legend and "dispatch-result log" not in legend)
    check("Introduction and the BOPET section link the case, interface evidence, time series, and ledgers",
          all(reference in introduction for reference in (
              r"\ref{fig:control-path}", r"\ref{sec:eval-bopet}"))
          and all(reference in section for reference in (
              r"\ref{fig:control-path}", r"\ref{fig:bopet-flow}",
              r"\ref{fig:bopet-data}", r"\ref{tab:bopet-ledgers}")))


def audit_figure_7(summary, captures, t0, samples, writes, means, delay, text):
    manifest = read_json(ART / "Figure_7.manifest.json")
    pdf_path, master_path = ART / "Figure_7.pdf", ART / "Figure_7.drawio"
    print_master = ART / manifest.get("print_master", master_path.name)
    check("Fig. 7 assets match the author master, print master and manuscript copy",
          manifest["run"] == summary["run"]
          and digest(pdf_path) == digest(SOURCE / pdf_path.name)
          and all(digest(path) == manifest["files_sha256"][path.name] for path in (master_path, print_master)))
    hmi, pump, first_band, *_, last_band = writes
    start, dispatch, band_start = [float(row["t_wall_s"]) for row in (hmi, pump, first_band)]
    fixtures = manifest["fixtures"]
    anchors = {"before": "D-s5-en", "after": "P-s5-en"}
    retained = {}
    for state, name in anchors.items():
        clock = (datetime.fromisoformat(captures[name]["at"]) - t0).total_seconds()
        retained[state] = min(samples, key=lambda row: abs(float(row["t_wall_s"]) - clock))
    before, after = [float(retained[state]["t_wall_s"]) for state in anchors]
    check("Fig. 7 uses the two retained samples nearest the original gauge capture anchors",
          start < before < dispatch < dispatch + delay <= after < band_start
          and all(fixtures[state]["anchor_capture"] == name
                  and float(retained[state]["t_wall_s"]) == fixtures[state]["sample_t_s"]
                  for state, name in anchors.items()), (before, after))
    contains("Fig. 7 caption distinguishes the recorded path, replay and observation scopes",
             text, "scripted proposal", "proxy approval", "dashed return", "not a recorded step",
             "window means", "instantaneous", "two composite snapshots", "re-rendered",
             "48.1~s", "20.7~s after the dispatch-result log", "transport acknowledgment only")

    # Four rendered crops share two fixtures, not four independently preserved full snapshots.
    frames = manifest["frames"]
    frame_digests = []
    for frame in frames:
        path = ART / frame["file"]
        check(f"Fig. 7 retained frame bytes for {path.stem}", digest(path) == frame["sha256"], frame["file"])
        with Image.open(path) as picture:
            check(f"Fig. 7 frame pixels match {path.stem}", list(picture.size) == frame["pixels"], picture.size)
        frame_digests.append(image_digest(path.read_bytes()))
    check("Fig. 7 pairs extruder and gauge views at each replay sample",
          [(frame["frame"], frame["segment"]) for frame in frames]
          == [(state, segment) for state in anchors for segment in ("s2", "s5")]
          and all(frame["sample_t_s"] == fixtures[frame["frame"]]["sample_t_s"] for frame in frames))
    check("Fig. 7 replay fixture values match the retained samples",
          all(digest(ART / row["file"]) == row["sha256"]
              and all(row[key] == float(retained[state][field]) for key, field in
                      (("mean_um", "thickness_pv"), ("pump_sp", "pump_sp"), ("line_speed_sp", "line_sp")))
              for state, row in fixtures.items()),
          f"{fixtures['before']['mean_um']:.3f} / {fixtures['after']['mean_um']:.3f} µm")

    # the editable master: four embedded pictures, native text, badges and arrows
    xml = print_master.read_text(encoding="utf-8")
    embedded = re.findall(r"image=data:image/png,([A-Za-z0-9+/=]+);", xml)
    native = [image_digest(base64.b64decode(blob)) for blob in embedded]
    cells = xml.count("<mxCell")
    texts = xml.count("text;html=1")
    arrows = xml.count('edge="1"')
    check("Fig. 7 draw.io master holds the four bitmaps plus native text and arrows",
          len(embedded) == 4 and Counter(native) == Counter(frame_digests)
          and cells - 2 == manifest["objects"] and texts >= 30 and arrows >= 8,
          f"{cells - 2} objects, {texts} texts, {arrows} arrows")

    with pymupdf.open(pdf_path) as pdf:
        page = pdf[0]
        images = page.get_image_info()
        # the manuscript includes Figure_7.pdf at its natural size
        ppi = [min(img["width"] * 72 / (img["bbox"][2] - img["bbox"][0]),
                   img["height"] * 72 / (img["bbox"][3] - img["bbox"][1])) for img in images]
        embed = [sha(pymupdf.Pixmap(pdf, img[0]).samples) for img in page.get_images()]
        check("Fig. 7 PDF retains the frame pixels at high resolution and native vector artwork",
              len(pdf) == 1 and len(images) == 4 and len(page.get_drawings()) >= 15
              and Counter(embed) == Counter(frame_digests) and min(ppi, default=0) >= 500,
              f"minimum {min(ppi, default=0):.0f} ppi at print width")
        # the master is exported at 1 px = 1 pt and included at \textwidth: page and frames are exact
        placed = [[round(v, 2) for v in img["bbox"]] for img in images]
        expected = [[frame["rect_pt"][0], frame["rect_pt"][1], frame["rect_pt"][0] + frame["rect_pt"][2],
                     frame["rect_pt"][1] + frame["rect_pt"][3]] for frame in frames]
        check("Fig. 7 PDF page is the designed print size with every frame at its designed place",
              all(abs(a - b) <= 0.15 for a, b in zip((page.rect.width, page.rect.height), manifest["page_pt"]))
              and all(all(abs(a - b) <= 0.15 for a, b in zip(p, e)) for p, e in zip(placed, expected)),
              f"{page.rect.width:.2f} x {page.rect.height:.2f} pt")
        spans = [span for block in page.get_text("dict")["blocks"] for line in block.get("lines", [])
                 for span in line["spans"] if span["text"].strip()]
        check("Fig. 7 PDF vector labels are at least 8 pt and inside the page",
              bool(spans) and min(span["size"] for span in spans) >= 7.98
              and all(0 <= span["bbox"][0] < span["bbox"][2] <= page.rect.width
                      and 0 <= span["bbox"][1] < span["bbox"][3] <= page.rect.height for span in spans),
              f"smallest {min(span['size'] for span in spans):.1f} pt, {len(spans)} spans")
        pdf_text = page.get_text()
    changes = " → ".join([first_band["from"], *(row["to"] for row in writes[2:])])
    expected_labels = [
        f"{pump['from']} → {pump['to']} rpm", f"{pump['readback']} rpm", f"{pump['from']} rpm",
        f"Modbus TCP · {dispatch:.1f} s", f"+{delay:.1f} s",
        f"{hmi['from']} → {hmi['to']} m/min", f"{start:.1f} s",
        f"{changes} µm", f"{band_start:.1f}–{float(last_band['t_wall_s']):.1f} s",
        *(f"Replayed sample · {time:.2f} s" for time in (before, after)), f"{means['disturbed']:.2f} µm",
        f"{means['recovered']:.2f} µm", "Propose", "Scripted proxy", "Approve", "ADC band · MQTT",
        "Dispatch", "Read back", "Recovery", "Below LSL", "In spec", "Design-only return",
        "Platform record", "Gauge observation", "Transport acknowledgment only",
    ]
    # text extraction may drop the thin spaces around the arrow glyph; compare without them
    arrow_tight = lambda s: re.sub(r"\s*→\s*", "→", compact(s))
    missing = [part for part in expected_labels if arrow_tight(part) not in arrow_tight(pdf_text)]
    check("Fig. 7 PDF labels agree with the archived run", not missing, f"missing={missing}" if missing else "")


def audit_figure_8(events, text, counts):
    manifest = read_json(ART / "Figure_8.manifest.json")
    pdf_path = ART / "Figure_8.pdf"
    expected = manifest["output_sha256"]
    check("Fig. 8 exactly matches the selected Origin PDF and native project",
          digest(pdf_path) == digest(SOURCE / pdf_path.name) == expected["Figure_8_final.origin.pdf"]
          and digest(ART / "Figure_8.opju") == expected["Figure_8_final.opju"])
    check("Fig. 8 source data digests and exact event markers match",
          all(digest(DATA / name) == expected_sha for name, expected_sha in manifest["data_sha256"].items())
          and manifest["count"] == counts and manifest["write_markers_s"] == events)
    with pymupdf.open(pdf_path) as pdf:
        check("Fig. 8 is a single-page vector export",
              len(pdf) == 1 and bool(pdf[0].get_drawings()) and not pdf[0].get_image_info())
    markers = [f"{time:.1f}" for time in events]
    contains("Fig. 8 caption describes the selected panels and runner events", text,
             f"{counts['samples']} samples", "20-fold", "(a)", "melt-pump speed", "(b)", r"$2\sigma$",
             "(c)", "Mass throughput and specific energy", "(d)", "64 cross-web positions",
             f"{markers[0]}~s", f"{markers[1]}~s", f"{', '.join(markers[2:])}~s")
    check("Fig. 8 caption uses four panels", re.findall(r"\(([a-z])\)", text) == list("abcd"))


def audit_s2(writes, reconciliation, window_counts, summary):
    products = {"experiment.csv": "Data_S2_regulation_run_samples.csv",
                "profiles.csv": "Data_S2_cross_web_profiles.csv"}
    for original, supplement in products.items():
        check(f"S2 preserves {original} byte for byte", digest(DATA / original) == digest(UPLOAD / supplement))
    records = read_csv(UPLOAD / "Data_S2_write_ledgers.csv")
    check("S2 ledger uses stable event IDs W1–W5",
          [row["event_id"] for row in records] == [f"W{i}" for i in range(1, 6)]
          and all("step" not in row for row in records))
    write_fields = {"wall_s": "t_wall_s", "iso": "iso", "old_value": "from", "new_value": "to",
                    "platform_ack": "ack", "platform_readback": "readback", "approval_card": "card_id"}
    ledger_fields = {"twin_journal_wall_s": "plant_t_s", "platform_ledger_wall_s": "ledger_t_s",
                     "platform_ledger_anchor": "anchor", "platform_ledger_source": "ledger_source",
                     "plant_journal_source": "source", "plant_result": "result",
                     "lag_ms_plant_minus_platform": "lag_ms"}
    check("S2 preserves the runner clocks, changes, grades and both ledger clocks",
          len(records) == len(writes) == len(reconciliation)
          and all(all(row[a] == write[b] for a, b in write_fields.items())
                  and all(row[a] == ledger[b] for a, b in ledger_fields.items())
                  for row, write, ledger in zip(records, writes, reconciliation)))
    dictionary = (UPLOAD / "Data_S2_README.txt").read_text(encoding="utf-8")
    bounds = [f"{name} {low:.3f} to {high:.3f} s n = {n}"
              for (name, (low, high)), n in zip(summary["windows_s"].items(), window_counts)]
    contains("S2 dictionary documents the supplied data, window bounds/counts and time bases",
             dictionary, *products.values(), "Data_S2_write_ledgers.csv",
             "runner's recorded event time", "twin_journal_wall_s", "platform_ledger_wall_s",
             *bounds, "192 rows total")


def audit_ledger(text, writes, reconciliation, summary):
    matched = [row for row in reconciliation if row["matched"] == "matched"]
    lags = [(Decimal(row["plant_t_s"]) - Decimal(row["ledger_t_s"])) * 1000 for row in matched]
    check("BOPET has four one-to-one platform matches and a twin-only HMI write",
          len(reconciliation) == 5 and len(matched) == len({row["anchor"] for row in matched}) == 4
          and [row["ledger_source"] for row in matched] == ["agent", "manual", "manual", "manual"]
          and reconciliation[0]["matched"] == "plant-only"
          and not any(reconciliation[0][key] for key in ("anchor", "ledger_t_s", "lag_ms"))
          and summary["reconciliation"]["unmatched_platform_anchors"] == 0
          and all(row["result"] == "ACCEPTED" for row in reconciliation))
    check("BOPET ledger offsets are -10, -4, -4 and -3 ms",
          lags == [Decimal(row["lag_ms"]) for row in matched] == [-10, -4, -4, -3], lags)
    check("BOPET setpoint changes agree across the write and reconciliation records",
          [(row["from"], row["to"]) for row in writes] == [(row["prev"], row["new"]) for row in reconciliation])
    check("BOPET records distinguish readback and transport acknowledgment grades",
          [(row["ack"], row["readback"]) for row in writes] ==
          [("", ""), ("readback-verified", "261")] + [("transport-ack", "")] * 3)
    table = text.partition(r"\midrule")[2].partition(r"\bottomrule")[0]
    displayed = [[compact(cell) for cell in row.split("&")] for row in table.split(r"\\") if row.strip()]
    actual = [(re.findall(r"\$\s*([\d.]+)\s*\\(?:to|rightarrow)\s*([\d.]+)\s*\$", row[0]), row[-3:])
              for row in displayed]
    expected = [([(row["prev"], row["new"])],
                 [row["plant_t_s"], row["ledger_t_s"] or "N/A",
                  "$" + f"{Decimal(row['lag_ms']):.0f}" + "$" if row["lag_ms"] else "N/A"])
                for row in reconciliation]
    check("BOPET Table 11 reports the correct setpoints and both clocks row by row", actual == expected)
    contains("BOPET Table 11 defines the clock difference and its interpretation",
             caption(text, "tab:bopet-ledgers"), "elapsed wall-clock seconds", "journal", "ledger", "network latency")


def audit_run(text, samples, writes, reconciliation, summary, raw_summary):
    sample_times = [float(row["t_wall_s"]) for row in samples]
    gaps = [b - a for a, b in zip(sample_times, sample_times[1:])]
    duration, cadence = sample_times[-1] - sample_times[0], median(gaps)
    scale = summary["time_scale"]
    windows = {phase: [row for row in samples if lo <= float(row["t_wall_s"]) <= hi]
               for phase, (lo, hi) in summary["windows_s"].items()}
    counts = [len(rows) for rows in windows.values()]
    check("BOPET timing and window counts agree with the 439 retained samples",
          len(samples) == summary["samples"] == 439 and 0 < min(gaps) and max(gaps) < 0.6
          and round(cadence, 3) == 0.527 and round(duration) == 231
          and scale == 20 and round(duration * scale / 60) == 77
          and counts == [20, 9, 9, 15]
          and counts == [summary["stats"][phase]["thickness_um"]["n"] for phase in windows], counts)

    def averages(field):
        return {phase: fmean(float(row[field]) for row in rows) for phase, rows in windows.items()}

    means = averages("thickness_pv")
    lsl, usl = (summary["limits"][tag] for tag in ("lsl_um", "usl_um"))
    check("BOPET window thickness matches the summary and specifications",
          all(abs(mean - summary["stats"][phase]["thickness_um"]["mean"]) < 1e-9
              for phase, mean in means.items()) and (lsl, usl) == (24.5, 25.5))
    t_hmi, t_pump, t_band, *_ = [float(row["t_wall_s"]) for row in writes]
    disturbance = [row for row in samples if t_hmi < float(row["t_wall_s"]) < t_pump]
    correction = [row for row in samples if t_pump < float(row["t_wall_s"]) < t_band]
    undershoot = min(float(row["thickness_pv"]) for row in disturbance)
    overshoot = max(float(row["thickness_pv"]) for row in correction)
    first_alarm = next(row for row in disturbance if "QCS07.QCS_PV_MeanThickness.lo" in row["alarm_ids"].split("|"))
    alarm_delay = (Decimal(first_alarm["t_wall_s"]) - Decimal(writes[0]["t_wall_s"])).quantize(
        Decimal("0.1"), rounding=ROUND_HALF_UP)
    recovery_time = next(float(row["t_wall_s"]) for row in correction
                         if abs(float(row["thickness_pv"]) - float(row["thickness_sp"])) <= 0.02
                         and int(row["active_alarms"]) == 0)
    delay = recovery_time - t_pump
    check("BOPET transients and recovery agree with the sampled series",
          abs(undershoot - summary["transients"]["disturbance_min"]["um"]) < 1e-9
          and abs(overshoot - summary["transients"]["recovery_max"]["um"]) < 1e-9
          and round(delay, 1) == 20.7 and abs(delay - summary["transients"]["back_in_spec"]["after_dispatch_s"]) < 1e-9,
          f"{undershoot:.3f}, {overshoot:.3f} µm; recovery {delay:.3f} s")
    alarm_limits = [alarm["limit"] for alarm in raw_summary["baselines"]["disturbed"]["alarms"]]
    check("BOPET low-alarm threshold is below the product's lower specification",
          alarm_limits == [24.4] and alarm_limits[0] < lsl, alarm_limits)
    contains("BOPET text matches sampling, elapsed times, limits and thickness results", text,
             "439 samples", f"{duration:.0f}~s", f"{cadence:.3f}~s", f"{duration * scale / 60:.0f}~min",
             "20, 9, 9, and 15", "latest thickness available from the platform", rf"{lsl:.1f}--{usl:.1f}~$\mu$m", rf"{alarm_limits[0]:.1f}~$\mu$m",
             *(rf"{value:.2f}~$\mu$m" for value in
               (undershoot, overshoot, means["disturbed"], lsl - means["disturbed"], means["recovered"], means["final"])),
             f"{alarm_delay}~s", r"0.02~$\mu$m", "no active alarm", f"{delay:.1f}~s", f"{delay * scale / 60:.1f}~min")

    t0 = datetime.fromisoformat(samples[0]["iso"])
    card = summary["card"]
    card_delay = float(reconciliation[1]["plant_t_s"]) - (datetime.fromisoformat(card["createdAt"]) - t0).total_seconds()
    check("BOPET card, batch, confirmation and delay agree",
          card["id"] == writes[1]["card_id"] and round(card_delay, 1) == 6.0
          and all(value in summary["pump_result_text"] for value in ("rr-6a3dba24", "(1/1", "回读=261")),
          f"{card_delay:.3f} s")
    contains("BOPET text identifies scripted approval, recorded identifiers and evidence roles", text,
             "scripted proxy", r"recipe\_propose", "operator route", f"{card_delay:.1f}~s",
             f"{writes[1]['readback']}~rpm (1/1", card["id"], "rr-6a3dba24",
             "3--10~ms", "transport acknowledgment")
    endpoints = ("baseline", "final")
    mean_throughput, mean_energy, mean_power, mean_cd = (
        averages(field) for field in ("throughput_kg_h", "specific_kwh_t", "power_kw", "sigma2_pct")
    )
    throughput, energy, power, cd = (
        [series[key] for key in endpoints] for series in (mean_throughput, mean_energy, mean_power, mean_cd)
    )
    gain = 100 * (throughput[1] / throughput[0] - 1)
    energy_change = 100 * (energy[1] / energy[0] - 1)
    contains("BOPET baseline/final contrasts agree with the sampled means", text,
             *(f"{value:,.0f}".replace(",", "{,}") for value in throughput + power),
             *(f"{value:.1f}" for value in energy), *(rf"{value:.2f}\%" for value in cd),
             rf"{gain:+.1f}$\%", rf"{energy_change:+.1f}$\%")
    keys = ("line_sp", "pump_sp", "thickness_sp", "band_um")
    check("BOPET archived initial and final setpoints agree with the procedure",
          [samples[0][key] for key in keys] == ["300", "245", "25", "0.8"]
          and [samples[-1][key] for key in keys] == ["320", "261", "25", "0.5"])
    contains("BOPET procedure reports the relevant setpoints and band change",
             text, "300~m/min", "245~rpm", "320~m/min", "261~rpm", "0.8 to 0.5")
    return counts, means, delay, t0


def main():
    tex = re.sub(r"(?<!\\)%[^\n]*", "", (SOURCE / "Manuscript.tex").read_text(encoding="utf-8"))
    section = tex.partition(r"\label{sec:eval-bopet}")[2].partition(r"\section{")[0]
    # Wide floats can be queued before the subsection so they render beside its text.
    fig7 = block(tex, "figure", "fig:bopet-flow")
    fig8 = block(tex, "figure", "fig:bopet-data")
    cap7, cap8 = caption(fig7, "fig:bopet-flow"), caption(fig8, "fig:bopet-data")
    check("BOPET figure floats include the audited revision files",
          "{Figure_7.pdf}" in fig7 and "{Figure_8.pdf}" in fig8)
    summary = read_json(DATA / "summary.json")
    samples, writes, profiles, reconciliation = (
        read_csv(DATA / name) for name in ("experiment.csv", "writes.csv", "profiles.csv", "reconciliation.csv")
    )
    run = ROOT / "evidence" / f"run-{summary['run']}"
    run_record = read_json(run / f"run-{summary['run']}.json")
    captures = {row["name"]: row for row in read_json(run / "captures.json")}
    counts, means, delay, t0 = audit_run(section, samples, writes, reconciliation, summary, run_record)
    audit_figure_1(tex, section, writes, means, counts, reconciliation, summary)
    audit_ledger(block(section, "table", "tab:bopet-ledgers"), writes, reconciliation, summary)
    groups = Counter((row["phase"], row["kind"]) for row in profiles)
    check("S2 carries eight 64-point profiles, including the three plotted window means",
          set(groups) == {(phase, kind) for phase in means for kind in ("snapshot", "window_mean")}
          and set(groups.values()) == {64}
          and all(sorted(int(row["point"]) for row in profiles
                         if (row["phase"], row["kind"]) == group) == list(range(1, 65)) for group in groups))
    audit_figure_7(summary, captures, t0, samples, writes, means, delay, cap7)
    audit_figure_8([float(row["t_wall_s"]) for row in writes], cap8,
                   {"samples": len(samples), "profiles": len(profiles), "writes": len(writes)})
    audit_s2(writes, reconciliation, counts, summary)
    availability = tex.partition(r"\section*{Data availability}")[2].partition(r"\section")[0]
    contains("Manuscript data-availability statement reflects the updated S2",
             availability, "439-sample", "ledger reconciliation", "cross-web profiles", "data dictionary")
    failures = RESULTS.count(False)
    print(f"\n{len(RESULTS)} checks, {failures} failed")
    return bool(failures)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main())
