"""Build the current flat CAS source archive and verify the rendered review PDF."""

from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory


ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools"
SOURCE = ROOT / "source-files"
UPLOAD = ROOT / "upload"


def python_tool(name, *args):
    subprocess.run([sys.executable, "-I", str(TOOLS / name), *map(str, args)], check=True)


def compile_manuscript(directory, passes, title):
    shutil.copytree(SOURCE, directory)
    for i in range(passes):
        result = subprocess.run(
            ["pdflatex", "-no-shell-escape", "-interaction=nonstopmode",
             "-file-line-error", "-halt-on-error", "Manuscript.tex"],
            cwd=directory, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            text=True, encoding="utf-8", errors="replace",
        )
        if result.returncode:
            raise SystemExit(f"pdfLaTeX pass {i + 1} failed\n{result.stdout[-5000:]}")
    pdf = directory / "Manuscript.pdf"
    python_tool("fix_pdf_meta.py", pdf, "Haozheng Zhang; Bo Fu; Liangbin Li; Jungen Chen", title)
    return pdf


def main():
    source = (SOURCE / "Manuscript.tex").read_text(encoding="utf-8")
    title = re.search(r"\\title\[mode = title\]\{([^{}]+)\}", source).group(1)
    individual_files = UPLOAD / "LaTeX-and-figures"
    individual_files.mkdir(exist_ok=True)
    for path in SOURCE.iterdir():
        if path.name == "Manuscript.tex" or path.name.startswith("Figure_"):
            shutil.copyfile(path, individual_files / path.name)
    bib = re.search(r"\\begin\{thebibliography\}.*?\\end\{thebibliography\}", source, re.S)
    (ROOT / "source" / "Manuscript.bbl").write_text(bib.group() + "\n", encoding="utf-8")
    with TemporaryDirectory(prefix="jms-bopet-") as work:
        work = Path(work)
        first = compile_manuscript(work / "three-pass", 3, title)
        second = compile_manuscript(work / "four-pass", 4, title)
        python_tool("pack_sources.py", first.parent, UPLOAD / "JMS-LaTeX-source-files.zip")
        shutil.copyfile(first, UPLOAD / "Manuscript-for-review.pdf")
        python_tool("verify_jms.py", first.parent, ROOT, second)


if __name__ == "__main__":
    main()
