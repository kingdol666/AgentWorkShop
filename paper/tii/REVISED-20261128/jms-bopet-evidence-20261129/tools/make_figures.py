"""Journal figures for the BOPET regulation experiment.

Run:  python -I tools/make_figures.py
Reads data/experiment.csv, data/profiles.csv, data/writes.csv, data/summary.json
Writes figures/figB3_response.{pdf,svg,png} and figures/figB4_quality.{pdf,svg,png}

The PDF/SVG are vector and keep text editable (PDF Type 42; SVG text, not paths).
"""
from __future__ import annotations

import csv
import json
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from matplotlib.lines import Line2D
from matplotlib.patches import Patch

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
FIG = ROOT / "figures"

plt.rcParams.update({
    "font.family": "DejaVu Sans",
    "font.size": 8,
    "axes.labelsize": 8,
    "axes.titlesize": 8.5,
    "xtick.labelsize": 7.2,
    "ytick.labelsize": 7.2,
    "legend.fontsize": 6.8,
    "axes.linewidth": 0.6,
    "xtick.major.width": 0.6,
    "ytick.major.width": 0.6,
    "xtick.direction": "in",
    "ytick.direction": "in",
    "axes.spines.top": False,
    "axes.spines.right": False,
    "lines.linewidth": 1.25,
    "pdf.fonttype": 42,
    "svg.fonttype": "none",
    "savefig.dpi": 300,
})

C_LINE = "#1F4E79"
C_PUMP = "#C55A11"
C_AW = "#E08E0B"
C_TARGET = "#6B7280"
C_SPEC = "#B91C1C"
C_SIGMA = "#0F766E"
C_BAND = "#6D28D9"
C_THR = "#15803D"
C_SPECIFIC = "#92400E"
C_BASE = "#9CA3AF"


def read_csv(name):
    with (DATA / name).open(encoding="utf-8") as f:
        return list(csv.DictReader(f))


def col(rows, key, cast=float):
    out = []
    for r in rows:
        v = r.get(key, "")
        if v in ("", "None", "nan"):
            out.append(np.nan)
        else:
            out.append(cast(v))
    return np.array(out)


def write_times():
    rows = read_csv("writes.csv")
    marks = {}
    for r in rows:
        if r["side"] == "plant-hmi":
            marks["hmi"] = float(r["t_wall_s"])
        elif r["phase"] == "correction":
            marks["pump"] = float(r["t_wall_s"])
        elif r["phase"] == "band":
            marks.setdefault("band", []).append(float(r["t_wall_s"]))
    return marks


def add_phase_bands(ax, marks, t_end):
    ax.axvspan(0, marks["hmi"], color="#F3F4F6", zorder=0)
    ax.axvspan(marks["hmi"], marks["pump"], color="#FEF3C7", alpha=0.45, zorder=0)
    ax.axvspan(marks["pump"], marks["band"][0], color="#DBEAFE", alpha=0.35, zorder=0)
    ax.axvspan(marks["band"][0], t_end, color="#EDE9FE", alpha=0.35, zorder=0)


def mark_lines(ax, marks, label=True):
    ax.axvline(marks["hmi"], color=C_LINE, lw=0.8, ls=(0, (2, 2)), zorder=1)
    ax.axvline(marks["pump"], color=C_PUMP, lw=0.9, ls=(0, (4, 2)), zorder=1)
    for i, t in enumerate(marks["band"]):
        ax.axvline(t, color=C_BAND, lw=0.8, ls=(0, (1, 2)), zorder=1)


def panel_label(ax, text):
    ax.text(-0.13, 1.06, text, transform=ax.transAxes, fontsize=9, fontweight="bold",
            va="top", ha="left", color="#111827")


def fig_b3():
    rows = read_csv("experiment.csv")
    t = col(rows, "t_wall_s")
    marks = write_times()
    t_end = float(t[-1])

    fig, axes = plt.subplots(2, 2, figsize=(7.1, 4.9), sharex=True)
    ax1, ax2, ax3, ax4 = axes.ravel()

    # (a) speeds
    ax1.plot(t, col(rows, "line_pv"), color=C_LINE, lw=1.3, label="Line speed (PV)")
    ax1.plot(t, col(rows, "line_sp"), color=C_LINE, lw=0.9, ls="--", label="Line speed (SP)")
    ax1.set_ylabel("Line speed (m/min)")
    ax1.set_ylim(292, 324)
    ax1b = ax1.twinx()
    ax1b.plot(t, col(rows, "pump_pv"), color=C_PUMP, lw=1.2, label="Pump speed (PV)")
    ax1b.plot(t, col(rows, "pump_sp"), color=C_PUMP, lw=0.9, ls="--", label="Pump speed (SP)")
    ax1b.set_ylabel("Pump speed (rpm)", color=C_PUMP)
    ax1b.tick_params(axis="y", colors=C_PUMP)
    ax1b.spines["right"].set_visible(True)
    ax1b.spines["right"].set_color(C_PUMP)
    ax1b.set_ylim(238, 268)
    # two-entry legend; solid = PV, dashed = SP (keeps the panel readable)
    proxy = [
        Line2D([0], [0], color=C_LINE, lw=1.3, label="Line speed (solid PV, dashed SP)"),
        Line2D([0], [0], color=C_PUMP, lw=1.3, label="Pump speed (solid PV, dashed SP)"),
    ]
    ax1.legend(handles=proxy, loc="center left", frameon=False, fontsize=6.4, handlelength=2.0)
    mark_lines(ax1, marks)
    panel_label(ax1, "(a)")

    # (b) thickness
    add_phase_bands(ax2, marks, t_end)
    ax2.axhspan(24.5, 25.5, color="#DCFCE7", alpha=0.55, zorder=0)
    ax2.plot(t, col(rows, "thickness_pv"), color=C_LINE, lw=1.4, label="Mean thickness (plant PV)", zorder=3)
    ax2.plot(t, col(rows, "thickness_sp"), color=C_TARGET, lw=0.9, ls="--", label="Target 25.0 µm", zorder=2)
    aw_t = t[~np.isnan(col(rows, "aw_thickness_um"))]
    aw_v = col(rows, "aw_thickness_um")[~np.isnan(col(rows, "aw_thickness_um"))]
    ax2.plot(aw_t, aw_v, color=C_AW, lw=0, marker="o", ms=2.2, mfc="none", mec=C_AW, mew=0.6,
             alpha=0.85, markevery=3, label="Same value acquired by AgentWorkShop", zorder=4)
    alarm = col(rows, "active_alarms") > 0
    if alarm.any():
        ax2.fill_between(t, 23.55, 24.15, where=alarm, color=C_SPEC, alpha=0.12, lw=0, zorder=1)
    ax2.set_ylim(23.55, 26.05)
    ax2.set_ylabel("Thickness (µm)")
    ax2.legend(loc="lower right", frameon=False, ncol=1, handlelength=2.0, fontsize=6.3)
    ax2.annotate("24.41 µm settled after step", xy=(33, 24.44), xytext=(56, 24.68),
                 fontsize=6.2, color="#374151",
                 arrowprops=dict(arrowstyle="-", lw=0.5, color="#6B7280"))
    ax2.annotate("25.00 µm", xy=(196, 25.0), xytext=(168, 25.68), fontsize=6.3, color="#374151",
                 arrowprops=dict(arrowstyle="-", lw=0.5, color="#6B7280"))
    ax2.text(60, 25.58, "specification 24.5–25.5 µm", fontsize=6.0, color="#166534")
    panel_label(ax2, "(b)")

    # (c) 2-sigma and control band
    ax3.step(t, col(rows, "sigma2_pct"), where="post", color=C_SIGMA, lw=1.4, label="Cross-direction 2σ")
    ax3.set_ylabel("2σ (%)", color=C_SIGMA)
    ax3.tick_params(axis="y", colors=C_SIGMA)
    ax3.set_ylim(1.02, 1.38)
    ax3b = ax3.twinx()
    ax3b.step(t, col(rows, "band_um"), where="post", color=C_BAND, lw=1.0, ls="--", label="ADC control band")
    ax3b.set_ylabel("Control band (µm)", color=C_BAND)
    ax3b.tick_params(axis="y", colors=C_BAND)
    ax3b.spines["right"].set_visible(True)
    ax3b.spines["right"].set_color(C_BAND)
    ax3b.set_ylim(0.42, 0.92)
    mark_lines(ax3, marks)
    ax3.annotate("1.32 → 1.10%", xy=(172, 1.105), xytext=(96, 1.135), fontsize=6.5,
                 color=C_SIGMA, arrowprops=dict(arrowstyle="->", lw=0.6, color=C_SIGMA))
    panel_label(ax3, "(c)")

    # (d) throughput and specific energy
    ax4.plot(t, col(rows, "throughput_kg_h"), color=C_THR, lw=1.4, label="Throughput")
    ax4.set_ylabel("Throughput (kg/h)", color=C_THR)
    ax4.tick_params(axis="y", colors=C_THR)
    ax4.set_ylim(4080, 4510)
    ax4b = ax4.twinx()
    ax4b.plot(t, col(rows, "specific_kwh_t"), color=C_SPECIFIC, lw=1.2, ls="-", label="Specific energy")
    ax4b.set_ylabel("Specific energy (kWh/t)", color=C_SPECIFIC)
    ax4b.tick_params(axis="y", colors=C_SPECIFIC)
    ax4b.spines["right"].set_visible(True)
    ax4b.spines["right"].set_color(C_SPECIFIC)
    ax4b.set_ylim(715, 775)
    h5, l5 = ax4.get_legend_handles_labels()
    h6, l6 = ax4b.get_legend_handles_labels()
    ax4.legend(h5 + h6, l5 + l6, loc="lower right", frameon=False, ncol=1)
    mark_lines(ax4, marks)
    ax4.annotate("+6.5%", xy=(140, 4435.5), xytext=(118, 4472), fontsize=6.5, color=C_THR,
                 arrowprops=dict(arrowstyle="->", lw=0.6, color=C_THR))
    ax4b.annotate("−3.6%", xy=(150, 734.4), xytext=(165, 748), fontsize=6.5, color=C_SPECIFIC,
                  arrowprops=dict(arrowstyle="->", lw=0.6, color=C_SPECIFIC))
    panel_label(ax4, "(d)")
    ax4.set_xlabel("Wall-clock time since baseline (s)")
    ax3.set_xlabel("Wall-clock time since baseline (s)")
    ax4.set_xlim(0, t_end + 2)

    # shared phase legend at the bottom
    handles = [
        Patch(facecolor="#F3F4F6", edgecolor="none", label="baseline"),
        Patch(facecolor="#FEF3C7", edgecolor="none", label="throughput step"),
        Patch(facecolor="#DBEAFE", edgecolor="none", label="pump correction"),
        Patch(facecolor="#EDE9FE", edgecolor="none", label="band tightening"),
    ]
    fig.legend(handles=handles, loc="lower center", ncol=4, frameon=False,
               bbox_to_anchor=(0.5, -0.012), fontsize=6.6, handlelength=1.6)
    fig.tight_layout(rect=(0, 0.03, 1, 1), h_pad=1.2, w_pad=1.4)
    for ext in ("pdf", "svg", "png"):
        fig.savefig(FIG / f"figB3_response.{ext}", bbox_inches="tight", pad_inches=0.02)
    plt.close(fig)


def fig_b4():
    prof = read_csv("profiles.csv")
    phases = ["baseline", "disturbance-settled", "final"]
    labels = {
        "baseline": "Baseline (25.00 µm)",
        "disturbance-settled": "After step (24.41 µm)",
        "final": "Final (25.00 µm, 2σ 1.10%)",
    }
    colors = {"baseline": C_BASE, "disturbance-settled": C_SPEC, "final": C_LINE}
    styles = {"baseline": (0, (4, 2)), "disturbance-settled": "-", "final": "-"}

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(7.1, 3.0),
                                   gridspec_kw={"width_ratios": [1.45, 1.0]})
    ax1.axhspan(24.5, 25.5, color="#DCFCE7", alpha=0.55, lw=0, zorder=0)
    ax1.axhline(25.0, color=C_TARGET, lw=0.7, ls=":", zorder=1)
    for ph in phases:
        pts = [r for r in prof if r["phase"] == ph]
        x = [int(r["point"]) + 1 for r in pts]
        y = [float(r["thickness_um"]) for r in pts]
        ax1.plot(x, y, color=colors[ph], ls=styles[ph], lw=1.2 if ph != "final" else 1.5,
                 label=labels[ph], zorder=3)
    ax1.set_xlim(0.5, 64.5)
    ax1.set_ylim(23.85, 25.8)
    ax1.set_yticks(np.arange(24.0, 25.76, 0.25))
    ax1.set_xlabel("Cross-direction position (point)")
    ax1.set_ylabel("Thickness (µm)")
    ax1.set_xticks([1, 16, 32, 48, 64])
    ax1.legend(loc="lower right", frameon=True, facecolor="white", edgecolor="none",
               framealpha=0.92, fontsize=6.0, handlelength=2.0)
    ax1.text(1.0, 25.62, "specification 24.5–25.5 µm", fontsize=6.2, color="#166534")
    panel_label(ax1, "(a)")

    metrics = [
        ("2σ\n1.32→1.10%", -16.67, C_SIGMA),
        ("Energy\n761.9→734.4", -3.61, C_SPECIFIC),
        ("Throughput\n4164→4436", 6.53, C_THR),
    ]
    ypos = np.arange(len(metrics))[::-1]
    vals = [m[1] for m in metrics]
    cols = [m[2] for m in metrics]
    ax2.barh(ypos, vals, height=0.42, color=cols, alpha=0.88, edgecolor="white", lw=0.5)
    ax2.axvline(0, color="#374151", lw=0.8)
    ax2.set_yticks(ypos)
    ax2.set_yticklabels([m[0] for m in metrics], fontsize=6.2, linespacing=1.15)
    ax2.set_xlim(-22, 12)
    ax2.set_xlabel("Change from baseline (%)")
    for y, v in zip(ypos, vals):
        ax2.text(v / 2, y + 0.27, f"{v:+.1f}%", va="bottom", ha="center",
                 fontsize=6.8, color="#111827")
    ax2.set_ylim(-0.6, len(metrics) - 0.35)
    panel_label(ax2, "(b)")
    fig.tight_layout(w_pad=1.6)
    for ext in ("pdf", "svg", "png"):
        fig.savefig(FIG / f"figB4_quality.{ext}", bbox_inches="tight", pad_inches=0.02)
    plt.close(fig)


if __name__ == "__main__":
    fig_b3()
    fig_b4()
    print("wrote figB3_response and figB4_quality (pdf/svg/png)")
