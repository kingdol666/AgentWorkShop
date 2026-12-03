"""Set clean PDF metadata on the built manuscript PDF.

The CAS class writes garbled author names into the PDF Info dictionary; this sets the author,
clears the subject and keywords, and keeps the title. Text and pages are untouched.

Run: python -I fix_pdf_meta.py <pdf> <author string> <title>
"""
import sys
from pathlib import Path

import pymupdf

sys.stdout.reconfigure(encoding="utf-8")
pdf, author, title = Path(sys.argv[1]), sys.argv[2], sys.argv[3]
with pymupdf.open(pdf) as doc:
    meta = doc.metadata
    doc.set_metadata({"title": title, "author": author, "subject": "", "keywords": "",
                      "creator": meta.get("creator", ""), "producer": meta.get("producer", ""),
                      "creationDate": meta.get("creationDate", ""), "modDate": meta.get("modDate", "")})
    before = [p.get_text() for p in doc]
    doc.save(str(pdf) + ".tmp", garbage=3, deflate=True)
tmp = Path(str(pdf) + ".tmp")
with pymupdf.open(tmp) as doc:
    after = [p.get_text() for p in doc]
    same = after == before
    info = {k: v for k, v in doc.metadata.items() if v}
assert same, "text changed while setting metadata"
tmp.replace(pdf)
print("metadata set on", pdf.name, "->", info)
