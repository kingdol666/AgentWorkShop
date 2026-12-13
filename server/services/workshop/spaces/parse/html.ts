/**
 * HTML / DOCX(经 mammoth 转 HTML)共用结构解析：标题层级 + 段落级文本。
 * 纯 JS（node-html-parser），不执行脚本、不加载外部资源。
 */
import { parse } from 'node-html-parser'
import { ParseError, PARSER_VERSION, type ParsedDocument, type ParsedSection } from './types'

export interface HtmlParseResult { sections: ParsedSection[], charCount: number }

export function sectionsFromHtml(html: string): HtmlParseResult {
  const root = parse(html)
  for (const node of root.querySelectorAll('script,style,noscript')) node.remove()
  const sections: ParsedSection[] = []
  let headingPath: string[] = []
  let buffer: string[] = []
  let chars = 0
  const flush = (): void => {
    const text = buffer.join('\n').trim()
    buffer = []
    if (text) {
      chars += text.length
      sections.push({ headingPath: [...headingPath], pageFrom: null, pageTo: null, text })
    }
  }
  const blocks = root.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,pre,blockquote,td,th')
  for (const block of blocks) {
    const tag = (block.rawTagName ?? '').toLowerCase()
    const text = block.text.replace(/\s+/g, ' ').trim()
    if (!text) continue
    if (/^h[1-6]$/.test(tag)) {
      flush()
      const level = Number(tag.slice(1))
      headingPath = headingPath.slice(0, level - 1)
      headingPath[level - 1] = text
      headingPath = headingPath.filter((part): part is string => Boolean(part))
      continue
    }
    buffer.push(text)
  }
  flush()
  return { sections, charCount: chars }
}

export function parseHtml(bytes: Uint8Array, parser = 'html'): ParsedDocument {
  const { sections } = sectionsFromHtml(new TextDecoder('utf-8', { fatal: false }).decode(bytes))
  if (sections.length === 0) throw new ParseError('EMPTY_DOCUMENT', 'HTML 没有可提取的文本')
  return { sections, pageCount: 1, parser, parserVersion: PARSER_VERSION }
}
