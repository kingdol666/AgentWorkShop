"""Single-graph Figure 5 for the Journal of Manufacturing Systems submission.

Shows the recorded part-mass samples of the three valid injection scene--seed
blocks (formerly panel (a) of the composite figure). Same archived samples,
same gap rule, and same encodings as the original panel; no smoothing.

Run: python -I make_fig5_jms.py <S3 ZIP or directory with raw arm CSVs> <output pdf>
"""
import csv
import io
from zipfile import ZipFile
import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.lines import Line2D

data, out = Path(sys.argv[1]), Path(sys.argv[2])
matplotlib.rcParams.update({
    "font.family": "DejaVu Sans", "font.size": 8.5, "axes.labelsize": 8.5,
    "xtick.labelsize": 8.0, "ytick.labelsize": 8.0, "legend.fontsize": 8.0,
    "axes.linewidth": 0.65, "xtick.major.width": 0.65, "ytick.major.width": 0.65,
    "xtick.major.size": 3, "ytick.major.size": 3, "pdf.fonttype": 42,
    "savefig.facecolor": "white", "axes.spines.top": False, "axes.spines.right": False,
})
INK = "#243440"
BLUE = "#24547a"
GREY = "#757c80"
LIGHT = "#d7e8e3"
SEEDS = (44, 45, 46)
STYLES = {44: "-", 45: (0, (5, 2)), 46: (0, (1.2, 1.7))}
BLOCK = {44: "04", 45: "07", 46: "10"}


def sample(seed, arm):
    if data.is_file():
        with ZipFile(data) as archive:
            with io.TextIOWrapper(archive.open("paired_samples.csv"), encoding="utf-8", newline="") as handle:
                rows = [row for row in csv.DictReader(handle)
                        if row["batch"] == "later" and row["scene"] == "injection"
                        and int(row["seed"]) == seed and row["arm"] == arm]
    else:
        path = data / f"samples-block-{BLOCK[seed]}-injection-seed{seed}-{arm}.csv"
        with path.open(newline="", encoding="utf-8") as handle:
            rows = list(csv.DictReader(handle))
    assert rows, f"missing archived samples for injection seed {seed}, arm {arm}"
    return [(float(row["offset_s"]), float(row["value"])) for row in rows
            if 0 <= float(row["offset_s"]) <= 180]


def paths(points):
    # Keep observed timestamps and values; break the line at gaps longer than 1.5 s.
    chunks, xs, ys, last = [], [], [], None
    for x, y in points:
        if last is not None and x - last > 1.5 and xs:
            chunks.append((xs, ys))
            xs, ys = [], []
        xs.append(x)
        ys.append(y)
        last = x
    if xs:
        chunks.append((xs, ys))
    return chunks


fig = plt.figure(figsize=(3.5, 2.62))
ax = fig.add_axes([0.125, 0.165, 0.82, 0.635])
ax.axhspan(32.15, 32.85, color=LIGHT, zorder=0)
count = 0
for seed in SEEDS:
    for arm, color, width in (("C0", GREY, 0.6), ("C1", BLUE, 0.85)):
        observed = sample(seed, arm)
        count += len(observed)
        segments = paths(observed)
        assert sum(len(xs) for xs, _ in segments) == len(observed)
        for xs, ys in segments:
            if len(xs) == 1:
                ax.plot(xs, ys, color=color, marker=".", markersize=2.4, linestyle="none")
            else:
                ax.plot(xs, ys, color=color, linestyle=STYLES[seed], lw=width, solid_capstyle="round")
ax.set(xlim=(0, 180), ylim=(31.0, 33.0), xticks=[0, 60, 120, 180], yticks=[31, 32, 33])
ax.set_xlabel("Elapsed time (s)", labelpad=1.5)
ax.set_ylabel("Part mass (g)", labelpad=2)
ax.grid(axis="y", color="#e1e6e7", lw=0.45, zorder=0)
ax.text(0.985, 0.955, "target band", transform=ax.transAxes, ha="right", va="top", fontsize=8, color="#3d5c55")

arm_legend = [Line2D([], [], color=BLUE, lw=1.2, label="Scripted"),
              Line2D([], [], color=GREY, lw=1.2, label="No-write")]
seed_legend = [Line2D([], [], color=INK, lw=1.0, ls=STYLES[s], label="Seed %d" % s) for s in SEEDS]
fig.legend(handles=arm_legend, loc="upper center", bbox_to_anchor=(0.5, 1.012), ncol=2, frameon=False,
           handlelength=1.9, handletextpad=0.5, columnspacing=1.6, borderaxespad=0.0)
fig.legend(handles=seed_legend, loc="upper center", bbox_to_anchor=(0.5, 0.905), ncol=3, frameon=False,
           handlelength=1.9, handletextpad=0.4, columnspacing=1.2, borderaxespad=0.0)

fig.canvas.draw()
from matplotlib.text import Text
visible = [t for t in fig.findobj(Text) if t.get_visible() and t.get_text().strip()]
smallest = min(t.get_fontsize() for t in visible)
box = fig.bbox
for text in visible:
    rect = text.get_window_extent(renderer=fig.canvas.get_renderer())
    if rect.x0 < -0.5 or rect.y0 < -0.5 or rect.x1 > box.x1 + 0.5 or rect.y1 > box.y1 + 0.5:
        raise ValueError("text outside figure: %r" % text.get_text())
fig.savefig(out, facecolor="white")
print("wrote %s; smallest font %.1f pt; %d samples plotted from six arms" % (out, smallest, count))
