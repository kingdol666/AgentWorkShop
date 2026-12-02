# JMS 初投终检与作者确认单

日期 2026-12-02。当前核对对象为本目录的复审版投稿包，题名为 *Production-aware admission and traceability for agent-initiated setpoint writes in manufacturing systems*。沿用 12 月 1 日的作者确认。请在 JMS 门户生成件中核对本轮文字修订及附件。

## 已核对的内容

| 项目 | 结果 |
| --- | --- |
| 审稿 PDF、LaTeX ZIP、分件 LaTeX | 16 页、8 幅图、11 张表、1 个算法、47 条参考文献。ZIP 的 9 个成员与分件和源稿逐字节一致。另在空目录四遍编译，16 页逐页文字和 144 dpi RGB 渲染相同。 |
| 题名、摘要、作者与附件 | 四位作者的姓名、顺序、现列单位及通讯邮箱与相应文件一致。门户摘要按空格计 168 词，另有 6 个关键词。5 条 Highlights 与可编辑源一致，最长 80 字符。8 条独立图注与正文一致。 |
| 图表、引用与文本 | 图表交叉引用、编号与 PDF 一致，实验表格数值和 8 份图件保持基线。表 5 更正协议探针的调用入口，表 6 说明探针生成时排除的候选。13 个图表与首次正文引用同页，其余 6 个在相邻页。 |
| S1 | 9 个走查事件，4 次派发前拒绝，其中 3 次在批准后。5 次派发均有匹配批次回读。24 个桶复算出正文的 6 个质量均值。 |
| S2 | 439 条采样、5 笔写入事件、512 行剖面。两个各含 9 个样本的窗口平均膜厚为 24.41 和 25.01 µm。恢复窗口 3 个样本的横向峰值超过 25.50 µm。泵写入的 48.083 s 孪生台账时间、48.120 s 运行器回报时间和 261 rpm 匹配回读均有出处。 |
| S3 | 549 条探针结果、24 条逐臂指标、4,292 条采样。主稿的探针数量、9 个有效配对对比及 3 次未完成的 LLM 试行均与记录相符。 |
| 附件完整性 | S1–S3 的 8 个交付文件与指定基线逐字节一致。S3 的 12 个成员和源 ZIP 的 9 个成员通过 CRC 检查。DOCX 所含评论部件为空，未发现保留的批注或修订标记。 |
| 作者声明 | 基金编号及资助方角色、主通讯作者、无利益冲突、作者批准和 AI 审查责任声明均已写入。相应 Word 附件已清除草稿标记。 |

已更新的出版记录见 [IEEE ETFA](https://doi.org/10.1109/ETFA68377.2026.11725257)、[ACM TOSEM](https://doi.org/10.1145/3796519)、[ICML 论文集](https://proceedings.mlr.press/v267/xiang25a.html)和 [Progent v3](https://arxiv.org/abs/2504.11703v3)。

## 已录入的作者确认

| 项目 | 已录入信息 |
| --- | --- |
| 经费 | 2026 Youth Innovation Fund（TD01126001Y）及安徽省联合基金的 “Research on Key Equipment for Optical Film Production”（TD01123004Z）。资助方仅提供经费。按作者指示，投稿材料省略项目结束日期。 |
| 通讯 | Liangbin Li（lbli@ustc.edu.cn）为主通讯作者和门户联系人。Jungen Chen 为共同通讯作者。 |
| 发表状态和利益 | 全体作者已审阅终稿并同意投 JMS。作者确认无利益冲突、无其他期刊在审及无先前公开版本。 |
| 图件、数据、AI | 作者同意发表图件及 S1–S3，确认审阅了 AI 辅助内容并对最终稿负责。稿尾说明 Codex（GPT-6）的语言编辑与排版用途，图 1 图注及稿尾注明设备概念插画使用 GPT Image 2.6。保留其他已记录的工具用途。 |
| S1 | 作者确认走查符合规定。第 6.4 节明确控制台批准是软件走查中的流程输入，报告对象为运行时行为。 |

[安徽省联合基金项目列表](https://softmatter.ustc.edu.cn/38349/list.htm) · [Elsevier 出版伦理](https://www.elsevier.com/about/policies-and-standards/publishing-ethics) · [Elsevier AI 政策](https://www.elsevier.com/en-in/about/policies-and-standards/generative-ai-policies-for-journals)

## 文件与门户操作

可从 JMS 官方入口进入投稿系统。作者指南原页本次返回 HTTP 403，评审模式、限字和数据政策以本包 11 月 28 日的指南核对记录为依据。登录后选定普通研究论文类别，按该类别显示的必填项和文件类型完成。ORCID、推荐审稿人、仓储 DOI、图形摘要或单独表单按门户要求填写。若门户要求图形摘要，应另用出版方允许的制图方式制作。

| 门户环节 | 对应内容 |
| --- | --- |
| Manuscript | 采用本目录的最新版审稿 PDF 或按当前类别上传 LaTeX 主稿。校对系统自动抽取的标题、摘要、关键词、作者及通讯信息。 |
| LaTeX source / Figure | 以适用的类别上传 LaTeX ZIP。若要求松散源件，使用 upload/LaTeX-and-figures 内的 .tex 和 8 份 PDF。核对自动解包结果与图件顺序，避免同一图件重复加入审稿 PDF。 |
| Title Page / Highlights / Figure Caption | 按有无独立栏位使用各自的可编辑附件。 |
| Cover Letter / Competing Interests | 使用本目录已定稿的文件。若门户要求 Elsevier 声明工具生成件，沿用已确认信息生成。 |
| Supplementary Material | 分别上传 S1 三件、S2 四件、S3 一件。为 S3 选择适用的补充档案类型，检查系统是否解包及是否保留数据字典。 |
| Additional Information / Build PDF | Haozheng Zhang 可用第一作者本人的账号建稿、上传和填表。生成 PDF 前，将已注册的 Liangbin Li 指定为门户通讯作者。发起生成 PDF 后，由 Liangbin Li 登录核对题名、作者、公式、图表及附件，再批准投稿并保存稿号。 [Elsevier 作者批准流程](https://www.elsevier.support/publishing/answer/how-can-i-approve-my-submission) |

[投稿文件夹](upload/) · [门户文案](source/Submission-Materials.md) · [JMS 投稿入口](https://www.editorialmanager.com/smejms/default.aspx) · [JMS 作者指南](https://www.sciencedirect.com/journal/journal-of-manufacturing-systems/publish/guide-for-authors) · [Elsevier 上传文件说明](https://www.elsevier.support/publishing/answer/how-do-i-upload-and-organize-my-submission-files-in-editorial-manager) · [Elsevier 投稿流程](https://www.elsevier.support/publishing/answer/how-do-i-submit-a-manuscript-in-editorial-manager)

