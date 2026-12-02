"""Pack the LaTeX source set into one flat archive.

Run: python -I pack_sources.py <source dir with Manuscript.tex and figures> <output zip>
The archive holds the .tex file and eight PDF figure files at its top level, as
required by Editorial Manager.
"""
import sys
import zipfile
from pathlib import Path

source, target = map(Path, sys.argv[1:3])
members = ["Manuscript.tex", *(f"Figure_{i}.pdf" for i in range(1, 9))]
for name in members:
    if not (source / name).is_file():
        raise SystemExit("missing source file: %s" % name)
target.parent.mkdir(parents=True, exist_ok=True)
with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED) as archive:
    for name in members:
        archive.write(source / name, arcname=name)
with zipfile.ZipFile(target) as archive:
    names = archive.namelist()
assert names == members and all("/" not in n and "\\" not in n for n in names), names
print("archive %s: %d members, %d bytes" % (target.name, len(names), target.stat().st_size))
