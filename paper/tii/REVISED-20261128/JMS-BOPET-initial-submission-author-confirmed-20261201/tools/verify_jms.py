"""Run local source, layout, and package checks for the revised JMS manuscript.

Run: python -I verify_jms.py <build dir with Manuscript.tex, figures, Manuscript.pdf, Manuscript.log> <package dir> [PDF of a four-pass build]
The package dir holds upload/ (docx files, data), source/ (markdown sources, references.bib) and tools/.
PASS/FAIL applies to automated checks only; REVIEW marks items for human confirmation,
not a determination of author verification, policy compliance, or editorial approval.
"""
import hashlib
import json
import re
import subprocess
import sys
import zipfile
from pathlib import Path

import pymupdf
from PIL import Image


CAS_PAGE_PT = tuple(mm * 72 / 25.4 for mm in (210, 280))
TITLE_OVERFULL = re.compile(r"Overfull \\hbox \(123\.62721pt too wide\) detected at line (\d+)")
FLOAT = re.compile(r"\\begin\{(?P<kind>(?:figure|table)\*?)\}\s*(?:\[(?P<options>[^\]]*)\])?"
                   r"(?P<content>.*?)\\end\{(?P=kind)\}", re.S)
FUNDING_PLACEHOLDER = "[To be completed by the authors before submission.]"


def uncomment(source):
    # Mask comments, rather than deleting lines, so log line numbers still address the TeX.
    return re.sub(r"(?<!\\)((?:\\\\)*)%[^\n]*", r"\1", source)


def option_names(options):
    return {option.strip() for option in (options or "").split(",") if option.strip()}


def switched_lineno(source):
    preamble, _, document = source.partition(r"\begin{document}")
    packages = re.findall(r"\\usepackage\s*(?:\[([^\]]*)\]\s*)?\{([^{}]*)\}", preamble)
    _, title, body = document.partition(r"\maketitle")
    return (any("lineno" in option_names(names) and "switch" in option_names(options)
                for options, names in packages)
            and bool(title and re.search(r"\\linenumbers\b", body))
            and not re.search(r"\\nolinenumbers\b", body))


def unexpected_overfull(log, source):
    title_lines = {i for i, line in enumerate(source.splitlines(), 1)
                   if re.search(r"\\maketitle\b", line)}
    unexpected = []
    allowed = False
    for line in log.splitlines():
        line = line.strip()
        if not line.startswith("Overfull "):
            continue
        match = TITLE_OVERFULL.fullmatch(line)
        if not allowed and match and int(match[1]) in title_lines:
            allowed = True
        else:
            unexpected.append(line)
    return unexpected


def read_group(source, start, opening):
    """Read a TeX argument without mistaking a nested or escaped brace for its end."""
    start = re.compile(r"\s*").match(source, start).end()
    if source[start:start + 1] != opening:
        raise ValueError(f"expected {opening}")
    closing = {"{": "}", "[": "]"}
    ends = [closing[opening]]
    i = start + 1
    while i < len(source):
        ch = source[i]
        if ch == "\\":
            i += 2
            continue
        if ch == ends[-1]:
            ends.pop()
            if not ends:
                return source[start + 1:i], i + 1
        elif ch == "{" or (ch == "[" and ends[-1] == "]"):
            ends.append(closing[ch])
        i += 1
    raise ValueError(f"unclosed {opening} argument")


def float_caption(content):
    captions = list(re.finditer(r"(?<!\\)\\caption(?![\w*])", content))
    if len(captions) != 1:
        return ""
    start = captions[0].end()
    try:
        if content[start:].lstrip().startswith("["):
            _, start = read_group(content, start, "[")
        caption, _ = read_group(content, start, "{")
    except ValueError:
        return ""
    return " ".join(caption.replace("~", " ").split())


def missing_cues(text, cues):
    """Report wording anchors, not claims that their meaning or accuracy is verified."""
    return [name for name, pattern in cues.items() if not re.search(pattern, text, re.I)]


def figure8_frame_text(path, manifest):
    """Inspect actual PDF text boxes, not the caption or the manifest's list of text items."""
    with pymupdf.open(path) as doc:
        if len(doc) != 1:
            raise ValueError("expected a single figure page")
        page = doc[0]
        frames = {key: pymupdf.Rect(x, y, x + w, y + h)
                  for key, (x, y, w, h) in manifest["frames_pt_top_left"].items()}
        if set(frames) != set("abcd") or any(
            not rect.is_valid or rect.is_empty or not page.rect.contains(rect) for rect in frames.values()
        ):
            raise ValueError("expected four nonempty frames (a–d) within the figure page")
        # Word boxes of rotated axis titles can cover unrelated regions; use individual glyphs.
        glyphs = [(pymupdf.Rect(c["bbox"]), c["c"]) for b in page.get_text("rawdict")["blocks"]
                  for line in b.get("lines", []) for span in line["spans"] for c in span["chars"]
                  if c["c"].strip()]
        # Ignore grazing glyph bounding boxes at the frame edge, not text in the plotting area.
        hits = [(key, ch) for rect, ch in glyphs for key, frame in frames.items()
                if (rect & frame).get_area() > 0.25 * rect.get_area()]
        return len(glyphs), hits


def cas_paper(rect):
    return all(abs(actual - expected) <= 0.2
               for actual, expected in zip((rect.width, rect.height), CAS_PAGE_PT))


def placed_figure_widths(floats, log):
    # TeX's log uses 72.27 pt/in, whereas the PDF and Poppler use 72 pt/in.
    settings = dict(re.findall(r"^\* \\(textwidth|columnsep)=([\d.]+)pt\s*$", log, re.M))
    if len(settings) != 2:
        raise ValueError("CAS textwidth/columnsep not found in the geometry log")
    textwidth, columnsep = (float(settings[key]) * 72 / 72.27 for key in ("textwidth", "columnsep"))
    columnwidth = (textwidth - columnsep) / 2
    widths = {}
    for f in floats:
        if not f["kind"].startswith("figure"):
            continue
        graphic = re.findall(
            r"\\includegraphics\s*\[\s*width\s*=\s*(\d*\.?\d*)\s*\\(columnwidth|textwidth)\s*\]"
            r"\s*\{(Figure_\d+\.(?:pdf|png))\}", f["content"]
        )
        expected = "textwidth" if f["kind"].endswith("*") else "columnwidth"
        if len(graphic) != 1 or graphic[0][1] != expected or graphic[0][2] in widths:
            raise ValueError("expected one unique column- or text-width graphic in each figure float")
        scale, _, filename = graphic[0]
        fraction = float(scale or 1)
        if not 0 < fraction <= 1:
            raise ValueError(f"{filename}: width exceeds the float or is nonpositive")
        widths[filename] = fraction * (textwidth if expected == "textwidth" else columnwidth)
    return widths


def pdf_text(path):
    with pymupdf.open(path) as doc:
        return " ".join(" ".join(p.get_text().split()) for p in doc)


def main(build, package, comparison_pdf=None):
    tex = (build / "Manuscript.tex").read_bytes().decode("utf-8")
    log = (build / "Manuscript.log").read_text(encoding="utf8", errors="replace")
    problems = []


    def check(cond, msg):
        print(("PASS  " if cond else "FAIL  ") + msg)
        if not cond:
            problems.append(msg)


    source = uncomment(tex)
    bib_at = source.index("\\begin{thebibliography}")
    body = source[source.index("\\section{Introduction}"):source.index("\\printcredits")]  # numbered sections only

    # ------------------------------------------------------------------ source files
    check(tex.isascii() and "\r" not in tex, "Manuscript.tex is pure ASCII with LF line endings")
    check(not re.search(r"\\input\{|\\include\{|\\bibliography\{|resources/|\\graphicspath", source),
          "single-file source: no \\input, no sub-folder paths, no external bibliography")
    check(bool(re.search(r"\\documentclass\s*\[[^\]]*\]\s*\{cas-dc\}", source)),
          "uses the Elsevier CAS double-column class")
    check("\\usepackage[numbers,square,sort&compress]{natbib}" in source, "numbered citations in square brackets, as the journal's reference examples")
    check(switched_lineno(source), "review layout loads lineno with the switch option and enables line numbering after the title")
    names = sorted(p.name for p in build.iterdir() if p.is_file() and (p.suffix == ".tex" or p.name.startswith("Figure_")))
    check(all(n.count(".") == 1 for n in names), f"one period per source and figure file name ({len(names)} files)")
    check(len({n.split(".")[0] for n in names}) == len(names), "no two source or figure files share a base name (Editorial Manager cannot process such pairs)")

    # ------------------------------------------------------------------ compiled PDF
    pdf = build / "Manuscript.pdf"
    text = pdf_text(pdf)
    with pymupdf.open(pdf) as doc:
        sizes = sorted({(round(p.rect.width, 3), round(p.rect.height, 3)) for p in doc})
        meta = doc.metadata
        print(f"pages: {len(doc)}; page sizes (PDF pt): {sizes}; author metadata: {meta.get('author')!r}")
        check(bool(len(doc)) and all(cas_paper(p.rect) and cas_paper(p.mediabox) for p in doc),
              "all pages have the CAS paper geometry, 210 × 280 mm (not A4)")
        check(all(f"Page {i} of {len(doc)}" in re.sub(r"\s+", " ", page.get_text())
                  for i, page in enumerate(doc, start=1)), "all footers report the correct page number and total")
    title = re.search(r"\\title\[mode = title\]\{(.*?)\}\n", tex, re.S).group(1)
    check(meta.get("author") == "Haozheng Zhang; Bo Fu; Liangbin Li; Jungen Chen" and meta.get("title") == title,
          "PDF metadata matches the manuscript title and authors")
    overfull = unexpected_overfull(log, source)
    check(not overfull, "no unexpected overfull boxes (only one 123.62721 pt CAS title warning is allowed)")
    for warning in overfull:
        print(f"      {warning}")
    check(not re.search(r"LaTeX Error|Emergency stop|Runaway|undefined|No positions|Float too large", log),
          "LaTeX log: no errors, unresolved references, or floats without a valid position")
    check("??" not in text and "[?" not in text, "no unresolved cross-reference or citation markers in the PDF")
    font_rows = subprocess.run(["pdffonts", str(pdf)], check=True, text=True, capture_output=True).stdout.splitlines()[2:]
    check(bool(font_rows) and all(re.search(r"\byes\s+(?:no|yes)\s+(?:no|yes)\s+\d+\s+\d+\s*$", r) for r in font_rows),
          f"all {len(font_rows)} fonts in the manuscript PDF are embedded")

    # ------------------------------------------------------------------ figures
    # Compute the print size from the TeX width in each float and the CAS dimensions in the log.
    floats = list(FLOAT.finditer(body))
    figure_names = [f"Figure_{i}.pdf" for i in range(1, 9)]
    try:
        placed = placed_figure_widths(floats, log)
    except ValueError as exc:
        placed = {}
        print(f"INFO  {exc}")
    check(set(placed) == set(figure_names), "all eight expected figure files have a usable print width")
    combination = {1, 7}  # vector labels and embedded illustrations or simulator captures
    for i, filename in enumerate(figure_names, 1):
        if filename not in placed:
            continue
        fig = build / filename
        rows = subprocess.run(["pdffonts", str(fig)], check=True, text=True, capture_output=True).stdout.splitlines()[2:]
        info = subprocess.run(["pdfinfo", str(fig)], check=True, text=True, capture_output=True).stdout
        images = subprocess.run(["pdfimages", "-list", str(fig)], check=True, text=True, capture_output=True).stdout.splitlines()[2:]
        page_width = float(re.search(r"Page size:\s+([\d.]+) x", info).group(1))
        included = placed[filename]
        scale = included / page_width  # > 1 would mean the figure is enlarged beyond its natural size
        # Scale each embedded image's natural size to the width actually used in LaTeX.
        effective = [float(cols[12]) / scale for cols in (im.split() for im in images)]
        if i == 1:
            artwork = package / "figures"
            manifest = json.loads((artwork / "Figure_1.manifest.json").read_text(encoding="utf-8"))
            with pymupdf.open(fig) as diagram, Image.open(artwork / "Figure_1-equipment-image.png") as generated:
                check(len(diagram) == 1, "Figure_1.pdf is a single page")
                image, = diagram[0].get_images()
                native_crop = generated.convert("RGB").crop(tuple(manifest["equipment_crop_px"]))
                # draw.io prints the embedded PNG upright and unchanged (Flate); compare it with the native crop.
                pixmap = pymupdf.Pixmap(diagram, image[0])
                embedded_crop = Image.frombytes("RGB" if pixmap.n == 3 else "RGBA", (pixmap.width, pixmap.height),
                                                pixmap.samples).convert("RGB")
                labels = [
                    span for block in diagram[0].get_text("dict", flags=pymupdf.TEXTFLAGS_TEXT)["blocks"]
                    for line in block["lines"] for span in line["spans"] if span["text"].strip()
                ]
                check(fig.read_bytes() == (artwork / "Figure_1.pdf").read_bytes()
                      and (image[2], image[3]) == tuple(manifest["equipment_native_px"]) == native_crop.size
                      and embedded_crop.tobytes() == native_crop.tobytes(),
                      "Figure_1.pdf uses the native-resolution equipment crop, unchanged")
                check(bool(labels) and min(span["size"] * scale for span in labels) >= 7,
                      "Figure_1.pdf: equipment and workflow labels are live text at >= 7 pt")
            master = (artwork / "Figure_1.drawio").read_text(encoding="utf-8")
            check(master.count("shape=image") == 1
                  and all(label in master for label in ("Write pump setpoint", "Set master speed", "Film thins",
                                                        "Film recovers", "Thickness gauge", "orientation omitted //",
                                                        "Interfaces", "Gauge observation")),
                  "Figure_1.drawio is the editable master: one embedded illustration, native cards, arrows and labels")
        if i == 2:
            artwork = package / "figures"
            original = artwork / "Figure_2-original.drawio"
            master = artwork / "Figure_2-vector.drawio"
            digest = hashlib.sha256(original.read_bytes()).hexdigest()
            with pymupdf.open(fig) as diagram, pymupdf.open(artwork / "archive/Figure_2-original-raster.pdf") as prior:
                page = diagram[0]
                spans = [span for block in page.get_text("dict", flags=pymupdf.TEXTFLAGS_TEXT)["blocks"]
                         for line in block["lines"] for span in line["spans"] if span["text"].strip()]
                labels = " ".join(page.get_text().split())
                check(len(diagram) == 1 and page.rect == prior[0].rect and
                      fig.read_bytes() == (artwork / "Figure_2.pdf").read_bytes(),
                      "Figure_2.pdf matches its print master and the original placement box")
                check(not page.get_images() and len(page.get_drawings()) >= 90 and len(spans) >= 40
                      and min(s["size"] * scale for s in spans) >= 7,
                      "Figure_2.pdf has editable vector text at >= 7 pt, vector art and no bitmaps")
                check(all(phrase in labels for phrase in ("Shared Dispatcher", "Write Guard", "Agent Harness",
                                                         "Readback", "Illustrative Signals", "Schematic")),
                      "Figure_2.pdf retains the original architecture and schematic signal labels")
            master_text = master.read_text(encoding="utf-8")
            check(digest == "4fff58ef110e29de2b0a2819e2ac2d4a9286e6d5d3c8f748767698060a0fd055"
                  and master_text.count("-backplate-") == 2 and master_text.count("image=data:image/svg+xml") == 2,
                  "Figure 2 original XML is retained; the editable print master has the restored stack and two vector inserts")
        embedded_fonts = all(re.search(r"\byes\s+(?:no|yes)\s+(?:no|yes)", row)
                             and "Type 3" not in row for row in rows)
        check(bool(rows) and embedded_fonts
              and not re.search(r"^Author:[ \t]*\S", info, re.M),
              f"Figure_{i}.pdf: embedded fonts where present ({len(rows)}), no Type 3 or author metadata")
        check(scale <= 1.02, f"Figure_{i}.pdf: {page_width:.1f} pt natural width set at {included:.1f} pt (not enlarged)")
        if i in combination:
            check(bool(effective) and min(effective) >= 500,
                  f"Figure_{i}.pdf: {len(images)} embedded bitmaps at >= {min(effective, default=0):.0f} ppi at print size")
        else:
            check(not images or min(effective) >= 1000,
                  f"Figure_{i}.pdf: {'vector only' if not images else f'{len(images)} bitmaps at >= {min(effective):.0f} ppi at print size'}")

    # Figure 8's layout requirement is independent of what its caption says.
    man8_path = package / "figures" / "Figure_8.manifest.json"
    try:
        man8 = json.loads(man8_path.read_text(encoding="utf-8"))
        glyph_count, hits8 = figure8_frame_text(build / "Figure_8.pdf", man8)
        check(hashlib.sha256((build / "Figure_8.pdf").read_bytes()).hexdigest()
              == man8["output_sha256"]["Figure_8_final.origin.pdf"],
              "Figure 8 matches the author-selected Origin PDF")
    except (OSError, ValueError, RuntimeError, TypeError, AttributeError, KeyError) as exc:
        check(False, f"Figure_8.pdf: cannot check the data frames: {exc}")
    else:
        check(glyph_count > 0 and not hits8,
              f"Figure_8.pdf: {glyph_count} extractable glyphs checked against four data frames; "
              f"{len(hits8)} inside (sample: {hits8[:8]})")
    # ------------------------------------------------------------------ front matter
    abstract = re.search(r"\\begin\{abstract\}\s*(.*?)\s*\\end\{abstract\}", source, re.S).group(1)
    check(len(abstract.split()) <= 250 and "\n" not in abstract.strip(), f"abstract is one paragraph of {len(abstract.split())} words (limit 250)")
    check(not re.search(r"\\cite|\[\d", abstract), "abstract cites no references")
    check(not re.search(r"\b[A-Z]{2,}\b", title) and "manufacturing systems" in title.lower(),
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
    llm = re.compile(r"\bLLMs?\b", re.I)
    llm_definition = re.compile(r"\blarge language models?\s*\(LLMs?\)", re.I)
    check(not llm.search(abstract), "abstract spells out large language model")
    check(len(llm_definition.findall(body)) == 1 and not llm.search(llm_definition.split(body, 1)[0]),
          "LLM is defined at first use in the body")

    # ------------------------------------------------------------------ structure
    check(not re.search(r"Fig\.~\\ref\{[^}]+\}\([a-g]\)", body), "no obsolete panel suffix directly after a figure reference")
    check(all(any(re.fullmatch(r"pos\s*=\s*!?[htbp]+", opt) for opt in option_names(f["options"])) for f in floats),
          "every figure and table float has a valid CAS pos= option")
    prose = FLOAT.sub("", body)
    callouts = re.findall(r"\\ref\{([^}]+)\}", prose)
    captions = {}
    for env, count in (("figure", 8), ("table", 11)):
        blocks = [f["content"] for f in floats if f["kind"].rstrip("*") == env]
        labels = [re.findall(r"\\label\{([^}]+)\}", b) for b in blocks]
        names = [label[0] for label in labels if len(label) == 1]
        cited = list(dict.fromkeys(name for name in callouts if name in names))
        check(len(blocks) == count and len(names) == count and cited == names,
              f"{count} {env}s, each uniquely labeled and introduced in order in the body ({cited})")
        check(all(float_caption(b) for b in blocks), f"every {env} has a nonempty caption in its own float")
        captions.update((label[0], float_caption(b)) for label, b in zip(labels, blocks) if len(label) == 1)
    with pymupdf.open(pdf) as doc:
        pdf_lines = "\n".join(page.get_text() for page in doc)
    for name, pattern, count in (("figure", r"^Figure\s+(\d+):", 8), ("table", r"^Table[ \t]+(\d+)[ \t]*$", 11)):
        rendered = sorted(int(n) for n in re.findall(pattern, pdf_lines, re.M))
        check(rendered == list(range(1, count + 1)), f"all {count} {name} captions are numbered and present in the PDF")
    specs = re.findall(r"\\begin\{tabularx?\}(?:\[[^\]]*\])?(?:\{[^}]*\})?\{([^}]*)\}", body)
    check(len(specs) >= 10 and all("|" not in spec for spec in specs), f"no vertical rules in any of the {len(specs)} tabular column specifications")
    check(not re.search(r"\\hline|rowcolor|cellcolor|columncolor|\\arrayrulecolor", body), "no \\hline and no shaded table cells")
    check(not re.search(r"\\frac|\\dfrac|\\tfrac|\\sout|\\underline|\\uline", tex), "no stacked fractions, strikethrough, or underlined text")
    order = ["\\printcredits", "\\section*{Declaration of competing interest}", "\\section*{Funding}", "\\section*{Data availability}",
             "\\section*{Declaration of generative AI and AI-assisted technologies in the manuscript preparation process}"]
    positions = [source.index(item) for item in order]
    check(positions == sorted(positions) and bib_at > positions[-1], "declarations precede the reference list; generative-AI declaration is a section before the references")
    check(tex.count("%\\section*{Acknowledgements}") == 1, "acknowledgements: separate-section template kept as a comment directly before the reference list")
    check("Acknowledg" not in tex[:tex.index("\\begin{abstract}")], "no acknowledgements in the title block")
    # These are manuscript-specific evidence cues, not an automated test of truth or of the
    # authors' verification. Known explanatory-art uses also appear in its captions.
    mapping_cues = {
        "equipment and recorded operation": r"(?=.*\bCast-film equipment\b)(?=.*\bfour steps\b)(?=.*\bBOPET twin run\b)",
        "local disturbance and its gauge observation": r"\blocal HMI\b.*\bmaster line speed \(1\).*\bgauge records thinner film \(2\)",
        "distinct readback and gauge window means": r"\bproxy-approved Modbus TCP pump write\b.*\bmatching readback \(3\).*\blater thickness \(4\).*\bnine twin gauge samples\b",
        "omitted stages and time base": r"(?=.*\borientation stages\b.*\bomitted\b)(?=.*\belapsed wall-clock seconds from the twin journal\b)",
    }
    caption_cues = {
        "fig:control-path": mapping_cues,
        "fig:arch": {"schematic feedback": r"\bschematic\b",
                     "shared dispatcher and guarded branches": r"(?=.*\bshared dispatcher\b)(?=.*\bno-approval\b)(?=.*\bwrite guard\b)",
                     "route detail and separate records": r"(?=.*\bDAQ observation\b)(?=.*\\ref\{fig:hitl\})"},
        "fig:agent-loop": {"conceptual sequence": r"\btask-mediated setpoint exploration\b",
                           "readback versus later DAQ": r"(?=.*\breadbacks?\b)(?=.*\blater DAQ retrieval\b)"},
        "fig:hitl": {"approval and revalidation": r"(?=.*\bapproval\b)(?=.*\brevalidat\w*)",
                     "shared guard and distinct records": r"(?=.*\bshared write guard\b)(?=.*\bdistinct records\b)"},
        "fig:optimization-trajectory": {"recorded part mass": r"\b(?:part[- ]mass|part weight)\b",
                                        "unsmoothed samples with gaps": r"(?=.*\bgaps\b)(?=.*\b(?:no smoothing|unsmoothed)\b)"},
        "fig:guard-approval-results": {"proxy approval and unpaired calls":
                                      r"(?=.*\bproxy\b)(?=.*\b(?:not matched|unpaired|not paired)\b)",
                                      "HTTP status is not dispatch evidence": r"(?=.*\bHTTP\s*~?200\b)(?=.*\bdriver dispatch\b)"},
        "fig:bopet-flow": {
            "equipment captures from the twin": r"(?=.*\btwin\b)(?=.*\b(?:crops?|cropped|captures?|screenshots?)\b)",
            "disturbed and post-write states": r"(?=.*\bdisturb\w*\b)(?=.*\b(?:post[- ]write|recover\w*|after (?:the )?(?:write|correction))\b)",
            "recorded sequence versus conceptual return": r"(?=.*\brecorded sequence\b)(?=.*\bproxy approval\b)(?=.*\bregister readback\b)(?=.*\bseparate gauge observation\b)(?=.*\bdashed return\b)(?=.*\bnot a recorded step\b)",
            "two replay snapshots and limited ADC confirmation": r"(?=.*\btwo composite snapshots\b)(?=.*\btransport acknowledgment only\b)",
            "instantaneous readings versus window summaries": r"(?=.*\b(?:instantaneous|at capture|capture[- ]instant)\b)(?=.*\bwindow means of gauge thickness\b)",
            "Chinese interface-label translation": r"(?=.*\btranslat\w*\b)(?=.*\bChinese\b)",
        },
        "fig:bopet-data": {
            "measured speed versus setpoint": r"(?=.*\bline[- ]speed\b)(?=.*\bpump[- ]speed\b)(?=.*\b(?:measured|actual)\b)(?=.*\bsetpoints?\b)",
            "thickness target and specification limits": r"(?=.*\bthickness\b)(?=.*\btarget\b)(?=.*\bspecification\b)",
            "cross-web profiles and comparison windows": r"(?=.*\b(?:cross[- ]web|cross[- ]direction)\b)(?=.*\bprofiles\b)(?=.*\bbaseline\b)(?=.*\bdisturb\w*\b)(?=.*\brecover\w*\b)",
            "logged pump dispatch and operator/band event markers": r"(?=.*\b(?:vertical|reference|event) lines\b)(?=.*\bpump[- ]dispatch\b)(?=.*\b(?:operator|band)\b)",
            "four panel keys": r"\(a\).*\(b\).*\(c\).*\(d\)",
        },
        "tab:bopet-ledgers": {
            "twin/ledger record-time contrast, not latency": r"(?=.*\btwin journal\b)(?=.*\bplatform ledger\b)(?=.*\bcannot be used to infer network latency\b)",
        },
    }
    for label, cues in caption_cues.items():
        missing = missing_cues(captions.get(label, ""), cues)
        check(not missing, f"{label} caption retains scope cues" + (f" (missing: {', '.join(missing)})" if missing else ""))
    disclosures = {
        "fig:control-path": ("OpenAI GPT Image 2.6 (gpt-image-2.6) via Garden", "conceptual equipment illustration",
                             "ZCode (gpt-6.2-sol)", "diagram composition"),
        "fig:arch": ("OpenAI Codex (GPT-6)", "vector reconstruction"),
        "fig:agent-loop": ("OpenAI Codex (GPT-6)", "editing four labels"),
        "fig:hitl": ("OpenAI Codex (GPT-6)", "drawing script"),
        "fig:bopet-flow": ("ZCode (gpt-6.2-sol)", "explanatory flow diagram composition"),
    }
    for label, phrases in disclosures.items():
        check(all(phrase in captions.get(label, "") for phrase in phrases),
              f"{label} discloses its known AI-assisted explanatory artwork")
    methods = [p for p in prose.split("\n\n") if "Matplotlib script" in p]
    check(len(methods) == 2 and all("OpenAI Codex (GPT-6)" in p and "Supplementary Data" in p
                                    for p in methods),
          "the two AI-assisted data plotting scripts have method and source disclosures")
    capture = " ".join(prose.replace("~", " ").split())
    check(not missing_cues(capture, {
        "capture-only block": r"\b(?:blocked|disabled)\b[^.!?]*\breal-time push\b[^.!?]*\bcapture browser\b",
        "approval and dispatch left active": r"\bapproval and dispatch\b[^.!?]*\bstill used\b[^.!?]*\bservice routes\b",
    }), "text discloses the capture-browser push block and the unaffected approval and dispatch routes")
    check("Supplementary Data~S1" in body and "nine events" in body and "Table~\\ref{tab:provenance}" in body,
          "supplementary file, the nine walk-through events, and the provenance table are cited in the text")

    # ------------------------------------------------------------------ references
    bib = source[bib_at:]
    bib_keys = re.findall(r"\\bibitem\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}", bib)
    cite_groups = re.findall(r"\\cite(?:p|t)?\*?\s*(?:\[[^\]]*\]\s*){0,2}\{([^{}]+)\}", source[:bib_at])
    cited_keys = {key.strip() for group in cite_groups for key in group.split(",")}
    check(len(bib_keys) == len(set(bib_keys)) and cited_keys == set(bib_keys),
          f"all bibliography entries have matching cited keys "
          f"({len(bib_keys)} entries, {len(cited_keys)} cited; "
          f"missing in text: {sorted(set(bib_keys) - cited_keys)}; unlisted: {sorted(cited_keys - set(bib_keys))})")
    ref_start = text.index("[1] J. Lee")
    refs = re.findall(r"\[(\d+)\] (?=[A-Z{])", text[ref_start:])
    check(refs == [str(i) for i in range(1, len(bib_keys) + 1)], f"references numbered in order in the PDF ({len(refs)} found)")
    check(bib.count("et~al.") == 7, f"seven entries with more than six authors end in et al. ({bib.count('et~al.')})")
    check(not re.search(r"Journal of|Transactions on|Proceedings of the IEEE|Letters$|Systems, Man", bib, re.M),
          "journal names given as LTWA abbreviations")
    flat_bib = " ".join(bib.split())
    bib_entries = re.split(r"\\bibitem\{[^{}]+\}", bib)[1:]
    preprints = [item for item in bib_entries if "arXiv preprint" in item]
    check(len(preprints) == 4 and all(re.search(r"10\.48550/arXiv\.\d{4}\.\d{5}", item, re.I) for item in preprints)
          and flat_bib.count("[cited November 28, 2026]") == 5 and "[cited December 1, 2026]" in flat_bib,
          "the remaining arXiv preprints have DOIs and web references carry the access date")
    check(all(target in bib for target in ("10.1109/ETFA68377.2026.11725257", "10.1145/3796519",
                                           "https://proceedings.mlr.press/v267/xiang25a.html")),
          "the three updated references link to their published versions")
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
    funding = source[positions[2] + len(order[2]):positions[3]].strip()
    legacy_funding = "To be completed by the authors"
    pending = funding == FUNDING_PLACEHOLDER
    check(bool(funding) and legacy_funding not in funding.replace(FUNDING_PLACEHOLDER, "")
          and legacy_funding not in text.replace(FUNDING_PLACEHOLDER, "")
          and "[TOOL NAME AND VERSION]" not in text and text.count(FUNDING_PLACEHOLDER) == int(pending),
          "funding section is present and the PDF matches its pending status; no obsolete funding or tool placeholder")
    grants = ("TD01126001Y", "TD01123004Z")
    check(not pending and all(funding.count(grant) == 1 and text.count(grant) == 1 for grant in grants)
          and "financial support only" in funding and "decision to submit" in funding,
          "both author-confirmed grant numbers and the funding role render once in the PDF")
    declaration = " ".join(source[positions[-1] + len(order[-1]):bib_at].replace("~", " ").split())
    missing = missing_cues(declaration, {
        "disclosed tool and explanatory use for Figure 1": r"\bconceptual equipment illustration\b.*\bgpt-image-2\.6\b.*\bGarden\b",
        "Codex (GPT-6) and its writing/typesetting role": r"\bCodex\b.*\bGPT-6\b.*\bEnglish-language editing\b.*\blayout\b",
        "disclosed preparation of figure scripts": r"\bdiagram and plotting scripts\b",
        "Figure 2 vector reconstruction": r"\bCodex also helped reconstruct two schematic insets as vectors in Fig\.",
        "Figure 1 reference": r"\\ref\{fig:control-path\}",
        "Figure 7 reference": r"\\ref\{fig:bopet-flow\}",
    })
    check(not missing, "AI declaration records known tool uses and figure provenance"
          + (f" (missing: {', '.join(missing)})" if missing else ""))
    check("two composite snapshots using retained samples" in captions.get("fig:bopet-flow", "")
          and "plotted in Origin 2024 (OriginLab) from the archived tables" in prose,
          "the caption and methods identify replay and plotting provenance")
    check("reviewed the AI-assisted content" in declaration and "accept responsibility" in declaration,
          "the manuscript records the authors' confirmed review and responsibility")
    check("Liangbin Li is the primary submission contact." in text,
          "the review PDF identifies the primary submission contact")

    # ------------------------------------------------------------------ package files
    upload = package / "upload"
    for name in ["Title-Page.docx", "Highlights.docx", "Declaration-of-Interest.docx", "Cover-Letter.docx",
                 "Figure-Captions.docx", "Data_S1_walkthrough_records.csv", "Data_S1_part_mass_windows.csv",
                 "Data_S1_README.txt", "Data_S2_regulation_run_samples.csv", "Data_S2_write_ledgers.csv",
                 "Data_S2_cross_web_profiles.csv", "Data_S2_README.txt", "Data_S3_earlier_simulator_records.zip"]:
        check((upload / name).exists(), f"upload file present: {name}")
    hl = [l[2:].strip() for l in (package / "source" / "Highlights.md").read_text(encoding="utf-8").splitlines() if l.startswith("- ")]
    check(3 <= len(hl) <= 5 and all(len(h) <= 85 for h in hl), f"{len(hl)} highlights, longest {max(map(len, hl))} characters (3-5 allowed, max 85)")
    check(any("highlight" in p.name.lower() for p in upload.iterdir()), "a file with 'highlights' in its name is uploaded")
    ga = upload / "Graphical-Abstract.pdf"
    if ga.exists():
        with pymupdf.open(ga) as doc:
            w, h = doc[0].rect.width, doc[0].rect.height
        check(abs(h / w - 0.4) < 0.03, f"graphical abstract proportion 531:1328 (h/w = {h / w:.3f})")
    source_archive = upload / "JMS-LaTeX-source-files.zip"
    with zipfile.ZipFile(source_archive) as archive:
        members = archive.namelist()
    check(set(members) == {"Manuscript.tex", *figure_names} and len(members) == 9,
          f"LaTeX source archive is flat with the .tex and eight figures ({len(members)} members)")
    individual = upload / "LaTeX-and-figures"
    with zipfile.ZipFile(source_archive) as archive:
        check(all(archive.read(name) == (build / name).read_bytes() == (individual / name).read_bytes()
                  for name in ["Manuscript.tex", *figure_names]),
              "the archive and separate uploads exactly match the current TeX and figures")
    title_md = (package / "source" / "Title-Page.md").read_text(encoding="utf-8")
    check(re.search(r"\\title\[mode = title\]\{(.*?)\}\n", tex, re.S).group(1).strip() in title_md, "title page carries the manuscript title")
    words_body = len(re.findall(r"[A-Za-z][A-Za-z'-]*", text[:text.index("CRediT authorship contribution statement")]))
    words_refs = len(re.findall(r"[A-Za-z][A-Za-z'-]*", text[text.index("[1] J. Lee"):]))
    print(f"INFO  words in the PDF: about {words_body} in title, abstract, and body; about {words_refs} in the reference list")
    if comparison_pdf is not None:
        # The verification build uses one extra pass to check page-total and reference convergence.
        with pymupdf.open(pdf) as a, pymupdf.open(comparison_pdf) as b:
            same = len(a) == len(b) and all(x.get_text() == y.get_text() and x.get_pixmap(dpi=144).samples == y.get_pixmap(dpi=144).samples
                                            for x, y in zip(a, b))
        check(same, "three-pass and four-pass builds are identical in text and pixels")
    print("\nRESULT:", "ALL LOCAL CHECKS PASSED" if not problems else f"{len(problems)} LOCAL CHECKS FAILED")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    if not 3 <= len(sys.argv) <= 4:
        sys.exit("Usage: verify_jms.py BUILD_DIR PACKAGE_DIR [THIRD_PASS_PDF]")
    sys.exit(main(*(Path(arg) for arg in sys.argv[1:])))
