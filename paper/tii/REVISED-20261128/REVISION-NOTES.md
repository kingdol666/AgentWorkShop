# 修订说明：针对 IEEE TII 审稿意见的改稿

日期：2026-11-28。基线：投给 TII 的版本（稿号 TII-26-11754，PDF SHA-256 前 16 位 `fa9b31ecb9e994cf2c0b`）。本目录是独立副本，已投的 `TII-SUBMISSION-PACKAGE-FINAL` 与 `TII-SUBMISSION-FINAL-20261123` 未改动。

## 一、审稿意见拆解

决定信只附了 Associate Editor（AE）的意见，没有审稿人意见；从投稿到决定只有两三天，属于编辑层面的快速拒稿。AE 的四点判断：

| # | AE 原话要点 | 实质问题 |
|---|---|---|
| 1 | “system engineering report rather than a scientific study” | 没有把研究对象写成一个可检验的问题 |
| 2 | “specific technical challenges are not clearly defined and addressed” | 引言没有列出挑战，也没有把设计逐条对应到挑战 |
| 3 | “integration middleware that the authors explicitly state introduces ‘no new control law or agent-reasoning algorithm’” | 稿件自己给出了否定贡献的说法；相关工作一节还两次写 “The contribution is system integration” |
| 4 | “validation … insufficient, which is not consistent with the illustrative case in Fig. 1” | 图 1 是工业产线示例，正文却没有说明它参与了哪些实验；测试床只用 “simulated scenes, mock-driver fixtures” 带过 |

第 3 点里被 AE 加引号的那句话，以及两处 “The contribution is system integration”，都出自原稿原文（原 `introduction.tex` 第 4 行、`related.tex` 第 36、39 行）。

## 二、逐条修改

| AE 意见 | 修改内容 | 位置 |
|---|---|---|
| 1、2：没有科学问题、没有技术挑战 | 新增问题表述：四个技术挑战（权限与访问、上下文/路线相关的准入、证据分离、入口一致性）、五条必需性质 P1–P5、四个研究问题 RQ1–RQ4，以及“性质—证据”覆盖表 | 摘要；I；III-A；VI 开头与表 III |
| 1：系统工程报告 | 评估改为按研究问题组织，每个小节回答对应问题；讨论先逐条回答 RQ，再写解释、效度威胁和未来工作 | VI-A 至 VI-F；VII |
| 3：自我否定的贡献表述 | 删除 “introduces no new control law or agent-reasoning algorithm” 和两处 “The contribution is system integration…”；改为正面陈述：问题表述、运行时设计、符合性评估、证据边界分析四项贡献 | I；II-A、II-C、II-D |
| 3：像“中间件” | 标题加入 “and Its Conformance Evaluation”，并说明为何用符合性而非控制性能来评估（越界写入被放行是正确性缺陷，闭环误差反映不出来） | 标题；I；摘要 |
| 4：验证与图 1 不一致 | 说明集成检查就是在图 1 的流延膜预设上跑的（五条线、每条线一种协议），并列出 17 个阶段覆盖的内容；测试床写明是带真实协议驱动栈的 PLC 仿真器 | I；VI 开头；VI-A |
| 4：验证不足 | 新增“实机走查”小节和表 VI：部署版平台、真实协议驱动栈、操作员通过控制台审批卡做人工批准，记录 7 次请求的结果 | VI-D；表 VI |

没有新增任何实验，也没有改动原有数值。

## 三、新增内容的证据来源

| 正文内容 | 证据文件 |
|---|---|
| 实机走查（VI-D、表 VI）的 7 行结果、节点量程 20–110 bar、步长限 1.8 bar、试验节拍 300 s、过程量采样方式 | `TII-SUBMISSION-FINAL-20261123/supplementary/live-runtime-20261124/` 下的 `README.md`、`evidence/steps.json`、`evidence/invoke-reject.json`、`evidence/invoke-main.json`、`evidence/runtime-state.json`；S7（`Supplementary-File-S7-20261124.pdf` 第 9 页）已有同样描述 |
| 集成运行的 17 个阶段覆盖面（供给、每条线的取数与受治理读写、四条线上的脚本化工具级闭环、审批后写入与回读、配方与回滚记录、第二预设的可移植性） | `Supporting-Evidence-S7.zip` 内 `07-source-archives/S7-core.zip` 的 `01-paper-evidence/20261101103641-9j8-run.json`（`phases`、`checks`、`env.preset = cast-film-physics`） |
| “未由语言模型驱动” | 同上：`env.agentHarness = "(none)"`；P4 标题注明“不经 LLM” |
| 测试床使用真实协议驱动栈 | `evidence/runtime-state.json` 的端口表（Modbus TCP 16086、RTU 15086、OPC UA 5877、MQTT broker 51830）；E1 脚本 `tools/source-snapshot/scenario-protocol-probes.mjs` 使用 `ensureSimulator` 与逐节点 `node.driver` |
| benchmark 模式豁免步长/间隔/保持窗 | 同一脚本头部注释 |

## 四、顺手修正的事实性问题

- **图 4 与题注**：原图把两条路线都标成 “per Algorithm 1 and Eq. (3)”，而式 (3) 只定义在线单节点区间，配方下发的限值规则在 V-A 另有说明。图中改为 “limits follow the route”，题注写明两者的区别；“setpoint readback” 改为 “optional readback”。
- **219 的解释**：原稿写“一次结构探针未采集”。探针脚本注释显示，双拉线露点端点的第 4 个候选值（−50）落在该端点量程内，在发出前被过滤，并非丢失的请求。
- **IAE 定义**：`e6-paired.mjs` 第 278 行是对目标中心值的梯形积分，正文补上了这一句。
- **注塑基线质量**：原稿写“任务日志报告 31.2 g 基线”。归档 `mission.json` 的三个值是 31.242、31.2225、31.274 g，已逐个列出。
- **审批路线四次调用**：归档 `approval-gate-run.json` 显示它们直接调用了 `optimization_explore`（脚本决策），原稿“该路线未被执行”的说法与之冲突，已改写。
- **`optimization_explore` 与 `recipe_trial`**：原稿第六节开头一句“该路线在已报告的运行中未被执行”删去；现在脚本对照用 `recipe_trial`、审批路线夹具直接调用 `optimization_explore`、大模型试跑走 OMP harness，三者分清。
- **图 2**：`FeedBack` 改为 `Feedback`（这个标签来自当初为修虚线箭头叠加的文字层，不是你原图的写法）。`Set Param Point`、`Detect Line` 两个标签保留原样，是否改成 `Setpoint`、`Process signal` 由你决定。
- 缩写首次出现位置：PLC 移到引言，DAQ 在图 1 题注定义，`OPC UA`、`MQTT` 不再重复展开；`channel` 在首次出现处说明。

## 五、需要作者确认的事项

1. **标题**：现为 “From Online Data Acquisition to Governed Setpoint Operations: A Configuration-Driven Runtime for Industrial Agents and Its Conformance Evaluation”。如要保留原标题，只改 `main.tex` 的 `\title` 和 `pdftitle`。
2. **AI 使用声明**：原稿只写 Codex (GPT-6)。本轮由 ZCode 重写了摘要、引言、评估和讨论，声明已写成两者并列。请按实际情况核对工具名称与范围。
3. **实机走查进入正文**：这部分原先只在 S7。正文写的是“操作员在控制台审批卡上做出批准”，没有涉及人体数据；如与事实不符请指出。
4. **数据可用性**：声明写“走查记录已保留”。若期刊要求，可把 `live-runtime-20261124/evidence/*.json`（不含界面截图）作为补充数据提供。
5. **集成运行的阶段描述**：只列了阶段标题层面的事实（77 项断言全部通过）。若你想在正文报告其中某项数值结果（例如审批后回读 146 对期望 145.5），需要先核实两次运行都一致。

## 五、为改投 *Computers in Industry* 另做的改动

该刊作者须知（2026-11-28 读取）与 TII 不同之处及处理：

- **生成式 AI 与图像**（2026-11-28 更正）。作者须知：“We do not permit the use of Generative AI or AI-assisted tools to create or alter images in submitted manuscripts.” 原 TII 稿的图 1 含一块文生图的设备行（稿件的声明里自己写了）。我当时写“图 1 已换回纯矢量版（Matplotlib 绘制，无位图）”，**这个说法不对**：`fig1-vectorized-20261109.pdf` 虽然不含位图，但它是 AI 生成插图的矢量化描摹（含 13,681 条贝塞尔曲线，文件名即 vectorized，配套脚本 `make_fig1.py` 写明设备行来自 ImageGen 插图）。按本刊规定它仍属 AI 制作的图像。**投 Computers in Industry 之前必须重画图 1**；JMS 的规定允许这类示意图，条件是在图注和声明中披露，JMS 版已照此处理。
- **图 2、图 3**。图 3 的 PNG 内嵌 diagrams.net 源文件，据其导出矢量 PDF；导出文件里保留了 20 个图标位图，排版尺寸下约 1051 ppi。图 2 的 PNG 没有任何来源信息，标签风格像图像生成模型的产物；为稳妥起见换成此前在 draw.io 里重绘的矢量版（标签为 “REST / MCP tool calls”“Setpoint”“Process signal”）。该矢量版里原有一个 117 × 109 像素的位图图标，2026-11-28 已换成矢量图标，现在不含位图。你若确认原图 2 不是 AI 生成的，可以换回。
- **图件元数据**。6 个图的 PDF 元数据统一清空作者字段，渲染逐像素不变。我之前说“6 个都是矢量 PDF”不准确，实际情况以上两条为准。
- **交叉引用更正**（2026-11-28）。贡献列表第 2 条原来排成 “(Sections 3–5.2.)”，把第 5 节指成了 5.2 小节。已改为句首写法 “Sections 3–5 present …”，`Manuscript.tex` 与参考 PDF 已重新生成并复核（13 页，36 项检查通过，空目录两遍编译逐页一致）。
- **参考文献**。改为 Elsevier 数字式并内嵌在 `.tex` 里（投稿系统会拍平目录，不能依赖 BibTeX）。24 条逐条在线核对：17 个 DOI 经 Crossref 解析且第一作者、年份吻合；4 篇 arXiv 的 abs 页面标题一致（其 DOI 由 DataCite 注册）；MCP 规范页、ISA-88、ISA-95 三个页面于 2026-11-28 访问，访问日期已写入。预印本统一标注 “arXiv preprint”。期刊与会议名由缩写改为全称。
- **补充数据 Data S1**。作者须知要求研究数据存档或说明原因。把实机走查的 9 条事件（含两次因节拍被拒的批准）从 `steps.json`、`platform-record.json`、`invoke-reject.json` 整理成英文 CSV；脚本核对表 6 的 7 行与之一致。原始记录含中文工具消息，未直接随稿提交。
- **格式**。单文件 `Manuscript.tex`，`elsarticle` 类，行号，数字章节引用；纯 ASCII；单位 bar 首次出现处注明 1 bar = 100 kPa；参考文献表左对齐。空目录里两遍 pdflatex 的编译结果与参考版逐页文本一致。
- **标题页与投稿信**的作者、单位、邮箱取自你为 TII 准备的 `IEEE-TII-Title-Page.docx`；CRediT 角色、基金、电话为待填项。

## 六、仅靠改文字解决不了的问题

以下各点是 AE 第 4 点的根子，换刊后仍可能被问到：

- 没有物理装置或硬件在环实验。
- 三次大模型驱动的试跑都没达标，没有一条保留完整的“观测—意图—下发”链路。
- 审批后的绑定重验证、审批过期、并发写入没有测试；任务入口与直接入口没有做过匹配对照。
- 脚本对照的批次选择规则没有留档，也没有控制器基线。
- 11 月实验缺少完整的服务镜像快照和逐请求日志。

要实质性提高命中率，最值得补的是：一条保留完整记录的大模型驱动任务链路，以及一次审批等待期间篡改绑定的故障注入。

## 七、Journal of Manufacturing Systems 版（2026-11-28）

改投目标随后定为 *Journal of Manufacturing Systems*（单盲评审）。该刊的投稿包在 `journal-of-manufacturing-systems/`，相对本目录的基线另做了这些改动：拆分拼接图、把两块图片表格改成可编辑表格、补充 11 条制造系统领域的参考文献、重选关键词、加作者信息和各声明节、新增 7.3 节 “Implications for Practice”、做图形摘要。逐项说明见 `journal-of-manufacturing-systems/CHANGES-FOR-JMS.md`，投稿步骤见同目录的 `JMS-CHECKLIST.md`。Computers in Industry 包里的图 5、图 6 仍是拼接图；如改投该刊，建议把 JMS 版的这些做法同步过去。

同日第二轮对基线正文做了逐句润色（不改变事实与数值），并给引言加了文章结构段。

同日第三轮按五个独立评审席位的意见修改（期刊匹配、方法学、领域、跨学科、魔鬼代言人），并把稿件迁到该刊指定的 Elsevier CAS 模板：新增与工业界既有做法的对照（2.5 节）、范围与信任假设、证据溯源表、对相关工作的公平概括、走查的精确表述、术语定义等；参考文献增至 44 条。评审结论是修改后再投，主要缺口是证据全部来自仿真。评审意见与修改对照见 `journal-of-manufacturing-systems/REVIEW-JMS.md`，全部改动见同目录的 `CHANGES-FOR-JMS.md`。三个版本已按同一基线重建（JMS 16 页、Computers in Industry 15 页、IEEE 14 页）。
