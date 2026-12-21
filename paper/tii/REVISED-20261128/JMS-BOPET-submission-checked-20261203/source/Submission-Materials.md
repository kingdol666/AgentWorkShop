# Submission Materials

Text for the submission system. Title, abstract, and keywords match the manuscript.

**Article type**

Original research article. Select the applicable research article type shown in the portal.

**Title**

Production-aware admission and traceability for agent-initiated setpoint writes in manufacturing systems

**Abstract** (176 words)

We present a manufacturing runtime that connects production equipment through configured protocol drivers. The platform collects and stores process measurements; agents query permitted signals and propose typed setpoint changes. Before a driver sends a command, the runtime checks write authority, production limits, and any required approval. With step and timing guards suspended, operator-side HTTP probes at 55 endpoints in four simulated scenes returned 220 acceptances for in-range requests and 219 rejections for the hard-range violations sent. In a programmable logic controller simulator, four of nine requests stopped before dispatch, including three that had operator approval but failed step or cadence checks. All five dispatched requests had matching batch readbacks. In a scripted biaxially oriented polyethylene terephthalate film-line twin run, the journal recorded four platform writes: one pump write with a matching readback and three band writes with transport acknowledgment only. The nine-sample gauge means were 24.41 micrometers during the disturbance and 25.01 micrometers before the first band write. These results support request-level conformance and traceability in the tested simulations, not autonomous control or physical production performance.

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

1. Haozheng Zhang (given name Haozheng, family name Zhang), Institute of Advanced Technology, University of Science and Technology of China, 5089 Wangjiang West Road, Hefei, Anhui 230088, China; zhanghaozheng@mail.ustc.edu.cn
2. Jungen Chen, same affiliation as Haozheng Zhang; cjg18@mail.ustc.edu.cn
3. Yulei Liu (given name Yulei, family name Liu), same affiliation as Haozheng Zhang. CRediT roles: Conceptualization, Validation. The author instructs that the e-mail field be left blank. If Editorial Manager requires it, use the address confirmed by Yulei Liu.
4. Bo Fu, National Synchrotron Radiation Laboratory, State Key Laboratory of Advanced Glass Materials, Anhui Provincial Engineering Research Center for Advanced Functional Polymer Films, University of Science and Technology of China, 42 Hezuohua South Road, Hefei, Anhui 230029, China; bofu@mail.ustc.edu.cn
5. Liangbin Li, same affiliation as Bo Fu; lbli@ustc.edu.cn (sole corresponding author and Editorial Manager contact)

Haozheng Zhang may start the submission and upload files using his own Editorial Manager account. Before building the PDF, designate the registered Liangbin Li account as the sole corresponding author. Haozheng Zhang can then start the PDF build. Liangbin Li reviews and approves the PDF in his own account. [Elsevier approval process](https://www.elsevier.support/publishing/answer/how-can-i-approve-my-submission)

**Funding**

This work was supported by the 2026 Youth Innovation Fund (grant TD01126001Y) and by the Anhui Provincial Joint Fund through the project "Research on Key Equipment for Optical Film Production" (grant TD01123004Z). The funders provided financial support only. They had no role in study design, data collection, analysis or interpretation, manuscript preparation, or the decision to submit the article for publication.

**Submission and competing interests**

All five authors have approved this submission. The manuscript is not under consideration elsewhere. An earlier, unrefereed version of this manuscript is publicly archived as LaTeX source in the AgentWorkShop repository. The work has not appeared in a journal. [Earlier manuscript source](https://github.com/kingdol666/AgentWorkShop/blob/d6f507bb75920153c7dad28eb7eceeeeac13cf16/paper/tii/REVISED-20261128/JMS-BOPET-caption-only-review-20261202/source-files/Manuscript.tex) The current author version is also accessible in the project repository. [Current author version](https://github.com/kingdol666/AgentWorkShop/blob/main/paper/tii/REVISED-20261128/JMS-BOPET-submission-checked-20261203/upload/Manuscript-for-review.pdf)

The authors declare that they have no known competing financial interests or personal relationships that could have appeared to influence the work reported in this paper.

Yulei Liu helped define industrial requirements and evaluated the project deliverables as an industry expert from Hefei Lucky. Use Elsevier’s Declarations Tool to generate the uploadable Word file on behalf of all five authors. [Declarations Tool](https://declarations.elsevier.com/home)

**AI-use disclosure**

The authors used OpenAI Codex (GPT-6) for English-language editing, LaTeX typesetting, and figure scripts. ZCode (gpt-6.2-sol) assisted with figure layout. The authors used OpenAI GPT Image 2.6 via Garden for the BOPET equipment schematic in Fig. 1. The authors reviewed and edited the material and take full responsibility for the published article.

**Supplement and walk-through confirmation**

The earlier author confirmation covered Figures 1–8 and Supplementary Data S1–S3. The final author group has approved submission. Review the optional graphical abstract when checking the submission PDF. The S1 walk-through used console decisions as procedural inputs in a software test. The manuscript reports the runtime's behavior.

**Prior posting and software links**

If the portal asks about prior public posting or preprints, provide the earlier manuscript source link above and identify it as an unrefereed author draft archived in a software repository. The [project website](https://kingdol666.github.io/AgentWorkShop/) provides documentation. The manuscript's Data availability statement links the [AgentWorkShop repository's analysis directory](https://github.com/kingdol666/AgentWorkShop/tree/main/bench/result). The analysis inputs are in bench/result/data/ and are supplied as Supplementary Data S1–S3.

**Submission entrance**

https://submit.elsevier.com/SMEJMS (the link given in the journal's Guide for Authors).
