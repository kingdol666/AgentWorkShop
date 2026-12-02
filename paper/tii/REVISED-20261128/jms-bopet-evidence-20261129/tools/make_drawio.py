"""Generate editable draw.io sources for the BOPET experiment figures.

Run:  python -I tools/make_drawio.py
Out:  figures/figB1_system.drawio, figures/figB2_timeline.drawio

The .drawio files are the editable masters. Export them with
tools/export_figures.sh (draw.io desktop CLI) to SVG and PDF.
"""
from __future__ import annotations

import html
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FIG = ROOT / "figures"
FIG.mkdir(parents=True, exist_ok=True)

PROTO = {
    "OPC UA": ("#2E5E8C", "#E8F0F8"),
    "Modbus TCP": ("#0F766E", "#E6F4F1"),
    "Modbus RTU": ("#6D28D9", "#F1EBFE"),
    "MQTT": ("#B45309", "#FEF3E2"),
    "HTTP": ("#B91C1C", "#FDECEC"),
}
INK = "#1F2937"
MUTED = "#4B5563"
GRID = "#D1D5DB"


def esc(s: str) -> str:
    """Escape for an XML attribute; draw.io decodes entities back to HTML."""
    return html.escape(s, quote=True)


class Diagram:
    def __init__(self, name: str, width: int, height: int):
        self.name = name
        self.width = width
        self.height = height
        self.cells: list[str] = []
        self.n = 0

    def _id(self, prefix: str) -> str:
        self.n += 1
        return f"{prefix}{self.n}"

    def box(self, x, y, w, h, label, fill="#FFFFFF", stroke=INK, font=10,
            bold=False, rounded=True, dashed=False, align="center", valign="middle",
            font_color=INK, pad=3, extra=""):
        i = self._id("b")
        weight = "fontStyle=1;" if bold else ""
        style = (
            f"rounded={1 if rounded else 0};whiteSpace=wrap;html=1;"
            f"fillColor={fill};strokeColor={stroke};strokeWidth=1.3;"
            f"fontFamily=Arial;fontSize={font};fontColor={font_color};"
            f"align={align};verticalAlign={valign};spacing={pad};{weight}"
            f"{'dashed=1;' if dashed else ''}{extra}"
        )
        self.cells.append(
            f'<mxCell id="{i}" value="{esc(label)}" style="{style}" vertex="1" parent="1">'
            f'<mxGeometry x="{x}" y="{y}" width="{w}" height="{h}" as="geometry"/></mxCell>'
        )
        return i

    def text(self, x, y, w, h, label, font=9, color=INK, bold=False,
             align="left", valign="middle"):
        i = self._id("t")
        style = (
            f"text;html=1;strokeColor=none;fillColor=none;align={align};verticalAlign={valign};"
            f"fontFamily=Arial;fontSize={font};fontColor={color};"
            f"{'fontStyle=1;' if bold else ''}"
        )
        self.cells.append(
            f'<mxCell id="{i}" value="{esc(label)}" style="{style}" vertex="1" parent="1">'
            f'<mxGeometry x="{x}" y="{y}" width="{w}" height="{h}" as="geometry"/></mxCell>'
        )
        return i

    def arrow(self, src, tgt, label="", color=INK, dashed=False, width=1.2,
              start="none", end="block", font=8):
        i = self._id("e")
        style = (
            f"edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;"
            f"strokeColor={color};strokeWidth={width};endArrow={end};endFill=1;"
            f"startArrow={start};startFill=1;fontFamily=Arial;fontSize={font};fontColor={color};"
            f"{'dashed=1;' if dashed else ''}"
        )
        self.cells.append(
            f'<mxCell id="{i}" value="{esc(label)}" style="{style}" edge="1" parent="1" '
            f'source="{src}" target="{tgt}"><mxGeometry relative="1" as="geometry"/></mxCell>'
        )
        return i

    def save(self):
        xml = (
            '<mxfile host="app.diagrams.net" modified="2026-11-29T00:00:00.000Z" '
            'agent="BOPET experiment figure generator" version="24.7.17">\n'
            f'  <diagram id="{self.name}" name="{self.name}">\n'
            f'    <mxGraphModel dx="1000" dy="700" grid="1" gridSize="10" guides="1" '
            f'tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" '
            f'pageWidth="{self.width}" pageHeight="{self.height}" math="0" shadow="0">\n'
            '      <root>\n'
            '        <mxCell id="0"/>\n'
            '        <mxCell id="1" parent="0"/>\n'
            + "\n".join("        " + c for c in self.cells)
            + "\n      </root>\n    </mxGraphModel>\n  </diagram>\n</mxfile>\n"
        )
        path = FIG / f"{self.name}.drawio"
        path.write_text(xml, encoding="utf-8")
        return path


def fig_b1() -> Path:
    d = Diagram("figB1_system", 800, 440)
    # ---- runtime ----
    d.box(10, 8, 780, 78, "", fill="#F8FAFC", stroke=GRID)
    d.text(18, 12, 600, 18, "AgentWorkShop runtime — governed setpoint boundary", 13, "#2E5E8C", True)
    cards = [
        ("Scene contract", "8 nodes · 252 points", "#E8F0F8", "#2E5E8C"),
        ("DAQ mapping", "196 nodes · 5 protocols", "#E6F4F1", "#0F766E"),
        ("Write guard", "range ∩ recipe ∩ step", "#FEF3E2", "#B45309"),
        ("Approval", "HITL · readback grade", "#F1EBFE", "#6D28D9"),
        ("Ledger", "anchor · source · time", "#FDECEC", "#B91C1C"),
    ]
    for i, (title, body, fill, stroke) in enumerate(cards):
        x = 16 + i * 154
        d.box(x, 34, 146, 44, f"<b>{title}</b><br><font style='font-size:8px'>{body}</font>",
              fill=fill, stroke=stroke, font=10)
    # ---- node band ----
    d.box(10, 94, 780, 172, "", fill="#FFFFFF", stroke=GRID, dashed=True)
    d.text(18, 98, 700, 16, "Plant side — eight PLC / gateway nodes, five protocol stacks", 12, INK, True)
    nodes = [
        ("PLC01", "Drying", "OPC UA", "15 / 2", "port 4762", "S1"),
        ("PLC02", "Extrusion", "Modbus TCP", "48 / 12", "port 4763", "S2"),
        ("PLC03", "MDO drives", "Modbus TCP", "24 / 3", "port 4764", "S3"),
        ("PLC04", "Tenter (TDO)", "OPC UA", "82 / 18", "port 4765", "S4"),
        ("QCS07", "Gauge & ADC", "MQTT", "16 / 2", "port 4761", "S5"),
        ("PLC05", "Corona/winder", "Modbus TCP", "24 / 6", "port 4766", "S6–S7"),
        ("GW06", "Aux TC units", "Modbus RTU", "30 / 6", "port 4767", "S3–S4"),
        ("LCS08", "Line control", "HTTP", "13 / 2", "port 4768", "line"),
    ]
    for i, (code, name, proto, cnt, ep, sec) in enumerate(nodes):
        x = 18 + (i % 4) * 192
        y = 120 + (i // 4) * 68
        stroke, fill = PROTO[proto]
        d.box(x, y, 180, 56,
              f"<b>{code} · {name}</b><br>"
              f"<font style='font-size:8px'>{proto} · {cnt} points · {ep}</font>",
              fill=fill, stroke=stroke, font=11, align="left", pad=6)
        d.text(x + 150, y + 2, 26, 12, sec, 7, stroke, True, align="right")
    d.text(250, 86, 300, 10, "five protocol drivers · read and governed write", 9, "#2E5E8C", True, align="center")
    # ---- process band ----
    d.box(10, 274, 780, 78, "", fill="#FAFAF9", stroke=GRID, dashed=True)
    d.text(18, 278, 320, 14, "Process — sequential biaxial stretching", 11, INK, True)
    d.text(330, 279, 450, 13,
           "Experiment variables: line 300→320 m/min · pump 245→261 rpm · band 0.8→0.5 µm",
           8.5, "#B45309", True)
    proc = [
        ("S1", "Drying", "PLC01"),
        ("S2", "Extrusion", "PLC02"),
        ("S3", "MDO", "PLC03"),
        ("S4", "TDO", "PLC04"),
        ("S5", "Gauge/ADC", "QCS07"),
        ("S6", "Corona", "PLC05"),
        ("S7", "Winder", "PLC05"),
    ]
    ids = []
    for i, (sec, name, ctrl) in enumerate(proc):
        x = 18 + i * 109
        b = d.box(x, 296, 100, 46, f"<b>{sec}</b> {name}<br><font style='font-size:7px'>{ctrl}</font>",
                  fill="#FFFFFF", stroke="#9CA3AF", font=10)
        ids.append(b)
        if i:
            d.arrow(ids[i - 1], b, "", "#9CA3AF", width=1.0, font=7)
    # ---- evidence strip ----
    d.box(10, 372, 780, 60, "", fill="#F8FAFC", stroke=GRID)
    d.text(18, 374, 370, 14, "Independent evidence on both sides", 10, INK, True)
    d.text(18, 390, 370, 38,
           "Plant journal: source · peer · prev → new · result<br>"
           "Platform ledger: anchor · source · prev → new · at", 9, MUTED)
    d.text(404, 374, 378, 14, "Testbed acceptance (prior drill)", 10, INK, True)
    d.text(404, 390, 378, 38,
           "Onboarding 241/241 · provisioning 490/0 · conformance 293/0<br>"
           "Cross-side reconciliation 46/46 · five protocols", 9, MUTED)
    return d.save()


def fig_b2() -> Path:
    d = Diagram("figB2_timeline", 800, 460)
    d.text(16, 8, 768, 16, "From a local throughput step to a governed thickness correction", 13, "#2E5E8C", True)
    d.text(16, 26, 768, 12,
           "Wall-clock timeline; the process runs at 20× (1 s wall = 20 s process). Values are plant-side records.",
           8, MUTED)
    cols = [16, 172, 328, 484, 640]
    heads = ["0 s", "10 s", "35 s", "56–179 s", "205 s"]
    for x, h in zip(cols, heads):
        d.text(x, 46, 140, 12, h, 9, INK, True, align="center")

    d.box(10, 62, 780, 96, "", fill="#F8FAFC", stroke=GRID)
    d.text(16, 66, 110, 12, "Plant / local HMI", 9, "#2E5E8C", True)
    d.box(10, 166, 780, 128, "", fill="#FFFBF5", stroke=GRID)
    d.text(16, 170, 150, 12, "AgentWorkShop", 9, "#B45309", True)
    d.box(10, 302, 780, 104, "", fill="#F5FBF8", stroke=GRID)
    d.text(16, 306, 150, 12, "Product quality", 9, "#0F766E", True)

    def card(x, y, w, h, title, body, stroke, fill):
        d.box(x, y, w, h, f"<b>{title}</b><br><font style='font-size:8px'>{body}</font>",
              fill=fill, stroke=stroke, font=9, align="left", pad=6)

    card(cols[0], 82, 136, 64, "Baseline", "25.00 µm · 2σ 1.32%<br>4164 kg/h · 761.9 kWh/t", "#2E5E8C", "#E8F0F8")
    card(cols[1], 82, 136, 64, "Throughput step", "line speed 300 → 320 m/min<br>thickness follows mass balance", "#2E5E8C", "#E8F0F8")
    card(cols[2], 82, 136, 64, "Mass balance", "constant pump flow, higher line speed<br>→ thinner film", "#6B7280", "#F3F4F6")
    card(cols[3], 82, 136, 64, "Line still running", "line 320 m/min<br>pump 245 rpm until the write", "#6B7280", "#F3F4F6")
    card(cols[4], 82, 136, 64, "Final state", "25.00 µm · 2σ 1.10%<br>4436 kg/h · 734.4 kWh/t", "#0F766E", "#E6F4F1")

    card(cols[0], 186, 136, 88, "Observation channel", "DAQ subscribes to the gauge<br>25.00 µm at baseline", "#B45309", "#FEF3E2")
    card(cols[1], 186, 136, 88, "Deviation observed", "mean 24.41 µm<br>low-thickness alarm active", "#B91C1C", "#FDECEC")
    card(cols[2], 186, 136, 88, "Governed write", "pump 245 → 261 rpm<br>readback 261 · anc-07f6a94c", "#B45309", "#FEF3E2")
    card(cols[3], 186, 136, 88, "Governed writes", "band 0.8 → 0.7 → 0.6 → 0.5<br>MQTT transport-ack · 3 anchors", "#6D28D9", "#F1EBFE")
    card(cols[4], 186, 136, 88, "Ledger check", "4 anchors match 4 plant records<br>lag −1 … −3 ms", "#B45309", "#FEF3E2")

    card(cols[0], 318, 136, 78, "Baseline quality", "2σ 1.32%<br>profile within 24.5–25.5 µm", "#0F766E", "#E6F4F1")
    card(cols[1], 318, 136, 78, "Off-spec excursion", "24.41 µm below LSL 24.5<br>min 24.05 µm", "#B91C1C", "#FDECEC")
    card(cols[2], 318, 136, 78, "Transient", "ADC integral unwinds<br>overshoot 25.87 → 25.00 µm", "#6B7280", "#F3F4F6")
    card(cols[3], 318, 136, 78, "Uniformity", "2σ 1.32 → 1.10%<br>control band 0.5 µm", "#0F766E", "#E6F4F1")
    card(cols[4], 318, 136, 78, "Final quality", "25.00 µm · 2σ 1.10%<br>0 active alarms", "#0F766E", "#E6F4F1")

    d.text(16, 414, 768, 12,
           "Plant journal: 5 writes (1 local HMI + 4 platform)  ·  platform ledger: 4 anchors  ·  matched 4/4 by tag, value and time bracket",
           9, MUTED)
    d.text(16, 430, 768, 12,
           "Five protocol stacks exercised across the twin: OPC UA · Modbus TCP · Modbus RTU · MQTT · HTTP",
           9, MUTED)
    return d.save()


def main():
    for p in (fig_b1(), fig_b2()):
        print(p)


if __name__ == "__main__":
    main()
