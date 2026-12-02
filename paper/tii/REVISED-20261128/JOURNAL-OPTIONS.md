# 期刊调研与推荐（2026-11-28）

针对 TII 审稿意见（“系统工程报告而非科学研究”“技术挑战未定义”“自认无新算法的中间件”“验证不足”）做的调研。事实来自期刊官网的作者须知（调研当日读取），标注“未核实”的是没能从官方页面确认的内容。影响因子、周期等数据会变，投稿前请再到官网核对一次。

## 结论

| 顺位 | 期刊 | 一句话判断 |
|---|---|---|
| **首选** | **Computers in Industry**（Elsevier） | 范围说明里明确欢迎“新技术或已有技术使能能力……智能体”的应用型研究，接受有更广泛意义的案例研究；双盲；有免费的订阅出版路线；篇幅上限约 1 万词，当前稿约 9,100 词 |
| 立即可投的 IEEE 方案 | IEEE Access | 唯一明确接受“实验和/或仿真”研究、且有应用研究类别的 IEEE 刊；4 周左右出结果；**现在的 IEEE 双栏稿可直接投**；版面费 2,160 美元 |
| 预算充足、要高影响因子 | Journal of Industrial Information Integration（Elsevier） | 范围最贴近（2026 年发过 “Industrial Model Context Protocol”），影响因子 11.2；版面费 3,500 美元且已无免费路线；投稿后 7 天左右先过编辑部筛查 |
| 保底 | Applied Sciences（MDPI） | 2026 年发过与本文类型几乎相同的 AAS–OPC UA–LLM 中间件论文；门槛低、周期短，期刊声望远低于 TII；版面费未核实 |

**不建议**：IEEE T-ASE、IEEE Systems Journal、IEEE Transactions on Industry Applications、IEEE Open Journal of Industry Applications、Engineering Applications of Artificial Intelligence、ISA Transactions、Control Engineering Practice、Advanced Engineering Informatics（见下文原因）。

## 逐刊要点

### Computers in Industry（Elsevier）— 推荐

- **范围**（作者须知原话）：发表工业信息技术领域的 “application-oriented research papers”；“Demonstration of enabling capabilities of new or existing technologies such as … intelligence agents are also welcomed.”；“Individual case studies can be included here, provided the relevance of the study is clearly mentioned in a broader context.”；文章须 “Application-oriented with a generalised message”。
- **篇幅**：“upper limit is around 10,000 words”。
- **费用**：订阅路线不向作者收费；可选开放获取 4,190 美元。
- **审稿**：双盲。官网数据 6 / 59 / 277 天（初审、外审、投稿到录用）。
- **同类先例**：LLM 数字助手用于装配制造（2024，10.1016/j.compind.2024.104129）；基于智能体的 SysMLv2 模型生成（2025，10.1016/j.compind.2025.104350）。
- **投稿格式**（见文末清单）：初投必须提交 `.tex` 源文件，不接受只交 PDF；Highlights 必交；标题页与匿名稿分开。
- **风险**：审稿人仍可能追问“只有仿真”；对“单一系统”的论文要求讲清楚更普遍的意义。修订稿的问题表述、五条性质和符合性评估方法就是为此准备的。
- 来源：https://www.sciencedirect.com/journal/computers-in-industry/publish/guide-for-authors

### IEEE Access

- **范围**：“Results of original research or development in science and technology across all IEEE fields of interest”。研究论文类别允许 “physical experiment and/or simulation”，另有应用研究类别。
- **篇幅**：无页数上限、无超页费（建议 20 页以内）。
- **费用**：全开放获取，每篇 2,160 美元（2026 年 IEEE 版面费表）。
- **审稿**：单盲；约 4 周出结果；录用率约 20%；允许重投一次。
- **同类先例**：经 Model Context Protocol 调用工具的 LLM 智能体（2026，10.1109/ACCESS.2026.3653992）；面向运维的小语言模型智能体（2025，10.1109/ACCESS.2025.3544637）。
- **风险**：编辑部的创新性筛查。另外稿件须 “present a clear advance over the state-of-the-art”，投稿信要把这一点说清楚。
- 来源：https://ieeeaccess.ieee.org/authors/submission-guidelines/ ，https://ieeeaccess.ieee.org/about/article-processing-charges

### Journal of Industrial Information Integration（Elsevier）

- **范围**：“industrial integration and informatization”“information integration”，与本文最贴近。
- **费用**：3,500 美元；2027 年 1 月 1 日起转为纯开放获取，没有免费路线。
- **审稿**：双盲；7 / 72 / 188 天；影响因子 11.2；要求数据存档。
- **同类先例**：“Industrial Model Context Protocol (I-MCP)”（2026，10.1016/j.jii.2026.101236）。
- **风险**：7 天的编辑部筛查，门槛高。
- 来源：https://www.sciencedirect.com/journal/journal-of-industrial-information-integration

### 为什么不建议其余几本

| 期刊 | 原因 |
|---|---|
| IEEE T-ASE | 作者清单要求 “Experiments should include numerical comparisons with previously published methods”（除非给出令人信服的理由），录用率约 18%；以本文目前的证据，很可能重演 TII 的结论。必须另写 100–300 词的 Note to Practitioners。“Agentic Foundation Models for Smart Manufacturing” 专刊的截稿日是 2026-09-01，已过 |
| IEEE Systems Journal | 范围页写明 “Papers considering one single system” 不在范围内；2024–2026 年没有检索到 LLM 智能体论文 |
| IEEE Transactions on Industry Applications | “Presentation First Policy”：必须先在 IAS 会议上报告过才能投 |
| IEEE Open Journal of Industry Applications | “Expects hardware-based experimental results”，缺少的 “will not be considered” |
| Engineering Applications of Artificial Intelligence | 摘要未写明 AI 方面的贡献会被直接退稿；本文恰恰不提出新算法 |
| ISA Transactions | 应用类论文要求中试或全厂实验数据 |
| Control Engineering Practice | 要求控制理论的应用，并须与已有方法比较 |
| Advanced Engineering Informatics | “papers that discuss software engineering issues only are not in the scope”；有一期 “trustworthy agentic-AI engineering systems” 专刊据称 2026-12-31 截稿（来自期刊主页，未进一步核实） |

## 若选 Computers in Industry：还缺什么

1. **模板转换**。现在的稿子是 IEEEtran。Computers in Industry 要求提交 `.tex` 源文件，双栏排版只允许用于 LaTeX 投稿；稳妥做法是转成 Elsevier 的 `elsarticle` 类再投。这一步我可以在你确认选刊后做。
2. **Highlights**：3–5 条，每条含空格不超过 85 个字符，单独文件。草稿见 `HIGHLIGHTS.txt`。
3. **标题页**（单独文件，含作者、单位、通讯作者、致谢、基金、利益冲突声明）和**匿名稿**（不含上述信息；自引用用第三人称；清除文件属性里的作者名）。Elsevier 的双盲指南还要求匿名稿不带基金来源。
4. **利益冲突声明**：用 Elsevier 的声明工具生成 Word 文件，投稿时上传。
5. **数据可用性**：给出数据链接，或说明为何没有。本文属于后者，说明文字见 `SUBMISSION-MATERIALS.md`。
6. **生成式 AI 使用声明**：首次投稿时就要放在稿件末尾（已有，需作者核对）。
7. **CRediT 作者贡献**和基金信息：必填，放标题页。
8. 投稿信草稿：`Cover-Letter-Computers-in-Industry.md`；IEEE Access 版本：`Cover-Letter-IEEE-Access.md`。

Computers in Industry 的作者须知没有要求披露稿件曾被其他期刊拒稿；是否在投稿信里主动说明，由你决定。

## 这份调研不能保证的事

- 任何期刊都不能保证录用。按 TII 编辑的意见，本文最薄弱的仍是“只有仿真”。改写定位能消除“自我否定”和“没有问题表述”两点，但补不了实验。
- 各刊的周期、费用、影响因子均为调研当日的官网数据。
- 调研只覆盖了上表所列期刊，没有做穷尽检索。
