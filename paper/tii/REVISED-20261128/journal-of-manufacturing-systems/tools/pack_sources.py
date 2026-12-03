"""Pack the LaTeX source set into one flat archive and copy the build scripts next to it.

Run: python -I pack_sources.py <source dir with Manuscript.tex and figures> <output zip> <tools source dir> <tools target dir>
The archive holds the .tex file and the six figure files at its top level, which is
what Editorial Manager requires (no sub-folders).
"""
import shutil
import sys
import zipfile
from pathlib import Path

source, target, tools_from, tools_to = map(Path, sys.argv[1:5])
members = ["Manuscript.tex"] + ["Figure_%d.pdf" % i for i in range(1, 7)]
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

scripts = ["make_package.sh", "build_jms.py", "build_jms.sh", "prepare_bbl.py", "verify_jms.py", "make_fig5_jms.py",
           "make_fig6_jms.py", "fix_fig2_icon.py", "make_graphical_abstract.py", "fix_pdf_meta.py", "pack_sources.py"]
tools_to.mkdir(parents=True, exist_ok=True)
for name in scripts:
    shutil.copyfile(tools_from / name, tools_to / name)
print("copied %d scripts to %s" % (len(scripts), tools_to))
