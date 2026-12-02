#!/usr/bin/env bash
# Rebuild the BOPET evidence package: draw.io figures, data tables, plots, and the full preview.
# The original journal-of-manufacturing-systems/ folder is never touched.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

DRAWIO="${DRAWIO:-/c/Users/87287/AppData/Local/Programs/draw.io/draw.io.exe}"
TWIN_RUN="${TWIN_RUN:-D:/codes/ABO/bopet-line-twin/drill/experiment/out}"

echo "== draw.io sources -> PDF/SVG"
python -I tools/make_drawio.py
for f in figB1_system figB2_timeline; do
  "$DRAWIO" -x -f pdf -o "figures/$f.pdf" "figures/$f.drawio" >/dev/null
  "$DRAWIO" -x -f svg -o "figures/$f.svg" "figures/$f.drawio" >/dev/null
done

echo "== data tables and reconciliation"
if [ -d "$TWIN_RUN" ]; then
  python -I tools/extract_data.py
  python -I tools/reconcile_run.py
else
  echo "   twin run not found at $TWIN_RUN; keeping the retained CSVs"
fi

echo "== matplotlib vector figures"
python -I tools/make_figures.py

echo "== copy figures into the preview folder"
cp figures/figB1_system.pdf manuscript/Figure_7.pdf
cp figures/figB2_timeline.pdf manuscript/Figure_8.pdf
cp figures/figB3_response.pdf manuscript/Figure_9.pdf
cp figures/figB4_quality.pdf manuscript/Figure_10.pdf

echo "== compile full preview (19 pages expected)"
cd manuscript
pdflatex -interaction=nonstopmode -halt-on-error Manuscript-with-bopet.tex > build-1.log 2>&1
pdflatex -interaction=nonstopmode -halt-on-error Manuscript-with-bopet.tex > build-2.log 2>&1
pdfinfo Manuscript-with-bopet.pdf | grep -E 'Pages|Page size'
echo "done: manuscript/Manuscript-with-bopet.pdf"
