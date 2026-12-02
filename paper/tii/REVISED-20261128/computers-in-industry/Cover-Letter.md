# Cover Letter

[DATE]

Dear Editor,

Please consider the manuscript "From Online Data Acquisition to Governed Setpoint Operations: A Configuration-Driven Runtime for Industrial Agents and Its Conformance Evaluation" by Haozheng Zhang, Bo Fu, Liangbin Li, and Jungen Chen for publication in *Computers in Industry* as a regular paper.

Industrial agents built on large language models are increasingly connected to plant data and control interfaces. The manuscript addresses the step between an agent's proposal and a plant write, which we call the governed setpoint operation problem. It formulates four technical challenges (authority versus access; context- and route-dependent admission; evidence separation; and entry-path consistency), states five properties that this boundary must satisfy, and presents a configuration-driven runtime that realizes them.

The contribution is a problem formulation and an evaluation method rather than a new control or learning algorithm, which is why we believe the paper suits the journal's scope of application-oriented research on the enabling capabilities of information and communication technologies in industry, including intelligent agents. Control performance does not test such a boundary: an out-of-limit or unauthorized write that is admitted is a correctness failure that closed-loop error cannot reveal. We therefore evaluate the runtime by conformance: protocol-level probes on 55 writable endpoints across four simulated industrial scenes and five industrial protocols, a guard ablation, fault and authorization probes, and a walk-through on the live runtime in which an operator-approved request was still refused by the write guards. Three language-model-driven episodes did not reach their target, and the paper states plainly what the evidence does not establish.

We believe the results carry a message beyond the reported system: neither access to process data nor a human approval is by itself sufficient for a plant write; admission has to be resolved from the live production context at dispatch; and command outcomes, setpoint readbacks, and later process measurements have to be kept as separately graded records.

The manuscript has about 10,200 words of text, or about 11,400 including the reference list. It contains six figures (supplied as separate vector PDF files with embedded fonts), eight tables, one algorithm, and 33 references, each checked against its DOI, arXiv record, or publisher page. Supplementary Data S1 lists the recorded events of the live walk-through.

This manuscript is original, has not been published previously, and is not under consideration by another journal. All authors have read and approved the submitted version and agree with its submission to *Computers in Industry*. [FUNDING: state the funding source, or "This research did not receive any specific grant from funding agencies in the public, commercial, or not-for-profit sectors."] The authors declare no competing interests. [CONFIRM.] Generative AI tools assisted with language editing, revision of parts of the text, preparation of the LaTeX source, and the writing of figure-drawing scripts, as declared at the end of the manuscript; the authors reviewed the content and take full responsibility for it.

Thank you for considering this submission.

Yours sincerely,

Liangbin Li and Jungen Chen, corresponding authors, on behalf of all authors

Liangbin Li: National Synchrotron Radiation Laboratory, State Key Laboratory of Advanced Glass Materials, Anhui Provincial Engineering Research Center for Advanced Functional Polymer Films, University of Science and Technology of China, Hefei, Anhui 230029, China. E-mail: lbli@ustc.edu.cn

Jungen Chen: Institute of Advanced Technology, University of Science and Technology of China, Hefei, Anhui 230031, China. E-mail: cjg18@mail.ustc.edu.cn
