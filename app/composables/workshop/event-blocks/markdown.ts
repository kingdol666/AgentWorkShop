/**
 * markdown-lite 渲染(流式安全:先转义后标记,输出可信 HTML)。
 */

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' })[c] ?? c)
}

function inlineMd(s: string): string {
  return s.split(/(`[^`\n]+`)/g).map((part, index) => index % 2
    ? `<code>${part.slice(1, -1)}</code>`
    : part
        .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
        .replace(/(^|\s)\*([^*\n]+)\*(?=\s|$)/g, '$1<i>$2</i>')
        .replace(/\[space:[^\]\n]+\/doc:[^\]\n]+#(?:chunk-?|c)[\w-]+\]/g, '<code class="md-citation">$&</code>'),
  ).join('')
}

function tableCells(line: string): string[] {
  return line.trim().replace(/^\||(?<!\\)\|$/g, '')
    .split(/(?<!\\)\|/g).map(cell => cell.trim().replace(/\\\|/g, '|'))
}

function renderTable(lines: string[]): string | undefined {
  if (!lines[0]?.includes('|') || !lines[1]) return
  const head = tableCells(lines[0])
  const rules = tableCells(lines[1])
  if (head.length < 2 || head.length !== rules.length || !rules.every(rule => /^:?-{3,}:?$/.test(rule))) return
  const align = rules.map(rule => rule.endsWith(':') ? (rule.startsWith(':') ? 'center' : 'end') : 'start')
  const headers = head.map((cell, i) => `<th scope="col" class="md-align-${align[i]}">${inlineMd(cell)}</th>`).join('')
  const rows = lines.slice(2).map((line) => {
    if (!line.includes('|')) return ''
    const row = tableCells(line)
    return `<tr>${head.map((_cell, i) => `<td class="md-align-${align[i]}">${inlineMd(row[i] ?? '')}</td>`).join('')}</tr>`
  })
  if (rows.some(row => !row)) return
  return `<div class="md-table-scroll" tabindex="0"><table><thead><tr>${headers}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
}

/** GitHub 风格提示框元数据(open-tag github-alert 移植;`> [!NOTE]` 等) */
const GH_ALERTS: Record<string, { label: string, icon: string }> = {
  note: { label: '说明', icon: 'i-tabler-info-circle' },
  tip: { label: '提示', icon: 'i-tabler-bulb' },
  important: { label: '重要', icon: 'i-tabler-flag' },
  warning: { label: '警告', icon: 'i-tabler-alert-triangle' },
  caution: { label: '注意', icon: 'i-tabler-shield-half' },
}

/** 散文渲染:围栏代码块 / 段落 / # 标题 / - 列表 / > 引用 / GitHub 提示框 /
 *  任务列表勾选 / 行内代码与加粗(对部分流式文本安全) */
export function mdLite(src: string): string {
  // ① 围栏代码块先行抽离(```lang … ```):抽成占位符,正文段落流不受影响;
  //    代码块 = 头栏(语言标签 + 复制按钮,事件委托见 useCodeCopy) + 等宽正文
  const codeBlocks: string[] = []
  const fenced = escapeHtml(src).replace(/```([\w+-]*)\n?([\s\S]*?)(?:```|$)/g, (_m, lang: string, body: string) => {
    const idx = codeBlocks.length
    codeBlocks.push(
      `<div class="code-block" data-lang="${lang || 'text'}">`
      + `<div class="code-head"><span class="code-lang">${lang || 'text'}</span>`
      + `<button type="button" class="code-copy">复制</button></div>`
      + `<pre><code>${body.replace(/\n$/, '')}</code></pre></div>`,
    )
    return `@@AWCODE${idx}@@`
  })
  function renderBlock(lines: string[]): string {
    const table = renderTable(lines)
    if (table) return table
    if (lines.every(l => /^\s*\d+[.)] /.test(l))) {
      return `<ol>${lines.map(l => `<li>${inlineMd(l.replace(/^\s*\d+[.)] /, ''))}</li>`).join('')}</ol>`
    }
    if (lines.every(l => /^\s*[-*] /.test(l))) {
      // 任务列表:任一行是 `- [ ]` / `- [x]` → 勾选列表(open-tag task-list 移植)
      if (lines.some(l => /^\s*[-*] \[[ xX]\] /.test(l))) {
        const items = lines.map((l) => {
          const m = /^\s*[-*] \[([ xX])\] (.*)$/.exec(l)
          if (!m) return `<li>${inlineMd(l.replace(/^\s*[-*] /, ''))}</li>`
          const done = (m[1] ?? ' ').toLowerCase() === 'x'
          return `<li class="task-item${done ? ' done' : ''}">`
            + `<span class="task-check${done ? ' on' : ''}">${done ? '✓' : ''}</span>`
            + `<span class="task-text">${inlineMd(m[2] ?? '')}</span></li>`
        }).join('')
        return `<ul class="task-list">${items}</ul>`
      }
      return `<ul>${lines.map(l => `<li>${inlineMd(l.replace(/^\s*[-*] /, ''))}</li>`).join('')}</ul>`
    }
    if (lines.every(l => /^&gt;\s?/.test(l))) {
      // GitHub 提示框:首行 `> [!NOTE] [标题]`(open-tag remarkGithubAlerts 移植)
      const am = /^&gt;\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/.exec(lines[0] ?? '')
      if (am) {
        const meta = GH_ALERTS[am[1]!.toLowerCase()]!
        const firstRest = am[2] ?? ''
        const bodyLines = [
          ...(firstRest ? [firstRest] : []),
          ...lines.slice(1).map(l => l.replace(/^&gt;\s?/, '')),
        ]
        return `<div class="gh-alert gh-${am[1]!.toLowerCase()}">`
          + `<div class="gh-title"><span class="${meta.icon}"></span>${meta.label}</div>`
          + `<p>${bodyLines.map(l => inlineMd(l)).join('<br>')}</p></div>`
      }
      return `<blockquote>${lines.map(l => inlineMd(l.replace(/^&gt;\s?/, ''))).join('<br>')}</blockquote>`
    }
    // 占位符独占段落 → 原样还原(不包 <p>)
    const first = lines[0] ?? ''
    if (lines.length === 1 && /^@@AWCODE\d+@@$/.test(first)) return first
    return `<p>${lines.map(l => inlineMd(l)).join('<br>')}</p>`
  }

  const heading = /^#{1,3} /
  const html = fenced.split(/\r?\n(?:[\t ]*\r?\n)+/).map((para) => {
    const lines = para.split(/\r?\n/)
    if (!lines.some(line => heading.test(line))) return renderBlock(lines)

    const blocks: string[] = []
    let start = 0
    function appendBlock(end: number) {
      const block = lines.slice(start, end)
      if (block.some(line => line.trim())) blocks.push(renderBlock(block))
    }
    for (const [i, line] of lines.entries()) {
      const prefix = heading.exec(line)?.[0]
      if (!prefix) continue
      // A first table cell can start with a heading marker when the leading pipe is omitted.
      if (i === start && renderTable(lines.slice(i, i + 2))) continue
      appendBlock(i)
      const tag = prefix.length === 4 ? 'h5' : 'h4'
      blocks.push(`<${tag}>${inlineMd(line.slice(prefix.length))}</${tag}>`)
      start = i + 1
    }
    appendBlock(lines.length)
    return blocks.join('')
  }).join('')
  return html.replace(/@@AWCODE(\d+)@@/g, (_m, i: string) => codeBlocks[Number(i)] ?? '')
}
