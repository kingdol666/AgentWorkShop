"""Prepare the reference list of the Journal of Manufacturing Systems manuscript.

Reads the .bbl produced by BibTeX with elsarticle-num and applies the one rule
of the journal's Guide for Authors that the style does not implement itself:
the last page number is written in shortened form (286-97). Page ranges are the
number pairs that follow a year in parentheses or "pp."; issue numbers such as
(11--12) are left alone. Entries with more than six authors already carry
"et al." because the .bib lists six names and "others"; their count is asserted.

Run: python -I prepare_bbl.py <bbl from BibTeX> <output bbl>
"""
import re
import sys
from pathlib import Path

src, dst = map(Path, sys.argv[1:3])
text = src.read_text(encoding="utf-8")


def shorten(first, last):
    if len(first) != len(last) or int(last) <= int(first):
        return first + "--" + last
    keep_from = 0
    while keep_from < len(first) - 1 and first[keep_from] == last[keep_from]:
        keep_from += 1
    # Keep at least two digits of a three-digit page; the guide's own example is 51-9.
    if len(last) - keep_from == 1 and len(last) >= 3:
        keep_from -= 1
    return first + "--" + last[keep_from:]


def repl(match):
    return match.group(1) + shorten(match.group(2), match.group(3))


items = re.findall(r"\\bibitem\{([^}]+)\}(.*?)(?=\\bibitem|\\end\{thebibliography\})", text, re.S)
keys = [key for key, _ in items]
assert len(keys) == len(set(keys)) == 44, f"expected 44 references, found {len(keys)}"
assert re.search(r"\\begin\{thebibliography\}\{\d+\}", text), "no embedded bibliography environment found"
assert text.count("et~al.") == 7, f"expected seven entries printed with et al., found {text.count('et~al.')}"

RANGE = r"((?:\(\d{4}\)|pp\.)\s+)(\d+)--(\d+)"  # pages follow a year in parentheses or "pp."

changed = []
for key, block in items:
    for lead, a, b in re.findall(RANGE, block):
        new = shorten(a, b)
        if new != a + "--" + b:
            changed.append((key, a, b, new))

out, count = re.subn(RANGE, repl, text)
dst.write_text(out, encoding="utf-8")
print(f"{len(items)} references; {count} page ranges checked, {len(changed)} shortened; "
      f"{out.count('et~al.')} entries printed with et al.")
for key, a, b, new in changed:
    print(f"  {key}: {a}--{b} -> {new}")
