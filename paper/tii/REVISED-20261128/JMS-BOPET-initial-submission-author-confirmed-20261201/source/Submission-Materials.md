# Submission Materials

Text for the submission system. Title, abstract, and keywords match the manuscript.

**Article type**

Technical Paper (research article)

**Title**

Production-aware admission and traceability for agent-initiated setpoint writes in manufacturing systems

**Abstract** (192 words)

When a manufacturing agent proposes a setpoint change, the runtime must decide whether the agent may write to that device and whether the change is admissible for the current product and recipe. We present a configuration-driven runtime that resolves separate acquisition and control mappings, checks write authority and route-specific operating limits, and records the command outcome, setpoint readback, and process measurements separately. In benchmark-mode probes across 55 configured endpoints in four simulated scenes, all 220 admissible requests and 219 collected structural-violation requests returned the responses expected from the same configuration. In an operator walk-through on a programmable logic controller simulator, four of nine requests stopped before dispatch. Three had operator approval but failed a step or cadence check. The five dispatched requests had matching batch readbacks. In a scripted run on a biaxially oriented polyethylene terephthalate film-line twin, the twin journal recorded four platform writes. The platform obtained a matching pump-speed readback and transport acknowledgments for the other three writes. Separate gauge windows averaged 24.41 micrometers during the disturbance and 25.01 micrometers after the pump write, before the later band adjustments. The results describe request handling and traceability in the tested simulations.

**Keywords**

Industrial agents; Cyber-physical production systems; Setpoint writes; Operator approval; Write authorization; Process monitoring

**Descriptions of Supplementary Data S1, S2, and S3**

Supplementary Data S1. Nine requests from a live-runtime walk-through with an injection-molding simulator (Section 6.4). The event CSV lists outcomes, available identifiers, and five matching batch readbacks. A second CSV provides 24 acquisition buckets for six part-mass means, including a window around a refused request. The README explains why readback is not applicable for four requests and why three event-specific mass windows are not available.

Supplementary Data S2. One scripted regulation run on the independently developed BOPET film-line twin (Section 6.7). The four files provide the sampled time series (439 rows), the reconciliation of five write events, cross-web thickness profiles (512 rows), and a data dictionary. The twin journal corroborated all four platform writes and supplies the record of the local line-speed step. The melt-pump write had matching platform readback.

Supplementary Data S3 (`Data_S3_earlier_simulator_records.zip`). Selected archived probes, guard, authorization and approval fixtures, fixed-horizon pairs, injection requests, and LLM pilot outcomes (Sections 6.1–6.3 and 6.6). The archive includes 549 probe outcomes across two batches, 24 per-arm metric records and 4,292 sample rows, a data dictionary with the IAE calculation, and source-member checksums.

**Captions for the individual supplementary uploads**

| File | Caption |
| --- | --- |
| `Data_S1_walkthrough_records.csv` | Nine live-runtime walk-through events with requests, approval outcomes, and available batch readbacks and part-mass means. |
| `Data_S1_part_mass_windows.csv` | Twenty-four acquisition buckets used to calculate the six reported walk-through part-mass means. |
| `Data_S1_README.txt` | Data dictionary for the walk-through event and acquisition-bucket tables. |
| `Data_S2_regulation_run_samples.csv` | The 439 time-stamped samples from the scripted regulation run on the BOPET film-line twin. |
| `Data_S2_write_ledgers.csv` | Five write events reconciled against the twin journal and available platform ledger records. |
| `Data_S2_cross_web_profiles.csv` | Baseline, disturbance, recovery and final cross-web profiles, with 64 points per snapshot or window mean. |
| `Data_S2_README.txt` | Data dictionary, analysis windows and time bases for the film-line twin files. |
| `Data_S3_earlier_simulator_records.zip` | Selected early simulator and mock records, calculation notes and source-member checksums. |

**Authors, in the order to be entered**

1. Haozheng Zhang (given name Haozheng, family name Zhang), Institute of Advanced Technology, University of Science and Technology of China, Hefei, Anhui 230031, China; zhanghaozheng@mail.ustc.edu.cn
2. Bo Fu, National Synchrotron Radiation Laboratory, State Key Laboratory of Advanced Glass Materials, Anhui Provincial Engineering Research Center for Advanced Functional Polymer Films, University of Science and Technology of China, Hefei, Anhui 230029, China; bofu@mail.ustc.edu.cn
3. Liangbin Li, affiliation as author 2; lbli@ustc.edu.cn (primary corresponding author and Editorial Manager contact)
4. Jungen Chen, affiliation as author 1; cjg18@mail.ustc.edu.cn (co-corresponding author in the manuscript)

Haozheng Zhang may start the submission and upload files using his own Editorial Manager account. Before building the PDF, designate the registered Liangbin Li account as the corresponding author. Haozheng Zhang can then start the PDF build. Liangbin Li reviews and approves the PDF in his own account. The manuscript also lists Jungen Chen as a co-corresponding author. [Elsevier approval process](https://www.elsevier.support/publishing/answer/how-can-i-approve-my-submission)

**Funding**

This work was supported by the 2026 Youth Innovation Fund (grant TD01126001Y) and by the Anhui Provincial Joint Fund through the project "Research on Key Equipment for Optical Film Production" (grant TD01123004Z). The funders provided financial support only. They had no role in study design, data collection, analysis or interpretation, manuscript preparation, or the decision to submit the article for publication.

**Submission and competing interests**

All authors approved the final manuscript and agreed to its submission to the Journal of Manufacturing Systems. The manuscript has not been published or made publicly available and is not under consideration elsewhere.

The authors declare that they have no known competing financial interests or personal relationships that could have appeared to influence the work reported in this paper.

**AI-use disclosure**

OpenAI Codex (GPT-6) assisted with English-language editing, LaTeX layout, and diagram and plotting scripts (Figs. 4, 5, and 6). Codex also helped reconstruct two schematic insets as vectors in Fig. 2 and edit four labels in Fig. 3. ZCode (gpt-6.2-sol) assisted with editorial review and the draw.io composition of Figs. 1 and 7. The conceptual equipment illustration in Fig. 1 was generated with OpenAI GPT Image 2.6 (gpt-image-2.6) via Garden. The authors reviewed the AI-assisted content, made revisions where needed, and accept responsibility for the manuscript and its figures.

**Supplement and walk-through confirmation**

The authors approved sharing the figures and Supplementary Data S1–S3. The S1 walk-through used console decisions as procedural inputs in a software test. The manuscript reports the runtime's behavior.

**Submission entrance**

https://submit.elsevier.com/SMEJMS (the link given in the journal's Guide for Authors).
