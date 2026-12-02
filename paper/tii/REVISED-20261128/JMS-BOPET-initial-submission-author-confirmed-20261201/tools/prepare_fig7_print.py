"""Prepare the print copy of the author-edited Figure 7 without modifying the master.

The edit retains the three panel borders and all evidence labels. It removes a
stray diagonal and restores the horizontal title rule and top border.
"""
from __future__ import annotations

import base64
import hashlib
import json
from pathlib import Path
from xml.etree import ElementTree as ET

ART = Path(__file__).resolve().parent.parent / "figures"
MASTER = ART / "Figure_7.drawio"
PRINT = ART / "Figure_7-print.drawio"
MANIFEST = ART / "Figure_7.manifest.json"
PREFIX = "tVMKoJJOYN-uxFRoGi9_"


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    doc = ET.parse(MASTER)
    page = doc.find(".//mxGraphModel")
    root = page.find("root")
    cells = {cell.get("id"): cell for cell in root.findall("mxCell")}
    stray = cells[PREFIX + "-4"]
    assert stray.get("edge") == "1" and not stray.get("value")
    root.remove(stray)
    root.remove(cells[PREFIX + "-2"])  # duplicate, attached title rule
    title = cells["a-rule"]
    title.attrib.pop("source")
    title.find(".//mxPoint[@as='sourcePoint']").set("x", "1")
    top = cells[PREFIX + "-5"]
    top.attrib.pop("target")
    for role, x in (("sourcePoint", 135), ("targetPoint", 357.11)):
        point = top.find(f".//mxPoint[@as='{role}']")
        point.set("x", str(x))
        point.set("y", "0")

    return_label = cells["return-label"]
    return_label.set("value", "Design-only return")
    return_label.set("style", return_label.get("style").replace("fontStyle=0;", "fontStyle=1;"))

    # The author's borders extend beyond the saved page. Translate the print copy
    # as a whole and allow 2 pt of clearance around its strokes; do not crop them.
    dx, dy = 15.75, 2.0
    w, h = 523.61, 254.0
    page.set("pageWidth", str(w))
    page.set("pageHeight", str(h))
    for cell in root.findall("mxCell"):
        geometry = cell.find("mxGeometry")
        if geometry is None:
            continue
        nodes = [geometry] if cell.get("vertex") == "1" else geometry.findall(".//mxPoint")
        for node in nodes:
            for axis, origin in (("x", dx), ("y", dy)):
                node.set(axis, f"{float(node.get(axis, 0)) + origin:.3f}")

    for frame in manifest["frames"]:
        cell = cells[Path(frame["file"]).stem]
        encoded = cell.get("style").split("data:image/png,")[1].split(";")[0]
        assert hashlib.sha256(base64.b64decode(encoded)).hexdigest() == frame["sha256"]
        rect = [float(cell.find("mxGeometry").get(k)) for k in ("x", "y", "width", "height")]
        frame["rect_pt"] = rect
        frame["ppi"] = round(min(72 * frame["pixels"][0] / rect[2], 72 * frame["pixels"][1] / rect[3]), 1)

    ET.indent(doc, space="  ")
    doc.write(PRINT, encoding="utf-8", xml_declaration=True)
    manifest.update(variant="drawio-author-print", page_pt=[w, h], objects=len(root) - 2,
                    files_sha256={path.name: sha(path) for path in (MASTER, PRINT)},
                    print_master=PRINT.name)
    manifest["fit"]["reference_px"] = manifest["frames"][0]["rect_pt"]
    manifest["steps"] = [
        {"title": cells[f"step-{i}-title"].get("value"), "value": cells[f"step-{i}-value"].get("value"),
         "detail": cells[f"step-{i}-detail"].get("value") if f"step-{i}-detail" in cells else ""}
        for i in range(1, 6)
    ]
    for arrow in manifest["arrows"]:
        geom = cells[arrow["id"]].find("mxGeometry")
        for role, key in (("sourcePoint", "from_pt"), ("targetPoint", "to_pt")):
            point = geom.find(f"mxPoint[@as='{role}']")
            arrow[key] = [float(point.get(axis)) for axis in ("x", "y")]
    manifest["notes"] = [
        "Author master is preserved byte for byte. The print copy omits a stray diagonal and restores the title rule and top border.",
        "Four equipment crops use two composite replay snapshots. Selected channels reflect retained samples; other channels are inherited from the base snapshots.",
        "The dashed return arc is conceptual. Later ADC writes had transport acknowledgment only.",
    ]
    MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"{PRINT.name}: {w} × {h} pt; author master {sha(MASTER)}")


if __name__ == "__main__":
    main()
