# REVISED-20261128 — 论文归档与入库说明（2026-12-02）

本目录是 JMS（Journal of Manufacturing Systems）BOPET 投稿的修订工作区。
工作区总计约 **1.1 GB / 2,833 个文件**，其中包含 10 余份按日期命名的**整包快照**
（每份 ~65–109 MB，绝大多数文件（图、PDF、数据）在快照之间重复）。

## 已纳入 git 的权威内容

| 目录 | 说明 | 大小 |
|---|---|---|
| `overleaf-source/` | 可编译 LaTeX 源（tex/bib/图） | ~4.3 MB |
| `JMS-BOPET-initial-submission-author-confirmed-20261201/` | **作者确认的最终投稿包**（source/source-files/figures/upload/evidence/tools） | ~99 MB |
| `jms-bopet-evidence-20261129/` | 证据与复现材料（JSON/PDF/PNG/MD/CSV/log） | ~8.5 MB |

## 已纳入的根级材料

`README.md`、`REVISION-NOTES.md`、`SUBMISSION-MATERIALS.md`、`JOURNAL-OPTIONS.md`、
`HIGHLIGHTS.txt`、`Data_S1_*`、两封 Cover Letter、`manuscript-revised.pdf`、
`overleaf-source.zip`、`computers-in-industry/`。

## 未纳入 git 的本地快照

以下按日期命名的历史整包快照**保留在本机**，未提交（与上述权威包内容高度重复，
全部入库会让仓库增加 >1 GB，影响克隆与 CI）：

- `JMS-BOPET-submission-20261129/`、`journal-of-manufacturing-systems-bopet-20261129/`、
  `journal-of-manufacturing-systems-bopet-polished-20261129/`、
  `JMS-BOPET-initial-submission-20261129/`、`...-polished-20261130/`、
  `...-restored-figures-20261130/`、`...-experiment-figure-20261130/`、
  `...-annotated-equipment-20261130/`、`...-preflight-20261201/`、
  `...-editorial-20261201/`、`journal-of-manufacturing-systems-bopet-figures-reconstruction-20261129/`

如确需全量归档，建议打包为 release 资产（zip）或外部归档，而不是直接进 git。

## 复现

```bash
cd overleaf-source && latexmk -pdf -interaction=nonstopmode main.tex
```

最终 PDF 与校验清单见 `JMS-BOPET-initial-submission-author-confirmed-20261201/JMS-FINAL-SUBMISSION-CHECK.md`。
