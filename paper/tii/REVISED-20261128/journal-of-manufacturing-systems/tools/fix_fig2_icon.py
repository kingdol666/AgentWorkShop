"""Replace the raster neural-network icon in the Figure 2 draw.io source with vector shapes.

The icon cell embeds a 117 x 109 px PNG, which stays a bitmap (about 310 ppi at
print size) in the exported PDF. This script swaps that single cell for circles
and lines drawn with draw.io primitives, at the same position. Every other cell
is copied unchanged.

Run: python -I fix_fig2_icon.py <source .drawio> <output .drawio>
"""
import re
import sys
from pathlib import Path

source, target = Path(sys.argv[1]), Path(sys.argv[2])
text = source.read_text(encoding="utf8")

match = re.search(r'<mxCell id="c11" value="" style="shape=image;[^"]*" vertex="1" parent="1">\s*'
                  r'<mxGeometry x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" as="geometry" />'
                  r"\s*</mxCell>", text)
if not match:
    raise SystemExit("icon cell c11 not found in the expected form")
x, y, w, h = (float(g) for g in match.groups())
assert text.count('id="c11"') == 1 and len(re.findall(r"shape=image", text)) == 1

cx, cy = x + w / 2, y + h / 2
blue = "#1F5FBF"
radius, stroke = 8.5, 3.0
# Three layers of ring nodes (2-3-2) inside the former icon box.
layers = [
    [(cx - 0.33 * w, cy - 0.24 * h), (cx - 0.33 * w, cy + 0.24 * h)],
    [(cx, cy - 0.36 * h), (cx, cy), (cx, cy + 0.36 * h)],
    [(cx + 0.33 * w, cy - 0.24 * h), (cx + 0.33 * w, cy + 0.24 * h)],
]

cells = []
line_index = 0
for left, right in zip(layers, layers[1:]):
    for a in left:
        for b in right:
            cells.append(
                '<mxCell id="nn-l%d" value="" style="endArrow=none;html=1;strokeColor=%s;strokeWidth=%g;" edge="1" parent="1">'
                '<mxGeometry relative="1" as="geometry"><mxPoint x="%.3f" y="%.3f" as="sourcePoint" />'
                '<mxPoint x="%.3f" y="%.3f" as="targetPoint" /></mxGeometry></mxCell>'
                % (line_index, blue, stroke, a[0], a[1], b[0], b[1]))
            line_index += 1
node_index = 0
for layer in layers:
    for px, py in layer:
        cells.append(
            '<mxCell id="nn-n%d" value="" style="ellipse;whiteSpace=wrap;html=1;fillColor=#FFFFFF;strokeColor=%s;strokeWidth=%g;" '
            'vertex="1" parent="1"><mxGeometry x="%.3f" y="%.3f" width="%g" height="%g" as="geometry" /></mxCell>'
            % (node_index, blue, stroke, px - radius, py - radius, 2 * radius, 2 * radius))
        node_index += 1

new_text = text[:match.start()] + "".join(cells) + text[match.end():]
assert "shape=image" not in new_text and "data:image" not in new_text
target.write_text(new_text, encoding="utf8")
print("replaced icon cell at (%.1f, %.1f, %.1f x %.1f) with %d lines and %d nodes; wrote %s"
      % (x, y, w, h, line_index, node_index, target))
