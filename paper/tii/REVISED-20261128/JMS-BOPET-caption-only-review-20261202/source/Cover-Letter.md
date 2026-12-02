# Cover Letter

December 2, 2026

Dear Editors,

Please consider “Production-aware admission and traceability for agent-initiated setpoint writes in manufacturing systems” by Haozheng Zhang, Bo Fu, Liangbin Li, and Jungen Chen as a Technical Paper for the *Journal of Manufacturing Systems*.

Operator approval for a setpoint change does not by itself resolve whether a write may be dispatched. We implemented a runtime that resolves the target, checks the caller’s authority and applicable production limits, and records the dispatch outcome, any readback, and later process measurements separately.

Operator-side probes across 55 writable endpoints and five protocols returned the expected responses for all 220 admissible and 219 collected out-of-range requests in simulation. In a separate programmable logic controller simulator walk-through, four of nine requests stopped before dispatch. Three had operator approval and failed step or cadence checks. The five dispatched requests returned matching batch readbacks.

In the BOPET film-line case, the twin journal corroborated four platform writes in a scripted run. The pump write had a matching setpoint readback and the three later die-control band writes had transport acknowledgments. A separate gauge window recorded the simulated film response.

The supplements provide the archived probes, walk-through events, twin time series, and write ledgers.

All authors approved the final manuscript and agreed to its submission to the Journal of Manufacturing Systems. The manuscript has not been published or made publicly available and is not under consideration elsewhere.

This work was supported by the 2026 Youth Innovation Fund (grant TD01126001Y) and by the Anhui Provincial Joint Fund through the project "Research on Key Equipment for Optical Film Production" (grant TD01123004Z). The funders provided financial support only. They had no role in study design, data collection, analysis or interpretation, manuscript preparation, or the decision to submit the article for publication. The authors declare that they have no known competing financial interests or personal relationships that could have appeared to influence the work reported in this paper.

Thank you for considering this manuscript.

Yours sincerely,

Liangbin Li, primary corresponding author, on behalf of all authors

Liangbin Li · National Synchrotron Radiation Laboratory, University of Science and Technology of China · lbli@ustc.edu.cn
