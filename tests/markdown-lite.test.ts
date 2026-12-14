import assert from 'node:assert/strict'
import test from 'node:test'
import { mdLite } from '../app/composables/workshop/event-blocks/markdown'

test('headings are separate blocks even without blank lines around them', () => {
  const source = 'Preface\r\n## Findings & **notes**\r\nNormal <text>\r\n### Next\r\n- First item\r\n- Second item'
  assert.equal(mdLite(source), '<p>Preface</p><h4>Findings &amp; <b>notes</b></h4><p>Normal &lt;text&gt;</p><h5>Next</h5><ul><li>First item</li><li>Second item</li></ul>')
  assert.equal(mdLite('## Findings\nNormal text'), '<h4>Findings</h4><p>Normal text</p>')
  assert.equal(mdLite('# Summary\n### Next\n'), '<h4>Summary</h4><h5>Next</h5>')
})

test('tables preserve alignment, escaped pipes, and escaped text', () => {
  const html = mdLite('| Name | **Count** | Notes |\n| :--- | :---: | ---: |\n| A \\| B | `1` | <sample> & "text" |')
  assert.equal(html, '<div class="md-table-scroll" tabindex="0"><table><thead><tr><th scope="col" class="md-align-start">Name</th><th scope="col" class="md-align-center"><b>Count</b></th><th scope="col" class="md-align-end">Notes</th></tr></thead><tbody><tr><td class="md-align-start">A | B</td><td class="md-align-center"><code>1</code></td><td class="md-align-end">&lt;sample&gt; &amp; &quot;text&quot;</td></tr></tbody></table></div>')
})

test('a heading with a pipe ends a table without changing a hash-prefixed header cell', () => {
  const html = mdLite('# ID | Value\n--- | ---\nA | 12\n## Findings | next\nNormal text')
  assert.match(html, /<th scope="col" class="md-align-start"># ID<\/th>/)
  assert.match(html, /<td class="md-align-start">12<\/td><\/tr><\/tbody><\/table><\/div><h4>Findings \| next<\/h4><p>Normal text<\/p>$/)
})

test('multiple blank lines separate paragraphs without stray breaks', () => {
  assert.equal(mdLite('a\n\n\nb'), '<p>a</p><p>b</p>')
  assert.equal(mdLite('a\n\n\n\nb'), '<p>a</p><p>b</p>')
})

test('citations are styled only in prose, not inside inline code', () => {
  const html = mdLite('See [space:sample/doc:notes<draft>#chunk-1] and `[space:sample/doc:notes#c2]`.')
  assert.equal(html, '<p>See <code class="md-citation">[space:sample/doc:notes&lt;draft&gt;#chunk-1]</code> and <code>[space:sample/doc:notes#c2]</code>.</p>')
})

test('mixed task lists render checked, unchecked, and ordinary items', () => {
  const html = mdLite('- [X] **Done**\n* Plain <item>\n- [ ] Pending')
  assert.equal(html, '<ul class="task-list"><li class="task-item done"><span class="task-check on">✓</span><span class="task-text"><b>Done</b></span></li><li>Plain &lt;item&gt;</li><li class="task-item"><span class="task-check"></span><span class="task-text">Pending</span></li></ul>')
})

test('an unclosed fence renders escaped code without interpreting markdown', () => {
  const html = mdLite('Before\n\n```text\n## Not a heading\n**sample** <value> & [space:sample/doc:notes#c1]\n')
  assert.equal(html, '<p>Before</p><div class="code-block" data-lang="text"><div class="code-head"><span class="code-lang">text</span><button type="button" class="code-copy">复制</button></div><pre><code>## Not a heading\n**sample** &lt;value&gt; &amp; [space:sample/doc:notes#c1]</code></pre></div>')
})
