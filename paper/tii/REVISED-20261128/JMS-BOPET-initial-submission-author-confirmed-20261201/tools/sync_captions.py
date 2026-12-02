"""Keep the figure-caption uploads in step with the captions in Manuscript.tex.

Run: python -I tools/sync_captions.py
Writes source/Figure-Captions.md and source/Figure-Captions.txt, and replaces the
text of the "Figure N." paragraphs in upload/Figure-Captions.docx in place, so the
Word file keeps its styles. References inside captions (figures, tables, sections,
equations) are resolved to the numbers of the compiled manuscript.
"""
import re
import sys
from pathlib import Path

from docx import Document

sys.stdout.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parents[1]
tex = (ROOT / "source-files" / "Manuscript.tex").read_text(encoding="utf-8")
tex = re.sub(r"(?<!\\)%[^\n]*", "", tex)
body = tex[:tex.index(r"\begin{thebibliography}")]


def read_group(text, start):
    """Return the inside of the brace group that opens at text[start] and the index after it."""
    depth, i = 0, start
    while i < len(text):
        if text[i] == "\\":
            i += 2
            continue
        if text[i] == "{":
            depth += 1
        elif text[i] == "}":
            depth -= 1
            if depth == 0:
                return text[start + 1:i], i + 1
        i += 1
    raise ValueError("unclosed group")


# Numbers as LaTeX assigns them: figures and tables by float order, sections by heading order
# (a heading carries its number to the \\label that follows it), equations by order.
numbers, counters = {}, {"figure": 0, "table": 0, "equation": 0}
section = [0, 0, 0]
pattern = (r"\\begin\{(figure|table)\*?\}(?P<float>.*?)\\end\{\1\*?\}"
           r"|\\(?P<level>section|subsection|subsubsection)\*?\{(?P<title>[^}]*)\}\s*(?:\\label\{(?P<seclabel>[^}]+)\})?"
           r"|\\begin\{equation\}(?P<equation>.*?)\\end\{equation\}")
for match in re.finditer(pattern, body, re.S):
    kind = match.group(1) or match.group("level") or "equation"
    if match.group(1):
        counters[kind] += 1
        for label in re.findall(r"\\label\{([^}]+)\}", match.group("float")):
            numbers[label] = str(counters[kind])
    elif match.group("level"):
        depth = {"section": 0, "subsection": 1, "subsubsection": 2}[kind]
        section[depth] += 1
        for deeper in range(depth + 1, 3):
            section[deeper] = 0
        if match.group("seclabel"):
            numbers[match.group("seclabel")] = ".".join(str(n) for n in section[:depth + 1])
    else:
        counters["equation"] += 1
        for label in re.findall(r"\\label\{([^}]+)\}", match.group("equation")):
            numbers[label] = str(counters["equation"])


def plain(text):
    """Approximate the printed text of a caption."""
    out, i = [], 0
    while i < len(text):
        if text.startswith("~", i):
            out.append("\u00a0")
            i += 1
        elif text.startswith("--", i):
            out.append("\u2013")
            i += 2
        elif text.startswith("\\ref{", i):
            key, i = read_group(text, i + 4)
            out.append(numbers.get(key, "?"))
        elif text.startswith("\\texttt{", i):
            inner, i = read_group(text, i + 7)
            out.append(plain(inner))
        elif text.startswith("\\%", i):
            out.append("%")
            i += 2
        elif text.startswith("\\_", i):
            out.append("_")
            i += 2
        elif text[i] == "$":
            end = text.index("$", i + 1)
            out.append(text[i + 1:end].replace("\\mu", "\u00b5").replace("\\sigma", "\u03c3"))
            i = end + 1
        elif text[i] == "\\" and text[i + 1] in ",;:":
            i += 2
        elif text[i] == "{":
            inner, i = read_group(text, i)
            out.append(plain(inner))
        elif text[i] == "}":
            raise ValueError("unbalanced brace")
        else:
            out.append(text[i])
            i += 1
    return "".join(out)


captions = []
for number, match in enumerate(re.finditer(r"\\begin\{figure\*?\}(.*?)\\end\{figure\*?\}", body, re.S), 1):
    content = match.group(1)
    # The opening brace of the caption group is the last character of "\caption{".
    text, _ = read_group(content, content.index(r"\caption{") + len(r"\caption"))
    captions.append((number, " ".join(plain(text).split())))
assert len(captions) == 8, f"expected 8 figure captions, found {len(captions)}"
for number, text in captions:
    assert "(?" not in text and " ?" not in text, f"unresolved reference in Figure {number} caption"

(ROOT / "source" / "Figure-Captions.md").write_text(
    "# Figure Captions\n\n" + "\n\n".join(f"**Figure {number}.** {text}" for number, text in captions) + "\n",
    encoding="utf-8", newline="\n")
(ROOT / "source" / "Figure-Captions.txt").write_text(
    "\n\n".join(f"Figure {number}. {text}" for number, text in captions) + "\n", encoding="utf-8", newline="\n")

path = ROOT / "upload" / "Figure-Captions.docx"
document = Document(path)
texts = dict(captions)
done = set()
for paragraph in document.paragraphs:
    found = re.match(r"Figure (\d+)\.", paragraph.text)
    if not found or int(found.group(1)) not in texts:
        continue
    number = int(found.group(1))
    runs = paragraph.runs
    runs[0].text = f"Figure {number}."
    runs[0].bold = True
    body_run = runs[1] if len(runs) > 1 else paragraph.add_run()
    body_run.text = " " + texts[number]
    body_run.bold = False
    for extra in runs[2:]:
        extra.text = ""
    done.add(number)
assert done == set(texts), f"docx paragraphs missing for figures {sorted(set(texts) - done)}"
document.save(path)
print("captions synced (md, txt, docx):", len(captions))
for number, text in captions:
    print(f"  Figure {number}: {text[:72]}...")
