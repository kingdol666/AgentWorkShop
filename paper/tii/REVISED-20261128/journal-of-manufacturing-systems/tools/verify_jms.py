"""Check the Journal of Manufacturing Systems submission against its Guide for Authors (read 2026-11-28).

Run: python -I verify_jms.py <build dir with Manuscript.tex, figures, Manuscript.pdf, Manuscript.log> <package dir> [PDF of a three-pass build]
The package dir holds upload/ (docx files, data), source/ (markdown sources, references.bib) and tools/.
Every check prints PASS or FAIL; the script ends with the number of failed checks.
"""
import re
import subprocess
import sys
import zipfile
from pathlib import Path

import pymupdf

sys.stdout.reconfigure(encoding="utf-8")
build, package = Path(sys.argv[1]), Path(sys.argv[2])
tex = (build / "Manuscript.tex").read_text(encoding="utf-8")
log = (build / "Manuscript.log").read_text(encoding="utf8", errors="replace")
problems = []


def check(cond, msg):
    print(("PASS  " if cond else "FAIL  ") + msg)
    if not cond:
        problems.append(msg)


def pdf_text(path):
    with pymupdf.open(path) as doc:
        return " ".join(" ".join(p.get_text().split()) for p in doc)


bib_at = tex.index("\\begin{thebibliography}")
body = tex[tex.index("\\section{Introduction}"):tex.index("\\printcredits")]  # numbered sections only

# ------------------------------------------------------------------ source files
check(tex.isascii() and "\r" not in tex, "Manuscript.tex is pure ASCII with LF line endings")
check(not re.search(r"\\input\{|\\include\{|\\bibliography\{|resources/|\\graphicspath", tex),
      "single-file source: no \\input, no sub-folder paths, no external bibliography")
check(tex.count("\\bibitem{") == 44, f"reference list embedded in the .tex ({tex.count(chr(92) + 'bibitem{')} bibitems)")
check("\\documentclass[a4paper,fleqn]{cas-dc}" in tex, "Elsevier CAS template, double-column class (the template the journal's guide links to)")
check("\\usepackage[numbers,square,sort&compress]{natbib}" in tex, "numbered citations in square brackets, as the journal's reference examples")
check("\\usepackage{lineno}" in tex and "\\linenumbers" in tex, "line numbers enabled for review")
names = sorted(p.name for p in build.iterdir() if p.is_file() and (p.suffix == ".tex" or p.name.startswith("Figure_")))
check(all(n.count(".") == 1 for n in names), f"one period per source and figure file name ({len(names)} files)")
check(len({n.split(".")[0] for n in names}) == len(names), "no two source or figure files share a base name (Editorial Manager cannot process such pairs)")

# ------------------------------------------------------------------ compiled PDF
pdf = build / "Manuscript.pdf"
text = pdf_text(pdf)
with pymupdf.open(pdf) as doc:
    pages = len(doc)
    width = round(doc[0].rect.width)
    meta = doc.metadata
print(f"pages: {pages}; page width: {width} pt; author metadata: {meta.get('author')!r}")
check(width == 595, "A4 pages (the CAS class trims the page to the text block)")
check(meta.get("author") == "Haozheng Zhang; Bo Fu; Liangbin Li; Jungen Chen" and "Manufacturing Systems" in (meta.get("title") or ""),
      "PDF metadata names the authors and the title (the class writes garbled author metadata)")
# The CAS class itself emits one overfull box while building the title block; it carries no visible content
# and also appears with a one-author test document. Any other overfull box is a real defect.
overfull = [l for l in log.splitlines() if l.startswith("Overfull")]
check(all("123.62721pt too wide) detected at line" in l for l in overfull), f"no overfull box other than the class-internal one at the title ({len(overfull)} in the log)")
check(not re.search(r"LaTeX Error|Emergency stop|Runaway|undefined|No positions|Float too large", log),
      "LaTeX log: no errors, unresolved references, or floats without a valid position")
check("??" not in text and "[?" not in text, "no unresolved cross-reference or citation markers in the PDF")
font_rows = subprocess.run(["pdffonts", str(pdf)], check=True, text=True, capture_output=True).stdout.splitlines()[2:]
check(bool(font_rows) and all(re.search(r"\byes\s+(?:no|yes)\s+(?:no|yes)\s+\d+\s+\d+\s*$", r) for r in font_rows),
      f"all {len(font_rows)} fonts in the manuscript PDF are embedded")

# ------------------------------------------------------------------ figures
textwidth_pt = 515.52
for i in range(1, 7):
    fig = build / f"Figure_{i}.pdf"
    rows = subprocess.run(["pdffonts", str(fig)], text=True, capture_output=True).stdout.splitlines()[2:]
    info = subprocess.run(["pdfinfo", str(fig)], text=True, capture_output=True).stdout
    images = subprocess.run(["pdfimages", "-list", str(fig)], text=True, capture_output=True).stdout.splitlines()[2:]
    page_width = float(re.search(r"Page size:\s+([\d.]+) x", info).group(1))
    included = textwidth_pt if i in (2, 3) else 252.0  # full width or one column in the manuscript
    effective = [float(cols[12]) * page_width / included for cols in (im.split() for im in images)] if images else []
    check(all(re.search(r"\byes\s+(?:no|yes)\s+(?:no|yes)", r) for r in rows) and not re.search(r"^Author:\s+\S", info, re.M),
          f"Figure_{i}.pdf: fonts embedded ({len(rows)}), no author metadata")
    check(not images or min(effective) >= 1000,
          f"Figure_{i}.pdf: {'vector only' if not images else f'{len(images)} icon bitmaps at >= {min(effective):.0f} ppi at print size'}")

# ------------------------------------------------------------------ front matter
abstract = re.search(r"\\begin\{abstract\}\s*(.*?)\s*\\end\{abstract\}", tex, re.S).group(1)
check(len(abstract.split()) <= 250 and "\n" not in abstract.strip(), f"abstract is one paragraph of {len(abstract.split())} words (limit 250)")
check(not re.search(r"\\cite|\[\d", abstract), "abstract cites no references")
title = re.search(r"\\title\[mode = title\]\{(.*?)\}\n", tex, re.S).group(1)
check(not re.search(r"\b[A-Z]{2,}\b", title) and "Manufacturing Systems" in title,
      "title contains no abbreviations and names the manufacturing-systems problem")
kw = re.search(r"\\begin\{keywords\}\s*(.*?)\\end\{keywords\}", tex, re.S).group(1).split(r"\sep")
check(1 <= len(kw) <= 6 and not any(re.search(r"\b(and|of)\b", k, re.I) for k in kw), f"{len(kw)} keywords, none joined by 'and' or 'of'")
for needed in ["Haozheng Zhang", "Bo Fu", "Liangbin Li", "Jungen Chen", "Institute of Advanced Technology",
               "University of Science and Technology of China", "230031", "230029", "lbli@ustc.edu.cn",
               "cjg18@mail.ustc.edu.cn", "Corresponding authors", "A R T I C L E I N F O", "A B S T R A C T", "Keywords:"]:
    check(needed in text, f"author and front-matter information present for single-anonymized review: {needed}")
credit_text = text[text.index("CRediT authorship contribution statement"):text.index("Declaration of competing interest")]
for name in ["Haozheng Zhang", "Bo Fu", "Liangbin Li", "Jungen Chen"]:
    check(name in credit_text, f"CRediT statement printed by the class, with an entry for: {name}")
check(text.count("Large language model (LLM)") == 1 and body.count("large language models (LLMs)") == 1
      and "(LLM)" not in body.replace("large language models (LLMs)", ""),
      "the abbreviation LLM is defined in the abstract and once more in the body, at first use")

# ------------------------------------------------------------------ structure
check(not re.search(r"Fig\.~\\ref\{[^}]+\}\([a-e]\)", body), "no panel letters after a figure reference (single-graph figures)")
check(not re.search(r"\\begin\{(?:figure|table)\*?\}\[(?!pos=)", body), "every float carries a pos= option (the CAS class defers floats otherwise)")
for env, count in (("figure", 6), ("table", 10)):
    blocks = re.findall(r"\\begin\{%s\*?\}(?:\[[^\]]*\])?(.*?)\\end\{%s\*?\}" % (env, env), body, re.S)
    labels = [re.search(r"\\label\{([^}]+)\}", b).group(1) for b in blocks]
    cited = []
    for piece in re.sub(r"\\begin\{%s\*?\}.*?\\end\{%s\*?\}" % (env, env), "", body, flags=re.S).split("\\ref{")[1:]:
        name = piece.split("}")[0]
        if name in labels and name not in cited:
            cited.append(name)
    check(len(blocks) == count and cited == labels, f"{count} {env}s, each cited in the text and numbered in order of citation ({cited})")
    check(all("\\caption{" in b for b in blocks), f"every {env} has a caption")
specs = re.findall(r"\\begin\{tabularx?\}(?:\[[^\]]*\])?(?:\{[^}]*\})?\{([^}]*)\}", body)
check(len(specs) >= 10 and all("|" not in spec for spec in specs), f"no vertical rules in any of the {len(specs)} tabular column specifications")
check(not re.search(r"\\hline|rowcolor|cellcolor|columncolor|\\arrayrulecolor", body), "no \\hline and no shaded table cells")
check(not re.search(r"\\frac|\\dfrac|\\tfrac|\\sout|\\underline|\\uline", tex), "no stacked fractions, strikethrough, or underlined text")
order = ["\\printcredits", "\\section*{Declaration of competing interest}", "\\section*{Funding}", "\\section*{Data availability}",
         "\\section*{Declaration of generative AI and AI-assisted technologies in the manuscript preparation process}"]
positions = [tex.index(item) for item in order]
check(positions == sorted(positions) and bib_at > positions[-1], "declarations precede the reference list; generative-AI declaration is a section before the references")
check(tex.count("%\\section*{Acknowledgements}") == 1, "acknowledgements: separate-section template kept as a comment directly before the reference list")
check("Acknowledg" not in tex[:tex.index("\\begin{abstract}")], "no acknowledgements in the title block")
# Elsevier's policy: the caption of each AI-assisted image names tool, version, and use.
for label in ["fig:arch", "fig:hitl", "fig:optimization-trajectory", "fig:guard-approval-results"]:
    cap = body[body.rindex("\\caption{", 0, body.index("\\label{" + label + "}")): body.index("\\label{" + label + "}")]
    check("Codex" in cap or "ZCode" in cap or "GPT-6" in cap or "GLM-5.4" in cap, f"caption names the AI tools and versions: {label}")
    check("refined and verified by the authors" in cap, f"caption states that the authors verified the figure: {label}")
fig1cap = body[body.rindex("\\caption{", 0, body.index("\\label{fig:control-path}")): body.index("\\label{fig:control-path}")]
check("text-to-image tool" in fig1cap and "refined and verified by the authors" in fig1cap, "Figure 1 caption discloses the text-to-image origin and the authors' verification")
check("Supplementary Data~S1" in body and "nine events" in body and "Table~\\ref{tab:provenance}" in body,
      "supplementary file, the nine walk-through events, and the provenance table are cited in the text")

# ------------------------------------------------------------------ references
ref_start = text.index("[1] J. Lee")
refs = re.findall(r"\[(\d+)\] (?=[A-Z{])", text[ref_start:])
check(refs == [str(i) for i in range(1, 45)], f"44 references, numbered in order in the PDF ({len(refs)} found)")
bib = tex[bib_at:]
check(bib.count("et~al.") == 7, f"seven entries with more than six authors end in et al. ({bib.count('et~al.')})")
check(not re.search(r"Journal of|Transactions on|Proceedings of the IEEE|Letters$|Systems, Man", bib, re.M),
      "journal names given as LTWA abbreviations")
flat_bib = " ".join(bib.split())
check(bib.count("arXiv preprint") == 7 and flat_bib.count("[cited November 28, 2026]") == 5,
      "preprints marked as arXiv preprints with DOI; web references carry the access date")
left = [(a, b) for a, b in re.findall(r"(?:\(\d{4}\)|pp\.)\s+(\d+)--(\d+)", bib)
        if len(a) == len(b) and int(b) > int(a) and a[0] == b[0] and b != a[0] + b[1:] and not (len(b) >= 3 and b[1:] == a[1:])]
check(not left, f"last page numbers written in shortened form (unshortened: {left})")
for key in ["sha2001simplicity", "bainbridge1983", "parasuraman2010", "iec62443", "iec61850", "mahnke2009opc",
            "hou2025mcp", "shi2025progent", "xiang2024guardagent"]:
    check("\\bibitem{" + key + "}" in bib and "\\cite{" in body and key in body, f"reference added for the review is cited and listed: {key}")

# ------------------------------------------------------------------ language and placeholders
brit = [w for w in ["behaviour", "colour", "modelling", "labelled", "centre", "optimisation", "analyse", "licence",
                    "favour", "towards", "whilst", "programme", "generalised", "characterise", "normalisation",
                    "summarise", "organisation", "recognise", "minimise", "maximise", "utilise", "prioritise"]
        if re.search(rf"\b{w}", tex[:bib_at], re.I)]
check(not brit, f"consistent American spelling (British variants found: {brit})")
check("no new control law" not in body and "contribution is system integration" not in body, "self-negating contribution statements are absent")
check("These studies verify what an agent proposes" not in body and "commonly assume" not in body, "earlier unfair summaries of related work are gone")
check("five industrial protocols" not in tex and "human-in-the-loop" not in " ".join(kw).lower(), "HTTP is not called an industrial protocol; keyword overstating the human role removed")
placeholders = text.count("To be completed by the authors")
print(f"INFO  placeholder that only the authors can fill, visible in the PDF: {placeholders} (funding statement)")
check(placeholders == 1 and "[TOOL NAME AND VERSION]" not in text, "exactly one visible author placeholder (funding); acknowledgements template stays commented")
declaration = tex[tex.index("Declaration of generative AI and AI-assisted technologies"):bib_at]
check("GPT-image2.6" in fig1cap and "GPT-image2.6" in declaration,
      "name and version of the text-to-image tool given in the Figure 1 caption and in the declaration")
check("Codex (GPT-6)" in declaration and "ZCode" not in tex and "GLM-5.4" not in tex,
      "AI disclosure names Codex (GPT-6) for language polishing and typesetting, as the authors specified")
check("take full responsibility for the content of the published article" in declaration, "AI declaration follows the wording Elsevier's policy prescribes")

# ------------------------------------------------------------------ package files
upload = package / "upload"
for name in ["Title-Page.docx", "Highlights.docx", "Declaration-of-Interest.docx", "Cover-Letter.docx",
             "Data_S1_walkthrough_records.csv", "Data_S1_README.txt", "Graphical-Abstract.pdf"]:
    check((upload / name).exists(), f"upload file present: {name}")
hl = [l[2:].strip() for l in (package / "source" / "Highlights.md").read_text(encoding="utf-8").splitlines() if l.startswith("- ")]
check(3 <= len(hl) <= 5 and all(len(h) <= 85 for h in hl), f"{len(hl)} highlights, longest {max(map(len, hl))} characters (3-5 allowed, max 85)")
check(any("highlight" in p.name.lower() for p in upload.iterdir()), "a file with 'highlights' in its name is uploaded")
ga = upload / "Graphical-Abstract.pdf"
if ga.exists():
    with pymupdf.open(ga) as doc:
        w, h = doc[0].rect.width, doc[0].rect.height
    check(abs(h / w - 0.4) < 0.03, f"graphical abstract proportion 531:1328 (h/w = {h / w:.3f})")
zips = list(upload.glob("*.zip"))
with zipfile.ZipFile(zips[0]) as archive:
    members = archive.namelist()
check(all("/" not in m for m in members) and "Manuscript.tex" in members and len([m for m in members if m.startswith("Figure_")]) == 6,
      f"LaTeX source archive is flat with the .tex and six figures ({len(members)} members)")
with zipfile.ZipFile(zips[0]) as archive:
    check(archive.read("Manuscript.tex").decode("utf-8") == tex, "the archive holds the same Manuscript.tex as source-files/")
title_md = (package / "source" / "Title-Page.md").read_text(encoding="utf-8")
check(re.search(r"\\title\[mode = title\]\{(.*?)\}\n", tex, re.S).group(1).strip() in title_md, "title page carries the manuscript title")
words_body = len(re.findall(r"[A-Za-z][A-Za-z'-]*", text[:text.index("CRediT authorship contribution statement")]))
words_refs = len(re.findall(r"[A-Za-z][A-Za-z'-]*", text[text.index("[1] J. Lee"):]))
print(f"INFO  words in the PDF: about {words_body} in title, abstract, and body; about {words_refs} in the reference list")
if len(sys.argv) > 3:
    # A third pdflatex pass must not change anything: two passes are enough for the system build.
    with pymupdf.open(pdf) as a, pymupdf.open(sys.argv[3]) as b:
        same = len(a) == len(b) and all(x.get_text() == y.get_text() and x.get_pixmap(dpi=144).samples == y.get_pixmap(dpi=144).samples
                                        for x, y in zip(a, b))
    check(same, "two-pass and three-pass builds are identical in text and pixels")
print("\nRESULT:", "ALL CHECKS PASSED" if not problems else f"{len(problems)} FAILED")
sys.exit(1 if problems else 0)
