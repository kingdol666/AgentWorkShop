# Journal of Manufacturing Systems 初投稿件

[初投终检与作者确认单](JMS-FINAL-SUBMISSION-CHECK.md)记录本轮终检、待确认材料和门户操作。

*Production-aware admission and traceability for agent-initiated setpoint writes in manufacturing systems*  
2026-12-01 作者确认版，以通过终检的上一版为基线。投稿文件集中在 [upload](upload/)。按 [JMS 文件清单](JMS-INITIAL-SUBMISSION-REVIEW.md) 和门户当场显示的类别上传。

| 文件 | 内容 |
| --- | --- |
| [审稿 PDF](upload/Manuscript-for-review.pdf) | Elsevier CAS 双栏，16 页，带行号。8 幅图、11 张可编辑表、1 个算法、47 条参考文献。 |
| [LaTeX 和图件 ZIP](upload/JMS-LaTeX-source-files.zip) | 可编译的主文档及 8 份独立图件。门户要求分开上传时，使用 [LaTeX-and-figures](upload/LaTeX-and-figures/) 中的同批文件。 |
| [标题页](upload/Title-Page.docx)、[Highlights](upload/Highlights.docx)、[图注](upload/Figure-Captions.docx) | 可编辑 Word 文件。门户填写用的题名、摘要、关键词和附件说明见[投稿平台文案](source/Submission-Materials.md)。 |
| [投稿信](upload/Cover-Letter.docx)、[利益冲突声明](upload/Declaration-of-Interest.docx) | 已按作者确认补全。 |
| [S1 事件表](upload/Data_S1_walkthrough_records.csv)、[采样桶](upload/Data_S1_part_mass_windows.csv)、[字典](upload/Data_S1_README.txt) | 9 个走查事件，24 个采样桶，6 个可复算质量均值。 |
| [S2 时序](upload/Data_S2_regulation_run_samples.csv)、[写入台账](upload/Data_S2_write_ledgers.csv)、[厚度剖面](upload/Data_S2_cross_web_profiles.csv)、[字典](upload/Data_S2_README.txt) | BOPET 单次运行的 439 条采样、5 笔对账和 512 行剖面。 |
| [S3 早期实验数据](upload/Data_S3_earlier_simulator_records.zip) | 探针、准入与审批、控制对照、设定值请求和 LLM 试行。包含 24 条逐臂指标、4,292 条采样记录、数据字典和归档校验值。 |
| [图 7 draw.io 母版](figures/Figure_7.drawio)、[图 8 Origin 工程](figures/Figure_8.opju) | 编辑源。图 7 是"扰动状态 | 环形治理流程 | 写入后状态"三栏式：五个编号节点、实线记录路径、虚线 design-only return、入/出箭头、状态标签均可编辑，按 `\textwidth` 原尺寸（1 px = 1 pt）导出；图 8 保留作者指定的 PDF 与 Origin 工程。 |
| [图 1 PDF](source-files/Figure_1.pdf)、[draw.io 母版](figures/Figure_1.drawio)、[生成脚本](tools/make_fig1_drawio.py) | AI 生成的概念设备插画（非现场照片、非实验观测）与顶部四步时序条、写入/观测步骤卡、设备标签和接口图例拼合；卡片、箭头、标签均为 draw.io 原生对象。图 2 保留作者选定的布局，并提供[全矢量 PDF](figures/Figure_2.pdf)与[可编辑 Draw.io 母版](figures/Figure_2-vector.drawio)。 |

## 研究问题、验收与版面

图 1 先提出线速扰动下的写入准入与证据区分问题。第 5 节给出运行路径，第 6 节按三个问题验收，第 7 节对应回答。第 6.7 节、图 7、图 8 和表 11 分别提供同次运行的实验步骤、界面记录、测量序列和写入对账。注塑走查与 BOPET 使用同名提案工具的不同版本，前者显示批准后仍可能拒绝派发，后者显示成功派发后各类记录的区别。过程轨迹、固定时间窗对比和语言模型试行按探索性证据报告。
本轮对照运行日志、采样、回执及台账更新正文和补充材料。表 10 用 N/A 标记未派发、无适用批次回读的事件 1–4，用 NR 标记未留存独立质量窗口的事件 1–3。事件 4 的 31.25 g 不是写入结果，事件 9 的均值是 31.67 g。BOPET 样本使用壁钟窗口，20 倍为标称倍率；按数据两端复算的孪生时钟跨度比为 19.68。各结果与对应存档的关系见[数据一致性报告](DATA-CONSISTENCY-AUDIT.md)。

走查区分提案所写区间和配方配置，并说明 25 秒为查询等待时间。S3 加入三条授权绑定用例，字典区分终态质量标记和写入准入结果。每个投稿补充文件的英文说明见[投稿平台文案](source/Submission-Materials.md)。

图 1、图 3 分别与首次正文引用同在第 1、5 页。第 6 页右栏完整排入算法 1，固定步长与时序的说明接在算法后。第 12 页双栏均排至接近版芯下缘。图 7 与图 8 分别在第 12、13 页，表 11 紧随图 8。19 个图表中 12 个与首次正文引用同页，其余 7 个在相邻页。保留 CAS 默认图注间距，收紧图注与后续正文之间的浮动体留距。第 16 页参考文献双栏排至距版芯下缘均约 6 pt。

本版更新标题，重修摘要、引言、方法、结果解读和讨论，并同步投稿信、标题页、利益声明、图注、Highlights 和门户文案。图 1 的设备图沿用指定基线，图注将 48.1 s 明确归于孪生台账。图 7 和图 8 仍使用运行器记录的派发结果时间。解释性图件的 AI 工具、版本和用途见对应图注和文末声明。图 5 和图 6 的脚本辅助见方法，两图可从 S3 投稿 ZIP 直接重绘。

本地 149 项格式与打包检查、53 项 BOPET/图件检查及 S1–S3 复算通过。独立从投稿 ZIP 编译的 16 页与审稿 PDF 逐页文字和 144 dpi 渲染像素一致。8 个补充资料与指定基线逐字节一致。选题评估、证据边界和期刊页面访问限制见 [JMS 初投核对清单](JMS-INITIAL-SUBMISSION-REVIEW.md)。

## 作者确认与门户提交

作者已确认两项基金及资助方角色、主通讯作者、无利益冲突、终稿批准和公开状态、AI 内容核查与图件数据分享授权。两项基金为 2026 Youth Innovation Fund（TD01126001Y）和安徽省联合基金项目 “Research on Key Equipment for Optical Film Production”（TD01123004Z）。Liangbin Li 为主通讯作者，Jungen Chen 为共同通讯作者。资助信息、作者声明与图注在审稿 PDF、编辑源件及相应 Word 附件中同步。

第一作者 Haozheng Zhang 可用本人的 JMS Editorial Manager 账号建稿、上传附件，并使用[门户文案](source/Submission-Materials.md)填表。生成 PDF 前，将已注册的 Liangbin Li 指定为门户通讯作者。Haozheng Zhang 发起生成 PDF，随后由 Liangbin Li 登录核对并批准投稿。 [Elsevier 作者批准流程](https://www.elsevier.support/publishing/answer/how-can-i-approve-my-submission)

本包采用最近可查的 JMS 初投格式记录和 Elsevier 现行公开政策。JMS 作者指南原页本次返回 403，门户实时文件类型以实际界面为准。本文选题落在制造系统集成与运行治理范围，过程验证基于仿真。编辑初筛会独立评估结果的适用性及新颖度。[JMS 作者指南](https://www.sciencedirect.com/journal/journal-of-manufacturing-systems/publish/guide-for-authors) · [期刊范围](https://shop.elsevier.com/journals/journal-of-manufacturing-systems/0278-6125)

## 重建与核对

当前稿件的构建入口是 tools/build_package.py。历史转换脚本保留供溯源。以下命令从本目录运行。构建版式核验依赖 pdfLaTeX、Elsevier CAS、Poppler、PyMuPDF 和 Pillow。

~~~text
python -I tools/make_fig1_drawio.py
python -I tools/prepare_fig7_print.py
bash tools/export_figures.sh Figure_1 Figure_7
cp figures/Figure_1.pdf figures/Figure_7.pdf source-files/
python -I tools/prepare_evidence_supplements.py
python -I tools/sync_abstract.py
python -I tools/sync_captions.py
python -I tools/build_package.py
python -I tools/check_supplements.py
python -I tools/check_claims.py
~~~

图 2 的母版及重建方法见[图件说明](figures/README.md)。用以下命令从已交付的 S3 重绘图 5 和图 6。

~~~text
python -I tools/make_fig5_jms.py upload/Data_S3_earlier_simulator_records.zip Figure_5-reproduced.pdf
python -I tools/make_fig6_jms.py upload/Data_S3_earlier_simulator_records.zip Figure_6-reproduced.pdf
~~~
