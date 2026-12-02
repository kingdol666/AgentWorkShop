# 插入说明（不改原稿）

目标稿件：`../journal-of-manufacturing-systems/source-files/Manuscript.tex`（16 页，6 图 10 表）。
本包已经把新小节插入到该稿的**副本**：`Manuscript-with-bopet.tex`，并编译出 19 页的
`Manuscript-with-bopet.pdf`。原目录的 `Manuscript.tex`、`Manuscript-for-review.pdf` 没有被改动。

## 1. 正文插入

1. 把 `Figure_7.pdf`、`Figure_8.pdf`、`Figure_9.pdf`、`Figure_10.pdf` 复制到 `Manuscript.tex`
   所在目录（与 `Figure_1.pdf` … `Figure_6.pdf` 并列）。
2. 把 `bopet-section.tex` 复制到同一目录。
3. 在 `Manuscript.tex` 中找到：

```latex
These pilot episodes therefore answer RQ4 negatively for the tested model and task, and they do not estimate agent success, approval effects, or physical execution.

\section{Discussion}
```

在两者之间插入：

```latex
\input{bopet-section.tex}
```

4. 用 `pdflatex` 编译两遍。小节编号自动成为 6.7；图自动编号为 7–10；表自动编号为 11。
   本包副本的编译结果是 19 页，除 CAS 模板标题区固有的 123.6 pt 溢出盒外，无新的
   overfull box（`build-check.log`）。

## 2. 建议同步改的三处

### 2.1 表 5（证据溯源）加一行

在 `tab:provenance` 的 `Twin demonstration` 行之后加：

```latex
BOPET twin demonstration (Section~\ref{sec:eval-bopet}) & Version 0.22.1 & Production
(manual writes; step limits at documented values) & BOPET-1 digital twin & Platform REST write
endpoint; five protocol drivers & Plant journal, platform ledger, run JSON/JSONL, figures,
CSV data \\
```

如列宽不够，可把 `Production (manual writes; step limits at documented values)` 简化为
`Production (manual writes)`。

### 2.2 7.4 节（Threats to validity）补一句

在 `\emph{External:}` 段末、`The properties constrain single requests` 之前加：

```latex
The BOPET demonstration in Section~\ref{sec:eval-bopet} is also simulation-in-the-loop: it adds
a second, independently implemented plant and a product-quality outcome, but it does not provide
a physical or hardware-in-the-loop validation.
```

### 2.3 摘要与 Highlights（可选，注意字数）

摘要目前 245 词（上限 250），直接加句会超限。若要把 BOPET 结果写进摘要，建议**替换**现有的
走查句，而不是追加：

原句：

```latex
A walk-through on the live runtime with operator approvals showed that an approved request can
still be refused by the write guards.
```

替换为：

```latex
A walk-through on the live runtime with operator approvals showed that an approved request can
still be refused by the write guards; on an independently built BOPET digital twin over five
protocols, a governed pump write restored thickness after a throughput step and a tighter band
reduced cross-direction 2$\sigma$.
```

替换后约 264 词，仍超 250；需要从摘要其他句子删去约 15 词（例如把最后一句的
`revalidation after an approval wait, entry-path parity, and physical-plant validation remain open`
压缩为 `revalidation after approval, entry-path parity, and physical validation remain open`）。
不修改摘要也完全可以：BOPET 证据放在 6.7 节，摘要保持现有的保守口径。

Highlights 目前 5 条（上限 5 条，每条 ≤85 字符）。若要加一条，替换最后一条：

```text
A second, independently built BOPET twin was onboarded from documentation alone.
```

（78 字符，含空格。）不要同时保留 6 条。

### 2.4 数据可用性声明补一句

在 `\section*{Data availability}` 段的末尾加：

```latex
Records of the BOPET regulation run reported in Section~\ref{sec:eval-bopet} are provided in the
supplementary evidence package: the plant-side write journal, the platform ledger, the run
JSON/JSONL, the tidy CSV series, and the 64-point profiles.
```

如果期刊只允许一个补充文件，把本包 `data/` 与 `screenshots/` 压成一个 zip 作为
Supplementary Data S2，并在 README 里说明各文件。

### 2.5 6 节 Testbed 段加一句

在 “Injection, wastewater, annealing, and biaxial-line scenes were provisioned from a scenario
library …” 之后加：

```latex
Section~\ref{sec:eval-bopet} adds a separate BOPET digital twin that was not provisioned from the
scenario library.
```

这样 “四个场景” 与新增的第二条独立产线不会混在一起。

### 2.6 结论补一句（可选）

在结论 “Three language-model-driven pilot episodes did not reach their target.” 之后加：

```latex
On an independently built BOPET digital twin over five protocols, a governed pump write restored
thickness after a throughput step and a tighter control band reduced cross-direction $2\sigma$,
with every platform write matched to an independent plant-side record.
```

紧接着保留原来的 “The evidence is limited to simulated plants …”，避免把新证据写成物理验证。

## 3. 新小节里的引用与编号

`bopet-section.tex` 使用以下已有标签：

- `Section~\ref{sec:eval}` → 第 6 节
- `Section~\ref{sec:mech}` → 5.2 节
- `Section~\ref{sec:eval-live}` → 6.4 节
- `Table~\ref{tab:provenance}` → 表 5（本小节没有直接引用，插入说明里用到）

新标签：

- `sec:eval-bopet`
- `fig:bopet-testbed`、`fig:bopet-sequence`、`fig:bopet-response`、`fig:bopet-quality`
- `tab:bopet-phases`

## 4. 图件替换与二次编辑

- 图 7、8：`figures/figB1_system.drawio`、`figures/figB2_timeline.drawio` 是母版；改完后用
  draw.io 导出 PDF/SVG，再复制为 `Figure_7.pdf`、`Figure_8.pdf`。
- 图 9、10：`figures/figB3_response.svg`、`figures/figB4_quality.svg` 是矢量图；数据在
  `data/experiment.csv`、`data/profiles.csv`；脚本在 `tools/make_figures.py`。
- 图 9、10 的 PDF 是 Type-42 矢量，SVG 文字保留为文本（可在 Illustrator/Inkscape 里直接改字）。
- 图 7、8 的 PDF 是 draw.io 导出的矢量；字体为 Arial，如需改字体在 draw.io 里统一改。

## 5. 编译核对清单

- [ ] `pdflatex` 两遍，无 undefined references。
- [ ] 图 7–10 都是双栏通栏（`figure*`），没有再出现单栏越界。
- [ ] 表 11 是双栏通栏（`table*`），没有 overfull。
- [ ] 页数 19（原 16 + 新节 3 页）；若期刊系统对页数敏感，可把图 10 移到补充材料。
- [ ] 原稿 `journal-of-manufacturing-systems/` 没有被覆盖。
- [ ] 基金声明仍是原稿唯一占位，和本包无关。

## 6. 把图 10 移到补充材料的做法（可选）

若正文只想保留 3 幅 BOPET 图：

1. 删除 `bopet-section.tex` 中 `\begin{figure*}` … `\end{figure*}` 的 Figure 10 块。
2. 把正文里的 `Fig.~\ref{fig:bopet-quality}` 改为 `Supplementary Fig.~S1`。
3. 把 `Figure_10.pdf` 改名为 `Figure_S1.pdf`，在补充材料里单独提交。
4. 图 9(b) 已经显示平均膜厚和规格带，图 10 的 64 点断面作为补充材料不影响主结论。

## 7. 不要写的 claim

- 不要写 “real plant”、“physical validation”、“hardware-in-the-loop”。
- 不要写 “the agent closed the loop”：本次纠正写入是平台操作员写入口，不是 LLM 决策；
  agent+审批的证据是 HS2 冒烟步（3 张审批卡，产线侧 source=`agent`）。
- 不要写 “control performance improved”：单次运行，无重复、无控制器基线、无统计检验。
- 不要写 “model validated”：过程模型是灰箱，未用真实产线数据标定。
- 不要写 “V6 passed”：V6 仍是 SKIP。
