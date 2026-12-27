# JMS experiment data and results

This directory accompanies *Production-aware admission and traceability for agent-initiated setpoint writes in manufacturing systems*.

- [Results in Markdown](report.md) and [results in HTML](report.html) are generated from the same calculations.
- [Data](data/) contains the eight files supplied as Supplementary Data S1–S3. [SHA256SUMS](data/SHA256SUMS) identifies their exact submission bytes.
- [Manuscript](../../paper/tii/REVISED-20261128/JMS-BOPET-submission-checked-20261203/upload/Manuscript-for-review.pdf) provides the authoritative captions, evaluation, and tables.

## Reproduce from a repository checkout

Run from the repository root using Python 3.11 or newer. The scripts use the standard library and read archived data offline.

```sh
python -B bench/result/scripts/reproduce.py
python -B bench/result/scripts/reproduce.py --check
```

The first command recomputes both reports after validating input checksums and matching the computed values to the manuscript. The second also compares both rebuilt reports with the saved versions. For an edited manuscript, pass its LaTeX path using `--manuscript`.

The pipeline checks the integration and preset records, protocol probes, fixed-horizon IAE, scripted injection requests, guard and approval fixtures, PLC-simulator walk-through, injection-twin demonstration, LLM pilot traces, and BOPET film-line results. It identifies manuscript tables by topic and stable LaTeX labels, not by table number. The reports link original records and identify when evidence was retained only as an extract or summary. The separate injection-twin demonstration preserves the two baseline values reported in the manuscript, with their respective sources.

The seven scripted injection requests are checked without a manuscript table. The checker validates the saved order, signals, starting and requested values, part masses, and provenance against a reference ledger pinned to the three original later-batch C1 mission logs. It also checks the three baselines against the retained C1 arm metrics and the manuscript's baseline and final mass series. If the historical `Supporting-Evidence-S7.zip` is present at its repository path, the checker also verifies the three original members' hashes and trajectories. For a local copy elsewhere, pass `--s3-source PATH` with `--check`. The mission logs are not independent device readback evidence.

The pipeline reproduces the analysis of the retained observations. An exact end-to-end rerun of early experiments requires the original service and simulator snapshots, and an exact rerun of the LLM pilots requires the served model snapshot. Those snapshots are unavailable.
