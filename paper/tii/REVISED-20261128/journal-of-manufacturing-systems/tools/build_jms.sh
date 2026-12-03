#!/usr/bin/env bash
# Build Manuscript.tex from a copy of its source and report layout facts.
# Usage: build_jms.sh <source-dir> <build-dir> [--bibtex]
# Every pdflatex run must succeed; a failed pass would leave the previous PDF
# in place, so the script stops at the first failing pass.
set -u
src="$1"; out="$2"
rm -rf "$out"; mkdir -p "$out"
fails=0
run() {
  ( cd "$src" && pdflatex -no-shell-escape -interaction=nonstopmode -file-line-error -halt-on-error \
      -output-directory="$out" Manuscript.tex > "$out/pass.stdout" 2>&1 )
  local rc=$?
  if [ $rc -ne 0 ]; then
    echo "PDFLATEX PASS FAILED (exit $rc); first error lines:"
    grep -n -A6 -E '^(\./|\./)?Manuscript\.tex:[0-9]+:|^! ' "$out/Manuscript.log" | head -30
    fails=$((fails + 1))
  fi
}
run
if [ "${3:-}" = "--bibtex" ]; then
  # BibTeX writes its log next to the .aux, so it runs inside the build directory.
  ( cd "$out" && BIBINPUTS="$src;" bibtex Manuscript > bibtex.stdout 2>&1 ); echo "bibtex exit=$?"
fi
run; run
if [ $fails -ne 0 ] || [ ! -f "$out/Manuscript.pdf" ]; then
  echo "BUILD FAILED (failed passes: $fails)"; exit 1
fi
pdfinfo "$out/Manuscript.pdf" | grep -E 'Pages|Page size|File size'
echo '--- overfull / errors / undefined ---'
grep -n -E 'Overfull|LaTeX Error|Emergency|Runaway|undefined|Citation .* undefined|Float too large|Rerun' "$out/Manuscript.log" | cut -c1-190 | head -40
echo "--- underfull badness 10000: $(grep -c 'Underfull \\hbox (badness 10000)' "$out/Manuscript.log") ---"
echo '--- float and section pages ---'
grep -o 'newlabel{\(fig\|tab\|sec\):[a-z-]*}{{[^}]*}{[0-9]*}' "$out/Manuscript.aux" | sed 's/newlabel//' | tr '\n' ' '
echo
echo '--- text bottom of each page column (pt) ---'
python -I - "$out/Manuscript.pdf" <<'PY'
import sys, pymupdf
d = pymupdf.open(sys.argv[1])
out = []
for i, pg in enumerate(d, 1):
    for side, (x0, x1) in (('L', (0, 306)), ('R', (306, 612))):
        ys = [b[3] for b in pg.get_text('blocks') if b[0] >= x0 and b[2] <= x1 + 2 and b[1] > 60]
        out.append(f'p{i}{side}:{max(ys):.0f}' if ys else f'p{i}{side}:-')
print(' '.join(out))
PY
