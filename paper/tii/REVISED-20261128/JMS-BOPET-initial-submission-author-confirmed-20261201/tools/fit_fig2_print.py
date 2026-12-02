"""Place the new Figure 2 artwork in its preceding exact natural PDF box.

Usage: python -I fit_fig2_print.py native.pdf previous.pdf processed.pdf
"""
from pathlib import Path
import sys

import pymupdf

source, previous, output = map(Path, sys.argv[1:])
assert output not in (source, previous)
with pymupdf.open(source) as native, pymupdf.open(previous) as baseline, pymupdf.open() as target:
    assert len(native) == len(baseline) == 1
    old = baseline[0].rect
    page = target.new_page(width=old.width, height=old.height)
    page.show_pdf_page(page.rect, native, 0)
    target.set_metadata({"title": "Figure 2", "creator": "diagrams.net"})
    target.save(output, deflate=True, garbage=4)
