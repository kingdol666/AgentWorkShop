# Computers in Industry 初投清单

依据：该刊 Guide for Authors（2026-11-28 读取，https://www.sciencedirect.com/journal/computers-in-industry/publish/guide-for-authors ）。

> **2026-11-28 晚更新**：为 JMS 版做的模拟评审修改已同步到本包，正文与 JMS 版相同。现状是 **15 页、8 张表、33 条参考文献、约 10,200 词正文**；下文中的 13 页、表 1 至表 6、24 条、8,000 词等数字是更新前的，以本注为准。

## 一、上传哪些文件

都在 `upload/` 里，共 13 个。`reference/` 下的 PDF 只供你预览，不要上传。`upload/` 里还有一个隐藏目录 `.mimosa`，是本机安全检查工具的状态文件，也不要上传。

| 文件 | 作者须知的要求 | 状态 |
|---|---|---|
| `Manuscript.tex` | 匿名稿必须是 `.tex` 源文件；“A PDF is not an acceptable source file”；双栏排版只允许用于 LaTeX 投稿 | 已完成。单文件，参考文献表内嵌，带行号 |
| `Figure_1.pdf` 至 `Figure_6.pdf` | “Figures … must be supplied as separate files”；每个图一个文件，按 `Figure_N` 命名；矢量图用 PDF 并嵌入字体 | 字体全部嵌入，不含作者元数据。图 1、2、4、5、6 为纯矢量（图 2 于 2026-11-28 换成无位图的版本）；图 3 内嵌 20 个图标位图，排版尺寸下约 1051 ppi。**图 1 见下面 “生成式 AI 与图像” 一行** |
| `Title-Page.docx` | 标题页（含作者信息）与匿名稿分开提交 | 作者与单位已按你 TII 标题页填好；**还有 6 处待你填写**（见第三节） |
| `Highlights.docx` | 必交；“3 to 5 bullet points, each a maximum of 85 characters”；单独的可编辑文件，文件名含 highlights | 已完成。5 条，最长 78 字符 |
| `Declaration-of-Interest.docx` | “The declarations tool should always be completed”，生成的 Word 文件在 “Attach/upload files” 步骤上传 | 现为“无利益冲突”的标准表述；**请确认**，最好用 Elsevier 的声明工具重新生成 |
| `Cover-Letter.docx` | 投稿信 | 已写好；**3 处待填** |
| `Data_S1_walkthrough_records.csv`、`Data_S1_README.txt` | 研究数据须存档或说明；补充材料须在正文中引用并附简要说明 | 已完成。正文 6.4 节和数据可用性声明已引用 |

## 二、逐条对照作者须知

| 要求 | 本稿情况 |
|---|---|
| 文章类型与篇幅：Regular paper，“upper limit is around 10,000 words” | 正文约 8,000 词，参考文献约 730 词，合计约 8,700 词 |
| 标题：简洁、信息充分，避免缩写和公式 | 标题不含缩写 |
| 摘要：不超过 250 词，能独立阅读，不引用文献，非常用缩写须定义 | 229 词；无引用；LLM 在摘要内定义 |
| 关键词：1 至 7 个 | 6 个 |
| 双盲：匿名稿不含作者姓名、单位、致谢 | 已自动检查 `.tex` 与 PDF：不含四位作者姓名、单位、城市、邮箱；PDF 与图件元数据无作者字段 |
| 双盲：标题页含致谢、利益冲突声明、通讯作者地址与邮箱 | 已列入 `Title-Page.docx` |
| 章节：编号，交叉引用用编号 | 1 至 8 节及子节编号；正文用 Section 6.4 这类引用 |
| 公式：可编辑文本，按出现顺序连续编号，变量斜体 | 式 (1) 至 (3) |
| 表：可编辑文本，正文引用，连续编号，无竖线和底纹 | 表 1 至表 6，全部为文字表格 |
| 图：正文引用，按出现顺序编号，每图单独文件，矢量图嵌入字体，附题注 | 图 1 至图 6，顺序与正文引用一致 |
| 单位：使用 SI，其他单位给出 SI 换算 | 全文用 bar 报告压力，首次出现处注明 1 bar = 100 kPa |
| 语言：美式或英式英语，不混用 | 自动扫描 22 个常见的英式拼写作变体，未发现；全稿为美式拼写 |
| 无删除线和下划线 | 无 |
| 参考文献：文内与文末一一对应；预印本标明 “preprint” 并给出 DOI；网址给出完整 URL 和访问日期 | 24 条，编号与引用顺序一致；4 篇 arXiv 均标为 “arXiv preprint” 并附 DOI；3 个网址均注明访问日期 2026-11-28 |
| 研究数据：存入仓库并引用，否则说明为何不能分享 | 走查记录以 Data S1 随稿提供；11 月实验缺少完整快照，稿件中已写明原因 |
| 生成式 AI：首次投稿时在参考文献前加声明节 | 已加 “Declaration of generative AI and AI-assisted technologies in the manuscript preparation process” |
| 生成式 AI 与图像：“We do not permit the use of Generative AI or AI-assisted tools to create or alter images” | **未解决。** 我原先写“图 1 已换成纯矢量版”，这个说法不对：`Figure_1.pdf` 是 AI 生成插图的矢量化描摹（文件含 13,681 条贝塞尔曲线，文件名即 vectorized，配套脚本说明设备行来自 ImageGen 插图），按本刊规定仍属 AI 制作的图像。投稿前需要重新绘制一张不含 AI 图像的图 1。图 2 是 draw.io 矢量重绘；图 3 由 diagrams.net 导出；图 4 至图 6 为脚本绘制的矢量图 |
| 行号 | 已加，每 5 行一个 |
| CRediT 作者贡献 | `Title-Page.docx` 里有一份草稿，**须你确认** |
| 基金 | `Title-Page.docx` 和投稿信里留有待填 |

## 三、投稿前你要做的事

1. **打开 `Title-Page.docx`，填 6 处方括号**：两位通讯作者的电话；致谢（没有就删掉该标题）；基金（二选一）；CRediT 角色草稿确认；利益冲突表述确认；“Present/permanent address”一条若无变动保留 Not applicable。
2. **打开 `Cover-Letter.docx`，填 3 处**：日期、基金、利益冲突确认。若你愿意说明稿件曾在别的期刊被拒，可自行加一句；该刊的作者须知没有这项要求。
3. **利益冲突声明**：到作者须知 “Declaration of competing interests” 一节给出的声明工具生成 Word 文件，替换 `Declaration-of-Interest.docx`。
4. **确认图 2 的替换**。你原来提供的图 2 没有来源信息；如果它不是生成式 AI 制作的，可以换回。换回时需要把 `Figure_2.pdf` 换成你的文件，并同步修改图 2 题注里的 “test entry point” 等措辞；注意原 PNG 的分辨率是 3415 像素宽、按通栏排约 477 dpi，低于作者须知对混合类图稿 500 dpi 的建议。
5. **确认生成式 AI 声明的范围**。现写的是：Codex (GPT-6) 和 ZCode 用于语言编辑、部分段落的修改、准备 LaTeX 源文件、编写绘制图 4 至图 6 的脚本。与实际不符就改 `Manuscript.tex` 末尾那一节。
6. **公开仓库**。你之前为 TII 准备的清单里提到，稿件 PDF 和源码已进入公开 Git 历史。双盲审稿期间，公开可检索的稿件可能暴露作者身份；是否暂时设为私有，由你决定。
7. **图 1 必须重画后才能投本刊**（2026-11-28 更正）。现有的 `Figure_1.pdf` 是 AI 生成插图的矢量化描摹，不属于“未使用 AI 制作”的图像。JMS 的规定允许这类示意图（须在图注和声明中披露），Computers in Industry 的规定不允许。需要的话我可以用绘图脚本重画一张纯代码绘制、不基于任何 AI 图像的示意图。

## 四、在 Editorial Manager 里的步骤

1. 进入期刊的 “Submit your paper” 链接，以通讯作者账号登录，选择 **Submit New Manuscript**，文章类型选常规研究论文（该刊称 Regular paper；系统里的选项名称可能略有不同）。
2. **Attach files**：按“文章组成部分”逐个上传（系统里的条目名称可能略有不同）。
   - `Manuscript.tex`：选 LaTeX 源文件之类的条目。
   - `Figure_1.pdf` 至 `Figure_6.pdf`：各选 Figure 条目。
   - `Title-Page.docx`：选 Title Page 条目。
   - `Highlights.docx`：选 Highlights 条目。
   - `Declaration-of-Interest.docx`：选 Declaration of Interest Statement 条目。
   - `Cover-Letter.docx`：选 Cover Letter 条目。
   - `Data_S1_walkthrough_records.csv` 与 `Data_S1_README.txt`：选 Supplementary Material 条目，说明文字填：*Supplementary Data S1. Recorded events of the live runtime walk-through (Section 6.4): one row per event with the request, outcome, readback, part-weight mean, approval and batch identifiers; the README explains the columns.*
3. **General information**：粘贴题目、摘要、关键词（见上级目录的 `SUBMISSION-MATERIALS.md`）；逐位录入作者，顺序与标题页一致；选定通讯作者；填写基金。
4. **Review comments**：若系统要求建议审稿人，提供 3 位以上与本文无利益冲突的研究者。
5. **Questionnaire**：数据可用性选“随稿提供补充数据”对应的选项；共同投稿到 Data in Brief 或 MethodsX 的询问选否；是否把预印本发到 SSRN 由你决定。
6. **Build PDF**：系统会用上传的 `.tex` 和图件自行编译。**务必打开生成的 PDF 核对**：共 13 页、行号在页边、6 幅图都在、参考文献 [1] 至 [24] 完整。本地在空目录里只用两遍 pdflatex 的编译结果与 `reference/Manuscript-reference-build.pdf` 逐页一致；若系统编译报错，先核对图件是否都放在同一层目录、文件名大小写是否一致。
7. **Approve submission**：所有作者信息、文件无误后再批准提交。

## 五、可选、未包含的内容

- 图形摘要（Graphical abstract）：作者须知只是鼓励，未做。注意该刊不允许用生成式 AI 制作图形摘要。
- ORCID：作者须知的这版文本里没有要求。

## 六、我没有做的事

- **没有投稿。** 登录、填写作者信息、签署声明、批准提交，只能由作者本人完成。
- 没有使用 Elsevier 的声明工具生成文件（需要你的账号）。
- Elsevier 系统内的 LaTeX 环境与本机不同；本包已用最简单的编译方式（纯 pdflatex、不依赖 BibTeX、纯 ASCII 源文件）降低出错概率，但系统一侧的编译结果需要你在预览时确认。
- 录用与否无法保证。
