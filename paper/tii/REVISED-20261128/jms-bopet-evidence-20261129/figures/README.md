# 图件与二次编辑

| 文件 | 对应正文 | 尺寸 | 源文件 | 可编辑方式 |
|---|---|---|---|---|
| `figB1_system.pdf/.svg` | Figure 7 | 通栏 7.7 in | `figB1_system.drawio` | draw.io 打开 `.drawio`，改完重新导出 |
| `figB2_timeline.pdf/.svg` | Figure 8 | 通栏 7.7 in | `figB2_timeline.drawio` | draw.io 同上 |
| `figB3_response.pdf/.svg` | Figure 9 | 通栏 7.1 in | `tools/make_figures.py` + `data/experiment.csv` | Illustrator / Inkscape 编辑 SVG；改数据重跑脚本 |
| `figB4_quality.pdf/.svg` | Figure 10 | 通栏 7.1 in | `tools/make_figures.py` + `data/profiles.csv` | 同上 |

`*.png` 是 300 dpi 预览，不是投稿用图；投稿用 PDF（矢量）或 SVG。

## draw.io 导出

```bash
DRAWIO="/c/Users/87287/AppData/Local/Programs/draw.io/draw.io.exe"
"$DRAWIO" -x -f pdf -o figures/figB1_system.pdf figures/figB1_system.drawio
"$DRAWIO" -x -f svg -o figures/figB1_system.svg figures/figB1_system.drawio
```

`figB1_system.drawio` 和 `figB2_timeline.drawio` 是**母版**：所有方框、箭头、颜色、字号都是
draw.io 原生对象，可直接拖动、改字、改色、加/删节点。`tools/make_drawio.py` 只是生成初稿的
脚本；如果手工改过 `.drawio`，不要再运行生成脚本，否则会覆盖手工修改。

## matplotlib 矢量图

```bash
python -I tools/make_figures.py
```

脚本设置：

- `pdf.fonttype = 42`：PDF 内嵌 TrueType，文字仍是文字；
- `svg.fonttype = "none"`：SVG 文字保留为 `<text>`，可在 Illustrator/Inkscape 里直接改字；
- 线宽、字号、配色集中在脚本顶部 `plt.rcParams` 和 `C_*` 常量。

## 配色

| 用途 | 颜色 |
|---|---|
| 线速 / 膜厚主曲线 | `#1F4E79` |
| 熔体泵 | `#C55A11` |
| AgentWorkShop 采样 | `#E08E0B` |
| 2σ | `#0F766E` |
| ADC 控制带 | `#6D28D9` |
| 产量 | `#15803D` |
| 单位能耗 | `#92400E` |
| 规格带 | `#DCFCE7`（填充） |
| 目标线 | `#6B7280` |

## 字体

插图统一 Arial（draw.io）/ DejaVu Sans（matplotlib）。若期刊要求 Helvetica，可在
`make_figures.py` 顶部把 `font.family` 改为 `Helvetica` 并确认本机有该字体；draw.io 里可
全选后统一改字体。
