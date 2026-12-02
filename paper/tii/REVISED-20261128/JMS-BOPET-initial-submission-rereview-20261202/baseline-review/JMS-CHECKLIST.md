# Journal of Manufacturing Systems 投稿清单

依据：该刊 Guide for Authors（2026-11-28 再次读取并逐项核对，https://www.sciencedirect.com/journal/journal-of-manufacturing-systems/publish/guide-for-authors ）、期刊首页公布的周期数据、开放获取页、Elsevier 的生成式 AI 政策页（2026 年 6 月更新）、LaTeX 投稿说明和 Editorial Manager 说明。

## 一、先看：这篇稿子在 JMS 的前景

**格式和初投要求已经全部满足。能不能被送审、录用，取决于证据，不取决于格式。**

五个独立评审席位读过修改前的版本，结论一致：选题在 JMS 范围内、交代诚实，但**证据全部来自仿真**，与 JMS 的录用标准有落差，按当时的版本投出被直接拒稿的风险高。评审意见、已做的修改和仍然解决不了的问题见 [REVIEW-JMS.md](REVIEW-JMS.md)。

| 期刊的表述 | 对本稿的含义 |
|---|---|
| “Papers on … modelling and simulation … will generally be considered out of scope” | 全部过程场景都在 PLC 仿真器上运行。稿件不是建模仿真类论文，但编辑初筛时可能据此质疑验证的充分性 |
| “contain examples of illustrations of real operating systems experience”；“relevance … to industrial problems … potential usefulness to practicing engineers” | 与 TII 编辑的第 4 点意见相同。本版为此加了 2.5 节（与工业界既有做法的对照）、7.3 节（对实践的意义）和范围与信任假设 |
| “not less than three favorable reviews” | 外审标准高 |
| 期刊首页：投稿到首次决定中位数 1 天，外审后决定 53 天，投稿到录用 138 天 | 编辑直接拒稿的比例很高 |

要把成功率提上去，最值得补的是评审列出的实验（REVIEW-JMS.md 第四节），其中最关键的是一个 hardware-in-the-loop 或实验室场景、审批等待期间的故障注入、两条入口的匹配重放。

## 二、格式与规定的核对结论

**初投要求的每一项都已满足**，由 `tools/verify_jms.py` 对照作者须知自动核对 107 项，全部通过。稿件 16 页，用该刊指定的 Elsevier CAS 模板排版；本机在两个空目录里分别用两遍和三遍 pdflatex 编译，结果逐页一致。

| 要求 | 本稿情况 |
|---|---|
| 模板：“We encourage you use our LaTeX template”，链接指向 Elsevier CAS 模板 | 已迁到 `cas-dc` 类（CAS 双栏模板，els-cas-templates 2.4）。首页为 Elsevier 的 ARTICLE INFO / ABSTRACT 版式 |
| 单盲评审 | 稿件首页含四位作者、两个单位、通讯作者标记和邮箱脚注 |
| 标题：简洁，避免缩写和公式 | 标题不含缩写；已加入 “in Manufacturing Systems” |
| 摘要：不超过 250 词，能独立阅读，不引用文献，非常用缩写须定义 | 245 词；无引用；LLM 在摘要内定义 |
| 关键词：1 至 6 个，避免用 and 或 of 连接的词组 | 6 个 |
| Highlights：3 至 5 条，每条不超过 85 字符，单独的可编辑文件，文件名含 highlights | 5 条，最长 82 字符 |
| 图形摘要：鼓励提供，宽至少 1328 像素或等比，在 13 厘米宽下可读；不得用通用生成式 AI 图像工具制作 | 已做，矢量，13 × 5 厘米。由绘图脚本绘制，不是图像生成工具的产物；可不上传 |
| 公式：可编辑文本，按出现顺序编号，变量斜体，小分数用斜线 | 式 (1) 至 (3)；全文没有分式 |
| 表：可编辑文本，正文引用，连续编号，有题注，无竖线和底纹 | 表 1 至表 10，全部是 LaTeX 文字表格 |
| 图：正文引用，按出现顺序编号，每图单独文件，矢量图嵌入字体，有题注；不要把多张图拼成一个文件，线条图至少 1000 dpi | 图 1 至图 6，各为单一图件。图 1、2、4、5、6 为纯矢量；图 3 是 diagrams.net 导出的矢量图，内嵌 20 个图标位图，排版尺寸下约 1051 ppi |
| 生成式 AI 与图像：解释性示意图和数据图表允许，须在每条图注（写明具体工具、版本和用法）和文末声明中披露 | 图 2、4、5、6 的题注写明由 Codex (GPT-6) 辅助、作者已核验；图 1 的题注写明由 GPT-image2.6 生成、作者已核验；文末声明放在参考文献之前 |
| 补充材料：正文中引用，附简要说明 | 6.4 节与数据可用性声明引用 Supplementary Data S1；README 即说明 |
| 研究数据：Option A，鼓励存档并引用 | 走查记录以 Data S1 随稿提供；其余数据的原因写在数据可用性声明里 |
| 章节：编号，交叉引用用编号 | 1 至 8 节及子节编号；引言末尾有文章结构段 |
| CRediT 作者贡献：必需 | 用模板的 `\credit` 逐人给出；**角色是草稿，须你确认** |
| 基金：必须披露 | 稿件中 “Funding” 一节留有待填（唯一剩下的占位） |
| 致谢：单独一节，紧接参考文献之前；不要放在标题页 | 致谢是可选项，本稿不写致谢；`Manuscript.tex` 里保留了注释掉的致谢节模板 |
| 利益冲突声明：须提供，即使没有 | 稿件中有一节（已按作者确认的“无利益冲突”写），另有单独的 Word 文件 |
| 生成式 AI 声明：首次投稿时在参考文献之前加一节 | 已加 |
| 语言：美式或英式英语，不混用 | 自动扫描 22 个常见的英式拼写作变体，未发现 |
| 无删除线和下划线 | 无 |
| 参考文献：方括号数字，按出现顺序；末页页码用缩短形式；超过 6 位作者列前 6 位加 et al.；期刊名按 LTWA 缩写；网址给 URL 和访问日期；预印本标明并给 DOI | 44 条，编号与引用顺序一致；25 个页码范围按规则处理（18 个缩短）；7 条为前 6 位作者加 et al.；期刊名全部用缩写；5 个网址注明访问日期 2026-11-28；7 篇 arXiv 标为 “arXiv preprint” 并附 DOI |
| 行号 | 已加，每 5 行一个 |

## 三、文件在哪里、上传哪些

投稿包在本目录：`paper/tii/REVISED-20261128/journal-of-manufacturing-systems/`

```
journal-of-manufacturing-systems/
├── upload/                                ← 上传这 10 个文件
│   ├── Manuscript-for-review.pdf          审稿用 PDF（16 页，本机编译）
│   ├── JMS-LaTeX-source-files.zip         LaTeX 源文件包（平铺：Manuscript.tex 与 Figure_1.pdf 至 Figure_6.pdf）
│   ├── Title-Page.docx / Highlights.docx / Graphical-Abstract.pdf
│   ├── Declaration-of-Interest.docx / Cover-Letter.docx
│   └── Data_S1_walkthrough_records.csv / Data_S1_README.txt
├── source-files/                          压缩包里的 7 个文件，供系统要求逐个上传时使用
├── source/                                参考文献、各文档的可编辑源、图 2 的 draw.io 源文件
├── tools/                                 构建、绘图、检查脚本
├── REVIEW-JMS.md                          评审意见、修改对照、仍需补的实验
└── CHANGES-FOR-JMS.md                     相对基线的全部改动及依据
```

`upload/` 和 `source/` 里各有一个隐藏目录 `.mimosa`，是本机安全检查工具的状态文件，不要上传。`source-files/` 与压缩包是同一套文件，不要重复上传。

| 文件 | 投稿系统里的条目类型 | 状态 |
|---|---|---|
| `Manuscript-for-review.pdf` | Manuscript | 已完成 |
| `JMS-LaTeX-source-files.zip` | LaTeX source files | 已完成。系统要求逐个上传时改用 `source-files/` 里的 7 个文件 |
| `Title-Page.docx` | Title Page | 已完成。电话在投稿系统里填写，标题页不印 |
| `Highlights.docx` | Highlights | 已完成 |
| `Graphical-Abstract.pdf` | Graphical Abstract | 已完成，可选 |
| `Declaration-of-Interest.docx` | Declaration of Interest | 已按你确认的“无利益冲突”写好；稳妥起见用 Elsevier 的声明工具再生成一份替换 |
| `Cover-Letter.docx` | Cover Letter | 已写好并署日期；**基金一处待填** |
| `Data_S1_walkthrough_records.csv`、`Data_S1_README.txt` | Supplementary Material | 已完成 |

Editorial Manager 的三条限制都已满足：不能有子目录（压缩包是平铺的）；文件名只含一个小数点；没有同名不同扩展名的两个文件（审稿 PDF 因此不叫 `Manuscript.pdf`）。

## 四、投稿前你要做的事

图 1 的工具名称和版本、利益冲突、AI 披露已按你 2026-11-28 的答复填好；致谢不写是可以的，该节保持注释状态即可（致谢是可选项，没有要致谢的对象就不需要这一节）。**稿件里现在只剩一处占位：基金声明。**

1. **填写基金声明**（必做）。`source-files/Manuscript.tex` 第 619 至 620 行的 `Funding` 一节，把方括号里的提示换成下面两句之一：
   - 有基金：`This work was supported by [基金机构, grant number ...].`
   - 无基金：`This research did not receive any specific grant from funding agencies in the public, commercial, or not-for-profit sectors.`
2. **确认 CRediT 作者贡献。** 在 `Manuscript.tex` 开头四位作者各自的 `\credit{...}` 里。草稿：张浩正负责概念化、方法、软件、验证、调查、初稿；付博负责方法、验证、审阅与修改；李良彬负责指导、项目管理、经费获取；陈俊根负责概念化、指导、审阅与修改。与实际不符就改。
3. **`Cover-Letter.docx`**：把基金一处的方括号处理掉，删掉文末的提示。信的日期写的是 2026 年 11 月 28 日，改天投就改日期。
4. **利益冲突声明文件**：`Declaration-of-Interest.docx` 已按“无利益冲突”写好。作者须知写的是 “The declarations tool should always be completed”，稳妥的做法是用该工具（作者须知 Declaration of competing interests 一节的链接）生成一份替换它。
5. **通讯作者与电话**：投稿系统里要指定一位通讯作者并填电话。稿件列了两位，沿用你上一版的做法，由你决定是否改为一位。
6. **建议审稿人**：若系统要求，准备 3 位以上与本文无利益冲突的研究者。

把基金和 CRediT 的答复告诉我，我可以代填并重新生成、复查。自己改的话：在 `source-files/` 目录下运行两遍 `pdflatex Manuscript.tex`（源文件里已内嵌参考文献，不需要 BibTeX），把得到的 PDF 改名为 `Manuscript-for-review.pdf` 放回 `upload/`；再把 `Manuscript.tex` 与 6 个图件重新压成平铺的 zip 替换 `upload/JMS-LaTeX-source-files.zip`；最后用 `tools/verify_jms.py` 复查。

AI 披露现在写的是：Codex (GPT-6) 用于语言润色和排版，包括准备 LaTeX 源文件、起草图的脚本和图形摘要；图 1 的设备行插图由 GPT-image2.6 生成后转为矢量。图 2、4、5、6 的题注各写明由 Codex (GPT-6) 辅助、作者已核验；图 1 的题注写明 GPT-image2.6。图 3 没有加 AI 披露，前提是它没有用生成式 AI 工具制作。

## 五、投稿入口与步骤

**入口：https://submit.elsevier.com/SMEJMS**（作者须知 “Please follow this link to submit your paper” 一语的链接）。

1. 以通讯作者账号登录，选择提交新稿件；文章类型选研究论文（系统里的选项名称可能略有不同）。
2. **Attach files**：按第三节的表逐个上传。
3. **Supplementary Material** 的说明文字填：*Supplementary Data S1. Recorded events of the live runtime walk-through (Section 6.4): one row per event with the request, outcome, readback, part-weight mean, approval and batch identifiers; the README explains the columns.*
4. **General information**：粘贴题目、摘要、关键词（见 `source/Submission-Materials.md`）；逐位录入作者，顺序与标题页一致；指定通讯作者；填写基金；填写通讯作者的电话。
5. **Build PDF**：打开系统生成的 PDF 核对。若系统使用你上传的 PDF，应与本机的 `Manuscript-for-review.pdf` 一致；若系统自行编译，应为 16 页、行号在页边、6 幅图、10 张表、参考文献 [1] 至 [44]。CAS 模板的类文件（`cas-dc.cls`、`cas-common.sty`）是 TeX Live 自带的；万一系统提示找不到，从 CTAN 的 els-cas-templates 包里取出这两个文件，按源文件类型上传。
6. **Approve submission**：所有作者信息、文件无误后再批准提交。

## 六、费用与时限

订阅路线不收费（作者须知：“published without charge”）。金色开放获取可选，文章出版费 3,800 美元（不含税）；订阅论文的自存档禁运期为 24 个月。出版方式不影响评审。

## 七、我没有做的事

- **没有投稿。** 登录、填写作者信息、签署声明、批准提交，只能由作者本人完成。
- 没有补做任何实验，没有改动任何数值。
- 没有使用 Elsevier 的声明工具生成文件（需要你的账号）。
- Elsevier 系统内的 LaTeX 环境与本机不同；系统一侧的编译结果需要你在预览时确认。
- 录用与否无法保证。格式合规只能保证稿件不会因为格式问题被退回。
