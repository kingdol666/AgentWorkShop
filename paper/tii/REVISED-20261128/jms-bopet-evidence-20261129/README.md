# BOPET-1 regulation experiment — JMS evidence package

This folder is a **self-contained addition** to the JMS manuscript. It does not modify the
existing `journal-of-manufacturing-systems/` source or PDF. It contains:

- a new, insert-ready subsection (`manuscript/bopet-section.tex`);
- four journal figures with editable sources (`figures/`);
- the underlying plant-side and platform-side records (`data/`, `evidence/`);
- a full compiled preview (`manuscript/Manuscript-with-bopet.pdf`, 19 pages) with the new
  subsection already inserted before Section 7.

The demonstration is **simulation-in-the-loop**. The plant is an independently implemented
digital twin, not a physical line. The package is written so that the paper can claim the
former without implying the latter.

## 1. What the experiment shows

The BOPET-1 twin is a second plant-side implementation (separate codebase, own process model,
PLC scan layer, five protocol servers, write journal). The AgentWorkShop runtime was connected
from the delivered interface documentation only.

The regulation run starts at product P25 (25 µm), 300 m/min, pump 245 rpm, ADC target 25.0 µm,
control band 0.8 µm. A local HMI write raises the line speed to 320 m/min. Mass conservation
thins the film: the mean falls to 24.41 µm, below the 24.5 µm lower specification limit, and a
low-thickness alarm is active. The ADC trim is already at its +3 % limit and cannot recover the
target alone. The platform then writes the melt-pump setpoint from 245 to 261 rpm through its
governed write endpoint (readback-verified 261 rpm), and tightens the ADC control band from
0.8 to 0.5 µm in three 0.1 µm steps.

| Phase | Line / pump | Mean | 2σ | Throughput | Specific energy | Alarms |
|---|---|---|---|---|---|---|
| Baseline | 300 m/min / 245 rpm | 25.00 µm | 1.32 % | 4164 kg/h | 761.9 kWh/t | 0 |
| After speed step | 320 / 245 | 24.41 µm | 1.32 % | 4164 kg/h | 765.8 kWh/t | 1 |
| After pump write | 320 / 261 | 25.02 µm | 1.32 % | 4436 kg/h | 734.1 kWh/t | 0 |
| After band step | 320 / 261 | 25.00 µm | 1.10 % | 4436 kg/h | 734.4 kWh/t | 0 |

Final state: throughput +6.5 %, specific energy −3.6 %, cross-direction 2σ −16.7 %, 64-point
profile 24.77–25.42 µm, zero active alarms. The pump correction produces a transient overshoot
to 25.87 µm while the ADC integral unwinds; the section reports it rather than trimming it.

## 2. Cross-side evidence

- Plant-side journal: exactly **5 writes** (1 local HMI + 4 platform), all accepted.
- Platform ledger: **4 anchors**, one per platform write:
  `anc-07f6a94c` (pump 245→261), `anc-eb1e68eb` (0.8→0.7),
  `anc-7684992e` (0.7→0.6), `anc-975472ca` (0.6→0.5).
- Matching on tag, value and time bracket: **4/4**; plant received each write **1–3 ms**
  before the ledger row (median −2 ms). The HMI write is correctly plant-only.
- The pump write is `readback-verified`; the three MQTT writes are `transport-ack`;
  the later DAQ observation of 2σ is the effect evidence for the band writes.

See `data/reconciliation.csv`, `evidence/run-2026-11-28T18-51-46-212Z.json`, and
`drill/REPORT.md` in the twin repository.

## 3. What is new relative to the current manuscript

The current JMS manuscript has **no BOPET experiment and no BOPET figure**. Its Section 6 covers
PLC-simulator scene–protocol probes, an injection/wastewater/annealing contrast, a guard
ablation, an injection walk-through, an injection twin, and three LLM pilot episodes. This
package adds:

- Section 6.7 (`bopet-section.tex`), before Section 7;
- Figure 7 (testbed, draw.io), Figure 8 (sequence, draw.io), Figure 9 (process response),
  Figure 10 (quality outcome);
- Table 11 (phase summary);
- a full compiled preview at `manuscript/Manuscript-with-bopet.pdf`.

`AUDIT-current-paper.md` lists the gap analysis and the claims that must **not** be made.

## 4. How to insert into the manuscript

1. Copy `manuscript/Figure_7.pdf` … `Figure_10.pdf` next to the manuscript's `Figure_1.pdf` …
   `Figure_6.pdf`.
2. Insert `\input{bopet-section.tex}` immediately before `\section{Discussion}`.
3. Compile with `pdflatex` twice. The preview in this folder already does exactly that.
4. Optionally add the provenance-table row and threats sentence described in
   `manuscript/INSERT-INSTRUCTIONS.md`.
5. Do not overwrite the original `journal-of-manufacturing-systems/` folder. The full copy in
   `manuscript/Manuscript-with-bopet.tex` is the preview only.

## 5. How to edit the figures (secondary development)

**Figures 7 and 8 — native draw.io.**
Open `figures/figB1_system.drawio` or `figures/figB2_timeline.drawio` in the draw.io desktop or
web editor. Every box, arrow, colour and label is a native shape. Edit and re-export with:

```bash
DRAWIO="/c/Users/87287/AppData/Local/Programs/draw.io/draw.io.exe"
"$DRAWIO" -x -f pdf -o figures/figB1_system.pdf figures/figB1_system.drawio
"$DRAWIO" -x -f svg -o figures/figB1_system.svg figures/figB1_system.drawio
```

The generator `tools/make_drawio.py` is provided for reproducibility, but the `.drawio` files
are the masters; edit them directly, not the PDFs.

**Figures 9 and 10 — vector plots with data and script.**
`figures/figB3_response.svg` and `figures/figB4_quality.svg` are true vector figures with text
left as text. They can be edited in Adobe Illustrator or Inkscape. The underlying data are in
`data/experiment.csv` and `data/profiles.csv`; the plotting script is
`tools/make_figures.py`. Re-run:

```bash
python -I tools/make_figures.py
```

The PDFs are Type-42 vector PDFs; the SVGs keep editable text (`svg.fonttype = none`). This is
not an HTML-to-PDF conversion: the figures are drawn as vector primitives by a scientific
plotting library, and the schematics are native draw.io documents.

## 6. Data and evidence files

`CLAIMS.md` maps every number in the new subsection to its evidence file; use it when drafting or
answering reviewers.

| File | Content |
|---|---|
| `data/experiment.csv` | 390 plant samples at 0.5 s wall time (10 s process time at 20×), plus the platform DAQ samples |
| `data/profiles.csv` | 64-point cross-direction profiles at baseline, after the speed step, and at the final state |
| `data/writes.csv` | the 5 writes, with plant/HMI or platform side, acknowledgement grade and readback |
| `data/plant_journal.csv` | the plant-side write journal (source, peer address, protocol, prev→new, result) |
| `data/aw_ledger.csv` | the platform ledger anchors for the run window |
| `data/reconciliation.csv` | tag/value/time-bracket pairing of the two records |
| `data/summary.json` | headline phase values and run metadata |
| `evidence/` | raw run JSON/JSONL, onboarding and conformance logs, HS2 approval evidence, twin self-check logs |
| `screenshots/` | the twin UI at the final state (overview, quality, trend, records, HMI, segments) |

## 7. Limits (read before writing the paper)

- The plant is a **digital twin**, not a physical line and not hardware-in-the-loop.
- The process model is grey-box and uncalibrated; the measured effect is a model response.
- The run is a **single execution** without replication, randomization or a controller baseline.
- The corrective writes were issued through the platform's operator write endpoint, not by a
  language model. The agent-plus-approval path is evidenced separately by the HS2 smoke write.
- The V6 protected-line check remains **SKIP** because the isolated instance had no pre-existing
  protected line.
- This package does **not** close the physical-validation gap identified in the JMS review. It
  adds a second, independently implemented plant and a process-effect chain; it does not replace
  a hardware-in-the-loop or plant trial.

## 8. AI disclosure

The figure scripts and this text were prepared with AI assistance. The manuscript's existing
declaration names Codex (GPT-6); the new figure captions deliberately say "drawn in draw.io" or
"plotted from the retained records" without naming a tool. Before submission, align the global
AI declaration with the tool/version actually used for these figures, following the Elsevier
policy described in `JMS-CHECKLIST.md`.

## 9. Reproduce

```bash
# 1) figures (schematics + plots)
python -I tools/make_drawio.py
python -I tools/make_figures.py

# 2) data tables and reconciliation (requires the twin run in
#    D:/codes/ABO/bopet-line-twin/drill/experiment/out)
python -I tools/extract_data.py
python -I tools/reconcile_run.py

# 3) full preview
cd manuscript
pdflatex -interaction=nonstopmode Manuscript-with-bopet.tex
pdflatex -interaction=nonstopmode Manuscript-with-bopet.tex
```

Run `bash tools/build.sh` to execute the same sequence from the package root.
