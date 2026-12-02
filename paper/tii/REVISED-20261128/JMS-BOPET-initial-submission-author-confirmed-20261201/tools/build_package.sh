#!/usr/bin/env bash
# Build everything that is uploaded for the revised manuscript, in a fixed order:
#   1. pdflatex passes in an empty build directory (three passes; the third must change nothing)
#   2. clean PDF metadata on the manuscript
#   3. flat LaTeX source archive (Manuscript.tex + eight figures)
#   4. compliance checks (tools/verify_jms.py) against the clean build
# Usage: bash tools/build_package.sh [scratch dir]
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
P="$(cd "$HERE/.." && pwd)"
B="${1:-D:/tmp/jms-bopet-build/package}"
rm -rf "$B"; mkdir -p "$B/src" "$B/out" "$B/out3"
cp "$P/source-files/"* "$B/src/"
( cd "$B/src" && for n in 1 2; do pdflatex -no-shell-escape -interaction=nonstopmode -file-line-error -halt-on-error -output-directory="$B/out" Manuscript.tex > /dev/null 2>&1 || { echo "two-pass build failed in pass $n"; exit 1; }; done ) || exit 1
( cd "$B/src" && pdflatex -no-shell-escape -interaction=nonstopmode -file-line-error -halt-on-error -output-directory="$B/out3" Manuscript.tex > /dev/null 2>&1 && pdflatex -no-shell-escape -interaction=nonstopmode -file-line-error -halt-on-error -output-directory="$B/out3" Manuscript.tex > /dev/null 2>&1 && pdflatex -no-shell-escape -interaction=nonstopmode -file-line-error -halt-on-error -output-directory="$B/out3" Manuscript.tex > /dev/null 2>&1 ) || { echo "three-pass build failed"; exit 1; }
cp "$B/out/Manuscript.pdf" "$B/src/Manuscript.pdf"; cp "$B/out/Manuscript.log" "$B/src/Manuscript.log"
TITLE='From Online Data Acquisition to Governed Setpoint Operations in Manufacturing Systems: A Configuration-Driven Runtime for Industrial Agents and Its Conformance Evaluation'
AUTHORS='Haozheng Zhang; Bo Fu; Liangbin Li; Jungen Chen'
python -I "$HERE/fix_pdf_meta.py" "$B/src/Manuscript.pdf" "$AUTHORS" "$TITLE" || exit 1
python -I "$HERE/fix_pdf_meta.py" "$B/out3/Manuscript.pdf" "$AUTHORS" "$TITLE" || exit 1
pdfinfo "$B/src/Manuscript.pdf" | grep -E 'Pages|Page size|File size'
echo '--- overfull / errors / undefined (two-pass build) ---'
grep -n -E 'Overfull|LaTeX Error|Emergency|Runaway|undefined|Float too large' "$B/src/Manuscript.log" | cut -c1-190 | head -20
echo "== 3. Archive =="
python -I "$HERE/pack_sources.py" "$B/src" "$P/upload/JMS-LaTeX-source-files.zip" || exit 1
echo "== 4. Copy into the package =="
cp "$B/src/Manuscript.pdf" "$P/upload/Manuscript-for-review.pdf" || exit 1
echo "== 5. Checks =="
python -I "$HERE/verify_jms.py" "$B/src" "$P" "$B/out3/Manuscript.pdf" > "$B/verify.log" 2>&1; rc=$?
grep -v "^PASS" "$B/verify.log"; echo "verify exit=$rc ($(grep -c '^PASS' "$B/verify.log") passed, $(grep -c '^FAIL' "$B/verify.log") failed); log: $B/verify.log"
