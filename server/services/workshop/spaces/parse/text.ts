/**
 * 纯文本 / Markdown / CSV 解析（零原生依赖）。
 * 结构优先：Markdown 标题树、CSV 表头分组；TXT 单节。
 */
import { ParseError, PARSER_VERSION, type ParsedDocument, type ParsedSection } from './types'

/** UTF-8 解码（BOM 去除；非法字节按替换符处理，绝不抛错丢整篇）。 */
export function decodeText(bytes: Uint8Array): string {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  return text.replace(/^\uFEFF/, '')
}

function splitLines(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').split('\n')
}

export function parseTxt(bytes: Uint8Array): ParsedDocument {
  const text = decodeText(bytes).trim()
  if (!text) throw new ParseError('EMPTY_DOCUMENT', '文件没有可提取的文本')
  return {
    sections: [{ headingPath: [], pageFrom: 1, pageTo: 1, text }],
    pageCount: 1,
    parser: 'text',
    parserVersion: PARSER_VERSION,
  }
}

/** Markdown：按标题层级切节，正文段落归入最近标题。 */
export function parseMarkdown(bytes: Uint8Array): ParsedDocument {
  const lines = splitLines(decodeText(bytes))
  const sections: ParsedSection[] = []
  let headingPath: string[] = []
  let buffer: string[] = []
  const flush = (): void => {
    const text = buffer.join('\n').trim()
    buffer = []
    if (text) sections.push({ headingPath: [...headingPath], pageFrom: null, pageTo: null, text })
  }
  for (const line of lines) {
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (heading) {
      flush()
      const level = heading[1]!.length
      headingPath = headingPath.slice(0, level - 1)
      headingPath[level - 1] = heading[2]!.trim()
      headingPath = headingPath.filter((part): part is string => Boolean(part))
      continue
    }
    buffer.push(line)
  }
  flush()
  if (sections.length === 0) throw new ParseError('EMPTY_DOCUMENT', '文件没有可提取的文本')
  return { sections, pageCount: 1, parser: 'markdown', parserVersion: PARSER_VERSION }
}

/** RFC4180 分隔符解析（引号转义、CRLF；不足一行的尾字段也收）。 */
export function parseCsvRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        }
        else quoted = false
      }
      else field += ch
      continue
    }
    if (ch === '"') quoted = true
    else if (ch === delimiter) {
      row.push(field)
      field = ''
    }
    else if (ch === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    }
    else if (ch !== '\r') field += ch
  }
  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

function detectDelimiter(firstLine: string): string {
  const counts = [',', ';', '\t'].map(d => [d, firstLine.split(d).length - 1] as const)
  counts.sort((a, b) => b[1] - a[1])
  return counts[0]![1] > 0 ? counts[0]![0] : ','
}

/** CSV：表头每 50 数据行重复一次，保证任意分块都带列名。 */
export function parseCsv(bytes: Uint8Array): ParsedDocument {
  const text = decodeText(bytes).trim()
  if (!text) throw new ParseError('EMPTY_DOCUMENT', '文件没有可提取的文本')
  const delimiter = detectDelimiter(splitLines(text)[0] ?? '')
  const rows = parseCsvRows(text, delimiter)
  if (rows.length === 0) throw new ParseError('EMPTY_DOCUMENT', 'CSV 没有数据行')
  const header = rows[0]!
  const body = rows.slice(1)
  const sections: ParsedSection[] = []
  const groupSize = 50
  if (body.length === 0) {
    sections.push({ headingPath: [], pageFrom: 1, pageTo: 1, text: header.join(' | ') })
  }
  for (let start = 0; start < body.length; start += groupSize) {
    const group = body.slice(start, start + groupSize)
    const lines = [header.join(' | '), ...group.map(cells => cells.join(' | '))]
    sections.push({
      headingPath: [`第 ${start + 1}-${start + group.length} 行`],
      pageFrom: null,
      pageTo: null,
      text: lines.join('\n'),
    })
  }
  return { sections, pageCount: 1, parser: 'csv', parserVersion: PARSER_VERSION }
}

export function parseTextLike(ext: string, bytes: Uint8Array): ParsedDocument {
  if (ext === 'md' || ext === 'markdown') return parseMarkdown(bytes)
  if (ext === 'csv') return parseCsv(bytes)
  return parseTxt(bytes)
}
