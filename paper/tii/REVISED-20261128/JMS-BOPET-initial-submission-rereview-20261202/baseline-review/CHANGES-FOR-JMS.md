# 改投 Journal of Manufacturing Systems 的改动说明

日期：2026-11-28。基线：`../overleaf-source/` 的修订稿。没有新增实验，原有数值没有改动。本文件列出 JMS 版相对 TII 被拒后那一版的全部改动及依据；评审驱动的修改另见 `REVIEW-JMS.md`，投稿步骤见 `JMS-CHECKLIST.md`。

## 一、JMS 的要求与上一版的差别

| 事项 | Computers in Industry（上一版） | Journal of Manufacturing Systems（本版） | 本版的处理 |
|---|---|---|---|
| 模板 | `elsarticle` 类 | 作者须知写明 “We encourage you use our LaTeX template”，指向 Elsevier CAS 模板 | 全文迁到 CAS 双栏类 `cas-dc`（els-cas-templates 2.4，TeX Live 自带） |
| 评审方式 | 双盲，标题页单独提交 | 单盲 | 作者、单位、通讯作者标记、邮箱脚注排进稿件首页；另附 `Title-Page.docx` |
| 关键词 | 1 至 7 个 | 1 至 6 个 | 6 个，按该刊领域用词选定 |
| 参考文献 | 期刊名写全称 | 期刊名按 LTWA 缩写；末页页码缩短；超过 6 位作者列前 6 位加 et al. | 44 条全部按此处理 |
| 图表 | 表格须可编辑，不拼接不同的图 | 同 | 拼接图拆开，两块“图片表格”改成真表 |
| 生成式 AI 与图像 | 不允许 AI 制作图像 | 允许解释性示意图和由数据生成的图表；图注须写明具体工具、版本和用法，文末加声明；图形摘要不得用通用图像生成工具制作 | 图 1 可继续使用；各图注按政策改写；图形摘要由脚本绘制 |
| 研究数据 | Option C：存档或说明原因 | Option A：鼓励存档并引用 | Data S1 与数据可用性声明沿用 |
| 投稿入口 | — | https://submit.elsevier.com/SMEJMS | — |

## 二、正文改动

**为 JMS 做的定位调整**

| 位置 | 改动 |
|---|---|
| 标题、摘要 | 标题加入 “in Manufacturing Systems”；摘要写明准入区间由活动产品和配方的限值收窄，计数表述为“与配置的限值一致”，末句列出三项未检验的内容 |
| 1 引言开头 | 三句制造系统背景（信息物理生产系统、智能制造、工业 4.0 与智能制造综述、数据驱动智能制造、语言模型智能体） |
| 1 引言 | 章节号移到贡献列表句首；修正原先 “Sections 3–5.2” 的错误引用；加文章结构段 |
| 2.1、2.3 | 补 Leng 等、Lou 等、Shi 等；按评审意见改写对被引工作的概括，承认其中三篇含审批门或确定性校验层 |
| 2.5（新增） | 与工业界既有做法的对照：每条性质对应的既有机制与本文新增的部分（表 2） |
| 3.1 | 新增“范围与信任假设”：信任什么、不信任什么，以及四件不在性质范围内的事 |
| 3.4、第 4 节、5.1、6.6 | 补术语定义：grant 与 binding、goal mode、execution mode、controller guards、interval 与 hold window、benchmark mode、OMP harness |
| 5.2 | 写明 readback-verified 只表示设备接口返回了请求的值；步长限制等都是配置项 |
| 6 测试床 | RTU over TCP；“五种协议”不再称工业协议；表 5 列出各组证据的版本、模式、被控对象、入口和留存记录 |
| 6.1 | 写明探针的判定依据 |
| 6.2、6.5 | 说明 6.2 不检验任何研究问题，并指出其中的请求超过后来版本的步长限制、当时的守卫设置没有记录；6.5 注明为归档完整而报告 |
| 6.3 | 写明守卫比较的场景 |
| 6.4 | 重写：步长限制是固定设置而预检没有应用；节拍拒绝的计时基准是被拒的那次请求；live 的含义；走查表列全九个事件 |
| 6.6 | 三次运行定位为 pilot，并写明审批都是自动的 |
| 7.1、8 | RQ1 的回答与结论改为“与配置的限值一致” |
| 7.3（新增） | 对实践的意义：四条规则，按评审意见改写 |
| 7.4、7.5 | 补充边界与后续工作：只测上边界、绕过分发器的写入者、回读与控制器有效设定值、序列请求与部分生效的批次、操作员决策与审批负担、最简方案的比较、累计偏移上限、“控制器已接受”的证据等级、审批环节的研究 |
| 文末 | CRediT、利益冲突、基金、数据可用性、生成式 AI 声明；致谢节模板（注释状态） |

**第二轮语言润色**（同时写进了三个版本共用的基线）

| 位置 | 原句 | 改后 |
|---|---|---|
| 摘要、1 引言第 1 段 | …are different / separate evidence | …different / separate kinds of evidence |
| 1 引言第 2 段 | These strands establish … They leave open … | These lines of work establish … |
| 1 引言第 4 段 | We call the resulting problem… | We call this problem… |
| 3.2 第 1 句 | 带分号的长句 | 拆成三句 |
| 4、5 开头 | Section 3 defined… | Section 3 defines… |
| 4（写路径一段） | …so status alone cannot establish … and state must be reconciled … | 拆成两句，因果更清楚 |
| 6.2 | were invalid through … gaps | were invalid because of … gaps |
| 6.5 | the discrepancy and missing raw sample series and runtime snapshot | 三个并列项加标点 |

## 三、图表

JMS 要求表格是可编辑文本而不是图片、不要把不同的图拼成一个文件。原图 5 有五个面板，图 6 有两个，其中两块实际上是表格。

| 内容 | 原来的形式 | 现在的形式 | 数据来源 |
|---|---|---|---|
| 注塑克重曲线 | 图 5(a) | 图 5 | 与原图相同的归档样本（868 个采样点） |
| 记录的设定值请求 | 图 5(b) | 表 8 | 归档的任务记录 `e6-injection-missions.json` |
| 各场景的 IAE 对比 | 图 5(c)–(e) 与原表 5 | 表 7：逐块列出无写入 IAE、脚本策略 IAE、差值，以及各场景中位数、极值、有效对数 | `paired-summary.csv` 与离线重算报告 |
| 守卫路径的响应计数 | 图 6(a) | 表 9 | `process-window-ablation.csv` |
| 审批路线的前后设定值 | 图 6(b) | 图 6 | `approval-gate.csv` |
| 性质与既有机制的对照 | — | 表 2（新增） | 2.5 节 |
| 各组证据的溯源 | — | 表 5（新增） | 第 6 节各小节自述 |
| 实机走查 | 7 行的表 | 表 10：九个事件 | Data S1 |

图 1 至图 4 的编号不变。全部编号：图 1 流延膜示例；图 2 运行时结构；图 3 任务路径；图 4 写入路径；图 5 克重曲线；图 6 审批路线。表 1 相关工作治理矩阵（按各篇摘要核对，新增三行）；表 2 性质与既有机制；表 3 场景配置；表 4 性质覆盖；表 5 证据溯源；表 6 场景—协议探针；表 7 逐块 IAE；表 8 设定值请求；表 9 守卫比较；表 10 走查。

## 四、参考文献

从 24 条增加到 44 条，每条都在 Crossref、arXiv 或标准机构的页面上核对过。

| 用途 | 新增文献 |
|---|---|
| 引言开头的制造系统背景 | Lee 等 2015（Manuf Lett）；Monostori 等 2016（CIRP Ann）；Kusiak 2018（Int J Prod Res）；Lu 2017（J Ind Inf Integr）；Zhong 等 2017（Engineering）；Tao 等 2018（J Manuf Syst）；Wang 等 2024（Front Comput Sci） |
| 相关工作 | Leng 等 2021（J Manuf Syst）；Shi 等 2024（J Manuf Syst）；Lou 等 2025（J Manuf Syst）；Xu 等 2021（J Manuf Syst） |
| 与工业实践的对照 | Mahnke 等 2009（OPC UA 专著）；IEC 62443-3-3:2013；IEC 61850-7-2:2010；Sha 2001（IEEE Softw）；Hou 等 2025、Shi 等 2025、Xiang 等 2024（三篇 arXiv 预印本，智能体安全） |
| 审批环节的讨论 | Bainbridge 1983（Automatica）；Parasuraman 与 Manzey 2010（Hum Factors） |

格式：期刊名全部用 LTWA 缩写；25 个页码范围里 18 个写成缩短形式；7 条超过 6 位作者的文献只列前 6 位加 et al.；7 篇 arXiv 预印本标为 arXiv preprint 并附 DOI；5 个网址注明访问日期。

## 五、图件

| 图 | 处理 |
|---|---|
| 图 1 | 文件未变。设备行是 AI 生成插图的矢量化描摹，题注按政策披露：由 GPT-image2.6 生成后转为矢量 |
| 图 2 | draw.io 矢量重绘版，位图图标已换成矢量图标。源文件 `source/fig2-jms.drawio` |
| 图 3 | diagrams.net 原图导出的矢量图，内嵌 20 个图标位图（排版尺寸下约 1051 ppi） |
| 图 4 | 未变 |
| 图 5、图 6 | 用与原图相同的数据重画成单栏单图；图 5 图例去掉了 C0/C1 代号 |
| 图形摘要 | 13 × 5 厘米矢量图，内容取自正文结论，由脚本绘制 |

图 1、2、4、5、6 不含任何位图；六个图的字体全部嵌入。图 2、4、5、6 的题注写明由 Codex (GPT-6) 辅助以及作者核验；图 1 的题注写明由 GPT-image2.6 生成以及作者核验（均为作者 2026-11-28 确认的写法）。

## 六、需要作者确认的事项

已按作者 2026-11-28 的答复处理：图 1 的文生图工具为 GPT-image2.6；无利益冲突；不写致谢；AI 披露写 Codex (GPT-6) 用于语言润色和排版（图注和文末声明里原先提到的 ZCode 已按作者要求去掉）。

仍待作者确认：

1. **基金声明**（稿件里唯一剩下的占位，投稿信里也有同一处）。
2. **CRediT 作者贡献**。
3. 图 3 未加 AI 披露，前提是它没有用生成式 AI 工具制作。
5. **标题**：加入了 “in Manufacturing Systems”，不同意可改回。
6. **关键词**：Human-in-the-loop 换成了 Operator approval。
7. **由你决定的三件事**：是否公开代码并加可用性声明；是否把 6.2 和 6.5 移入补充材料；是否把省略方向时的默认值从向上改为拒绝。
8. **通讯作者**：该刊要求在系统里指定一位，稿件列了两位。

## 七、对我此前说法的更正

- 我在 `../REVISION-NOTES.md` 里写过 Computers in Industry 包的“图 1 已换成纯矢量版”，并把它当作不违反该刊 AI 图像规定的依据。这是错的：那张图是 AI 生成插图的矢量化描摹。投该刊前必须重画图 1。
- 此前 JMS 版用的是 `elsarticle` 类；重新核对作者须知后才发现该刊指向的是 CAS 模板，本版已更正。
- 此前图注只写了 “an AI tool”，不符合 Elsevier 政策对具体工具和版本的要求，本版已更正。

## 八、复现

`tools/` 里是全部脚本，`make_package.sh <overleaf-source> <工作目录> <包目录>` 把以下步骤串起来：

1. `build_jms.py`：读基线章节文件，套用本文件的改动，写出单文件 `Manuscript.tex` 并复制图件。
2. `build_jms.sh --bibtex`：用 `elsarticle-num` 跑 BibTeX；`prepare_bbl.py`：缩短页码。
3. `build_jms.py` 再次运行并传入处理过的 `.bbl`，把参考文献内嵌进 `.tex`。
4. 空目录里两遍和三遍 pdflatex；`fix_pdf_meta.py` 修正 PDF 元数据（CAS 类会把作者名写乱）。
5. `verify_jms.py`：对照作者须知的 107 项检查，本版全部通过。

CAS 模板的两点注意事项：浮动体必须写成 `[pos=t]` 这类键值形式，写 `[t]` 或 `[!t]` 会被推到文末；该类在标题区会产生一个 123.6 pt 的溢出盒，不含可见内容，用只有一个作者的测试文档也会出现。
