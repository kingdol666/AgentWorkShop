"""Figure 1 - the equipment of the cast-film line and the recorded operation that introduces the write problem.

Run:  python -I tools/make_fig1_drawio.py      (then:  bash tools/export_figures.sh Figure_1)
Input:  figures/Figure_1-equipment-image.png   equipment illustration (cropped at native resolution, not resampled)
        data/summary.json, data/experiment.csv, data/writes.csv, data/reconciliation.csv
                                                every number printed in the figure
Output: figures/Figure_1.drawio                 editable draw.io master: the illustration is one image object;
                                                the sequence bar, step cards, badges, arrows, labels and legend
                                                are native objects
        figures/Figure_1.manifest.json          the numbers printed and the data fields they come from

Layout, top to bottom: [sequence bar: the four steps in recorded order with wall-clock times]
-> [step cards 3 (pump write) and 1 (line-speed change)] -> [equipment strip with machine labels]
-> [legend | step cards 2 and 4 (gauge observations)]. Each card sits next to the machine it acts on
or reads from, so every arrow is short and none crosses another.
"""
from __future__ import annotations

import base64
import csv
import html
import json
from io import BytesIO
from pathlib import Path
from statistics import fmean

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
ART = ROOT / "figures"
DATA = ROOT / "data"

INK = "#1F2A30"
MUTED = "#5B6B73"
NEUTRAL_STROKE, NEUTRAL_FILL = "#6B7A80", "#F5F7F8"
EXTERNAL_STROKE, EXTERNAL_FILL = "#C77700", "#FFF3DF"
PLATFORM_STROKE, PLATFORM_FILL = "#1F5A8A", "#E8F1FA"
GAUGE_STROKE, GAUGE_FILL = "#147D64", "#E7F4F0"

W, M = 1000, 8              # canvas width and outer margin, in draw.io px (printed at \columnwidth)
FONT, LINE = 31, 38         # body text: about 7.3 pt at the printed column width
PAD = 14
MANIFEST: list[dict] = []


def esc(text):
    return html.escape(text, quote=True)


def note(text, value, source):
    MANIFEST.append({"text": text, "value": value, "source": source})


def read_csv(name):
    with (DATA / name).open(newline="", encoding="utf-8-sig") as stream:
        return list(csv.DictReader(stream))


class Diagram:
    """Minimal draw.io (mxGraph) writer: boxes, texts, images and edges as native objects."""

    def __init__(self, name, width, height):
        self.name, self.width, self.height = name, width, height
        self.cells: list[str] = []
        self.n = 0

    def _id(self, prefix):
        self.n += 1
        return f"{prefix}{self.n}"

    def box(self, x, y, w, h, label="", fill="#FFFFFF", stroke=INK, font=FONT, bold=False, rounded=True,
            dashed=False, align="center", valign="middle", font_color=INK, extra="", stroke_width=2, arc=8,
            spacing=PAD):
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

    def text(self, x, y, w, h, label, font=FONT, color=INK, bold=False, align="left", valign="top", extra=""):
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
            f"strokeColor=none;strokeWidth=0;image=data:image/png,{b64};"
        )
        self.cells.append(
            f'<mxCell id="{i}" value="" style="{style}" vertex="1" parent="1">'
            f'<mxGeometry x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" as="geometry"/></mxCell>'
        )
        return i

    def edge(self, points, color=INK, width=3, dashed=False, arrow=True, start=None, end=None, extra="",
             head=8):
        """Straight polyline through points; the optional arrow head is at the last point."""
        i = self._id("e")
        style = (
            "edgeStyle=none;html=1;"
            f"strokeColor={color};strokeWidth={width};endFill=1;endSize={head};startSize=0;"
            f"{'endArrow=block;' if arrow else 'endArrow=none;'}{'dashed=1;dashPattern=8 6;' if dashed else ''}{extra}"
        )
        pts = ([start] if start else []) + list(points) + ([end] if end else [])
        geo = '<mxGeometry relative="1" as="geometry">'
        for k, (px, py) in enumerate(pts):
            tag = ' as="sourcePoint"' if k == 0 else (' as="targetPoint"' if k == len(pts) - 1 else "")
            geo += f'<mxPoint x="{px:.1f}" y="{py:.1f}"{tag}/>'
        if len(pts) > 2:
            geo += '<Array as="points">' + "".join(f'<mxPoint x="{px:.1f}" y="{py:.1f}"/>' for px, py in pts[1:-1]) + "</Array>"
        geo += "</mxGeometry>"
        self.cells.append(f'<mxCell id="{i}" style="{style}" edge="1" parent="1">{geo}</mxCell>')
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
summary = json.loads((DATA / "summary.json").read_text(encoding="utf-8"))
samples, writes, reconciliation = (read_csv(name) for name in ("experiment.csv", "writes.csv", "reconciliation.csv"))
hmi, = [row for row in writes if row["side"] == "plant-hmi"]
pump, = [row for row in writes if row["side"] == "agentworkshop-recipe"]
hmi_record, = [row for row in reconciliation if row["matched"] == "plant-only"]
pump_record, = [row for row in reconciliation if row["ledger_source"] == "agent"]


def window_mean(bounds):
    start, end = bounds
    retained = [float(row["thickness_pv"]) for row in samples if start <= float(row["t_wall_s"]) <= end]
    return fmean(retained), len(retained)


def span(bounds):
    return f"{bounds[0]:.1f}–{bounds[1]:.1f} s"


if not (pump["ack"] == "readback-verified" and float(pump["to"]) == float(pump["readback"])
        and float(pump_record["new"]) == float(pump["readback"]) and pump_record["protocol"] == "modbus-tcp"):
    raise ValueError("S2 does not record the expected matched Modbus TCP pump readback")
disturbed, n_disturbed = window_mean(summary["windows_s"]["disturbed"])
recovered, n_recovered = window_mean(summary["windows_s"]["recovered"])
if not (float(hmi["t_wall_s"]) < summary["windows_s"]["disturbed"][0] <= summary["windows_s"]["disturbed"][1]
        < float(pump["t_wall_s"]) < summary["windows_s"]["recovered"][0] <= summary["windows_s"]["recovered"][1]):
    raise ValueError("S2 windows do not bracket the recorded sequence")

t_hmi = f"{float(hmi_record['plant_t_s']):.1f} s"
t_pump = f"{float(pump_record['plant_t_s']):.1f} s"
span_disturbed, span_recovered = span(summary["windows_s"]["disturbed"]), span(summary["windows_s"]["recovered"])
speed_pair = f"{float(hmi['from']):g} → {float(hmi['to']):g} m/min"
pump_pair = f"{float(pump['from']):g} → {float(pump['to']):g} rpm"
readback = f"Readback: {float(pump['readback']):g} rpm"
for text, value, source in (
        ("step 1 time", t_hmi, "reconciliation.csv plant_t_s (HMI write)"),
        ("step 2 window", span_disturbed, "summary.json windows_s.disturbed"),
        ("step 3 time", t_pump, "reconciliation.csv plant_t_s (pump write)"),
        ("step 4 window", span_recovered, "summary.json windows_s.recovered"),
        ("step 1 setpoint", speed_pair, "writes.csv (plant-hmi)"),
        ("step 3 setpoint", pump_pair, "writes.csv (recipe)"),
        ("step 3 readback", readback, "writes.csv readback"),
        ("step 2 mean", f"Mean {disturbed:.2f} µm", f"experiment.csv thickness_pv, {n_disturbed} samples"),
        ("step 4 mean", f"Mean {recovered:.2f} µm", f"experiment.csv thickness_pv, {n_recovered} samples")):
    note(text, value, source)

# ------------------------------------------------------------------ geometry
with Image.open(ART / "Figure_1-equipment-image.png") as picture:
    image = picture.convert("RGB")
# White space removed above and below the native illustration; nothing is resampled.
crop = (10, 205, image.width - 6, 535)
equipment = image.crop(crop)
buffer = BytesIO()
equipment.save(buffer, format="PNG", optimize=True)

STRIP_X, STRIP_W = M, W - 2 * M
scale = STRIP_W / equipment.width
STRIP_H = equipment.height * scale


def strip_x(image_x):
    return STRIP_X + (image_x - crop[0]) * scale


def strip_y(image_y):
    return STRIP_Y + (image_y - crop[1]) * scale


BAR_Y, BAR_H = M, 44
CARD_Y, CARD_H = BAR_Y + BAR_H + 20, 4 * LINE + 2 * PAD
CHANNEL = 44
STRIP_Y = CARD_Y + CARD_H + CHANNEL
LABEL_Y = STRIP_Y + STRIP_H + 11
ROW1, ROW2 = LABEL_Y, LABEL_Y + 40
BOTTOM = ROW2 + 36 + 26 + (4 * LINE + 2 * PAD)
LEGEND_H = 4 * LINE + 2 * PAD
GAUGE_H = 3 * LINE + 2 * PAD
H = BOTTOM + M

d = Diagram("Figure_1", W, H)
tones = {1: (EXTERNAL_STROKE, EXTERNAL_FILL), 2: (GAUGE_STROKE, GAUGE_FILL),
         3: (PLATFORM_STROKE, PLATFORM_FILL), 4: (GAUGE_STROKE, GAUGE_FILL)}
times = {1: t_hmi, 2: span_disturbed, 3: t_pump, 4: span_recovered}


def badge(x, y, number, size=34):
    stroke = tones[number][0]
    d.box(x, y, size, size, str(number), fill=stroke, stroke=stroke, font=FONT, bold=True, font_color="#FFFFFF",
          arc=50, spacing=0, stroke_width=0)


# ---- sequence bar: the four steps in recorded order (pills sized to their text)
pill_x, gap = M, 40
for number, pill_w in ((1, 160), (2, 270), (3, 160), (4, 270)):
    d.box(pill_x, BAR_Y, pill_w, BAR_H, fill="#FFFFFF", stroke=tones[number][0], arc=50, stroke_width=2)
    badge(pill_x + 6, BAR_Y + 5, number)
    d.text(pill_x + 50, BAR_Y, pill_w - 56, BAR_H, times[number], valign="middle")
    if number < 4:
        d.edge([(pill_x + pill_w + 4, BAR_Y + BAR_H / 2), (pill_x + pill_w + gap - 4, BAR_Y + BAR_H / 2)],
               color=NEUTRAL_STROKE, width=2.4, head=7)
    pill_x += pill_w + gap


def card(x, y, w, h, number, lines):
    stroke, fill = tones[number]
    d.box(x, y, w, h, fill=fill, stroke=stroke, arc=6)
    badge(x + PAD, y + PAD, number)
    body = "<br>".join([f"<b>{lines[0]}</b>"] + list(lines[1:]))
    d.text(x + PAD + 34 + 14, y, w - 2 * PAD - 48, h, body, valign="middle")


# ---- step cards next to the pump and the winder
CARD_W = (W - 2 * M - 16) / 2
card(M, CARD_Y, CARD_W, CARD_H, 3, ["Write pump setpoint", "Platform · Modbus TCP", pump_pair, readback])
card(M + CARD_W + 16, CARD_Y, CARD_W, CARD_H, 1,
     ["Set master speed", "Local HMI · HTTP", speed_pair, "Outside the platform"])

# ---- equipment strip
d.image(STRIP_X, STRIP_Y, STRIP_W, STRIP_H, buffer.getvalue())
PUMP_X, DIE_X, GAUGE_X, WINDER_X = (strip_x(v) for v in (555, 810, 1357, 1782))
pump_top, winder_top = strip_y(347), strip_y(292)
d.edge([(PUMP_X, CARD_Y + CARD_H), (PUMP_X, pump_top - 3)], color=PLATFORM_STROKE)
d.edge([(PUMP_X + 24, pump_top - 3), (PUMP_X + 24, CARD_Y + CARD_H)], color=PLATFORM_STROKE, dashed=True)
d.edge([(WINDER_X, CARD_Y + CARD_H), (WINDER_X, winder_top - 3)], color=EXTERNAL_STROKE)

# The original image shows the omitted orientation section as open web between chill roll and gauge;
# the note sits in the channel above the strip and points down to that part of the web.
web_y = strip_y(368)
BREAK_X = strip_x(1110)
d.text(BREAK_X - 200, CARD_Y + CARD_H + 4, 400, CHANNEL - 6, "orientation omitted //", color=MUTED, align="center",
       valign="middle")
d.edge([(BREAK_X, CARD_Y + CARD_H + CHANNEL - 2), (BREAK_X, web_y - 2)], color=MUTED, width=1.5, dashed=True,
       arrow=False, extra="dashPattern=2 4;")

# ---- machine labels: two staggered rows so that no label touches its neighbour
strip_bottom = STRIP_Y + STRIP_H
for image_x, label_x, name, row, label_w in ((260, 130, "Extruder", ROW1, 170), (810, 440, "Die and chill roll", ROW1, 330),
                                             (1782, 890, "Winder", ROW1, 130), (555, 277, "Melt pump", ROW2, 210),
                                             (1357, GAUGE_X, "Thickness gauge", ROW2, 290)):
    d.edge([(strip_x(image_x), strip_bottom + 1), (strip_x(image_x), row - 1)], color=NEUTRAL_STROKE, width=1.5,
           arrow=False)
    d.text(label_x - label_w / 2, row, label_w, 36, name, align="center", valign="middle")

# ---- legend and the two gauge cards
gauge_bottom = ROW2 + 34
d.box(M, BOTTOM - LEGEND_H, 364, LEGEND_H, fill=NEUTRAL_FILL, stroke=NEUTRAL_STROKE, arc=6)
legend_lines = ["<b>Interfaces</b>",
                f"<span style='color:{EXTERNAL_STROKE}'>&#9632;</span> Local write (HMI)",
                f"<span style='color:{PLATFORM_STROKE}'>&#9632;</span> Platform write",
                f"<span style='color:{GAUGE_STROKE}'>&#9632;</span> Gauge observation"]
d.text(M + PAD, BOTTOM - LEGEND_H, 364 - 2 * PAD, LEGEND_H, "<br>".join(legend_lines), valign="middle")

GAUGE_W = 290
x2, x4 = 382, 692
muted = f"<span style='color:{MUTED}'>window mean</span>"
card(x2, BOTTOM - GAUGE_H, GAUGE_W, GAUGE_H, 2, ["Film thins", f"{disturbed:.2f} µm", muted])
card(x4, BOTTOM - GAUGE_H, GAUGE_W, GAUGE_H, 4, ["Film recovers", f"{recovered:.2f} µm", muted])
top = BOTTOM - GAUGE_H
d.edge([(GAUGE_X - 72, gauge_bottom), (x2 + GAUGE_W / 2, top - 2)], color=GAUGE_STROKE)
d.edge([(GAUGE_X + 78, gauge_bottom), (x4 + GAUGE_W / 2, top - 2)], color=GAUGE_STROKE)

d.save(ART / "Figure_1.drawio")
(ART / "Figure_1.manifest.json").write_text(json.dumps({
    "style": "Equipment strip with a recorded-operation sequence bar, step cards and interface legend",
    "canvas_px": [W, round(H, 1)],
    "print_width_pt": 237.4,
    "equipment_crop_px": list(crop),
    "equipment_native_px": [equipment.width, equipment.height],
    "printed_bitmap_ppi": round(equipment.width * 72 / (STRIP_W / W * 237.4), 1),
    "body_font_pt_at_print": round(FONT * 0.75 * 237.4 / W, 2),
    "numbers": MANIFEST,
}, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
print(f"Wrote Figure_1.drawio ({W} x {H:.0f} px) and manifest")
print(f"Twin gauge means: disturbed {disturbed:.2f} µm ({n_disturbed} samples); recovered {recovered:.2f} µm ({n_recovered} samples)")
print(f"HMI write {t_hmi}; pump write {t_pump}; windows {span_disturbed}, {span_recovered}")
