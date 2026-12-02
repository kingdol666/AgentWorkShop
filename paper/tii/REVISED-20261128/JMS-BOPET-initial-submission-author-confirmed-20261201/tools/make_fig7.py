"""Figure 7 - the regulation run on the line twin: equipment state before -> job-setting workflow -> state after.

Run:  python -I tools/make_fig7.py            (then:  bash tools/export_figures.sh Figure_7)
Input:  data/summary.json               every number printed in the figure (marks, windows, writes, card, transients)
        evidence/<run>/captures.json    element boxes (CSS px) recorded at each capture
        evidence/<run>/shots/*-en.png   English-label captures of the twin UI (1920x1080 CSS px at 3x)
Output: figures/Figure_7.drawio         editable master (draw.io): title bars, workflow boxes, arrows, callouts and
                                        the legend are native objects; the two equipment crops are embedded images
        figures/fig7_parts/*.png        the cropped equipment drawings (before / after)
        figures/fig7_manifest.json      every number printed in the figure and the data field it comes from

Layout, left to right: [Before correction: 2-D equipment drawings of the twin] -> [Job-setting
workflow, steps 3–6] -> [After pump write: the same drawings]. Steps 1–2 sit above that path as
prior context; step 7 sits below as a later action. Only equipment drawings are cropped from the
captures (the extrusion train with the melt pump, and the gauging station with the film web).
"""
from __future__ import annotations

import base64
import html
import json
from datetime import datetime
from io import BytesIO
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
FIG = ROOT / "figures"
PARTS = FIG / "fig7_parts"
PARTS.mkdir(parents=True, exist_ok=True)
SPEC = json.loads((FIG / "fig7_spec.json").read_text(encoding="utf-8"))
SUMMARY = json.loads((ROOT / "data" / "summary.json").read_text(encoding="utf-8"))
RUN_DIR = ROOT / "evidence" / SPEC["run"]
CAPTURES = {c["name"]: c for c in json.loads((RUN_DIR / "captures.json").read_text(encoding="utf-8"))}

INK = "#1F2937"
MUTED = "#4B5563"
OPERATOR_FILL, OPERATOR_STROKE = "#EEF2F7", "#64748B"
PLATFORM_FILL, PLATFORM_STROKE = "#E7F6EC", "#2E8B57"
RESPONSE_FILL, RESPONSE_STROKE = "#FFFFFF", "#1F2937"
AMBER, AMBER_FILL = "#B45309", "#FEF3E2"
GREEN, GREEN_FILL = "#2E7D4F", "#E7F3EA"

PX_IN = 100  # canvas px per inch at the export scale used in tools/export_figures.sh
MANIFEST: list[dict] = []


def esc(s):
    return html.escape(s, quote=True)


def note(text: str, value, source: str, step: int | None = None):
    item = {"text": text, "value": value, "source": source}
    if step is not None:
        item["step"] = step
    MANIFEST.append(item)


class Diagram:
    """Minimal draw.io (mxGraph) writer: boxes, texts, images and edges as native objects."""

    def __init__(self, name, width, height):
        self.name, self.width, self.height = name, width, height
        self.cells: list[str] = []
        self.n = 0

    def _id(self, prefix):
        self.n += 1
        return f"{prefix}{self.n}"

    def box(self, x, y, w, h, label="", fill="#FFFFFF", stroke=INK, font=10, bold=False, rounded=True,
            dashed=False, align="center", valign="middle", font_color=INK, extra="", stroke_width=1.1, arc=8,
            spacing=4):
        i = self._id("b")
        style = (
            f"rounded={1 if rounded else 0};arcSize={arc};whiteSpace=wrap;html=1;"
            f"fillColor={fill};strokeColor={stroke};strokeWidth={stroke_width};"
            f"fontFamily=Arial;fontSize={font};fontColor={font_color};align={align};verticalAlign={valign};spacing={spacing};"
            f"{'fontStyle=1;' if bold else ''}{'dashed=1;' if dashed else ''}{extra}"
        )
        self.cells.append(
            f'<mxCell id="{i}" value="{esc(label)}" style="{style}" vertex="1" parent="1">'
            f'<mxGeometry x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" as="geometry"/></mxCell>'
        )
        return i

    def text(self, x, y, w, h, label, font=8, color=INK, bold=False, align="left", valign="top", extra=""):
        i = self._id("t")
        style = (
            f"text;html=1;strokeColor=none;fillColor=none;align={align};verticalAlign={valign};whiteSpace=wrap;"
            f"fontFamily=Arial;fontSize={font};fontColor={color};{'fontStyle=1;' if bold else ''}{extra}"
        )
        self.cells.append(
            f'<mxCell id="{i}" value="{esc(label)}" style="{style}" vertex="1" parent="1">'
            f'<mxGeometry x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" as="geometry"/></mxCell>'
        )
        return i

    def image(self, x, y, w, h, png: bytes):
        i = self._id("img")
        b64 = base64.b64encode(png).decode("ascii")
        # draw.io splits a style string at ";" and stores embedded pictures as "data:image/png,<base64>"
        # (no ";base64" marker), so the semicolon-free form is required here.
        style = (
            "shape=image;verticalLabelPosition=bottom;verticalAlign=top;imageAspect=0;aspect=fixed;html=1;"
            f"strokeColor=#D1D5DB;strokeWidth=0.6;image=data:image/png,{b64};"
        )
        self.cells.append(
            f'<mxCell id="{i}" value="" style="{style}" vertex="1" parent="1">'
            f'<mxGeometry x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" as="geometry"/></mxCell>'
        )
        return i

    def edge(self, src=None, tgt=None, points=(), color=INK, width=1.3, dashed=False, start=None, end=None, extra="",
             straight=False):
        """Arrow between two vertices; or from a vertex / a free point to a free point (start, end = (x, y));
        points are intermediate waypoints."""
        i = self._id("e")
        style = (
            ("edgeStyle=none;" if straight else "edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;")
            + "html=1;"
            f"strokeColor={color};strokeWidth={width};endArrow=block;endFill=1;endSize=6;"
            f"{'dashed=1;' if dashed else ''}{extra}"
        )
        geo = '<mxGeometry relative="1" as="geometry">'
        # intermediate waypoints must sit in <Array as="points">; the two end points are sourcePoint / targetPoint
        arr = ""
        if points:
            arr = '<Array as="points">' + "".join(f'<mxPoint x="{px:.1f}" y="{py:.1f}"/>' for (px, py) in points) + "</Array>"
        if src and tgt:
            geo += arr
        else:
            pts = ([start] if start else []) + list(points) + ([end] if end else [])
            for k, (px, py) in enumerate(pts):
                tag = ' as="sourcePoint"' if (k == 0 and not src) else (' as="targetPoint"' if k == len(pts) - 1 else "")
                if tag:
                    geo += f'<mxPoint x="{px:.1f}" y="{py:.1f}"{tag}/>'
            geo += arr
        geo += "</mxGeometry>"
        attrs = f'source="{src}" ' if src else ""
        attrs += f'target="{tgt}" ' if tgt else ""
        self.cells.append(f'<mxCell id="{i}" style="{style}" edge="1" parent="1" {attrs}>{geo}</mxCell>')
        return i

    def save(self, path: Path):
        xml = (
            '<mxfile host="app.diagrams.net" agent="BOPET figure generator" version="24.7.17">\n'
            f'  <diagram id="{self.name}" name="{self.name}">\n'
            f'    <mxGraphModel dx="1200" dy="800" grid="1" gridSize="4" guides="1" tooltips="1" connect="1" '
            f'arrows="1" fold="1" page="1" pageScale="1" pageWidth="{self.width}" pageHeight="{self.height}" '
            'math="0" shadow="0" background="#FFFFFF">\n'
            '      <root>\n        <mxCell id="0"/>\n        <mxCell id="1" parent="0"/>\n'
            + "\n".join("        " + c for c in self.cells)
            + "\n      </root>\n    </mxGraphModel>\n  </diagram>\n</mxfile>\n"
        )
        path.write_text(xml, encoding="utf-8")


# ------------------------------------------------------------------ data
marks, stats, limits = SUMMARY["marks_s"], SUMMARY["stats"], SUMMARY["limits"]
trans = SUMMARY["transients"]
writes = SUMMARY["writes"]
w_hmi = next(w for w in writes if w["side"] == "plant-hmi")
w_pump = next(w for w in writes if w["side"] == "agentworkshop-recipe")
w_band = [w for w in writes if w["side"] == "agentworkshop-operator"]
t0 = datetime.fromisoformat(SUMMARY["started_at"].replace("Z", "+00:00"))
BEFORE, AFTER = SPEC["before_shot"], SPEC["after_shot"]      # capture-name stems of the two states


def t_of_cap(name: str) -> float:
    return (datetime.fromisoformat(CAPTURES[name]["at"].replace("Z", "+00:00")) - t0).total_seconds()


def crop(shot: str, label: str, pad, union_with: str | None = None) -> Image.Image:
    """Crop one recorded element box (CSS px -> device px with the capture's DPR); pad = (left, top, right, bottom) CSS px.
    With union_with, the box is the union over both captures so that before / after are framed identically."""
    cap = CAPTURES[shot]
    box = dict(cap["boxes"][label])
    if union_with:
        other = CAPTURES[union_with]["boxes"][label]
        box = {"x": min(box["x"], other["x"]), "y": min(box["y"], other["y"]),
               "width": max(box["x"] + box["width"], other["x"] + other["width"]) - min(box["x"], other["x"]),
               "height": max(box["y"] + box["height"], other["y"] + other["height"]) - min(box["y"], other["y"])}
    x1, y1 = box["x"] - pad[0], box["y"] - pad[1]
    x2, y2 = box["x"] + box["width"] + pad[2], box["y"] + box["height"] + pad[3]
    dpr = cap.get("dpr", 3)
    im = Image.open(RUN_DIR / cap["file"]).convert("RGB")
    return im.crop((round(x1 * dpr), round(y1 * dpr), round(x2 * dpr), round(y2 * dpr)))


def png(im: Image.Image, max_w: int) -> bytes:
    if im.width > max_w:
        im = im.resize((max_w, round(im.height * max_w / im.width)), Image.LANCZOS)
    buf = BytesIO()
    im.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


P2, P5 = SPEC["s2_pad"], SPEC["s5_pad"]
s2 = {"before": crop(f"{BEFORE}-s2-en", SPEC["s2_box"], P2, f"{AFTER}-s2-en"), "after": crop(f"{AFTER}-s2-en", SPEC["s2_box"], P2, f"{BEFORE}-s2-en")}
s5 = {"before": crop(f"{BEFORE}-s5-en", SPEC["s5_box"], P5, f"{AFTER}-s5-en"), "after": crop(f"{AFTER}-s5-en", SPEC["s5_box"], P5, f"{BEFORE}-s5-en")}
for station, crops in (("s2", s2), ("s5", s5)):
    for state, im in crops.items():
        part = PARTS / f"{station}-{state}.png"
        with BytesIO() as buf:
            im.save(buf, format="PNG")
            crop_bytes = buf.getvalue()
        if not part.exists() or part.read_bytes() != crop_bytes:
            part.write_bytes(crop_bytes)

# ------------------------------------------------------------------ canvas (100 px = 1 in)
W = 684
LEFT_X, COL_W = 6, 208
FLOW_X, FLOW_W = 241, 202
RIGHT_X = 470
CONTEXT_H, TOP, TITLE_H = 42, 6, 32
MAIN_TOP = TOP + CONTEXT_H + 8
S2_W = COL_W
S2_H = S2_W * s2["before"].height / s2["before"].width
S5_W = SPEC["s5_width"]
S5_H = S5_W * s5["before"].height / s5["before"].width
GAP, BADGE_H = 8, 32
Y0 = MAIN_TOP + TITLE_H + 8

# ---- workflow text (all values from data/summary.json) ----
t_hmi, t_disp = marks["hmi_line_speed_step"], marks["pump_dispatch_recorded"]
t_b0, t_b2 = marks["band_steps"][0], marks["band_steps"][-1]
d_mean, lsl = stats["disturbed"]["thickness_um"]["mean"], limits["lsl_um"]
dt_back, card_id = trans["back_in_spec"]["after_dispatch_s"], SUMMARY["card"]["id"]
# readback of the approved write as graded in the write table (data/writes.csv, derived from the tool result)
import csv
readback = float(next(r for r in csv.DictReader((ROOT / "data" / "writes.csv").open(encoding="utf-8")) if r["side"] == "agentworkshop-recipe")["readback"])
band_vals = [limits["band_baseline_um"]] + [float(w["to"]) for w in w_band]
steps = {
    1: ("operator", f"Scripted line-speed step (plant HMI)<br>{float(w_hmi['from']):.0f} → {float(w_hmi['to']):.0f} m/min, t = {t_hmi:.1f} s"),
    2: ("response", f"Disturbance: mean thickness {d_mean:.2f} µm<br>below LSL ({lsl:.2f} µm); low alarm"),
    3: ("platform", f"Scripted <i>recipe_propose</i><br>Pump {float(w_pump['from']):.0f} → {float(w_pump['to']):.0f} rpm (mass balance)"),
    4: ("platform", f"Proxy approves card<br>{card_id}"),
    5: ("platform", f"Batch dispatch (Modbus TCP)<br>Readback: {readback:.0f} rpm (1/1), t = {t_disp:.1f} s"),
    6: ("response", f"First retained sample within ±0.02 µm<br>of target, with no active alarm:<br>{dt_back:.1f} s after dispatch"),
    7: ("operator", "Scripted manual-route ADC tightening<br>" + " → ".join(f"{v:.1f}" for v in band_vals) + f" µm, t = {t_b0:.1f}–{t_b2:.1f} s"),
}
for number, value, source in [
    (1, [w_hmi["from"], w_hmi["to"], t_hmi], "writes[plant-hmi].from/to; marks_s.hmi_line_speed_step"),
    (2, [d_mean, lsl], "stats.disturbed.thickness_um.mean; limits.lsl_um"),
    (3, [w_pump["from"], w_pump["to"]], "writes[agentworkshop-recipe].from/to"),
    (4, card_id, "card.id"),
    (5, [readback, t_disp], "writes[agentworkshop-recipe].readback; marks_s.pump_dispatch_recorded"),
    (6, dt_back, "transients.back_in_spec.after_dispatch_s"),
    (7, band_vals + [t_b0, t_b2], "limits.band_baseline_um; writes[agentworkshop-operator].to; marks_s.band_steps"),
]:
    note(steps[number][1], value, source, step=number)

STEP_H, STEP_GAP = SPEC["step_h"], 16
SIDE_BOTTOM = Y0 + S2_H + GAP + S5_H + GAP + BADGE_H

d = Diagram("Figure_7", W, 0)


def title(x, w, tone, tone_fill, line1, line2):
    return d.box(x, MAIN_TOP, w, TITLE_H, f"<b>{esc(line1)}</b><br><font style=\"font-size:8.5px\">{esc(line2)}</font>",
                 fill=tone_fill, stroke=tone, font=11, font_color=tone, stroke_width=1.2)


def side(x0, tone, tone_fill, line1, cap_stem):
    t_cap = t_of_cap(f"{cap_stem}-s5-en")
    title(x0, COL_W, tone, tone_fill, line1, f"Gauge capture: t = {t_cap:.1f} s")
    note(f"{line1}: gauge capture at t", round(t_cap, 1), f"captures[{cap_stem}-s5-en].at - started_at")
    state = ("before" if cap_stem == BEFORE else "after")
    extrusion = d.image(x0, Y0, S2_W, S2_H, png(s2[state], SPEC["embed_px"]))
    # callout on the melt pump (the actuator of the correction), placed on the empty background above the barrel end
    pump_sp = CAPTURES[f"{cap_stem}-s2-en"]["plant"]["pumpSp"]
    cb_w, cb_h = 96, 28
    cb_x, cb_y = x0 + S2_W - cb_w - 52, Y0 + 3
    lab = d.box(cb_x, cb_y, cb_w, cb_h, f"melt-pump set-point<br><b>{pump_sp:.0f} rpm</b>", fill="#FFFFFF", stroke=tone,
                font=8.5, stroke_width=1.0, arc=22, spacing=1)
    note(f"{line1}: melt-pump set-point", pump_sp, f"captures[{cap_stem}-s2-en].plant.pumpSp")
    px, py = x0 + SPEC["pump_rel"][0] * S2_W, Y0 + SPEC["pump_rel"][1] * S2_H
    # leader: straight tick from the bottom of the callout to the top edge of the melt-pump icon (no arrow head)
    d.edge(src=lab, end=(px, py - 13), color=tone, width=0.9, straight=True, extra="endArrow=none;endFill=0;exitX=0.95;exitY=1;exitDx=0;exitDy=0;")
    y5 = Y0 + S2_H + GAP
    gauge = d.image(x0 + (COL_W - S5_W) / 2, y5, S5_W, S5_H, png(s5[state], SPEC["embed_px"]))
    window = "disturbed" if state == "before" else "recovered"
    win = stats[window]
    cap_pl = CAPTURES[f"{cap_stem}-s5-en"]["plant"]
    yb = y5 + S5_H + GAP
    d.box(x0, yb, COL_W, BADGE_H,
          f"Window means: thickness <b>{win['thickness_um']['mean']:.2f} µm</b> · 2σ {win['sigma2_pct']['mean']:.2f} %<br>"
          f"Speed setpoint {cap_pl['lineSpeedSp']:.0f} m/min · max active alarms <b>{int(round(win['active_alarms_max']['max']))}</b>",
          fill=tone_fill, stroke=tone, font=8.5, stroke_width=1.0, arc=10)
    note(f"{line1}: steady-state mean thickness", win["thickness_um"]["mean"], f"stats.{window}.thickness_um.mean")
    note(f"{line1}: steady-state 2sigma", win["sigma2_pct"]["mean"], f"stats.{window}.sigma2_pct.mean")
    note(f"{line1}: line speed", cap_pl["lineSpeedSp"], f"captures[{cap_stem}-s5-en].plant.lineSpeedSp")
    note(f"{line1}: active alarms (window max)", win["active_alarms_max"]["max"], f"stats.{window}.active_alarms_max.max")
    return extrusion, gauge


# ---- prior context and later action: deliberately unconnected to the main path ----
STYLE = {"operator": (OPERATOR_FILL, OPERATOR_STROKE), "platform": (PLATFORM_FILL, PLATFORM_STROKE),
         "response": (RESPONSE_FILL, RESPONSE_STROKE)}


def step_box(number, x, y, w, h):
    kind, text = steps[number]
    fill, stroke = STYLE[kind]
    card = d.box(x, y, w, h, text, fill=fill, stroke=stroke, font=9.5, align="left",
                 dashed=(kind == "response"), extra="spacingLeft=25;", spacing=3)
    d.box(x + 6, y + (h - 16) / 2, 16, 16, str(number), fill=stroke, stroke="none",
          font=9.5, font_color="#FFFFFF", bold=True, spacing=0, arc=24)
    return card


def context_strip(y, width, heading, subtitle):
    d.box(LEFT_X, y, width, CONTEXT_H, fill="#F6F8FA", stroke="#D4DCE6")
    d.text(LEFT_X + 9, y, 82, CONTEXT_H,
           f"<b>{heading}</b><br><span style='color:{MUTED}'>{subtitle}</span>", font=9, valign="middle")


context_x = LEFT_X + 94
content_h = CONTEXT_H - 8
strip_w = W - 2 * LEFT_X
prior_w = (strip_w - (context_x - LEFT_X) - 4 - GAP) / 2
context_strip(TOP, strip_w, "Prior context", "Speed disturbance")
step_box(1, context_x, TOP + 4, prior_w, content_h)
step_box(2, context_x + prior_w + GAP, TOP + 4, prior_w, content_h)

# ---- left equipment crop -> workflow (3–6 only) -> right equipment crop ----
before_extrusion, _ = side(LEFT_X, AMBER, AMBER_FILL, "Before correction", BEFORE)
_, after_gauge = side(RIGHT_X, GREEN, GREEN_FILL, "After pump write", AFTER)
title(FLOW_X, FLOW_W, INK, "#F3F4F6", "Job-setting workflow", "AgentWorkShop · simulated line twin")
ids, centers, y = [], [], Y0 + 38
for number in (3, 4, 5, 6):
    h = STEP_H + 8 if number == 6 else STEP_H  # three lines for the recovery criterion
    ids.append(step_box(number, FLOW_X, y, FLOW_W, h))
    centers.append(y + h / 2)
    y += h + STEP_GAP
for a, b in zip(ids, ids[1:]):
    d.edge(src=a, tgt=b, color=MUTED, width=1.2, straight=True,
           extra="exitX=0.5;exitY=1;entryX=0.5;entryY=0;endSize=4;")
# Align each arrow to the equipment crop it connects to; the two side views are not simultaneous captures.
extrusion_exit = (centers[0] - Y0) / S2_H
gauge_entry = (centers[-1] - (Y0 + S2_H + GAP)) / S5_H
d.edge(src=before_extrusion, tgt=ids[0], color=AMBER, width=1.6, straight=True,
       extra=f"exitX=1;exitY={extrusion_exit:.4f};entryX=0;entryY=0.5;")
d.edge(src=ids[-1], tgt=after_gauge, color=GREEN, width=1.6, straight=True,
       extra=f"exitX=1;exitY=0.5;entryX=0;entryY={gauge_entry:.4f};")

later_y = SIDE_BOTTOM + GAP
later_w = 472
context_strip(later_y, later_w, "Later action", "After the right view")
step_box(7, context_x, later_y + 4, later_w - (context_x - LEFT_X) - 4, content_h)

# ---- legend beside (not in) the later-action strip ----
lx = LEFT_X + later_w + 27
for i, (kind, label, w) in enumerate(zip(STYLE, ("HMI / manual-route action", "AgentWorkShop action", "Twin response"),
                                          SPEC["legend_w"])):
    yl = later_y + 3 + 13 * i
    fill, stroke = STYLE[kind]
    d.box(lx, yl, 13, 10, fill=fill, stroke=stroke, rounded=False, dashed=(kind == "response"), stroke_width=1.0)
    d.text(lx + 18, yl - 2, w, 14, label, font=8.5, color=MUTED)
d.height = int(round(later_y + CONTEXT_H + 6))

out = FIG / "Figure_7.drawio"
d.save(out)
(FIG / "fig7_manifest.json").write_text(json.dumps({
    "run": SPEC["run"], "captures": {"before": BEFORE, "after": AFTER}, "canvas_px": [W, d.height],
    "size_in": [W / PX_IN, d.height / PX_IN], "items": MANIFEST}, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
print(json.dumps({"drawio": str(out), "canvas": [W, d.height], "s2_px": s2["before"].size, "s5_px": s5["before"].size,
                  "size_in": [W / PX_IN, round(d.height / PX_IN, 2)]}))
