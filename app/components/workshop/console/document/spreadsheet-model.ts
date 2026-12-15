/**
 * ExcelJS 工作簿视图模型辅助:
 * - 仅展示前 MAX_ROWS 行 × MAX_COLS 列,隐藏区域在保存时必须保持原样;
 * - 新增行映射到真实工作表末尾之后,不能覆盖被截断隐藏的行;
 * - 保存成功后才推进 original/kinds 基线,避免“编辑→保存→改回→再保存”丢改动。
 */
export const MAX_ROWS = 100
export const MAX_COLS = 30
export const MIN_ROWS = 12
export const MIN_COLS = 8

export type CellKind = 'number' | 'boolean' | 'string' | 'formula' | 'other' | undefined

export interface SheetModel {
  name: string
  rows: string[][]
  original: string[][]
  kinds: Array<Array<CellKind>>
  truncatedRows: boolean
  truncatedCols: boolean
  initialRowCount: number
  sourceUsedRows: number
}

export interface CellLike { value: unknown, text?: string }
export interface WorksheetLike {
  name: string
  rowCount: number
  columnCount: number
  actualRowCount?: number
  actualColumnCount?: number
  getCell(row: number, col: number): CellLike
}
export interface WorkbookLike {
  worksheets: WorksheetLike[]
  addWorksheet(name: string): WorksheetLike
  xlsx: { load(data: ArrayBuffer | Uint8Array): Promise<void>, writeBuffer(): Promise<ArrayBuffer> }
}

export function cellText(value: unknown, cell: CellLike): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (typeof value === 'object') {
    const candidate = value as { text?: unknown, result?: unknown, formula?: unknown, richText?: Array<{ text?: string }> }
    if (typeof candidate.formula === 'string') return `=${candidate.formula}`
    if (Array.isArray(candidate.richText)) return candidate.richText.map(part => part.text ?? '').join('')
    if (candidate.text !== undefined) return String(candidate.text)
    if (candidate.result !== undefined) return String(candidate.result)
  }
  return cell.text ?? ''
}

export function cellKind(value: unknown): CellKind {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'number') return 'number'
  if (typeof value === 'boolean') return 'boolean'
  if (typeof value === 'string') return 'string'
  if (typeof value === 'object') {
    const candidate = value as { formula?: unknown }
    if (typeof candidate.formula === 'string') return 'formula'
  }
  return 'other'
}

/** 模型行号(0 基)→ 工作表的真实行号(1 基);新增行接在原始已用行之后。 */
export function sheetRowNumber(model: Pick<SheetModel, 'initialRowCount' | 'sourceUsedRows'>, rowIndex: number): number {
  if (rowIndex < model.initialRowCount) return rowIndex + 1
  const addedBase = Math.max(model.sourceUsedRows, model.initialRowCount)
  return addedBase + (rowIndex - model.initialRowCount) + 1
}

export function buildSheetModel(ws: WorksheetLike): SheetModel {
  // ExcelJS 的 actualRowCount/actualColumnCount 是“有值行/列的数量”,rowCount/columnCount 才是范围终点;
  // 稀疏工作表(如只有 A1 与 A150)必须取范围终点,否则新增行会落在隐藏数据行上。
  const usedRows = Math.max(ws.rowCount ?? 0, ws.actualRowCount ?? 0, 1)
  const usedCols = Math.max(ws.columnCount ?? 0, ws.actualColumnCount ?? 0, 1)
  const rowsCount = Math.min(MAX_ROWS, Math.max(MIN_ROWS, usedRows))
  const colsCount = Math.min(MAX_COLS, Math.max(MIN_COLS, usedCols))
  const values: string[][] = []
  const original: string[][] = []
  const kinds: SheetModel['kinds'] = []
  for (let r = 1; r <= rowsCount; r++) {
    const row: string[] = []
    const origRow: string[] = []
    const kindRow: CellKind[] = []
    for (let c = 1; c <= colsCount; c++) {
      const cell = ws.getCell(r, c)
      const text = cellText(cell.value, cell)
      row.push(text)
      origRow.push(text)
      kindRow.push(cellKind(cell.value))
    }
    values.push(row)
    original.push(origRow)
    kinds.push(kindRow)
  }
  return {
    name: ws.name,
    rows: values,
    original,
    kinds,
    truncatedRows: usedRows > rowsCount,
    truncatedCols: usedCols > colsCount,
    initialRowCount: rowsCount,
    sourceUsedRows: usedRows,
  }
}

export function createSheetModel(name: string, minRows = MIN_ROWS, minCols = MIN_COLS): SheetModel {
  const rows = Array.from({ length: minRows }, () => Array.from({ length: minCols }, () => ''))
  const original = rows.map(row => [...row])
  const kinds = rows.map(row => row.map(() => undefined))
  return {
    name,
    rows,
    original,
    kinds,
    truncatedRows: false,
    truncatedCols: false,
    initialRowCount: minRows,
    sourceUsedRows: 0,
  }
}

export function checkNumber(text: string): boolean {
  return /^-?(?:\d+|\d*\.\d+)$/.test(text.trim())
}

/** 把模型的可见改动写入工作簿(不修改 original 基线,直到调用 markWorkbookSaved)。 */
export async function writeWorkbookChanges(wb: WorkbookLike, sheets: SheetModel[]): Promise<Uint8Array> {
  for (const [sheetIndex, model] of sheets.entries()) {
    const ws = wb.worksheets[sheetIndex]
    if (!ws) continue
    for (let r = 0; r < model.rows.length; r++) {
      const row = model.rows[r]!
      const origRow = model.original[r]
      const kindRow = model.kinds[r]
      const worksheetRow = sheetRowNumber(model, r)
      for (let c = 0; c < row.length; c++) {
        const next = row[c] ?? ''
        if (origRow && c < origRow.length && next === origRow[c]) continue
        const cell = ws.getCell(worksheetRow, c + 1)
        if (next === '') {
          cell.value = null
          continue
        }
        const kind = kindRow?.[c]
        if (kind === 'formula' && next.startsWith('=')) cell.value = { formula: next.slice(1) }
        else if (kind === 'boolean' && (next === 'true' || next === 'false')) cell.value = next === 'true'
        else if (kind === 'number' && checkNumber(next)) cell.value = Number(next)
        else if (kind === undefined && checkNumber(next)) cell.value = Number(next)
        else cell.value = next
      }
    }
  }
  const buffer = await wb.xlsx.writeBuffer()
  return new Uint8Array(buffer)
}

/** 保存请求成功后再推进基线:original/kinds/显示值以实际工作簿内容为准。 */
export function markWorkbookSaved(wb: WorkbookLike, sheets: SheetModel[]): void {
  for (const [sheetIndex, model] of sheets.entries()) {
    const ws = wb.worksheets[sheetIndex]
    if (!ws) continue
    for (let r = 0; r < model.rows.length; r++) {
      const worksheetRow = sheetRowNumber(model, r)
      for (let c = 0; c < model.rows[r]!.length; c++) {
        const cell = ws.getCell(worksheetRow, c + 1)
        const text = cellText(cell.value, cell)
        model.rows[r]![c] = text
        if (model.original[r]) model.original[r]![c] = text
        if (model.kinds[r]) model.kinds[r]![c] = cellKind(cell.value)
      }
    }
  }
}
