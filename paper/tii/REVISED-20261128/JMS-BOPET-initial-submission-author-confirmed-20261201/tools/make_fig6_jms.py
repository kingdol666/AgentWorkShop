"""Single-graph Figure 6 for the Journal of Manufacturing Systems submission.

Shows the recorded before and after simulated setpoints of the four scripted
approval-route calls (formerly panel (b) of the composite figure). The values
are read from the archived approval-gate record and asserted against the
values stated in the manuscript.

Run: python -I make_fig6_jms.py <S3 ZIP or directory with approval-gate.csv> <output pdf>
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

root, out = Path(sys.argv[1]), Path(sys.argv[2])
matplotlib.rcParams.update({
    "font.family": "DejaVu Sans", "font.size": 8.5, "axes.labelsize": 8.5,
    "xtick.labelsize": 8.0, "ytick.labelsize": 8.0, "legend.fontsize": 8.0,
    "axes.linewidth": 0.65, "xtick.major.width": 0.65, "ytick.major.width": 0.65,
    "xtick.major.size": 3, "ytick.major.size": 3, "pdf.fonttype": 42,
    "savefig.facecolor": "white", "axes.spines.top": False, "axes.spines.right": False,
})
BLUE = "#24547a"
ORANGE = "#d17b36"
GREY = "#6e7780"
INK = "#29343c"

if root.is_file():
    with ZipFile(root) as archive:
        with io.TextIOWrapper(archive.open("approval_route_calls.csv"), encoding="utf-8", newline="") as handle:
            rows = list(csv.DictReader(handle))
else:
    with (root / "approval-gate.csv").open(encoding="utf-8", newline="") as handle:
        rows = list(csv.DictReader(handle))
rows = [row for row in rows if row.get("arm") in ("manual", "auto")]
assert len(rows) == 4, "expected four approval-route records"
before = [float(r["before"]) for r in rows]
after = [float(r["after"]) for r in rows]
assert all(abs(b - e) < 1e-4 for b, e in zip(before, (202, 216, 202, 216))), before
assert all(abs(a - e) < 1e-4 for a, e in zip(after, (204.8, 216, 204.8, 218.8))), after
assert [(r["arm"], r["decision"]) for r in rows] == [
    ("manual", "approved"), ("manual", "rejected"), ("auto", "n/a"), ("auto", "n/a")]

fig = plt.figure(figsize=(3.5, 1.9))
ax = fig.add_axes([0.365, 0.235, 0.625, 0.70])
labels = ["Approval: approved", "Approval: rejected", "Bypass: call 1", "Bypass: call 2"]
colors = [BLUE, ORANGE, GREY, GREY]
for b, a, color, y in zip(before, after, colors, (3, 2, 1, 0)):
    ax.plot([b, a], [y, y], color=color, lw=1.4, zorder=2)
    if b == a:
        ax.scatter([b], [y], s=44, marker="o", facecolor="white", edgecolor=color, linewidth=1.1, zorder=3)
        ax.scatter([a], [y], s=16, marker="s", facecolor=color, edgecolor=color, linewidth=0.6, zorder=4)
    else:
        ax.scatter([b], [y], s=30, marker="o", facecolor="white", edgecolor=color, linewidth=1.1, zorder=3)
        ax.scatter([a], [y], s=22, marker="s", facecolor=color, edgecolor=color, linewidth=0.7, zorder=4)
ax.set_yticks((3, 2, 1, 0), labels=labels)
ax.set_ylim(-0.6, 3.6)
ax.set_xlim(200, 221)
ax.set_xticks((200, 205, 210, 215, 220))
ax.set_xlabel("Simulated setpoint (\u00b0C)", labelpad=2)
ax.grid(axis="x", color="#e3e7ea", lw=0.55, zorder=0)
ax.set_axisbelow(True)
ax.spines["left"].set_visible(False)
ax.tick_params(axis="y", length=0, pad=4)
ax.legend(handles=[Line2D([], [], marker="o", markerfacecolor="white", markeredgecolor=INK, ls="none",
                          markersize=5, label="Before"),
                   Line2D([], [], marker="s", color=INK, ls="none", markersize=4.5, label="After")],
          loc="upper right", ncol=2, frameon=False, handletextpad=0.3, columnspacing=0.9,
          borderaxespad=0.0, bbox_to_anchor=(1.0, 1.03))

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
print("wrote %s; smallest font %.1f pt" % (out, smallest))
