/**
 * Rich Markdown renderer (marked-based) for modern Agent message consumption.
 *
 * Security model: raw HTML tokens are escaped, links/images are restricted to safe
 * schemes, and all code text is escaped before rendering. This module is pure and
 * safe for both SSR and client hydration; streaming partial markdown is tolerated.
 */
import { Marked } from 'marked'
import { escapeHtml } from './markdown'
import { maskMentions, type MentionMember } from './mentions'

export interface RichMarkdownOptions {
  members?: MentionMember[]
  /** Code-block copy button initial label (localized by caller). */
  copyLabel?: string
}

const CITATION_PATTERN = /\[space:[^\]\n]+\/doc:[^\]\n]+#(?:chunk-?|c)[\w-]+\]/g
const MENTION_SLOT = /\uE000M(\d+)\uE000/g
const CITATION_SLOT = /\uE000C(\d+)\uE000/g

/** Extract an explicit URL scheme with character scanning (no regex engine). */
function schemeOf(url: string): string {
  for (let i = 0; i < url.length; i++) {
    const ch = url[i]!
    if (ch === ':') return i > 0 ? url.slice(0, i).toLowerCase() : ''
    const code = ch.charCodeAt(0)
    const alpha = (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
    const digit = code >= 48 && code <= 57
    if (i === 0 ? !alpha : !(alpha || digit || ch === '+' || ch === '-' || ch === '.')) return ''
  }
  return ''
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

/** Allow only explicit safe schemes or root/relative references; reject active content. */
function safeUrl(raw: string): string | null {
  const url = String(raw ?? '').trim()
  if (!url || hasControlChar(url)) return null
  // WHATWG URL 把反斜杠当路径分隔符(/\\evil.com、\\\\evil.com → https://evil.com/),
  // 会绕过协议相对 URL 限制;链接/图片地址一律拒绝反斜杠。
  if (url.includes('\\')) return null
  const scheme = schemeOf(url)
  if (scheme && scheme !== 'http' && scheme !== 'https' && scheme !== 'mailto') return null
  if (url.startsWith('//')) return null
  return url
}

function languageOf(raw: unknown): string {
  const value = String(raw ?? '').trim().split(/\s+/)[0] ?? ''
  return value.replace(/[^\w.+#-]/g, '').slice(0, 32) || 'text'
}

function createParser(copyLabel: string): Marked {
  return new Marked({
    gfm: true,
    breaks: false,
    renderer: {
      html({ text }: { text: string }) {
        return escapeHtml(text)
      },
      code({ text, lang }: { text: string, lang?: string }) {
        const language = languageOf(lang)
        const code = String(text ?? '').replace(/\n$/, '')
        return `<div class="code-block" data-lang="${escapeHtml(language)}">`
          + `<div class="code-head"><span class="code-lang">${escapeHtml(language)}</span>`
          + `<button type="button" class="code-copy">${escapeHtml(copyLabel)}</button></div>`
          + `<pre><code>${escapeHtml(code)}</code></pre></div>`
      },
      link({ href, title, tokens }: { href: string, title?: string | null, tokens?: unknown[] }) {
        const target = safeUrl(href)
        const text = this.parser.parseInline((tokens ?? []) as never)
        if (!target) return text
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : ''
        return `<a href="${escapeHtml(target)}"${titleAttr} target="_blank" rel="noopener noreferrer">${text}</a>`
      },
      image({ href, title, text }: { href: string, title?: string | null, text?: string }) {
        const src = safeUrl(href)
        const alt = escapeHtml(text ?? '')
        if (!src || (!/^https?:/i.test(src) && !src.startsWith('/'))) {
          return `<span class="md-image-alt">[${alt || 'image'}]</span>`
        }
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : ''
        return `<img src="${escapeHtml(src)}" alt="${alt}"${titleAttr} loading="lazy" referrerpolicy="no-referrer">`
      },
      checkbox({ checked }: { checked?: boolean }) {
        return `<span class="md-task-check${checked ? ' is-checked' : ''}" aria-hidden="true">${checked ? '✓' : ''}</span>`
      },
    },
  })
}

const parserCache = new Map<string, Marked>()

function parserFor(copyLabel: string): Marked {
  let instance = parserCache.get(copyLabel)
  if (!instance) {
    instance = createParser(copyLabel)
    parserCache.set(copyLabel, instance)
  }
  return instance
}

function restoreMentionText(hit: MentionMember): string {
  return `@${escapeHtml(hit.name)}`
}

function restoreCitationText(original: string): string {
  return escapeHtml(original)
}

function restoreTextSegment(segment: string, plain: boolean, hits: MentionMember[], citations: string[]): string {
  let out = segment.replace(CITATION_SLOT, (_match, index: string) => {
    const original = citations[Number(index)]
    if (original === undefined) return ''
    return plain
      ? restoreCitationText(original)
      : `<code class="md-citation">${restoreCitationText(original)}</code>`
  })
  if (hits.length) {
    out = out.replace(MENTION_SLOT, (_match, index: string) => {
      const hit = hits[Number(index)]
      if (!hit) return ''
      return plain
        ? restoreMentionText(hit)
        : `<span class="md-mention" data-agent-id="${escapeHtml(hit.agentId)}">${restoreMentionText(hit)}</span>`
    })
  }
  return out
}

/** Inside tag attributes placeholders must remain plain escaped text, never HTML. */
function restoreTagSegment(tag: string, hits: MentionMember[], citations: string[]): string {
  let out = tag.replace(CITATION_SLOT, (_match, index: string) => {
    const original = citations[Number(index)]
    return original === undefined ? '' : restoreCitationText(original)
  })
  if (hits.length) {
    out = out.replace(MENTION_SLOT, (_match, index: string) => {
      const hit = hits[Number(index)]
      return hit ? restoreMentionText(hit) : ''
    })
  }
  return out
}

function tagNameOf(tag: string): { name: string, closing: boolean } | null {
  let i = 1
  let closing = false
  if (tag[i] === '/') {
    closing = true
    i++
  }
  if (i >= tag.length) return null
  const first = tag.charCodeAt(i)
  if (!((first >= 65 && first <= 90) || (first >= 97 && first <= 122))) return null
  let name = ''
  while (i < tag.length) {
    const ch = tag[i]!
    const code = ch.charCodeAt(0)
    const alpha = (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
    const digit = code >= 48 && code <= 57
    if (alpha || digit || ch === '-') {
      name += ch.toLowerCase()
      i++
    }
    else break
  }
  return name ? { name, closing } : null
}

/** Restore mention/citation slots with code/link/attribute-safe context awareness. */
function restoreSlots(html: string, hits: MentionMember[], citations: string[]): string {
  if (!hits.length && !citations.length) return html
  let out = ''
  let i = 0
  let plainDepth = 0
  while (i < html.length) {
    const lt = html.indexOf('<', i)
    if (lt < 0) {
      out += restoreTextSegment(html.slice(i), plainDepth > 0, hits, citations)
      break
    }
    if (lt > i) out += restoreTextSegment(html.slice(i, lt), plainDepth > 0, hits, citations)
    const gt = html.indexOf('>', lt + 1)
    if (gt < 0) {
      out += restoreTagSegment(html.slice(lt), hits, citations)
      break
    }
    const tag = html.slice(lt, gt + 1)
    out += restoreTagSegment(tag, hits, citations)
    const info = tagNameOf(tag)
    if (info && (info.name === 'code' || info.name === 'pre' || info.name === 'a') && !tag.endsWith('/>')) {
      plainDepth = info.closing ? Math.max(0, plainDepth - 1) : plainDepth + 1
    }
    i = gt + 1
  }
  return out
}

/**
 * Render Markdown to trusted HTML for v-html.
 * Mentions and citations are masked before parsing and restored safely afterwards.
 */
export function renderRichMarkdown(source: string, opts: RichMarkdownOptions = {}): string {
  let text = String(source ?? '')
  const masked = opts.members?.length ? maskMentions(text, opts.members) : { text, hits: [] }
  text = masked.text
  const citations: string[] = []
  text = text.replace(CITATION_PATTERN, (match) => {
    const index = citations.push(match) - 1
    return `\uE000C${index}\uE000`
  })
  let html = parserFor(opts.copyLabel ?? '复制').parse(text, { async: false }) as string
  // Wrap tables in their own horizontal scroll container (matches existing prose styles).
  html = html.replace(/<table>/g, '<div class="md-table-scroll" tabindex="0"><table>')
    .replace(/<\/table>/g, '</table></div>')
  return restoreSlots(html, masked.hits, citations)
}
