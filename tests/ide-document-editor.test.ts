/**
 * IDE 多格式文档编辑器回归:
 * 依赖底座、二进制文件 API、懒加载分发、CSP(WebAssembly 排版)与脏数据/冲突保护不变量。
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import {
  decodeBase64Bytes,
  encodeBase64Bytes,
  formatBytes,
  isBinarySnapshot,
  workspaceFileIcon,
} from '../app/components/workshop/console/document/workspace-document'
import { planBinaryFetch } from '../app/components/workshop/console/document/binary-document-state'
import {
  buildSheetModel,
  markWorkbookSaved,
  sheetRowNumber,
  writeWorkbookChanges,
  type WorkbookLike,
} from '../app/components/workshop/console/document/spreadsheet-model'

const root = join(import.meta.dirname, '..')
const read = (rel: string) => readFileSync(join(root, rel), 'utf8')

test('文档编辑器依赖:使用锁定版本的成熟开源底座(DOCX/PPTX/PDF)', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.equal(pkg.dependencies['@docx-editor.dev/vue'], '2.45.1')
  assert.equal(pkg.dependencies['@docx-editor.dev/core'], '2.45.1')
  assert.equal(pkg.dependencies['@docx-editor.dev/fonts'], '2.45.1')
  assert.equal(pkg.dependencies['@pptx-editor.dev/vue'], '0.9.1')
  assert.equal(pkg.dependencies['@pptx-editor.dev/core'], '0.9.1')
  assert.equal(pkg.dependencies['pdf-lib'], '1.17.1')
  assert.equal(pkg.dependencies['pdfjs-dist'], '6.5.438')
  const lock = read('pnpm-lock.yaml').replace(/\r\n/g, '\n')
  assert.match(lock, /['"]?@docx-editor\.dev\/vue['"]?:\n\s+specifier: 2\.45\.1\n\s+version: 2\.45\.1/)
  assert.match(lock, /['"]?@pptx-editor\.dev\/vue['"]?:\n\s+specifier: 0\.9\.1\n\s+version: 0\.9\.1/)
  assert.match(lock, /pdfjs-dist:\n\s+specifier: 6\.5\.438\n\s+version: 6\.5\.438/)
})

test('文档编辑器依赖在 lockfile 中锁定版本(避免漂移)', () => {
  const lock = read('pnpm-lock.yaml').replace(/\r\n/g, '\n')
  assert.match(lock, /@docx-editor\.dev\/vue@2\.45\.1/)
  assert.match(lock, /@pptx-editor\.dev\/vue@0\.9\.1/)
  assert.match(lock, /pdf-lib@1\.17\.1/)
  assert.match(lock, /pdfjs-dist@6\.5\.438/)
})

test('文档组件使用成熟库原生编辑能力且保持懒加载', () => {
  const dir = 'app/components/workshop/console/document'
  for (const file of [
    'WorkspaceDocumentEditor.client.vue',
    'DocxDocumentEditor.client.vue',
    'PptxDocumentEditor.client.vue',
    'PdfDocumentEditor.client.vue',
    'SpreadsheetDocumentEditor.client.vue',
    'ImageDocumentViewer.client.vue',
  ]) {
    assert.equal(existsSync(join(root, dir, file)), true, `缺少组件 ${file}`)
  }
  const docx = read(`${dir}/DocxDocumentEditor.client.vue`)
  assert.match(docx, /from '@docx-editor\.dev\/vue'/)
  assert.match(docx, /packagedFonts\(\)/)
  assert.match(docx, /editorRef\.value\?\.save\(\)/)
  assert.doesNotMatch(docx, /googleFonts/, '不应触发外部字体网络请求')

  const pptx = read(`${dir}/PptxDocumentEditor.client.vue`)
  assert.match(pptx, /from '@pptx-editor\.dev\/vue'/)
  assert.match(pptx, /editorRef\.value\?\.save\(\)/)
  assert.match(pptx, /revision === lastRevision/, 'PPTX 变更需按修订号过滤选择变化')

  const pdf = read(`${dir}/PdfDocumentEditor.client.vue`)
  assert.match(pdf, /import\('pdfjs-dist'\)/)
  assert.match(pdf, /pdf\.worker\.min\.mjs\?url/)
  assert.match(pdf, /import\('pdf-lib'\)/)
  assert.match(pdf, /removePage\(pageIndex\.value\)/)
  assert.match(pdf, /setRotation\(degrees/)

  const xlsx = read(`${dir}/SpreadsheetDocumentEditor.client.vue`)
  assert.match(xlsx, /import\('exceljs'\)/)
  assert.match(xlsx, /writeWorkbookChanges/)
  assert.match(xlsx, /xlsx\.load\(copy\.buffer\)/)
  const sheetModel = read(`${dir}/spreadsheet-model.ts`)
  assert.match(sheetModel, /writeBuffer\(\)/)

  const image = read(`${dir}/ImageDocumentViewer.client.vue`)
  assert.match(image, /URL\.createObjectURL/)
  assert.match(image, /URL\.revokeObjectURL/)

  const dispatcher = read(`${dir}/WorkspaceDocumentEditor.client.vue`)
  for (const target of ['DocxDocumentEditor', 'PptxDocumentEditor', 'PdfDocumentEditor', 'SpreadsheetDocumentEditor', 'ImageDocumentViewer']) {
    assert.match(dispatcher, new RegExp(target))
  }
  assert.match(dispatcher, /defineAsyncComponent/)
})

test('二进制文档编码/类型辅助与图标', () => {
  const bytes = new Uint8Array([0, 1, 2, 127, 128, 255, 65, 66])
  const encoded = encodeBase64Bytes(bytes)
  assert.deepEqual([...decodeBase64Bytes(encoded)], [...bytes])
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(2048), '2.0 KB')
  assert.equal(workspaceFileIcon('a.pdf'), 'i-tabler-file-type-pdf')
  assert.equal(workspaceFileIcon('a.docx'), 'i-tabler-file-type-doc')
  assert.equal(workspaceFileIcon('a.pptx'), 'i-tabler-file-type-ppt')
  assert.equal(workspaceFileIcon('a.xlsx'), 'i-tabler-file-type-xls')
  assert.equal(isBinarySnapshot({ path: 'a.pdf', content: '', revision: 'x', canEdit: true, encoding: 'base64', kind: 'pdf' }), true)
  assert.equal(isBinarySnapshot({ path: 'a.md', content: '#', revision: 'x', canEdit: true }), false)
})

test('IDE 文件面板接入二进制文档保存、冲突与脏状态保护', () => {
  const panel = read('app/components/workshop/console/SessionProjectFiles.vue')
  assert.match(panel, /DocumentEditor/)
  assert.match(panel, /decodeBase64Bytes/)
  assert.match(panel, /encodeBase64Bytes/)
  assert.match(panel, /contentBase64: encodeBase64Bytes\(bytes\)/)
  assert.match(panel, /expectedRevision: snapshot!\.revision/)
  assert.match(panel, /SESSION_WORKSPACE_STALE/)
  assert.match(panel, /binaryStates/)
  assert.match(panel, /function hasUnsavedChanges\(\)/)
  assert.match(panel, /function onDocumentChange\(tab: Tab\)/)
  assert.match(panel, /binaryBytes\.has\(tab\.path\)/)
  assert.match(panel, /clearBinaryState\(\)/)
  assert.match(panel, /planBinaryFetch/)
  assert.match(panel, /editor\.markSaved\?\.\(\)/)
  assert.match(panel, /isBinaryActive/)
  // 布局层与工具跳转仍通过统一打开入口
  const ide = read('app/components/workshop/console/IdeWorkspaceView.vue')
  assert.match(ide, /SessionProjectFiles/)
  const viewer = read('app/components/workshop/blocks/tool/ToolFileViewer.vue')
  assert.match(viewer, /textOnly: 1/, '工具文件查看器应请求纯文本模式,避免传输大 base64 文档')
  assert.match(viewer, /encoding === 'base64'/)
})

test('二进制拉取计划:脏草稿重同步只标冲突,不替换/重挂载编辑器', () => {
  assert.deepEqual(planBinaryFetch(undefined, false, false), { replaceBytes: true, resetState: true, markConflict: false })
  assert.deepEqual(planBinaryFetch({ dirty: true }, true, false), { replaceBytes: false, resetState: false, markConflict: true })
  assert.deepEqual(planBinaryFetch({ dirty: true }, false, false), { replaceBytes: true, resetState: false, markConflict: true })
  assert.deepEqual(planBinaryFetch({ dirty: true }, true, true), { replaceBytes: true, resetState: true, markConflict: false })
  assert.deepEqual(planBinaryFetch({ dirty: false }, true, false), { replaceBytes: true, resetState: false, markConflict: false })
})

test('XLSX 保存:截断工作表新增行写入真实末行之后,且编辑→保存→改回→再保存不丢改动', async () => {
  interface TestCell { value: unknown }
  interface TestSheet { getCell(row: number, col: number): TestCell }
  interface TestWorkbook {
    worksheets: TestSheet[]
    addWorksheet(name: string): TestSheet
    xlsx: { load(data: ArrayBuffer | Uint8Array): Promise<void>, writeBuffer(): Promise<ArrayBuffer> }
  }
  type TestWorkbookCtor = new () => TestWorkbook
  const imported = await import('exceljs')
  const namespace = imported as unknown as { default?: { Workbook: TestWorkbookCtor }, Workbook?: TestWorkbookCtor }
  const WorkbookCtor = namespace.default?.Workbook ?? namespace.Workbook
  assert.ok(WorkbookCtor)

  // 150 行工作簿:界面只显示 100 行,新增行必须写到 151 行,不能覆盖第 101 行。
  const source = new WorkbookCtor()
  const ws = source.addWorksheet('Data')
  for (let r = 1; r <= 150; r++) ws.getCell(r, 1).value = `row-${r}`
  const loaded = new WorkbookCtor()
  await loaded.xlsx.load(await source.xlsx.writeBuffer())
  const targetWs = loaded.worksheets[0]!
  const model = buildSheetModel(targetWs as unknown as WorkbookLike['worksheets'][number])
  assert.equal(model.truncatedRows, true)
  assert.equal(model.initialRowCount, 100)
  assert.equal(sheetRowNumber(model, 0), 1)
  assert.equal(sheetRowNumber(model, 99), 100)
  assert.equal(sheetRowNumber(model, 100), 151)
  model.rows.push(Array.from({ length: model.rows[0]!.length }, () => ''))
  model.original.push(Array.from({ length: model.rows[0]!.length }, () => ''))
  model.kinds.push(Array.from({ length: model.rows[0]!.length }, () => undefined))
  model.rows[100]![0] = 'new-151'
  const outBytes = await writeWorkbookChanges(loaded as unknown as WorkbookLike, [model])
  const verified = new WorkbookCtor()
  await verified.xlsx.load(outBytes)
  const vws = verified.worksheets[0]!
  assert.equal(vws.getCell(101, 1).value, 'row-101', '隐藏的第 101 行不能被新增行覆盖')
  assert.equal(vws.getCell(150, 1).value, 'row-150')
  assert.equal(vws.getCell(151, 1).value, 'new-151')

  // 编辑→保存成功推进基线→改回原值→再保存必须写回原值。
  const wb = new WorkbookCtor()
  const ws2 = wb.addWorksheet('Revert')
  ws2.getCell(1, 1).value = 'x'
  const model2 = buildSheetModel(ws2 as unknown as WorkbookLike['worksheets'][number])
  model2.rows[0]![0] = 'y'
  await writeWorkbookChanges(wb as unknown as WorkbookLike, [model2])
  markWorkbookSaved(wb as unknown as WorkbookLike, [model2])
  assert.equal(model2.original[0]![0], 'y')
  model2.rows[0]![0] = 'x'
  const secondBytes = await writeWorkbookChanges(wb as unknown as WorkbookLike, [model2])
  markWorkbookSaved(wb as unknown as WorkbookLike, [model2])
  assert.equal(model2.original[0]![0], 'x')
  const verified2 = new WorkbookCtor()
  await verified2.xlsx.load(secondBytes)
  assert.equal(verified2.worksheets[0]!.getCell(1, 1).value, 'x')

  // 稀疏工作表:只有 A1 与 A13 有值(actualRowCount=2/rowCount=13),新增行必须落在第 14 行。
  const sparse = new WorkbookCtor()
  const sws = sparse.addWorksheet('Sparse')
  sws.getCell(1, 1).value = 'a'
  sws.getCell(13, 1).value = 'existing-13'
  sws.getCell(1, 26).value = 'z-col'
  const sparseModel = buildSheetModel(sws as unknown as WorkbookLike['worksheets'][number])
  assert.equal(sparseModel.initialRowCount, 13)
  assert.equal(sparseModel.sourceUsedRows, 13)
  assert.equal(sparseModel.truncatedRows, false)
  assert.equal(sparseModel.truncatedCols, false)
  assert.equal(sparseModel.rows[0]!.length, 26)
  assert.equal(sheetRowNumber(sparseModel, 13), 14)
  sparseModel.rows.push(Array.from({ length: sparseModel.rows[0]!.length }, () => ''))
  sparseModel.original.push(Array.from({ length: sparseModel.rows[0]!.length }, () => ''))
  sparseModel.kinds.push(Array.from({ length: sparseModel.rows[0]!.length }, () => undefined))
  sparseModel.rows[13]![0] = 'new-14'
  const sparseBytes = await writeWorkbookChanges(sparse as unknown as WorkbookLike, [sparseModel])
  const verifiedSparse = new WorkbookCtor()
  await verifiedSparse.xlsx.load(sparseBytes)
  const vsws = verifiedSparse.worksheets[0]!
  assert.equal(vsws.getCell(13, 1).value, 'existing-13', '稀疏工作表的已有第 13 行不能被新增行覆盖')
  assert.equal(vsws.getCell(14, 1).value, 'new-14')
  assert.equal(vsws.getCell(1, 26).value, 'z-col')

  // 稀疏且超出可见 100 行:第 150 行仍保留,新增行写到 151 行。
  const sparseDeep = new WorkbookCtor()
  const dsws = sparseDeep.addWorksheet('Deep')
  dsws.getCell(1, 1).value = 'top'
  dsws.getCell(150, 1).value = 'existing-150'
  const deepModel = buildSheetModel(dsws as unknown as WorkbookLike['worksheets'][number])
  assert.equal(deepModel.truncatedRows, true)
  assert.equal(deepModel.sourceUsedRows, 150)
  assert.equal(sheetRowNumber(deepModel, 100), 151)
  deepModel.rows.push(Array.from({ length: deepModel.rows[0]!.length }, () => ''))
  deepModel.original.push(Array.from({ length: deepModel.rows[0]!.length }, () => ''))
  deepModel.kinds.push(Array.from({ length: deepModel.rows[0]!.length }, () => undefined))
  deepModel.rows[100]![0] = 'new-151'
  const deepBytes = await writeWorkbookChanges(sparseDeep as unknown as WorkbookLike, [deepModel])
  const verifiedDeep = new WorkbookCtor()
  await verifiedDeep.xlsx.load(deepBytes)
  const vdws = verifiedDeep.worksheets[0]!
  assert.equal(vdws.getCell(150, 1).value, 'existing-150')
  assert.equal(vdws.getCell(151, 1).value, 'new-151')
})

test('二进制文件 API 限制与 CSP:允许 OOXML/PDF 容器且仅在浏览器允许 WebAssembly 编译', () => {
  const service = read('server/services/workshop/sessions/work-directory.ts')
  assert.match(service, /MAX_WORKSPACE_BINARY_BYTES = 32 \* 1024 \* 1024/)
  assert.match(service, /MAX_WORKSPACE_SAVE_BODY_BYTES/)
  assert.match(service, /\[Content_Types\]\.xml/)
  assert.match(service, /word\/'/)
  assert.match(service, /ppt\/'/)
  assert.match(service, /xl\/'/)
  assert.match(service, /validateBinaryDocument\(spec, bytes\)/)
  const putSession = read('server/api/workshop/channels/[id]/sessions/[sid]/workspace/file.put.ts')
  const putProject = read('server/api/workshop/work-projects/[id]/workspace/file.put.ts')
  assert.match(putSession, /MAX_WORKSPACE_SAVE_BODY_BYTES/)
  assert.match(putProject, /MAX_WORKSPACE_SAVE_BODY_BYTES/)
  const csp = read('server/middleware/00-security-headers.ts')
  assert.match(csp, /'wasm-unsafe-eval'/)
  assert.match(csp, /ALLOW_EVAL \?/)
})
