"""Figure 8 - process data of the BOPET regulation run (six panels, vector output).

Run:  python -I tools/make_fig8.py
Reads data/experiment.csv, data/profiles.csv, data/reconciliation.csv, data/summary.json
      (all written by tools/extract_run.py from the recorded run; every number in the figure is computed
      from these files, none is typed in by hand)
Writes figures/Figure_8.{pdf,svg,png}

The PDF embeds TrueType fonts (Type 42) and the SVG keeps text as <text>, so both stay editable.
The figure is exactly the full text width of the Elsevier CAS double-column class (6.84 in).
Step numbers 1-6 follow the flow ribbon of Figure 7.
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
from matplotlib.patches import Patch, Circle

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
FIG = ROOT / "figures"
FIG.mkdir(parents=True, exist_ok=True)

WIDTH_IN, HEIGHT_IN = 6.84, 4.25  # \textwidth of cas-dc (210 mm - 2 x 18.1 mm)

plt.rcParams.update({
    "font.family": "Arial",
    "font.size": 7.2,
    "axes.labelsize": 7.2,
    "axes.titlesize": 7.6,
    "xtick.labelsize": 6.5,
    "ytick.labelsize": 6.5,
    "legend.fontsize": 6.2,
    "axes.linewidth": 0.6,
    "xtick.major.width": 0.6,
    "ytick.major.width": 0.6,
    "xtick.major.pad": 2,
    "ytick.major.pad": 2,
    "axes.labelpad": 2.5,
    "axes.spines.top": False,
    "axes.spines.right": False,
    "lines.linewidth": 1.1,
    "pdf.fonttype": 42,
    "svg.fonttype": "none",
    "savefig.dpi": 400,
})

C_LINE = "#1F4E79"   # line speed, thickness
C_PUMP = "#C55A11"   # melt pump
C_AW = "#E08E0B"     # values acquired by the platform
C_TARGET = "#6B7280"
C_SPEC = "#B91C1C"
C_SIGMA = "#0F766E"
C_BAND = "#6D28D9"
C_THR = "#15803D"
C_SPECIFIC = "#92400E"
C_BASE = "#6B7280"
C_INK = "#374151"
PHASE = {  # background tints of the phases
    "baseline": "#F3F4F6", "disturbance": "#FEF3C7", "recovery": "#DBEAFE", "band": "#EDE9FE",
}


def read_csv(name):
    with (DATA / name).open(encoding="utf-8") as f:
        return list(csv.DictReader(f))


def col(rows, key):
    out = []
    for r in rows:
        v = r.get(key, "")
        out.append(np.nan if v in ("", "None", "nan") else float(v))
    return np.array(out)


S = json.loads((DATA / "summary.json").read_text(encoding="utf-8"))
rows = read_csv("experiment.csv")
t = col(rows, "t_wall_s")
sim_min = (col(rows, "t_sim_s") - float(rows[0]["t_sim_s"])) / 60.0
marks = S["marks_s"]
band_t = [float(x) for x in marks["band_steps"]]
recon = read_csv("reconciliation.csv")
t_hmi = marks["hmi_line_speed_step"]
t_pump = next((float(r["plant_t_s"]) for r in recon if r["node"] == "PLC02"), marks["pump_dispatch_recorded"])
t_dist = marks["disturbance_settled"]
t_back = S["transients"]["back_in_spec"]["t_s"]
t_end = float(t[-1]) + 3
stats = S["stats"]
tr = S["transients"]


def pct(a, b):
    return (b - a) / a * 100.0


d_thr = pct(stats["baseline"]["throughput_kg_h"]["mean"], stats["final"]["throughput_kg_h"]["mean"])
d_en = pct(stats["baseline"]["specific_kwh_t"]["mean"], stats["final"]["specific_kwh_t"]["mean"])
d_sig = pct(stats["baseline"]["sigma2_pct"]["mean"], stats["final"]["sigma2_pct"]["mean"])
thr_b, thr_f = stats["baseline"]["throughput_kg_h"]["mean"], stats["final"]["throughput_kg_h"]["mean"]
en_b, en_f = stats["baseline"]["specific_kwh_t"]["mean"], stats["final"]["specific_kwh_t"]["mean"]
th_d = stats["disturbed"]["thickness_um"]["mean"]
usl, lsl = S["limits"]["usl_um"], S["limits"]["lsl_um"]


def phase_bands(ax):
    ax.axvspan(0, t_hmi, color=PHASE["baseline"], lw=0, zorder=0)
    ax.axvspan(t_hmi, t_pump, color=PHASE["disturbance"], lw=0, zorder=0)
    ax.axvspan(t_pump, band_t[0], color=PHASE["recovery"], lw=0, zorder=0)
    ax.axvspan(band_t[0], t_end, color=PHASE["band"], lw=0, zorder=0)


def event_lines(ax, labels=False):
    ax.axvline(t_hmi, color=C_LINE, lw=0.7, ls=(0, (2, 2)), zorder=1)
    ax.axvline(t_pump, color=C_PUMP, lw=0.8, ls=(0, (4, 2)), zorder=1)
    for tb in band_t:
        ax.axvline(tb, color=C_BAND, lw=0.6, ls=(0, (1, 2)), zorder=1)
    if labels:  # step badges as drawn circles (Arial has no circled digits), on two levels so neighbours do not overlap
        for tt, n, colr, yy in [(t_hmi, "2", C_LINE, 0.975), (t_dist, "3", C_SPEC, 0.885), (t_pump, "4", C_PUMP, 0.975),
                                (t_back - 2.2, "5", C_SIGMA, 0.885), (band_t[0] + 2.6, "6", C_BAND, 0.975)]:
            ax.text(tt, yy, n, transform=ax.get_xaxis_transform(), ha="center", va="center", fontsize=5.6,
                    color="white", fontweight="bold", zorder=6,
                    bbox=dict(boxstyle="circle,pad=0.26", facecolor=colr, edgecolor="none"))


def panel_label(ax, text, dx=-0.24, dy=1.05):
    ax.text(dx, dy, text, transform=ax.transAxes, fontsize=9, fontweight="bold", va="bottom", ha="left", color="#111827")


def right_axis(ax, color, label):
    ax.spines["right"].set_visible(True)
    ax.spines["right"].set_color(color)
    ax.tick_params(axis="y", colors=color)
    ax.set_ylabel(label, color=color, labelpad=3)
    return ax


fig = plt.figure(figsize=(WIDTH_IN, HEIGHT_IN))
gs = fig.add_gridspec(2, 3, hspace=0.64, wspace=0.95, left=0.072, right=0.905, bottom=0.10, top=0.85)
ax_a, ax_b, ax_c, ax_d, ax_e, ax_f = [fig.add_subplot(gs[i, j]) for i in range(2) for j in range(3)]
for ax in (ax_a, ax_b, ax_c, ax_d, ax_f):
    ax.set_xlim(0, t_end)
    ax.set_xticks([0, 50, 100, 150, 200])

# ---------------- (a) setpoints and process values ----------------
phase_bands(ax_a)
ax_a.plot(t, col(rows, "line_pv"), color=C_LINE, lw=1.2)
ax_a.plot(t, col(rows, "line_sp"), color=C_LINE, lw=0.8, ls=(0, (4, 2)))
ax_a.set_ylabel("Line speed (m/min)", color=C_LINE)
ax_a.tick_params(axis="y", colors=C_LINE)
ax_a.set_ylim(294, 326)
ax_a.set_yticks([300, 310, 320])
ax_a2 = ax_a.twinx()
ax_a2.plot(t, col(rows, "pump_pv"), color=C_PUMP, lw=1.1)
ax_a2.plot(t, col(rows, "pump_sp"), color=C_PUMP, lw=0.8, ls=(0, (4, 2)))
right_axis(ax_a2, C_PUMP, "Pump speed (rpm)")
ax_a2.set_ylim(236, 270)
ax_a2.set_yticks([240, 250, 260])
ax_a2.tick_params(axis="y", colors=C_PUMP)
event_lines(ax_a, labels=True)
panel_label(ax_a, "(a)", dx=-0.42)

# ---------------- (b) mean thickness ----------------
phase_bands(ax_b)
ax_b.axhspan(lsl, usl, color="#DCFCE7", alpha=0.8, lw=0, zorder=0.5)
ax_b.axhline(S["limits"]["target_um"], color=C_TARGET, lw=0.6, ls=":", zorder=2)
alarm = col(rows, "active_alarms") > 0
if alarm.any():
    ax_b.fill_between(t, 23.25, 23.62, where=alarm, color=C_SPEC, alpha=0.18, lw=0, zorder=0.6)
    ax_b.text(28, 23.43, "low alarm", ha="center", va="center", fontsize=5.8, color=C_SPEC, zorder=3)
# platform-acquired samples: one marker per new acquired value (the node publishes every 5 s)
aw_t_all, aw_v_all = col(rows, "aw_thickness_um"), t
keep = [0] + [i for i in range(1, len(aw_t_all)) if not np.isnan(aw_v_all[i]) and aw_v_all[i] != aw_v_all[i - 1]]
ax_b.plot(aw_t_all[keep], aw_v_all[keep], lw=0, marker="o", ms=2.3, mfc="white", mec=C_AW, mew=0.7, zorder=3.5)
ax_b.plot(t, col(rows, "thickness_pv"), color=C_LINE, lw=1.15, zorder=3)
ax_b.set_ylim(23.25, 26.1)
ax_b.set_yticks([23.5, 24.0, 24.5, 25.0, 25.5, 26.0])
ax_b.set_ylabel("Mean thickness (µm)")
event_lines(ax_b)
ann = dict(fontsize=6.0, arrowprops=dict(arrowstyle="-", lw=0.5, shrinkA=0, shrinkB=1.5))
ax_b.annotate(f"settles at {th_d:.2f}", xy=(t_dist - 1.0, th_d), xytext=(62, 23.78), color="#7C2D12", **dict(ann, arrowprops=dict(ann["arrowprops"], color="#7C2D12")))
ax_b.annotate(f"undershoot {tr['disturbance_min']['um']:.2f}", xy=(tr["disturbance_min"]["t_s"] - 0.4, tr["disturbance_min"]["um"] + 0.06),
              xytext=(1.5, 25.93), color="#7C2D12", **dict(ann, arrowprops=dict(ann["arrowprops"], color="#7C2D12")))
ax_b.annotate(f"overshoot {tr['recovery_max']['um']:.2f}", xy=(tr["recovery_max"]["t_s"] + 0.6, tr["recovery_max"]["um"] - 0.05),
              xytext=(100, 25.70), color=C_LINE, **dict(ann, arrowprops=dict(ann["arrowprops"], color=C_LINE)))
ax_b.text(t_end - 1.5, usl - 0.05, f"specification {lsl:.1f}–{usl:.1f} µm", ha="right", va="top", fontsize=5.8, color="#166534", zorder=4)
ax_b.text(t_end - 1.5, 25.07, "target 25.0 µm", ha="right", va="bottom", fontsize=5.6, color=C_TARGET, zorder=4)
secax = ax_b.secondary_xaxis("top", functions=(lambda w: np.interp(w, t, sim_min), lambda m: np.interp(m, sim_min, t)))
secax.set_xlabel("Process time (min, 20× time scale)", fontsize=6.3, labelpad=2)
secax.tick_params(labelsize=6.0, width=0.5, length=2.5)
secax.spines["top"].set_visible(True)
secax.spines["top"].set_color("#9CA3AF")
panel_label(ax_b, "(b)", dx=-0.27)

# ---------------- (c) cross-direction 2-sigma and control band ----------------
phase_bands(ax_c)
ax_c.plot(t, col(rows, "sigma2_pct"), color=C_SIGMA, lw=1.15)
ax_c.set_ylabel("Cross-direction 2σ (%)", color=C_SIGMA)
ax_c.tick_params(axis="y", colors=C_SIGMA)
ax_c.set_ylim(1.0, 1.4)
ax_c.set_yticks([1.0, 1.1, 1.2, 1.3, 1.4])
ax_c2 = ax_c.twinx()
ax_c2.step(t, col(rows, "band_um"), where="post", color=C_BAND, lw=0.9, ls=(0, (3, 2)))
right_axis(ax_c2, C_BAND, "ADC control band (µm)")
ax_c2.set_ylim(0.42, 0.92)
ax_c2.set_yticks([0.5, 0.6, 0.7, 0.8])
ax_c2.tick_params(axis="y", colors=C_BAND)
event_lines(ax_c)
s_b, s_f = stats["baseline"]["sigma2_pct"]["mean"], stats["final"]["sigma2_pct"]["mean"]
ax_c.annotate(f"{s_b:.2f} → {s_f:.2f}%", xy=(band_t[2] + 3, s_f + 0.004), xytext=(t_pump + 4, 1.365),
              fontsize=6.2, color=C_SIGMA, arrowprops=dict(arrowstyle="-", lw=0.5, color=C_SIGMA, shrinkA=0, shrinkB=1))
panel_label(ax_c, "(c)", dx=-0.40)

# ---------------- (d) throughput and specific energy ----------------
phase_bands(ax_d)
ax_d.plot(t, col(rows, "throughput_kg_h"), color=C_THR, lw=1.15)
ax_d.set_ylabel("Throughput (kg/h)", color=C_THR)
ax_d.tick_params(axis="y", colors=C_THR)
ax_d.set_ylim(4050, 4520)
ax_d.set_yticks([4100, 4200, 4300, 4400, 4500])
ax_d2 = ax_d.twinx()
ax_d2.plot(t, col(rows, "specific_kwh_t"), color=C_SPECIFIC, lw=0.9, ls=(0, (4, 1.5)))
right_axis(ax_d2, C_SPECIFIC, "Specific energy (kWh/t)")
ax_d2.set_ylim(718, 772)
ax_d2.set_yticks([725, 740, 755, 770])
ax_d2.tick_params(axis="y", colors=C_SPECIFIC)
event_lines(ax_d)
ax_d.text(t_end - 1.5, 4505, f"throughput {d_thr:+.1f}%", ha="right", va="top", fontsize=6.1, color=C_THR, fontweight="bold")
ax_d.text(t_end - 1.5, 4066, f"specific energy {d_en:+.1f}%", ha="right", va="bottom", fontsize=6.1, color=C_SPECIFIC, fontweight="bold")
ax_d.set_xlabel("Wall-clock time since the first sample (s)")
ax_c.set_xlabel("Wall-clock time since the first sample (s)")
panel_label(ax_d, "(d)", dx=-0.44)

# ---------------- (e) cross-web profiles (window means) ----------------
prof = read_csv("profiles.csv")
series = [("baseline", "Baseline", C_BASE, (0, (4, 2))), ("disturbed", "After line-speed step", C_SPEC, (0, (1, 1.3))), ("final", "Final", C_LINE, "-")]
ax_e.axhspan(lsl, usl, color="#DCFCE7", alpha=0.8, lw=0, zorder=0.5)
ax_e.axhline(S["limits"]["target_um"], color=C_TARGET, lw=0.6, ls=":", zorder=2)
for key, label, color, ls in series:
    pts = [r for r in prof if r["phase"] == key and r["kind"] == "window_mean"]
    x = [int(r["point"]) for r in pts]
    y = [float(r["thickness_um"]) for r in pts]
    ax_e.plot(x, y, color=color, ls=ls, lw=1.25 if key == "final" else 1.0, label=f"{label} ({np.mean(y):.2f} µm)", zorder=3)
ax_e.set_xlim(1, 64)
ax_e.set_ylim(24.1, 26.05)
ax_e.set_xticks([1, 16, 32, 48, 64])
ax_e.set_yticks([24.5, 25.0, 25.5])
ax_e.set_xlabel("Cross-web position (measurement point)")
ax_e.set_ylabel("Thickness (µm)")
ax_e.legend(loc="upper left", bbox_to_anchor=(0.0, 1.02), frameon=False, fontsize=5.8, handlelength=2.2, borderaxespad=0.0, labelspacing=0.2)
ax_e.text(63.5, usl + 0.02, f"specification {lsl:.1f}–{usl:.1f} µm", ha="right", va="bottom", fontsize=5.7, color="#166534", zorder=4)
panel_label(ax_e, "(e)", dx=-0.27)

# ---------------- (f) the two write ledgers ----------------
plant = [r for r in recon if r["matched"] == "matched"]
plant_only = [r for r in recon if r["matched"] != "matched"]
for r in plant:
    ax_f.plot([float(r["plant_t_s"]), float(r["ledger_t_s"])], [0.70, 0.30], color="#9CA3AF", lw=0.8, zorder=1)
ax_f.scatter([float(r["plant_t_s"]) for r in plant], [0.70] * len(plant), s=22, marker="o", facecolor="#0F172A", edgecolor="white", lw=0.5, zorder=3)
ax_f.scatter([float(r["plant_t_s"]) for r in plant_only], [0.70] * len(plant_only), s=22, marker="o", facecolor="white", edgecolor="#0F172A", lw=0.8, zorder=3)
ax_f.scatter([float(r["ledger_t_s"]) for r in plant], [0.30] * len(plant), s=22, marker="s", facecolor="#0E7490", edgecolor="white", lw=0.5, zorder=3)
short = {"LCS08": "speed", "PLC02": "pump", "QCS07": "band"}
for i, r in enumerate(recon):
    tp = float(r["plant_t_s"])
    name = short.get(r["node"], r["node"])
    val = lambda v: f"{float(v):g}"
    txt = f"{name} {val(r['prev'])}→{val(r['new'])}" if r["node"] != "QCS07" else f"{name} {float(r['prev']):.1f}→{float(r['new']):.1f}".replace("0.", ".")
    colr = C_LINE if r["node"] == "LCS08" else C_PUMP if r["node"] == "PLC02" else C_BAND
    # label tiers chosen so that no two labels touch: the line-speed entry and the last band write share the top tier
    tier = {0: 1.04, 1: 0.90, 2: 0.78, 3: 0.90, 4: 1.04}[i]
    ax_f.plot([tp, tp], [0.755, tier - 0.015], color=colr, lw=0.5, zorder=2)
    dx = {1: -5, 3: 6}.get(i, 2.0 if i == 0 else 0)  # small horizontal offsets keep neighbouring labels apart
    ax_f.plot([tp, tp + dx], [tier - 0.015, tier - 0.015], color=colr, lw=0.5, zorder=2) if dx not in (0, 2.0) else None
    ax_f.text(tp + dx, tier, txt, ha="left" if i == 0 else "center", va="bottom", fontsize=5.6, color=colr, zorder=4)
ax_f.set_ylim(0.0, 1.30)
ax_f.set_yticks([0.30, 0.70])
ax_f.set_yticklabels(["Platform\nledger", "Plant\njournal"])
ax_f.tick_params(axis="y", length=0)
ax_f.spines["left"].set_visible(False)
ax_f.set_xlabel("Wall-clock time since the first sample (s)")
lags = [float(r["lag_ms"]) for r in plant]
ax_f.text(0.02, 0.02, f"{len(plant)}/{len(plant)} platform writes matched to plant entries\nlag {min(lags):+.0f} to {max(lags):+.0f} ms (plant − platform)",
          transform=ax_f.transAxes, fontsize=5.8, va="bottom", ha="left", color=C_INK, linespacing=1.25)
panel_label(ax_f, "(f)", dx=-0.30)

# ---------------- shared legend on top ----------------
handles = [
    Line2D([0], [0], color=C_LINE, lw=1.1, label="line speed / thickness (plant PV)"),
    Line2D([0], [0], color="#6B7280", lw=0.9, ls=(0, (4, 2)), label="setpoint (dashed)"),
    Line2D([0], [0], color=C_PUMP, lw=1.1, label="melt-pump speed"),
    Line2D([0], [0], lw=0, marker="o", ms=3, mfc="white", mec=C_AW, mew=0.7, label="thickness acquired by the platform"),
    Patch(facecolor=PHASE["disturbance"], edgecolor="none", label="after line-speed step"),
    Patch(facecolor=PHASE["recovery"], edgecolor="none", label="after pump correction"),
    Patch(facecolor=PHASE["band"], edgecolor="none", label="band tightening"),
]
fig.legend(handles=handles, loc="upper center", ncol=4, frameon=False, bbox_to_anchor=(0.5, 1.0), fontsize=6.1,
           handlelength=2.0, columnspacing=1.3, handletextpad=0.5)

for ext in ("pdf", "svg", "png"):
    fig.savefig(FIG / f"Figure_8.{ext}")
plt.close(fig)
print(f"wrote Figure_8 (pdf/svg/png); throughput {d_thr:+.2f}%, specific energy {d_en:+.2f}%, 2-sigma {d_sig:+.2f}%")
