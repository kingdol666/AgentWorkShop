"""Self-test of the embedded-image format used by make_fig7.py (run after changing anything in Diagram.image).
Run: python -I tools/test_drawio_image.py
Writes figures/fig7_parts/_selftest.drawio and expects tools/export_figures.sh to export it.
"""
from __future__ import annotations

import sys
from pathlib import Path

from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
import make_fig7  # noqa: E402  (loads the spec; the spec must exist)

im = Image.new("RGB", (400, 200), "#E6F4F1")
dr = ImageDraw.Draw(im)
dr.rectangle((10, 10, 390, 190), outline="#0F766E", width=4)
dr.text((30, 90), "embedded image test", fill="#0F766E")
im.save(make_fig7.PARTS / "_selftest_src.png")
d = make_fig7.Diagram("selftest", 300, 160)
d.box(4, 4, 292, 152, "", stroke="#D1D5DB")
a = d.image(20, 20, 200, 100, (make_fig7.PARTS / "_selftest_src.png").read_bytes())
b = d.box(20, 130, 120, 20, "native box", fill="#E8EFFC", stroke="#1D4ED8", font=10)
d.arrow(a, b, "", color="#1D4ED8")
d.save(make_fig7.PARTS / "_selftest.drawio")
print("ok")
