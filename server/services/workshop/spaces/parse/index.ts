/**
 * 解析器分派 + 结构感知分块。
 *
 * 分块参数：约 800 字符窗口、120 字符重叠、硬上限 1600 tokens（估算）。
 * 断点优先段落/句读，避免把一句话拦腰切断；标题路径与页码随块携带供引用。
 */
import { ParseError, type ParsedDocument, type ParsedSection } from './types'
import { parseTextLike } from './text'

export const SUPPORTED_EXTS: readonly string[] = ['pdf', 'docx', 'md', 'markdown', 'txt', 'text', 'html', 'htm', 'xlsx', 'pptx', 'csv']

export function extensionOf(name: string): string {
  const match = name.match(/\.([a-z0-9]+)$/i)
  return (match?.[1] ?? '').toLowerCase()
}

export function isSupportedExtension(ext: string): boolean {
  return SUPPORTED_EXTS.includes(ext)
}

/** 纯文本快通道：小于该体积的文本类文件在请求内直接解析（仍写 job 记录）。 */
export const FAST_PATH_MAX_BYTES = 1024 * 1024
export function isFastPath(ext: string, sizeBytes: number): boolean {
  return sizeBytes <= FAST_PATH_MAX_BYTES && ['txt', 'text', 'md', 'markdown', 'csv'].includes(ext)
}

export async function parseDocument(ext: string, bytes: Uint8Array): Promise<ParsedDocument> {
  // 导入资料服务或处理纯文本时，避免在采集线程同步初始化各格式的解析依赖。
  switch (ext) {
    case 'pdf': return (await import('./pdf')).parsePdf(bytes)
    case 'docx': return (await import('./office')).parseDocx(bytes)
    case 'xlsx': return (await import('./office')).parseXlsx(bytes)
    case 'pptx': return (await import('./office')).parsePptx(bytes)
    case 'html':
    case 'htm': return (await import('./html')).parseHtml(bytes)
    case 'txt':
    case 'text':
    case 'md':
    case 'markdown':
    case 'csv':
      return parseTextLike(ext, bytes)
    default:
      throw new ParseError('UNSUPPORTED_TYPE', `不支持的文件类型: ${ext || '未知'}`)
  }
}

export interface TextChunk {
  index: number
  headingPath: string
  pageFrom: number | null
  pageTo: number | null
  charStart: number
  charEnd: number
  tokenCount: number
  title: string
  content: string
}

export const CHUNK_MAX_CHARS = 800
export const CHUNK_OVERLAP_CHARS = 120
export const CHUNK_MAX_TOKENS = 1600

export function estimateTokens(text: string): number {
  const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length
  return Math.ceil((text.length - cjk) / 4) + cjk
}

function windowText(text: string, maxChars: number, overlap: number): Array<{ start: number, end: number, piece: string }> {
  const out: Array<{ start: number, end: number, piece: string }> = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(text.length, start + maxChars)
    if (end < text.length) {
      const floor = start + Math.floor(maxChars * 0.6)
      const window = text.slice(floor, end)
      let best = -1
      for (const separator of ['\n\n', '\n', '。', '；', '！', '？', '. ', '; ']) {
        const index = window.lastIndexOf(separator)
        if (index > best) best = index
      }
      if (best >= 0) end = floor + best + 1
    }
    const piece = text.slice(start, end)
    if (piece.trim()) out.push({ start, end, piece })
    if (end >= text.length) break
    start = Math.max(start + 1, end - overlap)
  }
  return out
}

/** 结构分块：短节整节成块，长节滑窗；页码取节范围。 */
export function chunkSections(sections: ParsedSection[], documentName: string): TextChunk[] {
  const chunks: TextChunk[] = []
  const push = (section: ParsedSection, start: number, end: number, content: string): void => {
    const heading = section.headingPath.join(' > ')
    chunks.push({
      index: chunks.length,
      headingPath: heading,
      pageFrom: section.pageFrom,
      pageTo: section.pageTo,
      charStart: start,
      charEnd: end,
      tokenCount: Math.min(CHUNK_MAX_TOKENS, Math.max(1, estimateTokens(content))),
      title: section.headingPath[section.headingPath.length - 1] ?? documentName,
      content: content.trim(),
    })
  }
  for (const section of sections) {
    const text = section.text.replace(/\r\n?/g, '\n').trim()
    if (!text) continue
    if (text.length <= CHUNK_MAX_CHARS) {
      push(section, 0, text.length, text)
      continue
    }
    for (const window of windowText(text, CHUNK_MAX_CHARS, CHUNK_OVERLAP_CHARS)) {
      push(section, window.start, window.end, window.piece)
    }
  }
  return chunks
}
