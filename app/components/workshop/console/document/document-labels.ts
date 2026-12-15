/**
 * 文档编辑器组件文案(随 IDE 当前 locale 切换中英文)。
 * 保持纯函数,不依赖 Nuxt/i18n 运行时,便于组件与单测复用。
 */
export interface DocumentLabels {
  docxLoading: string
  docxNotReady: string
  pptxLoading: string
  pptxNotReady: string
  pdfLoading: string
  pdfRenderError: string
  pdfOpenError: string
  pdfSaveError: string
  pdfNotReady: string
  prevPage: string
  nextPage: string
  zoomOut: string
  zoomIn: string
  rotateLeft: string
  rotateRight: string
  moveUp: string
  moveDown: string
  addBlankPage: string
  deletePage: string
  readOnly: string
  xlsxLoading: string
  xlsxOpenError: string
  xlsxUnavailable: string
  xlsxNoSheets: string
  xlsxNotReady: string
  addSheet: string
  addRow: string
  xlsxTruncated: string
  currentCell: string
  cellAria: string
  imageDecodeError: string
  imageLoadError: string
  imageZoomOut: string
  imageZoomIn: string
  imageFit: string
  editorNotReady: string
}

const ZH: DocumentLabels = {
  docxLoading: '正在加载 Word 文档…',
  docxNotReady: 'DOCX 编辑器尚未就绪',
  pptxLoading: '正在加载 PowerPoint 文档…',
  pptxNotReady: 'PPTX 编辑器尚未就绪或文档仍在解析',
  pdfLoading: '正在渲染 PDF…',
  pdfRenderError: 'PDF 渲染失败',
  pdfOpenError: 'PDF 文档无法打开',
  pdfSaveError: 'PDF 保存失败',
  pdfNotReady: 'PDF 文档尚未就绪',
  prevPage: '上一页',
  nextPage: '下一页',
  zoomOut: '缩小',
  zoomIn: '放大',
  rotateLeft: '左旋',
  rotateRight: '右旋',
  moveUp: '上移',
  moveDown: '下移',
  addBlankPage: '添加空白页',
  deletePage: '删除本页',
  readOnly: '只读',
  xlsxLoading: '正在加载 Excel 工作簿…',
  xlsxOpenError: 'XLSX 文档无法打开',
  xlsxUnavailable: 'ExcelJS Workbook 不可用',
  xlsxNoSheets: '工作簿没有工作表',
  xlsxNotReady: '工作簿尚未就绪',
  addSheet: '+ 工作表',
  addRow: '+ 行',
  xlsxTruncated: '仅显示前 {rows} 行 / {cols} 列，其余内容保存时保留',
  currentCell: '当前单元格内容',
  cellAria: '第 {row} 行第 {col} 列',
  imageDecodeError: '图片无法解码',
  imageLoadError: '图片加载失败',
  imageZoomOut: '缩小图片',
  imageZoomIn: '放大图片',
  imageFit: '适应窗口',
  editorNotReady: '当前文档编辑器尚未就绪',
}

const EN: DocumentLabels = {
  docxLoading: 'Loading Word document…',
  docxNotReady: 'DOCX editor is not ready',
  pptxLoading: 'Loading PowerPoint presentation…',
  pptxNotReady: 'PPTX editor is not ready or the document is still parsing',
  pdfLoading: 'Rendering PDF…',
  pdfRenderError: 'PDF rendering failed',
  pdfOpenError: 'Could not open PDF document',
  pdfSaveError: 'Could not save PDF',
  pdfNotReady: 'PDF document is not ready',
  prevPage: 'Previous page',
  nextPage: 'Next page',
  zoomOut: 'Zoom out',
  zoomIn: 'Zoom in',
  rotateLeft: 'Rotate left',
  rotateRight: 'Rotate right',
  moveUp: 'Move up',
  moveDown: 'Move down',
  addBlankPage: 'Add blank page',
  deletePage: 'Delete page',
  readOnly: 'Read only',
  xlsxLoading: 'Loading Excel workbook…',
  xlsxOpenError: 'Could not open XLSX document',
  xlsxUnavailable: 'ExcelJS Workbook is unavailable',
  xlsxNoSheets: 'The workbook has no worksheets',
  xlsxNotReady: 'Workbook is not ready',
  addSheet: '+ Worksheet',
  addRow: '+ Row',
  xlsxTruncated: 'Showing the first {rows} rows / {cols} columns; hidden content is preserved on save',
  currentCell: 'Current cell content',
  cellAria: 'Row {row}, column {col}',
  imageDecodeError: 'Could not decode image',
  imageLoadError: 'Could not load image',
  imageZoomOut: 'Zoom image out',
  imageZoomIn: 'Zoom image in',
  imageFit: 'Fit to window',
  editorNotReady: 'The document editor is not ready',
}

export function documentLabels(locale?: string): DocumentLabels {
  const normalized = (locale ?? 'zh').toLowerCase()
  return normalized.startsWith('en') ? EN : ZH
}

export function formatDocumentLabel(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (key in values ? String(values[key]) : match))
}
