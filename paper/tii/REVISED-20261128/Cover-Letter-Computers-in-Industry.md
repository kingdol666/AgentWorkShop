# Cover Letter — Computers in Industry

> 仅编辑可见，不并入匿名稿。方括号处由作者填写；提交前删除本说明。

[Date]

Dear Editor,

Please consider the manuscript "From Online Data Acquisition to Governed Setpoint Operations: A Configuration-Driven Runtime for Industrial Agents and Its Conformance Evaluation" for publication in *Computers in Industry* as a research paper.

Industrial agents built on large language models are increasingly connected to plant data and control interfaces. The manuscript addresses the step between an agent's proposal and a plant write, which we call the governed setpoint operation problem. It formulates four technical challenges (authority versus access; context- and route-dependent admission; evidence separation; and entry-path consistency), states five properties that this boundary must satisfy, and presents a configuration-driven runtime that realizes them.

The contribution is a problem formulation and an evaluation method rather than a new control or learning algorithm, which is why we believe the paper suits the journal's scope of application-oriented research on the enabling capabilities of information and communication technologies in industry, including intelligent agents. Control performance does not test such a boundary: an out-of-limit or unauthorized write that is admitted is a correctness failure that closed-loop error cannot reveal. We therefore evaluate the runtime by conformance: protocol-level probes on 55 writable endpoints across four simulated industrial scenes and five industrial protocols, a guard ablation, fault and authorization probes, and a walk-through on the live runtime in which an operator-approved request was still refused by the write guards. Three language-model-driven episodes did not reach their target, and the paper states plainly what the evidence does not establish.

We believe the results carry a message beyond the reported system: neither access to process data nor a human approval is by itself sufficient for a plant write; admission has to be resolved from the live production context at dispatch; and command outcomes, setpoint readbacks, and later process measurements have to be kept as separately graded records.

This manuscript is original, has not been published previously, and is not under consideration by another journal. All authors have approved the manuscript and agree with its submission to *Computers in Industry*. [Funding: state the funding source or "This research received no external funding."] The study used no human-participant data. Generative AI tools assisted with language editing, revision of parts of the text, and LaTeX typesetting, as described in the declaration at the end of the manuscript; the authors reviewed the content and take full responsibility for it.

Thank you for considering this submission.

Yours sincerely,

[Corresponding author name]
[Affiliation, city, country]
[Email]
