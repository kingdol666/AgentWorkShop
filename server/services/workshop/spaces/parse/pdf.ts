/**
 * PDF 解析（unpdf / PDF.js 服务端构建，纯 JS）。
 * 逐页抽取文本；加密或无文本层必须显性失败（不假装就绪）。
 */
import { extractText, getDocumentProxy } from 'unpdf'
import { ParseError, PARSER_VERSION, type ParsedDocument, type ParsedSection } from './types'

function looksEncrypted(err: unknown): boolean {
  const text = err instanceof Error ? `${err.name} ${err.message}` : String(err)
  return /password|encrypt|密码/i.test(text)
}

export async function parsePdf(bytes: Uint8Array): Promise<ParsedDocument> {
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>
  try {
    pdf = await getDocumentProxy(bytes)
  }
  catch (err) {
    if (looksEncrypted(err)) throw new ParseError('ENCRYPTED_PDF', 'PDF 已加密，无法解析')
    throw new ParseError('PARSE_FAILED', `PDF 打开失败: ${err instanceof Error ? err.message : String(err)}`)
  }
  try {
    const { totalPages, text } = await extractText(pdf, { mergePages: false })
    const sections: ParsedSection[] = []
    text.forEach((pageText, index) => {
      const cleaned = pageText.replace(/[ \t]+\n/g, '\n').trim()
      if (cleaned) sections.push({ headingPath: [], pageFrom: index + 1, pageTo: index + 1, text: cleaned })
    })
    const chars = sections.reduce((sum, s) => sum + s.text.length, 0)
    if (sections.length === 0 || chars < 8) {
      throw new ParseError('NO_TEXT_LAYER', 'PDF 没有可提取的文本层（可能是扫描件，需要 OCR）')
    }
    return { sections, pageCount: totalPages, parser: 'pdf', parserVersion: PARSER_VERSION }
  }
  finally {
    await pdf.destroy().catch(() => {})
  }
}
