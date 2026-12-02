"""Keep source/Submission-Materials.md in step with the manuscript: copies the abstract (and its word count)
from Manuscript.tex into the portal text and makes sure the supplementary captions are present.

Run: python -I tools/sync_abstract.py
"""
import re
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parent.parent
tex = (ROOT / "source-files" / "Manuscript.tex").read_text(encoding="utf-8")
abstract = re.search(r"\\begin\{abstract\}\s*(.*?)\s*\\end\{abstract\}", tex, re.S).group(1).strip()
p = ROOT / "source" / "Submission-Materials.md"
s = p.read_text(encoding="utf-8")
title = re.search(r"\\title\[mode = title\]\{([^{}]+)\}", tex)[1]
keywords = re.search(r"\\begin\{keywords\}\s*(.*?)\s*\\end\{keywords\}", tex, re.S)[1]
keywords = "; ".join(term.strip() for term in keywords.split(r"\sep"))
s, matches = re.subn(r"(\*\*Title\*\*\n\n)[^\n]+", lambda m: m[1] + title, s)
assert matches == 1, "title block not found in Submission-Materials.md"
s, matches = re.subn(r"(\*\*Keywords\*\*\n\n)[^\n]+", lambda m: m[1] + keywords, s)
assert matches == 1, "keyword block not found in Submission-Materials.md"
abstract = abstract.replace("~", " ")
new_block = "**Abstract** (%d words)\n\n%s\n\n**Keywords**" % (len(abstract.split()), abstract)
s2, n = re.subn(r"\*\*Abstract\*\* \(\d+ words\)\n\n.*?\n\n\*\*Keywords\*\*", lambda m: new_block, s, flags=re.S)
assert n == 1, "abstract block not found in Submission-Materials.md"
s2_cap = "Supplementary Data S2. Records of the regulation run on the independently built line twin (Section 6.7): one row per 0.5-s sample with the state of the line and the values acquired by the platform, and one row per write as recorded by the platform and by the line; the README explains the columns."
if "Supplementary Data S2." not in s2:
    marker = "Supplementary Data S1. Recorded events of the live runtime walk-through (Section 6.4): one row per event with the request, outcome, readback, part-weight mean, approval and batch identifiers; the README explains the columns."
    assert marker in s2, "S1 caption not found"
    s2 = s2.replace(marker, marker + "\n\n" + s2_cap)
p.write_text(s2, encoding="utf-8", newline="\n")
print("abstract synced: %d words; S2 caption present: %s" % (len(abstract.split()), "Supplementary Data S2." in s2))
