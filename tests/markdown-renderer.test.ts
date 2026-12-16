/**
 * Rich Markdown renderer contract: modern Agent replies use a real Markdown parser
 * with HTML/URL sanitization, code block copy controls, tables, task lists and mentions.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderRichMarkdown } from '../app/composables/workshop/event-blocks/markdown-rich'

test('renders common markdown blocks and escapes raw html', () => {
  const html = renderRichMarkdown('# Title\n\nHello **bold** and `inline` <script>alert(1)</script>\n\n- one\n- two')
  assert.match(html, /<h1>Title<\/h1>/)
  assert.match(html, /<strong>bold<\/strong>/)
  assert.match(html, /<code>inline<\/code>/)
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.equal(html.includes('<script>'), false)
  assert.match(html, /<ul>[\s\S]*<li>one<\/li>[\s\S]*<li>two<\/li>/)
})

test('renders fenced code with language header and copy button; unclosed fences stay safe', () => {
  const html = renderRichMarkdown('```ts\nconst x = "<tag>"\n```')
  assert.match(html, /class="code-block"/)
  assert.match(html, /class="code-lang">ts</)
  assert.match(html, /class="code-copy">复制</)
  assert.match(html, /&quot;&lt;tag&gt;&quot;|"&lt;tag&gt;"/)
  const partial = renderRichMarkdown('Before\n\n```json\n{"a":1}')
  assert.match(partial, /class="code-block"/)
  assert.match(partial, /&quot;a&quot;|"a"/)
  assert.equal(partial.includes('<script>'), false)
})

test('sanitizes links/images and keeps safe external links', () => {
  const html = renderRichMarkdown('[ok](https://example.com) [bad](javascript:alert(1)) [data](data:text/html,x) ![img](javascript:x) ![safe](https://example.com/a.png)')
  assert.match(html, /<a href="https:\/\/example.com" target="_blank" rel="noopener noreferrer">ok<\/a>/)
  assert.equal(/javascript:/i.test(html), false)
  assert.equal(/data:text/i.test(html), false)
  assert.match(html, / bad data /)
  assert.match(html, /<span class="md-image-alt">\[img\]<\/span>/)
  assert.match(html, /<img src="https:\/\/example\.com\/a\.png" alt="safe"[^>]*loading="lazy" referrerpolicy="no-referrer">/)
})

test('rejects protocol-relative and backslash-obfuscated links/images', () => {
  const html = renderRichMarkdown('[a](//evil.com) [b](/\\evil.com) [c](\\\\evil.com) ![d](/\\evil.com/x.png) ![e](\\\\evil.com/x.png)')
  assert.equal(/href="[^"]*evil\.com/i.test(html), false, 'no link should resolve to evil.com')
  assert.equal(/src="[^"]*evil\.com/i.test(html), false, 'no image should resolve to evil.com')
  assert.equal(html.includes('evil.com'), false, 'rejected URLs must not leak into rendered HTML')
  assert.match(html, /md-image-alt/)
})

test('wraps tables for horizontal scroll and renders task list checkboxes', () => {
  const table = renderRichMarkdown('| A | B |\n| --- | --- |\n| 1 | 2 |')
  assert.match(table, /<div class="md-table-scroll" tabindex="0"><table>/)
  assert.match(table, /<\/table><\/div>/)
  const tasks = renderRichMarkdown('- [x] done\n- [ ] todo')
  assert.match(tasks, /md-task-check is-checked/)
  assert.match(tasks, /md-task-check"/)
  assert.match(tasks, /done/)
  assert.match(tasks, /todo/)
})

test('restores mention pills and citation code spans', () => {
  const html = renderRichMarkdown('Hi @Alice see [space:s/doc:x#chunk-1]', {
    members: [{ agentId: 'a-1', name: 'Alice' }],
  })
  assert.match(html, /class="md-mention" data-agent-id="a-1">@Alice</)
  assert.match(html, /<code class="md-citation">\[space:s\/doc:x#chunk-1\]<\/code>/)
})

test('mentions and citations stay plain inside code and link destinations', () => {
  const html = renderRichMarkdown(
    'Inline `@Alice [space:s/doc:x#chunk-1]`\n\n```text\n@Alice [space:s/doc:x#chunk-1]\n```\n\n[@Alice](https://example.com/@Alice)',
    { members: [{ agentId: 'a-1', name: 'Alice' }] },
  )
  assert.match(html, /<code>@Alice \[space:s\/doc:x#chunk-1\]<\/code>/)
  assert.match(html, /<pre><code>@Alice \[space:s\/doc:x#chunk-1\]<\/code><\/pre>/)
  assert.match(html, /href="https:\/\/example\.com\/@Alice"/)
  assert.match(html, />@Alice<\/a>/)
  assert.equal((html.match(/md-mention/g) ?? []).length, 0)
  assert.doesNotMatch(html, /<code>[^<]*<(?:span|code)\b/)
  assert.doesNotMatch(html, /<a href="[^"]*</)
})

test('mentions and citations stay plain inside link text and autolinks', () => {
  const members = [{ agentId: 'a-1', name: 'Alice' }]
  const html = renderRichMarkdown(
    'https://example.com/@Alice\n\n[see @Alice](https://example.com/@Alice)\n\nhttps://example.com/[space:s/doc:x#chunk-1]',
    { members },
  )
  assert.match(html, /href="https:\/\/example\.com\/@Alice"/)
  assert.match(html, /<a href="https:\/\/example\.com\/@Alice"[^>]*>https:\/\/example\.com\/@Alice<\/a>/)
  assert.equal(html.includes('md-mention'), false)
  assert.equal(html.includes('md-citation'), false)
})
