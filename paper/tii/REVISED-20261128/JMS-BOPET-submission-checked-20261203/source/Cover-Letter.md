# Cover Letter

December 3, 2026

Dear Editors,

Please consider “Production-aware admission and traceability for agent-initiated setpoint writes in manufacturing systems” by Haozheng Zhang, Jungen Chen, Yulei Liu, Bo Fu, and Liangbin Li as an original research article for the *Journal of Manufacturing Systems*.

We implemented a manufacturing runtime that verifies write authority and production limits before dispatching an agent-proposed setpoint. It records dispatch, readback, and subsequent process measurements separately.

In operator-side HTTP probes run in benchmark mode, with step and timing guards suspended, 220 in-range and 219 collected out-of-range probes returned the configured responses across 55 writable endpoints and five protocols in simulation. In a separate programmable logic controller simulator walk-through, four of nine requests stopped before dispatch. Three had operator approval but failed step or cadence checks. The five dispatched requests returned matching batch readbacks.

In the BOPET film-line case, the twin journal corroborated four platform writes in a scripted run. The pump write had a matching setpoint readback and the three later die-control band writes had transport acknowledgments. A separate gauge window recorded the simulated film response.

The supplements provide the archived probes, walk-through events, twin time series, and write ledgers. The evaluation addresses request-level conformance and traceability in simulation.

All five authors have approved this submission. The manuscript is not under consideration elsewhere. An earlier, unrefereed version of this manuscript is publicly archived as LaTeX source in the AgentWorkShop repository. The work has not appeared in a journal. [Earlier manuscript source](https://github.com/kingdol666/AgentWorkShop/blob/d6f507bb75920153c7dad28eb7eceeeeac13cf16/paper/tii/REVISED-20261128/JMS-BOPET-caption-only-review-20261202/source-files/Manuscript.tex) The current author version is also accessible in the project repository. [Current author version](https://github.com/kingdol666/AgentWorkShop/blob/main/paper/tii/REVISED-20261128/JMS-BOPET-submission-checked-20261203/upload/Manuscript-for-review.pdf)

AgentWorkShop also maintains a public project website with platform documentation. [AgentWorkShop website](https://kingdol666.github.io/AgentWorkShop/)

The 2026 Youth Innovation Fund (TD01126001Y) and the Anhui Provincial Joint Fund (TD01123004Z) provided financial support only. The authors declare no competing interests.

Thank you for considering this manuscript.

Yours sincerely,

Liangbin Li, corresponding author, on behalf of all authors

Liangbin Li | National Synchrotron Radiation Laboratory, University of Science and Technology of China | 42 Hezuohua South Road, Hefei, Anhui 230029, China | lbli@ustc.edu.cn
