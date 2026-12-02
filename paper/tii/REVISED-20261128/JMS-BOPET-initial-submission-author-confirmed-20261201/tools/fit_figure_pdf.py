"""Fit an exported figure PDF to its designed print size (1 draw.io px = 1 pt).

draw.io's PDF export adds a few points of margin and a sub-percent fit-to-page factor, so the
exported page is slightly larger than the draw.io canvas and its content is scaled by about
0.989 instead of 1. This tool wraps the page content in a correction matrix that moves the
canvas origin to the page corner and scales the content to the designed size, then sets the
media box to that size. Vector text, embedded fonts and bitmap pixels are untouched.

Usage: python -I tools/fit_figure_pdf.py <figure.pdf> <manifest.json>
The manifest supplies page_pt (the canvas) and fit.reference_px: the canvas rectangle of the
first embedded picture, whose placement in the export gives the scale and the offset.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pymupdf


def fit(pdf_path: Path, manifest_path: Path) -> tuple[float, float, float]:
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    width, height = manifest["page_pt"]
    rx, ry, rw, rh = manifest["fit"]["reference_px"]
    with pymupdf.open(pdf_path) as doc:
        if len(doc) != 1:
            raise SystemExit(f"{pdf_path}: expected one page, found {len(doc)}")
        page = doc[0]
        placed = page.get_image_info()[0]["bbox"]
        scale = (placed[2] - placed[0]) / rw
        if abs((placed[3] - placed[1]) / rh - scale) > 1e-3:
            raise SystemExit(f"{pdf_path}: the reference picture is not placed proportionally: {placed}")
        offset_x, offset_y = placed[0] - scale * rx, placed[1] - scale * ry
        top = page.rect.height
        page.clean_contents()
        stream = page.get_contents()[0]
        # canvas (u, v) -> page: x = (X - offset_x) / scale, y = height - (top - offset_y - scale * v) / scale
        matrix = f"q {1 / scale:.6f} 0 0 {1 / scale:.6f} {-offset_x / scale:.4f} {height - (top - offset_y) / scale:.4f} cm\n"
        doc.update_stream(stream, matrix.encode("ascii") + doc.xref_stream(stream) + b"\nQ")
        page.set_mediabox(pymupdf.Rect(0, 0, width, height))
        doc.save(pdf_path.with_suffix(".fitted.pdf"), garbage=3, deflate=True)
    pdf_path.with_suffix(".fitted.pdf").replace(pdf_path)
    return scale, offset_x, offset_y


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    pdf_path, manifest_path = Path(sys.argv[1]), Path(sys.argv[2])
    scale, offset_x, offset_y = fit(pdf_path, manifest_path)
    with pymupdf.open(pdf_path) as doc:
        page = doc[0]
        first = page.get_image_info()[0]["bbox"]
        print(f"fitted {pdf_path.name}: page {page.rect.width:.2f} x {page.rect.height:.2f} pt, "
              f"export scale {scale:.4f} corrected; first picture at "
              f"[{first[0]:.2f}, {first[1]:.2f}, {first[2]:.2f}, {first[3]:.2f}]")


if __name__ == "__main__":
    main()
