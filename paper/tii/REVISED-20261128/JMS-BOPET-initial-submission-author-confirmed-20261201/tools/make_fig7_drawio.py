"""Draw the BOPET write sequence and its supporting process observations at print size.

Run: python -I tools/make_fig7_drawio.py && bash tools/export_figures.sh Figure_7
The diagram uses native editable mxGraph cells, with four replaceable twin crops.
"""
from __future__ import annotations

import base64
import csv
import hashlib
import json
import math
import xml.etree.ElementTree as ET
from datetime import datetime
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
ART, DATA = ROOT / "figures", ROOT / "data"
PARTS = ART / "fig7_parts"
W, H = 492.48, 252.0
INK, MUTED, RULE = "#162731", "#405564", "#BDCAD2"
HMI, PLATFORM, GAUGE = "#8A481A", "#215A86", "#176B60"
HMI_BG, PLATFORM_BG, GAUGE_BG = "#FAF1E8", "#EDF4F9", "#EAF5F2"


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


class Diagram:
    def __init__(self):
        self.tree = ET.Element("mxfile", host="app.diagrams.net")
        page = ET.SubElement(self.tree, "diagram", id="fig7-write-path", name="Figure_7")
        graph = ET.SubElement(page, "mxGraphModel", grid="1", gridSize="4", guides="1",
                              page="1", pageScale="1", pageWidth=str(W), pageHeight=str(H),
                              background="#FFFFFF", shadow="0")
        self.root = ET.SubElement(graph, "root")
        ET.SubElement(self.root, "mxCell", id="0")
        ET.SubElement(self.root, "mxCell", id="1", parent="0")
        self.arrows = []

    def cell(self, name, style, **attrs):
        return ET.SubElement(self.root, "mxCell", id=name, style=style, parent="1", **attrs)

    def box(self, name, x, y, w, h, style, value=""):
        node = self.cell(name, style, vertex="1", value=value)
        ET.SubElement(node, "mxGeometry", {"x": f"{x:.2f}", "y": f"{y:.2f}", "width": f"{w:.2f}",
                                          "height": f"{h:.2f}", "as": "geometry"})

    def block(self, name, x, y, w, h, fill):
        self.box(name, x, y, w, h, f"rounded=0;strokeColor=none;fillColor={fill};")

    def text(self, name, x, y, w, value, size=8.4, color=INK, bold=False, align="left"):
        # The fitted PDF puts the glyph baseline below the nominal cell top.
        self.box(name, x, y, w, size + 3, f"text;html=1;strokeColor=none;fillColor=none;align={align};"
                 f"verticalAlign=top;whiteSpace=wrap;fontFamily=Arial;fontSize={size};fontColor={color};"
                 f"spacing=0;spacingTop=0;spacingLeft=0;fontStyle={int(bold)};", value)

    def mark(self, name, x, y, n, color):
        self.box(name, x, y, 11.5, 11.5, f"ellipse;html=1;strokeColor=none;fillColor={color};"
                 "fontFamily=Arial;fontSize=8.4;fontColor=#FFFFFF;fontStyle=1;spacing=0;", str(n))

    def line(self, name, x1, y1, x2, y2, color=RULE, weight=0.65, arrow=False, *, via=(), dashed=False):
        node = self.cell(name, f"edgeStyle=none;html=1;rounded=0;strokeColor={color};strokeWidth={weight};"
                         f"endArrow={'block' if arrow else 'none'};endSize=4;endFill=1;"
                         + ("dashed=1;dashPattern=4 3;" if dashed else ""), edge="1")
        geom = ET.SubElement(node, "mxGeometry", {"relative": "1", "as": "geometry"})
        for role, x, y in (("sourcePoint", x1, y1), ("targetPoint", x2, y2)):
            ET.SubElement(geom, "mxPoint", {"x": f"{x:.2f}", "y": f"{y:.2f}", "as": role})
        if via:
            points = ET.SubElement(geom, "Array", {"as": "points"})
            for x, y in via:
                ET.SubElement(points, "mxPoint", x=f"{x:.2f}", y=f"{y:.2f}")
        if arrow:
            self.arrows.append({"id": name, "from_pt": [x1, y1], "to_pt": [x2, y2]})

    def image(self, name, path, x, y, w):
        with Image.open(path) as picture:
            iw, ih = picture.size
        h = round(w * ih / iw, 2)
        b64 = base64.b64encode(path.read_bytes()).decode("ascii")
        self.box(name, x, y, w, h, "shape=image;imageAspect=0;aspect=fixed;strokeColor=none;"
                 f"image=data:image/png,{b64};")
        return {"file": path.relative_to(ART).as_posix(), "sha256": digest(path), "pixels": [iw, ih],
                "rect_pt": [x, y, w, h], "ppi": round(min(iw * 72 / w, ih * 72 / h), 1)}

    def save(self, path):
        ET.indent(self.tree, space="  ")
        ET.ElementTree(self.tree).write(path, encoding="utf-8", xml_declaration=True)


def main():
    summary = read_json(DATA / "summary.json")
    run = summary["run"]
    run_dir = ROOT / "evidence" / f"run-{run}"
    t0 = datetime.fromisoformat(read_json(run_dir / f"run-{run}.json")["startedAt"])
    captures = {row["name"]: row for row in read_json(run_dir / "captures.json")}
    with (run_dir / f"run-{run}.jsonl").open(encoding="utf-8") as stream:
        samples = [row for line in stream if line.strip() if (row := json.loads(line))["kind"] == "sample"]
    with (DATA / "writes.csv").open(newline="", encoding="utf-8-sig") as stream:
        hmi, pump, *adc = csv.DictReader(stream)
    assert pump["to"] == pump["readback"] and pump["ack"] == "readback-verified"
    assert len(adc) == 3 and all(row["ack"] == "transport-ack" for row in adc)

    hmi_t, dispatch_t = (float(row["t_wall_s"]) for row in (hmi, pump))
    delay = summary["transients"]["back_in_spec"]["after_dispatch_s"]
    lsl, usl = (summary["limits"][key] for key in ("lsl_um", "usl_um"))
    band = " → ".join([adc[0]["from"], *(row["to"] for row in adc)])
    band_times = f"{float(adc[0]['t_wall_s']):.1f}–{float(adc[-1]['t_wall_s']):.1f} s"
    values = {
        "hmi": f"{hmi['from']} → {hmi['to']} m/min", "hmi_t": f"{hmi_t:.1f} s",
        "proposal": f"{pump['from']} → {pump['to']} rpm", "dispatch": f"{dispatch_t:.1f} s",
        "readback": f"{pump['readback']} rpm", "recovery": f"+{delay:.1f} s",
        "adc": f"{band} µm", "adc_times": band_times, "lsl": lsl, "usl": usl,
    }

    d = Diagram()
    left, right, col = 4.0, 360.48, 128.0
    mid_l, mid_r = 143.0, 349.48
    for key, x, end, title in (
        ("a", left, left + col, "(a) Before the write"),
        ("b", mid_l, mid_r, "(b) Governed pump correction"),
        ("c", right, right + col, "(c) After the write"),
    ):
        d.text(f"panel-{key}", x, 0, end - x, title, 10.3, bold=True)
        d.line(f"{key}-rule", x, 16.5, end, 16.5, RULE, 0.8)

    d.block("hmi-background", mid_l, 23, mid_r - mid_l, 24, HMI_BG)
    d.text("hmi-label", 149, 28, 68, "Local HMI", 8.6, HMI, bold=True)
    d.text("hmi-value", 205, 28, 89, values["hmi"], 8.6, HMI, bold=True)
    d.text("hmi-time", 304, 28, 38, values["hmi_t"], 8.5, HMI, align="right")

    # Solid arcs follow the recorded sequence; the lower dashed arc is explicitly conceptual.
    cx, cy, radius, badge = 246.24, 151.0, 66.0, 7.6
    def orbit(angle):
        theta = math.radians(angle)
        return (round(cx + radius * math.cos(theta), 2), round(cy + radius * math.sin(theta), 2))

    angles = [180, 225, 270, 315, 360]
    centers = [orbit(angle) for angle in angles]
    clearance = math.degrees(2 * math.asin((badge + 1.4) / (2 * radius)))
    for j, (start_angle, end_angle) in enumerate(zip(angles, [*angles[1:], 540])):
        start, end = start_angle + clearance, end_angle - clearance
        count = math.ceil((end - start) / 3.5)
        points = [orbit(start + (end - start) * k / count) for k in range(count + 1)]
        return_path = j == 4
        d.line(f"orbit-{j + 1}-{j + 2 if not return_path else 1}", *points[0], *points[-1],
               MUTED if return_path else GAUGE if j == 3 else PLATFORM,
               1.25 if return_path else 1.65, arrow=True, via=points[1:-1], dashed=return_path)
    d.line("disturbed-to-proposal", left + col + 2, cy, centers[0][0] - badge - 1.3, cy, INK, 1.25, arrow=True)
    d.line("recovery-to-gauge", centers[-1][0] + badge + 1.3, cy, right - 1.2, cy, GAUGE, 1.25, arrow=True)

    steps = [
        ("Propose", values["proposal"], "Scripted"),
        ("Approve", "Scripted proxy", ""),
        ("Dispatch", f"Modbus TCP · {values['dispatch']}", ""),
        ("Read back", values["readback"], ""),
        ("Recovery", values["recovery"], "After result log"),
    ]
    for i, ((nx, ny), _) in enumerate(zip(centers, steps), 1):
        color = GAUGE if i == 5 else PLATFORM
        d.box(f"step-{i}-number", nx - badge, ny - badge, 2 * badge, 2 * badge,
              f"ellipse;html=1;strokeColor=none;fillColor={color};fontFamily=Arial;"
              "fontSize=8.7;fontColor=#FFFFFF;fontStyle=1;spacing=0;", str(i))
    for i, ((title, value, detail), (x, y, w, align)) in enumerate(zip(steps, (
        (192, 126, 65, "left"), (143, 70, 56, "right"), (201, 48.5, 90.5, "center"),
        (294, 70, 55, "left"), (245, 148, 55, "right"),
    )), 1):
        color = GAUGE if i == 5 else PLATFORM
        d.text(f"step-{i}-title", x, y, w, title, 9.0, bold=True, align=align)
        d.text(f"step-{i}-value", x, y + 11, w, value, 8.4, color, align=align)
        if detail:
            d.text(f"step-{i}-detail", x, y + 21.5, w, detail, 8.1, MUTED, align=align)

    # A compact key uses the interior without asking readers to infer semantics from color alone.
    d.line("platform-key", 216, 111, 226, 111, PLATFORM, 1.6)
    d.text("platform-key-text", 230, 104.3, 70, "Platform record", 8.1, PLATFORM)
    d.line("gauge-key", 216, 122, 226, 122, GAUGE, 1.6)
    d.text("gauge-key-text", 230, 115.3, 73, "Gauge observation", 8.1, GAUGE)
    d.text("return-label", 188, 192.5, 116.5, "Design-only return", 8.1, MUTED, align="center")

    fixtures, frames = {}, []
    for state, panel, phase, capture, x, quality_tone, pump_tone in (
        ("before", "a", "disturbed", "D-s5-en", left, HMI, GAUGE),
        ("after", "c", "recovered", "P-s5-en", right, GAUGE, HMI),
    ):
        path = PARTS / "frames" / f"fig7-{state}.json"
        fixture = read_json(path)
        capture_t = datetime.fromisoformat(captures[capture]["at"]).timestamp()
        sample = min(samples, key=lambda row: abs(row["wall"] - capture_t * 1000))
        sample_t = round(sample["wall"] / 1000 - t0.timestamp(), 3)
        quality = fixture["line"]["quality"]
        tags = fixture["nodes"]["PLC02"]["tags"]
        assert quality["mean"] == sample["plant"]["thicknessPv"]
        assert tags["EXT_SP_PumpSpeed"]["v"] == sample["plant"]["pumpSp"]
        fixtures[state] = {"file": path.relative_to(ART).as_posix(), "sha256": digest(path),
                           "anchor_capture": capture, "sample_t_s": sample_t,
                           "pump_sp": sample["plant"]["pumpSp"], "pump_pv": sample["plant"]["pumpPv"],
                           "mean_um": quality["mean"], "line_speed_sp": sample["plant"]["lineSpeedSp"]}
        for segment, tile_x, tile_y, tile_w in (("s2", x, 23.0, col), ("s5", x, 136.0, 72.0)):
            stem = f"{segment}-{state}"
            frame = d.image(stem, PARTS / f"{stem}.png", tile_x, tile_y, tile_w)
            frames.append({**frame, "frame": state, "segment": segment, "sample_t_s": sample_t})
        d.text(f"{panel}-pump", x, 110, col, f"Pump setpoint · {sample['plant']['pumpSp']:g} rpm", 9.3, pump_tone, bold=True)
        d.text(f"{panel}-sample", x, 120.5, col, f"Replayed sample · {sample_t:.2f} s", 8.1, MUTED)
        mean = summary["stats"][phase]["thickness_um"]["mean"]
        d.text(f"{panel}-quality", x + 77, 139, 51, f"{mean:.2f} µm", 11.0, quality_tone, bold=True)
        status = "Below LSL" if mean < lsl else "In spec"
        d.text(f"{panel}-status", x + 77, 154, 51, status, 8.4, quality_tone, bold=True)
        d.text(f"{panel}-mean", x + 77, 166, 51, "Window mean", 8.1, MUTED)
        d.text(f"{panel}-speed", x, 214.5, col, f"Line setpoint · {sample['plant']['lineSpeedSp']:g} m/min", 8.2, MUTED)

    d.block("adc-background", 4.0, 233, 484.48, 17, "#EEF2F4")
    d.block("adc-key", 4.0, 233, 2.5, 17, MUTED)
    d.text("panel-d", 10.5, 234, 104, "ADC band · MQTT", 9.1, bold=True)
    d.text("adc-value", 111, 234, 127, values["adc"], 8.8, PLATFORM, bold=True)
    d.text("adc-time", 239, 234.5, 86, values["adc_times"], 8.4, MUTED)
    d.text("adc-evidence", 324, 234.5, 157.5, "Transport acknowledgment only", 8.4, MUTED, bold=True, align="right")

    master = ART / "Figure_7.drawio"
    d.save(master)
    manifest = {
        "variant": "drawio-three-panel-cycle", "run": run, "page_pt": [W, H], "values": values,
        "steps": [{"title": a, "value": b, "detail": c} for a, b, c in steps],
        "arrows": d.arrows, "frames": frames, "fixtures": fixtures,
        "fit": {"reference": frames[0]["file"], "reference_px": frames[0]["rect_pt"]},
        "objects": len(d.root) - 2, "files_sha256": {master.name: digest(master)},
        "notes": ["Solid arrows show recorded order, not automatic triggers or causation.",
                  "The four crops use two composite fixtures. Selected channels use the nearest retained samples to "
                  "the two gauge captures; unlogged channels are inherited from the base snapshots.",
                  "Each gauge crop shows the sampled mean at a single instant; outside labels show window means.",
                  "Recovery is a separate process observation. Later ADC writes have transport acknowledgment only."],
    }
    (ART / "Figure_7.manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Figure 7: {manifest['objects']} editable objects; {W} × {H} pt")


if __name__ == "__main__":
    main()
