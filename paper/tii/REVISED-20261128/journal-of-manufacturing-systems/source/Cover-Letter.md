# Cover Letter

November 28, 2026

Dear Editors,

Please consider the manuscript "From Online Data Acquisition to Governed Setpoint Operations in Manufacturing Systems: A Configuration-Driven Runtime for Industrial Agents and Its Conformance Evaluation" by Haozheng Zhang, Bo Fu, Liangbin Li, and Jungen Chen for publication in the *Journal of Manufacturing Systems* as a research paper.

Industrial agents built on large language models are increasingly connected to plant data and to control interfaces. The manuscript addresses the step between an agent's proposal and a plant write, which we call the governed setpoint operation problem. It formulates four technical challenges (authority versus access; context- and route-dependent admission; evidence separation; and entry-path consistency), states five properties that this boundary must satisfy, and presents a configuration-driven runtime that realizes them.

Control performance does not test such a boundary: an out-of-limit or unauthorized write that is admitted is a correctness failure that closed-loop error cannot reveal. We therefore evaluate the runtime by conformance. Protocol-level probes cover 55 writable endpoints across four simulated industrial scenes and five protocols; a guard comparison attributes the window rejections to the window check; and a walk-through on the live runtime shows that a request approved by an operator was still refused by the write guards. We also state plainly what the evidence does not establish: every process scene is simulated; the probes show consistency with the configured limits rather than independent verification; three language-model-driven pilot episodes did not reach their target; and revalidation after an approval wait, parity of the two entry paths, and physical-plant validation remain open.

The manuscript relates its five required properties to established industrial practice, namely user authentication and access control, node access levels, controller limits and interlocks, and select-before-operate, and it states what the runtime adds to these mechanisms and what it leaves to them. Its message for practitioners is that neither access to process data nor a human approval is by itself sufficient for a plant write; admission has to be resolved from the live production context whenever a request is dispatched; and command outcomes, setpoint readbacks, and later process measurements have to be kept as separately graded records.

The manuscript has about 10,200 words of text, or about 11,400 including the reference list. It contains six figures (supplied as separate vector PDF files with embedded fonts), ten tables, one algorithm, and 44 references, each checked against its DOI, arXiv record, or publisher page. Supplementary Data S1 lists the recorded events of the live walk-through, and a graphical abstract is provided.

This manuscript is original, has not been published previously, and is not under consideration by another journal. All authors have read and approved the submitted version and agree with its submission to the *Journal of Manufacturing Systems*. [FUNDING: state the funding source, or "This research did not receive any specific grant from funding agencies in the public, commercial, or not-for-profit sectors."] The authors declare that they have no known competing financial interests or personal relationships that could have appeared to influence the work reported in this paper. Codex (GPT-6) assisted with language polishing and typesetting, as declared at the end of the manuscript and in the figure captions; the authors reviewed the content and take full responsibility for it.

Thank you for considering this submission.

Yours sincerely,

Liangbin Li and Jungen Chen, corresponding authors, on behalf of all authors

Liangbin Li: National Synchrotron Radiation Laboratory, State Key Laboratory of Advanced Glass Materials, Anhui Provincial Engineering Research Center for Advanced Functional Polymer Films, University of Science and Technology of China, Hefei, Anhui 230029, China. E-mail: lbli@ustc.edu.cn

Jungen Chen: Institute of Advanced Technology, University of Science and Technology of China, Hefei, Anhui 230031, China. E-mail: cjg18@mail.ustc.edu.cn

[AUTHOR ACTION BEFORE UPLOADING: fill the funding statement; delete this note and the brackets. The letter is dated the day it was prepared; change the date if you submit on another day.]
