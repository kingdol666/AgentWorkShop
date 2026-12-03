"""Graphical abstract for the Journal of Manufacturing Systems submission (encouraged, optional).

The Guide for Authors asks for 531 x 1328 pixels (height x width) or proportionally more,
readable at 5 x 13 cm. This draws 13 cm x 5 cm as vector graphics; every statement repeats
a result reported in the manuscript.

Run: python -I make_graphical_abstract.py <output pdf>
"""
import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import pymupdf
from matplotlib.patches import FancyArrowPatch, FancyBboxPatch

out = Path(sys.argv[1])
CM = 1 / 2.54
matplotlib.rcParams.update({
    "font.family": "DejaVu Sans", "font.size": 7.4, "pdf.fonttype": 42, "savefig.facecolor": "white",
})
INK = "#243440"
BLUE = "#24547a"
ORANGE = "#c8641f"
GREY = "#5f676c"
NEUTRAL = "#eef3f6"
ACCENT = "#f8ecdd"
GREEN = "#2f6b5a"

fig = plt.figure(figsize=(13 * CM, 5 * CM))
ax = fig.add_axes([0, 0, 1, 1])
ax.set_xlim(0, 130)
ax.set_ylim(0, 50)
ax.axis("off")


def box(x0, y0, w, h, face, edge, lw=0.9):
    ax.add_patch(FancyBboxPatch((x0, y0), w, h, boxstyle="round,pad=0,rounding_size=1.8",
                                facecolor=face, edgecolor=edge, linewidth=lw, zorder=2))


def arrow(x0, y0, x1, y1, color=BLUE, lw=1.0):
    ax.add_patch(FancyArrowPatch((x0, y0), (x1, y1), arrowstyle="-|>", mutation_scale=7.5,
                                 linewidth=lw, color=color, zorder=3, shrinkA=0, shrinkB=0))


def text(x, y, s, size=7.2, color=INK, weight="normal", ha="center", va="center"):
    ax.text(x, y, s, fontsize=size, color=color, fontweight=weight, ha=ha, va=va, zorder=4)


# Heading and the three stages of the governed write path.
text(1.6, 46.6, "Governed setpoint operation: from an agent's proposal to a plant write", 8.4, INK, "bold", "left")
box(1.6, 19.5, 33.0, 20.5, NEUTRAL, GREY)
text(18.1, 36.6, "Industrial agent", 7.8, INK, "bold")
text(18.1, 30.9, "reads process data\nforms a setpoint proposal", 7.0, INK)
box(47.0, 17.0, 42.0, 23.0, ACCENT, ORANGE, 1.1)
text(68.0, 36.6, "Governed runtime", 7.8, ORANGE, "bold")
text(68.0, 28.2, "authority, not access\nlimits from the live scene\napproval, then a re-check", 7.0, INK)
box(99.4, 19.5, 29.0, 20.5, NEUTRAL, GREY)
text(113.9, 36.6, "Plant and records", 7.4, GREEN, "bold")
text(113.9, 30.0, "command receipt\nsetpoint readback\nlater measurement", 7.0, INK)
arrow(34.8, 29.5, 46.8, 29.5)
text(40.8, 32.3, "intent", 6.6, BLUE)
arrow(89.2, 29.5, 99.2, 29.5)
text(94.2, 32.3, "write", 6.6, BLUE)

# What the boundary stops, and what the evaluation found.
arrow(68.0, 16.8, 68.0, 13.6, ORANGE, 1.1)
text(69.6, 15.0, "refused before the plant", 7.0, ORANGE, "normal", "left")
box(1.6, 2.2, 126.8, 10.2, "#ffffff", BLUE, 0.8)
text(65.0, 9.3, "55 endpoints on 5 protocols: all 220 admissible requests accepted, all 219 violations rejected", 7.0, BLUE)
text(65.0, 5.3, "Operator approval alone does not admit a write", 7.0, BLUE, "bold")

fig.canvas.draw()
from matplotlib.text import Text
visible = [t for t in fig.findobj(Text) if t.get_visible() and t.get_text().strip()]
smallest = min(t.get_fontsize() for t in visible)
limits = fig.bbox
for item in visible:
    rect = item.get_window_extent(renderer=fig.canvas.get_renderer())
    if rect.x0 < -0.5 or rect.y0 < -0.5 or rect.x1 > limits.x1 + 0.5 or rect.y1 > limits.y1 + 0.5:
        raise ValueError("text outside figure: %r" % item.get_text())
fig.savefig(out, facecolor="white")
with pymupdf.open(out) as page:
    rect = page[0].rect
    raster = page[0].get_images()
print("wrote %s; smallest font %.1f pt; page %.1f x %.1f pt (%.1f x %.1f cm); embedded raster images: %d"
      % (out, smallest, rect.width, rect.height, rect.width / 72 * 2.54, rect.height / 72 * 2.54, len(raster)))
