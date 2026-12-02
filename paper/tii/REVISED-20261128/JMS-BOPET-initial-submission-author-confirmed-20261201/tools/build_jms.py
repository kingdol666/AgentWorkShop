"""Build the Journal of Manufacturing Systems manuscript from the revised sources.

The journal reviews single-anonymized, so the manuscript carries the authors.
Starting from the section files of the revised manuscript, this script applies
the journal-specific adjustments and writes one self-contained Manuscript.tex
plus the figure files (Editorial Manager cannot process sub-folders).

Run: python -I build_jms.py <revised overleaf-source> <figure dir> <output dir> [bbl file]
Without the .bbl argument the source carries \\bibliography{references} for the
BibTeX run; with it, the processed reference list is embedded.
"""
import re
import shutil
import sys
from pathlib import Path

source, figure_dir, out_dir = map(Path, sys.argv[1:4])
out_dir.mkdir(parents=True, exist_ok=True)


def read(name):
    return (source / "sections" / name).read_text(encoding="utf-8")


def replace_once(text, old, new, label):
    assert text.count(old) == 1, f"{label}: expected exactly one occurrence of {old!r}, found {text.count(old)}"
    return text.replace(old, new)


AI_NOTE = None  # captions name the tools directly, as Elsevier's policy requires (tool, version, use)

# ---------------------------------------------------------------- introduction
intro = read("introduction.tex")
intro = replace_once(intro, r"\IEEEPARstart{I}{ndustrial}", "Industrial", "intro drop cap")
# The contributions lead with the numbered section instead of a trailing parenthesis,
# which keeps the reference from being split from its number.
CONTRIBS_OLD = """  \\item A formulation of the governed setpoint operation problem for industrial agents: four technical challenges and five required properties. (Section~III-A.)
  \\item A configuration-driven runtime that realizes these properties through a scene-bound operation contract, a formal dispatch condition (Eq.~(\\ref{eq:dispatch-contract})), a layered admission interval (Eq.~(\\ref{eq:admission})) with a governed write procedure (Algorithm~1), and verification-graded records. (Sections~III--V.)
  \\item A conformance evaluation and its results: protocol-level probes of 55 writable endpoints in four simulated scenes, a guard ablation, fault and authorization probes, and a walk-through on the live runtime with operator approvals. (Section~VI.)
  \\item An analysis of what this evidence establishes and what it leaves open, including negative results from three language-model-driven episodes. (Sections~VI and~VII.)"""
CONTRIBS_NEW = """  \\item Section~\\ref{sec:principles} formulates the governed setpoint operation problem for industrial agents: four technical challenges and five required properties.
  \\item Sections~\\ref{sec:design}--\\ref{sec:modules} present a configuration-driven runtime that realizes these properties through a scene-bound operation contract, a formal dispatch condition (Eq.~(\\ref{eq:dispatch-contract})), a layered admission interval (Eq.~(\\ref{eq:admission})) with a governed write procedure (Algorithm~1), and verification-graded records.
  \\item Section~\\ref{sec:eval} reports a conformance evaluation and its results: protocol-level probes of 55 writable endpoints in four simulated scenes, a guard ablation, fault and authorization probes, and a walk-through on the live runtime with operator approvals.
  \\item Sections~\\ref{sec:eval} and~\\ref{sec:discussion} analyze what this evidence establishes and what it leaves open, including negative results from three language-model-driven episodes."""
intro = replace_once(intro, CONTRIBS_OLD, CONTRIBS_NEW, "contributions")
intro = replace_once(
    intro,
    "Industrial agent integration couples online data acquisition with governed control. The agent gathers",
    "Cyber-physical production systems connect the equipment of a factory to a layer of data and software "
    "services~\\cite{lee2015cps,monostori2016cps}, and smart manufacturing builds on this connection with "
    "integrated systems that respond in real time to changing demands and conditions~\\cite{kusiak2018smart}. "
    "Lu~\\cite{lu2017industry} surveys the technologies, applications, and open research issues of Industry~4.0, "
    "Zhong et al.~\\cite{zhong2017intelligent} review intelligent manufacturing in that context, and Tao et "
    "al.~\\cite{tao2018datadriven} review data-driven smart manufacturing. Agents built on large "
    "language models (LLMs) are a recent form of such a service: they plan and call external tools toward a "
    "goal~\\cite{wang2024agentsurvey}. Industrial agent integration couples online data acquisition with "
    "governed control. The agent gathers",
    "intro opening")
assert "\\label{sec:modules}" in (source / "sections" / "modules.tex").read_text(encoding="utf-8"), "section 5 label missing"
intro = replace_once(intro, r"{resources/fig1-vectorized-20261109.pdf}", r"{Figure_1.pdf}", "fig1 file")
intro = replace_once(
    intro,
    r"\caption{Cast-film flow: extrusion (1), cast die (2), chill-roll casting (3), line-speed draw (4), thickness gauging (5), winding (6). The \texttt{linespeed-sp} control and \texttt{film-thickness} acquisition nodes stay distinct despite sharing MQTT; leaders mark draw rolls and gauge. Writes yield command receipts and optional readbacks; later thickness values are separate data-acquisition (DAQ) observations.}",
    r"\caption{Cast-film running example. The line-speed control node (\texttt{linespeed-sp}) and the film-thickness measurement node (\texttt{film-thickness}) share MQTT but remain distinct. A write to the control node yields a command receipt and an optional setpoint readback; later thickness values are separate data-acquisition (DAQ) observations. The machine-row illustration was generated with the text-to-image tool GPT-image2.6 and converted to vector form; the node and record cards were added by script. The final figure was refined and verified by the authors.}",
    "fig1 caption")

# ---------------------------------------------------------------- related work
related = read("related.tex")
related = replace_once(
    related,
    "Biskupovic et al. study online service selection and reselection in industrial cyber--physical systems~\\cite{biskupovic2025supervision}. Xia et al.",
    "Biskupovic et al. study online service selection and reselection in industrial cyber--physical systems~\\cite{biskupovic2025supervision}. Digital twins are reviewed as a means of testing smart manufacturing system designs before physical commissioning~\\cite{leng2021digitaltwin}. Xia et al.",
    "related leng")
related = replace_once(
    related,
    "Other studies examine large language model (LLM) agents, manufacturing skills, and natural-language machine interaction~\\cite{koehle2026llmdriven,lim2025llmenabled,zhao2026shopfloor,hofmann2025nlc}.",
    "Other studies examine LLM agents, manufacturing skills, and natural-language machine interaction~\\cite{koehle2026llmdriven,lim2025llmenabled,zhao2026shopfloor,hofmann2025nlc}; Lou et al. add retrieval-augmented generation and in-context learning to an LLM-based cognitive agent for self-aware manufacturing~\\cite{lou2025selfaware}.",
    "related lou")
related = replace_once(
    related,
    "PLC-side validation of OPC UA Methods~\\cite{graul2026aas}.",
    "PLC-side validation of OPC UA Methods~\\cite{graul2026aas}; Shi et al. build interoperable Asset Administration Shell information models with an LLM-based semantic search for quality control~\\cite{shi2024aas}.",
    "related shi")

# ---------------------------------------------------------------- system and mechanisms
system = read("system.tex")
system = replace_once(system, r"{resources/fig2.png}", r"{Figure_2.pdf}", "fig2 file")
system = replace_once(
    system,
    "In-flight exclusion of overlapping writes per node and process is not shown; equipment interlocks remain necessary.}",
    "In-flight exclusion of overlapping writes per node and process is not shown; equipment interlocks remain necessary. Redrawn as a vector diagram with the AI assistant Codex (GPT-6); the final figure was refined and verified by the authors.}",
    "fig2 caption")

closedloop = read("closedloop.tex")
closedloop = replace_once(closedloop, r"{resources/fig3.png}", r"{Figure_3.pdf}", "fig3 file")

mechanisms = read("mechanisms.tex")
mechanisms = replace_once(mechanisms, r"{resources/fig4-governed-flow.pdf}", r"{Figure_4.pdf}", "fig4 file")
mechanisms = replace_once(
    mechanisms,
    "Other applicable dispatch and authorization checks are omitted; bypassing approval does not bypass them.}",
    "Other applicable dispatch and authorization checks are omitted; bypassing approval does not bypass them. Drawn by a script written with the AI assistant Codex (GPT-6); the final figure was refined and verified by the authors.}",
    "fig4 caption")

modules = read("modules.tex")
modules = replace_once(modules, r"\input{sections/mechanisms}", mechanisms, "inline mechanisms")

# ---------------------------------------------------------------- evaluation
evaluation = read("evaluation.tex")
evaluation = replace_once(
    evaluation,
    "Table~\\ref{tab:selected-iae} reports per-scene medians and ranges for those nine blocks.",
    "Table~\\ref{tab:selected-iae} lists the per-block values and, for each scene, the median and range of the valid contrasts.",
    "iae table citation")

OLD_FIG5 = evaluation[evaluation.index("\\begin{figure*}[!t]\n\\centering\n\\includegraphics[width=\\textwidth]{resources/fig5.pdf}"):
                    evaluation.index("\\label{fig:optimization-trajectory}") + len("\\label{fig:optimization-trajectory}\n\\end{figure*}")]
NEW_FIG5 = r"""\begin{figure}[!t]
\centering
\includegraphics[width=\columnwidth]{Figure_5.pdf}
\caption{Recorded part-mass samples for the three valid injection scene--seed blocks over the nominal 180~s window; the shaded band is 32.15--32.85~g. Color distinguishes no-write from scripted runs, and line style identifies the seed. Sampling gaps beyond 1.5~s appear as breaks and isolated samples as dots; no smoothing is applied. Drawn by a script written with the AI assistant Codex (GPT-6); the final figure was refined and verified by the authors.}""" + "\n\\label{fig:optimization-trajectory}\n\\end{figure}"
assert evaluation.count(OLD_FIG5) == 1
evaluation = evaluation.replace(OLD_FIG5, NEW_FIG5)

OLD_TAB_IAE = evaluation[evaluation.index("\\begin{table}[!t]\n\\centering\n\\caption{Exploratory fixed-horizon simulator contrasts;"):
                         evaluation.index("\\label{tab:selected-iae}")]
OLD_TAB_IAE = OLD_TAB_IAE + evaluation[evaluation.index("\\label{tab:selected-iae}"):evaluation.index("\\end{table}", evaluation.index("\\label{tab:selected-iae}")) + len("\\end{table}")]
NEW_TAB_IAE = r"""\begin{table}[!t]
\centering
\caption{Per-block retained-window IAE in the later batch of 11 scene--seed blocks. IAE is the integrated absolute error to the target-center value over the retained samples, in the unit of each scene multiplied by seconds. $\Delta$IAE $=\mathrm{IAE}_{\mathrm{no\text{-}write}}-\mathrm{IAE}_{\mathrm{scripted}}$, so a positive value means lower error under the scripted policy. Invalid blocks are excluded from the contrasts and from the median and range. See the text for the selection and inference limits.}
\label{tab:selected-iae}
\footnotesize
\setlength{\tabcolsep}{3pt}
\begin{tabular}{@{}lrrrr@{}}
\toprule
Scene (unit of IAE) & Seed & No-write & Scripted & $\Delta$IAE \\
\midrule
Injection (g\,s) & 44 & 224.050 & 58.885 & 165.165 \\
 & 45 & 223.015 & 60.480 & 162.535 \\
 & 46 & 223.585 & 28.416 & 195.169 \\
\cmidrule(l){2-5}
\multicolumn{2}{@{}l}{\emph{Median (range), valid pairs}} & \multicolumn{3}{r@{}}{165.165 (162.535--195.169), 3/3} \\
\midrule
Wastewater ((mg/L)\,s) & 43 & 763.170 & 147.565 & 615.605 \\
 & 44 & 759.340 & 147.670 & 611.670 \\
 & 45 & \multicolumn{3}{l}{Invalid: 9-s no-write sampling gap} \\
 & 46 & 764.141 & 133.161 & 630.980 \\
\cmidrule(l){2-5}
\multicolumn{2}{@{}l}{\emph{Median (range), valid pairs}} & \multicolumn{3}{r@{}}{615.605 (611.670--630.980), 3/4} \\
\midrule
Annealing (HV\,s) & 43 & 9497.350 & 1567.150 & 7930.200 \\
 & 44 & 9481.900 & 1481.450 & 8000.450 \\
 & 45 & 9488.150 & 1404.000 & 8084.150 \\
 & 46 & \multicolumn{3}{l}{Invalid: 6-s no-write sampling gap} \\
\cmidrule(l){2-5}
\multicolumn{2}{@{}l}{\emph{Median (range), valid pairs}} & \multicolumn{3}{r@{}}{8000.450 (7930.200--8084.150), 3/4} \\
\bottomrule
\end{tabular}
\end{table}"""
evaluation = evaluation.replace(OLD_TAB_IAE, NEW_TAB_IAE)

PARA_START = "Fig.~\\ref{fig:optimization-trajectory}(a) shows the mass traces of the three valid injection blocks, and (b) tabulates their recorded setpoint requests."
PARA_END = "Fig.~\\ref{fig:optimization-trajectory}(c)--(e) compare IAE for the nine selected blocks by scene; Table~\\ref{tab:selected-iae} reports the contrasts."
old_para = evaluation[evaluation.index(PARA_START):evaluation.index(PARA_END) + len(PARA_END)]
new_para = replace_once(old_para, PARA_START,
                        "Fig.~\\ref{fig:optimization-trajectory} shows the mass traces of the three valid injection blocks, and Table~\\ref{tab:requests} lists their recorded setpoint requests.",
                        "trace sentence")
new_para = replace_once(new_para, "seed~46 added a further pressure request ($58\\rightarrow61.88$~bar) after its hold-time request.",
                        "seed~46 added a further pressure request after its hold-time request.", "seed 46 sentence")
new_para = replace_once(new_para, "The starting and requested values in Fig.~\\ref{fig:optimization-trajectory}(b) are script records",
                        "The starting and requested values in Table~\\ref{tab:requests} are script records", "requests table citation")
new_para = replace_once(new_para, " " + PARA_END, "", "remove panel reference")
NEW_TAB_REQ = r"""

\begin{table}[!t]
\centering
\caption{Recorded setpoint requests of the three valid injection blocks. Entries give the recorded value before and after each request; requests are listed in recorded order, not by timestamp. Hold pressure is in bar (1~bar $=$ 100~kPa) and hold time in seconds. These are script records, not independent simulator readbacks.}
\label{tab:requests}
\footnotesize
\setlength{\tabcolsep}{4pt}
\begin{tabular}{@{}lccc@{}}
\toprule
 & \multicolumn{3}{c}{Requests in recorded order} \\
\cmidrule(l){2-4}
Seed & \begin{tabular}[b]{@{}c@{}}1. Hold pressure\\(bar)\end{tabular} & \begin{tabular}[b]{@{}c@{}}2. Hold time\\(s)\end{tabular} & \begin{tabular}[b]{@{}c@{}}3. Hold pressure\\(bar)\end{tabular} \\
\midrule
44 & 45 $\rightarrow$ 58.31 & 6 $\rightarrow$ 10.67 & -- \\
45 & 45 $\rightarrow$ 58.51 & 6 $\rightarrow$ 10.45 & -- \\
46 & 45 $\rightarrow$ 57.97 & 6 $\rightarrow$ 10.85 & 58 $\rightarrow$ 61.88 \\
\bottomrule
\end{tabular}
\end{table}"""
evaluation = evaluation.replace(old_para, new_para + NEW_TAB_REQ)

evaluation = replace_once(
    evaluation,
    "Fig.~\\ref{fig:guard-approval-results}(a) labels them full guard, no window, no readback, and neither.",
    "Table~\\ref{tab:guard-counts} lists them as full guard, no window, no readback, and neither, with the response counts.",
    "guard table citation")
evaluation = replace_once(
    evaluation,
    "(Fig.~\\ref{fig:guard-approval-results}(b))", "(Fig.~\\ref{fig:guard-approval-results})", "approval figure citation")

OLD_FIG6_START = "\\begin{figure*}[!t]\n\\centering\n\\includegraphics[width=\\textwidth]{resources/fig6.pdf}"
OLD_FIG6_END = "\\label{fig:guard-approval-results}\n\\end{figure*}"
old_fig6 = evaluation[evaluation.index(OLD_FIG6_START):evaluation.index(OLD_FIG6_END) + len(OLD_FIG6_END)]
NEW_FIG6 = r"""\begin{table}[!t]
\centering
\caption{Guard-path comparison: counts of HTTP~400 / HTTP~200 responses for four guard configurations and four request classes, with three repetitions per configuration; the two counts in a cell sum to the class total. Process-window violations lie outside the configured limit window of Eq.~(\ref{eq:admission}) and inside the hard structural range, which remained active in every configuration. The specific violation values and boundary expectations differed across configurations, and the comparison produced no readback mismatch. HTTP~200 does not establish driver dispatch.}
\label{tab:guard-counts}
\footnotesize
\setlength{\tabcolsep}{3pt}
\begin{tabularx}{\columnwidth}{@{}>{\raggedright\arraybackslash}X *{4}{>{\centering\arraybackslash}p{0.155\columnwidth}}@{}}
\toprule
Guard configuration & \begin{tabular}[b]{@{}c@{}}Structural\\violations\end{tabular} & \begin{tabular}[b]{@{}c@{}}Window\\violations\end{tabular} & \begin{tabular}[b]{@{}c@{}}Legal\\values\end{tabular} & \begin{tabular}[b]{@{}c@{}}Boundary\\values\end{tabular} \\
\midrule
Full guard & 12 / 0 & 6 / 0 & 0 / 9 & 6 / 3 \\
No window & 12 / 0 & 0 / 6 & 0 / 9 & 0 / 9 \\
No readback & 12 / 0 & 6 / 0 & 0 / 9 & 6 / 3 \\
Neither & 12 / 0 & 0 / 6 & 0 / 9 & 0 / 9 \\
\bottomrule
\end{tabularx}
\end{table}

\begin{figure}[!t]
\centering
\includegraphics[width=\columnwidth]{Figure_6.pdf}
\caption{Recorded before and after simulated setpoints for four separate calls of the scripted approval route; open circles mark before and filled squares after. A scripted proxy supplied the approval decisions, and the bypass calls required no approval. The calls are not matched pairs. HTTP~200 does not establish driver dispatch. Drawn by a script written with the AI assistant Codex (GPT-6); the final figure was refined and verified by the authors.}""" + "\n\\label{fig:guard-approval-results}\n\\end{figure}"
evaluation = evaluation.replace(old_fig6, NEW_FIG6)

# ---------------------------------------------------------------- discussion
discussion = read("discussion.tex")
discussion = replace_once(
    discussion,
    "\\subsection{Threats to Validity and Open Issues}",
    "\\subsection{Implications for Practice}\n"
    "For practitioners who connect software agents to plant interfaces, the runtime suggests four rules. Bind the read path and the write path of a process variable separately, so that permission to observe a value never implies permission to change it. Resolve the admissible interval from the live production context whenever a request is dispatched, and repeat the check after an approval wait, because an approval covers a value, not the conditions under which it will be written; in the walk-through, the checks after approval caught a step-limit violation that the preflight had missed. Record the command receipt, the setpoint readback, and the later process measurement separately, each with a verification grade, so that a caller can tell an accepted request from a value that the device interface returned. Give the runtime the only write access to the plant that the agent needs by restricting write permission at the device or gateway, and route test and maintenance tools through the same checks where that is feasible, because an application layer binds only the callers that pass through it. These are application-level measures; they complement controller limits, gateway access control, and equipment interlocks and do not replace them. What a single request may do to a plant is thus bounded by configuration and by checks rather than left to the agent, in line with the value-driven rather than purely technology-driven view of industrial development associated with Industry~5.0~\\cite{xu2021industry}. The choice of node, objective, and sequence of requests still rests with the agent, and a sequence of admissible requests can move a setpoint within its interval.\n\n"
    "\\subsection{Threats to Validity and Open Issues}",
    "implications subsection")

body = "\n".join([intro, related, system, closedloop, modules, evaluation, discussion])
# The CAS class takes float options as key-value pairs: a bare "[t]" or "[!t]" leaves the float
# without a valid position ("No positions in optional float specifier") and defers it to the end.
body = re.sub(r"\\begin\{(figure|table)(\*?)\}\[!?\s*([tbph]+)\]", r"\\begin{\1\2}[pos=\3]", body)
assert not re.search(r"\\begin\{(?:figure|table)\*?\}\[(?!pos=)", body), "float without a pos= option"
# The P1-P5 list: the CAS list layout leaves too little room for labels of this width.
LIST_OPEN = "\\begin{itemize}\n\\item[\\textbf{P1}:]"
start = body.index(LIST_OPEN)
end = body.index("\\end{itemize}", start)
body = (body[:start]
        + "\\begin{list}{}{\\setlength{\\labelwidth}{2.3em}\\setlength{\\leftmargin}{2.8em}\\setlength{\\itemsep}{3pt}}\n"
        + "\\item[\\textbf{P1}:]" + body[start + len(LIST_OPEN):end] + "\\end{list}"
        + body[end + len("\\end{itemize}"):])
# CAS sets tables in a sans-serif face; the walk-through table then exceeds the column by a few points.
live = body.index("\\label{tab:live}")
body = body[:live] + body[live:].replace("\\setlength{\\tabcolsep}{4pt}", "\\setlength{\\tabcolsep}{3pt}", 1)
leftovers = re.findall(r"IEEEPARstart|\\IEEE|resources/|\\input\{|Sections?~[IVX]+\b|Fig\.~[0-9]|Table~[0-9]|Eq\.~\(\d", body)
assert not leftovers, f"IEEE-specific or hardcoded references remain: {leftovers}"
for label in ("fig:optimization-trajectory", "fig:guard-approval-results"):
    # The two figures are now single graphs; no panel letters may remain.
    assert not re.search(re.escape(r"\ref{" + label + r"}") + r"\s*\([a-e]\)", body), f"panel reference to {label} remains"

main = (source / "main.tex").read_text(encoding="utf-8")
title = re.search(r"\\title\{(.*?)\}\n", main, re.S).group(1).strip()
abstract = re.search(r"\\begin\{abstract\}\s*(.*?)\s*\\end\{abstract\}", main, re.S).group(1).strip()
keywords = ["Industrial agents", "Smart manufacturing", "Cyber-physical production systems",
            "Operator approval", "Write authorization", "Industrial communication protocols"]

preamble = r"""%!TEX TS-program = pdflatex
% Manuscript for the Journal of Manufacturing Systems (single-anonymized review).
% Elsevier CAS template, double-column class (els-cas-templates 2.4, the template the journal's
% Guide for Authors links to); compile with pdfLaTeX. Figure files Figure_1.pdf ... Figure_6.pdf
% must sit next to this file. The reference list is embedded (no BibTeX run needed).
\documentclass[a4paper,fleqn]{cas-dc}

% Numbered citations in square brackets, compressed as in the journal's reference examples.
\usepackage[numbers,square,sort&compress]{natbib}
\usepackage{algpseudocode}
\usepackage{tabularx}
\usepackage{url}
% xurl lets long identifiers break; the url package alone is enough to compile.
\IfFileExists{xurl.sty}{\usepackage{xurl}}{}
\usepackage{lineno}
\modulolinenumbers[5]
% Keep "Table 7" and "Section 6.4" on one line, and give LaTeX a little slack in narrow list columns.
\hyphenation{Table Tables Section Sections}
\emergencystretch 1.5em

\begin{document}
\let\WriteBookmarks\relax
\def\floatpagepagefraction{1}
\def\textpagefraction{.001}

\shorttitle{Governed setpoint operations for industrial agents}
\shortauthors{H. Zhang et al.}

\title[mode = title]{%%TITLE%%}

\author[1]{Haozheng Zhang}
\credit{Conceptualization, Methodology, Software, Validation, Investigation, Writing -- original draft}
\affiliation[1]{organization={Institute of Advanced Technology, University of Science and Technology of China},
            city={Hefei},
            postcode={230031},
            state={Anhui},
            country={China}}

\author[2]{Bo Fu}
\credit{Methodology, Validation, Writing -- review \& editing}
\affiliation[2]{organization={National Synchrotron Radiation Laboratory, State Key Laboratory of Advanced Glass Materials, Anhui Provincial Engineering Research Center for Advanced Functional Polymer Films, University of Science and Technology of China},
            city={Hefei},
            postcode={230029},
            state={Anhui},
            country={China}}

\author[2]{Liangbin Li}
\cormark[1]
\ead{lbli@ustc.edu.cn}
\credit{Supervision, Project administration, Funding acquisition}

\author[1]{Jungen Chen}
\cormark[1]
\ead{cjg18@mail.ustc.edu.cn}
\credit{Conceptualization, Supervision, Writing -- review \& editing}

\cortext[1]{Corresponding authors.}

\begin{abstract}
%%ABSTRACT%%
\end{abstract}

\begin{keywords}
%%KEYWORDS%%
\end{keywords}

\maketitle

\linenumbers

"""

back = r"""
% The CAS class prints the CRediT authorship contribution statement from the \credit entries above.
\printcredits

\section*{Declaration of competing interest}
The authors declare that they have no known competing financial interests or personal relationships that could have appeared to influence the work reported in this paper.

\section*{Funding}
%%FUNDING%%

\section*{Data availability}
Records of the live runtime walk-through reported in Section~\ref{sec:eval-live} are provided in Supplementary Data~S1; the underlying platform records (approval history, per-parameter results, write history, and sampled process series) are retained by the authors. The archived metrics of the exploratory contrasts (Table~\ref{tab:selected-iae}) were recomputed offline from the retained samples. The November experiments were not run under a complete, immutable service and simulator snapshot, so their underlying records cannot be shared in a form that would support independent reproduction; selected simulator records and run summaries are available on request. No data were collected from a physical plant.

\section*{Declaration of generative AI and AI-assisted technologies in the manuscript preparation process}
During the preparation of this work the authors used Codex (GPT-6) in order to assist with language polishing and typesetting, including the preparation of the \LaTeX\ source and the drafting of the figure scripts and the graphical abstract. The machine-row illustration in Fig.~\ref{fig:control-path} was generated with the text-to-image tool GPT-image2.6 and converted to vector form. After using this tool, the authors reviewed and edited the content as needed and take full responsibility for the content of the published article.

% Acknowledgements, if any, belong in a separate section directly before the reference list.
% Remove the angle brackets and keep this section only if there is something to acknowledge.
%\section*{Acknowledgements}
%%%ACK%%

%%BIBLIOGRAPHY%%

\end{document}
"""

funding = (r"[To be completed by the authors before submission: either ``This work was supported by [funding agency, grant number]'', "
           r"or ``This research did not receive any specific grant from funding agencies in the public, commercial, or not-for-profit sectors.'']")
ack = r"[To be completed by the authors, or delete this section.]"
assert "\t" not in funding + ack + preamble, "a tab character would mean a mangled LaTeX command"

bibliography = Path(sys.argv[4]) if len(sys.argv) > 4 else None
if bibliography:
    bib_block = bibliography.read_text(encoding="utf-8")
    # The class sets the reference list in 8 pt; \raggedright keeps long identifiers (arXiv ids, DOIs)
    # from leaving ragged justified lines in the narrow column.
    bib_block = re.sub(r"(\\begin\{thebibliography\}\{\d+\})", r"\1\n\\raggedright", bib_block, count=1)
else:
    bib_block = "\\bibliographystyle{elsarticle-num}\n\\bibliography{references}"

tex = (preamble.replace("%%TITLE%%", title).replace("%%ABSTRACT%%", abstract)
       .replace("%%KEYWORDS%%", " \\sep ".join(keywords)) + body
       + back.replace("%%FUNDING%%", funding).replace("%%ACK%%", ack).replace("%%BIBLIOGRAPHY%%", bib_block))
# Pure ASCII with LF line endings: Editorial Manager flattens folders and compiles the file itself.
assert tex.isascii(), "the source must be pure ASCII"
(out_dir / "Manuscript.tex").write_text(tex, encoding="utf-8", newline="\n")

for i in range(1, 7):
    shutil.copyfile(figure_dir / f"Figure_{i}.pdf", out_dir / f"Figure_{i}.pdf")

missing = re.findall(r"\\includegraphics\[[^\]]*\]\{([^}]+)\}", tex)
for name in missing:
    assert (out_dir / name).exists(), f"missing figure {name}"
print(f"wrote {out_dir / 'Manuscript.tex'} ({len(tex.splitlines())} lines); figures referenced: {missing}")
print("keywords:", keywords)
