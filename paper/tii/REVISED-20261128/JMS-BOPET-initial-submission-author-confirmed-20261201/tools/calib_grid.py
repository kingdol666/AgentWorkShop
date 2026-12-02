"""Helper for authoring figures/fig7_spec.json: write a crop of one screenshot with a labelled CSS-pixel grid,
so crop rectangles can be read off directly. Not part of the paper pipeline.

Run: python -I tools/calib_grid.py <shot.png> <x> <y> <w> <h> <step_px> <out.png>
"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
shot, x, y, w, h, step, out = sys.argv[1], *map(int, sys.argv[2:7]), sys.argv[7]
im = Image.open(ROOT / "figures" / "screenshots" / shot).convert("RGB")
crop = im.crop((x * 2, y * 2, (x + w) * 2, (y + h) * 2))
if crop.width > 2400:
    crop = crop.resize((2400, round(crop.height * 2400 / crop.width)), Image.LANCZOS)
sx = crop.width / w
dr = ImageDraw.Draw(crop)
for gx in range(0, w + 1, step):
    X = gx * sx
    major = (x + gx) % (step * 5) == 0
    dr.line([(X, 0), (X, crop.height)], fill=(255, 60, 60) if major else (255, 200, 0), width=2 if major else 1)
    if major:
        dr.text((X + 2, 2), str(x + gx), fill=(255, 255, 255))
for gy in range(0, h + 1, step):
    Y = gy * sx
    major = (y + gy) % (step * 5) == 0
    dr.line([(0, Y), (crop.width, Y)], fill=(255, 60, 60) if major else (255, 200, 0), width=2 if major else 1)
    if major:
        dr.text((2, Y + 2), str(y + gy), fill=(255, 255, 255))
crop.save(out)
print(out, crop.size)
