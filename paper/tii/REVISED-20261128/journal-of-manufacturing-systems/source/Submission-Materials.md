# Submission Materials

Text to paste into the submission system. The abstract is identical to the one in `Manuscript.tex`.

**Title**

From Online Data Acquisition to Governed Setpoint Operations in Manufacturing Systems: A Configuration-Driven Runtime for Industrial Agents and Its Conformance Evaluation

**Abstract** (245 words)

Large language model (LLM) agents are increasingly given tool access to industrial systems, yet a proposal formed from process data must not become a plant write by default. We formulate the governed setpoint operation problem for industrial agents and identify four technical challenges: observation access must not imply write authority; the admissible write interval depends on the live production context and the write route, and approval opens a gap between check and use; command acceptance, setpoint readback, and later process measurement are different kinds of evidence; and task-mediated and direct calls must meet the same checks. We present a configuration-driven runtime that addresses them through a scene-bound operation contract: direction-specific acquisition and control mappings, a formal dispatch condition, an admission interval narrowed by the limits of the active product and recipe, a governed write procedure, and verification-graded records. Because control performance does not test such a boundary, we evaluate it by conformance. Probes of 55 writable endpoints in four simulated scenes over five protocols were consistent with the configured limits for all 220 admissible requests and all 219 structural violations issued, and a guard comparison attributed the window rejections to the window check. A walk-through on the live runtime with operator approvals showed that an approved request can still be refused by the write guards. Three LLM-driven pilot episodes were canceled before reaching their target. The results characterize an application-level boundary in simulation; revalidation after an approval wait, entry-path parity, and physical-plant validation remain open.

**Keywords** (six)

Industrial agents; Smart manufacturing; Cyber-physical production systems; Operator approval; Write authorization; Industrial communication protocols

**Caption for the supplementary files**

Supplementary Data S1. Recorded events of the live runtime walk-through (Section 6.4): one row per event with the request, outcome, readback, part-weight mean, approval and batch identifiers; the README explains the columns.

**Authors, in the order to be entered**

1. Haozheng Zhang (given name Haozheng, family name Zhang), Institute of Advanced Technology, University of Science and Technology of China, Hefei, Anhui 230031, China; zhanghaozheng@mail.ustc.edu.cn
2. Bo Fu, National Synchrotron Radiation Laboratory, State Key Laboratory of Advanced Glass Materials, Anhui Provincial Engineering Research Center for Advanced Functional Polymer Films, University of Science and Technology of China, Hefei, Anhui 230029, China; bofu@mail.ustc.edu.cn
3. Liangbin Li, affiliation as author 2; lbli@ustc.edu.cn (corresponding author in the manuscript)
4. Jungen Chen, affiliation as author 1; cjg18@mail.ustc.edu.cn (corresponding author in the manuscript)

The journal asks for one corresponding author to handle correspondence; the manuscript lists both, as in the title page prepared for the previous submission. The submission system also asks for the corresponding author's telephone number; it is entered there and is not printed on the title page.

**Submission entrance**

https://submit.elsevier.com/SMEJMS (the link given in the journal's Guide for Authors).
