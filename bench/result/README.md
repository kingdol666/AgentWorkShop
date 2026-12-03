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

The pipeline checks the integration and preset records, the protocol probes, the fixed-horizon IAE and request records, the guard and approval fixtures, the PLC-simulator walk-through, the injection-twin demonstration, the LLM pilot traces, and the BOPET film-line results. The reports link the original records and identify when evidence was retained only as an extract or summary. The injection-twin demonstration preserves the two baseline values reported in the manuscript, with their respective sources.

The pipeline reproduces the analysis of the retained observations. An exact end-to-end rerun of early experiments requires the original service and simulator snapshots, and an exact rerun of the LLM pilots requires the served model snapshot. Those snapshots are unavailable.
