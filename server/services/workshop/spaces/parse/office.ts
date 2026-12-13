/**
 * Office 文档解析：DOCX（mammoth → HTML）、XLSX（exceljs）、PPTX（fflate 解包 + OOXML 文本）。
 * 全部纯 JS，不启动外部进程。
 */
import ExcelJS from 'exceljs'
import { strFromU8, unzipSync } from 'fflate'
import mammoth from 'mammoth'
import { ParseError, PARSER_VERSION, type ParsedDocument, type ParsedSection } from './types'
import { sectionsFromHtml } from './html'

export async function parseDocx(bytes: Uint8Array): Promise<ParsedDocument> {
  let html: string
  try {
    const result = await mammoth.convertToHtml({ buffer: Buffer.from(bytes) })
    html = result.value
  }
  catch (err) {
    throw new ParseError('PARSE_FAILED', `DOCX 解析失败: ${err instanceof Error ? err.message : String(err)}`)
  }
  const { sections } = sectionsFromHtml(html)
  if (sections.length === 0) throw new ParseError('EMPTY_DOCUMENT', 'DOCX 没有可提取的文本')
  return { sections, pageCount: 1, parser: 'docx', parserVersion: PARSER_VERSION }
}

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  if (typeof value === 'object') {
    const candidate = value as { text?: unknown, result?: unknown, richText?: Array<{ text?: string }>, error?: string }
    if (Array.isArray(candidate.richText)) return candidate.richText.map(part => part.text ?? '').join('')
    if (candidate.text !== undefined) return String(candidate.text)
    if (candidate.result !== undefined) return String(candidate.result)
    if (candidate.error) return candidate.error
    return ''
  }
  return String(value)
}

export async function parseXlsx(bytes: Uint8Array): Promise<ParsedDocument> {
  const workbook = new ExcelJS.Workbook()
  try {
    await workbook.xlsx.load(Buffer.from(bytes) as unknown as ExcelJS.Buffer)
  }
  catch (err) {
    throw new ParseError('PARSE_FAILED', `XLSX 解析失败: ${err instanceof Error ? err.message : String(err)}`)
  }
  const sections: ParsedSection[] = []
  workbook.eachSheet((sheet) => {
    const matrix: string[][] = []
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const values = Array.isArray(row.values) ? row.values.slice(1) : []
      const cells = values.map(v => cellText(v as ExcelJS.CellValue))
      if (cells.some(cell => cell.trim() !== '')) matrix.push(cells)
    })
    if (matrix.length === 0) return
    const header = matrix[0]!
    sections.push({ headingPath: [sheet.name], pageFrom: null, pageTo: null, text: header.join(' | ') })
    const body = matrix.slice(1)
    const groupSize = 50
    for (let start = 0; start < body.length; start += groupSize) {
      const group = body.slice(start, start + groupSize)
      sections.push({
        headingPath: [sheet.name, `第 ${start + 1}-${start + group.length} 行`],
        pageFrom: null,
        pageTo: null,
        text: [header.join(' | '), ...group.map(cells => cells.join(' | '))].join('\n'),
      })
    }
  })
  if (sections.length === 0) throw new ParseError('EMPTY_DOCUMENT', 'XLSX 没有可提取的文本')
  return { sections, pageCount: workbook.worksheets.length, parser: 'xlsx', parserVersion: PARSER_VERSION }
}

function decodeXmlText(raw: string): string {
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, '\'')
    .replace(/&amp;/g, '&')
}

export async function parsePptx(bytes: Uint8Array): Promise<ParsedDocument> {
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(bytes)
  }
  catch (err) {
    throw new ParseError('PARSE_FAILED', `PPTX 解包失败: ${err instanceof Error ? err.message : String(err)}`)
  }
  const slides = Object.keys(files)
    .map(path => ({ path, index: Number((path.match(/^ppt\/slides\/slide(\d+)\.xml$/) ?? [])[1] ?? '0') }))
    .filter(entry => entry.index > 0)
    .sort((a, b) => a.index - b.index)
  const sections: ParsedSection[] = []
  for (const slide of slides) {
    const xml = strFromU8(files[slide.path]!)
    const texts: string[] = []
    for (const match of xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)) {
      const text = decodeXmlText(match[1] ?? '').trim()
      if (text) texts.push(text)
    }
    if (texts.length > 0) {
      sections.push({ headingPath: [`第 ${slide.index} 页`], pageFrom: slide.index, pageTo: slide.index, text: texts.join('\n') })
    }
  }
  if (sections.length === 0) throw new ParseError('EMPTY_DOCUMENT', 'PPTX 没有可提取的文本')
  return { sections, pageCount: slides.length, parser: 'pptx', parserVersion: PARSER_VERSION }
}
