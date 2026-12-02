# REVISED-20261128 — TII 被拒后的改稿

TII 稿件 TII-26-11754 于 2026-11-27 被拒（附 Associate Editor 意见）。本目录是据此改写的独立副本；已投的两个包（`../TII-SUBMISSION-PACKAGE-FINAL`、`../TII-SUBMISSION-FINAL-20261123`）未改动。

## 当前目标：`journal-of-manufacturing-systems/`（Journal of Manufacturing Systems，单盲）

```
journal-of-manufacturing-systems/
├── upload/                                ← 上传这 10 个文件
│   ├── Manuscript-for-review.pdf          审稿用 PDF（16 页，本机编译）
│   ├── JMS-LaTeX-source-files.zip         LaTeX 源文件包（平铺：Manuscript.tex 与 6 个图）
│   ├── Title-Page.docx / Highlights.docx / Graphical-Abstract.pdf
│   ├── Declaration-of-Interest.docx       利益冲突声明（待确认）
│   ├── Cover-Letter.docx                  投稿信（基金一处待填）
│   └── Data_S1_walkthrough_records.csv、Data_S1_README.txt   补充数据
├── source-files/                          压缩包里的 7 个文件，供系统要求逐个上传时使用
├── source/                                参考文献、各文档的可编辑源、图 2 的 draw.io 源文件
├── tools/                                 构建、绘图、检查脚本
├── JMS-CHECKLIST.md                       作者须知逐条对照、前景评估、你要做的事、投稿步骤
├── REVIEW-JMS.md                          五个评审席位的意见、修改对照、仍需补的实验
└── CHANGES-FOR-JMS.md                     相对基线的全部改动及依据
```

稿件用该刊指定的 Elsevier CAS 模板排版，对照作者须知的 107 项自动核对全部通过。格式合规；**证据全部来自仿真**，五个评审席位的结论是修改后再投。投稿前必须处理的占位只剩**基金声明**（CRediT 角色草稿待确认）。步骤见 `JMS-CHECKLIST.md` 第四节。

## 备选：`computers-in-industry/`（Computers in Industry，双盲）

结构不变，共 13 个上传文件，逐条对照在 `computers-in-industry/SUBMISSION-CHECKLIST.md`。正文与 JMS 版相同（图 5、图 6 仍是拼接图）。**该包的图 1 是 AI 生成插图的矢量化描摹，而该刊不允许 AI 制作图像，投稿前必须重画。**

## 相对 TII 稿的主要变化（各改投版本共有）

- **定位重写**：从“系统介绍”改为“问题表述 + 运行时设计 + 符合性评估”。新增四个技术挑战、五条必需性质（P1–P5）、四个研究问题（RQ1–RQ4）和“性质—证据”覆盖表。
- **删除自我否定的表述**：AE 引号的 “introduces no new control law or agent-reasoning algorithm” 和两处 “The contribution is system integration”。
- **实机走查写进正文**，事件记录整理为补充数据 Data S1。
- **模拟评审后的修改**：与工业界既有做法的对照、范围与信任假设、证据溯源表、对相关工作的公平概括、走查的精确表述、术语定义等。详见 `journal-of-manufacturing-systems/REVIEW-JMS.md`。
- **事实性修正**：图 4 的标签与题注、219 的解释、IAE 定义、注塑基线质量、审批路线夹具所用工具、贡献列表的章节引用。详见 `REVISION-NOTES.md`。

没有新增实验，原有数值没有改动。

## 其他文件

| 文件 | 内容 |
|---|---|
| `REVISION-NOTES.md` | 审稿意见逐条对应表、新增内容的证据来源、2026-11-28 的更正 |
| `JOURNAL-OPTIONS.md` | 期刊调研与推荐 |
| `manuscript-revised.pdf`、`overleaf-source/`、`overleaf-source.zip` | 同一正文的 IEEE 双栏版本（14 页），正文是各改投稿的基线 |
| `Cover-Letter-IEEE-Access.md`、`HIGHLIGHTS.txt`、`SUBMISSION-MATERIALS.md` | IEEE Access 方案的材料（标题、摘要为模拟评审前的旧版，使用前需同步） |

## 还需要你做的

见 `journal-of-manufacturing-systems/JMS-CHECKLIST.md` 第四节，以及 `REVIEW-JMS.md` 第四节列出的实验。**投稿本身只能由你完成。**

本目录的内容尚未提交到 Git。构建脚本在 JMS 包的 `tools/` 里有一份副本，工作副本在 `D:\codes\ABO\jms-submit-20261128\tools\`（仓库之外）；Computers in Industry 包的脚本在 `D:\codes\ABO\tii-resubmit-20261128\tools\`。
