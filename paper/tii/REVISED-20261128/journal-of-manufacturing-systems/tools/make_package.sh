#!/usr/bin/env bash
# Rebuild everything that is uploaded, in a fixed order:
#   1. BibTeX pass to obtain the reference list, then the shortened .bbl
#   2. final single-file Manuscript.tex with the embedded reference list
#   3. two-pass and three-pass builds in empty directories (two passes must suffice)
#   4. compliance checks, then copy the results into the package
# Usage: make_package.sh <revised overleaf-source> <scratch dir> <package dir>
set -u
src="$1"; B="$2"; J="$3"
T="$B/tools"
echo "== 1. BibTeX pass"
rm -rf "$B/build-bib/src"; mkdir -p "$B/build-bib/src"
python -I "$T/build_jms.py" "$src" "$B/figs" "$B/build-bib/src" || exit 1
cp "$J/source/references.bib" "$B/build-bib/src/references.bib" || exit 1
bash "$T/build_jms.sh" "$B/build-bib/src" "$B/build-bib/out" --bibtex || exit 1
python -I "$T/prepare_bbl.py" "$B/build-bib/out/Manuscript.bbl" "$J/source/Manuscript.bbl" | head -1 || exit 1
echo "== 2. Final source"
rm -rf "$B/final"; mkdir -p "$B/final"
python -I "$T/build_jms.py" "$src" "$B/figs" "$B/final" "$J/source/Manuscript.bbl" | head -1 || exit 1
echo "== 3. Clean builds"
for d in clean clean3; do rm -rf "$B/$d"; mkdir -p "$B/$d/src" "$B/$d/out"; cp "$B/final/"* "$B/$d/src/"; done
( cd "$B/clean/src" && for n in 1 2; do pdflatex -no-shell-escape -interaction=nonstopmode -file-line-error -halt-on-error -output-directory="$B/clean/out" Manuscript.tex > /dev/null 2>&1 || { echo "two-pass build failed in pass $n"; exit 1; }; done ) || exit 1
( cd "$B/clean3/src" && for n in 1 2 3; do pdflatex -no-shell-escape -interaction=nonstopmode -file-line-error -halt-on-error -output-directory="$B/clean3/out" Manuscript.tex > /dev/null 2>&1 || { echo "three-pass build failed in pass $n"; exit 1; }; done ) || exit 1
cp "$B/clean/out/Manuscript.pdf" "$B/clean/src/Manuscript.pdf"; cp "$B/clean/out/Manuscript.log" "$B/clean/src/Manuscript.log"
TITLE='From Online Data Acquisition to Governed Setpoint Operations in Manufacturing Systems: A Configuration-Driven Runtime for Industrial Agents and Its Conformance Evaluation'
AUTHORS='Haozheng Zhang; Bo Fu; Liangbin Li; Jungen Chen'
python -I "$T/fix_pdf_meta.py" "$B/clean/src/Manuscript.pdf" "$AUTHORS" "$TITLE" || exit 1
python -I "$T/fix_pdf_meta.py" "$B/clean/out/Manuscript.pdf" "$AUTHORS" "$TITLE" || exit 1
echo "== 4. Copy into the package"
cp "$B/clean/out/Manuscript.pdf" "$J/upload/Manuscript-for-review.pdf" || exit 1
rm -f "$J/source-files/"*; cp "$B/final/"* "$J/source-files/" || exit 1
python -I "$T/pack_sources.py" "$B/final" "$J/upload/JMS-LaTeX-source-files.zip" "$T" "$J/tools" || exit 1
echo "== 5. Checks (the archive in the package must equal the clean build)"
python -I "$T/fix_pdf_meta.py" "$J/upload/Manuscript-for-review.pdf" "$AUTHORS" "$TITLE" || exit 1
python -I "$T/verify_jms.py" "$B/clean/src" "$J" "$B/clean3/out/Manuscript.pdf" | grep -v "^PASS" || test ${PIPESTATUS[0]} -eq 0
echo "done"
