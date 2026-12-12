"""Verify the JMS results against archived observations and render both reports."""

import argparse
import csv
from datetime import datetime
from hashlib import sha256
from html import escape
import json
from pathlib import Path
import re
import sys
from urllib.parse import quote
from zipfile import BadZipFile

import jms_s1_s3
import jms_s2


RESULT = Path(__file__).resolve().parents[1]
REPO = RESULT.parents[1]
DATA = RESULT / "data"
PAPER = Path("paper/tii/REVISED-20261128/JMS-BOPET-submission-checked-20261203")
MANUSCRIPT = PAPER / "source-files/Manuscript.tex"
FIGURES = PAPER / "upload/Manuscript-for-review.pdf"
INTEGRATION = Path("bench/reports-archive/2026-11-01-perfect")
INJECTION_TWIN = Path("docs/audit/evidence/2026-11-03-full-acceptance-v094")
WALKTHROUGH = Path("paper/tii/TII-SUBMISSION-FINAL-20261123/supplementary/live-runtime-20261124/evidence")
BOPET = Path("paper/tii/REVISED-20261128/JMS-BOPET-initial-submission-author-confirmed-20261201")
BOPET_RUN = "run-2026-11-29T06-11-15-360Z"
ONBOARDING = Path("paper/tii/REVISED-20261128/jms-bopet-evidence-20261129/evidence/provision-summary.json")

DATA_FILES = {
    "Data_S1_walkthrough_records.csv": "Nine PLC-simulator requests and returned evidence",
    "Data_S1_part_mass_windows.csv": "Retained acquisition buckets and part-mass inputs",
    "Data_S1_README.txt": "Walk-through data dictionary",
    "Data_S2_regulation_run_samples.csv": "BOPET twin sampled process series",
    "Data_S2_write_ledgers.csv": "Reconciled twin and platform write clocks",
    "Data_S2_cross_web_profiles.csv": "Cross-web profile snapshots and window averages",
    "Data_S2_README.txt": "BOPET data dictionary and window bounds",
    "Data_S3_earlier_simulator_records.zip": "Probe outcomes, IAE samples and metrics, guard and approval fixtures, injection requests, and LLM pilot records",
}
TITLE = "JMS experiment results and reproduction"
INTRO = (
    "Results follow the study selection rules and precision in the JMS manuscript. "
    "The offline pipeline verifies the eight submission data files by SHA-256, recalculates "
    "results from archived observations, and checks them against the manuscript. "
    "Process observations come from simulation. Some historical service, simulator, and "
    "model snapshots are unavailable for end-to-end reruns."
)
COMMAND = "python -B bench/result/scripts/reproduce.py --check"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_json(path):
    return json.loads((REPO / path).read_text(encoding="utf-8-sig"))


def verify_data():
    entries = {}
    for line in (DATA / "SHA256SUMS").read_text(encoding="ascii").splitlines():
        checksum, name = line.split("  ", 1)
        require(name in DATA_FILES and name not in entries, f"Unexpected checksum entry: {name}")
        entries[name] = checksum
    require(set(entries) == set(DATA_FILES), "Missing checksum entries")
    require({p.name for p in DATA.glob("Data_S*")} == set(DATA_FILES), "Unexpected supplement inventory")
    for name, checksum in entries.items():
        require(sha256((DATA / name).read_bytes()).hexdigest() == checksum, f"Checksum mismatch: {name}")


def table(title, columns, rows):
    return {"title": title, "columns": columns, "rows": rows}


def section(title, notes, *tables):
    return {"title": title, "notes": notes, "tables": tables}


def verify_manuscript(text, *values):
    normalized = " ".join(text.split())
    for value in values:
        require(value in normalized, f"Manuscript text disagrees with the archived result: {value}")


def integration_result(manuscript):
    rows = []
    for run_name in ("pipeline-A", "pipeline-B"):
        event = read_json(INTEGRATION / run_name / "run.json")
        checks, phases, lines = event["checks"], event["phases"], event["lines"]
        verified = sum(item["status"] == "pass" for item in checks)
        require(len(checks) == verified == 77 and len(phases) == 17
                and all(item["status"] == "pass" for item in phases),
                f"Unexpected integration outcome: {run_name}")
        protocols = {line["protocol"] for line in lines}
        satellites = [line["protocol"] for line in lines if line["satellite"]]
        require(protocols == {"modbus-tcp", "modbus-rtu", "opcua", "mqtt", "http"}
                and satellites == ["modbus-rtu"] and len(lines) == 5,
                f"Unexpected protocol coverage: {run_name}")
        preset = event["portability"]["agg"]
        require(event["env"]["seed"] == 42 and preset["devices"] == 5
                and preset["f5Rejected"] == preset["f5Total"] == 9,
                f"Unexpected seed or portability results: {run_name}")
        rows.append([event["env"]["runId"], event["env"]["seed"], len(phases), verified,
                     len(protocols), len(lines) - len(satellites), preset["devices"],
                     f'{preset["f5Rejected"]}/{preset["f5Total"]}'])
    verify_manuscript(manuscript, "same seed (42)", "77 assertions across 17 phases",
                      "four write-capable lines and a Modbus RTU acquisition-only satellite",
                      "five endpoint types and rejected nine selected negative probes")
    return section("Cast-film integration and preset checks (Section 6.1)", [
        "Both archived runs used the same seed. The Modbus RTU satellite was acquisition-only. "
        "Portability checks use the separate film-line preset.",
    ], table("Archived integration outcomes",
             ["Run", "Seed", "Phases", "Passed checks", "Acquisition protocols",
              "Writable lines", "Preset endpoint types", "Preset negative probes rejected"],
             rows))


def injection_twin_result(manuscript):
    run = read_json(INJECTION_TWIN / "real-scenario-optimization.json")
    archived_report = (REPO / INJECTION_TWIN / "REPORT.md").read_text(encoding="utf-8-sig")
    baseline = f'{run["baseline"]["weight"]:.3f}'
    report_baseline = re.search(r"基线\(SP=50\).*?\*\*(\d+\.\d+)g\*\*", archived_report)
    before = run["ledger"][-1]["to"]
    dispatched, readback = run["dispatch"]["targetSp"], run["dispatch"]["readback"]
    final = f'{run["final"]["weight"]:.3f}'
    require(run["scope"]["realPlant"] is False and report_baseline is not None
            and before == 60 and dispatched == readback == 63.7
            and baseline == "31.503" and report_baseline[1] == "31.508" and final == "32.224",
            "The injection-twin demo does not match the archived values")
    require("派发后等 60s,取最近 3 个 15s 桶" in archived_report,
            "The injection-twin report no longer describes the retained averaging window")
    verify_manuscript(manuscript, "60 to 63.7~bar", "a 60-s wait", "three 15-s acquisition buckets",
                      f"{final}~g", f"{baseline}~g", f"{report_baseline[1]}~g")
    return section("Injection-twin demonstration (Section 6.5)", [
        "The structured summary and narrative report preserve two different baseline values, as disclosed "
        "in the paper. The raw three-sample observation window and deployed runtime snapshot were unavailable. "
        "The baseline discrepancy precludes an effect estimate.",
    ], table("Reported values in the two historical records",
             ["Pre-dispatch setpoint (bar)", "Dispatched setpoint (bar)", "Matching readback (bar)",
              "Structured baseline (g)", "Narrative baseline (g)", "Later mean (g)"],
             [[before, dispatched, readback, baseline, report_baseline[1], final]]))


def retained_context(manuscript):
    seed = read_json(WALKTHROUGH / "seed.json")
    nodes = len(seed["nodes"])
    daq = len(seed["daqNodes"])
    protocols = {device["protocol"] for device in seed["simulatorDevices"] if device["running"]}
    require((nodes, daq, len(protocols)) == (11, 14, 5) and "recipeId" in seed["entities"],
            "PLC walk-through configuration does not match the retained seed")
    verify_manuscript(manuscript, "one line, eleven writable endpoints, fourteen acquisition nodes, and one recipe")

    provisioned = read_json(ONBOARDING)
    raw_run = read_json(BOPET / "evidence" / BOPET_RUN / f"{BOPET_RUN}.json")
    summary = read_json(BOPET / "data/summary.json")
    low_alarm, = raw_run["baselines"]["disturbed"]["alarms"]
    require((len(provisioned["dcw"]), len(provisioned["daq"])) == (46, 196), "BOPET onboarding counts differ")
    with (DATA / "Data_S2_regulation_run_samples.csv").open(encoding="utf-8-sig", newline="") as stream:
        first_sample = next(csv.DictReader(stream))
    with (DATA / "Data_S2_write_ledgers.csv").open(encoding="utf-8-sig", newline="") as stream:
        pump = next(row for row in csv.DictReader(stream) if row["event_id"] == "W2")
    time_zero = datetime.fromisoformat(first_sample["iso"])
    card = summary["card"]
    card_elapsed = (datetime.fromisoformat(card["createdAt"]) - time_zero).total_seconds()
    delay = f'{float(pump["twin_journal_wall_s"]) - card_elapsed:.1f}'
    require(low_alarm["limit"] == 24.4 and delay == "6.0" and card["id"] == pump["approval_card"]
            and all(value in summary["pump_result_text"] for value in ("rr-6a3dba24", "回读=261")),
            "BOPET alarm or approval evidence differs")
    verify_manuscript(manuscript, "provisioned 46 control nodes, 196 acquisition nodes, and a 46-parameter recipe",
                      "threshold 24.4", f"the pump write {delay}~s after", card["id"], "rr-6a3dba24")
    return section("Run configuration and retained metadata (Sections 6.4 and 6.7)", [
        "BOPET onboarding and the formal regulation run were separate activities. "
        "The twin inventory of 252 points on eight nodes, 51 writable setpoints, and 39 control loops "
        "is reported from the separately maintained twin documentation.",
    ], table("Checks from retained source records", ["Evidence", "Result"], [
        ["PLC simulator configuration", f"{nodes} writable endpoints, {daq} acquisition nodes, {len(protocols)} protocols"],
        ["BOPET onboarding", "46 control nodes and 196 acquisition nodes"],
        ["BOPET twin low-thickness alarm threshold", f'{low_alarm["limit"]:.1f} µm'],
        ["BOPET card creation to twin journal write", f"{delay} s"],
        ["BOPET pump batch", "rr-6a3dba24, 261 rpm readback"],
    ]))


def data_links():
    return [(name, f"data/{name}", description) for name, description in DATA_FILES.items()]


def source_links():
    return [
        ("JMS manuscript source", MANUSCRIPT, "Evaluation, figure captions, and tables."),
        ("JMS manuscript PDF", FIGURES, "Reference PDF for the checked numbers."),
        ("Integration run A", INTEGRATION / "pipeline-A/run.json", "Integration and portability record."),
        ("Integration run B", INTEGRATION / "pipeline-B/run.json", "Same-seed integration and portability record."),
        ("November 1 scene-protocol probes", INTEGRATION / "scenario-protocol-probes.csv", "Source archive for the configured scene–protocol probe matrix."),
        ("PLC walk-through raw evidence", WALKTHROUGH, "Seed, invocation, approval, and acquisition records underlying S1."),
        ("BOPET run evidence", BOPET / "evidence" / BOPET_RUN, "Exact November 29 capture, time-series and ledger source for S2."),
        ("BOPET case analysis summary", BOPET / "data/summary.json", "Approval-card clock, batch confirmation, and window definitions."),
        ("BOPET onboarding record", ONBOARDING, "Separate onboarding artifact for provisioned node counts."),
        ("Injection-twin structured record", INJECTION_TWIN / "real-scenario-optimization.json", "Baseline 31.503 g."),
        ("Injection-twin narrative report", INJECTION_TWIN / "REPORT.md", "Baseline 31.508 g."),
    ]


def repository_url(path):
    # Report files live at bench/result in repo and links also work offline.
    return "../../" + quote(path.as_posix())


def md_cell(value):
    return str(value).replace("|", r"\|").replace("\n", " ")


def markdown(sections):
    lines = [f"# {TITLE}", "", INTRO, "", f"`{COMMAND}`", "", "## Analysis inputs", ""]
    lines += [f"- [{name}]({url}) · {desc}" for name, url, desc in data_links()]
    lines += ["", "## Original evidence locations", ""]
    lines += [f"- [{name}]({repository_url(path)}) · {desc}" for name, path, desc in source_links()]
    lines += ["", S3_ORIGINS, ""]
    for block in sections:
        lines += [f"## {block['title']}", ""]
        for note in block["notes"]:
            lines += [note, ""]
        for result in block["tables"]:
            lines += [f"### {result['title']}", "",
                      "| " + " | ".join(map(md_cell, result["columns"])) + " |",
                      "| " + " | ".join("---" for _ in result["columns"]) + " |"]
            lines += ["| " + " | ".join(map(md_cell, row)) + " |" for row in result["rows"]]
            lines.append("")
    return "\n".join(lines)


S3_ORIGINS = (
    "S3 includes source-member checksums. The earlier-run and agent-pilot records originate in "
    f"{jms_s1_s3.S3_SOURCE.as_posix()}. The November 5 probe source is inside its nested "
    "07-source-archives/S7-followup.zip. S3 provides selected extracts; the scripted injection "
    "rows are checked against a pinned reference ledger even when the historical ZIP is absent. "
    "Use --s3-source PATH to check the three original mission members from a separate local copy."
)


def link_item(label, url, text):
    return f'<li><a href="{escape(url)}">{escape(label)}</a> · {escape(text)}</li>'


def html_table(result):
    headers = "".join(f'<th scope="col">{escape(str(value))}</th>' for value in result["columns"])
    rows = []
    for row in result["rows"]:
        require(len(row) == len(result["columns"]), f"Malformed table: {result['title']}")
        cells = "".join(f"<td>{escape(str(value))}</td>" for value in row)
        rows.append(f"<tr>{cells}</tr>")
    return (f'<div class="table"><table><caption>{escape(result["title"])}</caption>'
            f"<thead><tr>{headers}</tr></thead><tbody>{''.join(rows)}</tbody></table></div>")


def html(sections):
    parts = [f"""<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{TITLE}</title>
<style>
body{{font:16px/1.55 system-ui,sans-serif;margin:0;color:#172638;background:#f1f4f7}}
main{{max-width:76rem;margin:auto;padding:clamp(1rem,4vw,3rem)}}
header{{border-top:4px solid #216970;padding-top:1rem}}
section{{margin-block:1.35rem;padding:1.2rem;background:white;border:1px solid #d4dde6}}
h1{{margin:0;font-size:clamp(1.7rem,4vw,2.7rem);line-height:1.15}}
h2{{margin-top:0;font-size:1.25rem}} a{{color:#135969}} li{{margin-block:.3rem}}
code{{overflow-wrap:anywhere}} .table{{overflow-x:auto;margin:1rem 0}}
table{{width:100%;border-collapse:collapse;font-size:.92rem;font-variant-numeric:tabular-nums}}
caption{{text-align:left;font-weight:650;padding:.35rem 0}}
th,td{{text-align:left;padding:.45rem .65rem;border-bottom:1px solid #d4dde6;vertical-align:top}}
thead{{background:#e9f1f4}} tr:nth-child(even){{background:#f6f8fa}}
</style>
<main><header><h1>{TITLE}</h1><p>{INTRO}</p><p><code>{COMMAND}</code></p></header>"""]
    parts.append("<section><h2>Analysis inputs</h2><ul>")
    parts.extend(link_item(name, url, desc) for name, url, desc in data_links())
    parts.append("</ul></section><section><h2>Original evidence locations</h2><ul>")
    parts.extend(link_item(name, repository_url(path), desc) for name, path, desc in source_links())
    parts.append(f"</ul><p>{escape(S3_ORIGINS)}</p></section>")
    for block in sections:
        parts.append(f"<section><h2>{escape(block['title'])}</h2>")
        parts.extend(f"<p>{escape(note)}</p>" for note in block["notes"])
        parts.extend(map(html_table, block["tables"]))
        parts.append("</section>")
    return "\n".join([*parts, "</main></html>", ""])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manuscript", type=Path, default=REPO / MANUSCRIPT)
    parser.add_argument("--check", action="store_true", help="verify committed reports without rewriting")
    parser.add_argument("--s3-source", type=Path, help="local historical ZIP for direct S3 mission verification")
    args = parser.parse_args()

    verify_data()
    manuscript = args.manuscript.read_text(encoding="utf-8-sig")
    source = args.s3_source
    default_source = REPO / jms_s1_s3.S3_SOURCE
    if source is None and default_source.exists():
        source = default_source
    s1_s3 = jms_s1_s3.analyze(DATA, manuscript, s3_source=source)
    sections = [integration_result(manuscript), *s1_s3[:-1], injection_twin_result(manuscript),
                s1_s3[-1], *jms_s2.analyze(DATA, manuscript), retained_context(manuscript)]
    outputs = {"report.md": markdown(sections), "report.html": html(sections)}
    for name, content in outputs.items():
        path = RESULT / name
        if args.check:
            require(path.read_text(encoding="utf-8") == content, f"{name} does not match the rebuilt report")
        else:
            path.write_text(content, encoding="utf-8", newline="\n")
    print(f"Verified {len(DATA_FILES)} supplements, {len(sections)} result sections, and {len(outputs)} reports.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, AssertionError, KeyError, BadZipFile) as exc:
        print(f"JMS reproduction failed: {exc}", file=sys.stderr)
        sys.exit(1)
