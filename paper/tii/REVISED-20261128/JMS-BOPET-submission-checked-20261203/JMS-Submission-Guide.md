# JMS 初投稿件核对单

2026 年 12 月 3 日。稿件为 *Production-aware admission and traceability for agent-initiated setpoint writes in manufacturing systems*。本包基于作者指定的 12 月 2 日编辑审阅副本中的 PDF 和 LaTeX 稿。

## 作者与审稿方式

根据 11 月 28 日留存的 JMS 作者指南核对和 11 月 29 日的公开指南摘录，JMS 采用单匿名评审。审稿人可见作者身份。主稿首页、独立标题页及门户文案保留五位作者，Liangbin Li 为唯一通讯作者。本轮能读取 Elsevier 通用政策，但 JMS 指南原页返回 403，登录后的文件类别与必填字段以实际门户为准。[JMS 作者指南](https://www.sciencedirect.com/journal/journal-of-manufacturing-systems/publish/guide-for-authors) · [11 月 29 日指南摘录](https://journalcompass.com/journals/journal-of-manufacturing-systems-02786125.html) · [Elsevier 审稿方式说明](https://www.elsevier.com/publishing/reviewer-guidance/what-is-peer-review)

Yulei Liu 为第三作者，署单位 a，*Institute of Advanced Technology, University of Science and Technology of China, 5089 Wangjiang West Road, Hefei, Anhui 230088, China*。其 CRediT 角色为 **Conceptualization** 和 **Validation**，对应拟定产业需求和参与成果验收。贡献说明保留其合肥乐凯产业专家角色。邮箱按作者要求留空。[先研院联系方式](https://iat.ustc.edu.cn/lxwm/4620.jhtml) · [CRediT 角色定义](https://credit.niso.org/contributor-roles-defined/)

## 仓库 官网与已公开旧稿

- 主稿 **Data availability** 集中列出代码和数据复算入口、PLC 走查与 BOPET 案例的软件版本，以及早期实验缺少的运行快照。实验方法仍保留各试验的运行模式、入口和证据来源。原始分析输入位于 `bench/result/data/`，S1–S3 同时随稿上传。结果报告标明上游运行记录位置。[代码、数据和复算入口](https://github.com/kingdol666/AgentWorkShop/tree/main/bench/result) · [Vitale 等](https://doi.org/10.1016/j.jmsy.2025.12.005) · [Farooq 和 Cooper](https://doi.org/10.1016/j.jmsy.2026.06.005)
- 投稿信用独立链接说明项目官网、当前公开作者稿和公开旧稿。旧稿的固定提交可直接读取同题作者稿的完整 LaTeX 源件，故在门户遇到已有公开版本或预印本问项时据实填报。作者已确认五人同意投稿、无同稿在审、无利益冲突。Elsevier 共享政策允许发布预印本。[项目官网](https://kingdol666.github.io/AgentWorkShop/) · [同题旧作者稿](https://github.com/kingdol666/AgentWorkShop/blob/d6f507bb75920153c7dad28eb7eceeeeac13cf16/paper/tii/REVISED-20261128/JMS-BOPET-caption-only-review-20261202/source-files/Manuscript.tex) · [Elsevier 文章共享政策](https://www.elsevier.com/about/policies-and-standards/sharing)

## 上传文件

门户题名、摘要、关键词、基金、作者和补充材料说明见 [Submission Materials](source/Submission-Materials.md)。选择 JMS 门户所列的常规研究论文类型。按文件类型分别上传以下项目。[JMS 投稿入口](https://submit.elsevier.com/SMEJMS) · [Elsevier LaTeX 投稿说明](https://www.elsevier.com/researcher/author/policies-and-guidelines/latex-instructions)

| 门户类别 | 文件及用法 |
| --- | --- |
| Manuscript | [Manuscript-for-review.pdf](upload/Manuscript-for-review.pdf)。若该栏要求以可编辑源生成审稿 PDF，则用主 TeX 和 8 幅独立图件。 |
| LaTeX source / Figure | [JMS-LaTeX-source-files.zip](upload/JMS-LaTeX-source-files.zip) 为平铺的 9 个源件。若门户要求逐件上传，可解压，选择 `Manuscript.tex` 与 `Figure_1.pdf` 至 `Figure_8.pdf`。按门户对应流程上传一次。 |
| Cover Letter / Highlights | [Cover-Letter.docx](upload/Cover-Letter.docx) 与 [Highlights.docx](upload/Highlights.docx)。 |
| Title Page / CRediT / Figure captions | 按对应栏位选用 [Title-Page.docx](upload/Title-Page.docx)、[CRediT-Author-Statement.docx](upload/CRediT-Author-Statement.docx) 和 [Figure-Captions.docx](upload/Figure-Captions.docx)。主稿已含署名、贡献和图注。 |
| Supplementary Material | `upload/` 内的 S1 三件、S2 四件及 S3 一件。逐件说明见门户文案。 |
| Graphical Abstract | 可选的 [Graphical-Abstract.pdf](optional/Graphical-Abstract.pdf) 使用 LaTeX/TikZ 绘制。若作者确认制作方式符合图形摘要政策，可在相应栏位上传。 |
| Declaration of Interest | 通讯作者通过 Elsevier 声明工具生成官方 Word 后上传。已有 [声明措辞参考](portal/Declaration-of-Interest-reference.docx)，供填报核对。 |

图 1 说明 BOPET 设备示意图使用 GPT Image 2.6。稿末统一声明工具用途、人工复核与作者责任。按 Elsevier 的解释性图件政策，图 2、4、7 各保留一条对应矢量重绘、图示代码或版式辅助的简短说明。图 5、6 的 Matplotlib 绘图方法和脚本辅助在评价方法段披露。[Elsevier 生成式 AI 政策](https://www.elsevier.com/about/policies-and-standards/generative-ai-policies-for-journals)

## JMS 初次提交步骤

1. 由通讯作者使用注册账号进入 Editorial Manager，选择 **Author Login → Submit New Manuscript** 和常规研究论文类型。[JMS 投稿入口](https://submit.elsevier.com/SMEJMS)
2. 完成利益声明问卷，导出官方 Word。稿内保留无利益冲突声明。问卷如询问公司关系或资助，按照实际情况填报。[官方声明工具](https://declarations.elsevier.com/home)
3. 在 **Attach Files** 逐项上传本包的 upload 文件夹内的稿件、附件及官方声明 Word。先上传门户指定的主文件，再依照上表设置其他文件类型。审稿 PDF 或 LaTeX 主件的选择以实际栏位为准。
4. 在 **Manuscript Data** 对照 [门户文案](source/Submission-Materials.md) 核对题名、摘要和关键词，按顺序录入五位作者，指定 Liangbin Li 为唯一通讯作者，填写基金。Yulei Liu 的邮箱若为必填，再向本人取得。
5. 完成系统必填问项。若询问公开版本，按投稿信填报项目仓库内的公开作者稿。按系统标星栏位补齐资料。[Elsevier 投稿流程](https://www.elsevier.support/publishing/answer/how-do-i-submit-a-manuscript-in-editorial-manager)
6. 选择 **Build PDF for Approval**。由 Liangbin Li 打开 **View Submission** 核查作者、全文图表、利益声明、补件和数据链接，确认后选择 **Approve Submission**。在 **Submissions Being Processed** 查看状态并保存稿号。[Elsevier 审批说明](https://www.elsevier.support/publishing/answer/how-can-i-approve-my-submission)

## 本地验证结果

- 审稿 PDF 为 15 页、8 幅图、7 张表、3 个编号公式、算法 1 和 47 条参考文献。首页三条贡献完整留在右栏，未压入页脚；末页在参考文献处正常收束。字号、页边距和图件尺寸未改。编译无未定义引用；CAS 首页仍有模板空盒与空锚点警告，图文没有裁切。15 页是本稿的排版目标，不是期刊页数上限。已逐页查看渲染版面；从平铺源码 ZIP 独立重编，15 页的提取文字和渲染图均与上传版一致。
- 在正文交代了平台自动采集和 Agent 查询的分工，区分图 3 单点探索与 BOPET 配方提议。正文、正文表格和图注不指向附件；四个 BOPET 测厚窗口的边界及样本数在方法段给出。数据入口、项目发行号和仓库链接集中在 Data availability。五张结果表的数值和八幅源图不变。
- 摘要 176 词（按空格计），6 个关键词，5 条 Highlights。门户摘要与主稿一致；8 条图注与 Word、Markdown 和 TXT 同步。稿件中已有的图件来源和 AI 辅助披露未移除。
- 离线复算通过：8 个补充文件、9 个结果章节和两份报告；移出正文的七次注塑请求按原始任务记录校验。记录支持对报告数值进行复算，不等于重新执行了早期实验。审批等待期间生产上下文变化的重验证、物理设备效果和相对基准控制器的收益仍未经验证。
- 本次优化稿与当前公开作者稿不是同一份文件。以本地上传包为准，提交前由通讯作者复核本次修订稿，并取得 Elsevier 利益声明工具生成的官方 Word。
