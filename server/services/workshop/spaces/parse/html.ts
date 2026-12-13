/**
 * HTML / DOCX(经 mammoth 转 HTML)共用结构解析：标题层级 + 块级文本。
 * 递归遍历块级容器（div/section/article 等），不再依赖固定标签白名单；
 * 纯 JS（node-html-parser），不执行脚本、不加载外部资源。
 */
import { parse } from 'node-html-parser'
import { ParseError, PARSER_VERSION, type ParsedDocument, type ParsedSection } from './types'

export interface HtmlParseResult { sections: ParsedSection[], charCount: number }

interface WalkNode {
  nodeType: number
  rawTagName?: string
  rawText?: string
  text?: string
  childNodes?: WalkNode[]
}

const HEADING = /^h[1-6]$/
const BLOCK_TAGS = new Set([
  'p', 'li', 'td', 'th', 'pre', 'blockquote', 'div', 'section', 'article', 'main',
  'header', 'footer', 'aside', 'figcaption', 'dt', 'dd', 'summary',
])

/** 解析 HTML 为结构段：标题更新路径，块级叶子文本进正文。 */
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
  const pushText = (text: string): void => {
    const clean = text.replace(/\s+/g, ' ').trim()
    if (clean) buffer.push(clean)
  }
  const hasBlockChild = (node: WalkNode): boolean =>
    (node.childNodes ?? []).some(child => child.nodeType === 1 && BLOCK_TAGS.has((child.rawTagName ?? '').toLowerCase()))

  const walk = (node: WalkNode): void => {
    for (const child of node.childNodes ?? []) {
      if (child.nodeType === 3) {
        pushText(child.rawText ?? '')
        continue
      }
      if (child.nodeType !== 1) continue
      const tag = (child.rawTagName ?? '').toLowerCase()
      if (HEADING.test(tag)) {
        flush()
        const level = Number(tag.slice(1))
        headingPath = headingPath.slice(0, level - 1)
        headingPath[level - 1] = (child.text ?? '').replace(/\s+/g, ' ').trim()
        headingPath = headingPath.filter((part): part is string => Boolean(part))
        continue
      }
      if (BLOCK_TAGS.has(tag)) {
        if (hasBlockChild(child)) walk(child)
        else pushText(child.text ?? '')
        continue
      }
      walk(child)
    }
  }

  walk(root as unknown as WalkNode)
  flush()
  return { sections, charCount: chars }
}

export function parseHtml(bytes: Uint8Array, parser = 'html'): ParsedDocument {
  const { sections } = sectionsFromHtml(new TextDecoder('utf-8', { fatal: false }).decode(bytes))
  if (sections.length === 0) throw new ParseError('EMPTY_DOCUMENT', 'HTML 没有可提取的文本')
  return { sections, pageCount: 1, parser, parserVersion: PARSER_VERSION }
}
