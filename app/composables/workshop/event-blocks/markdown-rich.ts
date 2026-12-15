/**
 * Rich Markdown renderer (marked-based) for modern Agent message consumption.
 *
 * Security model: raw HTML tokens are escaped, links/images are restricted to safe
 * schemes, and all code text is escaped before rendering. This module is pure and
 * safe for both SSR and client hydration; streaming partial markdown is tolerated.
 */
import { Marked } from 'marked'
import { escapeHtml } from './markdown'
import { maskMentions, restoreMentions, type MentionMember } from './mentions'

export interface RichMarkdownOptions {
  members?: MentionMember[]
  /** Code-block copy button initial label (localized by caller). */
  copyLabel?: string
}

const CITATION_PATTERN = /\[space:[^\]\n]+\/doc:[^\]\n]+#(?:chunk-?|c)[\w-]+\]/g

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
  const scheme = schemeOf(url)
  if (scheme && scheme !== 'http' && scheme !== 'https' && scheme !== 'mailto') return null
  if (url.startsWith('//')) return null
  return url
}

function languageOf(raw: unknown): string {
  const value = String(raw ?? '').trim().split(/\s+/)[0] ?? ''
  return value.replace(/[^\w.+#-]/g, '').slice(0, 32) || 'text'
}

function rendererFor(copyLabel: string): Marked {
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
        return `<img src="${escapeHtml(src)}" alt="${alt}"${titleAttr} loading="lazy">`
      },
      checkbox({ checked }: { checked?: boolean }) {
        return `<span class="md-task-check${checked ? ' is-checked' : ''}" aria-hidden="true">${checked ? '✓' : ''}</span>`
      },
    },
  })
}

const rendererCache = new Map<string, Marked>()

function markedFor(copyLabel: string): Marked {
  let instance = rendererCache.get(copyLabel)
  if (!instance) {
    instance = rendererFor(copyLabel)
    rendererCache.set(copyLabel, instance)
  }
  return instance
}

/**
 * Render Markdown to trusted HTML for v-html.
 * Mentions are masked before parsing and restored as safe mention pills afterwards.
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
  let html = markedFor(opts.copyLabel ?? '复制').parse(text, { async: false }) as string
  // Wrap tables in their own horizontal scroll container (matches existing prose styles).
  html = html.replace(/<table>/g, '<div class="md-table-scroll" tabindex="0"><table>')
    .replace(/<\/table>/g, '</table></div>')
  html = html.replace(/\uE000C(\d+)\uE000/g, (_match, index: string) => {
    const original = citations[Number(index)]
    return original === undefined ? '' : `<code class="md-citation">${escapeHtml(original)}</code>`
  })
  if (masked.hits.length) html = restoreMentions(html, masked.hits)
  return html
}
