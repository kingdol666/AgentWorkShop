#!/usr/bin/env bash
# Export draw.io masters to PDF (vector text + embedded screenshots), SVG and a 3x PNG preview.
# --crop exports the diagram bounds on one page instead of tiling them over the page grid.
# Figure_7 is drawn at its printed size (1 px = 1 pt) and is included at \textwidth: after the
# export, tools/fit_figure_pdf.py removes draw.io's margin and fit-to-page factor so the PDF
# page equals the canvas recorded in Figure_7.manifest.json.
# Usage: bash tools/export_figures.sh Figure_1 [Figure_7]
# Needs draw.io desktop (https://github.com/jgraph/drawio-desktop). Override the path with DRAWIO=...
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
FIG="$HERE/../figures"
DRAWIO="${DRAWIO:-/c/Users/87287/AppData/Local/Programs/draw.io/draw.io.exe}"
test -x "$DRAWIO" || { printf 'draw.io not found at %s (set DRAWIO=...)\n' "$DRAWIO"; exit 1; }
win() { cygpath -w "$1"; }
for name in "$@"; do
  if [ "$name" = "Figure_7" ]; then
    master=$(python -I -c 'import json,sys; print(json.load(open(sys.argv[1], encoding="utf-8")).get("print_master", "Figure_7.drawio"))' "$FIG/$name.manifest.json")
    for fmt in pdf svg; do
      "$DRAWIO" -x -f "$fmt" --crop -b 0 -s 1.383 -o "$(win "$FIG/$name.$fmt")" "$(win "$FIG/$master")"
    done
    python -I "$HERE/fit_figure_pdf.py" "$FIG/$name.pdf" "$FIG/$name.manifest.json"
    pdftoppm -singlefile -r 600 -png "$FIG/$name.pdf" "$FIG/$name"
    pdftoppm -singlefile -r 216 -png "$FIG/$name.pdf" "$FIG/$name-print"
  else
    for fmt in pdf svg; do
      "$DRAWIO" -x -f "$fmt" --crop -b 6 -o "$(win "$FIG/$name.$fmt")" "$(win "$FIG/$name.drawio")"
    done
    "$DRAWIO" -x -f png -s 3 -b 10 -o "$(win "$FIG/$name.png")" "$(win "$FIG/$name.drawio")"
  fi
  ls -la "$FIG/$name".{drawio,pdf,svg,png} | awk '{print $5, $9}'
done
