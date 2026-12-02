"""Annotate the equipment in Figure 1 with the retained BOPET run.

Run: python -I tools/make_fig1_jms.py
The script crops the illustration at native resolution. All annotations and
operation marks are vector objects. Thickness means use the twin logger's
thickness_pv, with the inclusive window bounds from Supplementary Data S2.
"""
import csv
import json
import shutil
from itertools import combinations
from pathlib import Path
from statistics import fmean

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Circle, FancyArrowPatch, FancyBboxPatch
from matplotlib.text import Text
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
ART = ROOT / "figures"
DATA = ROOT / "data"
WIDTH = 238
HEIGHT = 182
INK = "#172833"
MUTED = "#465A65"
NEUTRAL = "#90A1A8"
EXTERNAL = "#85542D"
PLATFORM = "#275A79"
GAUGE = "#1D665F"

matplotlib.rcParams.update({
    "font.family": "DejaVu Sans",
    "pdf.fonttype": 42,
    "svg.fonttype": "none",
    "svg.image_inline": True,
    "svg.hashsalt": "jms-bopet-figure-1",
})


def read_csv(name):
    with (DATA / name).open(newline="", encoding="utf-8-sig") as stream:
        return list(csv.DictReader(stream))


def window_mean(samples, bounds):
    start, end = bounds
    retained = [float(row["thickness_pv"]) for row in samples
                if start <= float(row["t_wall_s"]) <= end]
    return fmean(retained), len(retained)


def setpoint_pair(write):
    return f"{float(write['from']):g} → {float(write['to']):g}"


def label(ax, x, y, text, *, size=7.6, color=INK, bold=False, align="left",
          linespacing=1.06):
    return ax.text(x, y, text, ha=align, va="center", color=color, fontsize=size,
                   fontweight="bold" if bold else "normal", linespacing=linespacing, zorder=6)


def card(ax, x, y, width, height, color, fill):
    ax.add_patch(FancyBboxPatch((x, y), width, height, boxstyle="round,pad=0,rounding_size=2",
                                facecolor=fill, edgecolor=color, linewidth=.82, zorder=4))


def step(ax, x, y, number, color):
    ax.add_patch(Circle((x, y), radius=4.45, facecolor=color, edgecolor="none", zorder=5))
    label(ax, x, y + .1, str(number), size=7.3, color="white", bold=True, align="center")


def arrow(ax, start, end, color, *, linestyle="-"):
    ax.add_patch(FancyArrowPatch(start, end, arrowstyle="-|>", mutation_scale=6.8,
                                linewidth=.9, color=color, linestyle=linestyle,
                                shrinkA=0, shrinkB=0, zorder=3))


def figure():
    summary = json.loads((DATA / "summary.json").read_text(encoding="utf-8"))
    samples = read_csv("experiment.csv")
    writes = read_csv("writes.csv")
    reconciliation = read_csv("reconciliation.csv")
    disturbance, = [row for row in writes if row["side"] == "plant-hmi"]
    correction, = [row for row in writes if row["side"] == "agentworkshop-recipe"]
    device_record, = [row for row in reconciliation if row["ledger_source"] == "agent"]
    disturbed, n_disturbed = window_mean(samples, summary["windows_s"]["disturbed"])
    recovered, n_recovered = window_mean(samples, summary["windows_s"]["recovered"])
    first_band_write = min(float(row["t_wall_s"]) for row in writes if row["phase"] == "band")
    if (correction["ack"] != "readback-verified"
            or float(correction["to"]) != float(correction["readback"])
            or device_record["matched"] != "matched"
            or float(device_record["new"]) != float(correction["readback"])
            or device_record["protocol"] != "modbus-tcp"):
        raise ValueError("S2 does not record the expected matched Modbus TCP pump readback")
    if disturbance["node"] != "LCS08" or device_record["node"] != "PLC02":
        raise ValueError("S2 does not record the expected local HMI line-speed write")
    if not (float(disturbance["t_wall_s"]) < summary["windows_s"]["disturbed"][0]
            <= summary["windows_s"]["disturbed"][1] < float(correction["t_wall_s"])
            < summary["windows_s"]["recovered"][0]
            <= summary["windows_s"]["recovered"][1] < first_band_write):
        raise ValueError("S2 windows do not bracket the reported sequence")

    fig = plt.figure(figsize=(WIDTH / 72, HEIGHT / 72), dpi=144, facecolor="white")
    ax = fig.add_axes((0, 0, 1, 1), xlim=(0, WIDTH), ylim=(HEIGHT, 0))
    ax.set_axis_off()

    with Image.open(ART / "Figure_1-equipment-image.png") as image:
        # White space removed above and below the native banner.
        equipment = image.convert("RGB").crop((10, 190, image.width - 10, 555))
    image_width = WIDTH - 8
    image_height = image_width * equipment.height / equipment.width
    equipment_top = 64
    ax.imshow(equipment, extent=(4, WIDTH - 4, equipment_top + image_height, equipment_top),
              interpolation="none", aspect="auto", zorder=1)

    # The original image shows the omitted section as open web between chill roll and gauge.
    for x in (126, 130):
        ax.plot((x - 1, x + 1), (87, 83), color=MUTED, lw=0.9, zorder=2)
    equipment_labels = []
    for target_x, label_x, name, color in (
        (27, 24, "Extruder", INK),
        (69, 69, "Melt\npump", PLATFORM),
        (100, 105, "Die and\nchill roll", INK),
        (164, 162, "Thickness\ngauge", GAUGE),
        (212, 213, "Winder", INK),
    ):
        ax.plot((target_x, target_x, label_x), (101, 107, 110), color=NEUTRAL, lw=.55, zorder=2)
        ax.plot(target_x, 101, marker="o", ms=1.8, color=color, zorder=3)
        equipment_labels.append(label(ax, label_x, 119, name, color=color,
                                      bold=True, align="center"))

    card(ax, 5, 4, 116, 44, PLATFORM, "#F4F8FA")
    step(ax, 14, 12, 3, PLATFORM)
    pump_labels = [
        label(ax, 22, 12, "Write pump setpoint", size=7.9, color=PLATFORM, bold=True),
        label(ax, 11, 22, "Modbus TCP · Proxy approval", size=7.3),
        label(ax, 11, 31, f"PLC02 · {setpoint_pair(correction)} rpm", size=7.3),
    ]
    matching_rpm = float(correction["readback"])
    pump_labels.append(label(ax, 11, 40, f"Matching readback: {matching_rpm:g} rpm", size=7.3))
    arrow(ax, (69, 48), (69, 81), PLATFORM)
    arrow(ax, (77, 81), (77, 48), PLATFORM, linestyle=(0, (2.5, 2)))

    card(ax, 128, 4, 105, 35, EXTERNAL, "#FCF8F1")
    step(ax, 137, 12, 1, EXTERNAL)
    speed_labels = [
        label(ax, 145, 12, "Set master speed", size=7.85, color=EXTERNAL, bold=True),
        label(ax, 134, 22, "Local HMI · HTTP · LCS08", size=7.3),
        label(ax, 134, 31, f"{setpoint_pair(disturbance)} m/min", size=7.3),
    ]
    # The HMI changes the master line-speed setpoint, not a named individual drive.
    ax.plot((180, 180), (39, 55), color=EXTERNAL, lw=.8, zorder=3)
    arrow(ax, (121, 55), (230, 55), EXTERNAL)
    ax.plot((121, 121), (55, 83), color=EXTERNAL, lw=.52, ls=(0, (1.7, 2.4)), zorder=2)
    ax.plot((226, 226), (55, 81), color=EXTERNAL, lw=.52, ls=(0, (1.7, 2.4)), zorder=2)

    card(ax, 5, 136, 112, 42, MUTED, "#F7F8F8")
    process_labels = [
        label(ax, 11, 144, "Film formation", size=7.9, color=INK, bold=True),
        label(ax, 11, 153, "Extrude → meter → cast", size=7.3),
        label(ax, 11, 162, "Log measured speeds", size=7.3),
        label(ax, 11, 171, "Orientation omitted at //", size=7.3, color=MUTED),
    ]
    ax.plot((13, 13, 112, 112), (129, 134, 134, 129), color=MUTED, lw=.7, zorder=2)
    ax.plot((58, 58), (134, 136), color=MUTED, lw=.7, zorder=2)

    card(ax, 124, 133, 109, 45, GAUGE, "#F1F8F6")
    gauge_labels = [
        label(ax, 130, 141, "QCS07 · MQTT read", size=7.7, color=GAUGE, bold=True),
        label(ax, 130, 150, "Twin gauge window means", size=7.3, color=MUTED),
        label(ax, 141, 160, f"Disturbed {disturbed:.2f} μm", size=7.3),
        label(ax, 141, 170, f"Later mean {recovered:.2f} μm", size=7.3),
    ]
    step(ax, 133, 160, 2, GAUGE)
    step(ax, 133, 170, 4, GAUGE)
    ax.plot((164, 186), (81, 81), color=GAUGE, lw=.82, zorder=3)
    ax.plot(164, 81, marker="o", ms=2.2, color=GAUGE, zorder=3)
    arrow(ax, (186, 81), (186, 133), GAUGE)

    fig.canvas.draw()
    renderer = fig.canvas.get_renderer()
    for text in fig.findobj(Text):
        if text.get_visible() and text.get_text().strip():
            box = text.get_window_extent(renderer)
            if not fig.bbox.contains(box.x0, box.y0) or not fig.bbox.contains(box.x1, box.y1):
                raise ValueError(f"Label outside the page: {text.get_text()}")
    for right, labels in ((121, pump_labels), (233, speed_labels),
                          (117, process_labels), (233, gauge_labels)):
        edge = ax.transData.transform((right - 3, 0))[0]
        for text in labels:
            if text.get_window_extent(renderer).x1 > edge:
                raise ValueError(f"Text does not fit its callout: {text.get_text()}")
    for first, second in combinations(equipment_labels, 2):
        if first.get_window_extent(renderer).overlaps(second.get_window_extent(renderer)):
            raise ValueError(f"Equipment labels collide: {first.get_text()} and {second.get_text()}")

    pdf = ART / "Figure_1.pdf"
    title = "BOPET line equipment annotated with the recorded twin operation"
    fig.savefig(pdf, metadata={"Title": title, "CreationDate": None})
    fig.savefig(ART / "Figure_1.svg", metadata={"Title": title, "Date": None})
    fig.savefig(ART / "Figure_1.preview.png", dpi=300)
    plt.close(fig)
    shutil.copyfile(pdf, ROOT / "source-files" / pdf.name)
    ppi = equipment.width * 72 / image_width
    print(f"Wrote {pdf.name}, editable SVG, and preview at {WIDTH} × {HEIGHT} pt.")
    print(f"Native bitmap: {equipment.width} × {equipment.height} px at {ppi:.1f} ppi.")
    print(f"Twin gauge means: disturbed {disturbed:.2f} μm ({n_disturbed} samples); "
          f"recovered {recovered:.2f} μm ({n_recovered} samples).")


if __name__ == "__main__":
    figure()
