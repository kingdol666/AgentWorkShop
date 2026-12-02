# 投稿材料（标题页、声明与门户字段）

> 供作者填写后使用。方括号处必须替换；提交前确认没有残留的 `[`。

## 1. 题目

```
From Online Data Acquisition to Governed Setpoint Operations: A Configuration-Driven Runtime for Industrial Agents and Its Conformance Evaluation
```

## 2. 摘要（单段，229 词，与稿件逐字一致）

```
Large language model (LLM) agents are increasingly given tool access to industrial systems, yet a proposal formed from process data must not become a plant write by default. We formulate the governed setpoint operation problem for industrial agents and identify four technical challenges: observation access must not imply write authority; the admissible write interval depends on the live production context and the write route, and approval opens a gap between check and use; command acceptance, setpoint readback, and later process measurement are different evidence; and task-mediated and direct calls must meet the same checks. We present a configuration-driven runtime that addresses them through a scene-bound operation contract: direction-specific acquisition and control mappings, a formal dispatch condition, a layered admission interval with a governed write procedure, and verification-graded records. Because control performance does not test such a boundary, we evaluate it by conformance. Probes of 55 writable endpoints in four simulated scenes over five industrial protocols returned the expected response for all 220 admissible requests and all 219 structural violations issued, and a guard ablation attributed the window rejections to the window check. A walk-through on the live runtime, with production protocol drivers and operator approvals, showed that an approved request can still be refused by the write guards. Three LLM-driven episodes were canceled before reaching their target. The results characterize an application-level boundary in simulation; physical-plant validation remains open.
```

## 3. 关键词

```
Industrial agents, online data acquisition, agent-mediated control, governed setpoint writing, industrial communication, conformance evaluation
```

## 4. 标题页（Computers in Industry 要求与匿名稿分开提交）

**Title:** 同上。

**Authors:** [名 姓]^a, [名 姓]^b, …（按署名顺序）

^a [系，单位，城市，国家]
^b [系，单位，城市，国家]

**Corresponding author:** [姓名，完整邮寄地址，电子邮箱]

**Acknowledgements:** [如有；没有则写 “The authors declare that they have no known competing financial interests or personal relationships that could have appeared to influence the work reported in this paper.” 之外的致谢内容]

**Funding:** [基金号与资助机构，或 “This research did not receive any specific grant from funding agencies in the public, commercial, or not-for-profit sectors.”]

**CRediT authorship contribution statement:**
[作者 1]: Conceptualization, Methodology, Software, Validation, Writing – original draft.
[作者 2]: Supervision, Writing – review & editing.
（角色从下列 14 项中选：Conceptualization, Data curation, Formal analysis, Funding acquisition, Investigation, Methodology, Project administration, Resources, Software, Supervision, Validation, Visualization, Writing – original draft, Writing – review & editing）

**Declaration of competing interest:** The authors declare that they have no known competing financial interests or personal relationships that could have appeared to influence the work reported in this paper. [如有，改写并同步修改声明工具生成的文件。]

另外用 Elsevier 的利益冲突声明工具生成 Word 文件，投稿时上传。

## 5. 匿名稿末尾的声明段（Computers in Industry 格式）

**Declaration of generative AI and AI-assisted technologies in the writing process.** During the preparation of this work the authors used generative AI tools (Codex (GPT-6) and ZCode) in order to assist with language editing, revision of the Introduction and Evaluation sections, and LaTeX typesetting. The machine-row illustration in Fig. 1 was generated with a text-to-image tool and composited with vector annotations by the authors. After using these tools, the authors reviewed and edited the content as needed and take full responsibility for the content of the published article.

**Data availability.** Records of the live runtime walk-through (approval history, per-parameter results, write history, and sampled series) are retained by the authors. The November experiments reported in Sections VI-A to VI-C and VI-E were not run under a complete, immutable service and simulator snapshot; selected simulator records and run summaries are available from the authors on reasonable request, and row-level server journals, raw twin samples, and complete service snapshots were not retained. No data were generated on a physical plant. [若愿意公开走查记录，在此给出链接。]

匿名稿中不要出现作者姓名、单位、致谢、基金来源；自引用用第三人称；清除 PDF 与 `.tex` 文件的属性。

## 6. IEEE Access 的门户字段

- 文章类别：Research Article 或 Applied Research（前者允许 “physical experiment and/or simulation”，后者强调定量验证结果；两者都适用，建议 Research Article）。
- 作者信息、ORCID、基金、利益冲突按门户字段填写。
- 稿件文件：`manuscript-revised.pdf`（12 页，IEEE 双栏，字体全部嵌入）。IEEE Access 为单盲审稿，稿件可具名；如要具名，把作者信息加进 `main.tex` 的 `\author{}` 后重新编译。

## 7. 规模数据

| 项 | 值 |
|---|---|
| 页数 | 12（IEEE 双栏，US Letter） |
| 正文词数（不含参考文献） | 约 8,300 |
| 参考文献 | 24 |
| 图 / 表 / 算法 | 6 / 6 / 1 |
| 摘要 | 单段 229 词 |
