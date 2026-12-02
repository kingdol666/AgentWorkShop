# 图件编辑说明

## 图 1

投稿用 `source-files/Figure_1.pdf` 与本目录的 `Figure_1.pdf` 相同，由 draw.io 母版 `Figure_1.drawio` 导出。母版把概念设备示意图和作业流程拼在一起：顶部是按记录顺序排列的四步时序条（① 13.1 s 本地 HMI 提升线速 → ② 37.1–42.1 s 膜变薄 → ③ 48.1 s 平台写入泵速并回读 → ④ 72.6–77.6 s 膜厚恢复），中部是设备图和设备标签（纵向和横向拉伸工段用省略标记表示），下部是接口图例和两步测厚卡片。卡片颜色表示接口类型：橙色为本地/外部写入，蓝色为平台写入（虚线箭头为回读），绿色为测厚观测。底图沿用 Garden 模型 `gpt-image-2.6` 的输出 `Figure_1-equipment-image.png`，生成提示词见 `Figure_1-image-prompt.txt`；底图按原生分辨率裁边嵌入为一个图像对象，未重采样。图中的设定值、回读、时刻与测厚均值来自本包的同次 BOPET 孪生运行。

用 draw.io 打开 `Figure_1.drawio` 可编辑全部对象。运行 `python -I tools/make_fig1_drawio.py` 会从数据重算均值、重写母版和 `Figure_1.manifest.json`；再运行 `bash tools/export_figures.sh Figure_1` 导出 PDF/SVG/PNG，并把 `Figure_1.pdf` 复制到 `source-files/`。导出的 SVG 用 foreignObject 承载文字，仅供预览。`tools/make_fig1_jms.py` 和 `Figure_1.tex` 是早期 matplotlib 流延膜版本的归档，不再是当前图件来源。

## 图 2

当前正文采用与 `Figure_2.pdf` 相同的矢量打印件。`Figure_2-vector.drawio` 保留作者选定的布局、文字和连线，显式恢复两块 Runtime 背板，并用矢量重画代理图标和示意信号窗。装入正文时保留原 492 × 205.793 pt 画框，最小文字约 7.15 pt。无嵌入位图。旧图 `replaced-from-tii-final/fig2.png`、`archive/Figure_2-original-raster.pdf` 及从源图元数据提取的 `Figure_2-original.drawio` 供溯源。

在新的临时目录中使用 `python -I tools/prepare_fig2_vector.py figures/Figure_2-original.drawio <临时输出目录>` 生成编辑档。用桌面版 draw.io 以 `-x -f pdf --crop -b 0` 导出 `Figure_2-vector.drawio` 为 `Figure_2-vector.pdf`。用 `python -I tools/fit_fig2_print.py <新导出PDF> figures/archive/Figure_2-original-raster.pdf <打印件PDF>` 归一化尺寸。

## 图 3

当前投稿图是 source-files/Figure_3.pdf。2026-11-30 在 PDF 的原有可选文本层中调整四处标签，其中 “Wait before DAQ” 指等待后续采集。Codex 辅助编辑标签，原图的几何图元、图标和嵌入位图保持原样。检查原尺寸渲染，像素变化仅在处理的文字区域。

## 图 7

投稿用 `source-files/Figure_7.pdf` 来自作者手改的 `Figure_7.drawio`。原母版不覆盖；`tools/prepare_fig7_print.py` 生成 `Figure_7-print.drawio`，清除横穿图例的斜线及重复标题线，修正边框连接，扩展画布以保留三栏边框。`bash tools/export_figures.sh Figure_7` 输出矢量 PDF、SVG 及 600 dpi PNG。PDF 在稿件中按通栏宽度等比例排入。

导出后 `tools/fit_figure_pdf.py` 会按 Figure_7.manifest.json 里的 `fit.reference_px` 校正 draw.io 导出的边距和约 0.989 的缩放系数，使 PDF 页面精确等于画布尺寸、每张帧落在设计位置（`check_claims.py` 逐项核对）。注意 draw.io 的 PDF 导出把 HTML 文字标签的基线画得比 SVG 预览低约 3 px，生成器里的文本框位置是按 PDF 实测基线定的，改标签时以导出的 PDF 为准。

两侧共四个视图重渲染自两组复合快照。泵速、膜厚等可核实通道取自同次运行保留的 37.911 s 与 73.050 s 两条采样，其余未留存的通道沿用基底快照；不是四个历史时点的完整原始截图。图外粗体 24.41/25.01 µm 是分别按窗口计算的均值，而测厚视图显示该采样时刻的平均膜厚。出处、截图像素、放置位置和分辨率记录在 `Figure_7.manifest.json`。

用 draw.io 打开 Figure_7.drawio 可编辑全部对象；改完重新导出并同步到 source-files/Figure_7.pdf。2026-11-29 的 LibreOffice Draw 版（Figure_7.odg、make_figure_7.py、灰度预览）已移到 `archive/Figure_7-odg-20261129/`，只作溯源，不再参与投稿构建。

## 图 8

Figure_8.opju 是用户选择的四面板 Origin 2024 项目。Figure_8.pdf 与指定的 Figure_8_final.origin.pdf 字节一致。校验值、输入表、事件线和轴范围见 Figure_8.manifest.json。可在 Origin 中编辑轴和图例、更新数据并重新导出。用户指定的 PDF 及配套生成脚本仍位于原图重建目录的 Figure_8_final 子目录。

时间序列和横向厚度剖面见初投附件中的补充数据 S2。图 8 标线使用实验脚本记录时刻，表 11 分别使用孪生台账和平台台账时刻。
